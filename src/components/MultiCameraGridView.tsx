import React from 'react';
import { ArrowUpRight, MonitorPlay } from 'lucide-react';
import { PackingOrder, PackingStation } from '../types/packing';
import { CameraCanvasFeed } from './CameraCanvasFeed';

interface MultiCameraGridViewProps {
  stations: PackingStation[];
  orders: PackingOrder[];
  onOpenStationRecorder: (stationId: string, orderId: string | null) => void;
  onGoToConfig: () => void;
}

export const MultiCameraGridView: React.FC<MultiCameraGridViewProps> = ({
  stations,
  orders,
  onOpenStationRecorder,
  onGoToConfig,
}) => {
  if (stations.length === 0) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-10 text-center space-y-4">
        <MonitorPlay className="w-10 h-10 text-amber-400 mx-auto" />
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-slate-100">
            Monitor Multi-CCTV Belum Tersedia
          </h3>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Tambahkan minimal satu stasiun packing dan channel CCTV pengawas untuk memantau seluruh meja secara bersamaan.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToConfig}
          className="px-4 py-2 text-sm font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
        >
          Tambah Stasiun & CCTV
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Dinding Monitor Pengawas ({stations.length} Channel Aktif)
          </h2>
          <p className="text-xs text-slate-400">
            Pemantauan langsung seluruh kamera meja packing dan channel CCTV pengawas beserta nomor pemesanan aktif.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToConfig}
          className="px-3.5 py-2 text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors cursor-pointer"
        >
          Kelola Channel CCTV
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {stations.map((station, idx) => {
          const activeRec = orders.find(
            (o) => o.stationId === station.id && o.status === 'recording'
          );
          const nextWait = orders.find(
            (o) => o.stationId === station.id && o.status === 'waiting'
          );
          const displayOrder = activeRec || nextWait || null;
          const isRec = Boolean(activeRec) || station.status === 'recording';

          return (
            <div
              key={station.id}
              className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-slate-800">
                <div>
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-mono font-semibold text-slate-100">
                      {station.code}
                    </span>
                    <span className="text-xs text-slate-500">↔</span>
                    <span className="text-sm font-mono font-semibold text-amber-400">
                      {station.cctvChannelCode}
                    </span>
                  </div>
                  <div className="text-xs text-slate-400">
                    {station.name} · {station.cctvName}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onOpenStationRecorder(station.id, displayOrder ? displayOrder.id : null)
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-slate-800 text-slate-100 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Buka Stasiun
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <CameraCanvasFeed
                  role="packing"
                  channelLabel="PACK-CAM"
                  stationCode={station.code}
                  orderNumber={displayOrder?.orderNumber}
                  streamSource={station.streamSource}
                  deviceId={station.packingCamDeviceId}
                  streamUrl={station.streamUrl}
                  isRecording={isRec}
                  osdWatermark={station.osdWatermark}
                  variantIndex={idx}
                  compact
                />
                <CameraCanvasFeed
                  role="cctv"
                  channelLabel={station.cctvChannelCode}
                  stationCode={station.code}
                  orderNumber={displayOrder?.orderNumber}
                  streamSource={station.cctvCamDeviceId ? 'webcam' : station.streamSource}
                  deviceId={station.cctvCamDeviceId}
                  streamUrl={station.streamUrl}
                  isRecording={isRec}
                  osdWatermark={station.osdWatermark}
                  syncOffsetMs={station.syncOffsetMs}
                  variantIndex={idx + 1}
                  compact
                />
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <span className="font-mono text-slate-400 tabular-nums">
                  {displayOrder
                    ? `Order: ${displayOrder.orderNumber} (${displayOrder.customerName})`
                    : 'Antrean kosong'}
                </span>
                <span className="font-mono text-slate-500 tabular-nums">
                  Offset {station.syncOffsetMs >= 0 ? '+' : ''}
                  {station.syncOffsetMs} ms · Buffer {station.preBufferSec}d
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
