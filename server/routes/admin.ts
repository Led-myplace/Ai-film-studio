/**
 * Administration: AI Model Management Centre, render workers and infrastructure monitoring,
 * company analytics (computed only from real database events), moderation and legal queues,
 * audit log and database backup export.
 */
import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { body, fail, newId, now, parse, randomToken, safeJson, sha256 } from '../util';
import { audit } from '../film/repo';
import { FAIR_USE } from '../film/policy';
import { MODEL_REGISTER } from '../film/register';

export const admin = new Hono<AppEnv>();

async function requireAdmin(c: Context<AppEnv>, next: Next) {
  const row = await c.env.DB.prepare('SELECT is_admin FROM users WHERE id = ?').bind(c.get('user').id).first<{ is_admin: number }>();
  if (!row?.is_admin) fail(403, 'Administrators only.', 'forbidden');
  await next();
}
admin.use('*', requireAdmin);

// ======================= Model Management Centre =======================

admin.get('/models', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT m.*, u.username AS verified_by_name FROM ai_models m LEFT JOIN users u ON u.id = m.licence_verified_by ORDER BY task, name').all<Record<string, unknown>>();
  const { results: evals } = await c.env.DB.prepare('SELECT model_id, COUNT(*) AS n, AVG(score) AS avg_score FROM model_evaluations WHERE score IS NOT NULL GROUP BY model_id').all<{ model_id: string; n: number; avg_score: number }>();
  const { results: usage } = await c.env.DB.prepare("SELECT json_extract(data, '$.model') AS model, COUNT(*) AS n FROM production_events WHERE kind = 'ai_writer' GROUP BY model").all();
  const { results: downloads } = await c.env.DB.prepare('SELECT d.*, w.name AS worker_name, m.name AS model_name, m.size_gb FROM model_downloads d JOIN workers w ON w.id = d.worker_id JOIN ai_models m ON m.id = d.model_id ORDER BY d.created_at DESC LIMIT 100').all();
  return c.json({ models: results.map((m) => ({ ...m, config: safeJson(m.config as string, {}), evaluations: evals.find((e) => e.model_id === m.id) ?? null })), llmUsage: usage, downloads, register: MODEL_REGISTER.length });
});

/** Seeds the starting register (licences unverified, models disabled) so an admin can review each one. */
admin.post('/models/seed', async (c) => {
  const t = now();
  let added = 0;
  for (const m of MODEL_REGISTER) {
    const r = await c.env.DB.prepare('INSERT OR IGNORE INTO ai_models (id, name, task, version, source_url, licence, licence_url, commercial_use, min_vram_gb, min_ram_gb, size_gb, runs_on, enabled, fallback_id, config, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)')
      .bind(m.id, m.name, m.task, m.version, m.source_url, m.licence, m.licence_url, m.commercial_use, m.min_vram_gb, m.min_ram_gb, m.size_gb, m.runs_on, m.fallback_id ?? null, JSON.stringify(m.config ?? {}), m.notes, t, t).run();
    added += r.meta.changes ?? 0;
  }
  await audit(c.env, c.get('user').id, null, 'models.seed', 'ai_model', '', `${added} added`);
  return c.json({ added });
});

const modelInput = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,60}$/), name: z.string().max(120), task: z.enum(['llm', 'tts', 'music', 'sfx', 'image', 'video', 'lipsync', 'asr', 'face_qc', 'encoder']),
  version: z.string().max(60).default(''), source_url: z.string().url().max(500).or(z.literal('')).default(''), licence: z.string().max(120).default(''), licence_url: z.string().url().max(500).or(z.literal('')).default(''),
  commercial_use: z.enum(['yes', 'no', 'conditional', 'unknown']).default('unknown'), min_vram_gb: z.number().min(0).max(200).default(0), min_ram_gb: z.number().min(0).max(2000).default(0),
  size_gb: z.number().min(0).max(2000).default(0), runs_on: z.enum(['api', 'worker']).default('worker'), fallback_id: z.string().max(60).nullable().default(null),
  config: z.record(z.string(), z.unknown()).default({}), notes: z.string().max(2000).default(''),
});

// PATCH schema without defaults: omitted fields must stay unchanged (zod fills defaults even in .partial()).
const modelPatch = z.object({
  name: z.string().max(120), task: z.enum(['llm', 'tts', 'music', 'sfx', 'image', 'video', 'lipsync', 'asr', 'face_qc', 'encoder']),
  version: z.string().max(60), source_url: z.string().url().max(500).or(z.literal('')), licence: z.string().max(120), licence_url: z.string().url().max(500).or(z.literal('')),
  commercial_use: z.enum(['yes', 'no', 'conditional', 'unknown']), min_vram_gb: z.number().min(0).max(200), min_ram_gb: z.number().min(0).max(2000),
  size_gb: z.number().min(0).max(2000), runs_on: z.enum(['api', 'worker']), fallback_id: z.string().max(60).nullable(),
  config: z.record(z.string(), z.unknown()), notes: z.string().max(2000), enabled: z.boolean(), verifyLicence: z.boolean(),
}).partial();

admin.post('/models', async (c) => {
  const m = parse(modelInput, await body(c.req));
  const t = now();
  await c.env.DB.prepare('INSERT INTO ai_models (id, name, task, version, source_url, licence, licence_url, commercial_use, min_vram_gb, min_ram_gb, size_gb, runs_on, enabled, fallback_id, config, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)')
    .bind(m.id, m.name, m.task, m.version, m.source_url, m.licence, m.licence_url, m.commercial_use, m.min_vram_gb, m.min_ram_gb, m.size_gb, m.runs_on, m.fallback_id, JSON.stringify(m.config), m.notes, t, t).run()
    .catch(() => fail(409, 'A model with that id already exists.', 'exists'));
  await audit(c.env, c.get('user').id, null, 'model.register', 'ai_model', m.id, m.name);
  return c.json({ ok: true });
});

admin.patch('/models/:id', async (c) => {
  const cur = await c.env.DB.prepare('SELECT * FROM ai_models WHERE id = ?').bind(c.req.param('id')).first<Record<string, unknown>>();
  if (!cur) fail(404, 'Model not found.', 'not_found');
  const input = parse(modelPatch, await body(c.req));
  const licenceChanged = (input.licence !== undefined && input.licence !== cur.licence) || (input.commercial_use !== undefined && input.commercial_use !== cur.commercial_use) || (input.version !== undefined && input.version !== cur.version);
  let verifiedAt = cur.licence_verified_at as number | null;
  let verifiedBy = cur.licence_verified_by as string | null;
  if (licenceChanged) { verifiedAt = null; verifiedBy = null; } // a new version or licence needs a fresh review
  if (input.verifyLicence) {
    if (!(input.licence_url ?? cur.licence_url)) fail(400, 'Add the licence URL before marking the licence as verified.', 'validation');
    verifiedAt = now(); verifiedBy = c.get('user').id;
  }
  if (input.enabled && !verifiedAt) fail(409, 'Verify the licence before enabling this model.', 'licence_unverified');
  const merged = { ...cur, ...input, config: input.config ? JSON.stringify(input.config) : cur.config };
  await c.env.DB.prepare('UPDATE ai_models SET name = ?, task = ?, version = ?, source_url = ?, licence = ?, licence_url = ?, commercial_use = ?, min_vram_gb = ?, min_ram_gb = ?, size_gb = ?, runs_on = ?, fallback_id = ?, config = ?, notes = ?, enabled = ?, licence_verified_at = ?, licence_verified_by = ?, updated_at = ? WHERE id = ?')
    .bind(merged.name, merged.task, merged.version, merged.source_url, merged.licence, merged.licence_url, merged.commercial_use, merged.min_vram_gb, merged.min_ram_gb, merged.size_gb, merged.runs_on, merged.fallback_id ?? null, merged.config, merged.notes, input.enabled === undefined ? (verifiedAt ? cur.enabled : 0) : input.enabled ? 1 : 0, verifiedAt, verifiedBy, now(), cur.id).run();
  await audit(c.env, c.get('user').id, null, 'model.update', 'ai_model', String(cur.id), JSON.stringify({ enabled: input.enabled, verifyLicence: input.verifyLicence, licenceChanged }));
  return c.json({ ok: true, licenceVerified: Boolean(verifiedAt) });
});

admin.delete('/models/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM ai_models WHERE id = ?').bind(c.req.param('id')).run();
  await audit(c.env, c.get('user').id, null, 'model.delete', 'ai_model', c.req.param('id'));
  return c.json({ ok: true });
});

/** Queues a test job on a worker that can run the model; results come back as a render + evaluation slot. */
admin.post('/models/:id/test', async (c) => {
  const m = await c.env.DB.prepare('SELECT * FROM ai_models WHERE id = ?').bind(c.req.param('id')).first<{ id: string; task: string; name: string }>();
  if (!m) fail(404, 'Model not found.', 'not_found');
  const { prompt, projectId } = parse(z.object({ prompt: z.string().min(1).max(2000), projectId: z.string().max(60) }), await body(c.req));
  const p = await c.env.DB.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first();
  if (!p) fail(404, 'Choose a project to attach the test output to.', 'not_found');
  const jobId = newId('job_');
  await c.env.DB.prepare("INSERT INTO jobs (id, project_id, kind, payload, requires, status, max_attempts, created_by, created_at) VALUES (?, ?, 'model_test', ?, ?, 'queued', 1, ?, ?)").bind(jobId, projectId, JSON.stringify({ modelId: m.id, task: m.task, prompt }), JSON.stringify(m.task === 'tts' ? ['mix'] : ['gpu']), c.get('user').id, now()).run();
  await c.env.DB.prepare('INSERT INTO model_evaluations (id, model_id, job_id, prompt, created_at) VALUES (?, ?, ?, ?, ?)').bind(newId('evl_'), m.id, jobId, prompt, now()).run();
  return c.json({ jobId });
});

admin.post('/models/:id/evaluations', async (c) => {
  const input = parse(z.object({ evaluationId: z.string().max(40).optional(), score: z.number().min(0).max(10), notes: z.string().max(2000).default(''), prompt: z.string().max(2000).default('') }), await body(c.req));
  if (input.evaluationId) await c.env.DB.prepare('UPDATE model_evaluations SET score = ?, notes = ?, reviewer_id = ? WHERE id = ? AND model_id = ?').bind(input.score, input.notes, c.get('user').id, input.evaluationId, c.req.param('id')).run();
  else await c.env.DB.prepare('INSERT INTO model_evaluations (id, model_id, prompt, score, reviewer_id, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('evl_'), c.req.param('id'), input.prompt, input.score, c.get('user').id, input.notes, now()).run();
  return c.json({ ok: true });
});

admin.get('/models/compare', async (c) => {
  const task = c.req.query('task') ?? '';
  const { results } = await c.env.DB.prepare('SELECT m.id, m.name, m.version, m.licence, m.commercial_use, m.min_vram_gb, m.enabled, COUNT(e.score) AS reviews, AVG(e.score) AS avg_score FROM ai_models m LEFT JOIN model_evaluations e ON e.model_id = m.id WHERE m.task = ? GROUP BY m.id ORDER BY avg_score DESC').bind(task).all();
  return c.json({ task, models: results });
});

admin.post('/downloads/:id/:decision{approve|deny}', async (c) => {
  const approve = c.req.param('decision') === 'approve';
  const r = await c.env.DB.prepare("UPDATE model_downloads SET status = ?, approved_by = ?, approved_at = ? WHERE id = ? AND status = 'requested'").bind(approve ? 'approved' : 'denied', c.get('user').id, now(), c.req.param('id')).run();
  if (!r.meta.changes) fail(409, 'That request is not pending.', 'bad_state');
  await audit(c.env, c.get('user').id, null, `model.download.${approve ? 'approve' : 'deny'}`, 'model_download', c.req.param('id'));
  return c.json({ ok: true });
});

// ======================= Workers and infrastructure =======================

admin.get('/workers', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, name, hardware, capabilities, tier, status, last_seen_at, created_at FROM workers ORDER BY created_at').all<Record<string, unknown>>();
  const out = [];
  for (const w of results) {
    const s = await c.env.DB.prepare('SELECT data, created_at FROM resource_samples WHERE worker_id = ? ORDER BY created_at DESC LIMIT 1').bind(w.id).first<{ data: string; created_at: number }>();
    const online = Number(w.last_seen_at ?? 0) > now() - 2 * 60_000;
    out.push({ ...w, hardware: safeJson(w.hardware as string, {}), capabilities: safeJson(w.capabilities as string, []), online, lastSample: s ? { ...safeJson(s.data, {}), at: s.created_at } : null });
  }
  return c.json({ workers: out });
});

admin.post('/workers', async (c) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(60) }), await body(c.req));
  const token = `wk_${randomToken(32)}`;
  const id = newId('wrk_');
  await c.env.DB.prepare("INSERT INTO workers (id, name, token_hash, owner_id, status, created_at) VALUES (?, ?, ?, ?, 'registered', ?)").bind(id, name, await sha256(token), c.get('user').id, now()).run();
  await audit(c.env, c.get('user').id, null, 'worker.create', 'worker', id, name);
  return c.json({ id, token, note: 'Copy this token now. It is shown only once and stored hashed.' });
});

admin.patch('/workers/:id', async (c) => {
  const { status } = parse(z.object({ status: z.enum(['disabled', 'registered']) }), await body(c.req));
  await c.env.DB.prepare('UPDATE workers SET status = ? WHERE id = ?').bind(status, c.req.param('id')).run();
  await audit(c.env, c.get('user').id, null, `worker.${status}`, 'worker', c.req.param('id'));
  return c.json({ ok: true });
});

admin.delete('/workers/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM workers WHERE id = ?').bind(c.req.param('id')).run();
  await audit(c.env, c.get('user').id, null, 'worker.delete', 'worker', c.req.param('id'));
  return c.json({ ok: true });
});

admin.get('/infrastructure', async (c) => {
  const t = now();
  const db = c.env.DB;
  const queue = await db.prepare('SELECT kind, status, COUNT(*) AS n FROM jobs GROUP BY kind, status').all();
  const failed24 = await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed' AND finished_at > ?").bind(t - 86400_000).first<{ n: number }>();
  const retries24 = await db.prepare("SELECT COUNT(*) AS n FROM production_events WHERE kind = 'job_retry' AND created_at > ?").bind(t - 86400_000).first<{ n: number }>();
  const proc = await db.prepare("SELECT json_extract(data, '$.kind') AS kind, COUNT(*) AS n, AVG(json_extract(data, '$.processingMs')) AS avg_ms, AVG(json_extract(data, '$.queueMs')) AS avg_queue_ms FROM production_events WHERE kind = 'job_done' AND created_at > ? GROUP BY 1").bind(t - 7 * 86400_000).all();
  const sessions = await db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE last_seen_at > ?').bind(t - 15 * 60_000).first<{ n: number }>();
  const storage = await db.prepare('SELECT p.owner_id, u.username, SUM(r.bytes) AS bytes, COUNT(r.id) AS files FROM renders r JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = p.owner_id GROUP BY p.owner_id ORDER BY bytes DESC LIMIT 50').all();
  const blobs = await db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS n FROM blobs').first<{ bytes: number; n: number }>();
  const workers = await db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN last_seen_at > ? THEN 1 ELSE 0 END) AS online FROM workers WHERE status != ?').bind(t - 2 * 60_000, 'disabled').first<{ total: number; online: number }>();
  const { results: samples } = await db.prepare('SELECT worker_id, data, created_at FROM resource_samples WHERE created_at > ? ORDER BY created_at').bind(t - 6 * 3600_000).all<{ worker_id: string; data: string; created_at: number }>();
  const idle = await db.prepare('SELECT COUNT(*) AS n FROM projects WHERE updated_at < ?').bind(t - FAIR_USE.idleProjectDays * 86400_000).first<{ n: number }>();
  return c.json({
    queue: queue.results, failed24h: failed24?.n ?? 0, retries24h: retries24?.n ?? 0, processing: proc.results, concurrentUsers: sessions?.n ?? 0,
    storagePerUser: storage.results, appStorage: { backend: c.env.FILES ? 'r2' : 'd1', d1BlobBytes: blobs?.bytes ?? 0, d1Blobs: blobs?.n ?? 0 },
    workers, samples: samples.map((s) => ({ worker: s.worker_id, at: s.created_at, ...safeJson(s.data, {}) })), fairUse: FAIR_USE, idleProjects: idle?.n ?? 0,
  });
});

// ======================= Analytics (real events only) =======================

admin.get('/analytics/:category{production|director|infrastructure|community}', async (c) => {
  const db = c.env.DB;
  const since = now() - Number(c.req.query('days') ?? 90) * 86400_000;
  const cat = c.req.param('category');
  if (cat === 'production') {
    const films = await db.prepare("SELECT p.id, p.created_at, (SELECT MAX(created_at) FROM approvals a WHERE a.project_id = p.id AND a.entity_kind = 'film' AND a.decision = 'approve') AS done_at FROM projects p WHERE p.created_at > ?").bind(since).all<{ id: string; created_at: number; done_at: number | null }>();
    const finished = films.results.filter((f) => f.done_at);
    const scene = await db.prepare("SELECT COUNT(*) AS n, AVG(json_extract(data, '$.processingMs')) AS avg_ms FROM production_events WHERE kind = 'job_done' AND json_extract(data, '$.kind') = 'render_scene' AND created_at > ?").bind(since).first<{ n: number; avg_ms: number | null }>();
    const regen = await db.prepare("SELECT scene_id, COUNT(*) AS n FROM jobs WHERE kind = 'render_scene' AND created_at > ? GROUP BY scene_id").bind(since).all<{ n: number }>();
    const episodes = await db.prepare("SELECT e.project_id, e.number, MIN(j.created_at) AS start, MAX(ev.created_at) AS done FROM production_events ev JOIN episodes e ON e.project_id = ev.project_id AND e.number = json_extract(ev.data, '$.episode') JOIN scenes s ON s.episode_id = e.id JOIN jobs j ON j.scene_id = s.id WHERE ev.kind = 'episode_completed' AND ev.created_at > ? GROUP BY e.id").bind(since).all<{ start: number; done: number }>();
    const statuses = await db.prepare('SELECT status, COUNT(*) AS n FROM projects WHERE created_at > ? GROUP BY status').bind(since).all();
    const failedJobs = await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed' AND created_at > ?").bind(since).first<{ n: number }>();
    return c.json({
      projects: films.results.length,
      completedFilms: finished.length,
      avgFilmProductionMs: finished.length ? finished.reduce((s, f) => s + (f.done_at! - f.created_at), 0) / finished.length : null,
      renderedScenes: scene?.n ?? 0,
      avgSceneGenerationMs: scene?.avg_ms ?? null,
      avgEpisodeGenerationMs: episodes.results.length ? episodes.results.reduce((s, e) => s + (e.done - e.start), 0) / episodes.results.length : null,
      avgRegenerationAttempts: regen.results.length ? regen.results.reduce((s, r) => s + (r.n - 1), 0) / regen.results.length : null,
      projectStatuses: statuses.results,
      failedJobs: failedJobs?.n ?? 0,
      source: 'production_events, projects, jobs, approvals tables',
    });
  }
  if (cat === 'director') {
    const { results } = await db.prepare("SELECT data FROM production_events WHERE kind = 'scene_directed' AND created_at > ?").bind(since).all<{ data: string }>();
    const sizes: Record<string, number> = {};
    const moves: Record<string, number> = {};
    const emotions: Record<string, number> = {};
    let continuity = 0;
    for (const r of results) {
      const d = safeJson<{ sizes: Record<string, number>; moves: Record<string, number>; emotions: Record<string, number>; continuityIssues: number }>(r.data, { sizes: {}, moves: {}, emotions: {}, continuityIssues: 0 });
      for (const [k, v] of Object.entries(d.sizes)) sizes[k] = (sizes[k] ?? 0) + v;
      for (const [k, v] of Object.entries(d.moves)) moves[k] = (moves[k] ?? 0) + v;
      for (const [k, v] of Object.entries(d.emotions)) emotions[k] = (emotions[k] ?? 0) + v;
      continuity += d.continuityIssues ?? 0;
    }
    const qc = await db.prepare("SELECT data FROM production_events WHERE kind = 'qc_report' AND created_at > ?").bind(since).all<{ data: string }>();
    let emotionFailures = 0;
    let identityFailures = 0;
    for (const r of qc.results) {
      const d = safeJson<{ failed: string[] }>(r.data, { failed: [] });
      if (d.failed.includes('emotional_continuity')) emotionFailures++;
      if (d.failed.includes('character_identity') || d.failed.includes('costume_consistency')) identityFailures++;
    }
    const appr = await db.prepare("SELECT decision, COUNT(*) AS n FROM approvals WHERE entity_kind IN ('scene', 'plan:storyboard') AND decision IN ('approve', 'reject') AND created_at > ? GROUP BY decision").bind(since).all<{ decision: string; n: number }>();
    const a = Object.fromEntries(appr.results.map((r) => [r.decision, r.n]));
    return c.json({ directedScenes: results.length, cameraSizes: sizes, cameraMoves: moves, emotionDistribution: emotions, emotionValidationFailures: emotionFailures, continuityErrors: continuity, identityOrCostumeQcFailures: identityFailures, approvals: a, approvalRate: (a.approve ?? 0) + (a.reject ?? 0) ? (a.approve ?? 0) / ((a.approve ?? 0) + (a.reject ?? 0)) : null, source: 'scene_directed, qc_report events and approvals' });
  }
  if (cat === 'infrastructure') {
    const { results } = await db.prepare("SELECT project_id, data FROM production_events WHERE kind = 'job_done' AND created_at > ?").bind(since).all<{ project_id: string; data: string }>();
    let gpuMs = 0;
    let cpuMs = 0;
    const perProject: Record<string, number> = {};
    for (const r of results) {
      const d = safeJson<{ processingMs: number; gpu: boolean }>(r.data, { processingMs: 0, gpu: false });
      if (d.gpu) gpuMs += d.processingMs; else cpuMs += d.processingMs;
      perProject[r.project_id] = (perProject[r.project_id] ?? 0) + d.processingMs;
    }
    const rate = safeJson<{ gpuHour?: number; cpuHour?: number; monthlyFixed?: number }>(c.req.query('rates') ?? '{}', {});
    const bytes = await db.prepare('SELECT COALESCE(SUM(bytes), 0) AS b FROM renders WHERE created_at > ?').bind(since).first<{ b: number }>();
    const users = await db.prepare('SELECT COUNT(DISTINCT p.owner_id) AS n FROM renders r JOIN projects p ON p.id = r.project_id').first<{ n: number }>();
    const workers = await db.prepare("SELECT COUNT(*) AS n FROM workers WHERE status != 'disabled'").first<{ n: number }>();
    const online = await db.prepare('SELECT COUNT(*) AS n FROM workers WHERE last_seen_at > ?').bind(now() - 2 * 60_000).first<{ n: number }>();
    const projects = Object.keys(perProject).length;
    const gpuHours = gpuMs / 3600_000;
    const cpuHours = cpuMs / 3600_000;
    const cost = rate.gpuHour !== undefined || rate.cpuHour !== undefined ? gpuHours * (rate.gpuHour ?? 0) + cpuHours * (rate.cpuHour ?? 0) + (rate.monthlyFixed ?? 0) : null;
    return c.json({
      gpuHours, cpuHours, renderBytes: bytes?.b ?? 0, storagePerUserBytes: users?.n ? (bytes?.b ?? 0) / users.n : 0,
      bandwidthNote: 'Cloudflare does not expose per-request egress to the app; see the Cloudflare dashboard. Worker network use is in resource samples.',
      workerAvailability: { registered: workers?.n ?? 0, online: online?.n ?? 0 },
      infrastructureExpense: cost, costPerProduction: cost !== null && projects ? cost / projects : null,
      costNote: cost === null ? 'Enter your actual hourly rates (?rates={"gpuHour":0.5,"cpuHour":0}) to compute costs. No prices are assumed.' : 'Computed from measured processing hours and the rates you entered.',
      source: 'job_done events (measured processing time) and renders table',
    });
  }
  // community
  const pub = await db.prepare("SELECT COUNT(*) AS n FROM projects WHERE visibility = 'public'").first<{ n: number }>();
  const top = await db.prepare("SELECT p.id, p.title, SUM(v.views) AS views FROM project_views v JOIN projects p ON p.id = v.project_id WHERE p.visibility = 'public' GROUP BY p.id ORDER BY views DESC LIMIT 10").all();
  const creators = await db.prepare("SELECT cp.handle, COUNT(DISTINCT p.id) AS public_projects, (SELECT COUNT(*) FROM public_comments pc WHERE pc.author_id = cp.user_id) AS comments FROM creator_profiles cp LEFT JOIN projects p ON p.owner_id = cp.user_id AND p.visibility = 'public' GROUP BY cp.user_id ORDER BY public_projects DESC, comments DESC LIMIT 10").all();
  const reports = await db.prepare('SELECT kind, status, COUNT(*) AS n FROM content_reports WHERE created_at > ? GROUP BY kind, status').bind(since).all();
  const outcomes = await db.prepare('SELECT resolution, COUNT(*) AS n FROM content_reports WHERE resolved_at > ? GROUP BY resolution').bind(since).all();
  return c.json({ publicProductions: pub?.n ?? 0, mostViewed: top.results, mostActiveCreators: creators.results, reportedContent: reports.results, moderationOutcomes: outcomes.results, source: 'projects, project_views, creator_profiles, public_comments, content_reports' });
});

// ======================= Moderation and legal queues =======================

admin.get('/reports', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT r.*, u.username AS reporter FROM content_reports r LEFT JOIN users u ON u.id = r.reporter_id ORDER BY r.status = \'open\' DESC, r.created_at DESC LIMIT 200').all();
  return c.json({ reports: results });
});

admin.post('/reports/:id/resolve', async (c) => {
  const input = parse(z.object({ action: z.enum(['dismiss', 'hide_comment', 'unpublish', 'restrict_user', 'suspend_user']), note: z.string().max(1000).default('') }), await body(c.req));
  const r = await c.env.DB.prepare('SELECT * FROM content_reports WHERE id = ?').bind(c.req.param('id')).first<{ id: string; target_kind: string; target_id: string }>();
  if (!r) fail(404, 'Report not found.', 'not_found');
  const t = now();
  let ownerId: string | null = null;
  if (input.action === 'hide_comment' && r.target_kind === 'public_comment') await c.env.DB.prepare("UPDATE public_comments SET status = 'hidden' WHERE id = ?").bind(r.target_id).run();
  if (input.action === 'unpublish' && r.target_kind === 'project') await c.env.DB.prepare("UPDATE projects SET visibility = 'private' WHERE id = ?").bind(r.target_id).run();
  if (input.action === 'restrict_user' || input.action === 'suspend_user') {
    ownerId = r.target_kind === 'user' ? r.target_id : r.target_kind === 'project' ? (await c.env.DB.prepare('SELECT owner_id FROM projects WHERE id = ?').bind(r.target_id).first<{ owner_id: string }>())?.owner_id ?? null : (await c.env.DB.prepare('SELECT author_id FROM public_comments WHERE id = ?').bind(r.target_id).first<{ author_id: string }>())?.author_id ?? null;
    if (ownerId) {
      const status = input.action === 'suspend_user' ? 'suspended' : 'restricted';
      await c.env.DB.prepare('UPDATE users SET status = ? WHERE id = ? AND is_admin = 0').bind(status, ownerId).run();
      await c.env.DB.prepare('INSERT INTO account_actions (id, user_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('act_'), ownerId, input.action === 'suspend_user' ? 'suspend' : 'restrict', input.note || `Report ${r.id}`, c.get('user').id, t).run();
      if (status === 'suspended') await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(ownerId).run();
      await c.env.DB.prepare('INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('ntf_'), ownerId, 'account_action', `Your account was ${status}`, `Reason: ${input.note || 'community guidelines'}. You can appeal this decision under Legal > Appeals.`, '/legal', t).run();
    }
  }
  await c.env.DB.prepare("UPDATE content_reports SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?").bind(input.action === 'dismiss' ? 'rejected' : 'actioned', input.action, c.get('user').id, t, r.id).run();
  await audit(c.env, c.get('user').id, null, `moderation.${input.action}`, r.target_kind, r.target_id, input.note);
  return c.json({ ok: true });
});

admin.get('/appeals', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT a.*, u.username FROM appeals a JOIN users u ON u.id = a.user_id ORDER BY a.status = \'open\' DESC, a.created_at DESC LIMIT 200').all();
  return c.json({ appeals: results });
});

admin.post('/appeals/:id/decide', async (c) => {
  const { decision, note } = parse(z.object({ decision: z.enum(['upheld', 'overturned']), note: z.string().max(1000).default('') }), await body(c.req));
  const a = await c.env.DB.prepare('SELECT * FROM appeals WHERE id = ?').bind(c.req.param('id')).first<{ id: string; user_id: string; subject_kind: string; subject_id: string }>();
  if (!a) fail(404, 'Appeal not found.', 'not_found');
  await c.env.DB.prepare('UPDATE appeals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').bind(decision, c.get('user').id, now(), a.id).run();
  if (decision === 'overturned' && a.subject_kind === 'account') {
    await c.env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(a.user_id).run();
    await c.env.DB.prepare('INSERT INTO account_actions (id, user_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('act_'), a.user_id, 'reinstate', note || 'Appeal upheld for the user', c.get('user').id, now()).run();
  }
  await c.env.DB.prepare('INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('ntf_'), a.user_id, 'appeal', `Your appeal was ${decision === 'overturned' ? 'accepted' : 'not accepted'}`, note, '/legal', now()).run();
  await audit(c.env, c.get('user').id, null, `appeal.${decision}`, 'appeal', a.id, note);
  return c.json({ ok: true });
});

admin.get('/account-actions', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT a.*, u.username FROM account_actions a JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC LIMIT 200').all();
  return c.json({ actions: results });
});

admin.get('/audit', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.created_at DESC LIMIT 500').all();
  return c.json({ audit: results });
});

admin.get('/users', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, username, display_name, is_admin, status, created_at FROM users ORDER BY created_at').all();
  return c.json({ users: results });
});

admin.patch('/users/:id', async (c) => {
  const input = parse(z.object({ isAdmin: z.boolean().optional(), status: z.enum(['active', 'restricted', 'suspended']).optional(), reason: z.string().max(500).default('') }), await body(c.req));
  const target = await c.env.DB.prepare('SELECT id, is_admin FROM users WHERE id = ?').bind(c.req.param('id')).first<{ id: string; is_admin: number }>();
  if (!target) fail(404, 'User not found.', 'not_found');
  if (input.isAdmin === false && target.is_admin) {
    const others = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND id != ?').bind(target.id).first<{ n: number }>();
    if (!others?.n) fail(409, 'There must always be at least one administrator.', 'last_admin');
  }
  if (input.status && input.status !== 'active' && target.is_admin) fail(409, 'Remove administrator rights before restricting this account.', 'is_admin');
  if (input.isAdmin !== undefined) await c.env.DB.prepare('UPDATE users SET is_admin = ? WHERE id = ?').bind(input.isAdmin ? 1 : 0, target.id).run();
  if (input.status) {
    await c.env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(input.status, target.id).run();
    await c.env.DB.prepare('INSERT INTO account_actions (id, user_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId('act_'), target.id, input.status === 'active' ? 'reinstate' : input.status === 'suspended' ? 'suspend' : 'restrict', input.reason || 'Administrator action', c.get('user').id, now()).run();
    if (input.status === 'suspended') await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id).run();
  }
  await audit(c.env, c.get('user').id, null, 'user.update', 'user', target.id, JSON.stringify({ isAdmin: input.isAdmin, status: input.status }));
  return c.json({ ok: true });
});

/** Full database backup as JSON (passwords, TOTP secrets and session tokens excluded). */
admin.get('/backup', async (c) => {
  const tables = ['users', 'projects', 'project_members', 'episodes', 'screenplays', 'scenes', 'story_issues', 'characters', 'costumes', 'locations', 'props', 'scene_plans', 'entity_versions', 'approvals', 'comments', 'jobs', 'workers', 'renders', 'qc_reports', 'exports', 'ai_models', 'model_evaluations', 'consents', 'content_reports', 'appeals', 'account_actions', 'creator_profiles', 'follows', 'likes', 'public_comments', 'playlists', 'audit_log', 'production_events'];
  const out: Record<string, unknown> = { app: 'AI FILM STUDIO', version: 1, exportedAt: new Date().toISOString() };
  for (const t of tables) {
    const { results } = await c.env.DB.prepare(`SELECT * FROM ${t}`).all<Record<string, unknown>>();
    out[t] = results.map((r) => { const { password_hash: _p, totp_secret: _t, recovery_hashes: _r, token_hash: _h, ...rest } = r; return rest; });
  }
  await audit(c.env, c.get('user').id, null, 'backup.export');
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="ai-film-studio-backup-${new Date().toISOString().slice(0, 10)}.json"`, 'cache-control': 'no-store' } });
});
