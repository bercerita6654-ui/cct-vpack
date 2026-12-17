import React, { useMemo, useState } from 'react';
import {
  Camera,
  Check,
  Eye,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Video,
} from 'lucide-react';
import { CameraRole, PackingCamera, StreamSource } from '../types/packing';
import {
  createPackingCamera,
  deletePackingCamera,
  sanitizeCode,
  togglePackingCameraActive,
  updatePackingCamera,
} from '../lib/firestoreService';
import { CameraCanvasFeed } from './CameraCanvasFeed';

interface CameraRegistryViewProps {
  uid: string;
  cameras: PackingCamera[];
  onUseCameraInRecorder: (camera: PackingCamera) => void;
}

interface MediaDeviceOption {
  deviceId: string;
  label: string;
}

function getRoleLabel(role: CameraRole): string {
  if (role === 'packing') return 'Kamera Meja Packing';
  if (role === 'cctv') return 'CCTV Pengawas';
  return 'Packing & CCTV';
}

function getSourceLabel(source: StreamSource): string {
  if (source === 'webcam') return 'USB / Webcam Fisik';
  if (source === 'ip_stream') return 'Stream IP / NVR';
  return 'Simulasi CCTV';
}

export const CameraRegistryView: React.FC<CameraRegistryViewProps> = ({
  uid,
  cameras,
  onUseCameraInRecorder,
}) => {
  const [devices, setDevices] = useState<MediaDeviceOption[]>([]);
  const [detectMsg, setDetectMsg] = useState('');
  const [detecting, setDetecting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [previewCamera, setPreviewCamera] = useState<PackingCamera | null>(null);
  const [showFormPreview, setShowFormPreview] = useState(true);

  // Registration Form State
  const nextCamIndex = String(cameras.length + 1).padStart(2, '0');
  const [code, setCode] = useState(`CAM-PACK-${nextCamIndex}`);
  const [name, setName] = useState('');
  const [role, setRole] = useState<CameraRole>('packing');
  const [streamSource, setStreamSource] = useState<StreamSource>('webcam');
  const [deviceId, setDeviceId] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [location, setLocation] = useState('');
  const [isActive, setIsActive] = useState(true);

  const activeCamerasCount = useMemo(
    () => cameras.filter((c) => c.isActive).length,
    [cameras]
  );

  const handleDetectDevices = async () => {
    setDetectMsg('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setDetectMsg('Browser tidak mendukung deteksi perangkat kamera.');
      return;
    }

    setDetecting(true);
    try {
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

      if (videoInputs.length > 0) {
        setDetectMsg(
          `${videoInputs.length} kamera terdeteksi. Pilih salah satu perangkat di bawah untuk didaftarkan.`
        );
        if (!deviceId) {
          setDeviceId(videoInputs[0].deviceId);
          setDeviceLabel(videoInputs[0].label);
          if (!name.trim()) {
            setName(videoInputs[0].label.slice(0, 60));
          }
        }
      } else {
        setDetectMsg(
          'Tidak ada kamera USB/webcam terdeteksi. Anda tetap dapat mendaftarkan kamera Stream IP atau Simulasi.'
        );
      }
    } catch {
      setDetectMsg(
        'Izin akses kamera belum diberikan atau tidak ada webcam terhubung.'
      );
    } finally {
      setDetecting(false);
    }
  };

  const resetForm = (nextCount = cameras.length) => {
    const idx = String(nextCount + 1).padStart(2, '0');
    setEditingId(null);
    setCode(`CAM-PACK-${idx}`);
    setName('');
    setRole('packing');
    setStreamSource('webcam');
    setDeviceId('');
    setDeviceLabel('');
    setStreamUrl('');
    setLocation('');
    setIsActive(true);
    setFormError('');
  };

  const handleSelectDetectedDevice = (dev: MediaDeviceOption) => {
    setStreamSource('webcam');
    setDeviceId(dev.deviceId);
    setDeviceLabel(dev.label);
    if (!name.trim()) {
      setName(dev.label.slice(0, 60));
    }
    setShowFormPreview(true);
  };

  const handleEditCamera = (cam: PackingCamera) => {
    setEditingId(cam.id);
    setCode(cam.code);
    setName(cam.name);
    setRole(cam.role);
    setStreamSource(cam.streamSource);
    setDeviceId(cam.deviceId);
    setDeviceLabel(cam.deviceLabel);
    setStreamUrl(cam.streamUrl);
    setLocation(cam.location);
    setIsActive(cam.isActive);
    setPreviewCamera(null);
    setFormError('');
    setSavedNotice('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setSavedNotice('');

    const cleanCode = sanitizeCode(code, 24);
    if (cleanCode.length < 2) {
      setFormError('Kode kamera minimal 2 karakter (huruf/angka).');
      return;
    }
    if (name.trim().length < 2) {
      setFormError('Nama kamera minimal 2 karakter.');
      return;
    }
    if (streamSource === 'ip_stream' && !streamUrl.trim()) {
      setFormError('Masukkan URL stream kamera IP / NVR terlebih dahulu.');
      return;
    }

    setBusy(true);
    try {
      const resolvedDeviceLabel =
        deviceLabel ||
        devices.find((d) => d.deviceId === deviceId)?.label ||
        (streamSource === 'webcam' ? 'Kamera Utama Perangkat' : '');

      if (editingId) {
        await updatePackingCamera(editingId, {
          name: name.trim(),
          role,
          streamSource,
          deviceId,
          deviceLabel: resolvedDeviceLabel,
          streamUrl: streamUrl.trim(),
          location: location.trim(),
          isActive,
        });
        setSavedNotice(`Kamera ${cleanCode} (${name.trim()}) berhasil diperbarui.`);
        resetForm(cameras.length);
      } else {
        await createPackingCamera(uid, {
          code: cleanCode,
          name: name.trim(),
          role,
          streamSource,
          deviceId,
          deviceLabel: resolvedDeviceLabel,
          streamUrl: streamUrl.trim(),
          location: location.trim(),
          isActive,
        });
        setSavedNotice(
          `Kamera ${cleanCode} (${name.trim()}) terdaftar dan siap dipilih di menu Kamera Packing.`
        );
        resetForm(cameras.length + 1);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal mendaftarkan kamera.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Hardware Scanner Strip */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Deteksi Kamera Fisik / Webcam USB
            </h2>
            <p className="text-xs text-slate-400">
              Pindai kamera yang terhubung ke komputer/laptop agar mudah didaftarkan dan dipilih saat merekam packing.
            </p>
          </div>
          <button
            type="button"
            disabled={detecting}
            onClick={handleDetectDevices}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${detecting ? 'animate-spin' : ''}`} />
            {detecting ? 'Memindai Kamera...' : 'Pindai Kamera Terhubung'}
          </button>
        </div>

        {detectMsg && <p className="text-xs text-slate-300">{detectMsg}</p>}

        {devices.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
            {devices.map((dev, idx) => {
              const isSelected = streamSource === 'webcam' && deviceId === dev.deviceId;
              return (
                <button
                  key={dev.deviceId || idx}
                  type="button"
                  onClick={() => handleSelectDetectedDevice(dev)}
                  className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-amber-500/15 border-amber-500 text-slate-100'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold truncate">{dev.label}</span>
                    {isSelected && (
                      <Check className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate mt-1">
                    ID: {dev.deviceId ? `${dev.deviceId.slice(0, 22)}...` : 'default'}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Split: Registration Form (Left) & Registered Cameras List (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Form Card */}
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Camera className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                {editingId ? `Ubah Kamera ${code}` : 'Daftarkan Kamera Packing Baru'}
              </h2>
            </div>
            {editingId && (
              <button
                type="button"
                onClick={() => resetForm(cameras.length)}
                className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                Batal Ubah
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-slate-400">Kode Kamera</label>
              <input
                type="text"
                required
                disabled={Boolean(editingId)}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="CAM-PACK-01"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm font-mono text-slate-100 focus:outline-none focus:border-amber-500 disabled:opacity-60"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-slate-400">Peran Kamera</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as CameraRole)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              >
                <option value="packing">Kamera Meja Packing</option>
                <option value="cctv">Kamera CCTV Pengawas</option>
                <option value="both">Keduanya (Fleksibel)</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs text-slate-400">Nama Kamera</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Logitech C920 Meja A1 / CCTV Overhead"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs text-slate-400">Sumber Kamera</label>
            <select
              value={streamSource}
              onChange={(e) => setStreamSource(e.target.value as StreamSource)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            >
              <option value="webcam">Kamera Fisik / USB Webcam</option>
              <option value="ip_stream">Stream IP / MJPEG CCTV</option>
              <option value="simulation">Simulasi Kamera Gudang</option>
            </select>
          </div>

          {streamSource === 'webcam' && (
            <div className="space-y-1">
              <label className="text-xs text-slate-400">Pilih Perangkat Kamera</label>
              <select
                value={deviceId}
                onChange={(e) => {
                  const id = e.target.value;
                  setDeviceId(id);
                  const found = devices.find((d) => d.deviceId === id);
                  setDeviceLabel(found?.label || '');
                }}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-amber-500"
              >
                <option value="">Kamera Default Browser</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {streamSource === 'ip_stream' && (
            <div className="space-y-1">
              <label className="text-xs text-slate-400">URL Stream MJPEG / HTTP</label>
              <input
                type="url"
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="http://192.168.1.50:8080/video"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs text-slate-400">Lokasi / Area Meja (Opsional)</label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Contoh: Meja Packing A1 / Rak Tengah"
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="pt-1 flex items-center justify-between text-xs">
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 accent-amber-500"
              />
              <span>Aktif (muncul di daftar pilihan kamera)</span>
            </label>

            <button
              type="button"
              onClick={() => setShowFormPreview((v) => !v)}
              className="text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              {showFormPreview ? 'Sembunyikan Uji Feed' : 'Uji Feed Kamera'}
            </button>
          </div>

          {showFormPreview && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-mono text-slate-400">
                Pratinjau Langsung ({sanitizeCode(code, 24) || 'CAM-PREVIEW'})
              </div>
              <CameraCanvasFeed
                role={role === 'cctv' ? 'cctv' : 'packing'}
                channelLabel={sanitizeCode(code, 24) || 'PREVIEW'}
                stationCode={location || 'UJI-KAMERA'}
                streamSource={streamSource}
                deviceId={deviceId}
                streamUrl={streamUrl}
                isRecording={false}
                osdWatermark={true}
                compact={true}
              />
            </div>
          )}

          {formError && <p className="text-xs text-rose-400">{formError}</p>}
          {savedNotice && <p className="text-xs text-emerald-400">{savedNotice}</p>}

          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {editingId ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            {editingId ? 'Simpan Perubahan Kamera' : 'Daftarkan Kamera Packing'}
          </button>
        </form>

        {/* Registered Cameras List + Live Inspector */}
        <div className="xl:col-span-7 space-y-5">
          <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Daftar Kamera Packing Terdaftar
              </h2>
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {activeCamerasCount} aktif / {cameras.length} terdaftar
              </span>
            </div>

            {cameras.length === 0 ? (
              <div className="p-10 text-center space-y-2 text-sm text-slate-400">
                <Video className="w-8 h-8 text-slate-600 mx-auto" />
                <p>
                  Belum ada kamera packing terdaftar. Pindai kamera di atas atau isi formulir di sebelah kiri untuk mendaftarkan kamera yang bisa dipilih.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {cameras.map((cam) => {
                  const isPreviewing = previewCamera?.id === cam.id;
                  return (
                    <div
                      key={cam.id}
                      className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                        isPreviewing ? 'bg-amber-500/5' : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-mono font-semibold text-sm text-amber-400">
                            {cam.code}
                          </span>
                          <span className="text-sm font-semibold text-slate-100 truncate">
                            {cam.name}
                          </span>
                          <span
                            className={`text-[11px] font-medium ${
                              cam.isActive ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {cam.isActive ? '· Aktif' : '· Nonaktif'}
                          </span>
                        </div>

                        <div className="text-xs text-slate-300">
                          {getRoleLabel(cam.role)} · {getSourceLabel(cam.streamSource)}
                          {cam.location ? ` · ${cam.location}` : ''}
                        </div>

                        {(cam.deviceLabel || cam.streamUrl) && (
                          <div className="text-[11px] font-mono text-slate-500 truncate">
                            {cam.streamSource === 'ip_stream'
                              ? cam.streamUrl
                              : cam.deviceLabel || cam.deviceId}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={!cam.isActive}
                          onClick={() => onUseCameraInRecorder(cam)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-40 transition-colors cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          Pilih Kamera
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewCamera((prev) => (prev?.id === cam.id ? null : cam))
                          }
                          title="Pratinjau feed kamera"
                          className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                            isPreviewing
                              ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                              : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePackingCameraActive(cam.id, !cam.isActive)}
                          title={cam.isActive ? 'Nonaktifkan kamera' : 'Aktifkan kamera'}
                          className="p-1.5 bg-slate-800 text-slate-300 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEditCamera(cam)}
                          className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
                        >
                          Ubah
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (previewCamera?.id === cam.id) setPreviewCamera(null);
                            void deletePackingCamera(cam.id);
                          }}
                          title="Hapus kamera"
                          className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Dedicated Live Camera Test Panel */}
          {previewCamera && (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Uji Tampilan: {previewCamera.name} ({previewCamera.code})
                  </h3>
                  <p className="text-xs text-slate-400">
                    {getRoleLabel(previewCamera.role)} · {getSourceLabel(previewCamera.streamSource)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewCamera(null)}
                  className="text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  Tutup Pratinjau
                </button>
              </div>
              <CameraCanvasFeed
                role={previewCamera.role === 'cctv' ? 'cctv' : 'packing'}
                channelLabel={previewCamera.code}
                stationCode={previewCamera.location || previewCamera.name}
                streamSource={previewCamera.streamSource}
                deviceId={previewCamera.deviceId}
                streamUrl={previewCamera.streamUrl}
                isRecording={false}
                osdWatermark={true}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
