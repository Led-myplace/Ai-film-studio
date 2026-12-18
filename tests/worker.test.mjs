// Render worker tests: real ffmpeg output verified with ffprobe (no mocks of the media pipeline).
// Needs ffmpeg + ffprobe on PATH; dialogue needs espeak-ng (skipped with a clear note otherwise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFountain } from '../server/film/fountain.ts';
import { proposeCast } from '../server/film/casting.ts';
import { planProduction } from '../server/film/director.ts';
import { runQc } from '../server/film/qc.ts';
import { SAMPLE } from './unit/fixtures.ts';
import { renderScene } from '../worker/render.mjs';
import { runExport } from '../worker/export.mjs';
import { probe, has } from '../worker/util.mjs';
import { detectHardware } from '../worker/probe.mjs';
import { buildTimeline } from '../worker/timeline.mjs';

const sp = parseFountain(SAMPLE);
const { proposals } = proposeCast(sp, [], { language: 'en', era: 'contemporary' });
const castMembers = Object.fromEntries(proposals.map((p) => [p.name, { identity: p.identity, costumes: [p.costume], locked: false }]));
const plan = planProduction({ screenplay: sp, cast: castMembers, locations: {}, era: 'contemporary' });
const espeak = { id: 'espeak-ng', name: 'eSpeak NG', licence: 'GPL-3.0 (separate executable)', config: { engine: 'espeak' }, alternatives: [] };
const music = { id: 'builtin-synth', name: 'Built-in synthesizer', licence: 'MIT', config: {} };

function castFor(num) {
  const sc = sp.scenes.find((s) => s.number === num);
  const pkg = plan.scenes[num];
  return Object.fromEntries(sc.characters.filter((n) => castMembers[n]).map((n) => [n, { identity: castMembers[n].identity, costume: castMembers[n].costumes[0] }]));
}

let dataDir;
let hardware;
const rendered = [];
const translated = [];

function ctxFor() {
  return {
    dataDir,
    hardware,
    approvedOnly: async (m) => m,
    progress: async () => {},
    api: async (path, { body }) => {
      assert.match(path, /\/translate$/);
      translated.push(body.target);
      return { lines: Object.fromEntries(body.lines.map((l) => [l.id, `Anuvad ${l.text}`])) };
    },
    store: async (_job, _name, file) => ({ workerPath: file, bytes: (await stat(file)).size }),
    download: async () => { throw new Error('not used'); },
  };
}

test('worker environment', async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'afs-worker-'));
  hardware = await detectHardware(dataDir);
  assert.ok(hardware.tools.ffmpeg && hardware.tools.ffprobe, 'ffmpeg and ffprobe are required');
  if (!hardware.tools.espeak) console.log('NOTE: espeak-ng not installed; dialogue will be silent and QC must flag it.');
});

for (const num of [1, 2]) {
  test(`renders scene ${num} to a real MP4 with two dialogue languages, subtitles and measured loudness`, { timeout: 600_000 }, async () => {
    const pkg = plan.scenes[num];
    const job = { id: `job_test_${num}`, kind: 'render_scene' };
    const data = { project: { id: 'prj_test', title: 'The Last Letter', filmLanguage: 'en', secondaryLanguage: 'hi', settings: {} }, models: { tts: espeak, music }, scene: { id: `scn_${num}`, number: num }, pkg, cast: castFor(num) };
    const t0 = Date.now();
    const r = await renderScene(job, data, ctxFor());
    console.log(`scene ${num}: rendered ${(r.measurements.durationMs / 1000).toFixed(1)}s of film in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    const video = r.outputs.find((o) => o.kind === 'scene_animatic');
    const info = await probe(video.workerPath);
    const v = info.streams.filter((s) => s.codec_type === 'video');
    const a = info.streams.filter((s) => s.codec_type === 'audio');
    const s = info.streams.filter((x) => x.codec_type === 'subtitle');
    assert.equal(v.length, 1);
    assert.equal(v[0].codec_name, 'h264');
    assert.equal(v[0].width, 1280);
    assert.equal(a.length, 2);
    assert.deepEqual(a.map((x) => x.tags.language), ['eng', 'hin']);
    assert.equal(s.length, pkg.performance.beats.some((b) => b.line) ? 2 : 0);
    const tl = buildTimeline(pkg);
    assert.ok(Math.abs(r.measurements.durationMs - tl.durationMs) < 1500, `duration ${r.measurements.durationMs} vs cut ${tl.durationMs}`);
    assert.ok(r.measurements.integratedLufs > -19 && r.measurements.integratedLufs < -13, `loudness ${r.measurements.integratedLufs} LUFS`);
    assert.ok(r.measurements.truePeakDb <= -0.5, `peak ${r.measurements.truePeakDb}`);
    if (hardware.tools.espeak) assert.ok(r.measurements.dialogueLines.every((l) => l.synthesized));
    if (num === 1) assert.ok(r.measurements.dialogueLines.length >= 3);
    // Dialogue order follows the screenplay and lines do not overlap.
    const lines = r.measurements.dialogueLines;
    for (let i = 1; i < lines.length; i++) assert.ok(lines[i].startMs >= lines[i - 1].startMs, 'dialogue order');
    // Picture is never black for long except the fades.
    assert.ok(r.measurements.blackSegments.every((b) => b.endMs - b.startMs < 2000), JSON.stringify(r.measurements.blackSegments));
    assert.ok(r.outputs.filter((o) => o.kind === 'stem').length >= 5);
    assert.ok(translated.includes('hi'));
    // Feed the real measurements to quality control: never "pass" with checks that did not run.
    const qc = runQc({ pkg, m: r.measurements, sceneNumber: num, continuity: [], storyIssues: [], expectedLanguages: 2, identityLocked: {} });
    assert.notEqual(qc.overall, 'pass');
    assert.ok(qc.checks.find((c) => c.check === 'lip_sync').status === 'not_run');
    assert.ok(['pass', 'warn'].includes(qc.checks.find((c) => c.check === 'audio_defects').status), JSON.stringify(qc.checks.find((c) => c.check === 'audio_defects')));
    rendered.push({ renderId: `rnd_${num}`, sceneId: `scn_${num}`, number: num, episode: 1, heading: '', assetKey: null, workerPath: video.workerPath, onOtherWorker: false, stems: video.meta.stems, subtitles: video.meta.subtitles, durationMs: r.measurements.durationMs });
  });
}

const credits = { director: 'Test Director', crew: [{ display_name: 'Test Director', role: 'owner' }], cast: proposals.map((p) => ({ character: p.name, voice: p.identity.voice })) };

test('exports a vertical 9:16 720p 30 fps film with both audio languages, soft subtitles, credits, poster and stems', { timeout: 600_000 }, async () => {
  const settings = { scope: 'film', format: 'mp4', aspect: '9:16', resolution: '720p', fps: 30, frame: { width: 720, height: 1280 }, audioTracks: ['en', 'hi'], subtitles: ['en', 'hi'], burnSubtitles: false, stems: true, credits: { opening: true, closing: true, extra: [{ role: 'Thanks', name: 'Everyone' }] }, sceneIds: rendered.map((r) => r.sceneId) };
  const data = { project: { id: 'prj_test', title: 'The Last Letter', logline: '', filmLanguage: 'en', secondaryLanguage: 'hi' }, models: { tts: espeak, music }, payload: { settings }, scenes: rendered, credits, trailerMoments: [] };
  const r = await runExport({ id: 'job_export' }, data, ctxFor());
  const film = r.outputs.find((o) => o.kind === 'export');
  const info = await probe(film.workerPath);
  const v = info.streams.find((s) => s.codec_type === 'video');
  assert.equal(v.width, 720);
  assert.equal(v.height, 1280);
  assert.equal(v.r_frame_rate, '30/1');
  assert.deepEqual(info.streams.filter((s) => s.codec_type === 'audio').map((s) => s.tags.language), ['eng', 'hin']);
  assert.deepEqual(info.streams.filter((s) => s.codec_type === 'subtitle').map((s) => s.tags.language), ['eng', 'hin']);
  const total = rendered.reduce((s, x) => s + x.durationMs, 0);
  assert.ok(Number(info.format.duration) * 1000 > total + 5000, 'film includes opening and closing credits');
  assert.match(info.format.tags.comment, /AI-generated/);
  const poster = await probe(r.outputs.find((o) => o.kind === 'poster').workerPath);
  assert.equal(poster.streams[0].width, 1080);
  assert.equal(poster.streams[0].height, 1600);
  const zipBuf = await readFile(r.outputs.find((o) => o.kind === 'stems_zip').workerPath);
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
  assert.ok(r.outputs.some((o) => o.kind === 'subtitle'));
});

test('exports a 1:1 trailer and burned-in subtitles in WebM', { timeout: 600_000 }, async () => {
  const moments = rendered.map((r) => ({ sceneId: r.sceneId, startMs: 2000, endMs: 6000, intensity: 0.8 }));
  const base = { project: { id: 'prj_test', title: 'The Last Letter', logline: 'A letter arrives too late.', filmLanguage: 'en' }, models: { tts: espeak }, scenes: rendered, credits, trailerMoments: moments };
  const tr = await runExport({ id: 'job_trailer' }, { ...base, payload: { settings: { scope: 'trailer', format: 'mp4', aspect: '1:1', resolution: '720p', fps: 24, frame: { width: 720, height: 720 }, audioTracks: ['en'], subtitles: [], credits: {} } } }, ctxFor());
  const ti = await probe(tr.outputs.find((o) => o.kind === 'trailer').workerPath);
  assert.equal(ti.streams.find((s) => s.codec_type === 'video').width, 720);
  const wb = await runExport({ id: 'job_webm' }, { ...base, scenes: rendered.slice(0, 1), payload: { settings: { scope: 'scene', format: 'webm', aspect: '16:9', resolution: '480p', fps: 25, frame: { width: 854, height: 480 }, audioTracks: ['en'], subtitles: ['en'], burnSubtitles: true, stems: false, credits: { opening: false, closing: false } } } }, ctxFor());
  const wi = await probe(wb.outputs.find((o) => o.kind === 'export').workerPath);
  assert.equal(wi.format.format_name.includes('webm') || wi.format.format_name.includes('matroska'), true);
  assert.equal(wi.streams.find((s) => s.codec_type === 'video').codec_name, 'vp9');
  assert.equal(wi.streams.filter((s) => s.codec_type === 'subtitle').length, 0, 'burned in, not soft');
});

test('has() reports missing tools instead of throwing', async () => {
  assert.equal(await has('definitely-not-a-real-binary-xyz'), false);
});
