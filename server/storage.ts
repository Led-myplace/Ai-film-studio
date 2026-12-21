import type { Env } from './env';
import { now } from './util';

/**
 * File storage: uses Cloudflare R2 when the FILES binding exists, otherwise falls back to a D1 table.
 * D1 rows are limited to ~2 MB, so the fallback caps files at 1.8 MB.
 */
export const D1_BLOB_LIMIT = 1_800_000;

export function storageBackend(env: Env): 'r2' | 'd1' {
  return env.FILES ? 'r2' : 'd1';
}

export function maxFileBytes(env: Env, preferred: number): number {
  return env.FILES ? preferred : Math.min(preferred, D1_BLOB_LIMIT);
}

export async function putFile(env: Env, key: string, userId: string, data: ArrayBuffer, mime: string) {
  if (env.FILES) {
    await env.FILES.put(key, data, { httpMetadata: { contentType: mime }, customMetadata: { userId } });
    return;
  }
  if (data.byteLength > D1_BLOB_LIMIT) throw new Error('File too large for database storage.');
  await env.DB.prepare(
    'INSERT INTO blobs (key, user_id, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET mime=excluded.mime, size=excluded.size, data=excluded.data',
  )
    .bind(key, userId, mime, data.byteLength, data, now())
    .run();
}

export async function getFile(env: Env, key: string, userId: string): Promise<{ data: ArrayBuffer; mime: string } | null> {
  if (!key.startsWith(`u/${userId}/`)) return null; // authorization: keys are namespaced per user
  if (env.FILES) {
    const obj = await env.FILES.get(key);
    if (!obj) return null;
    return { data: await obj.arrayBuffer(), mime: obj.httpMetadata?.contentType ?? 'application/octet-stream' };
  }
  const row = await env.DB.prepare('SELECT mime, data FROM blobs WHERE key = ? AND user_id = ?')
    .bind(key, userId)
    .first<{ mime: string; data: number[] | ArrayBuffer }>();
  if (!row) return null;
  const data = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data).buffer;
  return { data, mime: row.mime };
}

export async function deleteFile(env: Env, key: string | null | undefined) {
  if (!key) return;
  if (env.FILES) await env.FILES.delete(key);
  await env.DB.prepare('DELETE FROM blobs WHERE key = ?').bind(key).run();
}

/** Validate image by magic bytes, not by the client-supplied type. */
export function sniffImage(buf: ArrayBuffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
    return 'image/webp';
  return null;
}

export function sniffDocument(buf: ArrayBuffer): 'application/pdf' | 'docx' | null {
  const b = new Uint8Array(buf.slice(0, 5));
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'docx';
  return null;
}

/**
 * Project-scoped files (p/<projectId>/...). Callers must check project membership first.
 * R2 files are returned as a stream, so large videos are never loaded whole into the
 * Function's memory (Pages Functions are capped at 128 MB). Pass `data` straight to a Response.
 */
export async function getProjectFile(env: Env, key: string): Promise<{ data: ArrayBuffer | ReadableStream; mime: string; size: number } | null> {
  if (!/^p\/prj_[a-f0-9]+\//.test(key)) return null;
  if (env.FILES) {
    const obj = await env.FILES.get(key);
    if (!obj) return null;
    return { data: obj.body, mime: obj.httpMetadata?.contentType ?? 'application/octet-stream', size: obj.size };
  }
  const row = await env.DB.prepare('SELECT mime, data FROM blobs WHERE key = ?').bind(key).first<{ mime: string; data: number[] | ArrayBuffer }>();
  if (!row) return null;
  const data = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data).buffer;
  return { data, mime: row.mime, size: data.byteLength };
}

/**
 * Render outputs from workers: allowed types are checked by content (magic bytes), never by name.
 * Returns the verified MIME type or null.
 */
export function sniffMedia(buf: ArrayBuffer, declared: string): string | null {
  const b = new Uint8Array(buf.slice(0, 16));
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (ascii(4, 8) === 'ftyp') return declared === 'audio/mp4' ? 'audio/mp4' : 'video/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return declared === 'video/webm' ? 'video/webm' : 'video/x-matroska';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'application/zip';
  const img = sniffImage(buf);
  if (img) return img;
  if (declared === 'text/vtt' || declared === 'application/x-subrip' || declared === 'application/json') {
    const text = new Uint8Array(buf);
    if (text.includes(0)) return null;
    if (declared === 'text/vtt' && ascii(0, 6) !== 'WEBVTT') return null;
    return declared;
  }
  return null;
}

/**
 * Deletes every stored file of a project (keys under p/<projectId>/) from R2 and from the D1 fallback.
 * Call before deleting the project's rows so files are not left behind as orphaned storage.
 */
export async function deleteProjectFiles(env: Env, projectId: string) {
  if (!/^prj_[a-f0-9]+$/.test(projectId)) return;
  const prefix = `p/${projectId}/`;
  if (env.FILES) {
    let cursor: string | undefined;
    do {
      const page = await env.FILES.list({ prefix, cursor, limit: 1000 });
      const keys = page.objects.map((o) => o.key);
      if (keys.length) await env.FILES.delete(keys);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  await env.DB.prepare("DELETE FROM blobs WHERE key LIKE ? ESCAPE '\\'").bind(`${prefix.replace(/[\\%_]/g, (m) => `\\${m}`)}%`).run();
}

/**
 * App storage used by the projects a user owns, in bytes: render and export files held by the app
 * (files kept on a render worker's own disk do not count). This is the number the fair-use storage
 * limit is checked against and the number shown to the user.
 */
export async function storageUsedBytes(env: Env, ownerId: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(r.bytes), 0) AS b FROM renders r JOIN projects p ON p.id = r.project_id WHERE p.owner_id = ? AND r.asset_key IS NOT NULL',
  ).bind(ownerId).first<{ b: number }>();
  return row?.b ?? 0;
}
