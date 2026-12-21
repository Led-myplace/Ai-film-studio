import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFountain } from '../../server/film/fountain.ts';
import { proposeCast } from '../../server/film/casting.ts';
import { planProduction, canTransition, type CastMember } from '../../server/film/director.ts';
import { planPerformance, emotionJumps } from '../../server/film/performance.ts';
import { trackContinuity } from '../../server/film/continuity.ts';
import { schedule } from '../../server/film/departments.ts';
import { runQc } from '../../server/film/qc.ts';
import { can, frameSize, selectModel, tierOf, capabilitiesOf, modelEligible, parseAspect } from '../../server/film/policy.ts';
import type { RenderMeasurements } from '../../server/film/types.ts';
import { SAMPLE } from './fixtures.ts';

const sp = parseFountain(SAMPLE);
function castOf() {
  const { proposals } = proposeCast(sp, [], { language: 'en', era: 'contemporary' });
  const cast: Record<string, CastMember> = {};
  for (const p of proposals) cast[p.name] = { identity: p.identity, costumes: [p.costume], locked: false };
  return { cast, proposals };
}

test('casting builds identity records with distinct voices and inferred traits', () => {
  const { proposals } = castOf();
  const ravi = proposals.find((p) => p.name === 'RAVI')!;
  const priya = proposals.find((p) => p.name === 'PRIYA')!;
  assert.equal(ravi.identity.ageAppearance, '30s');
  assert.equal(priya.identity.gender, 'female');
  assert.equal(ravi.identity.roleType, 'lead');
  assert.notEqual(ravi.identity.voice.voice, priya.identity.voice.voice);
  assert.ok(priya.identity.relationships.some((r) => r.with === 'RAVI' && r.kind === 'sister'));
  const das = proposals.find((p) => p.name === 'INSPECTOR DAS')!;
  assert.match(das.costume.top, /police/);
  assert.equal(das.identity.ageAppearance, '50s');
});

test('casting never replaces existing (locked) characters and reports conflicts', () => {
  const { proposals } = castOf();
  const ravi = proposals.find((p) => p.name === 'RAVI')!;
  const r = proposeCast(sp, [{ name: 'RAVI', identity: { ...ravi.identity, ageAppearance: '60s' }, locked: true, status: 'approved' }], { language: 'en', era: 'contemporary' });
  assert.ok(r.reused.includes('RAVI'));
  assert.ok(!r.proposals.some((p) => p.name === 'RAVI'));
  assert.equal(r.conflicts.length, 1);
});

test('performance controller: speaker, listeners, gaze, blinks, no random emotion flips', () => {
  const { cast } = castOf();
  const scene = sp.scenes[2]; // police station interrogation
  const ids = Object.fromEntries(scene.characters.map((c) => [c, cast[c]?.identity]));
  const plan = planPerformance({ scene, identities: ids });
  const das = plan.beats.find((b) => b.speaker === 'INSPECTOR DAS')!;
  const speaker = das.characters.find((c) => c.role === 'speaker')!;
  assert.equal(speaker.character, 'INSPECTOR DAS');
  assert.equal(speaker.gazeTarget, 'RAVI');
  assert.ok(speaker.vocal && speaker.vocal.volume > 1, 'angry line is louder');
  const listener = das.characters.find((c) => c.character === 'RAVI')!;
  assert.equal(listener.role, 'listener');
  assert.equal(listener.gazeTarget, 'INSPECTOR DAS');
  const shockBeat = plan.beats.find((b) => b.speaker === 'RAVI' && b.line === 'What?')!;
  assert.equal(shockBeat.characters.find((c) => c.character === 'RAVI')!.special, 'shock');
  assert.ok(plan.beats.every((b, i) => i === 0 || b.startMs >= plan.beats[i - 1].endMs), 'timeline is ordered');
  assert.deepEqual(emotionJumps(plan), []);
  // Different characters show different emotional responses.
  const emotions = new Set(das.characters.map((c) => c.emotion));
  assert.ok(emotions.size >= 2);
});

test('continuity tracks props carried by characters and flags broken continuity', () => {
  const s = parseFountain(`INT. ROOM - DAY\n\nRAVI holds a cup.\n[[PROP: cup held by RAVI]]\n\nEXT. GARDEN - DAY\n\nRAVI walks.\n\nINT. ROOM - DAY\n\nRAVI sits.\n[[PROP: cup exits]]\n\nINT. ROOM - LATER\n\nRAVI drinks.\n[[PROP: cup held by RAVI]]\n`);
  const r = trackContinuity({ scenes: s.scenes, defaultCostumes: { RAVI: 'Main costume' } });
  assert.ok(r.scenes[1].envIn.props.some((p) => p.prop === 'cup' && p.holder === 'RAVI'), 'cup travels with Ravi into the garden');
  assert.ok(r.issues.some((i) => i.kind === 'prop' && i.scene === 4), JSON.stringify(r.issues));
  assert.equal(r.scenes[0].costumes.RAVI.costume, 'Main costume');
});

test('locked costume is never silently replaced by a script change', () => {
  const s = parseFountain(`INT. ROOM - DAY\n\nPRIYA (20s) waits.\n[[COSTUME: PRIYA red saree]]\n`);
  const r = trackContinuity({ scenes: s.scenes, defaultCostumes: { PRIYA: 'Main costume' }, lockedCostumes: { PRIYA: 'Main costume' } });
  assert.equal(r.scenes[0].costumes.PRIYA.costume, 'Main costume');
  assert.ok(r.issues.some((i) => i.kind === 'costume'));
});

test('director produces a full pre-production pack per scene and keeps locked plans', () => {
  const { cast } = castOf();
  const plan = planProduction({ screenplay: sp, cast, locations: {}, era: 'contemporary' });
  assert.equal(Object.keys(plan.scenes).length, 5);
  const p1 = plan.scenes[1];
  assert.ok(p1.camera.shots.length >= 4);
  assert.equal(p1.camera.shots[0].purpose.startsWith('Establish'), true);
  assert.ok(p1.storyboard.panels.every((x) => x.svg.startsWith('<svg')));
  assert.ok(p1.sound.cues.some((c) => c.track === 'ambience' && c.gen === 'rain'));
  assert.ok(p1.sound.cues.some((c) => c.track === 'dialogue'));
  assert.ok(p1.sound.cues.some((c) => c.track === 'music'));
  assert.ok(p1.breakdown.props.includes('old letter'));
  assert.equal(p1.edit.decisions[0].transition, 'fade_in');
  // 180-degree rule: each speaker keeps one side across the scene.
  const sides = new Map<string, Set<string>>();
  for (const s of p1.camera.shots) if (s.focus && !s.focus.startsWith('object:')) { if (!sides.has(s.focus)) sides.set(s.focus, new Set()); sides.get(s.focus)!.add(s.side); }
  for (const [, v] of sides) assert.equal(v.size, 1);
  // Locked plan is preserved.
  const lockedCam = { shots: [{ ...p1.camera.shots[0], purpose: 'LOCKED' }] };
  const again = planProduction({ screenplay: sp, cast, locations: {}, era: 'contemporary', lockedPlans: { 1: { camera: lockedCam } } });
  assert.equal(again.scenes[1].camera.shots[0].purpose, 'LOCKED');
  assert.ok(again.departmentsRun.some((d) => d.scene === 1 && d.department === 'camera' && d.kept));
});

test('scene state machine and schedule', () => {
  assert.ok(canTransition('preproduced', 'storyboard_approved'));
  assert.ok(!canTransition('draft', 'rendering'));
  assert.ok(!canTransition('locked', 'queued'));
  const s = schedule([{ number: 1, location: 'A', characters: [], status: 'draft' }, { number: 2, location: 'B', characters: [], status: 'draft' }, { number: 4, location: 'A', characters: [], status: 'draft' }]);
  assert.deepEqual(s.order.map((x) => x.scene), [1, 4, 2]);
  assert.deepEqual(s.missing, [3]);
});

const baseMeasure = (over: Partial<RenderMeasurements> = {}): RenderMeasurements => ({
  durationMs: 0, width: 1280, height: 720, fps: 24, videoStreams: 1, audioStreams: 1, subtitleStreams: 1, blackSegments: [], frozenSegments: [],
  integratedLufs: -16.2, truePeakDb: -2, clippedSamples: 0, dialogueLines: [], renderer: 'animatic-cpu', modelsUsed: [], ...over,
});

test('QC never passes checks that did not run, and fails on real defects', () => {
  const { cast } = castOf();
  const plan = planProduction({ screenplay: sp, cast, locations: {}, era: 'contemporary' });
  const pkg = plan.scenes[1];
  const none = runQc({ pkg, m: null, sceneNumber: 1, continuity: [], storyIssues: [], expectedLanguages: 1, identityLocked: {} });
  assert.equal(none.overall, 'incomplete');
  assert.equal(none.checks.find((c) => c.check === 'lip_sync')!.status, 'not_run');

  const lines = pkg.performance.beats.filter((b) => b.speaker).map((b) => ({ beat: b.beat, character: b.speaker!, startMs: b.startMs, endMs: b.endMs, ttsEngine: 'espeak', voice: 'en+m3', synthesized: true }));
  const good = runQc({ pkg, m: baseMeasure({ durationMs: pkg.edit.durationMs, dialogueLines: lines }), sceneNumber: 1, continuity: [], storyIssues: [], expectedLanguages: 1, identityLocked: {} });
  assert.equal(good.checks.find((c) => c.check === 'audio_defects')!.status, 'pass');
  assert.equal(good.checks.find((c) => c.check === 'voice_consistency')!.status, 'pass');
  assert.equal(good.overall, 'incomplete', 'lip-sync/identity not verified => not a pass');

  const bad = runQc({ pkg, m: baseMeasure({ durationMs: pkg.edit.durationMs, blackSegments: [{ startMs: 0, endMs: 3000 }], truePeakDb: 0.5, clippedSamples: 40, dialogueLines: lines.slice(1) }), sceneNumber: 1, continuity: [{ severity: 'major', kind: 'prop', scene: 1, message: 'cup vanished' }], storyIssues: [], expectedLanguages: 2, identityLocked: {} });
  assert.equal(bad.overall, 'fail');
  assert.ok(bad.counts.major >= 4);
  assert.ok(bad.regenerate.some((r) => r.check === 'visual_defects'));
  assert.equal(bad.checks.find((c) => c.check === 'prop_continuity')!.status, 'fail');
  assert.equal(bad.checks.find((c) => c.check === 'dialogue_accuracy')!.status, 'fail');

  const asr = runQc({ pkg, m: baseMeasure({ durationMs: pkg.edit.durationMs, dialogueLines: lines, transcript: lines.map((l) => ({ beat: l.beat, text: 'completely different words here' })) }), sceneNumber: 1, continuity: [], storyIssues: [], expectedLanguages: 1, identityLocked: {} });
  assert.equal(asr.checks.find((c) => c.check === 'dialogue_accuracy')!.status, 'fail');
});

test('permissions matrix', () => {
  assert.ok(can('viewer', 'read'));
  assert.ok(!can('viewer', 'edit_story'));
  assert.ok(can('screenwriter', 'edit_story'));
  assert.ok(!can('screenwriter', 'render'));
  assert.ok(can('voice_editor', 'edit_voices'));
  assert.ok(!can('editor', 'manage_members'));
  assert.ok(!can(null, 'read'));
});

test('hardware tiers, capabilities and licence-gated model selection', () => {
  const cpu = { gpus: [], cpuModel: 'x', cpuCores: 8, ramGb: 16, diskFreeGb: 100, os: 'linux', tools: { ffmpeg: true, ffprobe: true, espeak: true } };
  const gpu = { ...cpu, gpus: [{ name: 'RTX 3060', vramGb: 12 }] };
  assert.equal(tierOf(cpu), 'T0');
  assert.equal(tierOf(gpu), 'T2');
  assert.ok(capabilitiesOf(cpu).includes('animatic'));
  assert.ok(!capabilitiesOf(cpu).includes('video:i2v'));
  // A GPU alone is not a video generator: the capability needs an installed runner.
  assert.ok(!capabilitiesOf(gpu).includes('video:i2v'));
  assert.ok(capabilitiesOf({ ...gpu, tools: { ...gpu.tools, videoRunner: true } }).includes('video:i2v'));
  assert.ok(!capabilitiesOf({ ...cpu, tools: { ...cpu.tools, videoRunner: true } }).includes('video:i2v'));
  const models = [
    { id: 'musicgen', name: 'MusicGen', task: 'music', enabled: true, commercial_use: 'no' as const, licence_verified: true, min_vram_gb: 8, min_ram_gb: 8, runs_on: 'worker' as const, fallback_id: 'synth' },
    { id: 'synth', name: 'Built-in synth', task: 'music', enabled: true, commercial_use: 'yes' as const, licence_verified: true, min_vram_gb: 0, min_ram_gb: 1, runs_on: 'worker' as const },
    { id: 'wan', name: 'Wan', task: 'video', enabled: true, commercial_use: 'yes' as const, licence_verified: false, min_vram_gb: 12, min_ram_gb: 16, runs_on: 'worker' as const },
  ];
  assert.equal(selectModel(models, 'music', { commercial: true, hw: gpu }).model?.id, 'synth');
  assert.equal(selectModel(models, 'music', { commercial: false, hw: gpu }).model?.id, 'musicgen');
  assert.equal(selectModel(models, 'video', { commercial: false, hw: gpu }).model, null);
  assert.match(modelEligible({ ...models[2], licence_verified: true }, { commercial: false, hw: cpu }).reason, /GPU memory/);
});

test('export frame sizes for standard and custom aspect ratios', () => {
  assert.deepEqual(frameSize('16:9', '1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(frameSize('9:16', '1080p'), { width: 1080, height: 1920 });
  assert.deepEqual(frameSize('1:1', '720p'), { width: 720, height: 720 });
  assert.deepEqual(frameSize('4:3', '720p'), { width: 960, height: 720 });
  assert.deepEqual(frameSize('2.39:1', '1080p'), { width: 2582, height: 1080 });
  assert.throws(() => parseAspect('10:1'));
});
