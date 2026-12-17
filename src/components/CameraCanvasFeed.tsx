import React, { useEffect, useRef, useState } from 'react';
import { Camera, VideoOff } from 'lucide-react';
import { StreamSource } from '../types/packing';
import { detectMarketplaceFromCode } from '../lib/orderDetection';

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
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [webcamStatus, setWebcamStatus] = useState<'idle' | 'active' | 'fallback'>('idle');
  const [fallbackNotice, setFallbackNotice] = useState<string>('');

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
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setWebcamStatus('fallback');
        setFallbackNotice('Perangkat browser tidak mendukung kamera langsung; menampilkan umpan simulasi.');
        return;
      }

      try {
        const constraints: MediaStreamConstraints = {
          video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setWebcamStatus('active');
        setFallbackNotice('');
      } catch {
        if (!cancelled) {
          setWebcamStatus('fallback');
          setFallbackNotice('Kamera fisik belum terhubung/diizinkan; beralih ke mode simulasi CCTV.');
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
  }, [streamSource, deviceId]);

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

    const renderFrame = (ts: number) => {
      // Cap around ~24fps to stay responsive and lightweight
      if (ts - lastDraw >= 40) {
        lastDraw = ts;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) {
          const w = canvas.width;
          const h = canvas.height;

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
            const pulse = Math.sin(ts / 3200) * 4;
            ctx.drawImage(imgRef.current, -6 + pulse, -4, w + 12, h + 8);
            // Slight CCTV scanline tint
            ctx.fillStyle = 'rgba(9, 13, 22, 0.14)';
            ctx.fillRect(0, 0, w, h);
          } else {
            // Crisp dark grid fallback before image load
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
            ctx.lineWidth = 1;
            for (let gx = 0; gx < w; gx += 40) {
              ctx.beginPath();
              ctx.moveTo(gx, 0);
              ctx.lineTo(gx, h);
              ctx.stroke();
            }
            for (let gy = 0; gy < h; gy += 40) {
              ctx.beginPath();
              ctx.moveTo(0, gy);
              ctx.lineTo(w, gy);
              ctx.stroke();
            }
          }

          // Subtle active recording frame border & moving timecode pulse
          if (isRecording) {
            const scanY = ((ts / 18) % h);
            ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
            ctx.fillRect(0, scanY, w, 2);

            ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
            ctx.lineWidth = 3;
            ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
          }

          // OSD Watermark Burn-In
          if (osdWatermark) {
            // Top bar scrim
            ctx.fillStyle = 'rgba(9, 13, 22, 0.72)';
            ctx.fillRect(0, 0, w, compact ? 28 : 34);

            ctx.font = compact
              ? '600 11px "JetBrains Mono", monospace'
              : '600 13px "JetBrains Mono", monospace';
            ctx.fillStyle = '#f8fafc';
            ctx.textBaseline = 'middle';

            const topLabel = `${channelLabel}  ·  ${stationCode}`;
            ctx.fillText(topLabel, 12, compact ? 14 : 17);

            const now = new Date(Date.now() + (role === 'cctv' ? syncOffsetMs : 0));
            const stamp = `${now.toLocaleDateString('id-ID')} ${now.toLocaleTimeString('id-ID', {
              hour12: false,
            })}.${String(now.getMilliseconds()).padStart(3, '0')}`;
            const stampWidth = ctx.measureText(stamp).width;
            ctx.fillStyle = '#cbd5e1';
            ctx.fillText(stamp, w - stampWidth - 12, compact ? 14 : 17);

            // Bottom bar scrim
            ctx.fillStyle = 'rgba(9, 13, 22, 0.76)';
            ctx.fillRect(0, h - (compact ? 26 : 32), w, compact ? 26 : 32);

            if (isRecording) {
              ctx.fillStyle = '#ef4444';
              ctx.beginPath();
              ctx.arc(16, h - (compact ? 13 : 16), 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#fca5a5';
              ctx.fillText('REC', 26, h - (compact ? 13 : 16));
            } else {
              ctx.fillStyle = '#34d399';
              ctx.fillText('STANDBY', 12, h - (compact ? 13 : 16));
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
            ctx.fillText(orderText, w - ordWidth - 12, h - (compact ? 13 : 16));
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
  ]);

  return (
    <div className="relative w-full aspect-video bg-slate-950 rounded-lg overflow-hidden border border-slate-800">
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas
        ref={canvasRef}
        width={640}
        height={360}
        className="w-full h-full object-cover block"
      />
      {!compact && fallbackNotice && (
        <div className="absolute bottom-9 left-3 right-3 bg-slate-950/90 border border-slate-700/80 rounded px-2.5 py-1.5 flex items-center gap-2 text-xs text-slate-300">
          <VideoOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="truncate">{fallbackNotice}</span>
        </div>
      )}
      {!compact && streamSource === 'webcam' && webcamStatus === 'active' && (
        <div className="absolute top-10 left-3 bg-slate-950/80 border border-emerald-500/40 rounded px-2 py-0.5 flex items-center gap-1.5 text-[11px] text-emerald-300">
          <Camera className="w-3 h-3" />
          <span>Kamera Aktif</span>
        </div>
      )}
    </div>
  );
};
