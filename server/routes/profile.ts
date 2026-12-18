import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { getSettings, normalizeSettings, saveSettings, settingsSchema } from '../settings';
import { deleteFile, getFile, maxFileBytes, putFile, sniffImage, storageBackend } from '../storage';
import { body, fail, newId, now, parse, safeJson } from '../util';
import { aiConfigured, modelHealth } from '../nvidia';

export const profile = new Hono<AppEnv>();

profile.put('/profile', async (c) => {
  const u = c.get('user');
  const input = parse(
    z.object({
      displayName: z.string().trim().min(1, 'Display name is required.').max(80),
      title: z.string().trim().max(120),
      bio: z.string().trim().max(1000),
    }),
    await body(c.req),
  );
  await c.env.DB.prepare('UPDATE users SET display_name = ?, title = ?, bio = ?, updated_at = ? WHERE id = ?')
    .bind(input.displayName, input.title, input.bio, now(), u.id)
    .run();
  return c.json({ ok: true });
});

const AVATAR_MAX = 2 * 1024 * 1024;

profile.post('/profile/avatar', async (c) => {
  const u = c.get('user');
  const limit = maxFileBytes(c.env, AVATAR_MAX);
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > limit + 4096) fail(413, `Image is too large. Maximum size is ${(limit / 1024 / 1024).toFixed(1)} MB.`, 'too_large');
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') fail(400, 'No image was uploaded.', 'no_file');
  const f = file as File;
  if (f.size > limit) fail(413, `Image is too large. Maximum size is ${(limit / 1024 / 1024).toFixed(1)} MB.`, 'too_large');
  const buf = await f.arrayBuffer();
  const mime = sniffImage(buf);
  if (!mime) fail(415, 'Only JPG, PNG and WebP images are supported.', 'bad_type');
  const old = await c.env.DB.prepare('SELECT avatar_key FROM users WHERE id = ?').bind(u.id).first<{ avatar_key: string | null }>();
  const key = `u/${u.id}/avatar/${newId()}`;
  await putFile(c.env, key, u.id, buf, mime);
  const t = now();
  await c.env.DB.prepare('UPDATE users SET avatar_key = ?, avatar_updated_at = ?, updated_at = ? WHERE id = ?').bind(key, t, t, u.id).run();
  await deleteFile(c.env, old?.avatar_key);
  return c.json({ ok: true, avatarUrl: `/api/me/profile/avatar?v=${t}` });
});

profile.delete('/profile/avatar', async (c) => {
  const u = c.get('user');
  const old = await c.env.DB.prepare('SELECT avatar_key FROM users WHERE id = ?').bind(u.id).first<{ avatar_key: string | null }>();
  await c.env.DB.prepare('UPDATE users SET avatar_key = NULL, avatar_updated_at = NULL, updated_at = ? WHERE id = ?').bind(now(), u.id).run();
  await deleteFile(c.env, old?.avatar_key);
  return c.json({ ok: true });
});

profile.get('/profile/avatar', async (c) => {
  const u = c.get('user');
  const row = await c.env.DB.prepare('SELECT avatar_key FROM users WHERE id = ?').bind(u.id).first<{ avatar_key: string | null }>();
  if (!row?.avatar_key) fail(404, 'No profile photo.', 'not_found');
  const f = await getFile(c.env, row.avatar_key, u.id);
  if (!f) fail(404, 'No profile photo.', 'not_found');
  return new Response(f.data, {
    headers: { 'content-type': f.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
  });
});

// ----- Settings & layout -----

profile.get('/settings', async (c) => {
  const u = c.get('user');
  const row = await c.env.DB.prepare('SELECT settings, layout FROM user_settings WHERE user_id = ?').bind(u.id).first<{ settings: string; layout: string }>();
  return c.json({
    settings: normalizeSettings(safeJson(row?.settings, {})),
    layout: safeJson<Record<string, unknown> | null>(row?.layout, null),
    system: { aiConfigured: aiConfigured(c.env), ...modelHealth(c.env), storage: storageBackend(c.env) },
  });
});

profile.put('/settings', async (c) => {
  const u = c.get('user');
  const current = await getSettings(c.env, u.id);
  const incoming = (await body(c.req)) as Record<string, unknown>;
  const merged = { ...current, ...incoming, ai: { ...current.ai, ...((incoming?.ai as object) ?? {}) } };
  const s = parse(settingsSchema, merged);
  await saveSettings(c.env, u.id, s);
  return c.json({ ok: true, settings: s });
});

profile.put('/layout', async (c) => {
  const u = c.get('user');
  const raw = await c.req.text();
  if (raw.length > 200_000) fail(413, 'Layout is too large.', 'too_large');
  let layout: unknown;
  try {
    layout = JSON.parse(raw);
  } catch {
    fail(400, 'Layout must be valid JSON.', 'bad_json');
  }
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) fail(400, 'Layout must be an object.', 'bad_layout');
  await c.env.DB.prepare(
    `INSERT INTO user_settings (user_id, settings, layout, updated_at) VALUES (?, '{}', ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`,
  )
    .bind(u.id, JSON.stringify(layout), now())
    .run();
  return c.json({ ok: true });
});

profile.delete('/layout', async (c) => {
  const u = c.get('user');
  await c.env.DB.prepare("UPDATE user_settings SET layout = '{}', updated_at = ? WHERE user_id = ?").bind(now(), u.id).run();
  return c.json({ ok: true });
});
