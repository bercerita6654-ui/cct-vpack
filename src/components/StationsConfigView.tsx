import React, { useState } from 'react';
import { Camera, Check, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { PackingCamera, PackingStation, StreamSource } from '../types/packing';
import {
  createStation,
  deleteStation,
  sanitizeCode,
  updateStationConfig,
} from '../lib/firestoreService';

interface StationsConfigViewProps {
  uid: string;
  stations: PackingStation[];
  cameras: PackingCamera[];
}

interface MediaDeviceOption {
  deviceId: string;
  label: string;
}

export const StationsConfigView: React.FC<StationsConfigViewProps> = ({
  uid,
  stations,
  cameras,
}) => {
  const [devices, setDevices] = useState<MediaDeviceOption[]>([]);
  const [detectMsg, setDetectMsg] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');

  // Form state
  const [code, setCode] = useState('MEJA-PACK-04');
  const [name, setName] = useState('');
  const [cctvChannelCode, setCctvChannelCode] = useState('CCTV-GDG-04');
  const [cctvName, setCctvName] = useState('');
  const [streamSource, setStreamSource] = useState<StreamSource>('simulation');
  const [streamUrl, setStreamUrl] = useState('');
  const [packingCamDeviceId, setPackingCamDeviceId] = useState('');
  const [cctvCamDeviceId, setCctvCamDeviceId] = useState('');
  const [syncOffsetMs, setSyncOffsetMs] = useState(100);
  const [preBufferSec, setPreBufferSec] = useState(5);
  const [autoSyncOnScan, setAutoSyncOnScan] = useState(true);
  const [osdWatermark, setOsdWatermark] = useState(true);

  const handleDetectCameras = async () => {
    setDetectMsg('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setDetectMsg('Browser tidak mendukung deteksi perangkat kamera.');
      return;
    }
    try {
      // Request brief permission so device labels are visible
      const tempStream = await navigator.mediaDevices.getUserMedia({ video: true });
      tempStream.getTracks().forEach((t) => t.stop());
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = allDevices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Kamera USB / Webcam ${idx + 1}`,
        }));
      setDevices(videoInputs);
      setDetectMsg(
        videoInputs.length > 0
          ? `${videoInputs.length} perangkat kamera terdeteksi dan siap dipasangkan.`
          : 'Tidak ada kamera fisik terdeteksi; gunakan mode Simulasi atau Stream IP.'
      );
    } catch {
      setDetectMsg('Izin kamera ditolak atau tidak ada webcam terhubung.');
    }
  };

  const resetForm = () => {
    setEditingId(null);
    const nextIdx = String(stations.length + 1).padStart(2, '0');
    setCode(`MEJA-PACK-${nextIdx}`);
    setName('');
    setCctvChannelCode(`CCTV-GDG-${nextIdx}`);
    setCctvName('');
    setStreamSource('simulation');
    setStreamUrl('');
    setPackingCamDeviceId('');
    setCctvCamDeviceId('');
    setSyncOffsetMs(100);
    setPreBufferSec(5);
    setAutoSyncOnScan(true);
    setOsdWatermark(true);
    setFormError('');
  };

  const handleEditStation = (st: PackingStation) => {
    setEditingId(st.id);
    setCode(st.code);
    setName(st.name);
    setCctvChannelCode(st.cctvChannelCode);
    setCctvName(st.cctvName);
    setStreamSource(st.streamSource);
    setStreamUrl(st.streamUrl);
    setPackingCamDeviceId(st.packingCamDeviceId);
    setCctvCamDeviceId(st.cctvCamDeviceId);
    setSyncOffsetMs(st.syncOffsetMs);
    setPreBufferSec(st.preBufferSec);
    setAutoSyncOnScan(st.autoSyncOnScan);
    setOsdWatermark(st.osdWatermark);
    setFormError('');
    setSavedNotice('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setSavedNotice('');

    const cleanCode = sanitizeCode(code, 24);
    const cleanCctv = sanitizeCode(cctvChannelCode, 32);
    if (cleanCode.length < 2 || cleanCctv.length < 2) {
      setFormError('Kode stasiun dan kode channel CCTV minimal 2 karakter.');
      return;
    }

    setBusy(true);
    try {
      if (editingId) {
        await updateStationConfig(editingId, {
          name: name || cleanCode,
          cctvChannelCode: cleanCctv,
          cctvName: cctvName || cleanCctv,
          streamSource,
          streamUrl,
          packingCamDeviceId,
          cctvCamDeviceId,
          syncOffsetMs: Number(syncOffsetMs),
          preBufferSec: Number(preBufferSec),
          autoSyncOnScan,
          osdWatermark,
        });
        setSavedNotice(`Konfigurasi stasiun ${cleanCode} diperbarui.`);
      } else {
        await createStation(uid, {
          code: cleanCode,
          name: name || cleanCode,
          cctvChannelCode: cleanCctv,
          cctvName: cctvName || cleanCctv,
          streamSource,
          streamUrl,
          packingCamDeviceId,
          cctvCamDeviceId,
          syncOffsetMs: Number(syncOffsetMs),
          preBufferSec: Number(preBufferSec),
          autoSyncOnScan,
          osdWatermark,
        });
        setSavedNotice(`Stasiun ${cleanCode} berhasil dipasangkan dengan ${cleanCctv}.`);
      }
      resetForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Station Form */}
      <form
        onSubmit={handleSubmit}
        className="xl:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              {editingId ? `Ubah Stasiun ${code}` : 'Tambah Stasiun & Sinkronisasi CCTV'}
            </h2>
          </div>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              Batal Ubah
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Kode Stasiun</label>
            <input
              type="text"
              required
              disabled={Boolean(editingId)}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="MEJA-PACK-01"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500 disabled:opacity-60"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Nama Meja Packing</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Meja Packing Express"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Kode Channel CCTV</label>
            <input
              type="text"
              required
              value={cctvChannelCode}
              onChange={(e) => setCctvChannelCode(e.target.value.toUpperCase())}
              placeholder="CCTV-GDG-01"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Lokasi / Nama CCTV</label>
            <input
              type="text"
              required
              value={cctvName}
              onChange={(e) => setCctvName(e.target.value)}
              placeholder="Overhead Lorong Timur"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        {/* Camera Source & Hardware Detection */}
        <div className="pt-2 border-t border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-300">Sumber Umpan Kamera</label>
            <button
              type="button"
              onClick={handleDetectCameras}
              className="inline-flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Deteksi Webcam / USB
            </button>
          </div>

          {detectMsg && <p className="text-xs text-slate-400">{detectMsg}</p>}

          {cameras.length > 0 && (
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
              <div className="text-[11px] font-medium text-amber-300">
                Pasangkan dari Kamera Terdaftar
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  aria-label="Terapkan Kamera Packing Terdaftar"
                  defaultValue=""
                  onChange={(e) => {
                    const cam = cameras.find((c) => c.id === e.target.value);
                    if (cam) {
                      setStreamSource(cam.streamSource);
                      setPackingCamDeviceId(cam.deviceId);
                      if (cam.streamUrl) setStreamUrl(cam.streamUrl);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="">-- Pilih Kamera Packing --</option>
                  {cameras
                    .filter((c) => c.isActive && (c.role === 'packing' || c.role === 'both'))
                    .map((cam) => (
                      <option key={cam.id} value={cam.id}>
                        {cam.code} · {cam.name}
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Terapkan Kamera CCTV Terdaftar"
                  defaultValue=""
                  onChange={(e) => {
                    const cam = cameras.find((c) => c.id === e.target.value);
                    if (cam) {
                      setCctvCamDeviceId(cam.deviceId);
                      if (!cctvName) setCctvName(cam.name);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="">-- Pilih Kamera CCTV --</option>
                  {cameras
                    .filter((c) => c.isActive && (c.role === 'cctv' || c.role === 'both'))
                    .map((cam) => (
                      <option key={cam.id} value={cam.id}>
                        {cam.code} · {cam.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
          )}

          <select
            value={streamSource}
            onChange={(e) => setStreamSource(e.target.value as StreamSource)}
            className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
          >
            <option value="simulation">Mode Simulasi CCTV Gudang (Bawaan)</option>
            <option value="webcam">Kamera Fisik / USB Webcam (getUserMedia)</option>
            <option value="ip_stream">Stream HTTP / MJPEG Bridge CCTV</option>
          </select>

          {streamSource === 'webcam' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-slate-400">Kamera Meja Packing</label>
                <select
                  value={packingCamDeviceId}
                  onChange={(e) => setPackingCamDeviceId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="">Default Kamera Utama</option>
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-400">Kamera CCTV Pengawas</label>
                <select
                  value={cctvCamDeviceId}
                  onChange={(e) => setCctvCamDeviceId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="">Gunakan Simulasi / Sekunder</option>
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {streamSource === 'ip_stream' && (
            <div className="space-y-1">
              <label className="text-xs text-slate-400">URL Stream MJPEG / Snapshot NVR</label>
              <input
                type="url"
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="http://192.168.1.50:8080/video"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}
        </div>

        {/* Sync Offset & Buffer */}
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800">
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Offset Sinkronisasi (ms)</label>
            <input
              type="number"
              min={-5000}
              max={5000}
              value={syncOffsetMs}
              onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Pre-Buffer Rekaman (detik)</label>
            <input
              type="number"
              min={0}
              max={30}
              value={preBufferSec}
              onChange={(e) => setPreBufferSec(Number(e.target.value))}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        <div className="space-y-2 pt-1 text-xs text-slate-300">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={autoSyncOnScan}
              onChange={(e) => setAutoSyncOnScan(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 accent-amber-500"
            />
            <span>Otomatis sinkronkan CCTV saat scan No. Pemesanan</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={osdWatermark}
              onChange={(e) => setOsdWatermark(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 accent-amber-500"
            />
            <span>Tampilkan Watermark OSD (No. Pemesanan & Timestamp)</span>
          </label>
        </div>

        {formError && <p className="text-xs text-rose-400">{formError}</p>}
        {savedNotice && <p className="text-xs text-emerald-400">{savedNotice}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors cursor-pointer"
        >
          {editingId ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          {editingId ? 'Simpan Perubahan Stasiun' : 'Daftarkan Stasiun & CCTV'}
        </button>
      </form>

      {/* Station List */}
      <div className="xl:col-span-7 bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Daftar Stasiun & Pasangan Channel CCTV
          </h2>
          <span className="text-xs font-mono text-slate-400">{stations.length} stasiun</span>
        </div>

        {stations.length === 0 ? (
          <div className="p-10 text-center space-y-2 text-sm text-slate-400">
            <Camera className="w-8 h-8 text-slate-600 mx-auto" />
            <p>Belum ada stasiun terdaftar. Tambahkan stasiun pertama menggunakan formulir di sebelah kiri.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {stations.map((st) => (
              <div
                key={st.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-800/30 transition-colors"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono font-semibold text-sm text-slate-100">
                      {st.code}
                    </span>
                    <span className="text-slate-600">↔</span>
                    <span className="font-mono font-semibold text-sm text-amber-400">
                      {st.cctvChannelCode}
                    </span>
                  </div>
                  <div className="text-xs text-slate-300">
                    {st.name} · {st.cctvName}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                    Sumber: {st.streamSource} · Offset {st.syncOffsetMs >= 0 ? '+' : ''}
                    {st.syncOffsetMs} ms · Pre-buffer {st.preBufferSec}d ·{' '}
                    {st.osdWatermark ? 'OSD Aktif' : 'OSD Mati'}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleEditStation(st)}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
                  >
                    Ubah
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => deleteStation(st.id)}
                    title="Hapus stasiun"
                    className="p-2 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
