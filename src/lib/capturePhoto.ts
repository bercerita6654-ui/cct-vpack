export type CaptureDocumentationMode = 'video' | 'photo';
export type CaptureSourceOption = 'dual' | 'main' | 'secondary';
export type CaptureImageFormat = 'jpeg' | 'png';

export interface CapturePreferences {
  mode: CaptureDocumentationMode;
  source: CaptureSourceOption;
  format: CaptureImageFormat;
  autoDownload: boolean;
}

const CAPTURE_PREFS_STORAGE_KEY = 'packguard_capture_preferences_v1';

export const DEFAULT_CAPTURE_PREFS: CapturePreferences = {
  mode: 'video',
  source: 'dual',
  format: 'jpeg',
  autoDownload: false,
};

export function getStoredCapturePrefs(storageSuffix = 'packing'): CapturePreferences {
  if (typeof window === 'undefined') return DEFAULT_CAPTURE_PREFS;
  try {
    const raw = window.localStorage.getItem(`${CAPTURE_PREFS_STORAGE_KEY}_${storageSuffix}`);
    if (!raw) return DEFAULT_CAPTURE_PREFS;
    const parsed = JSON.parse(raw) as Partial<CapturePreferences>;
    return {
      mode: parsed.mode === 'photo' ? 'photo' : 'video',
      source:
        parsed.source === 'main' || parsed.source === 'secondary' || parsed.source === 'dual'
          ? parsed.source
          : 'dual',
      format: parsed.format === 'png' ? 'png' : 'jpeg',
      autoDownload: Boolean(parsed.autoDownload),
    };
  } catch {
    return DEFAULT_CAPTURE_PREFS;
  }
}

export function setStoredCapturePrefs(
  prefs: CapturePreferences,
  storageSuffix = 'packing'
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${CAPTURE_PREFS_STORAGE_KEY}_${storageSuffix}`,
      JSON.stringify(prefs)
    );
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function getImageExtensionFromDataUrl(
  dataUrl: string,
  fallback: CaptureImageFormat = 'jpeg'
): 'jpg' | 'png' {
  if (dataUrl.startsWith('data:image/png')) return 'png';
  if (dataUrl.startsWith('data:image/jpeg')) return 'jpg';
  return fallback === 'png' ? 'png' : 'jpg';
}

export function formatOrderPhotoFileName(
  orderNumber: string,
  index: number,
  format: CaptureImageFormat | 'jpg' | 'png',
  dateInput?: string | Date,
  prefix = ''
): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const dd = String(validDate.getDate()).padStart(2, '0');
  const mm = String(validDate.getMonth() + 1).padStart(2, '0');
  const yyyy = String(validDate.getFullYear());
  const cleanOrder = (orderNumber || 'CAPTURE').replace(/[\\/:*?"<>|]/g, '-');
  const ext = format === 'png' ? 'png' : 'jpg';
  const head = prefix ? `${prefix}-${cleanOrder}` : cleanOrder;
  return `${head} - FOTO ${index} (${dd}-${mm}-${yyyy}).${ext}`;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = header?.match(/data:([^;]+);base64/);
  const mime = mimeMatch?.[1] || 'image/jpeg';
  const binary = atob(base64 || '');
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function downloadDataUrl(dataUrl: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function captureFrameDataUrl(params: {
  compositorCanvas: HTMLCanvasElement | null;
  mainCanvas: HTMLCanvasElement | null;
  secondaryCanvas: HTMLCanvasElement | null;
  drawDualFrame: (
    comp: HTMLCanvasElement | null,
    main: HTMLCanvasElement | null,
    secondary: HTMLCanvasElement | null
  ) => void;
  source: CaptureSourceOption;
  format: CaptureImageFormat;
  targetWidth: number;
  targetHeight: number;
}): { dataUrl: string; usedSource: CaptureSourceOption } | null {
  const {
    compositorCanvas,
    mainCanvas,
    secondaryCanvas,
    drawDualFrame,
    source,
    format,
    targetWidth,
    targetHeight,
  } = params;

  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const quality = format === 'png' ? undefined : 0.92;

  if (source === 'secondary' && secondaryCanvas) {
    return {
      dataUrl: secondaryCanvas.toDataURL(mime, quality),
      usedSource: 'secondary',
    };
  }

  if (source === 'main' && mainCanvas) {
    return {
      dataUrl: mainCanvas.toDataURL(mime, quality),
      usedSource: 'main',
    };
  }

  if (compositorCanvas && mainCanvas) {
    compositorCanvas.width = targetWidth;
    compositorCanvas.height = targetHeight;
    drawDualFrame(compositorCanvas, mainCanvas, secondaryCanvas);
    return {
      dataUrl: compositorCanvas.toDataURL(mime, quality),
      usedSource: secondaryCanvas ? 'dual' : 'main',
    };
  }

  if (mainCanvas) {
    return {
      dataUrl: mainCanvas.toDataURL(mime, quality),
      usedSource: 'main',
    };
  }

  return null;
}
