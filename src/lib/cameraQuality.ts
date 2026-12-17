export type CameraQualityPreset = 'auto' | 'fhd_1080' | 'hd_720' | 'sd_480';

export interface CameraQualityOption {
  value: CameraQualityPreset;
  label: string;
  shortLabel: string;
  description: string;
}

export interface ActiveCameraStreamInfo {
  preset: CameraQualityPreset;
  width: number;
  height: number;
  frameRate: number;
  maxWidth?: number;
  maxHeight?: number;
  maxFrameRate?: number;
  deviceLabel?: string;
}

export interface ResolvedRecordingProfile {
  width: number;
  height: number;
  fps: number;
  videoBitsPerSecond: number;
  shortLabel: string;
  detailLabel: string;
  isAutoDetected: boolean;
}

export const CAMERA_QUALITY_STORAGE_KEY = 'packguard_camera_quality_preset';

export const CAMERA_QUALITY_OPTIONS: CameraQualityOption[] = [
  {
    value: 'auto',
    label: 'Otomatis (Sesuai Perangkat)',
    shortLabel: 'Otomatis',
    description: 'Menyesuaikan resolusi & FPS maksimal yang didukung kamera perangkat secara otomatis.',
  },
  {
    value: 'fhd_1080',
    label: 'Full HD (1080p · 16:9)',
    shortLabel: '1080p Full HD',
    description: 'Kualitas paling tajam (1920×1080) untuk detail resi & label kecil.',
  },
  {
    value: 'hd_720',
    label: 'HD (720p · 16:9)',
    shortLabel: '720p HD',
    description: 'Standar jernih & seimbang (1280×720) untuk proses packing harian.',
  },
  {
    value: 'sd_480',
    label: 'SD Hemat Ruang (480p · 16:9)',
    shortLabel: '480p SD',
    description: 'Ukuran file lebih ringan (854×480) dan hemat kuota penyimpanan.',
  },
];

export function getStoredCameraQuality(): CameraQualityPreset {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(CAMERA_QUALITY_STORAGE_KEY);
    if (raw === 'auto' || raw === 'fhd_1080' || raw === 'hd_720' || raw === 'sd_480') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'auto';
}

export function setStoredCameraQuality(preset: CameraQualityPreset): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CAMERA_QUALITY_STORAGE_KEY, preset);
  } catch {
    // Ignore storage errors
  }
}

export function buildVideoConstraints(
  preset: CameraQualityPreset,
  deviceId?: string
): MediaTrackConstraints {
  const base: MediaTrackConstraints = deviceId ? { deviceId: { exact: deviceId } } : {};

  if (preset === 'fhd_1080') {
    return {
      ...base,
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30, max: 30 },
    };
  }

  if (preset === 'hd_720') {
    return {
      ...base,
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 25, max: 30 },
    };
  }

  if (preset === 'sd_480') {
    return {
      ...base,
      width: { ideal: 854 },
      height: { ideal: 480 },
      frameRate: { ideal: 20, max: 25 },
    };
  }

  // 'auto': request up to 1080p@30fps using ideal hints so browser negotiates device's native capability cleanly
  return {
    ...base,
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: 30 },
  };
}

export function extractCameraStreamInfo(
  track: MediaStreamTrack,
  preset: CameraQualityPreset
): ActiveCameraStreamInfo {
  const settings = track.getSettings ? track.getSettings() : {};
  const capabilities =
    typeof track.getCapabilities === 'function' ? track.getCapabilities() : undefined;

  return {
    preset,
    width: Math.round(settings.width || 1280),
    height: Math.round(settings.height || 720),
    frameRate: Math.round(settings.frameRate || 24),
    maxWidth: capabilities?.width?.max ? Math.round(capabilities.width.max) : undefined,
    maxHeight: capabilities?.height?.max ? Math.round(capabilities.height.max) : undefined,
    maxFrameRate: capabilities?.frameRate?.max ? Math.round(capabilities.frameRate.max) : undefined,
    deviceLabel: track.label || undefined,
  };
}

function clampFps(value: number, min = 15, max = 30): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function resolveRecordingProfile(
  preset: CameraQualityPreset,
  streamInfo?: ActiveCameraStreamInfo | null
): ResolvedRecordingProfile {
  if (preset === 'fhd_1080') {
    return {
      width: 1920,
      height: 1080,
      fps: 30,
      videoBitsPerSecond: 4_500_000,
      shortLabel: '1080p · 30fps',
      detailLabel: 'Full HD 1920×1080 · 30fps (16:9)',
      isAutoDetected: false,
    };
  }

  if (preset === 'hd_720') {
    return {
      width: 1280,
      height: 720,
      fps: 25,
      videoBitsPerSecond: 2_500_000,
      shortLabel: '720p · 25fps',
      detailLabel: 'HD 1280×720 · 25fps (16:9)',
      isAutoDetected: false,
    };
  }

  if (preset === 'sd_480') {
    return {
      width: 854,
      height: 480,
      fps: 20,
      videoBitsPerSecond: 1_200_000,
      shortLabel: '480p · 20fps',
      detailLabel: 'SD 854×480 · 20fps (16:9)',
      isAutoDetected: false,
    };
  }

  // 'auto' mode: inspect real hardware camera metrics if active
  if (streamInfo && streamInfo.height > 0) {
    const fps = clampFps(streamInfo.frameRate || 24, 15, 30);

    if (streamInfo.height >= 1000 || streamInfo.width >= 1900) {
      return {
        width: 1920,
        height: 1080,
        fps,
        videoBitsPerSecond: 4_500_000,
        shortLabel: `Otomatis · 1080p (${fps}fps)`,
        detailLabel: `Otomatis Perangkat: 1920×1080 @ ${fps}fps (Kamera ${streamInfo.width}×${streamInfo.height})`,
        isAutoDetected: true,
      };
    }

    if (streamInfo.height >= 680 || streamInfo.width >= 1200) {
      return {
        width: 1280,
        height: 720,
        fps,
        videoBitsPerSecond: 2_500_000,
        shortLabel: `Otomatis · 720p (${fps}fps)`,
        detailLabel: `Otomatis Perangkat: 1280×720 @ ${fps}fps (Kamera ${streamInfo.width}×${streamInfo.height})`,
        isAutoDetected: true,
      };
    }

    return {
      width: 854,
      height: 480,
      fps,
      videoBitsPerSecond: 1_200_000,
      shortLabel: `Otomatis · 480p (${fps}fps)`,
      detailLabel: `Otomatis Perangkat: 854×480 @ ${fps}fps (Kamera ${streamInfo.width}×${streamInfo.height})`,
      isAutoDetected: true,
    };
  }

  // Fallback when in simulation mode or before stream starts
  return {
    width: 1280,
    height: 720,
    fps: 24,
    videoBitsPerSecond: 2_500_000,
    shortLabel: 'Otomatis · 720p',
    detailLabel: 'Otomatis Perangkat: 1280×720 @ 24fps (16:9)',
    isAutoDetected: false,
  };
}

export function resolveFeedCanvasDimensions(
  preset: CameraQualityPreset,
  compact: boolean,
  streamInfo?: ActiveCameraStreamInfo | null
): { width: number; height: number } {
  if (compact) {
    return { width: 640, height: 360 };
  }
  const profile = resolveRecordingProfile(preset, streamInfo);
  return { width: profile.width, height: profile.height };
}
