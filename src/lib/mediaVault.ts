import { LocalMediaClip, LocalUnboxingRecord, SnapshotRecord } from '../types/packing';

const DB_NAME = 'PackGuardMediaVault';
const DB_VERSION = 2;
const STORE_NAME = 'clips';
const UNBOXING_STORE_NAME = 'unboxingClips';

function openVault(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'clipKey' });
      }
      if (!db.objectStoreNames.contains(UNBOXING_STORE_NAME)) {
        db.createObjectStore(UNBOXING_STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveClipMedia(clip: LocalMediaClip): Promise<void> {
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(clip);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function getClipMedia(clipKey: string): Promise<LocalMediaClip | null> {
  if (!clipKey) return null;
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(clipKey);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as LocalMediaClip | undefined) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function appendSnapshotToClip(
  clipKey: string,
  orderNumber: string,
  snapshot: SnapshotRecord
): Promise<void> {
  const existing = await getClipMedia(clipKey);
  const updated: LocalMediaClip = existing
    ? {
        ...existing,
        snapshots: [...existing.snapshots, snapshot],
        savedAtIso: new Date().toISOString(),
      }
    : {
        clipKey,
        orderNumber,
        snapshots: [snapshot],
        savedAtIso: new Date().toISOString(),
      };
  await saveClipMedia(updated);
}

export async function saveVideoBlobToClip(
  clipKey: string,
  orderNumber: string,
  videoBlob: Blob,
  mimeType: string
): Promise<void> {
  const existing = await getClipMedia(clipKey);
  const updated: LocalMediaClip = existing
    ? {
        ...existing,
        videoBlob,
        mimeType,
        savedAtIso: new Date().toISOString(),
      }
    : {
        clipKey,
        orderNumber,
        videoBlob,
        mimeType,
        snapshots: [],
        savedAtIso: new Date().toISOString(),
      };
  await saveClipMedia(updated);
}

export async function deleteClipMedia(clipKey: string): Promise<void> {
  if (!clipKey) return;
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(clipKey);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function saveUnboxingRecord(record: LocalUnboxingRecord): Promise<void> {
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UNBOXING_STORE_NAME, 'readwrite');
    const store = tx.objectStore(UNBOXING_STORE_NAME);
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function listUnboxingRecords(): Promise<LocalUnboxingRecord[]> {
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UNBOXING_STORE_NAME, 'readonly');
    const store = tx.objectStore(UNBOXING_STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      db.close();
      const rows = ((req.result as LocalUnboxingRecord[] | undefined) ?? []).sort((a, b) =>
        b.recordedAtIso.localeCompare(a.recordedAtIso)
      );
      resolve(rows);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function deleteUnboxingRecord(id: string): Promise<void> {
  if (!id) return;
  const db = await openVault();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(UNBOXING_STORE_NAME, 'readwrite');
    const store = tx.objectStore(UNBOXING_STORE_NAME);
    store.delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}
