import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { deleteClipMedia } from './mediaVault';
import {
  CameraRole,
  EventSource,
  EventType,
  OrderStatus,
  PackingCamera,
  PackingOrder,
  PackingStation,
  StationStatus,
  StreamSource,
  SyncStatus,
  TimelineEvent,
  VALIDATION_LIMITS,
} from '../types/packing';

function clampInt(val: number, min: number, max: number): number {
  const rounded = Math.round(Number.isFinite(val) ? val : 0);
  return Math.max(min, Math.min(max, rounded));
}

function sanitizeText(val: string, maxLen: number): string {
  return (val || '').trim().slice(0, maxLen);
}

export function sanitizeCode(val: string, maxLen: number): string {
  return (val || '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxLen);
}

export function sanitizeOrderNumber(val: string): string {
  return (val || '')
    .trim()
    .replace(/[^a-zA-Z0-9\-_./]/g, '-')
    .slice(0, VALIDATION_LIMITS.ORDER_NUMBER_MAX);
}

function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export async function upsertUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = sanitizeText(user.displayName || user.email?.split('@')[0] || 'Supervisor', 100);
    const email = sanitizeText(user.email || 'user@example.com', 160);
    const photoUrl = sanitizeText(user.photoURL || '', 500);

    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        email,
        photoUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName,
        email,
        photoUrl,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeStations(
  uid: string,
  onData: (stations: PackingStation[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = 'stations';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc'),
    limit(20)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: PackingStation[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PackingStation, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribePackingOrders(
  uid: string,
  onData: (orders: PackingOrder[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = 'packingOrders';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: PackingOrder[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PackingOrder, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function fetchOrderTimeline(
  orderId: string,
  uid?: string
): Promise<TimelineEvent[]> {
  const path = `packingOrders/${orderId}/timelineEvents`;
  const ownerUid = uid || auth.currentUser?.uid;
  if (!ownerUid) {
    handleFirestoreError(
      new Error('Pengguna belum terautentikasi.'),
      OperationType.LIST,
      path
    );
  }
  try {
    const q = query(
      collection(db, 'packingOrders', orderId, 'timelineEvents'),
      where('ownerId', '==', ownerUid),
      orderBy('elapsedSec', 'asc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<TimelineEvent, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeOrderTimeline(
  uid: string,
  orderId: string,
  onData: (events: TimelineEvent[]) => void
): Unsubscribe {
  const path = `packingOrders/${orderId}/timelineEvents`;
  const q = query(
    collection(db, 'packingOrders', orderId, 'timelineEvents'),
    where('ownerId', '==', uid),
    orderBy('elapsedSec', 'asc'),
    limit(100)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: TimelineEvent[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<TimelineEvent, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export interface CreateStationInput {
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
}

export async function createStation(uid: string, input: CreateStationInput): Promise<string> {
  const id = makeDocId('st');
  const path = `stations/${id}`;
  const code = sanitizeCode(input.code, VALIDATION_LIMITS.STATION_CODE_MAX);
  const cctvChannelCode = sanitizeCode(input.cctvChannelCode, VALIDATION_LIMITS.CCTV_CODE_MAX);
  if (code.length < 2 || cctvChannelCode.length < 2) {
    throw new Error('Kode stasiun dan kode channel CCTV minimal 2 karakter alfanumerik.');
  }

  try {
    await setDoc(doc(db, 'stations', id), {
      ownerId: uid,
      code,
      name: sanitizeText(input.name, VALIDATION_LIMITS.NAME_MAX) || code,
      cctvChannelCode,
      cctvName: sanitizeText(input.cctvName, VALIDATION_LIMITS.NAME_MAX) || cctvChannelCode,
      streamSource: input.streamSource,
      streamUrl: sanitizeText(input.streamUrl, VALIDATION_LIMITS.URL_MAX),
      packingCamDeviceId: sanitizeText(input.packingCamDeviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      cctvCamDeviceId: sanitizeText(input.cctvCamDeviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      syncOffsetMs: clampInt(input.syncOffsetMs, VALIDATION_LIMITS.SYNC_OFFSET_MIN, VALIDATION_LIMITS.SYNC_OFFSET_MAX),
      preBufferSec: clampInt(input.preBufferSec, VALIDATION_LIMITS.PREBUFFER_MIN, VALIDATION_LIMITS.PREBUFFER_MAX),
      autoSyncOnScan: Boolean(input.autoSyncOnScan),
      osdWatermark: Boolean(input.osdWatermark),
      status: 'online' as StationStatus,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateStationConfig(
  stationId: string,
  input: Omit<CreateStationInput, 'code'> & { status?: StationStatus }
): Promise<void> {
  const path = `stations/${stationId}`;
  const cctvChannelCode = sanitizeCode(input.cctvChannelCode, VALIDATION_LIMITS.CCTV_CODE_MAX);
  if (cctvChannelCode.length < 2) {
    throw new Error('Kode channel CCTV minimal 2 karakter.');
  }

  try {
    await updateDoc(doc(db, 'stations', stationId), {
      name: sanitizeText(input.name, VALIDATION_LIMITS.NAME_MAX),
      cctvChannelCode,
      cctvName: sanitizeText(input.cctvName, VALIDATION_LIMITS.NAME_MAX),
      streamSource: input.streamSource,
      streamUrl: sanitizeText(input.streamUrl, VALIDATION_LIMITS.URL_MAX),
      packingCamDeviceId: sanitizeText(input.packingCamDeviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      cctvCamDeviceId: sanitizeText(input.cctvCamDeviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      syncOffsetMs: clampInt(input.syncOffsetMs, VALIDATION_LIMITS.SYNC_OFFSET_MIN, VALIDATION_LIMITS.SYNC_OFFSET_MAX),
      preBufferSec: clampInt(input.preBufferSec, VALIDATION_LIMITS.PREBUFFER_MIN, VALIDATION_LIMITS.PREBUFFER_MAX),
      autoSyncOnScan: Boolean(input.autoSyncOnScan),
      osdWatermark: Boolean(input.osdWatermark),
      ...(input.status ? { status: input.status } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateStationStatus(stationId: string, status: StationStatus): Promise<void> {
  const path = `stations/${stationId}`;
  try {
    await updateDoc(doc(db, 'stations', stationId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteStation(stationId: string): Promise<void> {
  const path = `stations/${stationId}`;
  try {
    await deleteDoc(doc(db, 'stations', stationId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribePackingCameras(
  uid: string,
  onData: (cameras: PackingCamera[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = 'packingCameras';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'asc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: PackingCamera[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PackingCamera, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export interface CreatePackingCameraInput {
  code: string;
  name: string;
  role: CameraRole;
  streamSource: StreamSource;
  deviceId: string;
  deviceLabel: string;
  streamUrl: string;
  location: string;
  isActive?: boolean;
}

export async function createPackingCamera(
  uid: string,
  input: CreatePackingCameraInput
): Promise<string> {
  const id = makeDocId('cam');
  const path = `packingCameras/${id}`;
  const code = sanitizeCode(input.code, VALIDATION_LIMITS.STATION_CODE_MAX);
  if (code.length < 2) {
    throw new Error('Kode kamera minimal 2 karakter alfanumerik.');
  }

  try {
    await setDoc(doc(db, 'packingCameras', id), {
      ownerId: uid,
      code,
      name: sanitizeText(input.name, VALIDATION_LIMITS.NAME_MAX) || code,
      role: input.role,
      streamSource: input.streamSource,
      deviceId: sanitizeText(input.deviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      deviceLabel: sanitizeText(input.deviceLabel, VALIDATION_LIMITS.DEVICE_LABEL_MAX),
      streamUrl: sanitizeText(input.streamUrl, VALIDATION_LIMITS.URL_MAX),
      location: sanitizeText(input.location, VALIDATION_LIMITS.LOCATION_MAX),
      isActive: input.isActive ?? true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updatePackingCamera(
  cameraId: string,
  input: Omit<CreatePackingCameraInput, 'code'>
): Promise<void> {
  const path = `packingCameras/${cameraId}`;
  try {
    await updateDoc(doc(db, 'packingCameras', cameraId), {
      name: sanitizeText(input.name, VALIDATION_LIMITS.NAME_MAX),
      role: input.role,
      streamSource: input.streamSource,
      deviceId: sanitizeText(input.deviceId, VALIDATION_LIMITS.DEVICE_ID_MAX),
      deviceLabel: sanitizeText(input.deviceLabel, VALIDATION_LIMITS.DEVICE_LABEL_MAX),
      streamUrl: sanitizeText(input.streamUrl, VALIDATION_LIMITS.URL_MAX),
      location: sanitizeText(input.location, VALIDATION_LIMITS.LOCATION_MAX),
      isActive: input.isActive ?? true,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function togglePackingCameraActive(
  cameraId: string,
  isActive: boolean
): Promise<void> {
  const path = `packingCameras/${cameraId}`;
  try {
    await updateDoc(doc(db, 'packingCameras', cameraId), {
      isActive: Boolean(isActive),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePackingCamera(cameraId: string): Promise<void> {
  const path = `packingCameras/${cameraId}`;
  try {
    await deleteDoc(doc(db, 'packingCameras', cameraId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface CreatePackingOrderInput {
  orderNumber: string;
  customerName: string;
  courier: string;
  trackingNumber: string;
  itemSummary: string;
  itemCount: number;
  station: PackingStation;
  operatorName: string;
  notes?: string;
}

export async function createPackingOrder(
  uid: string,
  input: CreatePackingOrderInput
): Promise<string> {
  const id = makeDocId('ord');
  const path = `packingOrders/${id}`;
  const orderNumber = sanitizeOrderNumber(input.orderNumber);
  if (orderNumber.length < VALIDATION_LIMITS.ORDER_NUMBER_MIN) {
    throw new Error('Nomor pemesanan minimal 3 karakter.');
  }

  try {
    await setDoc(doc(db, 'packingOrders', id), {
      ownerId: uid,
      orderNumber,
      customerName: sanitizeText(input.customerName, VALIDATION_LIMITS.CUSTOMER_NAME_MAX) || 'Pelanggan',
      courier: sanitizeText(input.courier, VALIDATION_LIMITS.COURIER_MAX) || 'Reguler',
      trackingNumber: sanitizeText(input.trackingNumber, VALIDATION_LIMITS.TRACKING_MAX),
      itemSummary: sanitizeText(input.itemSummary, VALIDATION_LIMITS.ITEM_SUMMARY_MAX) || 'Paket Barang',
      itemCount: clampInt(input.itemCount, 1, 9999),
      stationId: input.station.id,
      stationCode: input.station.code,
      cctvChannelCode: input.station.cctvChannelCode,
      operatorName: sanitizeText(input.operatorName, VALIDATION_LIMITS.NAME_MAX) || 'Operator',
      status: 'waiting' as OrderStatus,
      syncStatus: 'pending' as SyncStatus,
      syncOffsetMs: clampInt(
        input.station.syncOffsetMs,
        VALIDATION_LIMITS.SYNC_OFFSET_MIN,
        VALIDATION_LIMITS.SYNC_OFFSET_MAX
      ),
      durationSec: 0,
      snapshotCount: 0,
      hasLocalVideo: false,
      localClipKey: `clip_${id}`,
      driveFileId: '',
      driveWebViewLink: '',
      notes: sanitizeText(input.notes || '', VALIDATION_LIMITS.NOTES_MAX),
      startedAtIso: '',
      completedAtIso: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateOrderSessionProgress(
  orderId: string,
  payload: {
    status: OrderStatus;
    syncStatus: SyncStatus;
    syncOffsetMs: number;
    stationId: string;
    stationCode: string;
    cctvChannelCode: string;
    operatorName: string;
    durationSec: number;
    snapshotCount: number;
    hasLocalVideo: boolean;
    localClipKey: string;
    driveFileId?: string;
    driveWebViewLink?: string;
    notes: string;
    startedAtIso: string;
    completedAtIso: string;
  }
): Promise<void> {
  const path = `packingOrders/${orderId}`;
  try {
    await updateDoc(doc(db, 'packingOrders', orderId), {
      status: payload.status,
      syncStatus: payload.syncStatus,
      syncOffsetMs: clampInt(payload.syncOffsetMs, VALIDATION_LIMITS.SYNC_OFFSET_MIN, VALIDATION_LIMITS.SYNC_OFFSET_MAX),
      stationId: payload.stationId,
      stationCode: sanitizeCode(payload.stationCode, VALIDATION_LIMITS.STATION_CODE_MAX),
      cctvChannelCode: sanitizeCode(payload.cctvChannelCode, VALIDATION_LIMITS.CCTV_CODE_MAX),
      operatorName: sanitizeText(payload.operatorName, VALIDATION_LIMITS.NAME_MAX) || 'Operator',
      durationSec: clampInt(payload.durationSec, 0, 86400),
      snapshotCount: clampInt(payload.snapshotCount, 0, 100),
      hasLocalVideo: Boolean(payload.hasLocalVideo),
      localClipKey: sanitizeText(payload.localClipKey, 128),
      ...(payload.driveFileId !== undefined ? { driveFileId: sanitizeText(payload.driveFileId, 128) } : {}),
      ...(payload.driveWebViewLink !== undefined ? { driveWebViewLink: sanitizeText(payload.driveWebViewLink, 300) } : {}),
      notes: sanitizeText(payload.notes, VALIDATION_LIMITS.NOTES_MAX),
      startedAtIso: sanitizeText(payload.startedAtIso, 40),
      completedAtIso: sanitizeText(payload.completedAtIso, 40),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveOrderDriveLink(
  orderId: string,
  payload: {
    status: 'completed' | 'flagged';
    syncStatus: SyncStatus;
    driveFileId: string;
    driveWebViewLink: string;
    notes: string;
  }
): Promise<void> {
  const path = `packingOrders/${orderId}`;
  try {
    await updateDoc(doc(db, 'packingOrders', orderId), {
      status: payload.status,
      syncStatus: payload.syncStatus,
      driveFileId: sanitizeText(payload.driveFileId, 128),
      driveWebViewLink: sanitizeText(payload.driveWebViewLink, 300),
      notes: sanitizeText(payload.notes, VALIDATION_LIMITS.NOTES_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function auditPackingOrder(
  orderId: string,
  payload: {
    status: 'completed' | 'flagged';
    syncStatus: SyncStatus;
    notes: string;
  }
): Promise<void> {
  const path = `packingOrders/${orderId}`;
  try {
    await updateDoc(doc(db, 'packingOrders', orderId), {
      status: payload.status,
      syncStatus: payload.syncStatus,
      notes: sanitizeText(payload.notes, VALIDATION_LIMITS.NOTES_MAX),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addTimelineEvent(
  uid: string,
  order: Pick<PackingOrder, 'id' | 'orderNumber' | 'cctvChannelCode'>,
  input: {
    eventType: EventType;
    label: string;
    elapsedSec: number;
    source: EventSource;
  }
): Promise<string> {
  const eventId = makeDocId('evt');
  const path = `packingOrders/${order.id}/timelineEvents/${eventId}`;
  try {
    await setDoc(doc(db, 'packingOrders', order.id, 'timelineEvents', eventId), {
      ownerId: uid,
      orderId: order.id,
      orderNumber: order.orderNumber,
      eventType: input.eventType,
      label: sanitizeText(input.label, VALIDATION_LIMITS.LABEL_MAX) || input.eventType,
      elapsedSec: clampInt(input.elapsedSec, 0, 86400),
      cctvChannelCode: order.cctvChannelCode,
      source: input.source,
      createdAt: serverTimestamp(),
    });
    return eventId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deletePackingOrder(
  orderId: string,
  uid?: string,
  localClipKey?: string
): Promise<void> {
  const path = `packingOrders/${orderId}`;
  const ownerUid = uid || auth.currentUser?.uid;
  if (!ownerUid) {
    handleFirestoreError(
      new Error('Pengguna belum terautentikasi.'),
      OperationType.DELETE,
      path
    );
  }
  try {
    while (true) {
      const eventsSnap = await getDocs(
        query(
          collection(db, 'packingOrders', orderId, 'timelineEvents'),
          where('ownerId', '==', ownerUid),
          limit(100)
        )
      );
      if (eventsSnap.empty) break;
      const eventsBatch = writeBatch(db);
      eventsSnap.docs.forEach((evtDoc) => {
        eventsBatch.delete(evtDoc.ref);
      });
      await eventsBatch.commit();
      if (eventsSnap.size < 100) break;
    }

    await deleteDoc(doc(db, 'packingOrders', orderId));

    if (localClipKey) {
      await deleteClipMedia(localClipKey).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function seedDemoWorkspace(uid: string, operatorName: string): Promise<void> {
  const st1Id = makeDocId('st_a1');
  const st2Id = makeDocId('st_a2');
  const st3Id = makeDocId('st_b1');

  const ord1Id = makeDocId('ord_1');
  const ord2Id = makeDocId('ord_2');
  const ord3Id = makeDocId('ord_3');
  const ord4Id = makeDocId('ord_4');

  const batch = writeBatch(db);
  const now = new Date();
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60000).toISOString();

  const stationsData = [
    {
      id: st1Id,
      code: 'MEJA-PACK-01',
      name: 'Meja Packing Utama A1',
      cctvChannelCode: 'CCTV-GDG-01',
      cctvName: 'Overhead Meja A1 & Lorong Timur',
      streamSource: 'simulation',
      streamUrl: '',
      packingCamDeviceId: '',
      cctvCamDeviceId: '',
      syncOffsetMs: 120,
      preBufferSec: 5,
      autoSyncOnScan: true,
      osdWatermark: true,
      status: 'online',
    },
    {
      id: st2Id,
      code: 'MEJA-PACK-02',
      name: 'Meja Packing Express A2',
      cctvChannelCode: 'CCTV-GDG-02',
      cctvName: 'Dome Gudang Tengah & Rak B',
      streamSource: 'simulation',
      streamUrl: '',
      packingCamDeviceId: '',
      cctvCamDeviceId: '',
      syncOffsetMs: 85,
      preBufferSec: 5,
      autoSyncOnScan: true,
      osdWatermark: true,
      status: 'online',
    },
    {
      id: st3Id,
      code: 'MEJA-PACK-03',
      name: 'Meja Packing Barang Pecah Belah',
      cctvChannelCode: 'CCTV-GDG-03',
      cctvName: 'Kamera Timbangan & Printer Resi',
      streamSource: 'simulation',
      streamUrl: '',
      packingCamDeviceId: '',
      cctvCamDeviceId: '',
      syncOffsetMs: 150,
      preBufferSec: 10,
      autoSyncOnScan: true,
      osdWatermark: true,
      status: 'standby',
    },
  ];

  const stationsBatch = writeBatch(db);
  for (const st of stationsData) {
    stationsBatch.set(doc(db, 'stations', st.id), {
      ownerId: uid,
      code: st.code,
      name: st.name,
      cctvChannelCode: st.cctvChannelCode,
      cctvName: st.cctvName,
      streamSource: st.streamSource,
      streamUrl: st.streamUrl,
      packingCamDeviceId: st.packingCamDeviceId,
      cctvCamDeviceId: st.cctvCamDeviceId,
      syncOffsetMs: st.syncOffsetMs,
      preBufferSec: st.preBufferSec,
      autoSyncOnScan: st.autoSyncOnScan,
      osdWatermark: st.osdWatermark,
      status: st.status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const cam1Id = makeDocId('cam_1');
  const cam2Id = makeDocId('cam_2');
  const camerasData = [
    {
      id: cam1Id,
      code: 'CAM-PACK-01',
      name: 'Kamera Meja Packing A1',
      role: 'packing',
      streamSource: 'simulation',
      deviceId: '',
      deviceLabel: '',
      streamUrl: '',
      location: 'Meja Packing Utama A1',
      isActive: true,
    },
    {
      id: cam2Id,
      code: 'CAM-CCTV-01',
      name: 'CCTV Overhead Lorong Timur',
      role: 'cctv',
      streamSource: 'simulation',
      deviceId: '',
      deviceLabel: '',
      streamUrl: '',
      location: 'Area Packing & Lorong Timur',
      isActive: true,
    },
  ];

  for (const cam of camerasData) {
    stationsBatch.set(doc(db, 'packingCameras', cam.id), {
      ownerId: uid,
      code: cam.code,
      name: cam.name,
      role: cam.role,
      streamSource: cam.streamSource,
      deviceId: cam.deviceId,
      deviceLabel: cam.deviceLabel,
      streamUrl: cam.streamUrl,
      location: cam.location,
      isActive: cam.isActive,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const ordersData = [
    {
      id: ord1Id,
      orderNumber: 'ORD-20261216-0104',
      customerName: 'Rina Kusuma',
      courier: 'JNE Express',
      trackingNumber: 'JNE8829104412',
      itemSummary: '2x Router WiFi 6 Dual Band, 1x Kabel LAN Cat6 10m',
      itemCount: 3,
      stationId: st1Id,
      stationCode: 'MEJA-PACK-01',
      cctvChannelCode: 'CCTV-GDG-01',
      status: 'waiting',
      syncStatus: 'pending',
      syncOffsetMs: 120,
      durationSec: 0,
      snapshotCount: 0,
      notes: 'Prioritas kirim sore, wajib bubble wrap ganda.',
      startedAtIso: '',
      completedAtIso: '',
    },
    {
      id: ord2Id,
      orderNumber: 'ORD-20261216-0103',
      customerName: 'Dimas Prasetyo',
      courier: 'SiCepat BEST',
      trackingNumber: 'SC0049182736',
      itemSummary: '1x Kamera Mirrorless Body Kit + Lensa 35mm',
      itemCount: 2,
      stationId: st1Id,
      stationCode: 'MEJA-PACK-01',
      cctvChannelCode: 'CCTV-GDG-01',
      status: 'completed',
      syncStatus: 'verified',
      syncOffsetMs: 120,
      durationSec: 48,
      snapshotCount: 2,
      notes: 'Segel fragile dan stiker QC terpasang jelas di rekaman CCTV.',
      startedAtIso: minsAgo(35),
      completedAtIso: minsAgo(34),
    },
    {
      id: ord3Id,
      orderNumber: 'ORD-20261216-0102',
      customerName: 'Toko Sinar Mandiri',
      courier: 'J&T Cargo',
      trackingNumber: 'JT992018371',
      itemSummary: '4x Lampu Sorot LED Gudang 100W',
      itemCount: 4,
      stationId: st2Id,
      stationCode: 'MEJA-PACK-02',
      cctvChannelCode: 'CCTV-GDG-02',
      status: 'flagged',
      syncStatus: 'synced',
      syncOffsetMs: 85,
      durationSec: 63,
      snapshotCount: 1,
      notes: 'Perlu cek ulang jumlah unit ke-4 sebelum serah terima kurir.',
      startedAtIso: minsAgo(75),
      completedAtIso: minsAgo(74),
    },
    {
      id: ord4Id,
      orderNumber: 'ORD-20261216-0101',
      customerName: 'Budi Santoso',
      courier: 'AnterAja SameDay',
      trackingNumber: 'AA771829304',
      itemSummary: '1x Mechanical Keyboard TKL + Wrist Rest',
      itemCount: 2,
      stationId: st3Id,
      stationCode: 'MEJA-PACK-03',
      cctvChannelCode: 'CCTV-GDG-03',
      status: 'waiting',
      syncStatus: 'pending',
      syncOffsetMs: 150,
      durationSec: 0,
      snapshotCount: 0,
      notes: '',
      startedAtIso: '',
      completedAtIso: '',
    },
  ];

  const ordersBatch = writeBatch(db);
  for (const ord of ordersData) {
    ordersBatch.set(doc(db, 'packingOrders', ord.id), {
      ownerId: uid,
      orderNumber: ord.orderNumber,
      customerName: ord.customerName,
      courier: ord.courier,
      trackingNumber: ord.trackingNumber,
      itemSummary: ord.itemSummary,
      itemCount: ord.itemCount,
      stationId: ord.stationId,
      stationCode: ord.stationCode,
      cctvChannelCode: ord.cctvChannelCode,
      operatorName: sanitizeText(operatorName, VALIDATION_LIMITS.NAME_MAX) || 'Supervisor',
      status: ord.status,
      syncStatus: ord.syncStatus,
      syncOffsetMs: ord.syncOffsetMs,
      durationSec: ord.durationSec,
      snapshotCount: ord.snapshotCount,
      hasLocalVideo: false,
      localClipKey: `clip_${ord.id}`,
      driveFileId: '',
      driveWebViewLink: '',
      notes: ord.notes,
      startedAtIso: ord.startedAtIso,
      completedAtIso: ord.completedAtIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    // Commit stations first so packingOrders security rules can verify parent station ownership
    await stationsBatch.commit();
    await ordersBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'seedDemoWorkspace');
  }
}
