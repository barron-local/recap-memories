import type { PhotoItem, RecapConfig } from '../types/recap';

const DB_NAME = 'recap-memories-db';
const DB_VERSION = 2;
const STORE_NAME = 'projects';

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
  id: string;
  config: Omit<RecapConfig, 'musicUrl'>;
  photos: StoredPhoto[];
  musicFile?: File;
  savedAt: number;
}

export interface ProjectSummary {
  id: string;
  title: string;
  subtitle: string;
  year: number;
  photoCount: number;
  selectedCount: number;
  savedAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listProjectsFromDB(): Promise<ProjectSummary[]> {
  const db = await openDB();
  const all = await new Promise<StoredProject[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredProject[]) || []);
    req.onerror = () => reject(req.error);
  });

  return all
    .map((p) => ({
      id: p.id,
      title: p.config.title || 'Untitled Recap',
      subtitle: p.config.subtitle || '',
      year: p.config.year,
      photoCount: p.photos.length,
      selectedCount: p.photos.filter((ph) => ph.selected).length,
      savedAt: p.savedAt,
    }))
    .sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveProjectByIdToDB(
  id: string,
  config: RecapConfig,
  photos: PhotoItem[],
  musicFile?: File | null
): Promise<void> {
  const db = await openDB();
  const { musicUrl: _unused, ...cleanConfig } = config;
  void _unused;

  const payload: StoredProject = {
    id,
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
    tx.objectStore(STORE_NAME).put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadProjectByIdFromDB(id: string): Promise<{
  id: string;
  config: RecapConfig;
  photos: PhotoItem[];
  musicFile?: File;
} | null> {
  const db = await openDB();
  const stored = await new Promise<StoredProject | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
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
    id: stored.id,
    config: {
      ...stored.config,
      musicUrl,
    },
    photos,
    musicFile: stored.musicFile,
  };
}

export async function deleteProjectFromDB(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
