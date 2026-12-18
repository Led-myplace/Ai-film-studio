import type { Context, Next } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv, Env } from './env';
import { b64url, fail, fromB64url, now, randomToken, sha256, timingSafeEqual } from './util';

export const SESSION_COOKIE = 'afs_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days, sliding
const PBKDF2_ITERATIONS = 100_000; // Cloudflare Workers maximum

// ---------- Password hashing (PBKDF2-SHA256, per-user random salt) ----------

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 5 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[2]);
  const salt = fromB64url(parts[3]);
  const expected = parts[4];
  const actual = b64url(await pbkdf2(password, salt, iterations));
  return timingSafeEqual(actual, expected);
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, 256);
}

export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain letters and numbers.';
  return null;
}

// ---------- Sessions ----------

export async function createSession(c: Context<AppEnv>, userId: string): Promise<string> {
  const token = randomToken(32);
  const id = await sha256(token);
  const csrf = randomToken(24);
  const t = now();
  await c.env.DB.prepare(
    `INSERT INTO sessions (id, user_id, csrf_token, user_agent, ip, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, csrf, (c.req.header('user-agent') ?? '').slice(0, 200), clientIp(c), t, t, t + SESSION_TTL_MS)
    .run();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
  // Opportunistic cleanup of expired sessions.
  await c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t).run();
  return csrf;
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true });
}

export async function loadSession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  const id = await sha256(token);
  const row = await c.env.DB.prepare(
    `SELECT s.id, s.user_id, s.csrf_token, s.expires_at, s.last_seen_at, u.username
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<{ id: string; user_id: string; csrf_token: string; expires_at: number; last_seen_at: number; username: string }>();
  if (!row) return null;
  const t = now();
  if (row.expires_at < t) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    return null;
  }
  // Slide the expiry at most once every 10 minutes to save D1 writes.
  if (t - row.last_seen_at > 10 * 60 * 1000) {
    await c.env.DB.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .bind(t, t + SESSION_TTL_MS, id)
      .run();
  }
  return { id: row.user_id, username: row.username, sessionId: row.id, csrf: row.csrf_token };
}

/** Requires a valid session; for state-changing requests also requires the CSRF header and same-origin. */
export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const user = await loadSession(c);
  if (!user) fail(401, 'Please sign in to continue.', 'unauthenticated');
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const header = c.req.header('x-csrf-token') ?? '';
    if (!timingSafeEqual(header, user.csrf)) fail(403, 'Security check failed. Please refresh the page.', 'csrf');
    checkOrigin(c);
  }
  c.set('user', user);
  await next();
}

export function checkOrigin(c: Context<AppEnv>) {
  const origin = c.req.header('origin');
  if (!origin) return; // Same-origin fetches from some browsers omit Origin on GET; CSRF token still enforced.
  const host = new URL(c.req.url).host;
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    /* invalid */
  }
  if (originHost !== host) fail(403, 'Cross-origin request blocked.', 'origin');
}

export function clientIp(c: Context<AppEnv>): string {
  return c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
}

// ---------- Rate limiting / login protection (D1 backed, fixed windows) ----------

export async function rateLimit(env: Env, key: string, limit: number, windowMs: number): Promise<{ ok: boolean; retryAfter: number }> {
  const t = now();
  const row = await env.DB.prepare('SELECT count, window_start, locked_until FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ count: number; window_start: number; locked_until: number }>();
  if (row && row.locked_until > t) return { ok: false, retryAfter: Math.ceil((row.locked_until - t) / 1000) };
  if (!row || t - row.window_start > windowMs) {
    await env.DB.prepare(
      'INSERT INTO rate_limits (key, count, window_start, locked_until) VALUES (?, 1, ?, 0) ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start, locked_until = 0',
    )
      .bind(key, t)
      .run();
    return { ok: true, retryAfter: 0 };
  }
  if (row.count >= limit) return { ok: false, retryAfter: Math.ceil((row.window_start + windowMs - t) / 1000) };
  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return { ok: true, retryAfter: 0 };
}

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

export async function loginLocked(env: Env, ip: string): Promise<number> {
  const row = await env.DB.prepare('SELECT locked_until FROM rate_limits WHERE key = ?')
    .bind(`login:${ip}`)
    .first<{ locked_until: number }>();
  const t = now();
  return row && row.locked_until > t ? Math.ceil((row.locked_until - t) / 1000) : 0;
}

export async function recordLoginFailure(env: Env, ip: string) {
  const key = `login:${ip}`;
  const t = now();
  const row = await env.DB.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ count: number; window_start: number }>();
  if (!row || t - row.window_start > LOGIN_LOCK_MS) {
    await env.DB.prepare(
      'INSERT INTO rate_limits (key, count, window_start, locked_until) VALUES (?, 1, ?, 0) ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start, locked_until = 0',
    )
      .bind(key, t)
      .run();
    return;
  }
  const count = row.count + 1;
  await env.DB.prepare('UPDATE rate_limits SET count = ?, locked_until = ? WHERE key = ?')
    .bind(count, count >= LOGIN_MAX_FAILS ? t + LOGIN_LOCK_MS : 0, key)
    .run();
}

export async function clearLoginFailures(env: Env, ip: string) {
  await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`login:${ip}`).run();
}

// ---------- TOTP (RFC 6238) for optional 2-step verification ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newTotpSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(s: string): Uint8Array {
  const clean = s.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = '';
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) continue;
    bits += v.toString(2).padStart(5, '0');
  }
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

async function hotp(secret: string, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', base32Decode(secret) as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const off = sig[sig.length - 1] & 0xf;
  const code = ((sig[off] & 0x7f) << 24) | (sig[off + 1] << 16) | (sig[off + 2] << 8) | sig[off + 3];
  return String(code % 1_000_000).padStart(6, '0');
}

export async function verifyTotp(secret: string, code: string): Promise<boolean> {
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const step = Math.floor(now() / 30000);
  for (const d of [-1, 0, 1]) if (timingSafeEqual(await hotp(secret, step + d), clean)) return true;
  return false;
}

export { hotp as _hotpForTests };

// ---------- Recovery codes ----------

export function newRecoveryCodes(n = 8): string[] {
  return Array.from({ length: n }, () => {
    const b = crypto.getRandomValues(new Uint8Array(5));
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 5)}-${hex.slice(5)}`.toUpperCase();
  });
}
