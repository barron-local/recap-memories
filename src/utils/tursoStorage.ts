import { createClient, type Client } from '@libsql/client/web';
import type { PhotoItem, RecapConfig } from '../types/recap';
import type { ProjectSummary } from './projectStorage';

let clientInstance: Client | null = null;
let schemaReady = false;

export function isTursoConfigured(): boolean {
  return Boolean(
    import.meta.env.VITE_TURSO_DATABASE_URL &&
      import.meta.env.VITE_TURSO_AUTH_TOKEN
  );
}

function getClient(): Client {
  if (clientInstance) return clientInstance;
  const rawUrl = String(import.meta.env.VITE_TURSO_DATABASE_URL || '');
  const httpUrl = rawUrl.replace(/^libsql:\/\//i, 'https://');
  const authToken = String(import.meta.env.VITE_TURSO_AUTH_TOKEN || '');
  clientInstance = createClient({ url: httpUrl, authToken });
  return clientInstance;
}

async function ensureSchema(): Promise<Client> {
  const db = getClient();
  if (schemaReady) return db;
  await db.batch(
    [
      `CREATE TABLE IF NOT EXISTS recap_projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL,
        year INTEGER NOT NULL,
        config_json TEXT NOT NULL,
        photo_count INTEGER NOT NULL DEFAULT 0,
        selected_count INTEGER NOT NULL DEFAULT 0,
        saved_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS recap_photos (
        id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        date_ms INTEGER NOT NULL,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        score INTEGER NOT NULL,
        selected INTEGER NOT NULL DEFAULT 0,
        camera TEXT,
        is_bank_slip INTEGER NOT NULL DEFAULT 0,
        data_url TEXT NOT NULL,
        PRIMARY KEY (project_id, id)
      )`,
    ],
    'write'
  );
  schemaReady = true;
  return db;
}

async function compressPhotoToDataUrl(
  file: File,
  maxWidth = 720
): Promise<string> {
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(file, {
        resizeWidth: maxWidth,
        resizeQuality: maxWidth <= 240 ? 'low' : 'medium',
      });
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d');
      ctx?.drawImage(bmp, 0, 0);
      bmp.close();
      return c.toDataURL('image/jpeg', maxWidth <= 240 ? 0.65 : 0.75);
    }
  } catch {
    // Fallback to FileReader
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

export async function listProjectsFromTurso(): Promise<ProjectSummary[]> {
  const db = await ensureSchema();
  const res = await db.execute(
    `SELECT id, title, subtitle, year, photo_count, selected_count, saved_at
     FROM recap_projects ORDER BY saved_at DESC`
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    title: String(r.title || 'Untitled Recap'),
    subtitle: String(r.subtitle || ''),
    year: Number(r.year),
    photoCount: Number(r.photo_count || 0),
    selectedCount: Number(r.selected_count || 0),
    savedAt: Number(r.saved_at || Date.now()),
  }));
}

export async function saveProjectToTurso(
  projectId: string,
  config: RecapConfig,
  photos: PhotoItem[]
): Promise<void> {
  const db = await ensureSchema();
  const { musicUrl: _unused, ...cleanConfig } = config;
  void _unused;

  const selectedCount = photos.filter((p) => p.selected).length;

  await db.execute({
    sql: `INSERT INTO recap_projects (id, title, subtitle, year, config_json, photo_count, selected_count, saved_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            subtitle = excluded.subtitle,
            year = excluded.year,
            config_json = excluded.config_json,
            photo_count = excluded.photo_count,
            selected_count = excluded.selected_count,
            saved_at = excluded.saved_at`,
    args: [
      projectId,
      config.title || 'Untitled Recap',
      config.subtitle || '',
      config.year,
      JSON.stringify(cleanConfig),
      photos.length,
      selectedCount,
      Date.now(),
    ],
  });

  if (photos.length === 0) return;

  // Check which photo IDs are already uploaded to Turso so we don't re-upload them
  const existingRes = await db.execute({
    sql: `SELECT id FROM recap_photos WHERE project_id = ?`,
    args: [projectId],
  });
  const existingIds = new Set(existingRes.rows.map((r) => String(r.id)));

  const toInsert = photos.filter((p) => !existingIds.has(p.id));
  const toUpdate = photos.filter((p) => existingIds.has(p.id));

  // Prioritize selected photos first (720px), then remaining photos (240px ~4KB)
  const sortedToInsert = [...toInsert].sort(
    (a, b) => Number(b.selected) - Number(a.selected)
  );
  const batches: PhotoItem[][] = [];
  for (let i = 0; i < sortedToInsert.length; i += 25) {
    batches.push(sortedToInsert.slice(i, i + 25));
  }

  // Upload up to 4 batches in parallel for 4x-10x faster cloud sync
  let batchIdx = 0;
  const uploadWorker = async () => {
    while (batchIdx < batches.length) {
      const chunk = batches[batchIdx++];
      const dataUrls = await Promise.all(
        chunk.map((p) =>
          compressPhotoToDataUrl(p.file, p.selected ? 720 : 240)
        )
      );
      const stmts = chunk.map((p, idx) => ({
        sql: `INSERT OR REPLACE INTO recap_photos
              (id, project_id, name, date_ms, month, year, width, height, score, selected, camera, is_bank_slip, data_url)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          p.id,
          projectId,
          p.name,
          p.date.getTime(),
          p.month,
          p.year,
          p.width,
          p.height,
          p.score,
          p.selected ? 1 : 0,
          p.camera ?? null,
          p.isBankSlip ? 1 : 0,
          dataUrls[idx],
        ],
      }));
      await db.batch(stmts, 'write');
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(4, batches.length) }, () => uploadWorker())
  );

  // Fast metadata-only update for existing photos (selected / month)
  if (toUpdate.length > 0) {
    for (let i = 0; i < toUpdate.length; i += 50) {
      const chunk = toUpdate.slice(i, i + 50);
      await db.batch(
        chunk.map((p) => ({
          sql: `UPDATE recap_photos SET selected = ?, month = ? WHERE project_id = ? AND id = ?`,
          args: [p.selected ? 1 : 0, p.month, projectId, p.id],
        })),
        'write'
      );
    }
  }
}

export async function loadProjectFromTurso(projectId: string): Promise<{
  id: string;
  config: RecapConfig;
  photos: PhotoItem[];
} | null> {
  const db = await ensureSchema();
  const projRes = await db.execute({
    sql: `SELECT config_json FROM recap_projects WHERE id = ?`,
    args: [projectId],
  });
  if (projRes.rows.length === 0) return null;

  const config = JSON.parse(String(projRes.rows[0].config_json)) as RecapConfig;

  // Paginate photo loading (25 per batch) to avoid Turso HTTP payload size limits
  const photos: PhotoItem[] = [];
  const PAGE_SIZE = 25;
  let offset = 0;

  while (true) {
    const photosRes = await db.execute({
      sql: `SELECT * FROM recap_photos WHERE project_id = ? ORDER BY date_ms ASC LIMIT ? OFFSET ?`,
      args: [projectId, PAGE_SIZE, offset],
    });
    if (photosRes.rows.length === 0) break;

    const batch = await Promise.all(
      photosRes.rows.map(async (r) => {
        const dataUrl = String(r.data_url);
        const blob = await fetch(dataUrl).then((res) => res.blob());
        const file = new File([blob], String(r.name), { type: 'image/jpeg' });
        return {
          id: String(r.id),
          file,
          url: URL.createObjectURL(blob),
          name: String(r.name),
          date: new Date(Number(r.date_ms)),
          month: Number(r.month),
          year: Number(r.year),
          width: Number(r.width),
          height: Number(r.height),
          score: Number(r.score),
          selected: Number(r.selected) === 1,
          camera: r.camera ? String(r.camera) : undefined,
          isBankSlip: Number(r.is_bank_slip) === 1,
        };
      })
    );
    photos.push(...batch);
    if (photosRes.rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return { id: projectId, config, photos };
}

export async function deleteProjectFromTurso(projectId: string): Promise<void> {
  const db = await ensureSchema();
  await db.batch(
    [
      { sql: `DELETE FROM recap_photos WHERE project_id = ?`, args: [projectId] },
      { sql: `DELETE FROM recap_projects WHERE id = ?`, args: [projectId] },
    ],
    'write'
  );
}
