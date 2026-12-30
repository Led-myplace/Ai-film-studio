import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import * as S from './shared.ts';
import { CHUNK, MAX_FILE, get, put, serve } from './files.ts';
import { dropFile, endWithoutVideo, expireFiles, LEASE, MAX_ATTEMPTS, serverStatus, sweep, view, type Job } from './jobs.ts';
import { body, checkPassword, fail, firstWords, hashPassword, ip, limit, log, now, same, settings, sha256, str, token, uid, type App, type Ctx, type User } from './util.ts';

const COOKIE = 'pr_session', TTL = 30 * 86400_000;
export const app = new Hono<App>().basePath('/api');

app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  console.error(e);
  return c.json({ error: 'Something went wrong on the website. Please try again.' }, 500);
});
app.notFound((c) => c.json({ error: 'Not found' }, 404));

// ---------- People ----------

async function startSession(c: Ctx, userId: string) {
  const t = token(), csrf = token(18);
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO sessions (id, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(t), userId, csrf, now() + TTL),
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()),
    c.env.DB.prepare('DELETE FROM rate WHERE reset_at < ?').bind(now()),
  ]);
  setCookie(c, COOKIE, t, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: TTL / 1000 });
}
async function currentUser(c: Ctx): Promise<User | null> {
  const t = getCookie(c, COOKIE);
  if (!t || t.length > 100) return null;
  return c.env.DB.prepare('SELECT u.id, u.email, u.name, u.role, u.guest, u.credits, u.blocked, s.csrf, s.id AS session FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?')
    .bind(await sha256(t), now()).first<User>();
}
const signedIn = async (c: Ctx, next: () => Promise<void>) => {
  const u = await currentUser(c);
  if (!u) fail(401, 'Please sign in or continue as a guest.');
  if (u.blocked) fail(403, 'This account has been blocked.');
  if (c.req.method !== 'GET' && !same(c.req.header('x-csrf') ?? '', u.csrf)) fail(403, 'The security check failed. Please refresh the page.');
  c.set('user', u);
  await next();
};
const adminOnly = async (c: Ctx, next: () => Promise<void>) => {
  if (c.get('user').role !== 'admin') fail(403, 'Only an administrator can do this.');
  await next();
};

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
function credentials(b: Record<string, unknown>) {
  const email = str(b.email, 200).toLowerCase(), password = typeof b.password === 'string' ? b.password : '';
  if (!EMAIL.test(email)) fail(400, 'Please enter a valid email address.');
  if (password.length < 10 || password.length > 200) fail(400, 'Please use a password of at least 10 characters.');
  return { email, password, name: str(b.name, 60) || email.split('@')[0] };
}

app.get('/me', async (c) => {
  const [u, s, server, admin, queue] = await Promise.all([
    currentUser(c), settings(c.env.DB), serverStatus(c.env.DB),
    c.env.DB.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").first(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')").first<{ n: number }>(),
  ]);
  return c.json({
    user: u && !u.blocked ? { id: u.id, email: u.email, name: u.name, role: u.role, guest: !!u.guest, credits: u.credits } : null, csrf: u?.csrf ?? '',
    site: { name: s.siteName, signupsOpen: s.signupsOpen, guestsOpen: s.guestsOpen, paused: s.paused, pauseNote: s.pauseNote, maxSeconds: s.maxSeconds, allow1080p: s.allow1080p, starterCredits: s.starterCredits, guestCredits: s.guestCredits, keepDays: s.keepDays, needsSetup: !admin },
    server: { online: server.online, ready: server.ready, motion: server.motion, waiting: queue?.n ?? 0 },
  });
});

// The session cookie is SameSite=Lax and these take JSON only, so another site cannot post to them.
const sameSite = (c: Ctx) => {
  const o = c.req.header('origin');
  if (o && new URL(o).host !== new URL(c.req.url).host) fail(403, 'This request came from another site.');
};

app.post('/auth/guest', async (c) => {
  sameSite(c);
  const s = await settings(c.env.DB);
  if (!s.guestsOpen) fail(403, 'Guest mode is switched off. Please create an account.');
  await limit(c, `guest:${ip(c)}`, 3, 86400, 'Too many guest visits from this connection today. Please create an account.');
  const id = uid(), t = now();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO users (id, name, guest, credits, created_at, last_seen_at) VALUES (?, 'Guest', 1, ?, ?, ?)").bind(id, s.guestCredits, t, t),
    c.env.DB.prepare("INSERT INTO ledger (user_id, delta, reason, created_at) VALUES (?, ?, 'Guest allowance', ?)").bind(id, s.guestCredits, t),
  ]);
  await startSession(c, id);
  return c.json({ ok: true });
});

app.post('/auth/register', async (c) => {
  sameSite(c);
  const s = await settings(c.env.DB);
  if (!s.signupsOpen) fail(403, 'New sign-ups are switched off at the moment.');
  await limit(c, `register:${ip(c)}`, 5, 3600);
  const { email, password, name } = credentials(await body(c));
  if (await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) fail(409, 'That email already has an account. Please sign in.');
  const u = await currentUser(c), t = now(), hash = await hashPassword(password);
  // A guest who signs up keeps their videos and gets the rest of the starter allowance.
  const id = u?.guest ? u.id : uid(), extra = u?.guest ? Math.max(0, s.starterCredits - s.guestCredits) : s.starterCredits;
  await c.env.DB.batch([
    u?.guest
      ? c.env.DB.prepare('UPDATE users SET email = ?, name = ?, password = ?, guest = 0, credits = credits + ? WHERE id = ? AND guest = 1').bind(email, name, hash, extra, id)
      : c.env.DB.prepare('INSERT INTO users (id, email, name, password, credits, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, email, name, hash, extra, t, t),
    c.env.DB.prepare("INSERT INTO ledger (user_id, delta, reason, created_at) VALUES (?, ?, 'Starter credits', ?)").bind(id, extra, t),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
  ]);
  await startSession(c, id);
  return c.json({ ok: true });
});

app.post('/auth/login', async (c) => {
  sameSite(c);
  const b = await body(c), email = str(b.email, 200).toLowerCase();
  await limit(c, `login:${ip(c)}`, 20, 900); await limit(c, `login:${email}`, 10, 900);
  const row = await c.env.DB.prepare('SELECT id, password, blocked FROM users WHERE email = ?').bind(email).first<{ id: string; password: string; blocked: number }>();
  const ok = await checkPassword(typeof b.password === 'string' ? b.password.slice(0, 200) : '', row?.password ?? null);
  if (!row || !ok) fail(401, 'That email and password do not match.');
  if (row.blocked) fail(403, 'This account has been blocked.');
  await c.env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now(), row.id).run();
  await startSession(c, row.id);
  return c.json({ ok: true });
});

app.post('/auth/setup', async (c) => {
  sameSite(c);
  await limit(c, `setup:${ip(c)}`, 10, 3600);
  const b = await body(c);
  if (!c.env.SETUP_CODE) fail(503, 'This website has no setup code yet. Add a secret named SETUP_CODE in Cloudflare: open the website under Workers & Pages, then Settings, Variables and Secrets.');
  if (!same(await sha256(str(b.code, 200)), await sha256(c.env.SETUP_CODE))) fail(403, 'That setup code is not right.');
  const { email, password, name } = credentials(b), id = uid(), t = now(), hash = await hashPassword(password), s = await settings(c.env.DB);
  const r = await c.env.DB.prepare("INSERT OR IGNORE INTO users (id, email, name, password, role, credits, created_at, last_seen_at) SELECT ?, ?, ?, ?, 'admin', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')")
    .bind(id, email, name, hash, Math.max(500, s.starterCredits), t, t).run();
  if (!r.meta.changes) fail(409, 'The owner account already exists. Please sign in.');
  await startSession(c, id);
  return c.json({ ok: true });
});

app.post('/auth/logout', signedIn, async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(c.get('user').session).run();
  deleteCookie(c, COOKIE, { path: '/', secure: true });
  return c.json({ ok: true });
});

app.get('/ledger', signedIn, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT l.id, l.delta, l.reason, l.created_at AS at, j.title FROM ledger l LEFT JOIN jobs j ON j.id = l.job_id WHERE l.user_id = ? ORDER BY l.id DESC LIMIT 100').bind(c.get('user').id).all();
  return c.json({ entries: results });
});
app.delete('/account', signedIn, async (c) => {
  const u = c.get('user');
  if (u.role === 'admin') fail(400, 'The owner account cannot be deleted here.');
  const { results } = await c.env.DB.prepare('SELECT * FROM jobs WHERE user_id = ?').bind(u.id).all<Job>();
  for (const j of results) if (j.file_size) await dropFile(c.env, j);
  await c.env.DB.batch(['sessions', 'ledger', 'jobs'].map((x) => c.env.DB.prepare(`DELETE FROM ${x} WHERE user_id = ?`).bind(u.id)).concat(c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id)));
  deleteCookie(c, COOKIE, { path: '/', secure: true });
  return c.json({ ok: true });
});

// ---------- Videos ----------

// A first gate for a public website. The picture prompts get a second one on the PC.
const BLOCKED = /\b(porn\w*|nude|nudes|naked|nsfw|hentai|sexual\w*|sex|erotic\w*|rape\w*|incest|loli\w*|behead\w*|child abuse)\b/i;

app.post('/jobs', signedIn, async (c) => {
  const u = c.get('user'), b = await body(c), s = await settings(c.env.DB), db = c.env.DB;
  if (s.paused) fail(503, s.pauseNote || 'New videos are paused at the moment. Please try again later.');
  const prompt = str(b.prompt, S.MAX_PROMPT);
  // A change to an earlier video stays in the same chat and starts from its story and cast.
  const from = b.change ? await db.prepare('SELECT * FROM jobs WHERE id = ? AND user_id = ?').bind(str(b.change, 40), u.id).first<Job>() : null;
  if (b.change && !from) fail(404, 'The video you want to change is not here any more. Please start a new one.');
  if (prompt.length < (from ? 3 : 8)) fail(400, 'Please describe your video in a few more words.');
  if (BLOCKED.test(prompt)) fail(400, 'This site does not make sexual or abusive videos. Please change the text.');
  const brief = from ? `${from.brief.slice(0, 5000)}\n\nChange asked for later, which counts more than anything above: ${prompt.slice(0, 1500)}` : prompt;
  const options = S.readPrompt(prompt, s.maxSeconds, s.allow1080p, from ? JSON.parse(from.options) : undefined), seconds = options.seconds;
  const cost = S.price(seconds, options.resolution), id = uid(), key = str(b.requestKey, 60) || id, t = now();
  const existing = await db.prepare('SELECT * FROM jobs WHERE user_id = ? AND request_key = ?').bind(u.id, key).first<Job>();
  if (existing) return c.json({ job: view(existing) });
  const count = await db.prepare("SELECT SUM(status IN ('queued','running')) AS active, SUM(created_at > ?) AS today FROM jobs WHERE user_id = ?").bind(t - 86400_000, u.id).first<{ active: number; today: number }>();
  if ((count?.active ?? 0) >= s.maxActivePerUser) fail(429, `You already have ${count!.active} videos in progress. Please wait for one to finish.`);
  if ((count?.today ?? 0) >= s.maxPerDay && u.role !== 'admin') fail(429, `You have reached today's limit of ${s.maxPerDay} videos.`);
  if (u.credits < cost) fail(402, `This video needs ${cost} credits and you have ${u.credits}.`);
  const made = 'EXISTS (SELECT 1 FROM jobs WHERE id = ?1)';
  // One transaction: the job exists only if the credits were there, and the credits go only if the job exists.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO jobs (id, user_id, request_key, thread_id, prompt, options, title, cost, created_at, brief, parent_id, message)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?11, ?12, 'Waiting in the queue' WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2 AND credits >= ?8)
      AND (SELECT COUNT(*) FROM jobs WHERE user_id = ?2 AND status IN ('queued','running')) < ?10`)
      .bind(id, u.id, key, from?.thread_id ?? id, prompt, JSON.stringify(options), from?.title ?? firstWords(prompt), cost, t, s.maxActivePerUser, brief, from?.id ?? null),
    db.prepare(`UPDATE users SET credits = credits - ?2, last_seen_at = ?4 WHERE id = ?3 AND ${made}`).bind(id, cost, u.id, t),
    db.prepare(`INSERT INTO ledger (user_id, job_id, delta, reason, created_at) SELECT ?2, ?1, ?3, 'Video', ?4 WHERE ${made}`).bind(id, u.id, -cost, t),
  ]);
  const job = await db.prepare('SELECT * FROM jobs WHERE user_id = ? AND request_key = ?').bind(u.id, key).first<Job>();
  if (!job) fail(409, 'The video could not be started. Please check your credits and try again.');
  return c.json({ job: view(job) }, 201);
});

app.get('/jobs', signedIn, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').bind(c.get('user').id).all<Job>();
  return c.json({ jobs: results.map((j) => view(j)) });
});
async function ownJob(c: Ctx) {
  const u = c.get('user'), j = await c.env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(c.req.param('id')).first<Job>();
  if (!j || (j.user_id !== u.id && u.role !== 'admin')) fail(404, 'That video was not found.');
  return j;
}
app.get('/jobs/:id', signedIn, async (c) => {
  await sweep(c.env);
  const j = await ownJob(c);
  const ahead = j.status === 'queued' ? await c.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'running' OR (status = 'queued' AND created_at < ?)").bind(j.created_at).first<{ n: number }>() : null;
  const { results: thread } = await c.env.DB.prepare('SELECT * FROM jobs WHERE thread_id = ? AND user_id = ? ORDER BY created_at LIMIT 50').bind(j.thread_id, j.user_id).all<Job>();
  return c.json({ job: view(j, c.get('user')), thread: thread.map((x) => view(x, c.get('user'))), ahead: ahead?.n ?? 0, server: await serverStatus(c.env.DB).then((s) => ({ online: s.online, ready: s.ready, motion: s.motion })) });
});
app.post('/jobs/:id/cancel', signedIn, async (c) => {
  const j = await ownJob(c);
  if (j.status !== 'queued' && j.status !== 'running') fail(409, 'This video has already finished.');
  await endWithoutVideo(c.env.DB, j, 'cancelled', 'Cancelled');
  return c.json({ ok: true });
});
app.delete('/jobs/:id', signedIn, async (c) => {
  const j = await ownJob(c);
  if (j.status === 'queued' || j.status === 'running') fail(409, 'Please cancel this video first.');
  if (j.file_size) await dropFile(c.env, j);
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM logs WHERE job_id = ?').bind(j.id), c.env.DB.prepare('DELETE FROM jobs WHERE id = ?').bind(j.id)]);
  return c.json({ ok: true });
});
app.get('/jobs/:id/video', signedIn, async (c) => {
  const j = await ownJob(c);
  if (j.file_state !== 'stored') fail(j.file_state === 'expired' ? 410 : 404, j.file_state === 'expired' ? 'This video was removed to free space. The owner still has it on the AI computer.' : 'This video is not ready yet.');
  const name = `${j.title.replace(/[^\w -]+/g, '').trim().slice(0, 50) || 'video'}.mp4`;
  const res = await serve(c.env, j.id, j.file_size, j.chunk_size, c.req.header('range'), c.req.query('download') ? { 'content-disposition': `attachment; filename="${name}"` } : {});
  return res ?? fail(404, 'The video file is missing.');
});
app.get('/jobs/:id/poster', signedIn, async (c) => {
  const j = await ownJob(c), data = j.file_state === 'stored' ? await get(c.env, `${j.id}/poster`) : null;
  if (!data) fail(404, 'No picture yet.');
  return new Response(data, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
});

// ---------- The AI computer. It always calls us; nothing on the PC is open to the internet. ----------

const agentOnly = async (c: Ctx, next: () => Promise<void>) => {
  const given = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
  const known = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'agentTokenHash'").first<string>('value');
  if (!known || !same(await sha256(given), known)) { await limit(c, `agent:${ip(c)}`, 20, 600); fail(401, 'Wrong agent token.'); }
  await next();
};
app.use('/agent/*', agentOnly);
app.post('/agent/poll', async (c) => {
  const b = await body(c), t = now(), db = c.env.DB, id = str(b.workerId, 40) || 'pc', info = JSON.stringify(b.info ?? {}).slice(0, 6000);
  // Writing at most every 15 seconds keeps well inside the free database allowance.
  await db.prepare(`INSERT INTO workers (id, name, info, last_seen_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET name = ?2, info = ?3, last_seen_at = ?4 WHERE last_seen_at < ?4 - 15000 OR info <> ?3`)
    .bind(id, str(b.name, 60) || 'AI computer', info, t).run();
  const s = await settings(db);
  if (b.wantJob !== true) return c.json({ job: null, paused: s.paused });
  // A PC that asks for work is not doing any, so a job it still holds was cut off, for example by a restart.
  await db.prepare("UPDATE jobs SET lease_until = 0 WHERE status = 'running' AND worker_id = ?").bind(id).run();
  await sweep(c.env); await expireFiles(c.env);
  if (s.paused) return c.json({ job: null, paused: true });
  const j = await db.prepare(`UPDATE jobs SET status = 'running', worker_id = ?1, lease_until = ?2, attempts = attempts + 1, started_at = COALESCE(started_at, ?3), message = 'Starting', stage = 'start', progress = 1
    WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND not_before <= ?3 ORDER BY created_at LIMIT 1) AND status = 'queued' RETURNING *`).bind(id, t + LEASE, t).first<Job>();
  if (!j) return c.json({ job: null, paused: false });
  await log(db, j.id, 'info', `Started on ${str(b.name, 60) || id}, try ${j.attempts}`).run();
  const before = j.parent_id ? await db.prepare('SELECT plan FROM jobs WHERE id = ?').bind(j.parent_id).first<string | null>('plan') : null;
  return c.json({ job: { id: j.id, prompt: j.brief, options: JSON.parse(j.options), attempt: j.attempts, before: before ? JSON.parse(before) : null }, paused: false });
});
/** The job, if this PC still holds it. A cancelled or re-queued job answers 410 and the PC drops it. */
async function heldJob(c: Ctx) {
  const j = await c.env.DB.prepare("SELECT * FROM jobs WHERE id = ? AND status = 'running' AND worker_id = ?").bind(c.req.param('id'), c.req.header('x-worker') ?? 'pc').first<Job>();
  if (!j) fail(410, 'This job is no longer yours.');
  return j;
}
app.post('/agent/jobs/:id/progress', async (c) => {
  const j = await heldJob(c), b = await body(c), db = c.env.DB, t = now();
  const p = Math.max(1, Math.min(99, Math.round(Number(b.progress) || 1))), title = str(b.title, 90), note = str(b.log, 1000), plan = b.plan ? JSON.stringify(b.plan) : '';
  await db.batch([
    db.prepare('UPDATE jobs SET stage = ?, progress = ?, message = ?, lease_until = ?, title = COALESCE(?, title), plan = COALESCE(?, plan) WHERE id = ?').bind(str(b.stage, 20), p, str(b.message, 200), t + LEASE, title || null, plan && plan.length <= 40000 ? plan : null, j.id),
    db.prepare('UPDATE workers SET last_seen_at = ? WHERE id = ?').bind(t, j.worker_id),
    ...(note ? [log(db, j.id, 'info', note)] : []),
  ]);
  return c.json({ ok: true });
});
app.post('/agent/jobs/:id/upload', async (c) => {
  const j = await heldJob(c), size = Number((await body(c)).size), db = c.env.DB, s = await settings(db);
  if (!Number.isInteger(size) || size < 1000 || size > MAX_FILE) fail(413, 'The video file is too large for the website.');
  const budget = s.storageMb * 1048576;
  if (size > budget) fail(413, 'The video is larger than the whole storage budget.');
  // Make room: the oldest videos go first. The originals stay on the PC.
  let used = (await db.prepare("SELECT COALESCE(SUM(file_size), 0) AS n FROM jobs WHERE file_state IN ('stored','uploading') AND id <> ?").bind(j.id).first<{ n: number }>())!.n;
  while (used + size > budget) {
    const old = await db.prepare("SELECT * FROM jobs WHERE file_state = 'stored' AND id <> ? ORDER BY finished_at LIMIT 1").bind(j.id).first<Job>();
    if (!old) break;
    await dropFile(c.env, old); used -= old.file_size;
    await log(db, old.id, 'warn', 'Removed early to stay inside the storage budget.').run();
  }
  await db.prepare("UPDATE jobs SET file_size = ?, chunk_size = ?, file_state = 'uploading', expires_at = ?, lease_until = ? WHERE id = ?").bind(size, CHUNK, now() + s.keepDays * 86400_000, now() + LEASE, j.id).run();
  return c.json({ chunkSize: CHUNK });
});
app.put('/agent/jobs/:id/file/:part', async (c) => {
  const j = await heldJob(c), part = c.req.param('part'), data = await c.req.arrayBuffer();
  if (part === 'poster') { if (data.byteLength > 1_000_000) fail(413, 'Poster too large.'); }
  else {
    const n = Number(part), last = Math.ceil(j.file_size / j.chunk_size) - 1;
    if (j.file_state !== 'uploading' || !Number.isInteger(n) || n < 0 || n > last) fail(400, 'Unexpected piece.');
    if (data.byteLength !== (n === last ? j.file_size - n * j.chunk_size : j.chunk_size)) fail(400, 'A piece has the wrong size.');
  }
  await put(c.env, `${j.id}/${part}`, data);
  await c.env.DB.prepare('UPDATE jobs SET lease_until = ? WHERE id = ?').bind(now() + LEASE, j.id).run();
  return c.json({ ok: true });
});
app.post('/agent/jobs/:id/complete', async (c) => {
  const j = await heldJob(c), b = await body(c);
  if (j.file_state !== 'uploading') fail(400, 'Upload the video first.');
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE jobs SET status = 'done', progress = 100, stage = 'done', message = 'Ready', error = NULL, file_state = 'stored', result = ?, finished_at = ?, lease_until = NULL WHERE id = ?").bind(JSON.stringify(b.result ?? {}).slice(0, 20000), now(), j.id),
    log(c.env.DB, j.id, 'info', 'Finished'),
  ]);
  return c.json({ ok: true });
});
app.post('/agent/jobs/:id/fail', async (c) => {
  const j = await heldJob(c), b = await body(c), error = str(b.error, 300) || 'The video could not be made.', db = c.env.DB;
  if (b.detail) await log(db, j.id, 'error', str(b.detail, 1000)).run();
  if (b.retry === true && j.attempts < MAX_ATTEMPTS) {
    await db.prepare("UPDATE jobs SET status = 'queued', stage = '', progress = 0, message = ?, worker_id = NULL, lease_until = NULL, not_before = ? WHERE id = ?").bind(`Trying again: ${error}`, now() + 20_000 * j.attempts, j.id).run();
    return c.json({ requeued: true });
  }
  await endWithoutVideo(db, j, 'failed', error);
  return c.json({ requeued: false });
});

// ---------- Owner ----------

app.use('/admin/*', signedIn, adminOnly);
app.get('/admin/overview', async (c) => {
  const db = c.env.DB, t = now();
  const [jobs, users, store, spent, set, server] = await Promise.all([
    db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all<{ status: string; n: number }>(),
    db.prepare('SELECT SUM(guest = 0) AS registered, SUM(guest) AS guests, SUM(last_seen_at > ?) AS active FROM users').bind(t - 7 * 86400_000).first(),
    db.prepare("SELECT COALESCE(SUM(file_size), 0) AS bytes, COUNT(*) AS files FROM jobs WHERE file_state = 'stored'").first(),
    db.prepare('SELECT COALESCE(-SUM(delta), 0) AS n FROM ledger WHERE job_id IS NOT NULL').first<{ n: number }>(),
    settings(db), serverStatus(db),
  ]);
  return c.json({ jobs: Object.fromEntries(jobs.results.map((r) => [r.status, r.n])), users, storage: { ...store, kind: c.env.FILES ? 'R2' : 'Workers KV' }, creditsSpent: spent?.n ?? 0, settings: set, server });
});
/** The code that connects the PC. Only its hash is kept, so it is shown once, and a new one replaces the old one. */
app.post('/admin/pc-code', async (c) => {
  const t = token(40);
  await c.env.DB.prepare("INSERT INTO settings (key, value) VALUES ('agentTokenHash', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1").bind(await sha256(t)).run();
  return c.json({ code: `${new URL(c.req.url).origin}/#${t}` });
});
app.put('/admin/settings', async (c) => {
  const b = await body(c), writes: D1PreparedStatement[] = [];
  for (const [k, v] of Object.entries(b)) {
    const def = (S.SETTINGS as Record<string, unknown>)[k];
    if (def === undefined || typeof v !== typeof def) fail(400, `Unknown setting: ${k}`);
    if (typeof v === 'number' && (!Number.isInteger(v) || v < 0 || v > 100000)) fail(400, `${k} must be a whole number.`);
    writes.push(c.env.DB.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2').bind(k, JSON.stringify(typeof v === 'string' ? v.slice(0, 200) : v)));
  }
  if (writes.length) await c.env.DB.batch(writes);
  return c.json({ settings: await settings(c.env.DB) });
});
app.get('/admin/users', async (c) => {
  const q = `%${str(c.req.query('q'), 60).replace(/[%_]/g, '')}%`;
  const { results } = await c.env.DB.prepare('SELECT id, email, name, role, guest, credits, blocked, created_at AS createdAt, last_seen_at AS lastSeen, (SELECT COUNT(*) FROM jobs WHERE user_id = users.id) AS videos FROM users WHERE COALESCE(email, name) LIKE ? ORDER BY created_at DESC LIMIT 100').bind(q).all();
  return c.json({ users: results });
});
app.patch('/admin/users/:id', async (c) => {
  const id = c.req.param('id'), b = await body(c), db = c.env.DB;
  const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<{ id: string; credits: number; role: string }>();
  if (!u) fail(404, 'No such person.');
  if (typeof b.credits === 'number') {
    if (!Number.isInteger(b.credits) || b.credits < 0 || b.credits > 100000) fail(400, 'Credits must be a whole number.');
    await db.batch([db.prepare('INSERT INTO ledger (user_id, delta, reason, created_at) SELECT id, ?1 - credits, ?2, ?3 FROM users WHERE id = ?4').bind(b.credits, 'Changed by the owner', now(), id), db.prepare('UPDATE users SET credits = ? WHERE id = ?').bind(b.credits, id)]);
  }
  if (typeof b.blocked === 'boolean') {
    if (u.role === 'admin') fail(400, 'The owner cannot be blocked.');
    await db.batch([db.prepare('UPDATE users SET blocked = ? WHERE id = ?').bind(b.blocked ? 1 : 0, id), ...(b.blocked ? [db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id)] : [])]);
  }
  return c.json({ ok: true });
});
app.get('/admin/jobs', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT j.*, COALESCE(u.email, u.name) AS who FROM jobs j JOIN users u ON u.id = j.user_id ORDER BY j.created_at DESC LIMIT 60').all<Job & { who: string }>();
  return c.json({ jobs: results.map((j) => ({ ...view(j, c.get('user')), who: j.who })) });
});
app.get('/admin/logs', async (c) => {
  const job = str(c.req.query('job'), 40);
  const { results } = await (job ? c.env.DB.prepare('SELECT * FROM logs WHERE job_id = ? ORDER BY id DESC LIMIT 100').bind(job) : c.env.DB.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 100')).all();
  return c.json({ logs: results });
});
