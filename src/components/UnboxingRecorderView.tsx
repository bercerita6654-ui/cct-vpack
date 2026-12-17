import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  HardDrive,
  PackageOpen,
  Play,
  RotateCcw,
  Save,
  ScanBarcode,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  LocalUnboxingRecord,
  PackingCamera,
  SnapshotRecord,
  StreamSource,
  UnboxingCondition,
} from '../types/packing';
import {
  deleteUnboxingRecord,
  listUnboxingRecords,
  saveUnboxingRecord,
} from '../lib/mediaVault';
import { formatOrderVideoFileName } from '../lib/googleDrive';
import {
  detectMarketplaceFromCode,
  getMarketplaceBadgeText,
} from '../lib/orderDetection';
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
  downloadDataUrl,
  formatOrderPhotoFileName,
  getImageExtensionFromDataUrl,
  getStoredCapturePrefs,
  setStoredCapturePrefs,
} from '../lib/capturePhoto';
import { CameraCanvasFeed } from './CameraCanvasFeed';

interface UnboxingRecorderViewProps {
  operatorName: string;
  cameras: PackingCamera[];
  onGoToCameras: () => void;
}

interface PendingUnboxingReview {
  orderNumber: string;
  blob: Blob | null;
  blobUrl: string | null;
  mimeType: string;
  durationSec: number;
  cameraLabel: string;
  snapshots: SnapshotRecord[];
  recordedAtIso: string;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function toLocalDateKey(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toLocaleDateString('id-ID')} ${d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function drawUnboxingCompositorFrame(
  comp: HTMLCanvasElement | null,
  mainCanvas: HTMLCanvasElement | null,
  pipCanvas: HTMLCanvasElement | null
) {
  if (!comp || !mainCanvas) return;
  const ctx = comp.getContext('2d');
  if (!ctx) return;

  const w = comp.width;
  const h = comp.height;
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, w, h);

  // Main 16:9 unboxing camera full-frame
  ctx.drawImage(mainCanvas, 0, 0, w, h);

  // Optional secondary 16:9 PiP camera above the bottom OSD bar
  if (pipCanvas) {
    const pipW = Math.round(w * 0.3);
    const pipH = Math.round((pipW * 9) / 16);
    const pipX = w - pipW - Math.round(w * 0.0156);
    const pipY = h - pipH - Math.round(h * 0.111);
    const framePad = Math.max(3, Math.round(w * 0.0032));

    ctx.fillStyle = 'rgba(9, 13, 22, 0.92)';
    ctx.fillRect(pipX - framePad, pipY - framePad, pipW + framePad * 2, pipH + framePad * 2);
    ctx.drawImage(pipCanvas, pipX, pipY, pipW, pipH);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = Math.max(2, Math.round(w * 0.0016));
    ctx.strokeRect(pipX - 1, pipY - 1, pipW + 2, pipH + 2);
  }
}

export const UnboxingRecorderView: React.FC<UnboxingRecorderViewProps> = ({
  operatorName,
  cameras,
  onGoToCameras,
}) => {
  const [scanInput, setScanInput] = useState('');
  const [activeOrderNumber, setActiveOrderNumber] = useState('');
  const [selectedCamKey, setSelectedCamKey] = useState<string>('default_webcam');
  const [selectedPipCamKey, setSelectedPipCamKey] = useState<string>('none');
  const [osdWatermark, setOsdWatermark] = useState(true);
  const [qualityPreset, setQualityPreset] = useState<CameraQualityPreset>(() =>
    getStoredCameraQuality()
  );
  const [mainStreamInfo, setMainStreamInfo] = useState<ActiveCameraStreamInfo | null>(null);
  const [capturePrefs, setCapturePrefs] = useState<CapturePreferences>(() =>
    getStoredCapturePrefs('unboxing')
  );
  const [previewSnapshot, setPreviewSnapshot] = useState<SnapshotRecord | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [sessionSnapshots, setSessionSnapshots] = useState<SnapshotRecord[]>([]);
  const [statusBanner, setStatusBanner] = useState('');

  const [pendingReview, setPendingReview] = useState<PendingUnboxingReview | null>(null);
  const [reviewCondition, setReviewCondition] = useState<UnboxingCondition>('complete');
  const [reviewNotes, setReviewNotes] = useState('');
  const [savingLocal, setSavingLocal] = useState(false);

  // Local archive state (IndexedDB only)
  const [records, setRecords] = useState<LocalUnboxingRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [conditionFilter, setConditionFilter] = useState<'all' | UnboxingCondition>('all');
  const [playbackUrl, setPlaybackUrl] = useState('');

  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const startTimeRef = useRef<number>(0);
  const elapsedRef = useRef<number>(0);
  const pendingReviewUrlRef = useRef<string | null>(null);
  const scanInputRef = useRef<HTMLInputElement | null>(null);

  const recordingProfile = useMemo(
    () => resolveRecordingProfile(qualityPreset, mainStreamInfo),
    [qualityPreset, mainStreamInfo]
  );

  const updateCapturePrefs = (patch: Partial<CapturePreferences>) => {
    setCapturePrefs((prev) => {
      const next = { ...prev, ...patch };
      setStoredCapturePrefs(next, 'unboxing');
      return next;
    });
  };

  const activeCameras = useMemo(() => cameras.filter((c) => c.isActive), [cameras]);

  // Default to first active registered camera when available
  useEffect(() => {
    if (
      selectedCamKey === 'default_webcam' &&
      activeCameras.length > 0
    ) {
      setSelectedCamKey(activeCameras[0].id);
    }
  }, [activeCameras, selectedCamKey]);

  const resolvedMainCamera = useMemo(() => {
    if (selectedCamKey === 'default_webcam') {
      return {
        label: 'Kamera Unboxing Utama',
        code: 'UNBOX-CAM-01',
        streamSource: 'webcam' as StreamSource,
        deviceId: '',
        streamUrl: '',
      };
    }
    if (selectedCamKey === 'simulation_demo') {
      return {
        label: 'Simulasi Meja Unboxing',
        code: 'SIM-UNBOX',
        streamSource: 'simulation' as StreamSource,
        deviceId: '',
        streamUrl: '',
      };
    }
    const found = activeCameras.find((c) => c.id === selectedCamKey);
    if (found) {
      return {
        label: found.name,
        code: found.code,
        streamSource: found.streamSource,
        deviceId: found.deviceId,
        streamUrl: found.streamUrl,
      };
    }
    return {
      label: 'Kamera Unboxing Utama',
      code: 'UNBOX-CAM-01',
      streamSource: 'webcam' as StreamSource,
      deviceId: '',
      streamUrl: '',
    };
  }, [selectedCamKey, activeCameras]);

  const resolvedPipCamera = useMemo(() => {
    if (selectedPipCamKey === 'none') return null;
    const found = activeCameras.find((c) => c.id === selectedPipCamKey);
    if (!found) return null;
    return {
      label: found.name,
      code: found.code,
      streamSource: found.streamSource,
      deviceId: found.deviceId,
      streamUrl: found.streamUrl,
    };
  }, [selectedPipCamKey, activeCameras]);

  const refreshLocalRecords = async (preferId?: string) => {
    try {
      const list = await listUnboxingRecords();
      setRecords(list);
      if (preferId) {
        setSelectedRecordId(preferId);
      } else if (!selectedRecordId && list.length > 0) {
        setSelectedRecordId(list[0].id);
      }
    } finally {
      setLoadingRecords(false);
    }
  };

  useEffect(() => {
    void refreshLocalRecords();
    return () => {
      if (pendingReviewUrlRef.current) {
        URL.revokeObjectURL(pendingReviewUrlRef.current);
      }
    };
  }, []);

  // Compositor draw loop & timer while recording
  useEffect(() => {
    if (!isRecording) return;

    const timer = window.setInterval(() => {
      const secs = Math.floor((Date.now() - startTimeRef.current) / 1000);
      elapsedRef.current = secs;
      setElapsedSec(secs);
    }, 250);

    let rafId = 0;
    const drawLoop = () => {
      drawUnboxingCompositorFrame(
        compositorCanvasRef.current,
        mainCanvasRef.current,
        resolvedPipCamera ? pipCanvasRef.current : null
      );
      rafId = requestAnimationFrame(drawLoop);
    };
    rafId = requestAnimationFrame(drawLoop);

    return () => {
      clearInterval(timer);
      cancelAnimationFrame(rafId);
    };
  }, [isRecording, resolvedPipCamera]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((rec) => {
      if (conditionFilter !== 'all' && rec.condition !== conditionFilter) return false;
      if (dateFrom || dateTo) {
        const dt = new Date(rec.recordedAtIso);
        if (Number.isNaN(dt.getTime())) return false;
        const key = toLocalDateKey(dt);
        if (dateFrom && key < dateFrom) return false;
        if (dateTo && key > dateTo) return false;
      }
      if (!q) return true;
      const platformText = getMarketplaceBadgeText(rec.orderNumber).toLowerCase();
      return (
        rec.orderNumber.toLowerCase().includes(q) ||
        rec.notes.toLowerCase().includes(q) ||
        rec.operatorName.toLowerCase().includes(q) ||
        platformText.includes(q)
      );
    });
  }, [records, searchQuery, dateFrom, dateTo, conditionFilter]);

  const selectedRecord = useMemo(
    () => records.find((r) => r.id === selectedRecordId) || null,
    [records, selectedRecordId]
  );

  useEffect(() => {
    if (selectedRecord && records.some((r) => r.id === selectedRecord.id)) {
      return;
    }
    setSelectedRecordId(filteredRecords[0]?.id || records[0]?.id || null);
  }, [records, filteredRecords, selectedRecord]);

  useEffect(() => {
    if (!selectedRecord?.videoBlob) {
      setPlaybackUrl('');
      return;
    }
    const url = URL.createObjectURL(selectedRecord.videoBlob);
    setPlaybackUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [selectedRecord?.id, selectedRecord?.videoBlob]);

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

  const startUnboxingRecording = (orderCode: string) => {
    const clean = orderCode.trim();
    if (!clean) {
      setStatusBanner('Masukkan atau scan No. Resi / No. Pemesanan terlebih dahulu.');
      return;
    }

    setActiveOrderNumber(clean);
    setSessionSnapshots([]);
    elapsedRef.current = 0;
    setElapsedSec(0);
    startTimeRef.current = Date.now();
    recordedChunksRef.current = [];

    const comp = compositorCanvasRef.current;
    if (comp && typeof MediaRecorder !== 'undefined') {
      comp.width = recordingProfile.width;
      comp.height = recordingProfile.height;
      const stream = comp.captureStream(recordingProfile.fps);
      const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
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
    setStatusBanner(
      `Sedang merekam video unboxing untuk ${clean} (hanya tersimpan di lokal perangkat).`
    );
  };

  const stopAndAutoSaveUnboxing = async (): Promise<{
    prevOrder: string;
    durationSec: number;
  } | null> => {
    if (!isRecording || !activeOrderNumber) return null;
    const prevOrder = activeOrderNumber;
    const finalDuration = Math.max(1, elapsedRef.current);
    const snapshotsCopy = [...sessionSnapshots];
    const camLabel = resolvedPipCamera
      ? `${resolvedMainCamera.code} + ${resolvedPipCamera.code}`
      : resolvedMainCamera.code;

    const { blob, mimeType } = await stopRecorderOnly();
    mediaRecorderRef.current = null;
    recordedChunksRef.current = [];
    setIsRecording(false);

    const rec: LocalUnboxingRecord = {
      id: `unbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      orderNumber: prevOrder,
      condition: 'complete',
      notes: 'Tersimpan otomatis saat scan resi unboxing berikutnya.',
      operatorName,
      cameraLabel: camLabel,
      durationSec: finalDuration,
      snapshots: snapshotsCopy,
      videoBlob: blob ?? undefined,
      mimeType,
      recordedAtIso: new Date().toISOString(),
    };
    await saveUnboxingRecord(rec);
    await refreshLocalRecords(rec.id);

    return { prevOrder, durationSec: finalDuration };
  };

  const handleScanOrStart = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const targetCode = (scanInput.trim() || activeOrderNumber.trim()).trim();
    if (!targetCode) {
      setStatusBanner('Scan barcode atau ketik No. Resi / No. Pemesanan untuk mulai rekam unboxing.');
      scanInputRef.current?.focus();
      return;
    }

    if (pendingReview) {
      setStatusBanner('Selesaikan pop-up review video unboxing saat ini sebelum merekam lagi.');
      return;
    }

    if (capturePrefs.mode === 'photo' && !isRecording) {
      setActiveOrderNumber(targetCode);
      setScanInput('');
      await captureUnboxingPhoto(targetCode, { saveStandaloneLocal: true });
      scanInputRef.current?.focus();
      return;
    }

    if (isRecording) {
      if (targetCode.toLowerCase() === activeOrderNumber.trim().toLowerCase()) {
        setStatusBanner(
          `Rekaman unboxing ${activeOrderNumber} sedang berjalan. Tekan Spasi untuk stop & review, atau scan resi berbeda untuk lanjut otomatis.`
        );
        setScanInput('');
        return;
      }

      const prevSaved = await stopAndAutoSaveUnboxing();
      setScanInput('');
      startUnboxingRecording(targetCode);
      if (prevSaved) {
        setStatusBanner(
          `Unboxing ${prevSaved.prevOrder} (${formatDuration(
            prevSaved.durationSec
          )}) tersimpan di lokal. Otomatis mulai rekam unboxing ${targetCode}.`
        );
      }
      return;
    }

    setScanInput('');
    startUnboxingRecording(targetCode);
  };

  const handleStopForReview = async () => {
    if (!isRecording || !activeOrderNumber) return;
    const finalDuration = Math.max(1, elapsedRef.current);
    const { blob, mimeType } = await stopRecorderOnly();
    mediaRecorderRef.current = null;
    recordedChunksRef.current = [];
    setIsRecording(false);

    if (pendingReviewUrlRef.current) {
      URL.revokeObjectURL(pendingReviewUrlRef.current);
      pendingReviewUrlRef.current = null;
    }
    const blobUrl = blob ? URL.createObjectURL(blob) : null;
    pendingReviewUrlRef.current = blobUrl;

    const camLabel = resolvedPipCamera
      ? `${resolvedMainCamera.code} + ${resolvedPipCamera.code}`
      : resolvedMainCamera.code;

    setReviewCondition('complete');
    setReviewNotes('');
    setPendingReview({
      orderNumber: activeOrderNumber,
      blob,
      blobUrl,
      mimeType,
      durationSec: finalDuration,
      cameraLabel: camLabel,
      snapshots: [...sessionSnapshots],
      recordedAtIso: new Date().toISOString(),
    });
    setStatusBanner(
      `Rekaman unboxing ${activeOrderNumber} berhenti (${formatDuration(finalDuration)}). Tinjau video sebelum disimpan ke lokal.`
    );
  };

  const clearPendingReview = () => {
    if (pendingReviewUrlRef.current) {
      URL.revokeObjectURL(pendingReviewUrlRef.current);
      pendingReviewUrlRef.current = null;
    }
    setPendingReview(null);
  };

  const handleConfirmSaveLocal = async () => {
    if (!pendingReview) return;
    setSavingLocal(true);
    try {
      const rec: LocalUnboxingRecord = {
        id: `unbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        orderNumber: pendingReview.orderNumber,
        condition: reviewCondition,
        notes: reviewNotes.trim(),
        operatorName,
        cameraLabel: pendingReview.cameraLabel,
        durationSec: pendingReview.durationSec,
        snapshots: pendingReview.snapshots,
        videoBlob: pendingReview.blob ?? undefined,
        mimeType: pendingReview.mimeType,
        recordedAtIso: pendingReview.recordedAtIso,
      };
      await saveUnboxingRecord(rec);
      await refreshLocalRecords(rec.id);
      setStatusBanner(
        `Video unboxing ${rec.orderNumber} (${formatDuration(
          rec.durationSec
        )}) tersimpan di penyimpanan lokal perangkat (tidak diunggah ke Google Drive).`
      );
      clearPendingReview();
    } finally {
      setSavingLocal(false);
    }
  };

  const handleRetake = () => {
    if (!pendingReview) return;
    const orderNum = pendingReview.orderNumber;
    clearPendingReview();
    startUnboxingRecording(orderNum);
  };

  const captureUnboxingPhoto = async (
    explicitOrderCode?: string,
    options?: { saveStandaloneLocal?: boolean }
  ) => {
    const capture = captureFrameDataUrl({
      compositorCanvas: compositorCanvasRef.current,
      mainCanvas: mainCanvasRef.current,
      secondaryCanvas: resolvedPipCamera ? pipCanvasRef.current : null,
      drawDualFrame: drawUnboxingCompositorFrame,
      source: capturePrefs.source,
      format: capturePrefs.format,
      targetWidth: recordingProfile.width,
      targetHeight: recordingProfile.height,
    });

    if (!capture) {
      setStatusBanner('Kamera unboxing belum siap untuk mengambil foto.');
      return;
    }

    const targetCode = (
      explicitOrderCode ||
      activeOrderNumber.trim() ||
      scanInput.trim() ||
      `UNBOX-FOTO-${new Date()
        .toLocaleTimeString('id-ID', { hour12: false })
        .replace(/[:.]/g, '')}`
    ).trim();

    const sourceLabel =
      capture.usedSource === 'secondary' && resolvedPipCamera
        ? resolvedPipCamera.code
        : capture.usedSource === 'dual' && resolvedPipCamera
        ? `${resolvedMainCamera.code} + ${resolvedPipCamera.code}`
        : resolvedMainCamera.code;

    const nowIso = new Date().toISOString();
    const snap: SnapshotRecord = {
      id: `usnap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      orderNumber: targetCode,
      elapsedSec: isRecording ? elapsedRef.current : 0,
      capturedAtIso: nowIso,
      sourceLabel,
      dataUrl: capture.dataUrl,
    };

    const nextIdx = sessionSnapshots.length + 1;
    if (capturePrefs.autoDownload) {
      const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
      downloadDataUrl(
        snap.dataUrl,
        formatOrderPhotoFileName(targetCode, nextIdx, ext, nowIso, 'UNBOXING')
      );
    }

    setSessionSnapshots((prev) => [...prev, snap]);

    // When NOT recording, persist local photo documentation straight to IndexedDB (never Drive)
    if (!isRecording && (options?.saveStandaloneLocal || capturePrefs.mode === 'photo' || explicitOrderCode || activeOrderNumber.trim() || scanInput.trim())) {
      const existingPhotoRec = records.find(
        (r) =>
          !r.videoBlob &&
          r.orderNumber.toLowerCase() === targetCode.toLowerCase() &&
          r.recordedAtIso.slice(0, 10) === nowIso.slice(0, 10)
      );

      if (existingPhotoRec) {
        const updatedRec: LocalUnboxingRecord = {
          ...existingPhotoRec,
          snapshots: [...existingPhotoRec.snapshots, snap],
          recordedAtIso: nowIso,
        };
        await saveUnboxingRecord(updatedRec);
        await refreshLocalRecords(updatedRec.id);
      } else {
        const newRec: LocalUnboxingRecord = {
          id: `unbox_foto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          orderNumber: targetCode,
          condition: 'complete',
          notes: 'Dokumentasi Foto / Capture Unboxing (Lokal)',
          operatorName,
          cameraLabel: sourceLabel,
          durationSec: 0,
          snapshots: [snap],
          recordedAtIso: nowIso,
        };
        await saveUnboxingRecord(newRec);
        await refreshLocalRecords(newRec.id);
      }

      setStatusBanner(
        `Foto unboxing ${targetCode} (${sourceLabel}) tersimpan di arsip lokal perangkat.${capturePrefs.autoDownload ? ' File foto diunduh otomatis.' : ''}`
      );
      return;
    }

    setStatusBanner(
      `Foto bukti unboxing ${targetCode} diambil (${formatDuration(elapsedRef.current)}).`
    );
  };

  const handleCaptureSnapshot = () => {
    void captureUnboxingPhoto();
  };

  const handleDeleteLocalRecord = async (rec: LocalUnboxingRecord) => {
    await deleteUnboxingRecord(rec.id);
    if (selectedRecordId === rec.id) {
      setSelectedRecordId(null);
    }
    await refreshLocalRecords();
    setStatusBanner(`Rekaman unboxing lokal ${rec.orderNumber} telah dihapus.`);
  };

  // Spacebar & KeyF shortcut for unboxing recording / photo capture
  const shortcutRef = useRef<{
    isRecording: boolean;
    hasOrder: boolean;
    hasPendingReview: boolean;
    captureMode: CapturePreferences['mode'];
    onStart: () => void;
    onStop: () => void;
    onCapturePhoto: () => void;
  }>({
    isRecording: false,
    hasOrder: false,
    hasPendingReview: false,
    captureMode: 'video',
    onStart: () => {},
    onStop: () => {},
    onCapturePhoto: () => {},
  });

  shortcutRef.current = {
    isRecording,
    hasOrder: Boolean(scanInput.trim() || activeOrderNumber.trim()),
    hasPendingReview: Boolean(pendingReview),
    captureMode: capturePrefs.mode,
    onStart: () => {
      void handleScanOrStart();
    },
    onStop: () => {
      void handleStopForReview();
    },
    onCapturePhoto: () => {
      void captureUnboxingPhoto();
    },
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (shortcutRef.current.hasPendingReview) return;

      if (e.code === 'KeyF') {
        e.preventDefault();
        shortcutRef.current.onCapturePhoto();
        return;
      }

      if (e.code !== 'Space') return;
      if (shortcutRef.current.isRecording) {
        e.preventDefault();
        shortcutRef.current.onStop();
      } else if (shortcutRef.current.captureMode === 'photo') {
        e.preventDefault();
        shortcutRef.current.onCapturePhoto();
      } else if (shortcutRef.current.hasOrder) {
        e.preventDefault();
        shortcutRef.current.onStart();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const currentCodePreview = scanInput.trim() || activeOrderNumber.trim();
  const detectedPlatform = currentCodePreview
    ? detectMarketplaceFromCode(currentCodePreview)
    : null;

  return (
    <div className="space-y-6">
      {/* Hidden 16:9 Compositor Canvas (Adaptive WebM Resolution) */}
      <canvas
        ref={compositorCanvasRef}
        width={recordingProfile.width}
        height={recordingProfile.height}
        className="hidden"
      />

      {/* Top Controls & Local-Only Storage Notice */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <PackageOpen className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Studio Rekam Video Unboxing Paket
              </h2>
              <p className="text-xs text-slate-400">
                Khusus perekaman pembukaan paket retur / barang masuk · rasio 16:9 WebM
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-sky-950/60 border border-sky-800/70 text-xs text-sky-300 font-medium">
            <HardDrive className="w-3.5 h-3.5" />
            <span>Hanya Tersimpan Lokal · Tidak Diunggah ke Google Drive</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
          <form onSubmit={handleScanOrStart} className="lg:col-span-6 space-y-1.5">
            <label
              htmlFor="unboxing-scan-input"
              className="block text-xs font-medium text-slate-400"
            >
              Scan Barcode / Masukkan No. Resi Unboxing
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <ScanBarcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="unboxing-scan-input"
                  ref={scanInputRef}
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="Scan resi Shopee / Tokopedia / TikTok untuk mulai unboxing..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-sky-500 text-slate-950 rounded-lg hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {capturePrefs.mode === 'photo' && !isRecording ? (
                  <Camera className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>
                  {isRecording
                    ? 'Ganti & Rekam Baru'
                    : capturePrefs.mode === 'photo'
                    ? 'Scan & Capture Foto'
                    : 'Mulai Rekam'}
                </span>
              </button>
            </div>
            {currentCodePreview && (
              <div className="text-[11px] flex items-center gap-2 pt-0.5">
                <span className="text-slate-400 font-mono">Resi aktif: {currentCodePreview}</span>
                {detectedPlatform && (
                  <span
                    className={`font-medium ${
                      detectedPlatform === 'Shopee'
                        ? 'text-orange-400'
                        : detectedPlatform === 'Tokopedia / TikTok Shop'
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                    }`}
                  >
                    · {getMarketplaceBadgeText(currentCodePreview)}
                  </span>
                )}
              </div>
            )}
          </form>

          <div className="lg:col-span-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="unboxing-cam-select"
                className="block text-xs font-medium text-slate-400"
              >
                Kamera Unboxing (Utama)
              </label>
              <button
                type="button"
                onClick={onGoToCameras}
                className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                Daftar Kamera
              </button>
            </div>
            <select
              id="unboxing-cam-select"
              disabled={isRecording}
              value={selectedCamKey}
              onChange={(e) => setSelectedCamKey(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500 disabled:opacity-60"
            >
              {activeCameras.map((cam) => (
                <option key={cam.id} value={cam.id}>
                  {cam.code} · {cam.name}
                </option>
              ))}
              <option value="default_webcam">Kamera Utama Perangkat (Webcam)</option>
              <option value="simulation_demo">Mode Simulasi Meja (Demo)</option>
            </select>
          </div>

          <div className="lg:col-span-3 space-y-1.5">
            <label
              htmlFor="unboxing-pip-select"
              className="block text-xs font-medium text-slate-400"
            >
              Kamera Kedua (PiP Opsional)
            </label>
            <select
              id="unboxing-pip-select"
              disabled={isRecording}
              value={selectedPipCamKey}
              onChange={(e) => setSelectedPipCamKey(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500 disabled:opacity-60"
            >
              <option value="none">Tanpa Kamera Kedua (1 Kamera Penuh)</option>
              {activeCameras
                .filter((cam) => cam.id !== selectedCamKey)
                .map((cam) => (
                  <option key={cam.id} value={cam.id}>
                    {cam.code} · {cam.name}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-800/80 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <div className="inline-flex items-center p-0.5 bg-slate-950 border border-slate-800 rounded-lg">
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => updateCapturePrefs({ mode: 'video' })}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                    capturePrefs.mode === 'video'
                      ? 'bg-sky-500 text-slate-950'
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
                      ? 'bg-emerald-500 text-slate-950'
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
                  checked={osdWatermark}
                  onChange={(e) => {
                    setOsdWatermark(e.target.checked);
                    e.currentTarget.blur();
                  }}
                  disabled={isRecording}
                  className="rounded border-slate-700 bg-slate-950 accent-sky-500"
                />
                <span>Tampilkan watermark tanggal &amp; no. resi</span>
              </label>

              <div className="flex items-center gap-2">
                <label
                  htmlFor="unboxing-quality-select"
                  className="inline-flex items-center gap-1.5 text-slate-400"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                  <span>Kualitas Kamera:</span>
                </label>
                <select
                  id="unboxing-quality-select"
                  disabled={isRecording}
                  value={qualityPreset}
                  onChange={(e) => {
                    const next = e.target.value as CameraQualityPreset;
                    setQualityPreset(next);
                    setStoredCameraQuality(next);
                    e.currentTarget.blur();
                  }}
                  className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-sky-500 disabled:opacity-60"
                >
                  {CAMERA_QUALITY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isRecording && (
                <span className="inline-flex items-center gap-2 px-3 py-1 bg-rose-950/70 border border-rose-800 rounded-lg text-xs font-mono text-rose-300 tabular-nums">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                  REC UNBOXING · {formatDuration(elapsedSec)}
                </span>
              )}
            </div>
          </div>

          {/* Opsi Foto / Capture Unboxing (Lokal) */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/60">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-slate-400 font-medium">
                <Camera className="w-3.5 h-3.5 text-sky-400" />
                <span>Opsi Foto / Capture:</span>
              </span>
              <select
                aria-label="Sumber Foto Unboxing"
                value={capturePrefs.source}
                onChange={(e) => {
                  updateCapturePrefs({ source: e.target.value as CaptureSourceOption });
                  e.currentTarget.blur();
                }}
                className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-sky-500"
              >
                <option value="dual">Dual-Kamera (Utama + PiP)</option>
                <option value="main">Kamera Utama Saja</option>
                {resolvedPipCamera && (
                  <option value="secondary">Kamera Kedua (PiP) Saja</option>
                )}
              </select>
              <select
                aria-label="Format Foto Unboxing"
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

            <span className="text-slate-400 font-mono text-[11px]">
              Shortcut: <kbd className="px-1.5 py-0.5 bg-slate-950 border border-slate-700 rounded text-sky-300">Spasi</kbd> rekam /{' '}
              <kbd className="px-1.5 py-0.5 bg-slate-950 border border-slate-700 rounded text-emerald-300">F</kbd> capture foto
            </span>
          </div>
        </div>

        {statusBanner && (
          <div className="text-xs text-slate-200 bg-slate-950 border border-slate-800 rounded-lg px-3.5 py-2">
            {statusBanner}
          </div>
        )}
      </div>

      {/* Live Unboxing Camera + Action Bar */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
              <Camera className="w-4 h-4 text-sky-400" />
              <span>{resolvedMainCamera.label}</span>
              <span className="text-slate-500 font-mono">({resolvedMainCamera.code})</span>
            </div>
            <span className="text-[11px] font-mono text-emerald-400">
              {recordingProfile.shortLabel} · 16:9 WebM Lokal
            </span>
          </div>

          <CameraCanvasFeed
            role="packing"
            channelLabel="UNBOXING"
            stationCode={resolvedMainCamera.code}
            orderNumber={activeOrderNumber || scanInput.trim() || undefined}
            streamSource={resolvedMainCamera.streamSource}
            deviceId={resolvedMainCamera.deviceId}
            streamUrl={resolvedMainCamera.streamUrl}
            isRecording={isRecording}
            osdWatermark={osdWatermark}
            orderPrefix="UNBOXING"
            emptyOrderText="SIAP REKAM UNBOXING"
            qualityPreset={qualityPreset}
            onStreamInfo={setMainStreamInfo}
            onCanvasReady={(c) => {
              mainCanvasRef.current = c;
            }}
          />

          {resolvedPipCamera && (
            <div className="pt-1 space-y-1.5">
              <div className="text-[11px] text-slate-400 font-mono">
                Kamera Kedua (PiP): {resolvedPipCamera.code} · {resolvedPipCamera.label}
              </div>
              <CameraCanvasFeed
                role="cctv"
                channelLabel="UNBOXING-PIP"
                stationCode={resolvedPipCamera.code}
                orderNumber={activeOrderNumber || undefined}
                streamSource={resolvedPipCamera.streamSource}
                deviceId={resolvedPipCamera.deviceId}
                streamUrl={resolvedPipCamera.streamUrl}
                isRecording={isRecording}
                osdWatermark={osdWatermark}
                orderPrefix="UNBOXING"
                emptyOrderText="KAMERA KEDUA"
                qualityPreset={qualityPreset}
                compact
                onCanvasReady={(c) => {
                  pipCanvasRef.current = c;
                }}
              />
            </div>
          )}

          {/* Primary Recorder & Capture Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              {!isRecording ? (
                <button
                  type="button"
                  onClick={() => void handleScanOrStart()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-sky-500 text-slate-950 rounded-lg hover:bg-sky-400 transition-colors cursor-pointer"
                >
                  {capturePrefs.mode === 'photo' ? (
                    <Camera className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {capturePrefs.mode === 'photo'
                      ? 'Capture & Simpan Foto'
                      : 'Mulai Rekam Unboxing'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStopForReview()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-500 transition-colors cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Stop &amp; Review (Spasi)</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleCaptureSnapshot}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 text-slate-100 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5 text-emerald-400" />
                <span>Ambil Foto (F) ({sessionSnapshots.length})</span>
              </button>
            </div>

            <div className="text-[11px] font-mono text-slate-400">
              {records.length} item tersimpan lokal
            </div>
          </div>

          {sessionSnapshots.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2">
              {sessionSnapshots.map((snap, idx) => {
                const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
                const fileName = formatOrderPhotoFileName(
                  snap.orderNumber,
                  idx + 1,
                  ext,
                  snap.capturedAtIso,
                  'UNBOXING'
                );
                return (
                  <div
                    key={snap.id}
                    className="bg-slate-950 border border-slate-800 rounded-lg overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewSnapshot(snap)}
                      className="relative group block w-full cursor-pointer"
                      title="Klik untuk memperbesar foto"
                    >
                      <img
                        src={snap.dataUrl}
                        alt={`Foto unboxing ${snap.orderNumber}`}
                        className="w-full aspect-video object-cover"
                      />
                      <span className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-950/75 text-slate-200 opacity-0 group-hover:opacity-100 transition-opacity">
                        <ZoomIn className="w-3 h-3" />
                      </span>
                    </button>
                    <div className="px-2 py-1.5 text-[10px] font-mono text-slate-400 flex items-center justify-between gap-1">
                      <span className="truncate">{snap.sourceLabel}</span>
                      <button
                        type="button"
                        onClick={() => downloadDataUrl(snap.dataUrl, fileName)}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer shrink-0"
                        title="Unduh foto ini"
                      >
                        <Download className="w-3 h-3" />
                        <span className="uppercase">{ext}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Local Unboxing Archive List + Playback */}
        <div className="xl:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Video className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Arsip Video Unboxing Lokal
              </h3>
            </div>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {filteredRecords.length} rekaman
            </span>
          </div>

          {/* Search & Date Filter */}
          <div className="space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari No. Resi / catatan unboxing..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                title="Dari tanggal"
                className="px-2 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-[11px] font-mono text-slate-200 focus:outline-none focus:border-sky-500"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                title="Sampai tanggal"
                className="px-2 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-[11px] font-mono text-slate-200 focus:outline-none focus:border-sky-500"
              />
              <select
                value={conditionFilter}
                onChange={(e) => setConditionFilter(e.target.value as 'all' | UnboxingCondition)}
                className="px-2 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-[11px] text-slate-200 focus:outline-none focus:border-sky-500"
              >
                <option value="all">Semua Kondisi</option>
                <option value="complete">Sesuai / Lengkap</option>
                <option value="issue">Ada Masalah</option>
              </select>
            </div>
          </div>

          {/* Records List */}
          {loadingRecords ? (
            <div className="py-8 text-center text-xs text-slate-400 font-mono">
              Memuat rekaman unboxing lokal...
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 space-y-1">
              <PackageOpen className="w-7 h-7 text-slate-600 mx-auto" />
              <p>Belum ada video unboxing tersimpan secara lokal.</p>
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/70 border border-slate-800 rounded-lg">
              {filteredRecords.map((rec) => {
                const isSel = rec.id === selectedRecord?.id;
                const badge = getMarketplaceBadgeText(rec.orderNumber);
                return (
                  <div
                    key={rec.id}
                    onClick={() => setSelectedRecordId(rec.id)}
                    className={`px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      isSel ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-semibold text-sky-300 truncate">
                          {rec.orderNumber}
                        </span>
                        <span
                          className={`text-[10px] font-medium ${
                            rec.condition === 'complete'
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {rec.condition === 'complete' ? 'Sesuai' : 'Bermasalah'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">
                        {formatDateTime(rec.recordedAtIso)} · {formatDuration(rec.durationSec)} ·{' '}
                        {badge}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteLocalRecord(rec);
                      }}
                      title={`Hapus rekaman lokal ${rec.orderNumber}`}
                      className="p-1.5 text-rose-400 hover:text-rose-200 hover:bg-rose-950/60 rounded-md transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Selected Unboxing Playback */}
          {selectedRecord && (
            <div className="pt-3 border-t border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-mono font-semibold text-slate-100">
                    {selectedRecord.orderNumber}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono">
                    {selectedRecord.cameraLabel} · {formatDateTime(selectedRecord.recordedAtIso)}
                  </div>
                </div>
                {playbackUrl && (
                  <a
                    href={playbackUrl}
                    download={`UNBOXING-${formatOrderVideoFileName(
                      selectedRecord.orderNumber,
                      selectedRecord.recordedAtIso
                    )}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-slate-800 text-sky-300 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh WebM</span>
                  </a>
                )}
              </div>

              {playbackUrl ? (
                <video
                  src={playbackUrl}
                  controls
                  className="w-full aspect-video bg-slate-950 rounded-lg border border-slate-800 object-contain"
                />
              ) : selectedRecord.snapshots.length > 0 ? (
                <div className="bg-slate-950 border border-slate-800 rounded-lg px-4 py-3 text-xs text-sky-300 flex items-center gap-2">
                  <Camera className="w-4 h-4 shrink-0" />
                  <span>
                    Dokumentasi Foto / Capture Unboxing ({selectedRecord.snapshots.length} foto lokal)
                  </span>
                </div>
              ) : (
                <div className="aspect-video bg-slate-950 border border-slate-800 rounded-lg flex items-center justify-center text-xs text-slate-500">
                  Video tidak tersedia.
                </div>
              )}

              {selectedRecord.notes && (
                <div className="text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                  Catatan: {selectedRecord.notes}
                </div>
              )}

              {selectedRecord.snapshots.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  {selectedRecord.snapshots.map((snap, idx) => {
                    const ext = getImageExtensionFromDataUrl(snap.dataUrl, capturePrefs.format);
                    const fileName = formatOrderPhotoFileName(
                      snap.orderNumber,
                      idx + 1,
                      ext,
                      snap.capturedAtIso,
                      'UNBOXING'
                    );
                    return (
                      <div
                        key={snap.id}
                        className="bg-slate-950 border border-slate-800 rounded-lg overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewSnapshot(snap)}
                          className="relative group block w-full cursor-pointer"
                          title="Klik untuk memperbesar foto"
                        >
                          <img
                            src={snap.dataUrl}
                            alt={`Bukti unboxing ${snap.orderNumber}`}
                            className="w-full aspect-video object-cover"
                          />
                          <span className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-950/75 text-slate-200 opacity-0 group-hover:opacity-100 transition-opacity">
                            <ZoomIn className="w-3 h-3" />
                          </span>
                        </button>
                        <div className="px-2 py-1 text-[10px] font-mono text-slate-400 flex items-center justify-between gap-1">
                          <span>{formatDuration(snap.elapsedSec)}</span>
                          <button
                            type="button"
                            onClick={() => downloadDataUrl(snap.dataUrl, fileName)}
                            className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer"
                            title="Unduh foto"
                          >
                            <Download className="w-3 h-3" />
                            <span className="uppercase">{ext}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pre-Save Unboxing Review Pop-up Modal */}
      {pendingReview && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-mono text-sky-400">
                  Review Video Unboxing (Simpan Lokal)
                </div>
                <h3 className="text-base font-semibold text-slate-100 mt-0.5">
                  No. Resi: {pendingReview.orderNumber} · {formatDuration(pendingReview.durationSec)}
                </h3>
              </div>
              <button
                type="button"
                disabled={savingLocal}
                onClick={clearPendingReview}
                className="p-2 text-slate-400 hover:text-slate-200 rounded-lg cursor-pointer"
                title="Tutup & buang rekaman"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-400">Kondisi Paket Saat Dibuka</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setReviewCondition('complete')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                        reviewCondition === 'complete'
                          ? 'bg-emerald-950/70 border-emerald-500 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Sesuai / Lengkap</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewCondition('issue')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                        reviewCondition === 'issue'
                          ? 'bg-rose-950/70 border-rose-500 text-rose-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Ada Masalah</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="unboxing-review-notes"
                    className="block text-xs font-medium text-slate-400"
                  >
                    Catatan Unboxing (Opsional)
                  </label>
                  <textarea
                    id="unboxing-review-notes"
                    rows={2}
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    placeholder="Contoh: Isi lengkap sesuai resi retur / barang rusak..."
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
                <span className="text-[11px] text-sky-300 inline-flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5" />
                  Hanya disimpan di penyimpanan lokal perangkat (bukan Google Drive)
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingLocal}
                    onClick={clearPendingReview}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 text-slate-300 rounded-lg hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Buang</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingLocal}
                    onClick={handleRetake}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 text-amber-300 border border-amber-500/40 rounded-lg hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Rekam Ulang</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingLocal}
                    onClick={() => void handleConfirmSaveLocal()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-sky-500 text-slate-950 rounded-lg hover:bg-sky-400 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingLocal ? 'Menyimpan...' : 'Simpan ke Lokal'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Local Unboxing Photo Preview Lightbox */}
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
                  Pratinjau Foto Unboxing (Lokal) · {previewSnapshot.orderNumber}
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
                alt={`Foto unboxing ${previewSnapshot.orderNumber}`}
                className="max-h-[70vh] w-full object-contain rounded"
              />
            </div>
            <div className="px-5 py-3.5 border-t border-slate-800 flex items-center justify-between gap-2">
              <span className="text-[11px] text-sky-300 inline-flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" />
                Hanya tersimpan lokal perangkat (tidak diunggah ke Google Drive)
              </span>
              <button
                type="button"
                onClick={() => {
                  const ext = getImageExtensionFromDataUrl(
                    previewSnapshot.dataUrl,
                    capturePrefs.format
                  );
                  downloadDataUrl(
                    previewSnapshot.dataUrl,
                    formatOrderPhotoFileName(
                      previewSnapshot.orderNumber,
                      1,
                      ext,
                      previewSnapshot.capturedAtIso,
                      'UNBOXING'
                    )
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-sky-500 text-slate-950 rounded-lg hover:bg-sky-400 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Unduh Foto
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
