import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Camera,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FileVideo,
  Flag,
  PackageCheck,
  RotateCcw,
  Search,
  Trash2,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  LocalMediaClip,
  PackingOrder,
  PackingStation,
  SnapshotRecord,
  TimelineEvent,
} from '../types/packing';
import {
  addTimelineEvent,
  auditPackingOrder,
  deletePackingOrder,
  saveOrderDriveLink,
  subscribeOrderTimeline,
} from '../lib/firestoreService';
import {
  DEFAULT_DRIVE_FOLDER_ID,
  DEFAULT_DRIVE_FOLDER_URL,
  DriveAuthError,
  formatOrderVideoFileName,
  uploadVideoToDrive,
} from '../lib/googleDrive';
import {
  detectMarketplaceFromCode,
  getMarketplaceBadgeText,
  MarketplaceSource,
} from '../lib/orderDetection';
import { getClipMedia } from '../lib/mediaVault';
import {
  downloadDataUrl,
  formatOrderPhotoFileName,
  getImageExtensionFromDataUrl,
} from '../lib/capturePhoto';

interface PackingResultsViewProps {
  uid: string;
  orders: PackingOrder[];
  stations: PackingStation[];
  initialOrderId: string | null;
  driveToken: string | null;
  onConnectDrive: () => Promise<string | null>;
  onDriveAuthExpired: () => void;
  onGoToRecorder: () => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function resolveOrderTimestamp(ord: PackingOrder): Date | null {
  const rawIso = ord.completedAtIso || ord.startedAtIso;
  if (rawIso) {
    const parsed = new Date(rawIso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const tsCandidate = ord.updatedAt || ord.createdAt;
  if (
    tsCandidate &&
    typeof tsCandidate === 'object' &&
    'toDate' in tsCandidate &&
    typeof (tsCandidate as { toDate: () => Date }).toDate === 'function'
  ) {
    const d = (tsCandidate as { toDate: () => Date }).toDate();
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

function toLocalDateKey(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatDateOnly(d: Date | null): string {
  if (!d) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatTimeOnly(d: Date | null): string {
  if (!d) return '—';
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function addDaysToKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return toLocalDateKey(dt);
}

export const PackingResultsView: React.FC<PackingResultsViewProps> = ({
  uid,
  orders,
  stations,
  initialOrderId,
  driveToken,
  onConnectDrive,
  onDriveAuthExpired,
  onGoToRecorder,
}) => {
  const [orderNumberQuery, setOrderNumberQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [platformFilter, setPlatformFilter] = useState<'all' | MarketplaceSource>('all');
  const [stationFilter, setStationFilter] = useState<string>('all');
  const [resultStatusFilter, setResultStatusFilter] = useState<'all' | 'completed' | 'flagged'>('all');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(initialOrderId);

  const [timelineEvents, setTimelineEvents] = useState<TimelineEvent[]>([]);
  const [localClip, setLocalClip] = useState<LocalMediaClip | null>(null);
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [auditNotes, setAuditNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [uploadingDrive, setUploadingDrive] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [deleteFeedback, setDeleteFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [previewSnapshot, setPreviewSnapshot] = useState<SnapshotRecord | null>(null);

  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const lastInitialOrderIdRef = useRef<string | null>(null);

  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);
  const monthStartKey = useMemo(() => {
    const now = new Date();
    return toLocalDateKey(new Date(now.getFullYear(), now.getMonth(), 1));
  }, []);

  // Only completed or flagged packing sessions belong in "Hasil Packing"
  const packedOrders = useMemo(
    () => orders.filter((ord) => ord.status === 'completed' || ord.status === 'flagged'),
    [orders]
  );

  const filteredResults = useMemo(() => {
    const q = orderNumberQuery.trim().toLowerCase();

    return packedOrders.filter((ord) => {
      if (resultStatusFilter !== 'all' && ord.status !== resultStatusFilter) return false;
      if (stationFilter !== 'all' && ord.stationId !== stationFilter) return false;

      if (platformFilter !== 'all') {
        const detected = detectMarketplaceFromCode(ord.orderNumber);
        if (detected !== platformFilter) return false;
      }

      if (dateFrom || dateTo) {
        const ordDate = resolveOrderTimestamp(ord);
        if (!ordDate) return false;
        const ordKey = toLocalDateKey(ordDate);
        if (dateFrom && ordKey < dateFrom) return false;
        if (dateTo && ordKey > dateTo) return false;
      }

      if (!q) return true;
      const platformText = getMarketplaceBadgeText(ord.orderNumber).toLowerCase();
      return (
        ord.orderNumber.toLowerCase().includes(q) ||
        ord.trackingNumber.toLowerCase().includes(q) ||
        ord.operatorName.toLowerCase().includes(q) ||
        ord.stationCode.toLowerCase().includes(q) ||
        ord.cctvChannelCode.toLowerCase().includes(q) ||
        platformText.includes(q)
      );
    });
  }, [
    packedOrders,
    orderNumberQuery,
    dateFrom,
    dateTo,
    platformFilter,
    stationFilter,
    resultStatusFilter,
  ]);

  // Keep selected order valid & auto-select initial or first matching result
  useEffect(() => {
    if (initialOrderId && initialOrderId !== lastInitialOrderIdRef.current) {
      if (packedOrders.some((o) => o.id === initialOrderId)) {
        lastInitialOrderIdRef.current = initialOrderId;
        setSelectedOrderId(initialOrderId);
        return;
      }
    }
    if (selectedOrderId && filteredResults.some((o) => o.id === selectedOrderId)) {
      return;
    }
    setSelectedOrderId(filteredResults[0]?.id || null);
  }, [initialOrderId, packedOrders, filteredResults, selectedOrderId]);

  const selectedOrder = useMemo(
    () => packedOrders.find((o) => o.id === selectedOrderId) || null,
    [packedOrders, selectedOrderId]
  );

  // Load local video clip & timeline for selected result
  useEffect(() => {
    if (!selectedOrder) {
      setTimelineEvents([]);
      setLocalClip(null);
      setVideoUrl('');
      setAuditNotes('');
      return;
    }

    setAuditNotes(selectedOrder.notes || '');
    setFeedback('');

    const unsub = subscribeOrderTimeline(uid, selectedOrder.id, setTimelineEvents);

    let activeUrl = '';
    let cancelled = false;
    getClipMedia(selectedOrder.localClipKey)
      .then((clip) => {
        if (cancelled) return;
        setLocalClip(clip);
        if (clip?.videoBlob) {
          activeUrl = URL.createObjectURL(clip.videoBlob);
          setVideoUrl(activeUrl);
        } else {
          setVideoUrl('');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalClip(null);
          setVideoUrl('');
        }
      });

    return () => {
      cancelled = true;
      unsub();
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [uid, selectedOrder?.id, selectedOrder?.localClipKey]);

  const summaryCounts = useMemo(() => {
    return {
      total: filteredResults.length,
      verified: filteredResults.filter((o) => o.status === 'completed').length,
      flagged: filteredResults.filter((o) => o.status === 'flagged').length,
      inDrive: filteredResults.filter((o) => Boolean(o.driveWebViewLink)).length,
    };
  }, [filteredResults]);

  const hasActiveFilters =
    Boolean(orderNumberQuery.trim()) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    platformFilter !== 'all' ||
    stationFilter !== 'all' ||
    resultStatusFilter !== 'all';

  const handleResetFilters = () => {
    setOrderNumberQuery('');
    setDateFrom('');
    setDateTo('');
    setPlatformFilter('all');
    setStationFilter('all');
    setResultStatusFilter('all');
  };

  const handleSeekToEvent = (elapsedSec: number) => {
    if (videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = Math.max(0, elapsedSec);
      videoPlayerRef.current.play().catch(() => {});
    }
  };

  const handleAuditAction = async (targetStatus: 'completed' | 'flagged') => {
    if (!selectedOrder) return;
    setBusy(true);
    setFeedback('');
    try {
      await auditPackingOrder(selectedOrder.id, {
        status: targetStatus,
        syncStatus: targetStatus === 'completed' ? 'verified' : 'synced',
        notes: auditNotes,
      });
      await addTimelineEvent(uid, selectedOrder, {
        eventType: targetStatus === 'completed' ? 'audit_pass' : 'audit_flag',
        label:
          targetStatus === 'completed'
            ? 'Audit pengawas: hasil packing terverifikasi'
            : `Audit pengawas: ditandai kendala (${auditNotes || 'perlu pengecekan'})`,
        elapsedSec: selectedOrder.durationSec,
        source: 'both',
      });
      setFeedback(
        targetStatus === 'completed'
          ? 'Hasil packing diperbarui menjadi Terverifikasi.'
          : 'Hasil packing ditandai Ada Kendala.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleUploadResultToDrive = async () => {
    if (!selectedOrder || !localClip?.videoBlob) return;
    setUploadingDrive(true);
    setFeedback('');
    try {
      const token = driveToken || (await onConnectDrive());
      if (!token) {
        setFeedback('Login Google Drive diperlukan untuk mengunggah video.');
        return;
      }

      const sessionDate = selectedOrder.completedAtIso || selectedOrder.startedAtIso || new Date();
      const fileName = formatOrderVideoFileName(selectedOrder.orderNumber, sessionDate);
      const result = await uploadVideoToDrive({
        accessToken: token,
        blob: localClip.videoBlob,
        fileName,
        folderId: DEFAULT_DRIVE_FOLDER_ID,
        dateInput: sessionDate,
        description: `Rekaman hasil packing No. Pemesanan ${selectedOrder.orderNumber}`,
      });

      const targetStatus = selectedOrder.status === 'flagged' ? 'flagged' : 'completed';
      await Promise.all([
        saveOrderDriveLink(selectedOrder.id, {
          status: targetStatus,
          syncStatus: targetStatus === 'completed' ? 'verified' : 'synced',
          driveFileId: result.id,
          driveWebViewLink: result.webViewLink,
          notes: auditNotes || selectedOrder.notes,
        }),
        addTimelineEvent(uid, selectedOrder, {
          eventType: 'cctv_sync',
          label: `Video hasil packing diunggah ke Google Drive (${result.folderName}/${result.name})`,
          elapsedSec: selectedOrder.durationSec,
          source: 'both',
        }),
      ]);

      setFeedback(`Video hasil packing berhasil disimpan ke folder Google Drive "${result.folderName}".`);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        onDriveAuthExpired();
        setFeedback('Sesi Google Drive berakhir. Klik ulang untuk menghubungkan kembali.');
      } else {
        setFeedback(
          err instanceof Error ? err.message : 'Gagal mengunggah video ke Google Drive.'
        );
      }
    } finally {
      setUploadingDrive(false);
    }
  };

  const handleDeleteResult = async (order: PackingOrder) => {
    setBusy(true);
    setDeletingId(order.id);
    setDeleteFeedback(null);
    try {
      await deletePackingOrder(order.id, uid, order.localClipKey);
      if (selectedOrderId === order.id) {
        const nextOrder = filteredResults.find((o) => o.id !== order.id) || null;
        setSelectedOrderId(nextOrder ? nextOrder.id : null);
      }
      setDeleteFeedback({
        type: 'success',
        message: `Hasil packing ${order.orderNumber} berhasil dihapus.`,
      });
    } catch (err) {
      setDeleteFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? `Gagal menghapus hasil packing: ${err.message}`
            : 'Gagal menghapus hasil packing. Silakan coba lagi.',
      });
    } finally {
      setDeletingId(null);
      setBusy(false);
    }
  };

  const selectedDate = selectedOrder ? resolveOrderTimestamp(selectedOrder) : null;

  return (
    <div className="space-y-6">
      {/* Filter Card: No. Pemesanan & Tanggal Packing */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Filter Hasil Packing (No. Pemesanan & Tanggal)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                !dateFrom && !dateTo
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              Semua Tanggal
            </button>
            <button
              type="button"
              onClick={() => {
                setDateFrom(todayKey);
                setDateTo(todayKey);
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                dateFrom === todayKey && dateTo === todayKey
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              Hari Ini
            </button>
            <button
              type="button"
              onClick={() => {
                setDateFrom(addDaysToKey(todayKey, -6));
                setDateTo(todayKey);
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                dateFrom === addDaysToKey(todayKey, -6) && dateTo === todayKey
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              7 Hari Terakhir
            </button>
            <button
              type="button"
              onClick={() => {
                setDateFrom(monthStartKey);
                setDateTo(todayKey);
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                dateFrom === monthStartKey && dateTo === todayKey
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/50'
                  : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
            >
              Bulan Ini
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-300 bg-slate-800 border border-slate-700 rounded-md hover:bg-slate-700 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          {/* No. Pemesanan Search */}
          <div className="lg:col-span-4 space-y-1">
            <label
              htmlFor="results-order-search"
              className="block text-xs text-slate-400"
            >
              Cari No. Pemesanan / Resi
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="results-order-search"
                type="text"
                value={orderNumberQuery}
                onChange={(e) => setOrderNumberQuery(e.target.value)}
                placeholder="Ketik No. Pemesanan, Resi, atau Operator..."
                className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 placeholder:font-sans placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {/* Date From */}
          <div className="lg:col-span-2 space-y-1">
            <label htmlFor="results-date-from" className="block text-xs text-slate-400">
              Dari Tanggal
            </label>
            <div className="relative">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="results-date-from"
                type="date"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full pl-8 pr-2.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
              />
            </div>
          </div>

          {/* Date To */}
          <div className="lg:col-span-2 space-y-1">
            <label htmlFor="results-date-to" className="block text-xs text-slate-400">
              Sampai Tanggal
            </label>
            <div className="relative">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="results-date-to"
                type="date"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full pl-8 pr-2.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500 [color-scheme:dark]"
              />
            </div>
          </div>

          {/* Platform Filter */}
          <div className="lg:col-span-2 space-y-1">
            <label htmlFor="results-platform" className="block text-xs text-slate-400">
              Platform Resi
            </label>
            <select
              id="results-platform"
              value={platformFilter}
              onChange={(e) =>
                setPlatformFilter(e.target.value as 'all' | MarketplaceSource)
              }
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Semua Platform</option>
              <option value="Shopee">Resi Shopee</option>
              <option value="Tokopedia / TikTok Shop">Resi Tokopedia / TikTok</option>
              <option value="Reguler">Pesanan Umum</option>
            </select>
          </div>

          {/* Result Status / Station */}
          <div className="lg:col-span-2 space-y-1">
            <label htmlFor="results-status" className="block text-xs text-slate-400">
              Status Hasil
            </label>
            <select
              id="results-status"
              value={resultStatusFilter}
              onChange={(e) =>
                setResultStatusFilter(e.target.value as 'all' | 'completed' | 'flagged')
              }
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Semua Hasil</option>
              <option value="completed">Terverifikasi</option>
              <option value="flagged">Ada Kendala</option>
            </select>
          </div>
        </div>

        {/* Filter Summary Row */}
        <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-5 text-slate-400">
            <span>
              Total Ditampilkan:{' '}
              <strong className="font-mono text-slate-100 tabular-nums">
                {summaryCounts.total}
              </strong>
            </span>
            <span>
              Terverifikasi:{' '}
              <strong className="font-mono text-emerald-400 tabular-nums">
                {summaryCounts.verified}
              </strong>
            </span>
            <span>
              Kendala:{' '}
              <strong className="font-mono text-rose-400 tabular-nums">
                {summaryCounts.flagged}
              </strong>
            </span>
            <span>
              Tersimpan di Drive:{' '}
              <strong className="font-mono text-amber-400 tabular-nums">
                {summaryCounts.inDrive}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-3">
            <select
              value={stationFilter}
              onChange={(e) => setStationFilter(e.target.value)}
              aria-label="Filter Stasiun"
              className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-md text-xs text-slate-300 focus:outline-none focus:border-amber-500"
            >
              <option value="all">Semua Stasiun</option>
              {stations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.code} · {st.cctvChannelCode}
                </option>
              ))}
            </select>
            <a
              href={DEFAULT_DRIVE_FOLDER_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 font-medium whitespace-nowrap"
            >
              <span>Buka Folder Drive</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>

      {deleteFeedback && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            deleteFeedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-200'
              : 'bg-rose-950/60 border-rose-800 text-rose-200'
          }`}
        >
          <span>{deleteFeedback.message}</span>
          <button
            type="button"
            onClick={() => setDeleteFeedback(null)}
            className="text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Main Split: Packing Results Table & Video Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              Daftar Hasil Packing Lengkap
            </h3>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {filteredResults.length} hasil
            </span>
          </div>

          {packedOrders.length === 0 ? (
            <div className="p-10 text-center space-y-3 text-sm text-slate-400">
              <FileVideo className="w-9 h-9 text-slate-600 mx-auto" />
              <div className="space-y-1">
                <p className="text-slate-200 font-medium">
                  Belum ada hasil rekaman packing yang disimpan.
                </p>
                <p className="text-xs text-slate-400">
                  Scan resi di menu Kamera Packing, rekam dengan tombol Spasi, lalu simpan dari pop-up review.
                </p>
              </div>
              <button
                type="button"
                onClick={onGoToRecorder}
                className="px-4 py-2 text-xs font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
              >
                Buka Kamera Packing
              </button>
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-sm text-slate-400">
              <Search className="w-8 h-8 text-slate-600 mx-auto" />
              <p>Tidak ada hasil packing untuk filter nomor pemesanan atau tanggal tersebut.</p>
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-3.5 py-1.5 text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
              >
                Tampilkan Semua Hasil Packing
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400 bg-slate-950/60">
                    <th className="py-2.5 px-4">No. Pemesanan & File</th>
                    <th className="py-2.5 px-3">Tanggal Packing</th>
                    <th className="py-2.5 px-3">Stasiun / CCTV</th>
                    <th className="py-2.5 px-3 text-right">Durasi</th>
                    <th className="py-2.5 px-3">Drive</th>
                    <th className="py-2.5 px-3 text-right">Status</th>
                    <th className="py-2.5 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {filteredResults.map((ord) => {
                    const isSelected = ord.id === selectedOrder?.id;
                    const ordDate = resolveOrderTimestamp(ord);
                    const detectedPlatform = detectMarketplaceFromCode(ord.orderNumber);
                    const badgeLabel = getMarketplaceBadgeText(ord.orderNumber);
                    const expectedFileName = formatOrderVideoFileName(
                      ord.orderNumber,
                      ord.completedAtIso || ord.startedAtIso
                    );
                    return (
                      <tr
                        key={ord.id}
                        onClick={() => setSelectedOrderId(ord.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-amber-500/10' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-amber-400">
                            {ord.orderNumber}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 text-[11px]">
                            <span
                              className={
                                detectedPlatform === 'Shopee'
                                  ? 'text-orange-400 font-medium'
                                  : detectedPlatform === 'Tokopedia / TikTok Shop'
                                  ? 'text-emerald-400 font-medium'
                                  : 'text-slate-400'
                              }
                            >
                              {badgeLabel}
                            </span>
                            <span className="text-slate-600">·</span>
                            <span className="font-mono text-slate-400 truncate max-w-[180px]">
                              {expectedFileName}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-200">{formatDateOnly(ordDate)}</div>
                          <div className="text-[11px] text-slate-500">
                            {formatTimeOnly(ordDate)} · {ord.operatorName}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono whitespace-nowrap">
                          <div className="text-slate-200">{ord.stationCode}</div>
                          <div className="text-[11px] text-slate-500">
                            {ord.cctvChannelCode}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {ord.durationSec > 0 ? formatDuration(ord.durationSec) : '—'}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {ord.driveWebViewLink ? (
                            <a
                              href={ord.driveWebViewLink}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium"
                            >
                              <span>Drive</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <span className="text-slate-500">Lokal</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              ord.status === 'completed'
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {ord.status === 'completed' ? 'Terverifikasi' : 'Kendala'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteResult(ord);
                            }}
                            title={`Hapus hasil ${ord.orderNumber}`}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-400 hover:text-rose-200 hover:bg-rose-950/60 border border-rose-900/50 rounded-md transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{deletingId === ord.id ? '...' : 'Hapus'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Detail & Playback Panel */}
        <div className="xl:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
          {selectedOrder ? (
            <>
              <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-800">
                <div className="min-w-0 space-y-1">
                  <div className="text-xs text-slate-400">
                    Detail Video Hasil Packing
                  </div>
                  <h3 className="text-lg font-mono font-semibold text-amber-400 truncate">
                    {selectedOrder.orderNumber}
                  </h3>
                  <div className="text-xs text-slate-400 font-mono">
                    {formatDateOnly(selectedDate)} · {formatTimeOnly(selectedDate)} ·{' '}
                    {selectedOrder.stationCode} ↔ {selectedOrder.cctvChannelCode}
                  </div>
                  <div className="text-[11px] font-mono text-slate-300 truncate">
                    File:{' '}
                    {formatOrderVideoFileName(
                      selectedOrder.orderNumber,
                      selectedOrder.completedAtIso || selectedOrder.startedAtIso
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDeleteResult(selectedOrder)}
                  title="Hapus hasil packing"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-rose-300 bg-rose-950/50 hover:bg-rose-900/70 border border-rose-800/70 rounded-lg transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingId === selectedOrder.id ? 'Menghapus...' : 'Hapus Hasil'}</span>
                </button>
              </div>

              {/* Dual-Camera Video Player */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-300">
                    Rekaman Dual-Kamera (Meja + CCTV)
                  </span>
                  <div className="flex items-center gap-3">
                    {selectedOrder.driveWebViewLink && (
                      <a
                        href={selectedOrder.driveWebViewLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buka di Google Drive
                      </a>
                    )}
                    {videoUrl && !selectedOrder.driveWebViewLink && (
                      <button
                        type="button"
                        disabled={uploadingDrive}
                        onClick={handleUploadResultToDrive}
                        className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <CloudUpload className="w-3.5 h-3.5" />
                        {uploadingDrive ? 'Mengunggah...' : 'Unggah ke Drive'}
                      </button>
                    )}
                    {videoUrl && (
                      <a
                        href={videoUrl}
                        download={formatOrderVideoFileName(
                          selectedOrder.orderNumber,
                          selectedOrder.completedAtIso || selectedOrder.startedAtIso
                        )}
                        className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 font-medium"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Unduh WebM
                      </a>
                    )}
                  </div>
                </div>

                {videoUrl ? (
                  <video
                    ref={videoPlayerRef}
                    src={videoUrl}
                    controls
                    className="w-full aspect-video bg-slate-950 rounded-lg border border-slate-800 object-contain"
                  />
                ) : localClip && localClip.snapshots.length > 0 ? (
                  <div className="bg-slate-950 border border-slate-800 rounded-lg px-4 py-3 text-xs text-sky-300 flex items-center gap-2">
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>
                      Pesanan ini didokumentasikan dengan Foto / Capture Bukti ({localClip.snapshots.length} foto).
                    </span>
                  </div>
                ) : (
                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-5 text-center space-y-2">
                    <Video className="w-7 h-7 text-slate-600 mx-auto" />
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {selectedOrder.driveWebViewLink
                        ? 'Video hasil packing tersimpan di Google Drive. Klik "Buka di Google Drive" untuk memutar video.'
                        : 'Video tersimpan lokal di perangkat yang digunakan saat merekam sesi ini.'}
                    </p>
                  </div>
                )}
              </div>

              {/* Snapshots */}
              {localClip && localClip.snapshots.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-300">
                    Foto Bukti Packing ({localClip.snapshots.length})
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {localClip.snapshots.map((snap, idx) => {
                      const ext = getImageExtensionFromDataUrl(snap.dataUrl);
                      const photoName = formatOrderPhotoFileName(
                        snap.orderNumber,
                        idx + 1,
                        ext,
                        snap.capturedAtIso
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
                              alt={`Bukti ${snap.orderNumber}`}
                              className="w-full aspect-video object-cover"
                            />
                            <span className="absolute top-1.5 right-1.5 p-1 rounded bg-slate-950/75 text-slate-200 opacity-0 group-hover:opacity-100 transition-opacity">
                              <ZoomIn className="w-3.5 h-3.5" />
                            </span>
                          </button>
                          <div className="px-2 py-1.5 text-[11px] font-mono text-slate-400 flex items-center justify-between gap-1">
                            <span className="truncate">{snap.sourceLabel}</span>
                            <button
                              type="button"
                              onClick={() => downloadDataUrl(snap.dataUrl, photoName)}
                              className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 cursor-pointer shrink-0"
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
                </div>
              )}

              {/* Timeline Events */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Log Sinkronisasi Timeline ({timelineEvents.length})
                </div>
                {timelineEvents.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Tidak ada penanda timeline tercatat.
                  </p>
                ) : (
                  <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                    {timelineEvents.map((evt) => (
                      <button
                        key={evt.id}
                        type="button"
                        onClick={() => handleSeekToEvent(evt.elapsedSec)}
                        className="w-full text-left flex items-center gap-3 px-3 py-2 bg-slate-950 hover:bg-slate-800/70 border border-slate-800 rounded-lg text-xs transition-colors cursor-pointer"
                      >
                        <span className="font-mono text-amber-400 tabular-nums shrink-0">
                          {formatDuration(evt.elapsedSec)}
                        </span>
                        <span className="text-slate-200 flex-1 truncate">{evt.label}</span>
                        <span className="text-[11px] font-mono text-slate-500 shrink-0">
                          {evt.cctvChannelCode}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Supervisor Notes & Re-audit */}
              <div className="pt-4 border-t border-slate-800 space-y-3">
                <div className="text-xs font-medium text-slate-300">
                  Catatan & Status Hasil Packing
                </div>
                <textarea
                  rows={2}
                  value={auditNotes}
                  onChange={(e) => setAuditNotes(e.target.value)}
                  placeholder="Catatan pengawas atau kondisi paket..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                />
                {feedback && <p className="text-xs text-emerald-400">{feedback}</p>}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleAuditAction('completed')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Verifikasi Lolos
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleAuditAction('flagged')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-rose-950 text-rose-200 border border-rose-800 rounded-lg hover:bg-rose-900 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    Tandai Kendala
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-slate-500">
              Pilih salah satu nomor pemesanan di daftar hasil packing untuk memutar rekaman dan melihat detail tanggal.
            </div>
          )}
        </div>
      </div>

      {/* Snapshot Zoom Modal */}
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
                  Foto Bukti Packing · {previewSnapshot.orderNumber}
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
            <div className="px-5 py-3.5 border-t border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  const ext = getImageExtensionFromDataUrl(previewSnapshot.dataUrl);
                  downloadDataUrl(
                    previewSnapshot.dataUrl,
                    formatOrderPhotoFileName(
                      previewSnapshot.orderNumber,
                      1,
                      ext,
                      previewSnapshot.capturedAtIso
                    )
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 cursor-pointer"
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
