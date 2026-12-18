import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';

export const now = () => Date.now();

export function newId(prefix = ''): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function b64url(buf: ArrayBuffer | Uint8Array): string {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(d);
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function fail(status: number, message: string, code = 'error'): never {
  throw new HTTPException(status as 400, {
    res: new Response(JSON.stringify({ error: message, code }), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  });
}

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    fail(400, `Invalid input. ${path}${issue?.message ?? ''}`.trim(), 'validation');
  }
  return r.data;
}

/** Parse a PATCH body: zod applies defaults even inside .partial(), so keep only keys the client sent. */
export function parsePatch<T extends z.ZodTypeAny>(schema: T, data: unknown): Partial<z.infer<T>> {
  const out = parse(schema, data) as Record<string, unknown>;
  const sent = data && typeof data === 'object' ? new Set(Object.keys(data as object)) : new Set<string>();
  for (const k of Object.keys(out)) if (!sent.has(k)) delete out[k];
  return out as Partial<z.infer<T>>;
}

export async function body(req: { json: () => Promise<unknown> }): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    fail(400, 'Request body must be valid JSON.', 'bad_json');
  }
}

export function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
