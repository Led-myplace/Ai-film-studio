/**
 * Render worker API. Workers authenticate with a per-worker bearer token (issued once by an
 * administrator, stored hashed). A worker can only touch jobs it currently leases. Leasing is an
 * atomic conditional UPDATE so two workers never get the same job, and expired leases are
 * re-queued with exponential backoff (automatic retries).
 */
import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';
import type { Env } from '../env';
import { aiConfigured } from '../nvidia';
import { D1_BLOB_LIMIT, getProjectFile, putFile, sniffMedia, storageUsedBytes } from '../storage';
import { body, fail, newId, now, parse, safeJson, sha256 } from '../util';
import { translateLines } from '../film/ai';
import { DEFAULT_STORYBOOK_STYLE, generateImage, imagesConfigured } from '../images';
import { capabilitiesOf, FAIR_USE, selectModel, tierOf, type Hardware, type ModelRecord } from '../film/policy';
import { aiFairUse, event, notifyProject, type ProjectRow, type SceneRow } from '../film/repo';
import { loadCast, loadLocations, qcScene, scenePackage } from '../film/service';
import type { ParsedScene, RenderMeasurements } from '../film/types';

type WorkerRow = { id: string; name: string; owner_id: string; hardware: string; capabilities: string; tier: string; status: string };
type WEnv = { Bindings: Env; Variables: { worker: WorkerRow } };
type JobRow = { id: string; project_id: string; scene_id: string | null; kind: string; payload: string; requires: string; status: string; attempts: number; max_attempts: number; lease_owner: string | null; created_by: string | null; started_at: number | null; created_at: number };

export const worker = new Hono<WEnv>();
export const LEASE_MS = 5 * 60_000;

async function workerAuth(c: Context<WEnv>, next: Next) {
  const h = c.req.header('authorization') ?? '';
  const token = /^Bearer\s+(\S{20,200})$/.exec(h)?.[1];
  if (!token) fail(401, 'Worker token required.', 'unauthenticated');
  const w = await c.env.DB.prepare('SELECT * FROM workers WHERE token_hash = ?').bind(await sha256(token)).first<WorkerRow>();
  if (!w || w.status === 'disabled') fail(401, 'Unknown or disabled worker.', 'unauthenticated');
  c.set('worker', w);
  await next();
}
worker.use('*', workerAuth);

const hardwareSchema = z.object({
  gpus: z.array(z.object({ name: z.string().max(120), vramGb: z.number().min(0).max(1024), driver: z.string().max(60).optional() })).max(16),
  cpuModel: z.string().max(200), cpuCores: z.number().int().min(1).max(1024), ramGb: z.number().min(0).max(8192), diskFreeGb: z.number().min(0).max(1e6), os: z.string().max(80),
  tools: z.record(z.string(), z.boolean()),
});

worker.post('/hello', async (c) => {
  const w = c.get('worker');
  const input = parse(z.object({ hardware: hardwareSchema, version: z.string().max(40).default('') }), await body(c.req));
  const hw = input.hardware as Hardware;
  const caps = capabilitiesOf(hw);
  await c.env.DB.prepare("UPDATE workers SET hardware = ?, capabilities = ?, tier = ?, status = 'online', last_seen_at = ? WHERE id = ?").bind(JSON.stringify(hw), JSON.stringify(caps), tierOf(hw), now(), w.id).run();
  const models = await eligibleModels(c.env, hw);
  return c.json({ workerId: w.id, name: w.name, tier: tierOf(hw), capabilities: caps, leaseMs: LEASE_MS, models });
});

async function modelRows(env: Env): Promise<(ModelRecord & { config: string; size_gb: number; source_url: string; licence: string })[]> {
  const { results } = await env.DB.prepare('SELECT * FROM ai_models').all<Record<string, unknown>>();
  return results.map((m) => ({ ...(m as object), enabled: Boolean(m.enabled), licence_verified: Boolean(m.licence_verified_at) } as ModelRecord & { config: string; size_gb: number; source_url: string; licence: string }));
}

async function eligibleModels(env: Env, hw: Hardware, commercial = true) {
  const rows = await modelRows(env);
  const tasks = [...new Set(rows.map((r) => r.task))];
  type Out = { id: string; name: string; licence: string; config: unknown };
  const pack = (m: ModelRecord): Out => ({ id: m.id, name: m.name, licence: (m as unknown as { licence: string }).licence, config: safeJson((m as unknown as { config: string }).config, {}) });
  // For each task: the preferred model plus every other model that passed the licence gate, in
  // fallback order, so a worker that lacks the preferred engine falls back only to approved ones.
  const out: Record<string, (Out & { alternatives: Out[] }) | null> = {};
  for (const t of tasks) {
    const s = selectModel(rows, t, { commercial, hw });
    const alternatives: Out[] = [];
    let pool = rows.filter((r) => r.task === t && r.id !== s.model?.id);
    while (pool.length) {
      const next = selectModel(pool, t, { commercial, hw }).model;
      if (!next) break;
      alternatives.push(pack(next));
      pool = pool.filter((r) => r.id !== next.id);
    }
    out[t] = s.model ? { ...pack(s.model), alternatives } : null;
  }
  return out;
}

/** Re-queue jobs whose worker stopped heartbeating; fail them after max attempts. */
async function reapExpired(env: Env) {
  const t = now();
  const { results } = await env.DB.prepare("SELECT * FROM jobs WHERE status = 'leased' AND lease_expires_at < ?").bind(t).all<JobRow>();
  for (const j of results) await failJob(env, j, 'The render worker stopped responding (lease expired).', true);
}

async function failJob(env: Env, j: JobRow, message: string, retryable: boolean) {
  const attempts = j.attempts + 1;
  const t = now();
  if (retryable && attempts < j.max_attempts) {
    const backoff = 30_000 * 2 ** (attempts - 1);
    await env.DB.prepare("UPDATE jobs SET status = 'queued', attempts = ?, run_after = ?, lease_owner = NULL, lease_expires_at = NULL, message = ? WHERE id = ? AND status = 'leased'").bind(attempts, t + backoff, `Attempt ${attempts} failed: ${message}. Retrying in ${Math.round(backoff / 1000)}s.`.slice(0, 500), j.id).run();
    await event(env, 'job_retry', { kind: j.kind, attempts, message: message.slice(0, 200) }, { projectId: j.project_id, sceneId: j.scene_id });
    return;
  }
  await env.DB.prepare("UPDATE jobs SET status = 'failed', attempts = ?, finished_at = ?, lease_owner = NULL, message = ? WHERE id = ?").bind(attempts, t, message.slice(0, 500), j.id).run();
  if (j.scene_id) await env.DB.prepare("UPDATE scenes SET status = 'failed', updated_at = ? WHERE id = ?").bind(t, j.scene_id).run();
  if (j.kind === 'export') await env.DB.prepare("UPDATE exports SET status = 'failed' WHERE job_id = ?").bind(j.id).run();
  await event(env, 'job_failed', { kind: j.kind, attempts, message: message.slice(0, 200) }, { projectId: j.project_id, sceneId: j.scene_id });
  await notifyProject(env, j.project_id, 'production_failed', `Production step failed (${j.kind.replace('_', ' ')})`, message.slice(0, 300), `/projects/${j.project_id}/jobs`);
}

worker.post('/lease', async (c) => {
  const w = c.get('worker');
  await c.env.DB.prepare("UPDATE workers SET last_seen_at = ?, status = 'online' WHERE id = ?").bind(now(), w.id).run();
  await reapExpired(c.env);
  const caps = new Set(safeJson<string[]>(w.capabilities, []));
  const { results } = await c.env.DB.prepare(
    "SELECT j.* FROM jobs j JOIN projects p ON p.id = j.project_id WHERE j.status = 'queued' AND j.run_after <= ? AND p.paused = 0 ORDER BY j.priority DESC, j.created_at LIMIT 25",
  ).bind(now()).all<JobRow>();
  for (const j of results) {
    if (!safeJson<string[]>(j.requires, []).every((r) => caps.has(r))) continue;
    const t = now();
    const r = await c.env.DB.prepare("UPDATE jobs SET status = 'leased', lease_owner = ?, lease_expires_at = ?, started_at = COALESCE(started_at, ?), progress = 0, message = 'Started' WHERE id = ? AND status = 'queued'").bind(w.id, t + LEASE_MS, t, j.id).run();
    if (!r.meta.changes) continue; // another worker won the race
    if (j.kind === 'render_scene' && j.scene_id) await c.env.DB.prepare("UPDATE scenes SET status = 'rendering', updated_at = ? WHERE id = ? AND status = 'queued'").bind(t, j.scene_id).run();
    if (j.scene_id) await c.env.DB.prepare("UPDATE scenes SET status = 'rendering', updated_at = ? WHERE id = ?").bind(t, j.scene_id).run();
    if (j.kind === 'export') await c.env.DB.prepare("UPDATE exports SET status = 'running' WHERE job_id = ?").bind(j.id).run();
    try {
      return c.json({ job: { id: j.id, kind: j.kind, attempts: j.attempts, leaseMs: LEASE_MS }, payload: await buildPayload(c.env, j, w) });
    } catch (e) {
      await failJob(c.env, { ...j, status: 'leased' }, `Could not prepare the job: ${e instanceof Error ? e.message : 'error'}`, false);
    }
  }
  return c.json({ job: null });
});

async function buildPayload(env: Env, j: JobRow, w: WorkerRow) {
  const project = await env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(j.project_id).first<ProjectRow>();
  if (!project) throw new Error('project deleted');
  const hw = safeJson<Hardware>(w.hardware, { gpus: [], cpuModel: '', cpuCores: 1, ramGb: 0, diskFreeGb: 0, os: '', tools: {} });
  const base = {
    project: { id: project.id, title: project.title, logline: project.logline, filmLanguage: project.film_language, secondaryLanguage: project.secondary_language, commercial: Boolean(project.commercial), settings: safeJson(project.settings, {}) },
    models: await eligibleModels(env, hw, Boolean(project.commercial)),
    payload: safeJson(j.payload, {}),
  };
  if (j.kind === 'render_scene') {
    const scene = await env.DB.prepare('SELECT * FROM scenes WHERE id = ?').bind(j.scene_id).first<SceneRow>();
    if (!scene) throw new Error('scene deleted');
    const sp = await scenePackage(env, scene.id);
    if (!sp) throw new Error('scene has no pre-production pack');
    const parsed = safeJson<ParsedScene>(scene.data, {} as ParsedScene);
    const { cast } = await loadCast(env, project.id);
    const castOut: Record<string, unknown> = {};
    for (const n of parsed.characters ?? []) {
      const m = cast[n];
      if (!m) continue;
      const cname = sp.pkg.costume.assignments.find((a) => a.character === n)?.costume;
      castOut[n] = { identity: m.identity, costume: m.costumes.find((x) => x.name === cname) ?? m.costumes[0] ?? null };
    }
    return { ...base, scene: { id: scene.id, number: scene.number, heading: scene.heading, parsed }, pkg: sp.pkg, cast: castOut, location: (await loadLocations(env, project.id))[parsed.location] ?? sp.pkg.design.design };
  }
  if (j.kind === 'export') {
    const settings = (base.payload as { settings: { sceneIds: string[] } }).settings;
    const scenes = [];
    for (const id of settings.sceneIds ?? []) {
      const r = await env.DB.prepare("SELECT r.id, r.asset_key, r.worker_id, r.worker_path, r.meta, s.number, s.heading, e.number AS episode FROM renders r JOIN scenes s ON s.id = r.scene_id JOIN episodes e ON e.id = s.episode_id WHERE r.scene_id = ? AND r.kind IN ('scene_animatic', 'scene_video') ORDER BY r.created_at DESC LIMIT 1").bind(id).first<{ id: string; asset_key: string | null; worker_id: string | null; worker_path: string | null; meta: string; number: number; heading: string; episode: number }>();
      if (r) {
        const meta = safeJson<{ stems?: Record<string, string>; subtitles?: Record<string, string>; measurements?: RenderMeasurements }>(r.meta, {});
        scenes.push({ renderId: r.id, sceneId: id, number: r.number, episode: r.episode, heading: r.heading, assetKey: r.asset_key, workerPath: r.worker_id === w.id ? r.worker_path : null, onOtherWorker: r.worker_id !== w.id && !r.asset_key, stems: meta.stems ?? {}, subtitles: meta.subtitles ?? {}, durationMs: meta.measurements?.durationMs ?? 0 });
      }
    }
    const { rows } = await loadCast(env, project.id);
    const { results: crew } = await env.DB.prepare('SELECT u.display_name, m.role FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ?').bind(project.id).all<{ display_name: string; role: string }>();
    const owner = await env.DB.prepare('SELECT display_name FROM users WHERE id = ?').bind(project.owner_id).first<{ display_name: string }>();
    const { results: plans } = settings.sceneIds?.length ? await env.DB.prepare(`SELECT scene_id, data FROM scene_plans WHERE department = 'performance' AND scene_id IN (${settings.sceneIds.map(() => '?').join(',')})`).bind(...settings.sceneIds).all<{ scene_id: string; data: string }>() : { results: [] };
    // Trailer: the most intense moments across the selected scenes.
    const moments = plans.flatMap((p) => safeJson<{ beats: { startMs: number; endMs: number; characters: { intensity: number }[]; line?: string }[] }>(p.data, { beats: [] }).beats.map((b) => ({ sceneId: p.scene_id, startMs: b.startMs, endMs: b.endMs, intensity: Math.max(0, ...b.characters.map((c) => c.intensity)), line: b.line }))).sort((a, b) => b.intensity - a.intensity).slice(0, 8);
    return { ...base, scenes, credits: { director: owner?.display_name ?? '', crew, cast: rows.filter((r) => r.status !== 'rejected').map((r) => ({ character: safeJson<{ displayName?: string }>(r.identity, {}).displayName ?? r.name, voice: safeJson<{ voice?: { engine: string; voice: string } }>(r.identity, {}).voice })) }, trailerMoments: moments };
  }
  if (j.kind === 'model_test') {
    const p = base.payload as { modelId?: string };
    const m = await env.DB.prepare('SELECT id, name, task, licence, config FROM ai_models WHERE id = ?').bind(p.modelId ?? '').first<{ id: string; name: string; task: string; licence: string; config: string }>();
    if (!m) throw new Error('model no longer registered');
    return { ...base, testModel: { ...m, config: safeJson(m.config, {}) } };
  }
  return base;
}

async function ownedJob(c: Context<WEnv>): Promise<JobRow> {
  const j = await c.env.DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(c.req.param('id')).first<JobRow>();
  if (!j || j.lease_owner !== c.get('worker').id || j.status !== 'leased') fail(409, 'This worker does not hold the lease for that job (it may have expired or been cancelled).', 'not_leased');
  return j;
}

worker.post('/jobs/:id/heartbeat', async (c) => {
  const j = await ownedJob(c);
  const input = parse(z.object({ progress: z.number().min(0).max(1), message: z.string().max(300).default('') }), await body(c.req));
  await c.env.DB.prepare('UPDATE jobs SET progress = ?, message = ?, lease_expires_at = ? WHERE id = ?').bind(input.progress, input.message, now() + LEASE_MS, j.id).run();
  await c.env.DB.prepare('UPDATE workers SET last_seen_at = ? WHERE id = ?').bind(now(), c.get('worker').id).run();
  const cur = await c.env.DB.prepare('SELECT p.paused FROM projects p WHERE p.id = ?').bind(j.project_id).first<{ paused: number }>();
  return c.json({ ok: true, paused: Boolean(cur?.paused) });
});

const ALLOWED_MIME = new Set(['video/mp4', 'video/webm', 'video/x-matroska', 'audio/wav', 'audio/mp4', 'image/png', 'image/jpeg', 'text/vtt', 'application/x-subrip', 'application/zip', 'application/json']);

worker.put('/jobs/:id/assets/:name', async (c) => {
  const j = await ownedJob(c);
  const name = c.req.param('name');
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(name)) fail(400, 'Invalid asset name.', 'validation');
  const declared = (c.req.header('content-type') ?? '').split(';')[0].trim();
  if (!ALLOWED_MIME.has(declared)) fail(415, `Type ${declared} is not accepted.`, 'bad_type');
  const limit = c.env.FILES ? 95 * 1024 * 1024 : D1_BLOB_LIMIT; // Pages Functions accept request bodies up to 100 MB
  const len = Number(c.req.header('content-length') ?? 0);
  if (len > limit) fail(413, `File too large for the configured storage (limit ${(limit / 1e6).toFixed(1)} MB). Keep it on the worker.`, 'too_large');
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > limit) fail(413, 'File too large for the configured storage.', 'too_large');
  const mime = sniffMedia(buf, declared);
  if (!mime) fail(415, 'File content does not match an accepted media type (checked by content).', 'bad_type');
  // Fair-use storage limit, counted against the project owner. Over the limit, the worker keeps the file (HTTP 413).
  const owner = await c.env.DB.prepare('SELECT owner_id FROM projects WHERE id = ?').bind(j.project_id).first<{ owner_id: string }>();
  if (owner) {
    const used = await storageUsedBytes(c.env, owner.owner_id);
    if (used + buf.byteLength > FAIR_USE.storageMbPerUser * 1e6)
      fail(413, `The project owner's app storage is full (fair-use limit ${FAIR_USE.storageMbPerUser} MB). The file was kept on the render worker. Delete old projects to free space.`, 'storage_quota');
  }
  const key = `p/${j.project_id}/jobs/${j.id}/${name}`;
  await putFile(c.env, key, j.created_by ?? 'worker', buf, mime);
  return c.json({ key, bytes: buf.byteLength, mime });
});

worker.get('/assets', async (c) => {
  const key = c.req.query('key') ?? '';
  const pid = /^p\/(prj_[a-f0-9]+)\//.exec(key)?.[1];
  if (!pid) fail(404, 'Not found.', 'not_found');
  // A worker may read assets only for a project it currently holds a job for.
  const lease = await c.env.DB.prepare("SELECT id FROM jobs WHERE project_id = ? AND lease_owner = ? AND status = 'leased'").bind(pid, c.get('worker').id).first();
  if (!lease) fail(403, 'No active job for this project.', 'forbidden');
  const f = await getProjectFile(c.env, key);
  if (!f) fail(404, 'Not found.', 'not_found');
  return new Response(f.data, { headers: { 'content-type': f.mime } });
});

// One AI picture for the 3D storybook renderer. The project's visual style is added here, on the
// server, so every shot of a film shares one look; the key stays on the server.
worker.post('/jobs/:id/image', async (c) => {
  const j = await ownedJob(c);
  if (j.kind !== 'render_scene') fail(400, 'Pictures are only made for scene renders.', 'bad_request');
  const input = parse(z.object({ prompt: z.string().min(3).max(1500), aspect: z.enum(['16:9', '9:16', '1:1', '4:3']).default('16:9'), seed: z.number().int().min(0).max(2 ** 32 - 1) }), await body(c.req));
  if (!imagesConfigured(c.env)) fail(503, 'AI pictures need Cloudflare Workers AI (CF_AI_ACCOUNT_ID and CF_AI_TOKEN) or the NVIDIA API key on the server.', 'ai_not_configured');
  // Pictures count against the AI limit of the person who queued the render.
  if (j.created_by) {
    const limited = await aiFairUse(c.env, j.created_by);
    if (limited) fail(429, limited, 'rate_limited');
  }
  const project = await c.env.DB.prepare('SELECT settings FROM projects WHERE id = ?').bind(j.project_id).first<{ settings: string }>();
  const style = (safeJson<{ visualStyle?: string }>(project?.settings ?? '{}', {}).visualStyle || '').trim() || DEFAULT_STORYBOOK_STYLE;
  // FLUX.2 [klein] on NVIDIA takes at most 800 characters: keep the style short and cut the shot
  // description from its end (lighting and weather go first; framing, people and action stay).
  const tail = '. No text, no watermark.';
  const head = `${style.slice(0, 260)}. `;
  const room = 800 - head.length - tail.length;
  const shot = input.prompt.length > room ? input.prompt.slice(0, room).replace(/[^.,;]*$/, '').replace(/[.,;\s]+$/, '') : input.prompt;
  const simpler = `${head}${input.prompt.split('. ').slice(0, 2).join('. ').slice(0, room)}${tail}`;
  const img = await generateImage(c.env, { prompt: `${head}${shot}${tail}`, simplerPrompt: simpler, aspect: input.aspect, seed: input.seed });
  await event(c.env, 'ai_image', { model: img.model, mock: img.mock }, { projectId: j.project_id, sceneId: j.scene_id });
  return c.json(img);
});

worker.post('/jobs/:id/translate', async (c) => {
  const j = await ownedJob(c);
  const input = parse(z.object({ target: z.string().min(2).max(10), lines: z.array(z.object({ id: z.string().max(40), text: z.string().max(2000) })).max(400) }), await body(c.req));
  if (!aiConfigured(c.env)) fail(503, 'Translation for dual-language audio needs the AI service (NVIDIA_API_KEY).', 'ai_not_configured');
  // Translation runs for the person who queued the render, so it counts against their AI limit.
  if (j.created_by) {
    const limited = await aiFairUse(c.env, j.created_by);
    if (limited) fail(429, limited, 'rate_limited');
  }
  const out = await translateLines(c.env, input.lines, input.target);
  await event(c.env, 'translation', { lines: input.lines.length, target: input.target }, { projectId: j.project_id, sceneId: j.scene_id });
  return c.json({ lines: out });
});

const outputSchema = z.object({
  kind: z.enum(['model_test', 'scene_animatic', 'scene_video', 'export', 'stem', 'subtitle', 'poster', 'thumbnail', 'trailer', 'credits', 'title_card', 'stems_zip']),
  key: z.string().max(300).optional(),
  workerPath: z.string().max(1000).optional(),
  bytes: z.number().int().min(0),
  meta: z.record(z.string(), z.unknown()).default({}),
});

worker.post('/jobs/:id/complete', async (c) => {
  const j = await ownedJob(c);
  const w = c.get('worker');
  const input = parse(z.object({ outputs: z.array(outputSchema).max(60), measurements: z.record(z.string(), z.unknown()).optional(), processingMs: z.number().min(0).max(864e5), resources: z.record(z.string(), z.number()).optional() }), await body(c.req));
  const t = now();
  const ids: Record<string, string> = {};
  for (const o of input.outputs) {
    if (o.key && !o.key.startsWith(`p/${j.project_id}/jobs/${j.id}/`)) fail(400, 'Output key does not belong to this job.', 'validation');
    const id = newId('rnd_');
    ids[o.kind] = ids[o.kind] ?? id;
    const meta = { ...o.meta, ...(o.kind === 'scene_animatic' || o.kind === 'scene_video' ? { measurements: input.measurements } : {}) };
    await c.env.DB.prepare('INSERT INTO renders (id, project_id, scene_id, job_id, kind, asset_key, worker_id, worker_path, bytes, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, j.project_id, j.scene_id, j.id, o.kind, o.key ?? null, w.id, o.workerPath ?? null, o.bytes, JSON.stringify(meta), t).run();
  }
  await c.env.DB.prepare("UPDATE jobs SET status = 'done', progress = 1, message = 'Done', finished_at = ?, result = ? WHERE id = ?").bind(t, JSON.stringify({ outputs: ids }), j.id).run();
  const project = await c.env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(j.project_id).first<ProjectRow>();
  await event(c.env, 'job_done', { kind: j.kind, processingMs: input.processingMs, tier: w.tier, gpu: w.tier !== 'T0', queueMs: (j.started_at ?? t) - j.created_at, bytes: input.outputs.reduce((s, o) => s + o.bytes, 0), resources: input.resources ?? {} }, { projectId: j.project_id, sceneId: j.scene_id });

  let qc = null;
  if (j.kind === 'render_scene' && j.scene_id && project) {
    await c.env.DB.prepare("UPDATE scenes SET status = 'rendered', updated_at = ? WHERE id = ?").bind(t, j.scene_id).run();
    const scene = await c.env.DB.prepare('SELECT * FROM scenes WHERE id = ?').bind(j.scene_id).first<SceneRow>();
    // Quality control runs automatically on every generated scene.
    qc = await qcScene(c.env, project, scene!, ids.scene_animatic ?? ids.scene_video ?? null, (input.measurements ?? null) as RenderMeasurements | null);
    await c.env.DB.prepare("UPDATE scenes SET status = 'qc_done', updated_at = ? WHERE id = ?").bind(now(), j.scene_id).run();
    const settings = safeJson<{ autoRegenerate?: string; regenerateChecks?: string[] }>(project.settings, {});
    const regen = qc.regenerate.filter((r) => (settings.regenerateChecks ?? []).includes(r.check));
    const prior = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE scene_id = ? AND kind = 'render_scene' AND created_at > ?").bind(j.scene_id, t - 86400_000).first<{ n: number }>();
    if (settings.autoRegenerate === 'auto' && regen.length && (prior?.n ?? 0) < 3) {
      await c.env.DB.prepare("INSERT INTO jobs (id, project_id, scene_id, kind, payload, requires, status, max_attempts, created_by, created_at) VALUES (?, ?, ?, 'render_scene', ?, ?, 'queued', 3, ?, ?)").bind(newId('job_'), j.project_id, j.scene_id, JSON.stringify({ sceneNumber: scene!.number, regenerate: regen }), j.requires, j.created_by, now()).run();
      await c.env.DB.prepare("UPDATE scenes SET status = 'queued' WHERE id = ?").bind(j.scene_id).run();
      await event(c.env, 'auto_regenerate', { checks: regen.map((r) => r.check) }, { projectId: j.project_id, sceneId: j.scene_id });
    }
    await notifyProject(c.env, j.project_id, 'scene_completed', `Scene ${scene!.number} rendered: ${project.title}`, `Quality control: ${qc.overall}${qc.overall === 'incomplete' ? ' (some checks could not run; see the report)' : ''}. ${qc.counts.critical} critical, ${qc.counts.major} major, ${qc.counts.minor} minor issues.`, `/projects/${project.id}/scenes/${j.scene_id}`);
  }
  if (j.kind === 'export' && project) {
    await c.env.DB.prepare("UPDATE exports SET status = 'done', render_id = ? WHERE job_id = ?").bind(ids.export ?? ids.trailer ?? ids.poster ?? ids.thumbnail ?? Object.values(ids)[0] ?? null, j.id).run();
    await notifyProject(c.env, j.project_id, 'film_ready', `Export ready: ${project.title}`, 'Your export finished and is ready to review and download.', `/projects/${project.id}/export`);
  }
  return c.json({ ok: true, renders: ids, qc });
});

worker.post('/jobs/:id/fail', async (c) => {
  const j = await ownedJob(c);
  const input = parse(z.object({ error: z.string().max(2000), retryable: z.boolean().default(true) }), await body(c.req));
  await failJob(c.env, j, input.error, input.retryable);
  return c.json({ ok: true });
});

worker.post('/samples', async (c) => {
  const w = c.get('worker');
  const input = parse(z.object({ cpu: z.number().min(0).max(100), ramUsedGb: z.number().min(0), ramTotalGb: z.number().min(0), diskFreeGb: z.number().min(0), gpus: z.array(z.object({ util: z.number().min(0).max(100), memUsedGb: z.number().min(0), memTotalGb: z.number().min(0) })).max(16).default([]), netTxMb: z.number().min(0).default(0), netRxMb: z.number().min(0).default(0) }), await body(c.req));
  await c.env.DB.prepare('INSERT INTO resource_samples (id, worker_id, data, created_at) VALUES (?, ?, ?, ?)').bind(newId('smp_'), w.id, JSON.stringify(input), now()).run();
  await c.env.DB.prepare('DELETE FROM resource_samples WHERE worker_id = ? AND created_at < ?').bind(w.id, now() - 7 * 86400_000).run();
  return c.json({ ok: true });
});

/** Large model files are downloaded only after an administrator approves the request. */
worker.post('/models/:id/download-request', async (c) => {
  const w = c.get('worker');
  const m = await c.env.DB.prepare('SELECT id, name, size_gb FROM ai_models WHERE id = ?').bind(c.req.param('id')).first<{ id: string; name: string; size_gb: number }>();
  if (!m) fail(404, 'Model not registered.', 'not_found');
  const existing = await c.env.DB.prepare('SELECT * FROM model_downloads WHERE model_id = ? AND worker_id = ? ORDER BY created_at DESC LIMIT 1').bind(m.id, w.id).first<{ id: string; status: string }>();
  if (existing && ['requested', 'approved', 'done'].includes(existing.status)) return c.json({ id: existing.id, status: existing.status });
  const id = newId('dl_');
  await c.env.DB.prepare("INSERT INTO model_downloads (id, model_id, worker_id, status, created_at) VALUES (?, ?, ?, 'requested', ?)").bind(id, m.id, w.id, now()).run();
  const admins = await c.env.DB.prepare('SELECT id FROM users WHERE is_admin = 1').all<{ id: string }>();
  for (const a of admins.results) await c.env.DB.prepare('INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId('ntf_'), a.id, 'model_download', `Approve model download: ${m.name}`, `Worker "${w.name}" wants to download ${m.name} (${m.size_gb} GB).`, '/admin/models', now()).run();
  return c.json({ id, status: 'requested' });
});

worker.get('/models/:id/download-status', async (c) => {
  const r = await c.env.DB.prepare('SELECT status FROM model_downloads WHERE model_id = ? AND worker_id = ? ORDER BY created_at DESC LIMIT 1').bind(c.req.param('id'), c.get('worker').id).first<{ status: string }>();
  return c.json({ status: r?.status ?? 'none' });
});
