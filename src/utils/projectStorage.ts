import type { PhotoItem, RecapConfig } from '../types/recap';

const DB_NAME = 'recap-memories-db';
const DB_VERSION = 1;
const STORE_NAME = 'project';
const PROJECT_KEY = 'current-project';

interface StoredPhoto {
  id: string;
  file: File;
  name: string;
  dateMs: number;
  month: number;
  year: number;
  width: number;
  height: number;
  score: number;
  selected: boolean;
  camera?: string;
  isBankSlip?: boolean;
}

export interface StoredProject {
  config: Omit<RecapConfig, 'musicUrl'>;
  photos: StoredPhoto[];
  musicFile?: File;
  savedAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveProjectToDB(
  config: RecapConfig,
  photos: PhotoItem[],
  musicFile?: File | null
): Promise<void> {
  const db = await openDB();
  const { musicUrl: _unused, ...cleanConfig } = config;
  void _unused;

  const payload: StoredProject = {
    config: cleanConfig,
    photos: photos.map((p) => ({
      id: p.id,
      file: p.file,
      name: p.name,
      dateMs: p.date.getTime(),
      month: p.month,
      year: p.year,
      width: p.width,
      height: p.height,
      score: p.score,
      selected: p.selected,
      camera: p.camera,
      isBankSlip: p.isBankSlip,
    })),
    musicFile: musicFile ?? undefined,
    savedAt: Date.now(),
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload, PROJECT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadProjectFromDB(): Promise<{
  config: RecapConfig;
  photos: PhotoItem[];
  musicFile?: File;
} | null> {
  const db = await openDB();
  const stored = await new Promise<StoredProject | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(PROJECT_KEY);
    req.onsuccess = () => resolve(req.result as StoredProject | undefined);
    req.onerror = () => reject(req.error);
  });

  if (!stored) return null;

  const photos: PhotoItem[] = stored.photos.map((sp) => ({
    id: sp.id,
    file: sp.file,
    url: URL.createObjectURL(sp.file),
    name: sp.name,
    date: new Date(sp.dateMs),
    month: sp.month,
    year: sp.year,
    width: sp.width,
    height: sp.height,
    score: sp.score,
    selected: sp.selected,
    camera: sp.camera,
    isBankSlip: sp.isBankSlip,
  }));

  const musicUrl = stored.musicFile
    ? URL.createObjectURL(stored.musicFile)
    : undefined;

  return {
    config: {
      ...stored.config,
      musicUrl,
    },
    photos,
    musicFile: stored.musicFile,
  };
}

export async function clearProjectFromDB(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(PROJECT_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
