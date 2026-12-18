import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { verifyPassword, destroySession } from '../auth';
import { deleteFile } from '../storage';
import { body, fail, now, parse, safeJson } from '../util';
import { audit } from '../film/repo';
import { FAIR_USE } from '../film/policy';

export const account = new Hono<AppEnv>();

/** Everything the user owns or wrote, as JSON (data portability). */
account.get('/export', async (c) => {
  const u = c.get('user');
  const db = c.env.DB;
  const out: Record<string, unknown> = { app: 'AI FILM STUDIO', version: 1, exportedAt: new Date().toISOString() };
  out.profile = await db.prepare('SELECT username, display_name, title, bio, ui_language, created_at FROM users WHERE id = ?').bind(u.id).first();
  const st = await db.prepare('SELECT settings FROM user_settings WHERE user_id = ?').bind(u.id).first<{ settings: string }>();
  out.settings = safeJson(st?.settings, {});
  const { results: projects } = await db.prepare('SELECT * FROM projects WHERE owner_id = ?').bind(u.id).all<{ id: string }>();
  out.projects = [];
  for (const p of projects) {
    const q = async (sql: string) => (await db.prepare(sql).bind(p.id).all()).results;
    (out.projects as unknown[]).push({
      project: p,
      episodes: await q('SELECT * FROM episodes WHERE project_id = ?'),
      screenplays: await q('SELECT * FROM screenplays WHERE project_id = ?'),
      scenes: await q('SELECT * FROM scenes WHERE project_id = ?'),
      characters: await q('SELECT * FROM characters WHERE project_id = ?'),
      costumes: await q('SELECT * FROM costumes WHERE project_id = ?'),
      locations: await q('SELECT * FROM locations WHERE project_id = ?'),
      plans: await q('SELECT * FROM scene_plans WHERE project_id = ?'),
      renders: await q('SELECT id, kind, asset_key, worker_path, bytes, meta, created_at FROM renders WHERE project_id = ?'),
      approvals: await q('SELECT * FROM approvals WHERE project_id = ?'),
    });
  }
  out.comments = (await db.prepare('SELECT * FROM comments WHERE author_id = ?').bind(u.id).all()).results;
  out.consents = (await db.prepare('SELECT * FROM consents WHERE user_id = ?').bind(u.id).all()).results;
  out.communityProfile = await db.prepare('SELECT * FROM creator_profiles WHERE user_id = ?').bind(u.id).first();
  out.publicComments = (await db.prepare('SELECT * FROM public_comments WHERE author_id = ?').bind(u.id).all()).results;
  await audit(c.env, u.id, null, 'account.export');
  return new Response(JSON.stringify(out, null, 2), {
    headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="ai-film-studio-my-data-${new Date().toISOString().slice(0, 10)}.json"`, 'cache-control': 'no-store' },
  });
});

/** Deletes the account and everything it owns. Projects shared with others are deleted too (owners are told first in the UI). */
account.post('/delete-account', async (c) => {
  const u = c.get('user');
  const input = parse(z.object({ password: z.string().max(200), confirm: z.literal('DELETE MY ACCOUNT') }), await body(c.req));
  const row = await c.env.DB.prepare('SELECT password_hash, is_admin FROM users WHERE id = ?').bind(u.id).first<{ password_hash: string; is_admin: number }>();
  if (!row || !(await verifyPassword(input.password, row.password_hash))) fail(400, 'Password is incorrect.', 'bad_password');
  if (row.is_admin) {
    const others = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND id != ?').bind(u.id).first<{ n: number }>();
    if (!others?.n) fail(409, 'You are the only administrator. Make another user an administrator before deleting this account.', 'last_admin');
  }
  const { results: keys } = await c.env.DB.prepare('SELECT key FROM blobs WHERE user_id = ?').bind(u.id).all<{ key: string }>();
  const { results: owned } = await c.env.DB.prepare('SELECT id FROM projects WHERE owner_id = ?').bind(u.id).all<{ id: string }>();
  for (const p of owned) {
    const { results: files } = await c.env.DB.prepare('SELECT asset_key FROM renders WHERE project_id = ? AND asset_key IS NOT NULL').bind(p.id).all<{ asset_key: string }>();
    for (const f of files) await deleteFile(c.env, f.asset_key);
  }
  for (const k of keys) await deleteFile(c.env, k.key);
  await destroySession(c);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM projects WHERE owner_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM public_comments WHERE author_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM follows WHERE follower_id = ? OR creator_id = ?').bind(u.id, u.id),
    c.env.DB.prepare('DELETE FROM likes WHERE user_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id),
  ]);
  // Audit keeps the fact of deletion, not personal data.
  await audit(c.env, null, null, 'account.deleted', 'user', u.id);
  return c.json({ ok: true });
});

account.get('/usage', async (c) => {
  const u = c.get('user');
  const db = c.env.DB;
  const projects = await db.prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?').bind(u.id).first<{ n: number }>();
  const bytes = await db.prepare('SELECT COALESCE(SUM(r.bytes), 0) AS b FROM renders r JOIN projects p ON p.id = r.project_id WHERE p.owner_id = ?').bind(u.id).first<{ b: number }>();
  const renders = await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE created_by = ? AND kind = 'render_scene' AND created_at > ?").bind(u.id, now() - 86400_000).first<{ n: number }>();
  const exportsToday = await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE created_by = ? AND kind = 'export' AND created_at > ?").bind(u.id, now() - 86400_000).first<{ n: number }>();
  return c.json({ projects: projects?.n ?? 0, storageBytes: bytes?.b ?? 0, rendersToday: renders?.n ?? 0, exportsToday: exportsToday?.n ?? 0, limits: FAIR_USE });
});
