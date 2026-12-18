/**
 * Optional creator community. Nothing is public unless the owner publishes it. Joining requires
 * a community consent; restricted or suspended accounts cannot post. Moderation via reports.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { rateLimit } from '../auth';
import { body, fail, newId, now, parse, safeJson } from '../util';
import { audit, projectAccess } from '../film/repo';

export const community = new Hono<AppEnv>();

async function activeUser(c: Context<AppEnv>) {
  const u = await c.env.DB.prepare('SELECT status FROM users WHERE id = ?').bind(c.get('user').id).first<{ status: string }>();
  if (u?.status !== 'active') fail(403, 'Your account is restricted from community activity. You can appeal under Legal.', 'restricted');
}

async function profileOf(c: Context<AppEnv>) {
  return c.env.DB.prepare('SELECT * FROM creator_profiles WHERE user_id = ?').bind(c.get('user').id).first<{ handle: string; visibility: string }>();
}

community.get('/me', async (c) => c.json({ profile: await profileOf(c) }));

community.put('/me', async (c) => {
  await activeUser(c);
  const u = c.get('user');
  const input = parse(z.object({ handle: z.string().trim().min(3).max(30).regex(/^[a-z0-9_]+$/, 'Use lowercase letters, numbers and underscore.'), bio: z.string().trim().max(500).default(''), visibility: z.enum(['public', 'hidden']).default('public') }), await body(c.req));
  const consent = await c.env.DB.prepare("SELECT id FROM consents WHERE user_id = ? AND kind = 'community' AND revoked_at IS NULL").bind(u.id).first();
  if (!consent) fail(400, 'Joining the community is optional. To join, accept the community guidelines first (Legal > Consents).', 'consent_required');
  const taken = await c.env.DB.prepare('SELECT user_id FROM creator_profiles WHERE handle = ? AND user_id != ?').bind(input.handle, u.id).first();
  if (taken) fail(409, 'That handle is taken.', 'exists');
  await c.env.DB.prepare('INSERT INTO creator_profiles (user_id, handle, bio, visibility, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET handle = excluded.handle, bio = excluded.bio, visibility = excluded.visibility').bind(u.id, input.handle, input.bio, input.visibility, now()).run();
  return c.json({ ok: true });
});

community.delete('/me', async (c) => {
  const u = c.get('user');
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE projects SET visibility = 'private' WHERE owner_id = ?").bind(u.id),
    c.env.DB.prepare('DELETE FROM creator_profiles WHERE user_id = ?').bind(u.id),
    c.env.DB.prepare('DELETE FROM follows WHERE follower_id = ? OR creator_id = ?').bind(u.id, u.id),
  ]);
  return c.json({ ok: true, note: 'You left the community. Your published films are private again.' });
});

/** Publish a film or web series publicly (owner only, AI disclosure consent required). */
community.post('/publish/:projectId', async (c) => {
  await activeUser(c);
  const { project } = await projectAccess(c, c.req.param('projectId'), 'publish');
  const input = parse(z.object({ visibility: z.enum(['public', 'unlisted', 'private']), renderId: z.string().max(40).optional() }), await body(c.req));
  if (input.visibility !== 'private') {
    if (!(await profileOf(c))) fail(400, 'Create a creator profile first (Community > My profile).', 'no_profile');
    const d = await c.env.DB.prepare("SELECT id FROM consents WHERE user_id = ? AND kind = 'ai_disclosure' AND revoked_at IS NULL").bind(c.get('user').id).first();
    if (!d) fail(400, 'Accept the AI-generated content disclosure before publishing (Legal > Consents).', 'consent_required');
    if (input.renderId) {
      const r = await c.env.DB.prepare("SELECT id FROM renders WHERE id = ? AND project_id = ? AND asset_key IS NOT NULL").bind(input.renderId, project.id).first();
      if (!r) fail(400, 'Choose an exported render that is stored in the app to publish.', 'validation');
    }
  }
  const settings = { ...safeJson<Record<string, unknown>>(project.settings, {}), publishedRender: input.renderId ?? null };
  await c.env.DB.prepare('UPDATE projects SET visibility = ?, settings = ?, updated_at = ? WHERE id = ?').bind(input.visibility, JSON.stringify(settings), now(), project.id).run();
  await audit(c.env, c.get('user').id, project.id, `publish.${input.visibility}`, 'project', project.id);
  return c.json({ ok: true });
});

community.get('/feed', async (c) => {
  const sort = c.req.query('sort') === 'popular' ? 'likes DESC, p.updated_at DESC' : 'p.updated_at DESC';
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.title, p.logline, p.genre, p.format, p.film_language, p.updated_at, cp.handle,
            (SELECT COUNT(*) FROM likes l WHERE l.project_id = p.id) AS likes,
            (SELECT COALESCE(SUM(views), 0) FROM project_views v WHERE v.project_id = p.id) AS views
       FROM projects p JOIN creator_profiles cp ON cp.user_id = p.owner_id AND cp.visibility = 'public'
       JOIN users u ON u.id = p.owner_id AND u.status IN ('active', 'restricted')
      WHERE p.visibility = 'public' ORDER BY ${sort} LIMIT 60`,
  ).all();
  return c.json({ items: results });
});

async function publicProject(c: Context<AppEnv>, id: string) {
  const p = await c.env.DB.prepare("SELECT p.*, cp.handle FROM projects p JOIN creator_profiles cp ON cp.user_id = p.owner_id JOIN users u ON u.id = p.owner_id AND u.status != 'suspended' WHERE p.id = ? AND p.visibility IN ('public', 'unlisted')").bind(id).first<{ id: string; title: string; settings: string; owner_id: string; handle: string; logline: string; format: string; genre: string }>();
  if (!p) fail(404, 'Not found.', 'not_found');
  return p;
}

community.get('/projects/:id', async (c) => {
  const p = await publicProject(c, c.req.param('id'));
  const day = new Date().toISOString().slice(0, 10);
  await c.env.DB.prepare('INSERT INTO project_views (project_id, day, views) VALUES (?, ?, 1) ON CONFLICT(project_id, day) DO UPDATE SET views = views + 1').bind(p.id, day).run();
  const likes = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM likes WHERE project_id = ?').bind(p.id).first<{ n: number }>();
  const liked = await c.env.DB.prepare('SELECT 1 AS y FROM likes WHERE project_id = ? AND user_id = ?').bind(p.id, c.get('user').id).first();
  const { results: comments } = await c.env.DB.prepare("SELECT pc.id, pc.body, pc.created_at, cp.handle FROM public_comments pc LEFT JOIN creator_profiles cp ON cp.user_id = pc.author_id WHERE pc.project_id = ? AND pc.status = 'visible' ORDER BY pc.created_at DESC LIMIT 100").bind(p.id).all();
  const { results: episodes } = await c.env.DB.prepare('SELECT number, title, synopsis FROM episodes WHERE project_id = ? ORDER BY number').bind(p.id).all();
  const renderId = safeJson<{ publishedRender?: string }>(p.settings, {}).publishedRender ?? null;
  return c.json({ project: { id: p.id, title: p.title, logline: p.logline, format: p.format, genre: p.genre, handle: p.handle }, episodes, likes: likes?.n ?? 0, liked: Boolean(liked), comments, renderId, aiDisclosure: 'This production contains AI-generated content.' });
});

community.get('/projects/:id/media', async (c) => {
  const p = await publicProject(c, c.req.param('id'));
  const renderId = safeJson<{ publishedRender?: string }>(p.settings, {}).publishedRender;
  const r = renderId ? await c.env.DB.prepare('SELECT asset_key FROM renders WHERE id = ? AND project_id = ?').bind(renderId, p.id).first<{ asset_key: string | null }>() : null;
  if (!r?.asset_key) fail(404, 'No published video.', 'not_found');
  const { getProjectFile } = await import('../storage');
  const f = await getProjectFile(c.env, r.asset_key);
  if (!f) fail(404, 'No published video.', 'not_found');
  return new Response(f.data, { headers: { 'content-type': f.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=300' } });
});

community.post('/projects/:id/like', async (c) => {
  await activeUser(c);
  const p = await publicProject(c, c.req.param('id'));
  const { like } = parse(z.object({ like: z.boolean() }), await body(c.req));
  if (like) await c.env.DB.prepare('INSERT OR IGNORE INTO likes (user_id, project_id, created_at) VALUES (?, ?, ?)').bind(c.get('user').id, p.id, now()).run();
  else await c.env.DB.prepare('DELETE FROM likes WHERE user_id = ? AND project_id = ?').bind(c.get('user').id, p.id).run();
  return c.json({ ok: true });
});

community.post('/projects/:id/comments', async (c) => {
  await activeUser(c);
  const p = await publicProject(c, c.req.param('id'));
  if (!(await profileOf(c))) fail(400, 'Create a creator profile to comment.', 'no_profile');
  const rl = await rateLimit(c.env, `pcomment:${c.get('user').id}`, 30, 3600_000);
  if (!rl.ok) fail(429, 'Too many comments. Please slow down.', 'rate_limited');
  const { body: text } = parse(z.object({ body: z.string().trim().min(1).max(2000) }), await body(c.req));
  const id = newId('pcm_');
  await c.env.DB.prepare('INSERT INTO public_comments (id, project_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, p.id, c.get('user').id, text, now()).run();
  return c.json({ id });
});

community.delete('/comments/:id', async (c) => {
  // Authors can delete their own comments; project owners can hide comments on their films.
  const cm = await c.env.DB.prepare('SELECT pc.author_id, p.owner_id FROM public_comments pc JOIN projects p ON p.id = pc.project_id WHERE pc.id = ?').bind(c.req.param('id')).first<{ author_id: string; owner_id: string }>();
  if (!cm) fail(404, 'Not found.', 'not_found');
  const me = c.get('user').id;
  if (cm.author_id === me) await c.env.DB.prepare('DELETE FROM public_comments WHERE id = ?').bind(c.req.param('id')).run();
  else if (cm.owner_id === me) await c.env.DB.prepare("UPDATE public_comments SET status = 'hidden' WHERE id = ?").bind(c.req.param('id')).run();
  else fail(403, 'Not allowed.', 'forbidden');
  return c.json({ ok: true });
});

community.get('/creators/:handle', async (c) => {
  const cp = await c.env.DB.prepare("SELECT user_id, handle, bio FROM creator_profiles WHERE handle = ? AND visibility = 'public'").bind(c.req.param('handle')).first<{ user_id: string; handle: string; bio: string }>();
  if (!cp) fail(404, 'Creator not found.', 'not_found');
  const { results } = await c.env.DB.prepare("SELECT id, title, logline, format FROM projects WHERE owner_id = ? AND visibility = 'public' ORDER BY updated_at DESC").bind(cp.user_id).all();
  const followers = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM follows WHERE creator_id = ?').bind(cp.user_id).first<{ n: number }>();
  const following = await c.env.DB.prepare('SELECT 1 AS y FROM follows WHERE creator_id = ? AND follower_id = ?').bind(cp.user_id, c.get('user').id).first();
  const { results: playlists } = await c.env.DB.prepare("SELECT id, title, items FROM playlists WHERE owner_id = ? AND visibility = 'public'").bind(cp.user_id).all<{ items: string }>();
  return c.json({ creator: { handle: cp.handle, bio: cp.bio }, projects: results, followers: followers?.n ?? 0, following: Boolean(following), playlists: playlists.map((p) => ({ ...p, items: safeJson(p.items, []) })) });
});

community.post('/creators/:handle/follow', async (c) => {
  await activeUser(c);
  const cp = await c.env.DB.prepare('SELECT user_id FROM creator_profiles WHERE handle = ?').bind(c.req.param('handle')).first<{ user_id: string }>();
  if (!cp) fail(404, 'Creator not found.', 'not_found');
  if (cp.user_id === c.get('user').id) fail(400, 'You cannot follow yourself.', 'validation');
  const { follow } = parse(z.object({ follow: z.boolean() }), await body(c.req));
  if (follow) await c.env.DB.prepare('INSERT OR IGNORE INTO follows (follower_id, creator_id, created_at) VALUES (?, ?, ?)').bind(c.get('user').id, cp.user_id, now()).run();
  else await c.env.DB.prepare('DELETE FROM follows WHERE follower_id = ? AND creator_id = ?').bind(c.get('user').id, cp.user_id).run();
  return c.json({ ok: true });
});

community.get('/playlists', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM playlists WHERE owner_id = ? ORDER BY created_at DESC').bind(c.get('user').id).all<{ items: string }>();
  return c.json({ playlists: results.map((p) => ({ ...p, items: safeJson(p.items, []) })) });
});

community.post('/playlists', async (c) => {
  await activeUser(c);
  const input = parse(z.object({ title: z.string().trim().min(1).max(100), visibility: z.enum(['public', 'private']).default('public'), items: z.array(z.string().max(40)).max(200).default([]) }), await body(c.req));
  for (const id of input.items) {
    const ok = await c.env.DB.prepare("SELECT id FROM projects WHERE id = ? AND visibility = 'public'").bind(id).first();
    if (!ok) fail(400, 'Playlists can only contain public productions.', 'validation');
  }
  const id = newId('pl_');
  await c.env.DB.prepare('INSERT INTO playlists (id, owner_id, title, visibility, items, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, c.get('user').id, input.title, input.visibility, JSON.stringify(input.items), now()).run();
  return c.json({ id });
});

community.put('/playlists/:id', async (c) => {
  await activeUser(c);
  const input = parse(z.object({ title: z.string().trim().min(1).max(100).optional(), visibility: z.enum(['public', 'private']).optional(), items: z.array(z.string().max(40)).max(200).optional() }), await body(c.req));
  const pl = await c.env.DB.prepare('SELECT * FROM playlists WHERE id = ? AND owner_id = ?').bind(c.req.param('id'), c.get('user').id).first<{ id: string; title: string; visibility: string; items: string }>();
  if (!pl) fail(404, 'Playlist not found.', 'not_found');
  for (const id of input.items ?? []) {
    const ok = await c.env.DB.prepare("SELECT id FROM projects WHERE id = ? AND visibility = 'public'").bind(id).first();
    if (!ok) fail(400, 'Playlists can only contain public productions.', 'validation');
  }
  await c.env.DB.prepare('UPDATE playlists SET title = ?, visibility = ?, items = ? WHERE id = ?').bind(input.title ?? pl.title, input.visibility ?? pl.visibility, input.items ? JSON.stringify([...new Set(input.items)]) : pl.items, pl.id).run();
  return c.json({ ok: true });
});

community.delete('/playlists/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM playlists WHERE id = ? AND owner_id = ?').bind(c.req.param('id'), c.get('user').id).run();
  return c.json({ ok: true });
});
