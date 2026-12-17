import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, VideoOff } from 'lucide-react';
import { StreamSource } from '../types/packing';
import { detectMarketplaceFromCode } from '../lib/orderDetection';
import {
  ActiveCameraStreamInfo,
  buildVideoConstraints,
  CameraQualityPreset,
  extractCameraStreamInfo,
  resolveFeedCanvasDimensions,
} from '../lib/cameraQuality';

const PACKING_OVERHEAD_IMG = '/src/assets/images/cctv_packing_overhead_1797472272063.jpg';
const WAREHOUSE_AISLE_IMG = '/src/assets/images/cctv_warehouse_aisle_1797472270612.jpg';
const PACKING_STATION_B_IMG = '/src/assets/images/cctv_packing_station_b_1797472271927.jpg';

interface CameraCanvasFeedProps {
  role: 'packing' | 'cctv';
  channelLabel: string;
  stationCode: string;
  orderNumber?: string;
  streamSource: StreamSource;
  deviceId?: string;
  streamUrl?: string;
  isRecording: boolean;
  osdWatermark: boolean;
  syncOffsetMs?: number;
  variantIndex?: number;
  onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
  compact?: boolean;
  orderPrefix?: string;
  emptyOrderText?: string;
  qualityPreset?: CameraQualityPreset;
  onStreamInfo?: (info: ActiveCameraStreamInfo | null) => void;
}

export const CameraCanvasFeed: React.FC<CameraCanvasFeedProps> = ({
  role,
  channelLabel,
  stationCode,
  orderNumber,
  streamSource,
  deviceId,
  streamUrl,
  isRecording,
  osdWatermark,
  syncOffsetMs = 0,
  variantIndex = 0,
  onCanvasReady,
  compact = false,
  orderPrefix = 'NO. PESANAN',
  emptyOrderText = 'MENUNGGU SCAN NO. PESANAN',
  qualityPreset = 'auto',
  onStreamInfo,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const onStreamInfoRef = useRef(onStreamInfo);
  onStreamInfoRef.current = onStreamInfo;

  const [webcamStatus, setWebcamStatus] = useState<'idle' | 'active' | 'fallback'>('idle');
  const [fallbackNotice, setFallbackNotice] = useState<string>('');
  const [streamInfo, setStreamInfo] = useState<ActiveCameraStreamInfo | null>(null);

  const simImageSrc =
    role === 'packing'
      ? variantIndex % 2 === 0
        ? PACKING_OVERHEAD_IMG
        : PACKING_STATION_B_IMG
      : variantIndex % 2 === 0
      ? WAREHOUSE_AISLE_IMG
      : PACKING_OVERHEAD_IMG;

  useEffect(() => {
    if (onCanvasReady) {
      onCanvasReady(canvasRef.current);
    }
    return () => {
      if (onCanvasReady) onCanvasReady(null);
    };
  }, [onCanvasReady]);

  // Manage real webcam stream when streamSource === 'webcam'
  useEffect(() => {
    let activeStream: MediaStream | null = null;
    let cancelled = false;

    async function startWebcam() {
      if (streamSource !== 'webcam') {
        setWebcamStatus('idle');
        setFallbackNotice('');
        setStreamInfo(null);
        onStreamInfoRef.current?.(null);
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setWebcamStatus('fallback');
        setFallbackNotice('Perangkat browser tidak mendukung kamera langsung; menampilkan umpan simulasi.');
        setStreamInfo(null);
        onStreamInfoRef.current?.(null);
        return;
      }

      try {
        const constraints: MediaStreamConstraints = {
          video: buildVideoConstraints(qualityPreset, deviceId),
          audio: false,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = stream;

        const videoTrack = stream.getVideoTracks()[0];
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        if (videoTrack) {
          const detected = extractCameraStreamInfo(videoTrack, qualityPreset);
          // Refine dimensions once HTMLVideoElement finishes loading metadata if track settings omitted them
          if (videoRef.current && videoRef.current.videoWidth > 0) {
            detected.width = videoRef.current.videoWidth;
            detected.height = videoRef.current.videoHeight;
          }
          setStreamInfo(detected);
          onStreamInfoRef.current?.(detected);
        } else {
          setStreamInfo(null);
          onStreamInfoRef.current?.(null);
        }

        setWebcamStatus('active');
        setFallbackNotice('');
      } catch {
        if (!cancelled) {
          setWebcamStatus('fallback');
          setFallbackNotice('Kamera fisik belum terhubung/diizinkan; beralih ke mode simulasi CCTV.');
          setStreamInfo(null);
          onStreamInfoRef.current?.(null);
        }
      }
    }

    startWebcam();

    return () => {
      cancelled = true;
      if (activeStream) {
        activeStream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [streamSource, deviceId, qualityPreset]);

  const canvasDimensions = useMemo(
    () => resolveFeedCanvasDimensions(qualityPreset, compact, streamInfo),
    [qualityPreset, compact, streamInfo]
  );

  // Preload fallback/simulation image
  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = streamSource === 'ip_stream' && streamUrl ? streamUrl : simImageSrc;
    img.onload = () => {
      imgRef.current = img;
    };
    img.onerror = () => {
      // Fallback to local asset if IP stream fails
      if (img.src !== simImageSrc) {
        const fallback = new Image();
        fallback.src = simImageSrc;
        fallback.onload = () => {
          imgRef.current = fallback;
        };
      }
    };
  }, [streamSource, streamUrl, simImageSrc]);

  // Render live canvas frames with OSD burn-in
  useEffect(() => {
    let rafId = 0;
    let lastDraw = 0;
    const minIntervalMs = qualityPreset === 'sd_480' ? 45 : 30;

    const renderFrame = (ts: number) => {
      if (ts - lastDraw >= minIntervalMs) {
        lastDraw = ts;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) {
          const w = canvas.width;
          const h = canvas.height;
          const scale = w / 640;

          ctx.fillStyle = '#090d16';
          ctx.fillRect(0, 0, w, h);

          const video = videoRef.current;
          const hasLiveVideo =
            streamSource === 'webcam' &&
            webcamStatus === 'active' &&
            video &&
            video.readyState >= 2;

          if (hasLiveVideo && video) {
            const vw = video.videoWidth || w;
            const vh = video.videoHeight || h;
            const targetRatio = w / h;
            const sourceRatio = vw / vh;
            let sx = 0;
            let sy = 0;
            let sw = vw;
            let sh = vh;
            if (sourceRatio > targetRatio) {
              sw = vh * targetRatio;
              sx = (vw - sw) / 2;
            } else if (sourceRatio < targetRatio) {
              sh = vw / targetRatio;
              sy = (vh - sh) / 2;
            }
            ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
          } else if (imgRef.current && imgRef.current.complete) {
            // Subtle surveillance pan/zoom breathing for realistic live CCTV feel
            const pulse = Math.sin(ts / 3200) * (4 * scale);
            ctx.drawImage(
              imgRef.current,
              -6 * scale + pulse,
              -4 * scale,
              w + 12 * scale,
              h + 8 * scale
            );
            // Slight CCTV scanline tint
            ctx.fillStyle = 'rgba(9, 13, 22, 0.14)';
            ctx.fillRect(0, 0, w, h);
          } else {
            // Crisp dark grid fallback before image load
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
            ctx.lineWidth = Math.max(1, scale);
            const step = 40 * scale;
            for (let gx = 0; gx < w; gx += step) {
              ctx.beginPath();
              ctx.moveTo(gx, 0);
              ctx.lineTo(gx, h);
              ctx.stroke();
            }
            for (let gy = 0; gy < h; gy += step) {
              ctx.beginPath();
              ctx.moveTo(0, gy);
              ctx.lineTo(w, gy);
              ctx.stroke();
            }
          }

          // Subtle active recording frame border & moving timecode pulse
          if (isRecording) {
            const scanY = (ts / 18) % h;
            ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
            ctx.fillRect(0, scanY, w, Math.max(2, 2 * scale));

            const borderW = Math.max(3, 3 * scale);
            ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
            ctx.lineWidth = borderW;
            ctx.strokeRect(borderW / 2, borderW / 2, w - borderW, h - borderW);
          }

          // OSD Watermark Burn-In scaled cleanly with canvas resolution
          if (osdWatermark) {
            const topBarH = (compact ? 28 : 34) * scale;
            const bottomBarH = (compact ? 26 : 32) * scale;
            const padX = 12 * scale;
            const fontSize = Math.round((compact ? 11 : 13) * scale);

            // Top bar scrim
            ctx.fillStyle = 'rgba(9, 13, 22, 0.72)';
            ctx.fillRect(0, 0, w, topBarH);

            ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`;
            ctx.fillStyle = '#f8fafc';
            ctx.textBaseline = 'middle';

            const topLabel = `${channelLabel}  ·  ${stationCode}`;
            ctx.fillText(topLabel, padX, topBarH / 2);

            const now = new Date(Date.now() + (role === 'cctv' ? syncOffsetMs : 0));
            const stamp = `${now.toLocaleDateString('id-ID')} ${now.toLocaleTimeString('id-ID', {
              hour12: false,
            })}.${String(now.getMilliseconds()).padStart(3, '0')}`;
            const stampWidth = ctx.measureText(stamp).width;
            ctx.fillStyle = '#cbd5e1';
            ctx.fillText(stamp, w - stampWidth - padX, topBarH / 2);

            // Bottom bar scrim
            ctx.fillStyle = 'rgba(9, 13, 22, 0.76)';
            ctx.fillRect(0, h - bottomBarH, w, bottomBarH);

            const bottomY = h - bottomBarH / 2;
            if (isRecording) {
              ctx.fillStyle = '#ef4444';
              ctx.beginPath();
              ctx.arc(16 * scale, bottomY, 4.5 * scale, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#fca5a5';
              ctx.fillText('REC', 26 * scale, bottomY);
            } else {
              ctx.fillStyle = '#34d399';
              ctx.fillText('STANDBY', padX, bottomY);
            }

            const detectedPlatform = orderNumber
              ? detectMarketplaceFromCode(orderNumber)
              : 'Reguler';
            const platformSuffix =
              detectedPlatform === 'Shopee'
                ? ' [Shopee]'
                : detectedPlatform === 'Tokopedia / TikTok Shop'
                ? ' [Tokopedia/TikTok]'
                : '';
            const orderText = orderNumber
              ? `${orderPrefix}: ${orderNumber}${platformSuffix}`
              : emptyOrderText;
            ctx.fillStyle = orderNumber ? '#fbbf24' : '#94a3b8';
            const ordWidth = ctx.measureText(orderText).width;
            ctx.fillText(orderText, w - ordWidth - padX, bottomY);
          }
        }
      }
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [
    channelLabel,
    stationCode,
    orderNumber,
    streamSource,
    webcamStatus,
    isRecording,
    osdWatermark,
    syncOffsetMs,
    role,
    compact,
    orderPrefix,
    emptyOrderText,
    qualityPreset,
  ]);

  return (
    <div className="relative w-full aspect-video bg-slate-950 rounded-lg overflow-hidden border border-slate-800">
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas
        ref={canvasRef}
        width={canvasDimensions.width}
        height={canvasDimensions.height}
        className="w-full h-full object-cover block"
      />
      {!compact && fallbackNotice && (
        <div className="absolute bottom-9 left-3 right-3 bg-slate-950/90 border border-slate-700/80 rounded px-2.5 py-1.5 flex items-center gap-2 text-xs text-slate-300">
          <VideoOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="truncate">{fallbackNotice}</span>
        </div>
      )}
      {!compact && streamSource === 'webcam' && webcamStatus === 'active' && (
        <div className="absolute top-10 left-3 bg-slate-950/80 border border-emerald-500/40 rounded px-2 py-0.5 flex items-center gap-1.5 text-[11px] text-emerald-300 font-mono">
          <Camera className="w-3 h-3 shrink-0" />
          <span>
            Kamera Aktif
            {streamInfo ? ` · ${streamInfo.width}×${streamInfo.height}` : ''}
          </span>
        </div>
      )}
    </div>
  );
};

