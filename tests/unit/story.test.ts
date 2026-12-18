import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFountain } from '../../server/film/fountain.ts';
import { validateStory } from '../../server/film/story.ts';
import { SAMPLE } from './fixtures.ts';

test('parses title page, acts, scenes, cues, parentheticals and annotations', () => {
  const sp = parseFountain(SAMPLE);
  assert.equal(sp.title, 'The Last Letter');
  assert.equal(sp.scenes.length, 5);
  assert.deepEqual(sp.acts, [1, 2, 3]);
  const s1 = sp.scenes[0];
  assert.equal(s1.location, "RAVI'S APARTMENT");
  assert.equal(s1.timeOfDay, 'NIGHT');
  assert.equal(s1.interior, 'INT');
  assert.equal(s1.weather, 'rain');
  assert.deepEqual(s1.storylines, ['family']);
  assert.ok(s1.characters.includes('RAVI') && s1.characters.includes('PRIYA'));
  const d = s1.beats.find((b) => b.kind === 'dialogue' && b.character === 'RAVI')!;
  assert.equal(d.parenthetical, 'quietly');
  assert.equal(d.emotion, 'sad');
  assert.ok(s1.beats.some((b) => b.kind === 'pause'));
  assert.ok(sp.intros.find((i) => i.name === 'RAVI')?.description.includes('cab driver'));
  assert.ok(sp.characters.includes('INSPECTOR DAS'));
  const prop = s1.beats.flatMap((b) => b.annotations ?? []).find((a) => a.type === 'prop');
  assert.deepEqual(prop, { type: 'prop', prop: 'old letter', change: 'held', holder: 'RAVI' });
  assert.equal(sp.scenes[3].timeOfDay, 'CONTINUOUS');
});

test('validates a clean three-act story without critical issues', () => {
  const r = validateStory(parseFountain(SAMPLE), { format: 'series' });
  assert.equal(r.ok, true, JSON.stringify(r.issues, null, 1));
  assert.equal(r.structure.threeAct, true);
  assert.equal(r.structure.cliffhanger, true);
  assert.deepEqual(r.structure.foreshadowing, [{ key: 'locket', setup: 1, payoff: 5 }]);
  assert.ok(r.arcs.find((a) => a.character === 'RAVI')!.stages.length === 2);
  assert.equal(r.emotionalCurve.length, 5);
  // Ravi goes shocked -> furious across a CONTINUOUS cut: same valence family, not flagged as unexplained.
  assert.ok(!r.issues.some((i) => i.kind === 'unexplained_emotion_change'));
});

test('detects a dead character speaking, payoff without setup, time and prop breaks', () => {
  const bad = `# Act 1
INT. HOUSE - DAY

RAVI (40s) argues with PRIYA (20s).
[[PROP: gun exits]]

RAVI
(happily)
What a lovely day!
(furious)
Get out of my house!

EXT. ROAD - NIGHT

RAVI dies in the crash.

INT. CAR - CONTINUOUS

RAVI
I'm fine, really.
[[PAYOFF: secret twin]]

PRIYA
[[PROP: gun held by PRIYA]]
Drop it.
`;
  const r = validateStory(parseFountain(bad));
  const kinds = r.issues.map((i) => i.kind);
  assert.equal(r.ok, false);
  assert.ok(kinds.includes('dead_character_acts'), kinds.join());
  assert.ok(kinds.includes('payoff_without_setup'));
  assert.ok(kinds.includes('prop_continuity'));
  assert.ok(kinds.includes('unexplained_emotion_change'));
  assert.equal(r.issues[0].severity, 'critical');
});

test('time continuity: CONTINUOUS scene cannot switch from night to day', () => {
  const sp = parseFountain(`INT. BARN - DAY\n\nHay.\n\nEXT. FIELD - NIGHT - CONTINUOUS\n\nMore wind.\n`);
  const r = validateStory(sp);
  assert.ok(r.issues.some((i) => i.kind === 'time_continuity' && i.scene === 2));
});

test('empty screenplay is a critical issue', () => {
  const r = validateStory(parseFountain(''));
  assert.equal(r.ok, false);
});
