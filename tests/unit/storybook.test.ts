import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain JS worker module
import { describeCharacter, moveExpr, shotPrompt } from '../../worker/storybook.mjs';

// Dummy data for tests only.
const cast = {
  TUSKER: { identity: { displayName: 'Tusker', faceDescription: 'a small grey baby elephant with big floppy ears and a red scarf', hairstyle: 'short side-parted', visualTraits: [] }, costume: { top: 'blue shirt', bottom: 'jeans' } },
  MAYA: { identity: { displayName: 'Maya', faceDescription: 'a young woman in her late 20s with a warm smile', hairstyle: 'long braid', visualTraits: [] }, costume: { top: 'yellow raincoat', bottom: 'black trousers' } },
};

test('animals keep their own look; people get their hair and costume', () => {
  const t = describeCharacter('TUSKER', cast.TUSKER);
  assert.match(t, /baby elephant/);
  assert.doesNotMatch(t, /shirt|side-parted/, 'an elephant is not dressed in the default costume');
  const m = describeCharacter('MAYA', cast.MAYA);
  assert.match(m, /long braid hair/);
  assert.match(m, /yellow raincoat/);
});

test('a shot prompt names the framing, who is in it, what happens, where and when', () => {
  const pkg = {
    performance: { beats: [{ beat: 0, characters: [{ character: 'TUSKER', emotion: 'afraid', intensity: 0.5 }], speaker: undefined }, { beat: 1, characters: [{ character: 'TUSKER', emotion: 'afraid', intensity: 0.5 }], speaker: 'NARRATOR', line: 'Once upon a time' }] },
    design: { envIn: { location: 'JUNGLE', timeOfDay: 'DAY', weather: 'rain', props: [] }, design: { description: 'dense green jungle with giant leaves', interior: false } },
  };
  const scene = { parsed: { location: 'JUNGLE', interior: 'EXT', beats: [{ idx: 0, kind: 'action', text: 'Tusker wanders between the giant leaves, lost.' }, { idx: 1, kind: 'dialogue', character: 'NARRATOR', text: 'Once upon a time' }] } };
  const shot = { idx: 0, size: 'WS', angle: 'high', move: 'crane', subject: ['TUSKER', 'NARRATOR'], beatFrom: 0, beatTo: 1, lighting: { key: 'soft daylight', mood: 'quiet' } };
  const p = shotPrompt({ shot, pkg, scene, cast });
  assert.match(p, /^wide shot, high angle/);
  assert.match(p, /baby elephant/);
  assert.match(p, /wanders between the giant leaves/);
  assert.match(p, /Tusker looks afraid/);
  assert.match(p, /JUNGLE, dense green jungle/);
  assert.match(p, /day, rain/);
  assert.doesNotMatch(p, /NARRATOR/, 'the narrator is heard, never painted');
});

test('camera moves become zoom and pan expressions', () => {
  assert.match(moveExpr('push_in', 48).z, /^1\+0\.16/);
  assert.match(moveExpr('dolly_out', 48).z, /^1\.16-/);
  assert.match(moveExpr('track', 48, 1).x, /iw-iw\/zoom/);
  assert.match(moveExpr('static', 48).z, /^1\.03/);
});
