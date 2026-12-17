export type StreamSource = 'webcam' | 'ip_stream' | 'simulation';
export type StationStatus = 'online' | 'recording' | 'standby';
export type CameraRole = 'packing' | 'cctv' | 'both';
export type OrderStatus = 'waiting' | 'recording' | 'completed' | 'flagged';
export type SyncStatus = 'pending' | 'synced' | 'partial' | 'verified';
export type EventType =
  | 'session_start'
  | 'scan_resi'
  | 'item_check'
  | 'bubble_wrap'
  | 'seal_tape'
  | 'snapshot'
  | 'cctv_sync'
  | 'session_end'
  | 'audit_flag'
  | 'audit_pass';
export type EventSource = 'packing_cam' | 'cctv_sync' | 'both';

// Synchronized validation constants matching firebase-blueprint.json
export const VALIDATION_LIMITS = {
  ID_MAX: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  STATION_CODE_MIN: 2,
  STATION_CODE_MAX: 24,
  STATION_CODE_REGEX: /^[A-Z0-9-]+$/,
  CCTV_CODE_MIN: 2,
  CCTV_CODE_MAX: 32,
  CCTV_CODE_REGEX: /^[A-Z0-9-]+$/,
  ORDER_NUMBER_MIN: 3,
  ORDER_NUMBER_MAX: 64,
  ORDER_NUMBER_REGEX: /^[a-zA-Z0-9\-_./]+$/,
  NAME_MAX: 80,
  CUSTOMER_NAME_MAX: 100,
  COURIER_MAX: 40,
  TRACKING_MAX: 64,
  ITEM_SUMMARY_MAX: 300,
  NOTES_MAX: 500,
  URL_MAX: 300,
  DEVICE_ID_MAX: 200,
  DEVICE_LABEL_MAX: 160,
  LOCATION_MAX: 100,
  LABEL_MAX: 100,
  SYNC_OFFSET_MIN: -5000,
  SYNC_OFFSET_MAX: 5000,
  PREBUFFER_MIN: 0,
  PREBUFFER_MAX: 30,
};

export interface PackingStation {
  id: string;
  ownerId: string;
  code: string;
  name: string;
  cctvChannelCode: string;
  cctvName: string;
  streamSource: StreamSource;
  streamUrl: string;
  packingCamDeviceId: string;
  cctvCamDeviceId: string;
  syncOffsetMs: number;
  preBufferSec: number;
  autoSyncOnScan: boolean;
  osdWatermark: boolean;
  status: StationStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PackingCamera {
  id: string;
  ownerId: string;
  code: string;
  name: string;
  role: CameraRole;
  streamSource: StreamSource;
  deviceId: string;
  deviceLabel: string;
  streamUrl: string;
  location: string;
  isActive: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PackingOrder {
  id: string;
  ownerId: string;
  orderNumber: string;
  customerName: string;
  courier: string;
  trackingNumber: string;
  itemSummary: string;
  itemCount: number;
  stationId: string;
  stationCode: string;
  cctvChannelCode: string;
  operatorName: string;
  status: OrderStatus;
  syncStatus: SyncStatus;
  syncOffsetMs: number;
  durationSec: number;
  snapshotCount: number;
  hasLocalVideo: boolean;
  localClipKey: string;
  driveFileId?: string;
  driveWebViewLink?: string;
  notes: string;
  startedAtIso: string;
  completedAtIso: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TimelineEvent {
  id: string;
  ownerId: string;
  orderId: string;
  orderNumber: string;
  eventType: EventType;
  label: string;
  elapsedSec: number;
  cctvChannelCode: string;
  source: EventSource;
  createdAt?: unknown;
}

export interface SnapshotRecord {
  id: string;
  orderNumber: string;
  elapsedSec: number;
  capturedAtIso: string;
  sourceLabel: string;
  dataUrl: string;
}

export interface LocalMediaClip {
  clipKey: string;
  orderNumber: string;
  videoBlob?: Blob;
  mimeType?: string;
  snapshots: SnapshotRecord[];
  savedAtIso: string;
}

export type UnboxingCondition = 'complete' | 'issue';

export interface LocalUnboxingRecord {
  id: string;
  orderNumber: string;
  condition: UnboxingCondition;
  notes: string;
  operatorName: string;
  cameraLabel: string;
  durationSec: number;
  snapshots: SnapshotRecord[];
  videoBlob?: Blob;
  mimeType?: string;
  recordedAtIso: string;
}
