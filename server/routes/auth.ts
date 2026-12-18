import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import {
  checkOrigin, clearLoginFailures, clientIp, createSession, destroySession, hashPassword, loadSession, loginLocked,
  newRecoveryCodes, newTotpSecret, passwordProblem, rateLimit, recordLoginFailure, requireAuth, verifyPassword, verifyTotp,
} from '../auth';
import { aiConfigured } from '../nvidia';
import { storageBackend } from '../storage';
import { body, fail, newId, now, parse, safeJson, sha256, timingSafeEqual } from '../util';

export const auth = new Hono<AppEnv>();

const username = z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._@-]+$/, 'Use letters, numbers, dot, dash, underscore or @.');

async function hashCodes(codes: string[]) {
  return Promise.all(codes.map((c) => sha256(c.toUpperCase())));
}

auth.get('/status', async (c) => {
  const row = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
  const user = await loadSession(c);
  return c.json({
    setupRequired: (row?.n ?? 0) === 0,
    setupCodeConfigured: Boolean(c.env.SETUP_CODE),
    authenticated: Boolean(user),
    aiConfigured: aiConfigured(c.env),
    storage: storageBackend(c.env),
  });
});

auth.post('/setup', async (c) => {
  checkOrigin(c);
  const rl = await rateLimit(c.env, `setup:${clientIp(c)}`, 10, 15 * 60 * 1000);
  if (!rl.ok) fail(429, `Too many attempts. Try again in ${rl.retryAfter} seconds.`, 'rate_limited');
  const input = parse(
    z.object({ username, password: z.string(), displayName: z.string().trim().min(1).max(80), setupCode: z.string().max(200) }),
    await body(c.req),
  );
  if (!c.env.SETUP_CODE) fail(400, 'SETUP_CODE secret is not set in Cloudflare. Add it, redeploy, then try again.', 'no_setup_code');
  if (!timingSafeEqual(input.setupCode, c.env.SETUP_CODE)) fail(403, 'The setup code is incorrect.', 'bad_setup_code');
  const existing = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
  if ((existing?.n ?? 0) > 0) fail(409, 'This studio already has an administrator. Please sign in, or ask for an invitation link.', 'already_setup');
  const problem = passwordProblem(input.password);
  if (problem) fail(400, problem, 'weak_password');
  const id = newId('usr_');
  const t = now();
  const codes = newRecoveryCodes();
  await c.env.DB.prepare(
    `INSERT INTO users (id, username, password_hash, display_name, title, bio, recovery_hashes, is_admin, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', ?, 1, ?, ?)`,
  )
    .bind(id, input.username.toLowerCase(), await hashPassword(input.password), input.displayName, JSON.stringify(await hashCodes(codes)), t, t)
    .run();
  await c.env.DB.prepare('INSERT INTO user_settings (user_id, settings, layout, updated_at) VALUES (?, ?, ?, ?)')
    .bind(id, '{}', '{}', t)
    .run();
  const csrf = await createSession(c, id);
  return c.json({ ok: true, recoveryCodes: codes, csrf });
});

/**
 * Anyone can create an account (open sign-up). With an invitation token, the new account also
 * joins that project with the role the owner chose.
 */
auth.post('/register', async (c) => {
  checkOrigin(c);
  const ip = clientIp(c);
  const rl = await rateLimit(c.env, `register:${ip}`, 10, 60 * 60 * 1000);
  if (!rl.ok) fail(429, `Too many attempts. Try again in ${rl.retryAfter} seconds.`, 'rate_limited');
  const input = parse(
    z.object({
      username,
      password: z.string(),
      displayName: z.string().trim().min(1).max(80),
      token: z.string().min(10).max(100).optional(),
      acceptTerms: z.literal(true),
    }),
    await body(c.req),
  );
  const admin = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
  if ((admin?.n ?? 0) === 0) fail(409, 'This studio has not been set up yet. The owner must create the administrator first.', 'setup_required');
  let inv: { id: string; project_id: string; role: string } | null = null;
  if (input.token) {
    const row = await c.env.DB.prepare('SELECT * FROM invitations WHERE token_hash = ?').bind(await sha256(input.token)).first<{ id: string; project_id: string; role: string; expires_at: number; accepted_at: number | null }>();
    if (!row || row.accepted_at || row.expires_at < now()) fail(404, 'This invitation is invalid, expired or already used.', 'bad_invite');
    inv = row;
  }
  const problem = passwordProblem(input.password);
  if (problem) fail(400, problem, 'weak_password');
  const exists = await c.env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(input.username.toLowerCase()).first();
  if (exists) fail(409, 'That username is taken.', 'exists');
  // Successful open sign-ups are limited per network to slow down mass account creation.
  if (!inv) {
    const created = await rateLimit(c.env, `signup-ok:${ip}`, 5, 24 * 60 * 60 * 1000);
    if (!created.ok) fail(429, `Too many new accounts from this network today. Try again in ${Math.ceil(created.retryAfter / 3600)} hour(s).`, 'rate_limited');
  }
  const id = newId('usr_');
  const t = now();
  const codes = newRecoveryCodes();
  const stmts = [
    c.env.DB.prepare(`INSERT INTO users (id, username, password_hash, display_name, title, bio, recovery_hashes, created_at, updated_at) VALUES (?, ?, ?, ?, '', '', ?, ?, ?)`)
      .bind(id, input.username.toLowerCase(), await hashPassword(input.password), input.displayName, JSON.stringify(await hashCodes(codes)), t, t),
    c.env.DB.prepare('INSERT INTO user_settings (user_id, settings, layout, updated_at) VALUES (?, ?, ?, ?)').bind(id, '{}', '{}', t),
    c.env.DB.prepare("INSERT INTO consents (id, user_id, kind, statement, doc_version, granted_at) VALUES (?, ?, 'terms', 'Accepted terms and privacy policy at sign-up', '2026-12-18', ?)").bind(newId('cns_'), id, t),
  ];
  if (inv) {
    stmts.push(
      c.env.DB.prepare('INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').bind(inv.project_id, id, inv.role, t),
      c.env.DB.prepare('UPDATE invitations SET accepted_by = ?, accepted_at = ? WHERE id = ?').bind(id, t, inv.id),
      c.env.DB.prepare("INSERT INTO audit_log (id, actor_id, project_id, action, target_kind, target_id, detail, created_at) VALUES (?, ?, ?, 'member.join', 'user', ?, ?, ?)").bind(newId('aud_'), id, inv.project_id, id, inv.role, t),
    );
  } else {
    stmts.push(
      c.env.DB.prepare("INSERT INTO audit_log (id, actor_id, project_id, action, target_kind, target_id, detail, created_at) VALUES (?, ?, NULL, 'user.signup', 'user', ?, 'open sign-up', ?)").bind(newId('aud_'), id, id, t),
    );
  }
  await c.env.DB.batch(stmts);
  const csrf = await createSession(c, id);
  return c.json({ ok: true, recoveryCodes: codes, csrf, projectId: inv?.project_id ?? null });
});

auth.post('/login', async (c) => {
  checkOrigin(c);
  const ip = clientIp(c);
  const locked = await loginLocked(c.env, ip);
  if (locked) fail(429, `Too many failed sign-in attempts. Try again in ${Math.ceil(locked / 60)} minute(s).`, 'locked');
  const input = parse(
    z.object({ username: z.string().trim().max(80), password: z.string().max(200), otp: z.string().max(12).optional() }),
    await body(c.req),
  );
  const user = await c.env.DB.prepare('SELECT id, password_hash, totp_enabled, totp_secret, status FROM users WHERE username = ?')
    .bind(input.username.toLowerCase())
    .first<{ id: string; password_hash: string; totp_enabled: number; totp_secret: string | null; status: string }>();
  // Always run a hash to keep timing similar when the user does not exist.
  const ok = user ? await verifyPassword(input.password, user.password_hash) : (await hashPassword(input.password), false);
  if (!user || !ok) {
    await recordLoginFailure(c.env, ip);
    fail(401, 'Incorrect username or password.', 'bad_credentials');
  }
  if (user.status === 'suspended') fail(403, 'This account is suspended. You can appeal by contacting the administrator.', 'suspended');
  if (user.totp_enabled && user.totp_secret) {
    if (!input.otp) return c.json({ needOtp: true });
    if (!(await verifyTotp(user.totp_secret, input.otp))) {
      await recordLoginFailure(c.env, ip);
      fail(401, 'The verification code is incorrect or expired.', 'bad_otp');
    }
  }
  await clearLoginFailures(c.env, ip);
  const csrf = await createSession(c, user.id);
  return c.json({ ok: true, csrf });
});

auth.post('/recover', async (c) => {
  checkOrigin(c);
  const ip = clientIp(c);
  const locked = await loginLocked(c.env, ip);
  if (locked) fail(429, `Too many failed attempts. Try again in ${Math.ceil(locked / 60)} minute(s).`, 'locked');
  const input = parse(
    z.object({ username: z.string().trim().max(80), recoveryCode: z.string().trim().max(40), newPassword: z.string() }),
    await body(c.req),
  );
  const problem = passwordProblem(input.newPassword);
  if (problem) fail(400, problem, 'weak_password');
  const user = await c.env.DB.prepare('SELECT id, recovery_hashes FROM users WHERE username = ?')
    .bind(input.username.toLowerCase())
    .first<{ id: string; recovery_hashes: string }>();
  const hashes = safeJson<string[]>(user?.recovery_hashes, []);
  const h = await sha256(input.recoveryCode.toUpperCase());
  const idx = hashes.findIndex((x) => timingSafeEqual(x, h));
  if (!user || idx < 0) {
    await recordLoginFailure(c.env, ip);
    fail(401, 'Username or recovery code is incorrect.', 'bad_recovery');
  }
  hashes.splice(idx, 1);
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE users SET password_hash = ?, recovery_hashes = ?, totp_enabled = 0, totp_secret = NULL, updated_at = ? WHERE id = ?',
    ).bind(await hashPassword(input.newPassword), JSON.stringify(hashes), now(), user.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
  ]);
  await clearLoginFailures(c.env, ip);
  return c.json({ ok: true, remainingCodes: hashes.length, message: 'Password reset. 2-step verification was turned off; you can enable it again in Settings.' });
});

auth.post('/logout', async (c) => {
  checkOrigin(c);
  await destroySession(c);
  return c.json({ ok: true });
});

// ----- Authenticated security routes -----
auth.use('/me', requireAuth);
auth.use('/password', requireAuth);
auth.use('/sessions', requireAuth);
auth.use('/sessions/*', requireAuth);
auth.use('/otp/*', requireAuth);
auth.use('/recovery-codes', requireAuth);

auth.get('/me', async (c) => {
  const u = c.get('user');
  const row = await c.env.DB.prepare(
    'SELECT username, display_name, title, bio, avatar_key, avatar_updated_at, totp_enabled, recovery_hashes, is_admin, status, created_at FROM users WHERE id = ?',
  )
    .bind(u.id)
    .first<Record<string, unknown>>();
  if (!row) fail(401, 'Account not found.', 'unauthenticated');
  return c.json({
    csrf: u.csrf,
    user: {
      username: row.username,
      displayName: row.display_name,
      title: row.title,
      bio: row.bio,
      avatarUrl: row.avatar_key ? `/api/me/profile/avatar?v=${row.avatar_updated_at}` : null,
      otpEnabled: Boolean(row.totp_enabled),
      recoveryCodesLeft: safeJson<string[]>(row.recovery_hashes as string, []).length,
      createdAt: row.created_at,
      isAdmin: Boolean(row.is_admin),
      status: row.status,
    },
  });
});

auth.post('/password', async (c) => {
  const u = c.get('user');
  const rl = await rateLimit(c.env, `pw:${u.id}`, 5, 15 * 60 * 1000);
  if (!rl.ok) fail(429, `Too many attempts. Try again in ${rl.retryAfter} seconds.`, 'rate_limited');
  const input = parse(z.object({ currentPassword: z.string().max(200), newPassword: z.string() }), await body(c.req));
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(input.currentPassword, row.password_hash))) fail(400, 'Current password is incorrect.', 'bad_password');
  const problem = passwordProblem(input.newPassword);
  if (problem) fail(400, problem, 'weak_password');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').bind(await hashPassword(input.newPassword), now(), u.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(u.id, u.sessionId),
  ]);
  return c.json({ ok: true });
});

auth.get('/sessions', async (c) => {
  const u = c.get('user');
  const { results } = await c.env.DB.prepare(
    'SELECT id, user_agent, ip, created_at, last_seen_at, expires_at FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC',
  )
    .bind(u.id)
    .all<Record<string, unknown>>();
  return c.json({
    sessions: results.map((s) => ({
      id: String(s.id).slice(0, 10),
      current: s.id === u.sessionId,
      userAgent: s.user_agent,
      ip: s.ip,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      expiresAt: s.expires_at,
    })),
  });
});

auth.post('/sessions/revoke-others', async (c) => {
  const u = c.get('user');
  const r = await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(u.id, u.sessionId).run();
  return c.json({ ok: true, revoked: r.meta.changes ?? 0 });
});

auth.post('/otp/setup', async (c) => {
  const u = c.get('user');
  const secret = newTotpSecret();
  await c.env.DB.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 0, updated_at = ? WHERE id = ?').bind(secret, now(), u.id).run();
  const label = encodeURIComponent(`AI FILM STUDIO:${u.username}`);
  return c.json({ secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('AI FILM STUDIO')}&digits=6&period=30` });
});

auth.post('/otp/enable', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ code: z.string().max(12) }), await body(c.req));
  const row = await c.env.DB.prepare('SELECT totp_secret FROM users WHERE id = ?').bind(u.id).first<{ totp_secret: string | null }>();
  if (!row?.totp_secret) fail(400, 'Start the setup first.', 'no_secret');
  if (!(await verifyTotp(row.totp_secret, input.code))) fail(400, 'That code is not valid. Check your authenticator app time and try again.', 'bad_otp');
  await c.env.DB.prepare('UPDATE users SET totp_enabled = 1, updated_at = ? WHERE id = ?').bind(now(), u.id).run();
  return c.json({ ok: true });
});

auth.post('/otp/disable', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ password: z.string().max(200) }), await body(c.req));
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(input.password, row.password_hash))) fail(400, 'Password is incorrect.', 'bad_password');
  await c.env.DB.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, updated_at = ? WHERE id = ?').bind(now(), u.id).run();
  return c.json({ ok: true });
});

auth.post('/recovery-codes', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ password: z.string().max(200) }), await body(c.req));
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(input.password, row.password_hash))) fail(400, 'Password is incorrect.', 'bad_password');
  const codes = newRecoveryCodes();
  await c.env.DB.prepare('UPDATE users SET recovery_hashes = ?, updated_at = ? WHERE id = ?')
    .bind(JSON.stringify(await hashCodes(codes)), now(), u.id)
    .run();
  return c.json({ recoveryCodes: codes });
});
