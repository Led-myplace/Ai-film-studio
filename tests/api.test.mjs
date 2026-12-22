// End-to-end tests against the real API (wrangler pages dev + local D1) and a real render worker.
//   npm run build && sh tests/reset-local.sh
//   node tests/nvidia-stub.mjs &  npx wrangler pages dev dist --port 8788 &
//   BASE=http://localhost:8788 npm test
// The NVIDIA stub only replaces the hosted language model; rendering uses real ffmpeg (+ espeak-ng).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAMPLE } from './unit/fixtures.ts';
import { createWorker } from '../worker/index.mjs';

const BASE = process.env.BASE || 'http://localhost:8788';
const SETUP_CODE = process.env.SETUP_CODE || 'local-setup-code-123';
const PW = 'Sup3rSecretPass!';

/** A cookie-jar client per user. */
function client() {
  const s = { cookie: '', csrf: '' };
  async function api(path, { method, json, form, raw, headers = {}, noCsrf, bearer } = {}) {
    const m = method ?? (json !== undefined || form || raw !== undefined ? 'POST' : 'GET');
    const h = { ...headers };
    if (s.cookie) h.cookie = s.cookie;
    if (bearer) h.authorization = `Bearer ${bearer}`;
    if (m !== 'GET' && s.csrf && !noCsrf) h['x-csrf-token'] = s.csrf;
    let b;
    if (json !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(json); }
    if (form) b = form;
    if (raw !== undefined) b = raw;
    const res = await fetch(BASE + '/api' + path, { method: m, headers: h, body: b });
    const sc = res.headers.get('set-cookie');
    const mm = sc && /afs_session=([^;]*)/.exec(sc);
    if (mm) s.cookie = mm[1] ? `afs_session=${mm[1]}` : '';
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    if (data?.csrf) s.csrf = data.csrf;
    return { status: res.status, data, headers: res.headers };
  }
  return { api, s };
}

const admin = client();
const viewer = client();
const outsider = client();
const ctx = {};
const HW = { gpus: [], cpuModel: 'test', cpuCores: 4, ramGb: 8, diskFreeGb: 50, os: 'linux', tools: { ffmpeg: true, ffprobe: true, espeak: true } };

test('setup: first account is the administrator; auth and CSRF are enforced', async () => {
  let r = await admin.api('/auth/status');
  assert.equal(r.data.setupRequired, true, 'run tests/reset-local.sh first');
  r = await admin.api('/film/projects');
  assert.equal(r.status, 401);
  r = await admin.api('/auth/setup', { json: { username: 'director', password: PW, displayName: 'Director', setupCode: 'wrong' } });
  assert.equal(r.status, 403);
  r = await admin.api('/auth/setup', { json: { username: 'director', password: PW, displayName: 'Director', setupCode: SETUP_CODE } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await admin.api('/auth/me');
  assert.equal(r.data.user.isAdmin, true);
  r = await admin.api('/film/projects', { json: { title: 'x' }, noCsrf: true });
  assert.equal(r.status, 403, 'CSRF token required');
  r = await admin.api('/film/projects', { json: { title: 'x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403, 'cross-origin write blocked');
});

test('story: screenplay, validation, casting, approvals, locks and versions', async () => {
  let r = await admin.api('/film/projects', { json: { title: 'The Last Letter', logline: 'A letter arrives too late.', filmLanguage: 'en', secondaryLanguage: 'hi', commercial: true } });
  assert.equal(r.status, 200);
  ctx.projectId = r.data.id;
  ctx.episodeId = r.data.episodeId;
  r = await admin.api(`/film/episodes/${ctx.episodeId}/screenplay`, { method: 'PUT', json: { body: SAMPLE } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.scenes, 5);
  r = await admin.api(`/film/episodes/${ctx.episodeId}/preproduce`, { json: {} });
  assert.equal(r.status, 409, 'pre-production requires validation first');
  r = await admin.api(`/film/episodes/${ctx.episodeId}/screenplay/validate`, { json: { ai: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.report.issues.some((i) => i.source === 'ai' || i.message.includes('Stub review')), `AI review merged: ${r.data.aiNotice}`);
  r = await admin.api(`/film/episodes/${ctx.episodeId}`);
  for (const i of r.data.issues.filter((x) => x.severity === 'critical' && x.status === 'open')) await admin.api(`/film/story-issues/${i.id}`, { method: 'PATCH', json: { status: 'dismissed' } });
  r = await admin.api(`/film/episodes/${ctx.episodeId}/preproduce`, { json: {} });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'not_cast', 'characters must be cast first');
  r = await admin.api(`/film/projects/${ctx.projectId}/casting/run`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.proposed.length >= 3);
  r = await admin.api(`/film/projects/${ctx.projectId}/characters`);
  const ravi = r.data.characters.find((c) => c.name === 'RAVI');
  ctx.raviId = ravi.id;
  // Approve, lock: locked characters cannot be edited; casting again never replaces them.
  assert.equal((await admin.api('/film/approvals', { json: { kind: 'character', id: ravi.id, decision: 'approve' } })).status, 200);
  assert.equal((await admin.api('/film/approvals', { json: { kind: 'character', id: ravi.id, decision: 'lock' } })).status, 200);
  r = await admin.api(`/film/characters/${ravi.id}`, { method: 'PATCH', json: { hairstyle: 'shaved' } });
  assert.equal(r.status, 423, 'locked character cannot be edited');
  r = await admin.api(`/film/projects/${ctx.projectId}/casting/run`, { json: {} });
  assert.ok(r.data.reused.includes('RAVI'));
  // Cloned voice requires consent.
  r = await admin.api(`/film/characters/${r.data && (await admin.api(`/film/projects/${ctx.projectId}/characters`)).data.characters.find((c) => c.name === 'PRIYA').id}`, { method: 'PATCH', json: { voice: { engine: 'xtts', voice: 'clone', language: 'en', pitch: 0, rate: 1, timbre: 'warm', cloned: true } } });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'consent_required');
  // Unlock, edit -> new version, restore the old one.
  await admin.api('/film/approvals', { json: { kind: 'character', id: ravi.id, decision: 'unlock' } });
  r = await admin.api(`/film/characters/${ravi.id}`, { method: 'PATCH', json: { hairstyle: 'shaved' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.reapprovalNeeded, true, 'approved design is never silently replaced');
  r = await admin.api(`/film/versions/character/${ravi.id}`);
  assert.ok(r.data.versions.length >= 2);
  const first = Math.min(...r.data.versions.map((v) => v.version));
  r = await admin.api('/film/approvals', { json: { kind: 'character', id: ravi.id, decision: 'restore', version: first } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await admin.api(`/film/projects/${ctx.projectId}/characters`);
  assert.notEqual(r.data.characters.find((c) => c.name === 'RAVI').identity.hairstyle, 'shaved');
});

test('pre-production: departments, storyboard approval gate, locked plans survive regeneration', async () => {
  let r = await admin.api(`/film/episodes/${ctx.episodeId}/preproduce`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await admin.api(`/film/episodes/${ctx.episodeId}`);
  ctx.scenes = r.data.scenes;
  assert.equal(ctx.scenes.length, 5);
  const s1 = ctx.scenes[0];
  r = await admin.api(`/film/scenes/${s1.id}`);
  for (const d of ['breakdown', 'design', 'costume', 'performance', 'camera', 'sound', 'storyboard', 'edit']) assert.ok(r.data.plans[d], `plan ${d}`);
  r = await admin.api(`/film/scenes/${s1.id}/render`, { json: {} });
  assert.equal(r.status, 409, 'cannot render before storyboard approval');
  // Lock the camera plan, regenerate: the locked plan is kept.
  const before = (await admin.api(`/film/scenes/${s1.id}`)).data.plans.camera;
  await admin.api('/film/approvals', { json: { kind: 'plan', id: s1.id, department: 'camera', decision: 'approve' } });
  await admin.api('/film/approvals', { json: { kind: 'plan', id: s1.id, department: 'camera', decision: 'lock' } });
  r = await admin.api(`/film/scenes/${s1.id}/plans/camera`, { method: 'PUT', json: { data: { shots: [] } } });
  assert.equal(r.status, 423);
  await admin.api(`/film/episodes/${ctx.episodeId}/preproduce`, { json: { regenerate: true } });
  const after = (await admin.api(`/film/scenes/${s1.id}`)).data.plans.camera;
  assert.equal(after.version, before.version);
  assert.deepEqual(after.data, before.data);
  // Approve storyboards for scenes 1 and 2.
  for (const s of ctx.scenes.slice(0, 2)) {
    r = await admin.api('/film/approvals', { json: { kind: 'plan', id: s.id, department: 'storyboard', decision: 'approve' } });
    assert.equal(r.status, 200);
  }
  r = await admin.api(`/film/projects/${ctx.projectId}/continuity`);
  assert.ok(Array.isArray(r.data.timeline) && r.data.timeline.length === 5);
});

test('collaboration: invitations, role permissions, no access for non-members', async () => {
  let r = await admin.api(`/film/projects/${ctx.projectId}/invitations`, { json: { role: 'viewer' } });
  assert.equal(r.status, 200);
  r = await viewer.api('/auth/register', { json: { username: 'viewer1', password: PW, displayName: 'Viewer', token: r.data.token, acceptTerms: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await viewer.api(`/film/projects/${ctx.projectId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.role, 'viewer');
  r = await viewer.api(`/film/episodes/${ctx.episodeId}/screenplay`, { method: 'PUT', json: { body: 'INT. HACK - DAY' } });
  assert.equal(r.status, 403, 'viewer cannot edit');
  r = await viewer.api(`/film/scenes/${ctx.scenes[0].id}/render`, { json: {} });
  assert.equal(r.status, 403, 'viewer cannot render');
  r = await viewer.api('/admin/models');
  assert.equal(r.status, 403, 'non-admin blocked from admin');
  // A second project + invitation gives the outsider an account without access to project 1.
  r = await admin.api('/film/projects', { json: { title: 'Other' } });
  const other = r.data.id;
  r = await admin.api(`/film/projects/${other}/invitations`, { json: { role: 'viewer' } });
  r = await outsider.api('/auth/register', { json: { username: 'outsider', password: PW, displayName: 'Out', token: r.data.token, acceptTerms: true } });
  assert.equal(r.status, 200);
  for (const path of [`/film/projects/${ctx.projectId}`, `/film/episodes/${ctx.episodeId}`, `/film/scenes/${ctx.scenes[0].id}`, `/film/projects/${ctx.projectId}/characters`, `/film/characters/${ctx.raviId}/sheet.svg`]) {
    r = await outsider.api(path);
    assert.equal(r.status, 404, `outsider must not see ${path}`);
  }
  r = await outsider.api(`/film/assets?key=${encodeURIComponent(`p/${ctx.projectId}/x`)}`);
  assert.equal(r.status, 404);
  r = await outsider.api('/film/invitations/accept', { json: { token: 'x'.repeat(20) } });
  assert.equal(r.status, 404);
});

test('uploads are checked by content, not by name', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('<script>alert(1)</script>')], { type: 'image/png' }), 'face.png');
  let r = await admin.api(`/film/characters/${ctx.raviId}/reference`, { form: fd });
  assert.equal(r.status, 415);
  const fd2 = new FormData();
  fd2.append('file', new Blob([Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D49444154789C6360000002000154A24F5D0000000049454E44AE426082', 'hex')], { type: 'image/png' }), 'face.png');
  fd2.append('realPerson', 'true');
  r = await admin.api(`/film/characters/${ctx.raviId}/reference`, { form: fd2 });
  assert.equal(r.status, 400, 'real likeness needs consent');
});

test('model centre: licence gate and fallbacks', async () => {
  let r = await admin.api('/admin/models/seed', { json: {} });
  assert.ok(r.data.added >= 10);
  r = await admin.api('/admin/models/espeak-ng', { method: 'PATCH', json: { enabled: true } });
  assert.equal(r.status, 409, 'cannot enable before licence verification');
  for (const id of ['espeak-ng', 'builtin-synth', 'ffmpeg', 'xtts-v2']) {
    r = await admin.api(`/admin/models/${id}`, { method: 'PATCH', json: { verifyLicence: true } });
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.data)}`);
    r = await admin.api(`/admin/models/${id}`, { method: 'PATCH', json: { enabled: true } });
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.data)}`);
  }
  r = await admin.api('/admin/models');
  assert.equal(r.data.models.find((m) => m.id === 'kokoro-82m').enabled, 0, 'unreviewed models stay disabled');
});

test('render workers: concurrent leasing never hands one job to two workers', async () => {
  const tokens = [];
  for (const name of ['worker-a', 'worker-b', 'worker-c']) {
    const r = await admin.api('/admin/workers', { json: { name } });
    assert.equal(r.status, 200);
    tokens.push(r.data.token);
  }
  ctx.workerTokens = tokens;
  let r = await admin.api('/worker/lease', { method: 'POST', json: {}, bearer: 'wk_not_a_real_token_123456789' });
  assert.equal(r.status, 401);
  for (const t of tokens) {
    r = await admin.api('/worker/hello', { json: { hardware: HW, version: 'test' }, bearer: t });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.capabilities.includes('animatic'));
  }
  // A GPU alone is not an AI video generator: no video runner, no "video:i2v" capability,
  // and a project set to the AI video renderer is told so instead of queueing a job that never runs.
  r = await admin.api('/worker/hello', { json: { hardware: { ...HW, gpus: [{ name: 'RTX 3060', vramGb: 12 }] }, version: 'test' }, bearer: tokens[2] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.capabilities.includes('gpu'));
  assert.ok(!r.data.capabilities.includes('video:i2v'), 'GPU without a video runner must not advertise AI video');
  r = await admin.api(`/film/projects/${ctx.projectId}`);
  assert.equal(r.data.videoAvailable, false);
  r = await admin.api(`/film/projects/${ctx.projectId}`, { method: 'PATCH', json: { settings: { renderer: 'video' } } });
  assert.equal(r.status, 200);
  r = await admin.api(`/film/episodes/${ctx.episodeId}/render`, { json: {} });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'video_unavailable');
  r = await admin.api(`/film/projects/${ctx.projectId}/jobs`);
  assert.equal(r.data.jobs.filter((j) => j.kind === 'render_scene').length, 0, 'no job was queued');
  // Same for the 3D storybook look: these workers run an old version that does not report it.
  assert.ok(!r.data.capabilities?.includes('storybook'));
  r = await admin.api(`/film/projects/${ctx.projectId}`, { method: 'PATCH', json: { settings: { renderer: 'storybook' } } });
  assert.equal(r.status, 200);
  r = await admin.api(`/film/projects/${ctx.projectId}`);
  assert.equal(r.data.storybookAvailable, false);
  r = await admin.api(`/film/episodes/${ctx.episodeId}/render`, { json: {} });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'storybook_unavailable');
  r = await admin.api(`/film/projects/${ctx.projectId}`, { method: 'PATCH', json: { settings: { renderer: 'animatic' } } });
  assert.equal(r.status, 200);
  r = await admin.api('/worker/hello', { json: { hardware: HW, version: 'test' }, bearer: tokens[2] });
  // The selected TTS for a commercial project must not be the non-commercial XTTS model.
  // Queue both approved scenes, then lease from three workers at once, many times.
  r = await admin.api(`/film/episodes/${ctx.episodeId}/render`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.jobs.length, 2);
  const leases = await Promise.all(Array.from({ length: 12 }, (_, i) => admin.api('/worker/lease', { method: 'POST', json: {}, bearer: tokens[i % 3] })));
  const got = leases.filter((x) => x.data.job).map((x) => x.data.job.id);
  assert.equal(got.length, 2, `two jobs leased once each: ${JSON.stringify(got)}`);
  assert.equal(new Set(got).size, 2, 'no job leased twice');
  const payload = leases.find((x) => x.data.job).data.payload;
  assert.equal(payload.models.tts.id, 'espeak-ng', 'licence gate: XTTS (non-commercial) not selected for a commercial project');
  assert.ok(!payload.models.tts.alternatives.some((m) => m.id === 'xtts-v2'));
  // Another worker cannot touch a job it does not hold.
  const holder = leases.findIndex((x) => x.data.job);
  const jobId = leases[holder].data.job.id;
  const stranger = tokens[(holder + 1) % 3] === tokens[holder % 3] ? tokens[(holder + 2) % 3] : tokens[(holder + 1) % 3];
  r = await admin.api(`/worker/jobs/${jobId}/heartbeat`, { json: { progress: 0.5 }, bearer: stranger });
  assert.equal(r.status, 409);
  // Malicious upload through the worker API is rejected by content sniffing.
  const holderToken = tokens[holder % 3];
  r = await admin.api(`/worker/jobs/${jobId}/assets/evil.mp4`, { method: 'PUT', raw: Buffer.from('MZ this is an exe'), headers: { 'content-type': 'video/mp4' }, bearer: holderToken });
  assert.equal(r.status, 415);
  // Hand the leases back so the real worker renders them.
  for (const x of leases.filter((y) => y.data.job)) {
    const idx = leases.indexOf(x);
    await admin.api(`/film/jobs/${x.data.job.id}/cancel`, { json: {} });
    void idx;
  }
  r = await admin.api(`/film/projects/${ctx.projectId}/jobs`);
  for (const j of r.data.jobs.filter((x) => x.status === 'cancelled')) await admin.api(`/film/jobs/${j.id}/retry`, { json: {} });
});

test('pause holds the queue; resume releases it', async () => {
  let r = await admin.api(`/film/projects/${ctx.projectId}/pause`, { json: {} });
  assert.equal(r.data.paused, true);
  r = await admin.api('/worker/lease', { method: 'POST', json: {}, bearer: ctx.workerTokens[0] });
  assert.equal(r.data.job, null, 'paused projects are not leased');
  r = await admin.api(`/film/projects/${ctx.projectId}/resume`, { json: {} });
  assert.equal(r.data.paused, false);
});

test('a real render worker renders the scenes, QC runs on real measurements, and the film exports', { timeout: 900_000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'afs-e2e-'));
  const logs = [];
  const w = createWorker({ api: `${BASE}/api`, token: ctx.workerTokens[0], dataDir, log: (m) => logs.push(m) });
  await w.loop({ once: true, idleMs: 500 });
  let r = await admin.api(`/film/episodes/${ctx.episodeId}`);
  const rendered = r.data.scenes.slice(0, 2);
  for (const s of rendered) assert.equal(s.status, 'qc_done', `scene ${s.number}: ${s.status}\n${logs.join('\n')}`);
  r = await admin.api(`/film/scenes/${rendered[0].id}`);
  const video = r.data.renders.find((x) => x.kind === 'scene_animatic');
  assert.ok(video, 'scene render stored');
  assert.equal(video.meta.audioLanguages.join(','), 'en,hi', 'dual-language audio via translation');
  assert.ok(video.meta.measurements.dialogueLines.every((l) => l.synthesized));
  assert.notEqual(r.data.qc.overall, 'pass', 'QC never passes with checks that could not run');
  assert.ok(r.data.qc.checks.checks.some((c) => c.check === 'lip_sync' && c.status === 'not_run'));
  if (video.asset_key) {
    const media = await admin.api(`/film/assets?key=${encodeURIComponent(video.asset_key)}`);
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'video/mp4');
    const denied = await outsider.api(`/film/assets?key=${encodeURIComponent(video.asset_key)}`);
    assert.equal(denied.status, 404, 'media is private to project members');
  }
  // Approve both scenes, then export just those as a scene-by-scene film is not possible until all
  // scenes render: export scene 1 in 9:16 with both audio tracks.
  for (const s of rendered) assert.equal((await admin.api('/film/approvals', { json: { kind: 'scene', id: s.id, decision: 'approve' } })).status, 200);
  r = await admin.api(`/film/projects/${ctx.projectId}/exports`, { json: { scope: 'film' } });
  assert.equal(r.status, 409, 'film export needs every scene rendered');
  r = await admin.api(`/film/projects/${ctx.projectId}/exports`, { json: { scope: 'scene', scopeId: rendered[0].id, platform: 'youtube_shorts', resolution: '720p', stems: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.settings.frame, { width: 720, height: 1280 });
  await w.loop({ once: true, idleMs: 500 });
  r = await admin.api(`/film/projects/${ctx.projectId}/exports`);
  const ex = r.data.exports[0];
  assert.equal(ex.status, 'done', `${ex.message}\n${logs.join('\n')}`);
  assert.ok(r.data.renders.some((x) => x.kind === 'export'));
  assert.ok(r.data.renders.some((x) => x.kind === 'poster'));
  // Notifications were created from real events.
  r = await admin.api('/film/notifications');
  assert.ok(r.data.notifications.some((n) => n.kind === 'scene_completed'));
  assert.ok(r.data.notifications.some((n) => n.kind === 'film_ready'));
  // Analytics come from recorded events only.
  r = await admin.api('/admin/analytics/production');
  assert.ok(r.data.renderedScenes >= 2);
  r = await admin.api('/admin/analytics/infrastructure');
  assert.equal(r.data.infrastructureExpense, null, 'no invented costs without real rates');
});

test('3D storybook: AI pictures come from the server, move with the planned camera, and test pictures are labelled', { timeout: 600_000 }, async () => {
  const STUB = 'http://127.0.0.1:9911';
  const stubImages = async () => (await (await fetch(`${STUB}/__images`)).json()).images;
  const before = (await stubImages()).length;
  // Like a free NVIDIA account without FLUX.2: the server falls back to FLUX.1 [schnell].
  await fetch(`${STUB}/__mode`, { method: 'POST', body: 'klein404' });
  let r = await admin.api(`/film/projects/${ctx.projectId}`, { method: 'PATCH', json: { settings: { renderer: 'storybook', visualStyle: 'STUBSTYLE 3D animated' } } });
  assert.equal(r.status, 200);
  r = await admin.api(`/film/episodes/${ctx.episodeId}`);
  const scene = r.data.scenes[0];
  const dataDir = await mkdtemp(join(tmpdir(), 'afs-sb-'));
  const logs = [];
  const w = createWorker({ api: `${BASE}/api`, token: ctx.workerTokens[0], dataDir, log: (m) => logs.push(m) });
  await w.loop({ once: true, idleMs: 300 }); // hello: this worker version reports the storybook renderer
  r = await admin.api(`/film/projects/${ctx.projectId}`);
  assert.equal(r.data.storybookAvailable, true);
  r = await admin.api(`/film/scenes/${scene.id}/render`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  try { await w.loop({ once: true, idleMs: 300 }); } finally { await fetch(`${STUB}/__mode`, { method: 'POST', body: 'ok' }); }
  r = await admin.api(`/film/scenes/${scene.id}`);
  const video = r.data.renders.find((x) => x.kind === 'scene_animatic');
  assert.ok(video, `scene render stored\n${logs.join('\n')}`);
  const m = video.meta.measurements;
  assert.equal(m.renderer, 'storybook-mock-pictures', 'test pictures are never reported as AI pictures');
  assert.ok(video.meta.warnings.some((x) => /placeholder/.test(x)), 'the render says its pictures are placeholders');
  assert.ok(m.pictures.length >= 1 && m.pictures.every((p) => p.model === 'black-forest-labs/flux.1-schnell' && p.mock));
  assert.ok(m.durationMs > 1000);
  const made = (await stubImages()).slice(before);
  assert.equal(made.length, m.pictures.length, 'one picture per shot');
  assert.ok(made.every((im) => im.prompt.startsWith('STUBSTYLE 3D animated') && im.width === 1024), 'the project style leads every prompt');
  // Rendering again reuses the cached pictures: no new AI calls.
  r = await admin.api(`/film/scenes/${scene.id}/render`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await w.loop({ once: true, idleMs: 300 });
  assert.equal((await stubImages()).length - before, made.length, 'cached pictures are not paid for twice');
  r = await admin.api(`/film/projects/${ctx.projectId}`, { method: 'PATCH', json: { settings: { renderer: 'animatic' } } });
});

/** Reads a Server-Sent Events response into [{event, data}]. Optionally stops (aborts) after `stopAfter` deltas. */
async function sse(who, path, json, { stopAfter } = {}) {
  const ctl = new AbortController();
  const res = await fetch(BASE + '/api' + path, { method: 'POST', signal: ctl.signal, headers: { cookie: who.s.cookie, 'x-csrf-token': who.s.csrf, 'content-type': 'application/json' }, body: JSON.stringify(json) });
  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) return { status: res.status, data: await res.json(), events: [] };
  const events = [];
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let deltas = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null');
        events.push({ event: ev, data });
        if (ev === 'delta' && stopAfter && ++deltas >= stopAfter) {
          // What the Stop button does: tell the server, then stop reading.
          const start = events.find((e) => e.event === 'start');
          const st = await fetch(BASE + `/api/chat/messages/${start.data.assistantId}/stop`, { method: 'POST', headers: { cookie: who.s.cookie, 'x-csrf-token': who.s.csrf, 'content-type': 'application/json' }, body: '{}' });
          ctl.abort();
          return { status: res.status, events, stopped: st.status === 200 };
        }
      }
    }
  } catch (e) { if (e.name !== 'AbortError') throw e; }
  return { status: res.status, events };
}

test('chat workspace: streamed assistant, film plan, proposals, edits, stop, regenerate, isolation', { timeout: 120_000 }, async () => {
  let r = await admin.api('/film/projects', { json: { title: 'Chat film (test)' } });
  assert.equal(r.status, 200);
  const pid = r.data.id;
  r = await admin.api(`/chat/projects/${pid}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.messages, []);
  assert.equal(r.data.plan, null);
  // Isolation: outsiders cannot see it, and cannot post into another user's project.
  r = await outsider.api(`/chat/projects/${pid}`);
  assert.equal(r.status, 404);
  r = await sse(outsider, `/chat/projects/${pid}/messages`, { content: 'hello there friend' });
  assert.equal(r.status, 404);
  // A viewer of a project can read its chat but not write to it.
  r = await viewer.api(`/chat/projects/${ctx.projectId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.canEdit, false);
  r = await sse(viewer, `/chat/projects/${ctx.projectId}/messages`, { content: 'make it vertical please' });
  assert.equal(r.status, 403);

  // Too little to go on: one simple question, no plan.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'a film' });
  assert.equal(r.status, 200);
  let done = r.events.find((e) => e.event === 'done');
  assert.ok(done, JSON.stringify(r.events.slice(-2)));
  assert.equal(done.data.message.action, 'question');
  assert.equal(done.data.plan, null);
  const deltas = r.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  assert.ok(deltas.includes('STUB'), 'reply streamed in pieces');
  assert.ok(!deltas.includes('<<<ACTION'), 'action marker never shown');

  // A real description: the plan is created and shown before anything is generated.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'Create a 60-second cinematic perfume advert in Paris at night' });
  done = r.events.find((e) => e.event === 'done');
  assert.equal(done.data.message.action, 'plan_created');
  assert.equal(done.data.plan.version, 1);
  assert.equal(done.data.plan.data.scenes.length, 3);
  r = await admin.api(`/film/projects/${pid}/jobs`);
  assert.equal(r.data.jobs.length, 0, 'no generation job was started by planning');

  // A one-scene edit is a proposal that names only that scene; nothing changes until it is applied.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'Make the lighting in scene 2 darker' });
  done = r.events.find((e) => e.event === 'done');
  const proposalMsg = done.data.message;
  assert.equal(proposalMsg.action, 'edit_proposed');
  assert.deepEqual(proposalMsg.proposal.changes.scenesChanged, [2]);
  assert.deepEqual(proposalMsg.proposal.changes.film, []);
  r = await admin.api(`/chat/projects/${pid}`);
  assert.equal(r.data.plan.version, 1, 'not applied yet');
  r = await admin.api(`/chat/messages/${proposalMsg.id}/apply`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.plan.version, 2);
  assert.equal(r.data.plan.data.scenes[1].lighting, 'dark, single candle');
  assert.equal(r.data.plan.data.scenes[0].lighting, 'golden street lamps', 'other scenes untouched');
  r = await admin.api(`/chat/messages/${proposalMsg.id}/apply`, { json: {} });
  assert.equal(r.status, 409, 'a proposal applies once');

  // A stale proposal (plan changed since) is refused.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'Make the video vertical' });
  const vertical = r.events.find((e) => e.event === 'done').data.message;
  assert.deepEqual(vertical.proposal.changes.film, ['aspectRatio']);
  r = await admin.api(`/chat/projects/${pid}`);
  const plan2 = r.data.plan;
  r = await admin.api(`/chat/projects/${pid}/plan`, { method: 'PUT', json: { plan: { ...plan2.data, title: 'Renamed by hand' }, version: plan2.version } });
  assert.equal(r.status, 200);
  r = await admin.api(`/chat/projects/${pid}/plan`, { method: 'PUT', json: { plan: plan2.data, version: plan2.version } });
  assert.equal(r.status, 409, 'old version cannot overwrite a newer one');
  r = await admin.api(`/chat/messages/${vertical.id}/apply`, { json: {} });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'stale');

  // Invalid plan from the model: reported, nothing saved.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'STUB_INVALID please' });
  done = r.events.find((e) => e.event === 'done');
  assert.ok(done.data.message.error, 'invalid plan is reported');
  assert.equal(done.data.plan.data.title, 'Renamed by hand');

  // Regenerate replaces the last answer; edit replaces a prompt and what came after it.
  r = await sse(admin, `/chat/messages/${done.data.message.id}/regenerate`, {});
  assert.ok(r.events.find((e) => e.event === 'done'));
  r = await admin.api(`/chat/projects/${pid}`);
  const before = r.data.messages.length;
  const firstUser = r.data.messages.find((m) => m.role === 'user');
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'what music fits?', editOf: firstUser.id });
  assert.ok(r.events.find((e) => e.event === 'done'));
  r = await admin.api(`/chat/projects/${pid}`);
  assert.equal(r.data.messages.length, 2, `edited prompt replaces the rest of the conversation (was ${before})`);
  assert.equal(r.data.plan.data.title, 'Renamed by hand', 'the saved plan is kept');

  // Stop generation: the partial answer is kept and marked stopped; a duplicate send while busy is refused.
  r = await sse(admin, `/chat/projects/${pid}/messages`, { content: 'STUB_SLOW tell me a long story' }, { stopAfter: 3 });
  assert.ok(r.stopped);
  let last;
  for (let i = 0; i < 40; i++) {
    await new Promise((ok) => setTimeout(ok, 250));
    r = await admin.api(`/chat/projects/${pid}`);
    last = r.data.messages.at(-1);
    if (last.status !== 'pending') break;
  }
  assert.equal(last.status, 'stopped', JSON.stringify(last));
  // The stopped answer is not continued in the background.
  await new Promise((ok) => setTimeout(ok, 2500));
  r = await admin.api(`/chat/projects/${pid}`);
  assert.equal(r.data.messages.at(-1).status, 'stopped');
  assert.ok(!r.data.messages.at(-1).content.includes('word199'), 'model call was cancelled');

  // The plan becomes a screenplay the existing pipeline understands.
  r = await admin.api(`/chat/projects/${pid}/plan/screenplay`, { json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.scenes, 3);
  assert.ok(r.data.characters.includes('MAYA'));
  r = await admin.api(`/film/episodes/${r.data.episodeId}`);
  assert.equal(r.status, 200);
});

test('legal: consents, reports, account export and deletion', async () => {
  let r = await viewer.api('/legal/consents', { json: { kind: 'voice_clone', subject: '', agree: true } });
  assert.equal(r.status, 400, 'voice consent must name the person');
  r = await viewer.api('/legal/reports', { json: { kind: 'copyright', targetKind: 'project', targetId: ctx.projectId, reason: 'Uses my song' } });
  assert.equal(r.status, 400, 'copyright complaints need contact + good faith');
  r = await viewer.api('/account/export');
  assert.equal(r.status, 200);
  r = await outsider.api('/account/delete-account', { json: { password: PW, confirm: 'DELETE MY ACCOUNT' } });
  assert.equal(r.status, 200);
  r = await outsider.api('/auth/me');
  assert.equal(r.status, 401);
  r = await admin.api('/account/delete-account', { json: { password: PW, confirm: 'DELETE MY ACCOUNT' } });
  assert.equal(r.status, 409, 'the last administrator cannot delete their account');
});
