// Finished videos, in R2 when it is bound and otherwise in Workers KV (free, no payment card).
// A video is stored in equal pieces so that no request holds a whole film in memory.
import type { Env } from './util.ts';

export const CHUNK = 8 * 1024 * 1024;
export const MAX_FILE = 190 * 1024 * 1024;

export async function put(env: Env, key: string, data: ArrayBuffer) {
  if (env.FILES) await env.FILES.put(key, data);
  else if (env.FILES_KV) await env.FILES_KV.put(key, data);
  else throw new Error('No file storage is connected');
}
export async function get(env: Env, key: string): Promise<ArrayBuffer | null> {
  if (env.FILES) return (await env.FILES.get(key))?.arrayBuffer() ?? null;
  return (await env.FILES_KV?.get(key, 'arrayBuffer')) ?? null;
}
export async function removeVideo(env: Env, id: string, size: number, chunk: number) {
  const keys = [`${id}/poster`, ...Array.from({ length: Math.ceil(size / (chunk || CHUNK)) }, (_, i) => `${id}/${i}`)];
  await Promise.all(keys.map((k) => (env.FILES ? env.FILES.delete(k) : env.FILES_KV?.delete(k))));
}

export async function serve(env: Env, id: string, size: number, chunk: number, range: string | undefined, headers: Record<string, string>) {
  const h = new Headers({ 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600', ...headers });
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const want = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > want) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    // Answer with the piece that holds the first byte; players ask again for the rest.
    const n = Math.floor(start / chunk), end = Math.min(want, (n + 1) * chunk - 1), data = await get(env, `${id}/${n}`);
    if (!data) return null;
    h.set('content-range', `bytes ${start}-${end}/${size}`); h.set('content-length', String(end - start + 1));
    return new Response(data.slice(start - n * chunk, end - n * chunk + 1), { status: 206, headers: h });
  }
  let n = 0; const total = Math.ceil(size / chunk), first = await get(env, `${id}/0`);
  if (!first) return null;
  h.set('content-length', String(size));
  return new Response(new ReadableStream({
    async pull(ctl) {
      const data = n === 0 ? first : await get(env, `${id}/${n}`);
      if (!data) { ctl.error(new Error('missing piece')); return; }
      ctl.enqueue(new Uint8Array(data));
      if (++n >= total) ctl.close();
    },
  }), { headers: h });
}
