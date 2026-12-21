import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTION_MARKER, diffPlans, parsePlan, planToFountain, readAction, replySplitter, type FilmPlan } from '../../server/film/planner.ts';
import { parseFountain } from '../../server/film/fountain.ts';

// Same contract as extractJson in server/nvidia.ts (which needs the Workers runtime imports).
const extractJson = (t: string): { ok: true; value: unknown } | { ok: false } => {
  try { return { ok: true, value: JSON.parse(t.trim()) }; } catch { return { ok: false }; }
};

// Dummy plan for tests only (not AI output).
const RAW = {
  title: 'Paris Night (test)', concept: 'A woman walks through Paris at night.', genre: 'advertisement', durationSec: 999, aspectRatio: '16:9',
  visualStyle: 'golden light', characters: [{ name: 'Maya', description: 'late 20s, elegant' }], voiceover: { enabled: true, voice: 'warm' }, music: 'strings',
  scenes: [
    { number: 2, title: 'Bridge', durationSec: 10, setting: 'EXT', location: 'Pont Neuf', timeOfDay: 'NIGHT', weather: 'rain', props: [{ item: 'red umbrella', heldBy: 'Maya' }], description: 'Maya stops on the bridge.', cameraAngle: 'wide', cameraMovement: 'crane up', lighting: 'golden', characters: ['MAYA'], dialogue: [{ character: 'MAYA', line: 'Tonight is mine.' }], voiceover: '', soundEffects: ['river'], music: '' },
    { number: 1, title: 'Street', durationSec: 8, setting: 'EXT', location: 'Paris street', timeOfDay: 'NIGHT', description: 'Rain on cobblestones.', cameraAngle: 'low', cameraMovement: 'dolly', lighting: 'street lamps', characters: ['Maya'], dialogue: [], voiceover: 'Some nights stay with you.', soundEffects: ['footsteps'], music: 'soft piano' },
  ],
};

test('plans are validated, ordered, renumbered and their duration is the sum of scenes', () => {
  const p = parsePlan(RAW)!;
  assert.ok(p);
  assert.deepEqual(p.scenes.map((s) => s.title), ['Street', 'Bridge']);
  assert.deepEqual(p.scenes.map((s) => s.number), [1, 2]);
  assert.equal(p.durationSec, 18);
  assert.equal(parsePlan({ title: 'x', scenes: [] }), null, 'a plan needs scenes');
  assert.equal(parsePlan({ title: '', scenes: RAW.scenes }), null, 'a plan needs a title');
  assert.equal(parsePlan({ ...RAW, aspectRatio: '21:9' })!.aspectRatio, '16:9', 'unsupported aspect falls back to a supported one');
});

test('a plan becomes a screenplay the existing parser understands', () => {
  const p = parsePlan(RAW)!;
  const sp = parseFountain(planToFountain(p));
  assert.equal(sp.title, 'Paris Night (test)');
  assert.equal(sp.scenes.length, 2);
  assert.equal(sp.scenes[0].interior, 'EXT');
  assert.equal(sp.scenes[0].timeOfDay, 'NIGHT');
  assert.ok(sp.characters.includes('MAYA'));
  assert.ok(sp.characters.includes('NARRATOR'), 'voiceover becomes a narrator voice');
  assert.equal(sp.scenes[1].weather, 'rain', 'weather reaches the renderer');
  assert.equal(sp.scenes[0].weather, undefined);
  const lines = sp.scenes[1].beats.filter((b) => b.kind === 'dialogue');
  assert.equal(lines[0].character, 'MAYA');
  assert.equal(lines[0].text, 'Tonight is mine.');
});

test('edits report exactly which scenes changed', () => {
  const a = parsePlan(RAW)!;
  const b: FilmPlan = { ...a, scenes: a.scenes.map((s) => (s.number === 2 ? { ...s, lighting: 'dark' } : s)) };
  assert.deepEqual(diffPlans(a, b), { film: [], scenesChanged: [2], scenesAdded: [], scenesRemoved: [] });
  const v: FilmPlan = { ...a, aspectRatio: '9:16' };
  assert.deepEqual(diffPlans(a, v).film, ['aspectRatio']);
  const added: FilmPlan = { ...a, scenes: [...a.scenes, { ...a.scenes[0], number: 3, title: 'New' }] };
  assert.deepEqual(diffPlans(a, added).scenesAdded, [3]);
});

test('the reply streams without the action marker, even when the marker is split across chunks', () => {
  const s = replySplitter();
  const full = `Here is your plan.\n${ACTION_MARKER}\n{"action":"none"}`;
  let shown = '';
  for (const part of full.match(/[\s\S]{1,3}/g)!) shown += s.push(part);
  const end = s.finish();
  shown += end.tail;
  assert.equal(shown.trim(), 'Here is your plan.');
  assert.ok(!shown.includes('<<<'));
  assert.equal(end.actionText.trim(), '{"action":"none"}');
});

test('invalid actions are rejected; a full new plan over an existing one becomes a proposal', () => {
  const p = parsePlan(RAW)!;
  assert.equal(readAction('{"action":"create_plan","plan":{"title":""}}', null, extractJson).ok, false);
  assert.equal(readAction('not json', null, extractJson).ok, false);
  const created = readAction(JSON.stringify({ action: 'create_plan', plan: RAW }), null, extractJson);
  assert.ok(created.ok && created.action.action === 'create_plan');
  const over = readAction(JSON.stringify({ action: 'create_plan', plan: { ...RAW, title: 'Other' } }), p, extractJson);
  assert.ok(over.ok && over.action.action === 'edit_plan', 'never silently replaces an existing plan');
  assert.ok(readAction('', p, extractJson).ok);
});

test('a voiceover narrator is heard but not drawn on screen', async () => {
  const { planPerformance } = await import('../../server/film/performance.ts');
  const p = parsePlan(RAW)!;
  const sp = parseFountain(planToFountain(p));
  const scene = sp.scenes[0]; // has NARRATOR (V.O.)
  assert.ok(scene.speakers.includes('NARRATOR'));
  const perf = planPerformance({ scene, identities: {} });
  const onScreen = new Set(perf.beats.flatMap((b) => b.characters.map((c) => c.character)));
  assert.ok(!onScreen.has('NARRATOR'), 'narrator is not a figure in the frame');
  assert.ok(onScreen.has('MAYA'));
  assert.ok(perf.beats.some((b) => b.speaker === 'NARRATOR' && b.line), 'narration is still spoken');
  // The cinematographer covers narration without framing the narrator (this used to throw).
  const { shotList } = await import('../../server/film/departments.ts');
  const shots = shotList(scene, perf, { envIn: { timeOfDay: 'NIGHT', lighting: '' } } as never);
  assert.ok(shots.length > 0);
  assert.ok(shots.every((s) => !s.subject.includes('NARRATOR')), 'no shot is framed on the narrator');
});
