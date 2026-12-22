// Makes one sample film end to end against a LOCAL copy of the app (wrangler pages dev on :8788,
// fresh local D1) and a render worker in this process. Used by .github/workflows/sample-film.yml
// to show real output (real NVIDIA pictures, Kokoro voices) without touching the live database.
// Usage: node tools/sample-film/make.mjs <plan.json> <out dir>
import { readFileSync } from 'node:fs';
import { mkdir, copyFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createWorker } from '../../worker/index.mjs';

const BASE = process.env.AFS_BASE || 'http://localhost:8788';
const [planFile, outDir] = [resolve(process.argv[2]), resolve(process.argv[3] || 'sample-out')];
let cookie = '';
let csrf = '';
async function api(path, { method, json, bearer } = {}) {
  const m = method ?? (json !== undefined ? 'POST' : 'GET');
  const h = { origin: BASE };
  if (bearer) h.authorization = `Bearer ${bearer}`;
  else if (cookie) h.cookie = cookie;
  if (m !== 'GET' && !bearer) h['x-csrf-token'] = csrf;
  if (json !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(`${BASE}/api${path}`, { method: m, headers: h, body: json !== undefined ? JSON.stringify(json) : undefined });
  const sc = res.headers.get('set-cookie');
  const mm = sc && /afs_session=([^;]*)/.exec(sc);
  if (mm) cookie = `afs_session=${mm[1]}`;
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (data?.csrf) csrf = data.csrf;
  if (!res.ok) throw new Error(`${m} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

await mkdir(outDir, { recursive: true });
const plan = JSON.parse(readFileSync(planFile, 'utf8'));

// 1. Admin, models (licences verified for this local run), worker.
await api('/auth/setup', { json: { username: 'filmmaker', password: 'filmPass12345', displayName: 'Filmmaker', setupCode: process.env.SETUP_CODE || 'local-setup-code-123' } });
await api('/admin/models/seed', { json: {} });
for (const id of ['kokoro-82m', 'espeak-ng', 'builtin-synth', 'ffmpeg']) {
  await api(`/admin/models/${id}`, { method: 'PATCH', json: { verifyLicence: true } });
  await api(`/admin/models/${id}`, { method: 'PATCH', json: { enabled: true } });
}
const { token } = await api('/admin/workers', { json: { name: 'github-runner' } });
const dataDir = join(outDir, 'worker-data');
const logs = [];
const worker = createWorker({ api: `${BASE}/api`, token, dataDir, log: (m) => { logs.push(m); log('[worker]', m); } });
await worker.loop({ once: true, idleMs: 300 }); // hello: reports hardware (Kokoro, storybook)
await api('/worker/models/kokoro-82m/download-request', { json: {}, bearer: token });
const models = await api('/admin/models');
for (const d of models.downloads.filter((x) => x.status === 'requested')) await api(`/admin/downloads/${d.id}/approve`, { json: {} });

// 2. Project from the plan, through the studio's normal steps.
const p = await api('/film/projects', { json: { title: plan.title, logline: plan.concept.slice(0, 200), genre: plan.genre, filmLanguage: 'en' } });
await api(`/chat/projects/${p.id}/plan`, { method: 'PUT', json: { plan, version: 0 } });
const sp = await api(`/chat/projects/${p.id}/plan/screenplay`, { json: {} });
const proj = await api(`/film/projects/${p.id}`);
log('renderer', proj.project.settings.renderer, 'storybookAvailable', proj.storybookAvailable);
if (proj.project.settings.renderer !== 'storybook') throw new Error('project did not switch to the storybook renderer (is NVIDIA_API_KEY set?)');
await api(`/film/episodes/${sp.episodeId}/screenplay/validate`, { json: { ai: false } });
let ep = await api(`/film/episodes/${sp.episodeId}`);
for (const i of ep.issues.filter((x) => x.severity === 'critical' && x.status === 'open')) await api(`/film/story-issues/${i.id}`, { method: 'PATCH', json: { status: 'dismissed' } });
const cast = await api(`/film/projects/${p.id}/casting/run`, { json: {} });
log('cast', JSON.stringify(cast.proposed?.map((c) => c.name)));
const chars = await api(`/film/projects/${p.id}/characters`);
for (const c of chars.characters) await api('/film/approvals', { json: { kind: 'character', id: c.id, decision: 'approve' } });
await api(`/film/episodes/${sp.episodeId}/preproduce`, { json: {} });
ep = await api(`/film/episodes/${sp.episodeId}`);
for (const s of ep.scenes) await api('/film/approvals', { json: { kind: 'plan', id: s.id, department: 'storyboard', decision: 'approve' } });
const r = await api(`/film/episodes/${sp.episodeId}/render`, { json: {} });
log('render jobs', r.jobs.length);

// 3. Render every scene, then check what was really used.
await worker.loop({ once: true, idleMs: 300 });
ep = await api(`/film/episodes/${sp.episodeId}`);
const report = { title: plan.title, scenes: [] };
for (const s of ep.scenes) {
  const d = await api(`/film/scenes/${s.id}`);
  const v = d.renders.find((x) => x.kind === 'scene_animatic');
  const m = v?.meta?.measurements ?? {};
  report.scenes.push({ number: s.number, status: s.status, renderer: m.renderer, durationMs: m.durationMs, pictures: m.pictures, voices: (v?.meta?.dialogue ?? []).map((l) => `${l.character}: ${l.ttsEngine}/${l.voice}${l.synthesized ? '' : ' (FAILED)'}${l.fallbacks ? ` after ${l.fallbacks.map((f) => `${f.engine} failed: ${f.error}`).join('; ')}` : ''}`), warnings: v?.meta?.warnings ?? [], prompts: [] });
}
await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
log(JSON.stringify(report, null, 2));
// DRY_RUN=1 lets a local run against the test stub finish (placeholder pictures, never delivered).
const bad = report.scenes.filter((s) => s.renderer !== 'storybook-ai-pictures' && !(process.env.DRY_RUN === '1' && s.renderer === 'storybook-mock-pictures'));
const robotic = report.scenes.flatMap((s) => s.voices).filter((x) => !/: kokoro\//.test(x));
if (robotic.length && process.env.DRY_RUN !== '1') throw new Error(`lines not voiced by Kokoro: ${robotic.join(' || ')}`);
if (bad.length) throw new Error(`scenes without real AI pictures: ${bad.map((s) => `${s.number} (${s.renderer}; ${s.warnings.join(' | ')})`).join(', ')}`);

// 4. Export the film (720p, 16:9, burned-in subtitles).
for (const s of ep.scenes) await api('/film/approvals', { json: { kind: 'scene', id: s.id, decision: 'approve' } });
await api(`/film/projects/${p.id}/exports`, { json: { scope: 'film', resolution: '720p', aspect: '16:9', fps: 24, stems: false, burnSubtitles: true, credits: { opening: false, closing: false, extra: [] } } });
await worker.loop({ once: true, idleMs: 300 });
const exDir = join(dataDir, 'exports');
let film = null;
for (const j of await readdir(exDir)) for (const f of await readdir(join(exDir, j))) if (f.endsWith('.mp4') && !f.startsWith('src-')) film = join(exDir, j, f);
if (!film) throw new Error('export produced no film');
await copyFile(film, join(outDir, 'the-red-umbrella-3d.mp4'));
// The pictures themselves, for review.
const imgDir = join(dataDir, 'images');
let n = 0;
for (const f of (await readdir(imgDir)).filter((x) => x.endsWith('.img'))) await copyFile(join(imgDir, f), join(outDir, `picture-${String(++n).padStart(2, '0')}.jpg`));
await writeFile(join(outDir, 'worker.log'), logs.join('\n'));
log('done', film);
process.exit(0);
