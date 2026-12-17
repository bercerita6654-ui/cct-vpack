import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  CloudUpload,
  Download,
  ExternalLink,
  Eye,
  Film,
  Flag,
  Image as ImageIcon,
  Keyboard,
  Layers,
  PackageCheck,
  Play,
  Plus,
  QrCode,
  Radio,
  RotateCcw,
  Save,
  ScanBarcode,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  EventSource,
  EventType,
  PackingCamera,
  PackingOrder,
  PackingStation,
  SnapshotRecord,
  TimelineEvent,
} from '../types/packing';
import {
  addTimelineEvent,
  createPackingOrder,
  sanitizeOrderNumber,
  saveOrderDriveLink,
  subscribeOrderTimeline,
  updateOrderSessionProgress,
  updateStationStatus,
} from '../lib/firestoreService';
import {
  DEFAULT_DRIVE_FOLDER_URL,
  DriveAuthError,
  formatDailyDriveFolderName,
  formatOrderVideoFileName,
  uploadPhotoToDrive,
  uploadVideoToDrive,
} from '../lib/googleDrive';
import { detectMarketplaceFromCode, getMarketplaceBadgeText } from '../lib/orderDetection';
import { appendSnapshotToClip, getClipMedia, saveVideoBlobToClip } from '../lib/mediaVault';
import {
  ActiveCameraStreamInfo,
  CAMERA_QUALITY_OPTIONS,
  CameraQualityPreset,
  getStoredCameraQuality,
  resolveRecordingProfile,
  setStoredCameraQuality,
} from '../lib/cameraQuality';
import {
  captureFrameDataUrl,
  CaptureImageFormat,
  CapturePreferences,
  CaptureSourceOption,
  dataUrlToBlob,
  downloadDataUrl,
  formatOrderPhotoFileName,
  getImageExtensionFromDataUrl,
  getStoredCapturePrefs,
  setStoredCapturePrefs,
} from '../lib/capturePhoto';
import { CameraCanvasFeed } from './CameraCanvasFeed';

interface DualCameraStudioProps {
  uid: string;
  operatorName: string;
  stations: PackingStation[];
  cameras: PackingCamera[];
  orders: PackingOrder[];
  selectedOrderId: string | null;
  preferredStationId?: string | null;
  preferredPackingCamId?: string | null;
  preferredCctvCamId?: string | null;
  driveToken: string | null;
  onConnectDrive: () => Promise<string | null>;
  onDriveAuthExpired: () => void;
  onSelectOrder: (orderId: string | null) => void;
  onOpenOrderArchive: (orderId: string) => void;
  onGoToStations: () => void;
  onGoToCameras: () => void;
}

interface PendingReview {
  blob: Blob | null;
  blobUrl: string | null;
  mimeType: string;
  durationSec: number;
  order: PackingOrder;
  station: PackingStation;
  snapshotCount: number;
  startedAtIso: string;
  completedAtIso: string;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function drawDualCompositorFrame(
  comp: HTMLCanvasElement | null,
  pCanvas: HTMLCanvasElement | null,
  cCanvas: HTMLCanvasElement | null
) {
  if (!comp || !pCanvas) return;
  const ctx = comp.getContext('2d');
  if (!ctx) return;

  const w = comp.width;
  const h = comp.height;
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, w, h);

  // Main 16:9 Packing Table camera full-frame
  ctx.drawImage(pCanvas, 0, 0, w, h);

  // Secondary 16:9 CCTV camera as Picture-in-Picture above the bottom OSD bar
  if (cCanvas) {
    const pipW = Math.round(w * 0.3);
    const pipH = Math.round((pipW * 9) / 16);
    const pipX = w - pipW - Math.round(w * 0.0156);
    const pipY = h - pipH - Math.round(h * 0.111);
    const framePad = Math.max(3, Math.round(w * 0.0032));

    ctx.fillStyle = 'rgba(9, 13, 22, 0.92)';
    ctx.fillRect(pipX - framePad, pipY - framePad, pipW + framePad * 2, pipH + framePad * 2);

    ctx.drawImage(cCanvas, pipX, pipY, pipW, pipH);

    ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
    ctx.lineWidth = Math.max(2, Math.round(w * 0.0016));
    ctx.strokeRect(pipX - 1, pipY - 1, pipW + 2, pipH + 2);
  }
}

export const DualCameraStudio: React.FC<DualCameraStudioProps> = ({
  uid,
  operatorName,
  stations,
  cameras,
  orders,
  selectedOrderId,
  preferredStationId,
  preferredPackingCamId,
  preferredCctvCamId,
  driveToken,
  onConnectDrive,
  onDriveAuthExpired,
  onSelectOrder,
  onOpenOrderArchive,
  onGoToStations,
  onGoToCameras,
}) => {
  const [scanInput, setScanInput] = useState('');
  const [selectedStationId, setSelectedStationId] = useState<string>('');
  const [selectedPackingCamId, setSelectedPackingCamId] = useState<string>('');
  const [selectedCctvCamId, setSelectedCctvCamId] = useState<string>('');
  const [showQuickCreate, setShowQuickCreate] = useState(false);

  // Quick order creation form
  const [newOrderNumber, setNewOrderNumber] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  // Recording & Review state
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sessionSnapshots, setSessionSnapshots] = useState<SnapshotRecord[]>([]);
  const [timelineEvents, setTimelineEvents] = useState<TimelineEvent[]>([]);
  const [sessionNote, setSessionNote] = useState('');
  const [statusBanner, setStatusBanner] = useState<string>('');
  const [autoUploadDrive, setAutoUploadDrive] = useState(true);
  const [uploadingDrive, setUploadingDrive] = useState(false);
  const [lastUploadedUrl, setLastUploadedUrl] = useState<string>('');
  const [pendingUploadOrder, setPendingUploadOrder] = useState<PackingOrder | null>(null);
  const [pendingReview, setPendingReview] = useState<PendingReview | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<PackingOrder | null>(null);
  const [qualityPreset, setQualityPreset] = useState<CameraQualityPreset>(() =>
    getStoredCameraQuality()
  );
  const [packingStreamInfo, setPackingStreamInfo] = useState<ActiveCameraStreamInfo | null>(null);
  const [capturePrefs, setCapturePrefs] = useState<CapturePreferences>(() =>
    getStoredCapturePrefs('packing')
  );
  const [previewSnapshot, setPreviewSnapshot] = useState<SnapshotRecord | null>(null);
  const [uploadingPhotoId, setUploadingPhotoId] = useState<string | null>(null);
  const [photoDriveLinks, setPhotoDriveLinks] = useState<Record<string, string>>({});

  // Canvas & MediaRecorder refs
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const packingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cctvCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const startTimeRef = useRef<number>(0);
  const elapsedRef = useRef<number>(0);
  const pendingReviewUrlRef = useRef<string | null>(null);

  const recordingProfile = useMemo(
    () => resolveRecordingProfile(qualityPreset, packingStreamInfo),
    [qualityPreset, packingStreamInfo]
  );

  const updateCapturePrefs = (patch: Partial<CapturePreferences>) => {
    setCapturePrefs((prev) => {
      const next = { ...prev, ...patch };
      setStoredCapturePrefs(next, 'packing');
      return next;
    });
  };

  // Default or preferred station sync
  useEffect(() => {
    if (preferredStationId && stations.some((s) => s.id === preferredStationId)) {
      setSelectedStationId(preferredStationId);
    } else if (!selectedStationId && stations.length > 0) {
      setSelectedStationId(stations[0].id);
    }
  }, [stations, selectedStationId, preferredStationId]);

  // Preferred registered camera sync
  useEffect(() => {
    if (preferredPackingCamId && cameras.some((c) => c.id === preferredPackingCamId && c.isActive)) {
      setSelectedPackingCamId(preferredPackingCamId);
    }
  }, [preferredPackingCamId, cameras]);

  useEffect(() => {
    if (preferredCctvCamId && cameras.some((c) => c.id === preferredCctvCamId && c.isActive)) {
      setSelectedCctvCamId(preferredCctvCamId);
    }
  }, [preferredCctvCamId, cameras]);

  const activeCameras = useMemo(
    () => cameras.filter((c) => c.isActive),
    [cameras]
  );

  const packingCamOptions = useMemo(
    () => activeCameras.filter((c) => c.role === 'packing' || c.role === 'both'),
    [activeCameras]
  );

  const cctvCamOptions = useMemo(
    () => activeCameras.filter((c) => c.role === 'cctv' || c.role === 'both'),
    [activeCameras]
  );

  const activePackingCam = useMemo(
    () => activeCameras.find((c) => c.id === selectedPackingCamId) || null,
    [activeCameras, selectedPackingCamId]
  );

  const activeCctvCam = useMemo(
    () => activeCameras.find((c) => c.id === selectedCctvCamId) || null,
    [activeCameras, selectedCctvCamId]
  );

  const activeOrder = useMemo(
    () =>
      orders.find((o) => o.id === selectedOrderId) ||
      (optimisticOrder?.id === selectedOrderId ? optimisticOrder : null),
    [orders, selectedOrderId, optimisticOrder]
  );

  const activeStation = useMemo(() => {
    if (activeOrder) {
      const matched = stations.find((s) => s.id === activeOrder.stationId);
      if (matched) return matched;
    }
    return stations.find((s) => s.id === selectedStationId) || stations[0] || null;
  }, [stations, selectedStationId, activeOrder]);

  const waitingOrders = useMemo(
    () => orders.filter((o) => o.status === 'waiting' || o.status === 'recording'),
    [orders]
  );

  // Sync timeline events for selected order
  useEffect(() => {
    if (!activeOrder) {
      setTimelineEvents([]);
      return;
    }
    setSessionNote(activeOrder.notes || '');
    const unsub = subscribeOrderTimeline(uid, activeOrder.id, setTimelineEvents);
    return () => unsub();
  }, [uid, activeOrder?.id]);

  // Elapsed recording timer + compositor draw loop
  useEffect(() => {
    if (!isRecording) return;

    const timer = window.setInterval(() => {
      const secs = Math.floor((Date.now() - startTimeRef.current) / 1000);
      elapsedRef.current = secs;
      setElapsedSec(secs);
    }, 250);

    let rafId = 0;
    const drawCompositor = () => {
      drawDualCompositorFrame(
        compositorCanvasRef.current,
        packingCanvasRef.current,
        cctvCanvasRef.current
      );
      rafId = requestAnimationFrame(drawCompositor);
    };
    rafId = requestAnimationFrame(drawCompositor);

    return () => {
      clearInterval(timer);
      cancelAnimationFrame(rafId);
    };
  }, [isRecording]);

  const stopAndAutoSaveRecording = async (): Promise<{
    prevOrderNumber: string;
    finalDuration: number;
  } | null> => {
    if (!activeOrder || !activeStation || !isRecording) return null;

    const prevOrder = activeOrder;
    const prevStation = activeStation;
    const noteToSave = sessionNote;
    const finalDuration = Math.max(1, elapsedRef.current);
    const completedAtIso = new Date().toISOString();
    const startedAtIso =
      prevOrder.startedAtIso || new Date(startTimeRef.current).toISOString();
    const snapshotCount = prevOrder.snapshotCount + sessionSnapshots.length;

    const stopRecorderOnly = (): Promise<{ blob: Blob | null; mimeType: string }> =>
      new Promise((resolve) => {
        const rec = mediaRecorderRef.current;
        if (!rec || rec.state === 'inactive') {
          resolve({ blob: null, mimeType: 'video/webm' });
          return;
        }
        const mime = rec.mimeType || 'video/webm';
        rec.onstop = () => {
          if (recordedChunksRef.current.length > 0) {
            const blob = new Blob(recordedChunksRef.current, { type: mime });
            resolve({ blob, mimeType: mime });
          } else {
            resolve({ blob: null, mimeType: mime });
          }
        };
        rec.stop();
      });

    const { blob, mimeType } = await stopRecorderOnly();
    mediaRecorderRef.current = null;
    recordedChunksRef.current = [];
    setIsRecording(false);

    if (blob) {
      await saveVideoBlobToClip(
        prevOrder.localClipKey,
        prevOrder.orderNumber,
        blob,
        mimeType
      );
    }

    const hasVideo = Boolean(blob);
    await Promise.all([
      updateOrderSessionProgress(prevOrder.id, {
        status: 'completed',
        syncStatus: 'verified',
        syncOffsetMs: prevStation.syncOffsetMs,
        stationId: prevStation.id,
        stationCode: prevStation.code,
        cctvChannelCode: prevStation.cctvChannelCode,
        operatorName,
        durationSec: finalDuration,
        snapshotCount,
        hasLocalVideo: hasVideo || prevOrder.hasLocalVideo,
        localClipKey: prevOrder.localClipKey,
        notes: noteToSave,
        startedAtIso,
        completedAtIso,
      }),
      updateStationStatus(prevStation.id, 'online'),
      addTimelineEvent(uid, prevOrder, {
        eventType: 'session_end',
        label: 'Packing selesai & tersimpan otomatis saat scan resi berikutnya',
        elapsedSec: finalDuration,
        source: 'both',
      }),
    ]);

    const updatedOrderSnapshot: PackingOrder = {
      ...prevOrder,
      status: 'completed',
      stationId: prevStation.id,
      stationCode: prevStation.code,
      cctvChannelCode: prevStation.cctvChannelCode,
      operatorName,
      durationSec: finalDuration,
      hasLocalVideo: hasVideo || prevOrder.hasLocalVideo,
      notes: noteToSave,
      completedAtIso,
    };

    if (blob && autoUploadDrive) {
      if (driveToken) {
        void performDriveUpload(
          updatedOrderSnapshot,
          blob,
          driveToken,
          'completed',
          finalDuration
        );
      } else {
        setPendingUploadOrder(updatedOrderSnapshot);
      }
    }

    return {
      prevOrderNumber: prevOrder.orderNumber,
      finalDuration,
    };
  };

  const startRecordingForOrder = async (
    targetOrder: PackingOrder,
    targetStation: PackingStation,
    manageBusy = true
  ) => {
    if (manageBusy) setBusy(true);
    try {
      const startedAtIso = new Date().toISOString();
      setSessionSnapshots([]);
      setSessionNote(targetOrder.notes || '');
      elapsedRef.current = 0;
      setElapsedSec(0);
      startTimeRef.current = Date.now();
      recordedChunksRef.current = [];

      const comp = compositorCanvasRef.current;
      if (comp && typeof MediaRecorder !== 'undefined') {
        comp.width = recordingProfile.width;
        comp.height = recordingProfile.height;
        const stream = comp.captureStream(recordingProfile.fps);
        const mimeTypes = [
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm',
        ];
        const chosenMime = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || '';
        let recorder: MediaRecorder;
        try {
          recorder = chosenMime
            ? new MediaRecorder(stream, {
                mimeType: chosenMime,
                videoBitsPerSecond: recordingProfile.videoBitsPerSecond,
              })
            : new MediaRecorder(stream, {
                videoBitsPerSecond: recordingProfile.videoBitsPerSecond,
              });
        } catch {
          recorder = chosenMime
            ? new MediaRecorder(stream, { mimeType: chosenMime })
            : new MediaRecorder(stream);
        }

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            recordedChunksRef.current.push(ev.data);
          }
        };
        recorder.start(250);
        mediaRecorderRef.current = recorder;
      }

      setIsRecording(true);

      await Promise.all([
        updateOrderSessionProgress(targetOrder.id, {
          status: 'recording',
          syncStatus: 'synced',
          syncOffsetMs: targetStation.syncOffsetMs,
          stationId: targetStation.id,
          stationCode: targetStation.code,
          cctvChannelCode: targetStation.cctvChannelCode,
          operatorName,
          durationSec: 0,
          snapshotCount: targetOrder.snapshotCount,
          hasLocalVideo: targetOrder.hasLocalVideo,
          localClipKey: targetOrder.localClipKey,
          notes: targetOrder.notes || '',
          startedAtIso,
          completedAtIso: '',
        }),
        updateStationStatus(targetStation.id, 'recording'),
        addTimelineEvent(uid, targetOrder, {
          eventType: 'session_start',
          label: `Mulai rekam & sinkronisasi ${targetStation.cctvChannelCode} (offset ${targetStation.syncOffsetMs} ms)`,
          elapsedSec: 0,
          source: 'both',
        }),
      ]);
    } catch (err) {
      setIsRecording(false);
      setStatusBanner(err instanceof Error ? err.message : 'Gagal memulai rekaman.');
      throw err;
    } finally {
      if (manageBusy) setBusy(false);
    }
  };

  const handleScanLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingReview || busy) return;
    const cleaned = sanitizeOrderNumber(scanInput);
    if (!cleaned) return;

    if (cleaned.length < 3) {
      setStatusBanner('Nomor resi minimal 3 karakter.');
      return;
    }
    if (!activeStation) {
      setStatusBanner('Pilih stasiun packing & channel CCTV terlebih dahulu.');
      return;
    }

    // If user scans the exact same order currently being recorded, keep recording
    if (
      isRecording &&
      activeOrder &&
      cleaned.toLowerCase() === activeOrder.orderNumber.toLowerCase()
    ) {
      setScanInput('');
      setStatusBanner(
        `Sedang merekam ${activeOrder.orderNumber}. Scan No. Pemesanan berbeda untuk otomatis simpan & rekam baru, atau tekan [SPASI] untuk stop & review.`
      );
      window.setTimeout(() => scanInputRef.current?.focus(), 20);
      return;
    }

    setScanInput('');
    setBusy(true);
    setFormError('');
    setLastUploadedUrl('');

    try {
      let savedPrevSummary = '';
      if (isRecording && activeOrder) {
        const saved = await stopAndAutoSaveRecording();
        if (saved) {
          savedPrevSummary = `Video ${saved.prevOrderNumber} (${formatDuration(saved.finalDuration)}) otomatis tersimpan · `;
        }
      }

      if (capturePrefs.mode === 'photo') {
        const found = orders.find(
          (o) => o.orderNumber.toLowerCase() === cleaned.toLowerCase()
        );

        let targetOrder: PackingOrder;
        let targetStation: PackingStation = activeStation;

        if (found) {
          targetOrder = found;
          const st = stations.find((s) => s.id === found.stationId);
          if (st) {
            targetStation = st;
            setSelectedStationId(st.id);
          }
        } else {
          const detectedPlatform = detectMarketplaceFromCode(cleaned);
          const customerName =
            detectedPlatform === 'Reguler' ? 'Pelanggan Umum' : `Pelanggan ${detectedPlatform}`;
          const itemSummary = `Paket ${getMarketplaceBadgeText(cleaned)}`;

          const orderId = await createPackingOrder(uid, {
            orderNumber: cleaned,
            customerName,
            courier: detectedPlatform,
            trackingNumber: cleaned,
            itemSummary,
            itemCount: 1,
            station: activeStation,
            operatorName,
          });

          targetOrder = {
            id: orderId,
            ownerId: uid,
            orderNumber: cleaned,
            customerName,
            courier: detectedPlatform,
            trackingNumber: cleaned,
            itemSummary,
            itemCount: 1,
            stationId: activeStation.id,
            stationCode: activeStation.code,
            cctvChannelCode: activeStation.cctvChannelCode,
            operatorName,
            status: 'waiting',
            syncStatus: 'pending',
            syncOffsetMs: activeStation.syncOffsetMs,
            durationSec: 0,
            snapshotCount: 0,
            hasLocalVideo: false,
            localClipKey: `clip_${orderId}`,
            driveFileId: '',
            driveWebViewLink: '',
            notes: '',
            startedAtIso: '',
            completedAtIso: '',
          };
        }

        setOptimisticOrder(targetOrder);
        onSelectOrder(targetOrder.id);
        setNewOrderNumber('');
        setShowQuickCreate(false);

        await captureAndSavePhoto(targetOrder, targetStation, { completeOrder: true });
        window.setTimeout(() => scanInputRef.current?.focus(), 20);
        return;
      }

      const found = orders.find(
        (o) => o.orderNumber.toLowerCase() === cleaned.toLowerCase()
      );

      if (found && (found.status === 'completed' || found.status === 'flagged')) {
        onSelectOrder(found.id);
        const st = stations.find((s) => s.id === found.stationId);
        if (st) setSelectedStationId(st.id);
        setShowQuickCreate(false);
        setStatusBanner(
          `${savedPrevSummary}Resi ${found.orderNumber} sudah berstatus ${found.status === 'completed' ? 'Selesai' : 'Kendala'}. Buka menu Hasil Packing untuk memutar rekaman.`
        );
        window.setTimeout(() => scanInputRef.current?.focus(), 20);
        return;
      }

      let targetOrder: PackingOrder;
      let targetStation: PackingStation = activeStation;

      if (found) {
        targetOrder = found;
        const st = stations.find((s) => s.id === found.stationId);
        if (st) {
          targetStation = st;
          setSelectedStationId(st.id);
        }
      } else {
        const detectedPlatform = detectMarketplaceFromCode(cleaned);
        const customerName =
          detectedPlatform === 'Reguler' ? 'Pelanggan Umum' : `Pelanggan ${detectedPlatform}`;
        const itemSummary = `Paket ${getMarketplaceBadgeText(cleaned)}`;

        const orderId = await createPackingOrder(uid, {
          orderNumber: cleaned,
          customerName,
          courier: detectedPlatform,
          trackingNumber: cleaned,
          itemSummary,
          itemCount: 1,
          station: activeStation,
          operatorName,
        });

        targetOrder = {
          id: orderId,
          ownerId: uid,
          orderNumber: cleaned,
          customerName,
          courier: detectedPlatform,
          trackingNumber: cleaned,
          itemSummary,
          itemCount: 1,
          stationId: activeStation.id,
          stationCode: activeStation.code,
          cctvChannelCode: activeStation.cctvChannelCode,
          operatorName,
          status: 'waiting',
          syncStatus: 'pending',
          syncOffsetMs: activeStation.syncOffsetMs,
          durationSec: 0,
          snapshotCount: 0,
          hasLocalVideo: false,
          localClipKey: `clip_${orderId}`,
          driveFileId: '',
          driveWebViewLink: '',
          notes: '',
          startedAtIso: '',
          completedAtIso: '',
        };
      }

      setOptimisticOrder(targetOrder);
      onSelectOrder(targetOrder.id);
      setNewOrderNumber('');
      setShowQuickCreate(false);

      await startRecordingForOrder(targetOrder, targetStation, false);
      setStatusBanner(
        `${savedPrevSummary}Otomatis merekam ${targetOrder.orderNumber} (${getMarketplaceBadgeText(targetOrder.orderNumber)}) di ${targetStation.code}. Scan resi lain untuk simpan & lanjut rekam berikutnya.`
      );
      window.setTimeout(() => scanInputRef.current?.focus(), 20);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Gagal memulai perekaman resi.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!activeStation) {
      setFormError('Pilih stasiun packing & channel CCTV terlebih dahulu.');
      return;
    }
    const cleanOrd = sanitizeOrderNumber(newOrderNumber);
    if (cleanOrd.length < 3) {
      setFormError('Nomor pemesanan minimal 3 karakter.');
      return;
    }

    setBusy(true);
    try {
      const detectedPlatform = detectMarketplaceFromCode(cleanOrd);
      const orderId = await createPackingOrder(uid, {
        orderNumber: cleanOrd,
        customerName:
          detectedPlatform === 'Reguler' ? 'Pelanggan Umum' : `Pelanggan ${detectedPlatform}`,
        courier: detectedPlatform,
        trackingNumber: cleanOrd,
        itemSummary: `Paket ${getMarketplaceBadgeText(cleanOrd)}`,
        itemCount: 1,
        station: activeStation,
        operatorName,
      });
      onSelectOrder(orderId);
      setScanInput('');
      setNewOrderNumber('');
      setShowQuickCreate(false);
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      setStatusBanner(
        `Pesanan ${cleanOrd} (${getMarketplaceBadgeText(cleanOrd)}) siap di ${activeStation.code} — Tekan [SPASI] untuk mulai rekam proses packing.`
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal membuat pesanan.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartRecording = async () => {
    if (!activeOrder || !activeStation || isRecording) return;
    setStatusBanner('');
    await startRecordingForOrder(activeOrder, activeStation, true);
    setStatusBanner(
      `Rekaman sinkron aktif untuk ${activeOrder.orderNumber} (${activeStation.code} ↔ ${activeStation.cctvChannelCode}).`
    );
    window.setTimeout(() => scanInputRef.current?.focus(), 20);
  };

  const handleLogMarker = async (
    eventType: EventType,
    label: string,
    source: EventSource = 'both'
  ) => {
    if (!activeOrder || !isRecording) return;
    const sec = elapsedRef.current;
    await addTimelineEvent(uid, activeOrder, {
      eventType,
      label,
      elapsedSec: sec,
      source,
    });
    setStatusBanner(`Penanda "${label}" tersinkron pada ${formatDuration(sec)}.`);
  };

  const uploadSinglePhotoToDrive = async (
    snap: SnapshotRecord,
    order: PackingOrder | null,
    photoIndex: number
  ): Promise<string | null> => {
    const token = driveToken || (await onConnectDrive());
    if (!token) return null;
    setUploadingPhotoId(snap.id);
    try {
      const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
      const fileName = formatOrderPhotoFileName(
        snap.orderNumber,
        photoIndex,
        ext,
        snap.capturedAtIso
      );
      const blob = dataUrlToBlob(snap.dataUrl);
      const res = await uploadPhotoToDrive({
        accessToken: token,
        blob,
        fileName,
        dateInput: snap.capturedAtIso,
        description: `Foto bukti capture (${snap.sourceLabel}) No. Pemesanan ${snap.orderNumber}`,
      });
      setPhotoDriveLinks((prev) => ({ ...prev, [snap.id]: res.webViewLink }));
      setLastUploadedUrl(res.webViewLink);
      if (order && !order.driveWebViewLink) {
        await saveOrderDriveLink(order.id, {
          status: order.status === 'flagged' ? 'flagged' : 'completed',
          syncStatus: 'verified',
          driveFileId: res.id,
          driveWebViewLink: res.webViewLink,
          notes: sessionNote || order.notes || 'Dokumentasi Foto / Capture',
        });
      }
      setStatusBanner(
        `Foto ${snap.orderNumber} berhasil diunggah ke Google Drive (${res.folderName}/${res.name}).`
      );
      return res.webViewLink;
    } catch (err) {
      if (err instanceof DriveAuthError) {
        onDriveAuthExpired();
        setStatusBanner('Sesi Google Drive berakhir. Hubungkan ulang akun Google untuk unggah foto.');
      } else {
        setStatusBanner(
          err instanceof Error ? `Gagal mengunggah foto ke Drive: ${err.message}` : 'Gagal unggah foto.'
        );
      }
      return null;
    } finally {
      setUploadingPhotoId(null);
    }
  };

  const captureAndSavePhoto = async (
    targetOrder: PackingOrder | null,
    targetStation: PackingStation | null,
    options?: { completeOrder?: boolean }
  ) => {
    const capture = captureFrameDataUrl({
      compositorCanvas: compositorCanvasRef.current,
      mainCanvas: packingCanvasRef.current,
      secondaryCanvas: cctvCanvasRef.current,
      drawDualFrame: drawDualCompositorFrame,
      source: capturePrefs.source,
      format: capturePrefs.format,
      targetWidth: recordingProfile.width,
      targetHeight: recordingProfile.height,
    });
    if (!capture) {
      setStatusBanner('Kamera belum siap untuk mengambil foto.');
      return;
    }

    const stationCode = targetOrder?.stationCode || targetStation?.code || 'MEJA';
    const cctvCode = targetOrder?.cctvChannelCode || targetStation?.cctvChannelCode || 'CCTV';
    const sourceLabel =
      capture.usedSource === 'main'
        ? stationCode
        : capture.usedSource === 'secondary'
        ? cctvCode
        : `${stationCode} + ${cctvCode}`;

    const labelOrderNum =
      targetOrder?.orderNumber ||
      sanitizeOrderNumber(scanInput) ||
      `CAPTURE-${new Date().toLocaleTimeString('id-ID', { hour12: false }).replace(/[:.]/g, '')}`;

    const nowIso = new Date().toISOString();
    const snap: SnapshotRecord = {
      id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      orderNumber: labelOrderNum,
      elapsedSec: isRecording ? elapsedRef.current : 0,
      capturedAtIso: nowIso,
      sourceLabel,
      dataUrl: capture.dataUrl,
    };

    const nextPhotoNumber = (targetOrder?.snapshotCount || 0) + sessionSnapshots.length + 1;

    if (capturePrefs.autoDownload) {
      const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
      downloadDataUrl(
        snap.dataUrl,
        formatOrderPhotoFileName(labelOrderNum, nextPhotoNumber, ext, nowIso)
      );
    }

    setSessionSnapshots((prev) => [...prev, snap]);

    if (targetOrder) {
      await appendSnapshotToClip(targetOrder.localClipKey, targetOrder.orderNumber, snap);
      if (isRecording) {
        await addTimelineEvent(uid, targetOrder, {
          eventType: 'snapshot',
          label: `Foto bukti (${sourceLabel}) diambil`,
          elapsedSec: elapsedRef.current,
          source:
            capture.usedSource === 'main'
              ? 'packing_cam'
              : capture.usedSource === 'secondary'
              ? 'cctv_sync'
              : 'both',
        });
      } else if (options?.completeOrder || capturePrefs.mode === 'photo') {
        const startedAtIso = targetOrder.startedAtIso || nowIso;
        await Promise.all([
          updateOrderSessionProgress(targetOrder.id, {
            status: targetOrder.status === 'flagged' ? 'flagged' : 'completed',
            syncStatus: 'verified',
            syncOffsetMs: targetStation?.syncOffsetMs ?? targetOrder.syncOffsetMs,
            stationId: targetStation?.id || targetOrder.stationId,
            stationCode,
            cctvChannelCode: cctvCode,
            operatorName,
            durationSec: targetOrder.durationSec,
            snapshotCount: (targetOrder.snapshotCount || 0) + 1,
            hasLocalVideo: targetOrder.hasLocalVideo,
            localClipKey: targetOrder.localClipKey,
            notes: sessionNote || targetOrder.notes || 'Dokumentasi Foto / Capture',
            startedAtIso,
            completedAtIso: targetOrder.completedAtIso || nowIso,
          }),
          addTimelineEvent(uid, targetOrder, {
            eventType: 'snapshot',
            label: `Foto / capture bukti (${sourceLabel}) disimpan`,
            elapsedSec: 0,
            source:
              capture.usedSource === 'main'
                ? 'packing_cam'
                : capture.usedSource === 'secondary'
                ? 'cctv_sync'
                : 'both',
          }),
        ]);

        if (autoUploadDrive && driveToken) {
          void uploadSinglePhotoToDrive(snap, targetOrder, nextPhotoNumber);
        }
      }
      setStatusBanner(
        `Foto bukti ${targetOrder.orderNumber} (${sourceLabel}) tersimpan.${capturePrefs.autoDownload ? ' File foto diunduh otomatis.' : ''}`
      );
    } else {
      setStatusBanner(
        `Foto capture (${sourceLabel}) diambil. Klik thumbnail untuk melihat atau mengunduh.`
      );
    }
  };

  const handleCaptureSnapshot = async () => {
    await captureAndSavePhoto(activeOrder, activeStation, {
      completeOrder: !isRecording && capturePrefs.mode === 'photo',
    });
  };

  const performDriveUpload = async (
    order: PackingOrder,
    blob: Blob,
    tokenToUse: string,
    finalStatus: 'completed' | 'flagged',
    durationSec: number
  ) => {
    setUploadingDrive(true);
    try {
      const sessionDate = order.completedAtIso || order.startedAtIso || new Date();
      const fileName = formatOrderVideoFileName(order.orderNumber, sessionDate);
      const result = await uploadVideoToDrive({
        accessToken: tokenToUse,
        blob,
        fileName,
        dateInput: sessionDate,
        description: `Rekaman packing No. Pemesanan ${order.orderNumber} (${order.stationCode} ↔ ${order.cctvChannelCode}) oleh ${order.operatorName}`,
      });

      await Promise.all([
        saveOrderDriveLink(order.id, {
          status: finalStatus,
          syncStatus: finalStatus === 'completed' ? 'verified' : 'synced',
          driveFileId: result.id,
          driveWebViewLink: result.webViewLink,
          notes: sessionNote || order.notes,
        }),
        addTimelineEvent(uid, order, {
          eventType: 'cctv_sync',
          label: `Video tersimpan otomatis ke Google Drive (${result.folderName}/${result.name})`,
          elapsedSec: durationSec,
          source: 'both',
        }),
      ]);

      setLastUploadedUrl(result.webViewLink);
      setPendingUploadOrder(null);
      setStatusBanner(
        `Rekaman ${order.orderNumber} (${formatDuration(durationSec)}) tersimpan di folder Google Drive "${result.folderName}".`
      );
    } catch (err) {
      if (err instanceof DriveAuthError) {
        onDriveAuthExpired();
        setPendingUploadOrder(order);
        setStatusBanner(
          `Rekaman ${order.orderNumber} tersimpan lokal. Hubungkan ulang Google Drive untuk mengunggah video.`
        );
      } else {
        setPendingUploadOrder(order);
        setStatusBanner(
          err instanceof Error
            ? `Rekaman tersimpan lokal, gagal unggah ke Google Drive: ${err.message}`
            : 'Rekaman tersimpan lokal, gagal unggah ke Google Drive.'
        );
      }
    } finally {
      setUploadingDrive(false);
    }
  };

  const handleRetryDriveUpload = async () => {
    if (!pendingUploadOrder) return;
    const token = driveToken || (await onConnectDrive());
    if (!token) return;
    const clip = await getClipMedia(pendingUploadOrder.localClipKey);
    if (!clip?.videoBlob) {
      setStatusBanner('File video lokal tidak ditemukan untuk diunggah.');
      return;
    }
    const targetStatus =
      pendingUploadOrder.status === 'flagged' ? 'flagged' : 'completed';
    await performDriveUpload(
      pendingUploadOrder,
      clip.videoBlob,
      token,
      targetStatus,
      pendingUploadOrder.durationSec
    );
  };

  const handleStopForReview = async () => {
    if (!activeOrder || !activeStation || !isRecording) return;
    setBusy(true);
    setLastUploadedUrl('');
    setPendingUploadOrder(null);

    const finalDuration = Math.max(1, elapsedRef.current);
    const completedAtIso = new Date().toISOString();
    const startedAtIso =
      activeOrder.startedAtIso || new Date(startTimeRef.current).toISOString();

    const stopRecorderOnly = (): Promise<{ blob: Blob | null; mimeType: string }> =>
      new Promise((resolve) => {
        const rec = mediaRecorderRef.current;
        if (!rec || rec.state === 'inactive') {
          resolve({ blob: null, mimeType: 'video/webm' });
          return;
        }
        const mime = rec.mimeType || 'video/webm';
        rec.onstop = () => {
          if (recordedChunksRef.current.length > 0) {
            const blob = new Blob(recordedChunksRef.current, { type: mime });
            resolve({ blob, mimeType: mime });
          } else {
            resolve({ blob: null, mimeType: mime });
          }
        };
        rec.stop();
      });

    try {
      const { blob, mimeType } = await stopRecorderOnly();
      setIsRecording(false);
      mediaRecorderRef.current = null;

      await updateStationStatus(activeStation.id, 'online');

      if (pendingReviewUrlRef.current) {
        URL.revokeObjectURL(pendingReviewUrlRef.current);
        pendingReviewUrlRef.current = null;
      }
      const blobUrl = blob ? URL.createObjectURL(blob) : null;
      pendingReviewUrlRef.current = blobUrl;

      setPendingReview({
        blob,
        blobUrl,
        mimeType,
        durationSec: finalDuration,
        order: activeOrder,
        station: activeStation,
        snapshotCount: activeOrder.snapshotCount + sessionSnapshots.length,
        startedAtIso,
        completedAtIso,
      });
      setStatusBanner(
        `Rekaman ${activeOrder.orderNumber} dihentikan (${formatDuration(finalDuration)}). Tinjau video di pop-up review sebelum disimpan.`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSaveReview = async (finalStatus: 'completed' | 'flagged') => {
    if (!pendingReview) return;
    setBusy(true);

    const {
      blob,
      blobUrl,
      mimeType,
      durationSec,
      order,
      station,
      snapshotCount,
      startedAtIso,
      completedAtIso,
    } = pendingReview;

    try {
      if (blob) {
        await saveVideoBlobToClip(
          order.localClipKey,
          order.orderNumber,
          blob,
          mimeType
        );
      }

      const hasVideo = Boolean(blob);
      await Promise.all([
        updateOrderSessionProgress(order.id, {
          status: finalStatus,
          syncStatus: finalStatus === 'completed' ? 'verified' : 'synced',
          syncOffsetMs: station.syncOffsetMs,
          stationId: station.id,
          stationCode: station.code,
          cctvChannelCode: station.cctvChannelCode,
          operatorName,
          durationSec,
          snapshotCount,
          hasLocalVideo: hasVideo || order.hasLocalVideo,
          localClipKey: order.localClipKey,
          notes: sessionNote,
          startedAtIso,
          completedAtIso,
        }),
        addTimelineEvent(uid, order, {
          eventType: finalStatus === 'flagged' ? 'audit_flag' : 'session_end',
          label:
            finalStatus === 'flagged'
              ? 'Sesi disimpan dengan tanda kendala setelah review'
              : 'Packing selesai, lolos review & rekaman CCTV tersinkron',
          elapsedSec: durationSec,
          source: 'both',
        }),
      ]);

      const updatedOrderSnapshot: PackingOrder = {
        ...order,
        status: finalStatus,
        stationId: station.id,
        stationCode: station.code,
        cctvChannelCode: station.cctvChannelCode,
        operatorName,
        durationSec,
        hasLocalVideo: hasVideo || order.hasLocalVideo,
        notes: sessionNote,
        completedAtIso,
      };

      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        if (pendingReviewUrlRef.current === blobUrl) {
          pendingReviewUrlRef.current = null;
        }
      }
      setPendingReview(null);

      if (blob && autoUploadDrive) {
        if (driveToken) {
          await performDriveUpload(
            updatedOrderSnapshot,
            blob,
            driveToken,
            finalStatus,
            durationSec
          );
        } else {
          setPendingUploadOrder(updatedOrderSnapshot);
          setStatusBanner(
            `Rekaman ${order.orderNumber} tersimpan (${formatDuration(durationSec)}). Hubungkan Google Drive untuk mengunggah ke folder tujuan.`
          );
        }
      } else {
        setStatusBanner(
          `Rekaman ${order.orderNumber} tersimpan (${formatDuration(durationSec)}) dan siap dilihat di menu Hasil Packing.`
        );
      }

      setScanInput('');
      window.setTimeout(() => {
        scanInputRef.current?.focus();
      }, 60);
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardReview = async () => {
    if (!pendingReview) return;
    setBusy(true);
    const { blobUrl, order, station, snapshotCount } = pendingReview;
    try {
      await updateOrderSessionProgress(order.id, {
        status: 'waiting',
        syncStatus: 'pending',
        syncOffsetMs: station.syncOffsetMs,
        stationId: station.id,
        stationCode: station.code,
        cctvChannelCode: station.cctvChannelCode,
        operatorName,
        durationSec: 0,
        snapshotCount,
        hasLocalVideo: order.hasLocalVideo,
        localClipKey: order.localClipKey,
        notes: sessionNote,
        startedAtIso: '',
        completedAtIso: '',
      });
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        if (pendingReviewUrlRef.current === blobUrl) {
          pendingReviewUrlRef.current = null;
        }
      }
      setPendingReview(null);
      setElapsedSec(0);
      elapsedRef.current = 0;
      setStatusBanner(
        `Rekaman ${order.orderNumber} dibatalkan. Tekan tombol [SPASI] untuk merekam ulang.`
      );
    } finally {
      setBusy(false);
    }
  };

  // Cleanup preview object URL on unmount
  useEffect(() => {
    return () => {
      if (pendingReviewUrlRef.current) {
        URL.revokeObjectURL(pendingReviewUrlRef.current);
        pendingReviewUrlRef.current = null;
      }
    };
  }, []);

  // Spacebar (start/stop video or capture in photo mode) & 'F' key (instant photo capture) shortcuts
  const shortcutRef = useRef({
    isRecording,
    busy,
    hasPendingReview: false,
    showQuickCreate,
    canStart: false,
    captureMode: capturePrefs.mode,
    startRecording: handleStartRecording,
    stopRecording: handleStopForReview,
    capturePhoto: handleCaptureSnapshot,
  });

  shortcutRef.current = {
    isRecording,
    busy,
    hasPendingReview: Boolean(pendingReview),
    showQuickCreate,
    canStart: Boolean(
      activeOrder &&
        activeStation &&
        activeOrder.status !== 'completed' &&
        activeOrder.status !== 'flagged'
    ),
    captureMode: capturePrefs.mode,
    startRecording: handleStartRecording,
    stopRecording: handleStopForReview,
    capturePhoto: handleCaptureSnapshot,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isEmptyScanInput =
        target === scanInputRef.current &&
        scanInputRef.current instanceof HTMLInputElement &&
        scanInputRef.current.value.trim() === '';

      if (e.code === 'KeyF') {
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        const state = shortcutRef.current;
        if (state.busy || state.hasPendingReview || state.showQuickCreate) return;
        e.preventDefault();
        void state.capturePhoto();
        return;
      }

      if (e.code !== 'Space' && e.key !== ' ') return;

      if (
        !isEmptyScanInput &&
        (tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable)
      ) {
        return;
      }

      const state = shortcutRef.current;
      if (state.busy || state.hasPendingReview || state.showQuickCreate) return;

      if (state.isRecording) {
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement && !isEmptyScanInput) {
          document.activeElement.blur();
        }
        void state.stopRecording();
      } else if (state.captureMode === 'photo') {
        e.preventDefault();
        void state.capturePhoto();
      } else if (state.canStart) {
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement && !isEmptyScanInput) {
          document.activeElement.blur();
        }
        void state.startRecording();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Auto-focus scan input on mount so hardware barcode scanners work immediately
  useEffect(() => {
    if (stations.length > 0 && !pendingReview) {
      scanInputRef.current?.focus();
    }
  }, [stations.length, pendingReview]);

  if (stations.length === 0) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-8 text-center space-y-4">
        <Camera className="w-10 h-10 text-amber-400 mx-auto" />
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-slate-100">
            Belum Ada Stasiun Packing & Channel CCTV
          </h3>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Tambahkan stasiun meja packing dan pasangkan channel CCTV pengawas terlebih dahulu sebelum merekam pesanan.
          </p>
        </div>
        <button
          onClick={onGoToStations}
          className="px-4 py-2 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
        >
          Konfigurasi Stasiun & CCTV
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Hidden Dual-Camera Compositor Canvas (Adaptive 16:9 WebM Capture) */}
      <canvas
        ref={compositorCanvasRef}
        width={recordingProfile.width}
        height={recordingProfile.height}
        className="hidden"
      />

      {/* Top Scan & Station Selection Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <form onSubmit={handleScanLookup} className="lg:col-span-6 space-y-1.5">
            <label
              htmlFor="scan-order-input"
              className="block text-xs font-medium text-slate-400"
            >
              Scan Barcode atau Masukkan No. Pemesanan
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <ScanBarcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={scanInputRef}
                  id="scan-order-input"
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  disabled={busy || Boolean(pendingReview)}
                  placeholder={
                    isRecording
                      ? 'Scan No. Pemesanan berbeda untuk stop, simpan & rekam berikutnya...'
                      : 'Scan barcode / ketik No. Resi untuk otomatis mulai rekam...'
                  }
                  className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                />
              </div>
              <button
                type="submit"
                disabled={busy || Boolean(pendingReview) || !scanInput.trim()}
                className="px-4 py-2 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isRecording ? 'Simpan & Rekam Baru' : 'Scan & Rekam'}
              </button>
              <button
                type="button"
                disabled={isRecording}
                onClick={() => {
                  setShowQuickCreate((v) => !v);
                  if (!newOrderNumber && scanInput.trim()) {
                    setNewOrderNumber(scanInput.trim());
                  }
                }}
                className="px-3 py-2 text-sm font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Baru
              </button>
            </div>
            {scanInput.trim().length >= 3 && (
              <div className="text-[11px] font-mono text-slate-400">
                Terdeteksi:{' '}
                <span
                  className={
                    detectMarketplaceFromCode(scanInput) === 'Shopee'
                      ? 'text-orange-400 font-semibold'
                      : detectMarketplaceFromCode(scanInput) === 'Tokopedia / TikTok Shop'
                      ? 'text-emerald-400 font-semibold'
                      : 'text-slate-300'
                  }
                >
                  {getMarketplaceBadgeText(scanInput)}
                </span>
              </div>
            )}
          </form>

          <div className="lg:col-span-3 space-y-1.5">
            <label htmlFor="station-select" className="block text-xs font-medium text-slate-400">
              Stasiun Packing & Channel CCTV
            </label>
            <select
              id="station-select"
              value={activeStation?.id || ''}
              disabled={isRecording}
              onChange={(e) => {
                setSelectedStationId(e.target.value);
                e.currentTarget.blur();
              }}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500 disabled:opacity-60"
            >
              {stations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.code} ↔ {st.cctvChannelCode} ({st.name})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <label htmlFor="queue-select" className="block text-xs font-medium text-slate-400">
              Antrean Menunggu ({waitingOrders.length})
            </label>
            <select
              id="queue-select"
              value={activeOrder?.id || ''}
              disabled={isRecording}
              onChange={(e) => {
                const ord = orders.find((o) => o.id === e.target.value) || null;
                onSelectOrder(ord ? ord.id : null);
                if (ord) {
                  setScanInput(ord.orderNumber);
                  setSelectedStationId(ord.stationId);
                }
                e.currentTarget.blur();
              }}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500 disabled:opacity-60"
            >
              <option value="">-- Pilih No. Pemesanan --</option>
              {orders.slice(0, 20).map((ord) => (
                <option key={ord.id} value={ord.id}>
                  {ord.orderNumber} · {ord.customerName} ({ord.status === 'waiting' ? 'Menunggu' : ord.status === 'completed' ? 'Selesai' : ord.status === 'flagged' ? 'Kendala' : 'Merekam'})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-800/70 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              {/* Mode Operasional: Rekam Video vs Foto / Capture */}
              <div className="inline-flex items-center p-0.5 bg-slate-950 border border-slate-800 rounded-lg">
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => updateCapturePrefs({ mode: 'video' })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                    capturePrefs.mode === 'video'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Video className="w-3.5 h-3.5" />
                  <span>Mode Video</span>
                </button>
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => updateCapturePrefs({ mode: 'photo' })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                    capturePrefs.mode === 'photo'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Mode Foto / Capture</span>
                </button>
              </div>

              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoUploadDrive}
                  onChange={(e) => {
                    setAutoUploadDrive(e.target.checked);
                    e.currentTarget.blur();
                  }}
                  disabled={isRecording}
                  className="rounded border-slate-700 bg-slate-950 accent-amber-500"
                />
                <span>Simpan otomatis ke Google Drive</span>
              </label>

              <div className="flex items-center gap-2">
                <label
                  htmlFor="packing-quality-select"
                  className="inline-flex items-center gap-1.5 text-slate-400"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                  <span>Kualitas Kamera:</span>
                </label>
                <select
                  id="packing-quality-select"
                  disabled={isRecording}
                  value={qualityPreset}
                  onChange={(e) => {
                    const next = e.target.value as CameraQualityPreset;
                    setQualityPreset(next);
                    setStoredCameraQuality(next);
                    e.currentTarget.blur();
                  }}
                  className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                >
                  {CAMERA_QUALITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] font-mono text-emerald-400 hidden sm:inline">
                  {recordingProfile.detailLabel}
                </span>
              </div>
            </div>

            <a
              href={DEFAULT_DRIVE_FOLDER_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-slate-400 hover:text-amber-400 transition-colors"
            >
              <span>Folder Harian Drive: {formatDailyDriveFolderName()}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          {/* Opsi Foto / Capture */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/60">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-slate-400 font-medium">
                <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                <span>Opsi Foto / Capture:</span>
              </span>
              <select
                aria-label="Sumber Foto Capture"
                value={capturePrefs.source}
                onChange={(e) => {
                  updateCapturePrefs({ source: e.target.value as CaptureSourceOption });
                  e.currentTarget.blur();
                }}
                className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500"
              >
                <option value="dual">Dual-Kamera (Meja + PiP CCTV)</option>
                <option value="main">Kamera Meja Packing Saja</option>
                <option value="secondary">Kamera CCTV Pengawas Saja</option>
              </select>
              <select
                aria-label="Format Foto Capture"
                value={capturePrefs.format}
                onChange={(e) => {
                  updateCapturePrefs({ format: e.target.value as CaptureImageFormat });
                  e.currentTarget.blur();
                }}
                className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500"
              >
                <option value="jpeg">Format JPG (Ringan)</option>
                <option value="png">Format PNG (Tajam)</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={capturePrefs.autoDownload}
                  onChange={(e) => {
                    updateCapturePrefs({ autoDownload: e.target.checked });
                    e.currentTarget.blur();
                  }}
                  className="rounded border-slate-700 bg-slate-950 accent-sky-500"
                />
                <span>Otomatis unduh file foto</span>
              </label>
            </div>

            <span className="text-[11px] text-slate-400 font-mono">
              Tekan <kbd className="px-1.5 py-0.5 bg-slate-950 border border-slate-700 rounded text-sky-300">F</kbd> kapan saja untuk Capture Foto
            </span>
          </div>
        </div>

        {(statusBanner || uploadingDrive) && (
          <div className="text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2 flex flex-wrap items-center justify-between gap-3">
            <span>
              {uploadingDrive
                ? 'Mengunggah rekaman video ke Google Drive...'
                : statusBanner}
            </span>
            <div className="flex items-center gap-3 shrink-0">
              {lastUploadedUrl && (
                <a
                  href={lastUploadedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium whitespace-nowrap"
                >
                  <span>Buka Video di Drive</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {pendingUploadOrder && !uploadingDrive && (
                <button
                  type="button"
                  onClick={handleRetryDriveUpload}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-500 text-slate-950 rounded font-medium hover:bg-amber-400 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  {driveToken ? 'Unggah Ulang ke Drive' : 'Hubungkan & Unggah ke Drive'}
                </button>
              )}
              {activeOrder && activeOrder.status !== 'waiting' && !isRecording && (
                <button
                  onClick={() => onOpenOrderArchive(activeOrder.id)}
                  className="text-amber-400 hover:text-amber-300 font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Buka Hasil Packing
                </button>
              )}
            </div>
          </div>
        )}

        {/* Quick Order Registration Drawer */}
        {showQuickCreate && !isRecording && (
          <form
            onSubmit={handleCreateOrder}
            className="pt-4 border-t border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
          >
            <div className="flex-1 space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs text-slate-400">No. Pemesanan / No. Resi</label>
                {newOrderNumber.trim().length >= 3 && (
                  <span
                    className={`text-[11px] font-mono font-medium ${
                      detectMarketplaceFromCode(newOrderNumber) === 'Shopee'
                        ? 'text-orange-400'
                        : detectMarketplaceFromCode(newOrderNumber) === 'Tokopedia / TikTok Shop'
                        ? 'text-emerald-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {getMarketplaceBadgeText(newOrderNumber)}
                  </span>
                )}
              </div>
              <input
                type="text"
                required
                value={newOrderNumber}
                onChange={(e) => setNewOrderNumber(e.target.value)}
                placeholder="Contoh: 2612162XYBSFNN atau 587840055885989858"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Simpan Pesanan
            </button>
            {formError && (
              <p className="text-xs text-rose-400 sm:self-center">{formError}</p>
            )}
          </form>
        )}
      </div>

      {/* Command & Keyboard Shortcut Banner (Scan -> Spacebar Start/Stop -> Review) */}
      <div
        className={`rounded-xl border px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isRecording
            ? 'bg-rose-950/35 border-rose-700/70'
            : activeOrder &&
              activeOrder.status !== 'completed' &&
              activeOrder.status !== 'flagged'
            ? 'bg-amber-950/25 border-amber-500/60'
            : 'bg-slate-900 border-slate-800'
        }`}
      >
        <div className="flex items-start sm:items-center gap-3">
          <Keyboard
            className={`w-5 h-5 shrink-0 mt-0.5 sm:mt-0 ${
              isRecording
                ? 'text-rose-400'
                : activeOrder &&
                  activeOrder.status !== 'completed' &&
                  activeOrder.status !== 'flagged'
                ? 'text-amber-400'
                : 'text-slate-500'
            }`}
          />
          <div className="space-y-0.5">
            {isRecording && activeOrder ? (
              <>
                <div className="text-sm font-semibold text-rose-200">
                  Sedang Merekam Proses Packing ·{' '}
                  <span className="font-mono text-white">{activeOrder.orderNumber}</span>
                </div>
                <p className="text-xs text-rose-200/80">
                  Scan No. Pemesanan berbeda di atas untuk otomatis stop, simpan &amp; rekam pesanan berikutnya — atau tekan{' '}
                  <kbd className="px-1.5 py-0.5 mx-0.5 bg-slate-950 border border-rose-600/70 rounded font-mono text-[11px] text-white">
                    SPASI
                  </kbd>{' '}
                  untuk stop &amp; review.
                </p>
              </>
            ) : activeOrder &&
              activeOrder.status !== 'completed' &&
              activeOrder.status !== 'flagged' ? (
              <>
                <div className="text-sm font-semibold text-amber-200">
                  Perintah Rekam Packing Siap ·{' '}
                  <span className="font-mono text-white">{activeOrder.orderNumber}</span>{' '}
                  <span className="text-xs font-normal text-amber-300/90">
                    ({getMarketplaceBadgeText(activeOrder.orderNumber)})
                  </span>
                </div>
                <p className="text-xs text-amber-100/80">
                  Tekan tombol{' '}
                  <kbd className="px-1.5 py-0.5 mx-0.5 bg-slate-950 border border-amber-500/70 rounded font-mono text-[11px] text-amber-300">
                    SPASI
                  </kbd>{' '}
                  untuk mulai merekam, atau scan No. Resi baru di atas untuk langsung merekam otomatis.
                </p>
              </>
            ) : (
              <>
                <div className="text-sm font-medium text-slate-200">
                  Siap Scan No. Pemesanan (Auto-Rekam)
                </div>
                <p className="text-xs text-slate-400">
                  Scan barcode atau ketik No. Pemesanan lalu Enter — rekaman otomatis dimulai, dan saat scan resi berbeda video otomatis tersimpan lalu lanjut rekam resi berikutnya.
                </p>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy || !activeStation}
            onClick={handleCaptureSnapshot}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
              !isRecording && capturePrefs.mode === 'photo'
                ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                : 'bg-slate-800 text-slate-100 border border-slate-700 hover:bg-slate-700'
            }`}
          >
            <Camera className="w-4 h-4" />
            Ambil Foto (F)
          </button>

          {!isRecording ? (
            <button
              type="button"
              disabled={
                busy ||
                !activeOrder ||
                !activeStation ||
                activeOrder.status === 'completed' ||
                activeOrder.status === 'flagged'
              }
              onClick={handleStartRecording}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-4 h-4" />
              Mulai Rekam (Spasi)
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={handleStopForReview}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-500 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              Stop &amp; Review (Spasi)
            </button>
          )}
        </div>
      </div>

      {/* Main Dual-Camera Viewport & Sync Controls */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            {/* Viewport Header */}
            <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-800">
              <div className="space-y-0.5">
                <div className="flex items-center gap-3">
                  <h2 className="text-base font-semibold text-slate-100">
                    Pemantauan Dual-Kamera Tersinkron
                  </h2>
                  {isRecording && (
                    <span className="text-xs font-mono font-semibold text-rose-400">
                      REC · {formatDuration(elapsedSec)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 font-mono tabular-nums">
                  {activeStation
                    ? `${activeStation.code} (${activeStation.name}) · ${activeStation.cctvChannelCode} · Offset ${activeStation.syncOffsetMs >= 0 ? '+' : ''}${activeStation.syncOffsetMs} ms`
                    : 'Tidak ada stasiun terpilih'}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !activeStation}
                  onClick={handleCaptureSnapshot}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium bg-slate-800 text-slate-100 border border-slate-700 rounded-lg hover:bg-slate-700 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-sky-400" />
                  Foto / Capture
                </button>
                {!isRecording ? (
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !activeOrder ||
                      !activeStation ||
                      activeOrder.status === 'completed' ||
                      activeOrder.status === 'flagged'
                    }
                    onClick={handleStartRecording}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-4 h-4" />
                    Mulai Rekam (Spasi)
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleStopForReview}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop &amp; Review (Spasi)
                  </button>
                )}
              </div>
            </div>

            {/* Dual 16:9 Cameras with Registered Camera Selectors */}
            {activeStation && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                    <span className="font-medium text-slate-200 truncate">
                      Kamera Meja Packing ({activePackingCam ? activePackingCam.code : activeStation.code})
                    </span>
                    <button
                      type="button"
                      onClick={onGoToCameras}
                      className="text-[11px] text-amber-400 hover:text-amber-300 font-medium whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      + Daftarkan Kamera
                    </button>
                  </div>
                  <select
                    aria-label="Pilih Kamera Meja Packing"
                    disabled={isRecording}
                    value={selectedPackingCamId}
                    onChange={(e) => {
                      setSelectedPackingCamId(e.target.value);
                      e.currentTarget.blur();
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                  >
                    <option value="">
                      Bawaan Stasiun ({activeStation.code} · {activeStation.streamSource === 'webcam' ? 'Webcam' : activeStation.streamSource === 'ip_stream' ? 'Stream IP' : 'Simulasi'})
                    </option>
                    {packingCamOptions.map((cam) => (
                      <option key={cam.id} value={cam.id}>
                        {cam.code} · {cam.name} ({cam.streamSource === 'webcam' ? 'USB/Webcam' : cam.streamSource === 'ip_stream' ? 'IP Stream' : 'Simulasi'})
                      </option>
                    ))}
                  </select>
                  <CameraCanvasFeed
                    role="packing"
                    channelLabel={activePackingCam ? activePackingCam.code : 'PACK-CAM'}
                    stationCode={activeStation.code}
                    orderNumber={activeOrder?.orderNumber}
                    streamSource={activePackingCam ? activePackingCam.streamSource : activeStation.streamSource}
                    deviceId={activePackingCam ? activePackingCam.deviceId : activeStation.packingCamDeviceId}
                    streamUrl={activePackingCam ? activePackingCam.streamUrl : activeStation.streamUrl}
                    isRecording={isRecording}
                    osdWatermark={activeStation.osdWatermark}
                    variantIndex={0}
                    qualityPreset={qualityPreset}
                    onStreamInfo={setPackingStreamInfo}
                    onCanvasReady={(c) => {
                      packingCanvasRef.current = c;
                    }}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                    <span className="font-medium text-slate-200 truncate">
                      CCTV Pengawas ({activeCctvCam ? activeCctvCam.code : activeStation.cctvChannelCode})
                    </span>
                    <span className="font-mono tabular-nums whitespace-nowrap shrink-0">
                      Sync {activeStation.syncOffsetMs >= 0 ? '+' : ''}
                      {activeStation.syncOffsetMs} ms
                    </span>
                  </div>
                  <select
                    aria-label="Pilih Kamera CCTV Pengawas"
                    disabled={isRecording}
                    value={selectedCctvCamId}
                    onChange={(e) => {
                      setSelectedCctvCamId(e.target.value);
                      e.currentTarget.blur();
                    }}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                  >
                    <option value="">
                      Bawaan Stasiun ({activeStation.cctvChannelCode})
                    </option>
                    {cctvCamOptions.map((cam) => (
                      <option key={cam.id} value={cam.id}>
                        {cam.code} · {cam.name} ({cam.streamSource === 'webcam' ? 'USB/Webcam' : cam.streamSource === 'ip_stream' ? 'IP Stream' : 'Simulasi'})
                      </option>
                    ))}
                  </select>
                  <CameraCanvasFeed
                    role="cctv"
                    channelLabel={activeCctvCam ? activeCctvCam.code : activeStation.cctvChannelCode}
                    stationCode={activeStation.code}
                    orderNumber={activeOrder?.orderNumber}
                    streamSource={
                      activeCctvCam
                        ? activeCctvCam.streamSource
                        : activeStation.cctvCamDeviceId
                        ? 'webcam'
                        : activeStation.streamSource
                    }
                    deviceId={activeCctvCam ? activeCctvCam.deviceId : activeStation.cctvCamDeviceId}
                    streamUrl={activeCctvCam ? activeCctvCam.streamUrl : activeStation.streamUrl}
                    isRecording={isRecording}
                    osdWatermark={activeStation.osdWatermark}
                    syncOffsetMs={activeStation.syncOffsetMs}
                    variantIndex={1}
                    qualityPreset={qualityPreset}
                    onCanvasReady={(c) => {
                      cctvCanvasRef.current = c;
                    }}
                  />
                </div>
              </div>
            )}

            {/* Quick Packing Checkpoint Markers */}
            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-slate-400">
                Penanda Tahap Packing (Sinkron ke Timeline CCTV):
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!isRecording}
                  onClick={() => handleLogMarker('scan_resi', 'Scan resi & label pengiriman')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-950 text-slate-200 border border-slate-800 rounded-lg hover:border-amber-500/60 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5 text-amber-400" />
                  Scan Resi
                </button>
                <button
                  type="button"
                  disabled={!isRecording}
                  onClick={() => handleLogMarker('item_check', 'Verifikasi jumlah & kondisi SKU')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-950 text-slate-200 border border-slate-800 rounded-lg hover:border-amber-500/60 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <ClipboardCheck className="w-3.5 h-3.5 text-amber-400" />
                  Cek Barang
                </button>
                <button
                  type="button"
                  disabled={!isRecording}
                  onClick={() => handleLogMarker('bubble_wrap', 'Pelindung bubble wrap terpasang')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-950 text-slate-200 border border-slate-800 rounded-lg hover:border-amber-500/60 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-amber-400" />
                  Bubble Wrap
                </button>
                <button
                  type="button"
                  disabled={!isRecording}
                  onClick={() => handleLogMarker('seal_tape', 'Segel lakban & stiker QC selesai')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-950 text-slate-200 border border-slate-800 rounded-lg hover:border-amber-500/60 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <PackageCheck className="w-3.5 h-3.5 text-amber-400" />
                  Segel Lakban
                </button>
              </div>
            </div>
          </div>

          {/* Captured Snapshots Strip */}
          {sessionSnapshots.length > 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">
                  Foto / Capture Bukti Sesi Ini ({sessionSnapshots.length})
                </h3>
                <span className="text-xs text-slate-400 font-mono">
                  {activeOrder?.orderNumber || 'Capture Cepat'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {sessionSnapshots.map((snap, idx) => {
                  const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
                  const photoName = formatOrderPhotoFileName(
                    snap.orderNumber,
                    idx + 1,
                    ext,
                    snap.capturedAtIso
                  );
                  const driveUrl = photoDriveLinks[snap.id];
                  return (
                    <div
                      key={snap.id}
                      className="bg-slate-950 border border-slate-800 rounded-lg overflow-hidden flex flex-col"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewSnapshot(snap)}
                        className="relative group block w-full cursor-pointer"
                        title="Klik untuk memperbesar foto"
                      >
                        <img
                          src={snap.dataUrl}
                          alt={`Foto bukti ${snap.orderNumber}`}
                          className="w-full aspect-video object-cover"
                        />
                        <span className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-950/75 text-slate-200 opacity-0 group-hover:opacity-100 transition-opacity">
                          <ZoomIn className="w-3.5 h-3.5" />
                        </span>
                      </button>
                      <div className="px-2 py-1.5 text-[11px] font-mono text-slate-400 flex items-center justify-between gap-1">
                        <span className="truncate">{snap.sourceLabel}</span>
                        <span className="uppercase text-sky-400 shrink-0">{ext}</span>
                      </div>
                      <div className="px-2 pb-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => downloadDataUrl(snap.dataUrl, photoName)}
                          className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium bg-slate-800 text-slate-200 rounded hover:bg-slate-700 transition-colors cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          Unduh
                        </button>
                        {driveUrl ? (
                          <a
                            href={driveUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium bg-emerald-950/70 text-emerald-300 border border-emerald-800/70 rounded hover:bg-emerald-900/70"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Drive
                          </a>
                        ) : (
                          <button
                            type="button"
                            disabled={uploadingPhotoId === snap.id}
                            onClick={() =>
                              void uploadSinglePhotoToDrive(snap, activeOrder, idx + 1)
                            }
                            className="inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/40 rounded hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer"
                            title="Unggah foto ini ke Google Drive"
                          >
                            <CloudUpload className="w-3 h-3" />
                            {uploadingPhotoId === snap.id ? '...' : 'Drive'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Panel: Selected Order Details & Live Sync Timeline */}
        <div className="xl:col-span-4 space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100">
                Detail Pesanan Aktif
              </h3>
              {activeOrder && (
                <span
                  className={`text-xs font-medium ${
                    activeOrder.status === 'recording'
                      ? 'text-rose-400'
                      : activeOrder.status === 'completed'
                      ? 'text-emerald-400'
                      : activeOrder.status === 'flagged'
                      ? 'text-rose-400'
                      : 'text-amber-400'
                  }`}
                >
                  {activeOrder.status === 'waiting'
                    ? 'Siap Rekam'
                    : activeOrder.status === 'recording'
                    ? 'Sedang Merekam'
                    : activeOrder.status === 'completed'
                    ? 'Selesai & Terverifikasi'
                    : 'Ditandai Kendala'}
                </span>
              )}
            </div>

            {activeOrder ? (
              <div className="space-y-3 text-sm">
                <div>
                  <div className="text-xs text-slate-400">No. Pemesanan</div>
                  <div className="text-base font-mono font-semibold text-amber-400">
                    {activeOrder.orderNumber}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-slate-400">Platform Resi</div>
                    <div
                      className={`font-medium truncate ${
                        detectMarketplaceFromCode(activeOrder.orderNumber) === 'Shopee'
                          ? 'text-orange-400'
                          : detectMarketplaceFromCode(activeOrder.orderNumber) ===
                            'Tokopedia / TikTok Shop'
                          ? 'text-emerald-400'
                          : 'text-slate-200'
                      }`}
                    >
                      {getMarketplaceBadgeText(activeOrder.orderNumber)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">Ekspedisi / Resi</div>
                    <div className="text-slate-200 font-mono truncate">
                      {activeOrder.courier} {activeOrder.trackingNumber ? `· ${activeOrder.trackingNumber}` : ''}
                    </div>
                  </div>
                </div>

                <div className="text-xs space-y-1">
                  <div className="text-slate-400">
                    Daftar Barang ({activeOrder.itemCount} unit)
                  </div>
                  <p className="text-slate-200 leading-relaxed bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                    {activeOrder.itemSummary}
                  </p>
                </div>

                <div className="text-xs space-y-1">
                  <label htmlFor="session-note" className="text-slate-400 block">
                    Catatan Pengawas / Operator
                  </label>
                  <textarea
                    id="session-note"
                    rows={2}
                    value={sessionNote}
                    onChange={(e) => setSessionNote(e.target.value)}
                    disabled={activeOrder.status === 'completed' || activeOrder.status === 'flagged'}
                    placeholder="Tambahkan catatan kondisi kemasan atau nomor segel..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-500 disabled:opacity-60"
                  />
                </div>

                {(activeOrder.status === 'completed' || activeOrder.status === 'flagged') && (
                  <button
                    type="button"
                    onClick={() => onOpenOrderArchive(activeOrder.id)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-slate-800 text-slate-100 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
                  >
                    <Film className="w-4 h-4 text-amber-400" />
                    Lihat di Hasil Packing
                  </button>
                )}
              </div>
            ) : (
              <div className="py-6 text-center space-y-2 text-xs text-slate-400">
                <Radio className="w-7 h-7 text-slate-600 mx-auto" />
                <p>
                  Scan atau pilih nomor pemesanan di bilah atas untuk menghubungkan rekaman packing dengan CCTV pengawas.
                </p>
              </div>
            )}
          </div>

          {/* Synchronized Timeline Log */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100">
                Log Sinkronisasi Timeline
              </h3>
              <span className="text-xs font-mono text-slate-400">
                {timelineEvents.length} titik
              </span>
            </div>

            {timelineEvents.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                Penanda waktu antara kamera meja dan CCTV pengawas akan tercatat otomatis saat perekaman berjalan.
              </p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {timelineEvents.map((evt) => (
                  <div
                    key={evt.id}
                    className="flex items-start gap-3 text-xs py-2 border-b border-slate-800/70 last:border-0"
                  >
                    <span className="font-mono text-amber-400 shrink-0 tabular-nums">
                      {formatDuration(evt.elapsedSec)}
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-slate-200">{evt.label}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {evt.cctvChannelCode} · {evt.source === 'both' ? 'Dual-Sync' : evt.source}
                      </div>
                    </div>
                    {evt.eventType === 'audit_flag' ? (
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Review Pop-up Modal Before Saving */}
      {pendingReview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-modal-title"
        >
          <div className="w-full max-w-3xl bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Eye className="w-5 h-5 text-amber-400 shrink-0" />
                <div>
                  <h3
                    id="review-modal-title"
                    className="text-base font-semibold text-slate-100"
                  >
                    Review Rekaman Sebelum Disimpan
                  </h3>
                  <p className="text-xs text-slate-400 font-mono">
                    {pendingReview.order.orderNumber} ·{' '}
                    {getMarketplaceBadgeText(pendingReview.order.orderNumber)} · Durasi{' '}
                    {formatDuration(pendingReview.durationSec)}
                  </p>
                </div>
              </div>
              <div className="text-right">
                <div className="text-[11px] text-slate-400">Nama File Tujuan</div>
                <div className="text-xs font-mono text-amber-300">
                  {formatOrderVideoFileName(
                    pendingReview.order.orderNumber,
                    pendingReview.completedAtIso
                  )}
                </div>
              </div>
            </div>

            {/* Video Preview Body */}
            <div className="p-6 space-y-4">
              {pendingReview.blobUrl ? (
                <div className="bg-black border border-slate-800 rounded-lg overflow-hidden">
                  <video
                    src={pendingReview.blobUrl}
                    controls
                    autoPlay
                    playsInline
                    className="w-full aspect-video object-contain bg-black"
                  />
                </div>
              ) : (
                <div className="aspect-video bg-slate-950 border border-slate-800 rounded-lg flex items-center justify-center text-xs text-slate-400">
                  Pratinjau video tidak tersedia untuk rekaman singkat ini.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div className="space-y-1">
                  <label
                    htmlFor="review-note-input"
                    className="block text-xs font-medium text-slate-400"
                  >
                    Catatan Pengawas / Kondisi Paket (Opsional)
                  </label>
                  <textarea
                    id="review-note-input"
                    rows={2}
                    value={sessionNote}
                    onChange={(e) => setSessionNote(e.target.value)}
                    placeholder="Contoh: Barang lengkap, segel lakban rapi..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2 text-xs">
                  <div className="flex justify-between text-slate-400">
                    <span>Stasiun & CCTV</span>
                    <span className="font-mono text-slate-200">
                      {pendingReview.station.code} ↔ {pendingReview.station.cctvChannelCode}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Ukuran Rekaman</span>
                    <span className="font-mono text-slate-200 tabular-nums">
                      {pendingReview.blob
                        ? `${(pendingReview.blob.size / (1024 * 1024)).toFixed(2)} MB`
                        : '0 MB'}
                    </span>
                  </div>
                  <label className="pt-1 border-t border-slate-800 flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoUploadDrive}
                      onChange={(e) => setAutoUploadDrive(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 accent-amber-500"
                    />
                    <span>Otomatis unggah ke Google Drive saat disimpan</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="px-6 py-4 bg-slate-950/70 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={handleDiscardReview}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Buang & Rekam Ulang
              </button>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleConfirmSaveReview('flagged')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-rose-950 text-rose-200 border border-rose-800/80 rounded-lg hover:bg-rose-900 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5" />
                  Tandai Kendala & Simpan
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleConfirmSaveReview('completed')}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {autoUploadDrive ? 'Simpan & Upload ke Drive' : 'Simpan Rekaman'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Photo Preview Lightbox Modal */}
      {previewSnapshot && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewSnapshot(null)}
        >
          <div
            className="w-full max-w-4xl bg-slate-900 border border-slate-700 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-slate-100">
                  Pratinjau Foto / Capture · {previewSnapshot.orderNumber}
                </div>
                <div className="text-xs font-mono text-slate-400">
                  {previewSnapshot.sourceLabel} ·{' '}
                  {new Date(previewSnapshot.capturedAtIso).toLocaleString('id-ID')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewSnapshot(null)}
                className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-black flex justify-center">
              <img
                src={previewSnapshot.dataUrl}
                alt={`Foto ${previewSnapshot.orderNumber}`}
                className="max-h-[70vh] w-full object-contain rounded"
              />
            </div>
            <div className="px-5 py-3.5 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const idx = Math.max(
                    1,
                    sessionSnapshots.findIndex((s) => s.id === previewSnapshot.id) + 1
                  );
                  const ext = getImageExtensionFromDataUrl(
                    previewSnapshot.dataUrl,
                    capturePrefs.format
                  );
                  downloadDataUrl(
                    previewSnapshot.dataUrl,
                    formatOrderPhotoFileName(
                      previewSnapshot.orderNumber,
                      idx,
                      ext,
                      previewSnapshot.capturedAtIso
                    )
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-800 text-slate-100 border border-slate-700 rounded-lg hover:bg-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Unduh Foto
              </button>
              <button
                type="button"
                disabled={uploadingPhotoId === previewSnapshot.id}
                onClick={() => {
                  const idx = Math.max(
                    1,
                    sessionSnapshots.findIndex((s) => s.id === previewSnapshot.id) + 1
                  );
                  void uploadSinglePhotoToDrive(previewSnapshot, activeOrder, idx);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                {uploadingPhotoId === previewSnapshot.id
                  ? 'Mengunggah...'
                  : 'Unggah ke Google Drive'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
