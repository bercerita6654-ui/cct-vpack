import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  Film,
  Flag,
  Play,
  Search,
  Trash2,
  Video,
} from 'lucide-react';
import {
  LocalMediaClip,
  OrderStatus,
  PackingOrder,
  PackingStation,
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

interface OrderArchiveViewProps {
  uid: string;
  orders: PackingOrder[];
  stations: PackingStation[];
  initialOrderId: string | null;
  driveToken: string | null;
  onConnectDrive: () => Promise<string | null>;
  onDriveAuthExpired: () => void;
  onStartPackingOrder: (orderId: string) => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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

export const OrderArchiveView: React.FC<OrderArchiveViewProps> = ({
  uid,
  orders,
  stations,
  initialOrderId,
  driveToken,
  onConnectDrive,
  onDriveAuthExpired,
  onStartPackingOrder,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [platformFilter, setPlatformFilter] = useState<'all' | MarketplaceSource>('all');
  const [stationFilter, setStationFilter] = useState<string>('all');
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

  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const lastInitialOrderIdRef = useRef<string | null>(null);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((ord) => {
      if (statusFilter !== 'all' && ord.status !== statusFilter) return false;
      if (stationFilter !== 'all' && ord.stationId !== stationFilter) return false;
      if (platformFilter !== 'all') {
        const detected = detectMarketplaceFromCode(ord.orderNumber);
        if (detected !== platformFilter) return false;
      }
      if (!q) return true;
      const platformText = getMarketplaceBadgeText(ord.orderNumber).toLowerCase();
      return (
        ord.orderNumber.toLowerCase().includes(q) ||
        ord.trackingNumber.toLowerCase().includes(q) ||
        ord.customerName.toLowerCase().includes(q) ||
        ord.cctvChannelCode.toLowerCase().includes(q) ||
        ord.stationCode.toLowerCase().includes(q) ||
        platformText.includes(q)
      );
    });
  }, [orders, searchQuery, statusFilter, stationFilter, platformFilter]);

  useEffect(() => {
    if (initialOrderId && initialOrderId !== lastInitialOrderIdRef.current) {
      if (orders.some((o) => o.id === initialOrderId)) {
        lastInitialOrderIdRef.current = initialOrderId;
        setSelectedOrderId(initialOrderId);
        return;
      }
    }
    if (selectedOrderId && orders.some((o) => o.id === selectedOrderId)) {
      return;
    }
    setSelectedOrderId(filteredOrders[0]?.id || orders[0]?.id || null);
  }, [initialOrderId, orders, filteredOrders, selectedOrderId]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) || null,
    [orders, selectedOrderId]
  );

  // Load timeline events + local IndexedDB media clip for selected order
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

  const handleSeekToEvent = (elapsedSec: number) => {
    if (videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = Math.max(0, elapsedSec);
      videoPlayerRef.current.play().catch(() => {});
    }
  };

  const handleAuditAction = async (targetStatus: 'completed' | 'flagged') => {
    if (!selectedOrder) return;
    if (selectedOrder.status === 'waiting' || selectedOrder.status === 'recording') return;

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
            ? 'Audit pengawas: paket terverifikasi sesuai pesanan'
            : `Audit pengawas: ditandai bermasalah (${auditNotes || 'perlu tindak lanjut'})`,
        elapsedSec: selectedOrder.durationSec,
        source: 'both',
      });
      setFeedback(
        targetStatus === 'completed'
          ? 'Status pesanan diperbarui menjadi Terverifikasi.'
          : 'Pesanan ditandai Bermasalah untuk investigasi.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOrder = async (order: PackingOrder) => {
    setBusy(true);
    setDeletingId(order.id);
    setDeleteFeedback(null);
    try {
      await deletePackingOrder(order.id, uid, order.localClipKey);
      if (selectedOrderId === order.id) {
        const nextOrder = filteredOrders.find((o) => o.id !== order.id) || null;
        setSelectedOrderId(nextOrder ? nextOrder.id : null);
      }
      setDeleteFeedback({
        type: 'success',
        message: `Arsip pesanan ${order.orderNumber} berhasil dihapus.`,
      });
    } catch (err) {
      setDeleteFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? `Gagal menghapus arsip: ${err.message}`
            : 'Gagal menghapus arsip pesanan. Silakan coba lagi.',
      });
    } finally {
      setDeletingId(null);
      setBusy(false);
    }
  };

  const handleUploadArchiveToDrive = async () => {
    if (!selectedOrder || !localClip?.videoBlob) return;
    if (selectedOrder.status === 'waiting' || selectedOrder.status === 'recording') return;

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
        description: `Rekaman packing No. Pemesanan ${selectedOrder.orderNumber}`,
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
          label: `Video diunggah ke Google Drive (${result.folderName}/${result.name})`,
          elapsedSec: selectedOrder.durationSec,
          source: 'both',
        }),
      ]);

      setFeedback(`Video berhasil diunggah ke folder Google Drive "${result.folderName}".`);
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

  return (
    <div className="space-y-6">
      {/* Search & Filter Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row gap-3 lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari No. Pemesanan, No. Resi, Pelanggan, atau Channel CCTV..."
              className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
            />
          </div>

          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as 'all' | MarketplaceSource)}
            aria-label="Filter Platform Resi"
            className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="all">Semua Platform</option>
            <option value="Shopee">Resi Shopee</option>
            <option value="Tokopedia / TikTok Shop">Resi Tokopedia / TikTok Shop</option>
            <option value="Reguler">Pesanan Umum</option>
          </select>

          <select
            value={stationFilter}
            onChange={(e) => setStationFilter(e.target.value)}
            aria-label="Filter Stasiun"
            className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="all">Semua Stasiun & CCTV</option>
            {stations.map((st) => (
              <option key={st.id} value={st.id}>
                {st.code} · {st.cctvChannelCode}
              </option>
            ))}
          </select>
        </div>

        {/* Segmented Filter Tabs */}
        <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg self-start lg:self-auto">
          {(
            [
              { key: 'all', label: 'Semua' },
              { key: 'waiting', label: 'Menunggu' },
              { key: 'completed', label: 'Selesai' },
              { key: 'flagged', label: 'Kendala' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === tab.key
                  ? 'bg-slate-800 text-amber-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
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

      {/* Main Split: Orders Table (Left) & Synchronized Playback/Audit (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Table */}
        <div className="xl:col-span-7 bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Daftar Rekaman Berdasarkan No. Pemesanan
            </h2>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {filteredOrders.length} pesanan
            </span>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-sm text-slate-400">
              <Film className="w-8 h-8 text-slate-600 mx-auto" />
              <p>Tidak ada pesanan yang cocok dengan pencarian atau filter saat ini.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400 bg-slate-950/60">
                    <th className="py-2.5 px-4">No. Pemesanan / Resi</th>
                    <th className="py-2.5 px-3">Platform</th>
                    <th className="py-2.5 px-3">Stasiun / CCTV</th>
                    <th className="py-2.5 px-3 text-right">Durasi</th>
                    <th className="py-2.5 px-3 text-right">Status</th>
                    <th className="py-2.5 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-xs">
                  {filteredOrders.map((ord) => {
                    const isSelected = ord.id === selectedOrder?.id;
                    const detectedPlatform = detectMarketplaceFromCode(ord.orderNumber);
                    const badgeLabel = getMarketplaceBadgeText(ord.orderNumber);
                    return (
                      <tr
                        key={ord.id}
                        onClick={() => setSelectedOrderId(ord.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-amber-500/10'
                            : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-slate-100">
                            {ord.orderNumber}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {ord.trackingNumber || 'Tanpa resi'}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div
                            className={`font-medium ${
                              detectedPlatform === 'Shopee'
                                ? 'text-orange-400'
                                : detectedPlatform === 'Tokopedia / TikTok Shop'
                                ? 'text-emerald-400'
                                : 'text-slate-300'
                            }`}
                          >
                            {badgeLabel}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {ord.operatorName}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono">
                          <div className="text-slate-200">{ord.stationCode}</div>
                          <div className="text-[11px] text-slate-500">
                            {ord.cctvChannelCode} · {ord.syncOffsetMs >= 0 ? '+' : ''}
                            {ord.syncOffsetMs}ms
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                          {ord.durationSec > 0 ? formatDuration(ord.durationSec) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              ord.status === 'completed'
                                ? 'text-emerald-400'
                                : ord.status === 'flagged'
                                ? 'text-rose-400'
                                : ord.status === 'recording'
                                ? 'text-rose-400'
                                : 'text-amber-400'
                            }`}
                          >
                            {ord.status === 'completed'
                              ? 'Terverifikasi'
                              : ord.status === 'flagged'
                              ? 'Kendala'
                              : ord.status === 'recording'
                              ? 'Merekam'
                              : 'Menunggu'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteOrder(ord);
                            }}
                            title={`Hapus arsip ${ord.orderNumber}`}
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

        {/* Synchronized Playback & Audit Inspector */}
        <div className="xl:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
          {selectedOrder ? (
            <>
              <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-800">
                <div>
                  <div className="text-xs text-slate-400">Inspeksi Rekaman Sinkron</div>
                  <h3 className="text-lg font-mono font-semibold text-amber-400">
                    {selectedOrder.orderNumber}
                  </h3>
                  <div className="text-xs text-slate-400 mt-0.5 font-mono">
                    {selectedOrder.stationCode} ↔ {selectedOrder.cctvChannelCode} ·{' '}
                    {formatDateTime(selectedOrder.startedAtIso)}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {selectedOrder.status === 'waiting' && (
                    <button
                      type="button"
                      onClick={() => onStartPackingOrder(selectedOrder.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Rekam Sekarang
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteOrder(selectedOrder)}
                    title="Hapus arsip pesanan"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-rose-300 bg-rose-950/50 hover:bg-rose-900/70 border border-rose-800/70 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingId === selectedOrder.id ? 'Menghapus...' : 'Hapus Arsip'}</span>
                  </button>
                </div>
              </div>

              {/* Dual-Camera Video Player */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-300">
                    Pemutar Dual-Kamera (Packing + CCTV)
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
                    {videoUrl && !selectedOrder.driveWebViewLink && (selectedOrder.status === 'completed' || selectedOrder.status === 'flagged') && (
                      <button
                        type="button"
                        disabled={uploadingDrive}
                        onClick={handleUploadArchiveToDrive}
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
                ) : (
                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-5 text-center space-y-2">
                    <Video className="w-7 h-7 text-slate-600 mx-auto" />
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {selectedOrder.driveWebViewLink
                        ? 'Video rekaman tersimpan di Google Drive. Klik "Buka di Google Drive" di atas untuk memutar video dari cloud.'
                        : selectedOrder.status === 'waiting'
                        ? 'Pesanan ini belum direkam. Klik "Rekam Sekarang" untuk memulai sinkronisasi kamera meja dan CCTV.'
                        : 'Metadata sesi dan timeline CCTV tersimpan di cloud. Klip video lokal tersimpan di perangkat tempat sesi direkam.'}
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
                    {localClip.snapshots.map((snap) => (
                      <div
                        key={snap.id}
                        className="bg-slate-950 border border-slate-800 rounded-lg overflow-hidden"
                      >
                        <img
                          src={snap.dataUrl}
                          alt={`Bukti ${snap.orderNumber}`}
                          className="w-full aspect-video object-cover"
                        />
                        <div className="px-2 py-1 text-[11px] font-mono text-slate-400 flex justify-between">
                          <span>{formatDuration(snap.elapsedSec)}</span>
                          <span>{snap.sourceLabel}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Synchronized Timeline Markers */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Penanda Sinkronisasi Timeline ({timelineEvents.length})
                </div>
                {timelineEvents.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Belum ada penanda timeline untuk pesanan ini.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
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

              {/* Supervisor Audit Verification */}
              {(selectedOrder.status === 'completed' || selectedOrder.status === 'flagged') && (
                <div className="pt-4 border-t border-slate-800 space-y-3">
                  <div className="text-xs font-medium text-slate-300">
                    Audit Pengawas & Catatan Rekaman
                  </div>
                  <textarea
                    rows={2}
                    value={auditNotes}
                    onChange={(e) => setAuditNotes(e.target.value)}
                    placeholder="Catatan audit pengawas..."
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
                      Tandai Bermasalah
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="py-12 text-center text-xs text-slate-500">
              Pilih salah satu nomor pemesanan di tabel untuk melihat rekaman sinkron dan log CCTV.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
