import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CloudCheck,
  Database,
  ExternalLink,
  Film,
  LogOut,
  MonitorPlay,
  Package,
  PackageCheck,
  PackageOpen,
  Settings2,
  ShieldCheck,
  Video,
} from 'lucide-react';
import { signOut, User } from 'firebase/auth';
import { auth, clearAccessToken, googleSignIn, initAuth } from './lib/firebase';
import { DEFAULT_DRIVE_FOLDER_URL } from './lib/googleDrive';
import {
  seedDemoWorkspace,
  subscribePackingCameras,
  subscribePackingOrders,
  subscribeStations,
  upsertUserProfile,
} from './lib/firestoreService';
import { PackingCamera, PackingOrder, PackingStation } from './types/packing';
import { DualCameraStudio } from './components/DualCameraStudio';
import { UnboxingRecorderView } from './components/UnboxingRecorderView';
import { CameraRegistryView } from './components/CameraRegistryView';
import { PackingResultsView } from './components/PackingResultsView';
import { OrderArchiveView } from './components/OrderArchiveView';
import { MultiCameraGridView } from './components/MultiCameraGridView';
import { StationsConfigView } from './components/StationsConfigView';

type ActiveTab = 'recorder' | 'unboxing' | 'cameras' | 'results' | 'archive' | 'multiview' | 'stations';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [forceDriveConsent, setForceDriveConsent] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('recorder');
  const [stations, setStations] = useState<PackingStation[]>([]);
  const [cameras, setCameras] = useState<PackingCamera[]>([]);
  const [orders, setOrders] = useState<PackingOrder[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [preferredStationId, setPreferredStationId] = useState<string | null>(null);
  const [preferredPackingCamId, setPreferredPackingCamId] = useState<string | null>(null);
  const [preferredCctvCamId, setPreferredCctvCamId] = useState<string | null>(null);
  const [archiveFocusOrderId, setArchiveFocusOrderId] = useState<string | null>(null);

  // Subscribe to Firebase Auth & require active Google Drive OAuth token on startup
  useEffect(() => {
    const unsub = initAuth(
      async (currentUser, token) => {
        setUser(currentUser);
        setDriveToken(token);
        setNeedsAuth(false);
        setAuthReady(true);
        try {
          await upsertUserProfile(currentUser);
        } catch (err) {
          console.error('Failed to sync user profile:', err);
        }
      },
      () => {
        setUser(null);
        setDriveToken(null);
        setNeedsAuth(true);
        setAuthReady(true);
        setStations([]);
        setCameras([]);
        setOrders([]);
      }
    );
    return () => unsub();
  }, []);

  // Subscribe to Firestore stations, cameras, and orders only when authenticated
  useEffect(() => {
    if (!authReady || needsAuth || !user) return;
    setLoadingData(true);

    let stationsLoaded = false;
    let camerasLoaded = false;
    let ordersLoaded = false;
    const checkDone = () => {
      if (stationsLoaded && camerasLoaded && ordersLoaded) {
        setLoadingData(false);
      }
    };

    const unsubStations = subscribeStations(user.uid, (items) => {
      setStations(items);
      stationsLoaded = true;
      checkDone();
    });

    const unsubCameras = subscribePackingCameras(user.uid, (items) => {
      setCameras(items);
      camerasLoaded = true;
      checkDone();
    });

    const unsubOrders = subscribePackingOrders(user.uid, (items) => {
      setOrders(items);
      ordersLoaded = true;
      checkDone();
    });

    return () => {
      unsubStations();
      unsubCameras();
      unsubOrders();
    };
  }, [authReady, needsAuth, user?.uid]);

  const handleSignIn = async (forceConsentOverride?: boolean): Promise<string | null> => {
    setAuthError('');
    setSigningIn(true);
    try {
      const result = await googleSignIn(
        typeof forceConsentOverride === 'boolean' ? forceConsentOverride : forceDriveConsent
      );
      setUser(result.user);
      setDriveToken(result.accessToken);
      setNeedsAuth(false);
      setAuthReady(true);
      setForceDriveConsent(false);
      void upsertUserProfile(result.user).catch((err) =>
        console.error('Failed to sync user profile:', err)
      );
      return result.accessToken;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Gagal masuk dengan Google. Pastikan popup tidak diblokir.';
      if (message.toLowerCase().includes('google drive') || message.toLowerCase().includes('izin')) {
        setForceDriveConsent(true);
      }
      setAuthError(message);
      return null;
    } finally {
      setSigningIn(false);
    }
  };

  const handleDriveAuthExpired = () => {
    clearAccessToken();
    setDriveToken(null);
    setForceDriveConsent(true);
  };

  const handleSignOut = async () => {
    clearAccessToken();
    setDriveToken(null);
    setNeedsAuth(true);
    setForceDriveConsent(false);
    await signOut(auth);
  };

  const handleSeedDemo = async () => {
    if (!user || seeding) return;
    setSeeding(true);
    try {
      await seedDemoWorkspace(user.uid, user.displayName || 'Supervisor');
    } finally {
      setSeeding(false);
    }
  };

  const stats = useMemo(() => {
    return {
      waiting: orders.filter((o) => o.status === 'waiting').length,
      recording: orders.filter((o) => o.status === 'recording').length,
      completed: orders.filter((o) => o.status === 'completed').length,
      flagged: orders.filter((o) => o.status === 'flagged').length,
    };
  }, [orders]);

  const tabMeta: Record<ActiveTab, { title: string; subtitle: string }> = {
    recorder: {
      title: 'Kamera Packing & Sinkronisasi CCTV',
      subtitle: 'Rekam bukti pengemasan dual-kamera berdasarkan nomor pemesanan',
    },
    unboxing: {
      title: 'Rekam Video Unboxing Paket (Lokal)',
      subtitle: 'Rekam video pembukaan paket dan simpan secara lokal tanpa unggah ke Google Drive',
    },
    cameras: {
      title: 'Daftar Kamera Packing & CCTV',
      subtitle: 'Pindai, daftarkan, dan uji kamera fisik USB/webcam atau IP stream agar siap dipilih',
    },
    results: {
      title: 'Hasil Packing Lengkap',
      subtitle: 'Lihat seluruh hasil rekaman packing lengkap dengan filter No. Pemesanan dan Tanggal',
    },
    archive: {
      title: 'Antrean & Arsip Pemesanan',
      subtitle: 'Kelola daftar pesanan menunggu maupun riwayat audit timeline tersinkron',
    },
    multiview: {
      title: 'Monitor Multi-CCTV Gudang',
      subtitle: 'Pantau seluruh meja packing dan channel CCTV pengawas secara bersamaan',
    },
    stations: {
      title: 'Konfigurasi Stasiun & Channel CCTV',
      subtitle: 'Atur kamera fisik, stream IP, offset sinkronisasi, dan watermark OSD',
    },
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="text-sm text-slate-400 font-mono">Menghubungkan sistem pengawas...</div>
      </div>
    );
  }

  if (needsAuth || !user) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
        <header className="border-b border-slate-800/80 px-6 py-4 flex items-center justify-between gap-8 max-w-6xl w-full mx-auto">
          <div className="text-lg font-display font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
            PackGuard CCTV
          </div>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <span className="whitespace-nowrap shrink-0">Kamera Meja Packing</span>
            <span className="whitespace-nowrap shrink-0">Sinkronisasi CCTV</span>
            <span className="whitespace-nowrap shrink-0">Arsip No. Pemesanan</span>
          </nav>
          <button
            type="button"
            onClick={() => handleSignIn()}
            disabled={signingIn}
            className="px-4 py-2 text-xs font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {signingIn ? 'Menghubungkan Drive...' : 'Masuk & Hubungkan Drive'}
          </button>
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-12 lg:py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div className="text-xs font-mono text-amber-400">
              Sistem Pengawasan Pengemasan · Dual-Camera Sync
            </div>
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-display font-semibold tracking-tight text-slate-50 leading-[1.15] [text-wrap:balance]">
              Kamera packing terhubung langsung ke CCTV per nomor pemesanan.
            </h1>
            <p className="text-base text-slate-300 leading-relaxed max-w-xl">
              Pasangkan kamera meja packing dengan channel CCTV gudang, sinkronkan stempel waktu secara presisi, dan lacak ulang rekaman atau foto bukti hanya dengan memasukkan nomor pemesanan.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={() => handleSignIn()}
                disabled={signingIn}
                className="inline-flex items-center gap-3 px-5 py-2.5 text-sm font-medium bg-white text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{signingIn ? 'Menghubungkan Google & Drive...' : 'Sign in with Google'}</span>
              </button>
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                Login Google otomatis menghubungkan Google Drive untuk simpan video
              </span>
            </div>

            {authError && (
              <p className="text-xs text-rose-400 bg-rose-950/50 border border-rose-900 rounded-lg px-3 py-2">
                {authError}
              </p>
            )}

            <div className="grid grid-cols-3 gap-4 pt-6 border-t border-slate-800/80 text-xs">
              <div>
                <div className="font-mono font-semibold text-slate-100">OSD Barcode</div>
                <div className="text-slate-400 mt-0.5">Watermark No. Pemesanan otomatis</div>
              </div>
              <div>
                <div className="font-mono font-semibold text-slate-100">Sync Offset ms</div>
                <div className="text-slate-400 mt-0.5">Kalibrasi waktu CCTV & meja</div>
              </div>
              <div>
                <div className="font-mono font-semibold text-slate-100">Audit Timeline</div>
                <div className="text-slate-400 mt-0.5">Lompat langsung ke scan & segel</div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <img
                src="/src/assets/images/cctv_packing_overhead_1797472272063.jpg"
                alt="Tampilan kamera pengawas meja packing gudang"
                referrerPolicy="no-referrer"
                className="w-full aspect-video object-cover"
              />
              <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
                <span>MEJA-PACK-01 ↔ CCTV-GDG-01</span>
                <span className="text-amber-400">Sinkronisasi Berbasis No. Pemesanan</span>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col lg:flex-row">
      {/* Sidebar Navigation */}
      <aside className="w-full lg:w-64 bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col shrink-0">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <span className="text-lg font-display font-bold tracking-tight text-slate-100 whitespace-nowrap">
            PackGuard CCTV
          </span>
        </div>

        <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
          {(
            [
              { id: 'recorder', label: 'Kamera Packing', icon: Camera },
              { id: 'unboxing', label: 'Video Unboxing', icon: PackageOpen },
              { id: 'cameras', label: 'Daftar Kamera', icon: Video },
              { id: 'results', label: 'Hasil Packing', icon: PackageCheck },
              { id: 'archive', label: 'Antrean & Arsip', icon: Film },
              { id: 'multiview', label: 'Monitor Multi-CCTV', icon: MonitorPlay },
              { id: 'stations', label: 'Stasiun & CCTV', icon: Settings2 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 text-amber-400'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block mt-auto p-4 border-t border-slate-800 space-y-3">
          <div className="flex items-center gap-3">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'Pengawas'}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-lg object-cover border border-slate-700"
              />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-slate-800 flex items-center justify-center text-xs font-semibold text-amber-400">
                {(user.displayName || 'S').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200 truncate">
                {user.displayName || 'Pengawas Gudang'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 bg-slate-950 border border-slate-800 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Keluar Akun
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Context Header */}
        <header className="px-6 py-4 bg-slate-900/50 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-display font-semibold text-slate-100">
              {tabMeta[activeTab].title}
            </h1>
            <p className="text-xs text-slate-400">{tabMeta[activeTab].subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {driveToken ? (
              <a
                href={DEFAULT_DRIVE_FOLDER_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-950/60 text-emerald-300 border border-emerald-800/70 rounded-lg hover:bg-emerald-900/60 transition-colors whitespace-nowrap shrink-0"
              >
                <CloudCheck className="w-3.5 h-3.5" />
                <span>Drive Tersambung · Buka Folder</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={() => handleSignIn(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-slate-800 text-amber-300 border border-amber-500/40 rounded-lg hover:bg-slate-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <CloudCheck className="w-3.5 h-3.5" />
                {signingIn ? 'Menghubungkan...' : 'Hubungkan Ulang Google Drive'}
              </button>
            )}
            {stations.length === 0 && !loadingData && (
              <button
                type="button"
                disabled={seeding}
                onClick={handleSeedDemo}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" />
                {seeding ? 'Menyiapkan...' : 'Muat Data Contoh Stasiun & Pesanan'}
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 text-slate-200 rounded-lg"
            >
              <LogOut className="w-3.5 h-3.5" />
              Keluar
            </button>
          </div>
        </header>

        {/* Operational Summary Strip */}
        <div className="px-6 pt-5">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-400">Menunggu Packing</div>
                <div className="text-xl font-mono font-semibold text-amber-400 tabular-nums mt-0.5">
                  {stats.waiting}
                </div>
              </div>
              <Package className="w-5 h-5 text-slate-600" />
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-400">Sedang Merekam</div>
                <div className="text-xl font-mono font-semibold text-rose-400 tabular-nums mt-0.5">
                  {stats.recording}
                </div>
              </div>
              <Camera className="w-5 h-5 text-slate-600" />
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-400">Selesai & Terverifikasi</div>
                <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                  {stats.completed}
                </div>
              </div>
              <ShieldCheck className="w-5 h-5 text-slate-600" />
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-400">Stasiun & CCTV Aktif</div>
                <div className="text-xl font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {stations.length}
                </div>
              </div>
              <MonitorPlay className="w-5 h-5 text-slate-600" />
            </div>
          </div>
        </div>

        {/* Workspace Viewport */}
        <main className="p-6 flex-1">
          {loadingData ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-10 text-center text-sm text-slate-400 font-mono">
              Memuat data stasiun dan arsip nomor pemesanan...
            </div>
          ) : (
            <>
              {activeTab === 'recorder' && (
                <DualCameraStudio
                  uid={user.uid}
                  operatorName={user.displayName || user.email?.split('@')[0] || 'Operator'}
                  stations={stations}
                  cameras={cameras}
                  orders={orders}
                  selectedOrderId={selectedOrderId}
                  preferredStationId={preferredStationId}
                  preferredPackingCamId={preferredPackingCamId}
                  preferredCctvCamId={preferredCctvCamId}
                  driveToken={driveToken}
                  onConnectDrive={() => handleSignIn(true)}
                  onDriveAuthExpired={handleDriveAuthExpired}
                  onSelectOrder={setSelectedOrderId}
                  onOpenOrderArchive={(ordId) => {
                    setArchiveFocusOrderId(ordId);
                    setActiveTab('results');
                  }}
                  onGoToStations={() => setActiveTab('stations')}
                  onGoToCameras={() => setActiveTab('cameras')}
                />
              )}

              {activeTab === 'unboxing' && (
                <UnboxingRecorderView
                  operatorName={user.displayName || user.email?.split('@')[0] || 'Operator'}
                  cameras={cameras}
                  onGoToCameras={() => setActiveTab('cameras')}
                />
              )}

              {activeTab === 'cameras' && (
                <CameraRegistryView
                  uid={user.uid}
                  cameras={cameras}
                  onUseCameraInRecorder={(cam) => {
                    if (cam.role === 'cctv') {
                      setPreferredCctvCamId(cam.id);
                    } else {
                      setPreferredPackingCamId(cam.id);
                    }
                    setActiveTab('recorder');
                  }}
                />
              )}

              {activeTab === 'results' && (
                <PackingResultsView
                  uid={user.uid}
                  orders={orders}
                  stations={stations}
                  initialOrderId={archiveFocusOrderId}
                  driveToken={driveToken}
                  onConnectDrive={() => handleSignIn(true)}
                  onDriveAuthExpired={handleDriveAuthExpired}
                  onGoToRecorder={() => setActiveTab('recorder')}
                />
              )}

              {activeTab === 'archive' && (
                <OrderArchiveView
                  uid={user.uid}
                  orders={orders}
                  stations={stations}
                  initialOrderId={archiveFocusOrderId}
                  driveToken={driveToken}
                  onConnectDrive={() => handleSignIn(true)}
                  onDriveAuthExpired={handleDriveAuthExpired}
                  onStartPackingOrder={(ordId) => {
                    setSelectedOrderId(ordId);
                    setActiveTab('recorder');
                  }}
                />
              )}

              {activeTab === 'multiview' && (
                <MultiCameraGridView
                  stations={stations}
                  orders={orders}
                  onOpenStationRecorder={(stId, ordId) => {
                    setPreferredStationId(stId);
                    setSelectedOrderId(ordId);
                    setActiveTab('recorder');
                  }}
                  onGoToConfig={() => setActiveTab('stations')}
                />
              )}

              {activeTab === 'stations' && (
                <StationsConfigView
                  uid={user.uid}
                  stations={stations}
                  cameras={cameras}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
