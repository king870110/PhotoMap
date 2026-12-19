import type {
  ClusterCoverRule,
  MarkerMode,
  PhotoRecord,
  SkippedFile,
} from '../types/photo';

const DB_NAME = 'photomap-local-db';
const DB_VERSION = 1;
const STORE_PHOTOS = 'photos';
const STORE_META = 'meta';
const META_KEY_PREFS = 'prefs';
const META_KEY_SKIPPED = 'skipped';
const META_KEY_DIRECTORY = 'directory';

export interface PersistedPrefs {
  preferredCoverIds: string[];
  clusterCoverRule: ClusterCoverRule;
  markerMode: MarkerMode;
  clusteringEnabled: boolean;
  showRoute: boolean;
}

export interface PersistedState {
  photos: PhotoRecord[];
  skippedFiles: SkippedFile[];
  prefs: Partial<PersistedPrefs>;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
          db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadPersistedState(): Promise<PersistedState | null> {
  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_PHOTOS, STORE_META], 'readonly');
      const photosReq = tx.objectStore(STORE_PHOTOS).getAll();
      const prefsReq = tx.objectStore(STORE_META).get(META_KEY_PREFS);
      const skippedReq = tx.objectStore(STORE_META).get(META_KEY_SKIPPED);

      tx.oncomplete = () => {
        db.close();
        const photos = Array.isArray(photosReq.result)
          ? (photosReq.result as PhotoRecord[])
          : [];
        const prefsRow = prefsReq.result as
          | { key: string; value: Partial<PersistedPrefs> }
          | undefined;
        const skippedRow = skippedReq.result as
          | { key: string; value: SkippedFile[] }
          | undefined;
        resolve({
          photos,
          skippedFiles: Array.isArray(skippedRow?.value)
            ? skippedRow.value
            : [],
          prefs: prefsRow?.value ?? {},
        });
      };

      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/**
 * Replaces the stored photo records cleanly inside a single IndexedDB transaction.
 * Because thumbnails are already downscaled JPEGs (<= 240px), hundreds of photos
 * fit comfortably inside browser storage with zero server upload.
 */
export async function savePhotosToStorage(photos: PhotoRecord[]): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_PHOTOS, 'readwrite');
      const store = tx.objectStore(STORE_PHOTOS);
      store.clear();
      for (const photo of photos) {
        store.put(photo);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function saveMetaToStorage(
  prefs: PersistedPrefs,
  skippedFiles: SkippedFile[]
): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      const store = tx.objectStore(STORE_META);
      store.put({ key: META_KEY_PREFS, value: prefs });
      store.put({ key: META_KEY_SKIPPED, value: skippedFiles });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(META_KEY_DIRECTORY);
      tx.oncomplete = () => {
        db.close();
        const row = req.result as { key: string; value: unknown } | undefined;
        const value = row?.value;
        if (
          value &&
          typeof value === 'object' &&
          'kind' in value &&
          (value as FileSystemHandle).kind === 'directory'
        ) {
          resolve(value as FileSystemDirectoryHandle);
          return;
        }
        resolve(null);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveDirectoryHandle(
  handle: FileSystemDirectoryHandle
): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put({
        key: META_KEY_DIRECTORY,
        value: handle,
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearDirectoryHandle(): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).delete(META_KEY_DIRECTORY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearPersistedStorage(): Promise<void> {
  const db = await openDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_PHOTOS, STORE_META], 'readwrite');
      tx.objectStore(STORE_PHOTOS).clear();
      tx.objectStore(STORE_META).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
