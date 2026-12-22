import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { SETTINGS, type Settings } from './shared.ts';

export interface Env { DB: D1Database; FILES_KV?: KVNamespace; FILES?: R2Bucket; AGENT_TOKEN?: string; SETUP_CODE?: string }
export interface User { id: string; email: string | null; name: string; role: 'user' | 'admin'; guest: number; credits: number; blocked: number; csrf: string; session: string }
export type App = { Bindings: Env; Variables: { user: User } };
export type Ctx = Context<App>;

export const now = () => Date.now();
export function fail(status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 413 | 429 | 500 | 503, message: string): never {
  throw new HTTPException(status, { message });
}
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const token = (n = 32) => b64(crypto.getRandomValues(new Uint8Array(n)));
export const uid = () => token(12);
export const sha256 = async (s: string) => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
export function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const ROUNDS = 100_000; // the most Cloudflare allows
async function stretch(password: string, salt: Uint8Array, rounds: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: rounds }, key, 256));
}
export async function hashPassword(p: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${ROUNDS}$${b64(salt)}$${await stretch(p, salt, ROUNDS)}`;
}
export async function checkPassword(p: string, stored: string | null) {
  const [r, s, h] = (stored ?? `${ROUNDS}$AAAAAAAAAAAAAAAAAAAAAA$x`).split('$');
  return same(await stretch(p, unb64(s), Number(r)), h);
}

export const ip = (c: Ctx) => c.req.header('cf-connecting-ip') ?? 'local';
/** Counts one hit; refuses past `max` within the window. */
export async function limit(c: Ctx, key: string, max: number, seconds: number, message = 'Too many tries. Please wait a while and try again.') {
  const t = now();
  const row = await c.env.DB.prepare(
    `INSERT INTO rate (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END RETURNING count`,
  ).bind(key, t + seconds * 1000, t).first<{ count: number }>();
  if ((row?.count ?? 0) > max) fail(429, message);
}

export async function settings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const out: Record<string, unknown> = { ...SETTINGS };
  for (const r of results) if (r.key in SETTINGS) try { out[r.key] = JSON.parse(r.value); } catch { /* keep the default */ }
  return out as Settings;
}
export const log = (db: D1Database, job: string | null, level: 'info' | 'warn' | 'error', message: string) =>
  db.prepare('INSERT INTO logs (job_id, level, message, created_at) VALUES (?, ?, ?, ?)').bind(job, level, message.slice(0, 1000), now());

export async function body(c: Ctx): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'The request was not understood.');
  return b as Record<string, unknown>;
}
export const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');

/** A working title until the script is written: the first sentence, cut between words. */
export function firstWords(text: string, max = 70): string {
  const line = text.replace(/\s+/g, ' ').trim(), first = line.match(/^.+?[.!?](?= |$)/)?.[0] ?? line;
  if (first.length <= max) return first.replace(/\.$/, '');
  const cut = first.slice(0, max + 1).lastIndexOf(' ');
  return `${first.slice(0, cut > 20 ? cut : max)}…`;
}
