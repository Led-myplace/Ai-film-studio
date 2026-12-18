/**
 * Continuity engine: tracks environment, prop, costume and character state scene by scene
 * and reports breaks across scenes and episodes.
 *
 * Rules:
 *  - A prop present at the end of a scene stays present at the same location in the next
 *    scene there, unless the script moves it ([[PROP: x exits]], held by someone who leaves).
 *  - A prop held by a character travels with that character.
 *  - Costume holds within a story day unless [[COSTUME: ...]] changes it.
 *  - Lighting follows time of day; weather persists across continuous scenes.
 *  - Character story status (injured, dead) persists until the script changes it.
 */
import { isNewDay, lightOf } from './story.ts';
import type { EnvironmentState, ParsedScene, PropState, Severity } from './types.ts';

export interface ContinuityIssue {
  severity: Severity;
  kind: 'prop' | 'costume' | 'environment' | 'character' | 'lighting' | 'weather' | 'identity';
  scene: number;
  message: string;
}

export interface SceneContinuity {
  scene: number;
  storyDay: number;
  envIn: EnvironmentState;
  envOut: EnvironmentState;
  costumes: Record<string, { costume: string; change: boolean; reason: string }>;
  carried: Record<string, string[]>; // character -> props carried out of the scene
  statuses: Record<string, string>;
}

export interface ContinuityInput {
  scenes: ParsedScene[];
  defaultCostumes: Record<string, string>; // character -> default costume name
  standingProps?: Record<string, string[]>; // location -> props always there
  initialStatuses?: Record<string, string>;
  lockedCostumes?: Record<string, string>; // character -> locked costume name (never changed silently)
}

export function lightingFor(timeOfDay: string, interior: boolean): string {
  const t = timeOfDay.toUpperCase();
  if (/DAWN|SUNRISE/.test(t)) return interior ? 'cool window light, warm practicals' : 'low golden-pink sun, long shadows';
  if (/MORNING/.test(t)) return interior ? 'soft daylight through windows' : 'bright, clean morning sun';
  if (/NOON|AFTERNOON|DAY/.test(t)) return interior ? 'even daylight fill, motivated window key' : 'hard overhead sun';
  if (/DUSK|SUNSET|EVENING/.test(t)) return interior ? 'warm practical lamps, blue window fill' : 'golden hour backlight';
  if (/NIGHT|MIDNIGHT/.test(t)) return interior ? 'low-key practical lamps, deep shadows' : 'sodium street lights, moonlit blue fill';
  return 'motivated natural light';
}

export function trackContinuity(input: ContinuityInput): { scenes: SceneContinuity[]; issues: ContinuityIssue[] } {
  const issues: ContinuityIssue[] = [];
  const out: SceneContinuity[] = [];
  const locationProps = new Map<string, Map<string, PropState>>(); // location -> props left there
  const carried = new Map<string, Set<string>>(); // character -> props
  const costume = new Map<string, { name: string; day: number }>();
  const statuses = new Map<string, string>(Object.entries(input.initialStatuses ?? {}));
  let day = 1;
  let prevWeather = 'clear';
  let prev: ParsedScene | undefined;
  let lastLight = '';

  for (const s of input.scenes) {
    const continuous = /CONTINUOUS|SAME TIME|MOMENTS LATER/.test(s.timeOfDay);
    if (prev && !s.flashback && isNewDay(prev.timeOfDay, s.timeOfDay)) day++;
    const effectiveTime = continuous && lightOf(s.timeOfDay) === 'unknown' ? lastLight || s.timeOfDay : s.timeOfDay;
    const weather = s.weather ?? (continuous ? prevWeather : s.interior === 'INT' ? prevWeather : 'clear');
    if (continuous && s.weather && prev && s.weather !== prevWeather)
      issues.push({ severity: 'minor', kind: 'weather', scene: s.number, message: `Weather changes from ${prevWeather} to ${s.weather} in a continuous scene.` });

    // Environment in: props left at this location + standing set props + props carried in by present characters.
    const atLoc = new Map(locationProps.get(s.location) ?? new Map<string, PropState>());
    for (const p of input.standingProps?.[s.location] ?? []) if (!atLoc.has(p)) atLoc.set(p, { prop: p, present: true, condition: 'intact' });
    for (const c of s.characters) for (const p of carried.get(c) ?? []) atLoc.set(p, { prop: p, present: true, holder: c, condition: atLoc.get(p)?.condition ?? 'intact' });
    const envIn: EnvironmentState = { location: s.location, timeOfDay: effectiveTime, weather, lighting: lightingFor(effectiveTime, s.interior !== 'EXT'), storyDay: day, props: [...atLoc.values()].map((p) => ({ ...p })) };

    // Costumes for this scene.
    const sceneCostumes: SceneContinuity['costumes'] = {};
    const sceneCostumeAnn = new Map<string, string>();
    for (const b of s.beats) for (const a of b.annotations ?? []) if (a.type === 'costume') sceneCostumeAnn.set(a.character, a.costume);
    for (const c of s.characters) {
      const prevC = costume.get(c);
      const locked = input.lockedCostumes?.[c];
      let name = prevC && prevC.day === day ? prevC.name : input.defaultCostumes[c] ?? 'Main costume';
      let change = false;
      let reason = prevC && prevC.day === day ? 'same story day: costume held' : prevC ? `new story day (day ${day})` : 'first appearance';
      const ann = sceneCostumeAnn.get(c);
      if (ann && ann !== name) {
        if (locked && ann !== locked) {
          issues.push({ severity: 'major', kind: 'costume', scene: s.number, message: `Script changes ${c}'s costume to "${ann}", but costume "${locked}" is locked. The locked costume is kept until you unlock it.` });
          name = locked;
        } else {
          if (continuous && prevC && prevC.day === day) issues.push({ severity: 'major', kind: 'costume', scene: s.number, message: `${c} changes costume to "${ann}" in a continuous scene.` });
          name = ann;
          change = true;
          reason = 'script costume change';
        }
      } else if (locked) name = locked;
      if (prevC && prevC.name !== name && !change && prevC.day === day) change = true;
      sceneCostumes[c] = { costume: name, change, reason };
      costume.set(c, { name, day });
    }

    // Walk beats: apply prop events and status changes.
    for (const b of s.beats) {
      for (const a of b.annotations ?? []) {
        if (a.type === 'status') statuses.set(a.character, a.status);
        if (a.type !== 'prop') continue;
        const cur = atLoc.get(a.prop);
        // A prop being used must be present (or arrive now).
        if ((a.change === 'held' || a.change === 'given' || a.change === 'dropped' || a.change === 'broken') && cur && !cur.present && !s.flashback)
          issues.push({ severity: 'major', kind: 'prop', scene: s.number, message: `The ${a.prop} is used in scene ${s.number} but it was removed earlier and never brought back.` });
        if (a.change === 'given' && cur?.holder && a.holder && !s.characters.includes(cur.holder))
          issues.push({ severity: 'minor', kind: 'prop', scene: s.number, message: `The ${a.prop} is handed over but its holder ${cur.holder} is not in the scene.` });
        if (a.holder && !s.characters.includes(a.holder))
          issues.push({ severity: 'minor', kind: 'prop', scene: s.number, message: `The ${a.prop} is held by ${a.holder}, who is not in scene ${s.number}.` });
        const prevHolder = cur?.holder;
        if (prevHolder) carried.get(prevHolder)?.delete(a.prop);
        const next: PropState = { prop: a.prop, present: a.change !== 'exits', holder: a.change === 'held' || a.change === 'given' ? a.holder : undefined, condition: a.change === 'broken' ? 'broken' : cur?.condition ?? 'intact' };
        if (cur?.condition === 'broken' && next.condition !== 'broken' && !s.flashback)
          issues.push({ severity: 'major', kind: 'prop', scene: s.number, message: `The ${a.prop} was broken earlier but appears intact in scene ${s.number}.` });
        atLoc.set(a.prop, next);
        if (next.holder) {
          if (!carried.has(next.holder)) carried.set(next.holder, new Set());
          carried.get(next.holder)!.add(a.prop);
        }
      }
    }

    // Character status: dead/missing characters must not appear (outside flashbacks).
    for (const c of s.characters) {
      const st = statuses.get(c);
      if (st && /dead|deceased|missing/.test(st) && !s.flashback && s.speakers.includes(c) && !s.beats.some((b) => b.annotations?.some((a) => a.type === 'status' && a.character === c)))
        issues.push({ severity: 'critical', kind: 'character', scene: s.number, message: `${c} is ${st} but appears and speaks in scene ${s.number} outside a flashback.` });
    }

    // Props held by characters leave with them; others stay at the location.
    const leftHere = new Map<string, PropState>();
    for (const [k, p] of atLoc) if (!p.holder || !s.characters.includes(p.holder)) leftHere.set(k, { ...p, holder: undefined });
    locationProps.set(s.location, leftHere);

    const envOut: EnvironmentState = { ...envIn, props: [...atLoc.values()].map((p) => ({ ...p })) };
    const carriedOut: Record<string, string[]> = {};
    for (const c of s.characters) carriedOut[c] = [...(carried.get(c) ?? [])];
    out.push({ scene: s.number, storyDay: day, envIn, envOut, costumes: sceneCostumes, carried: carriedOut, statuses: Object.fromEntries(statuses) });

    if (!s.flashback) {
      prevWeather = weather;
      if (lightOf(effectiveTime) !== 'unknown') lastLight = effectiveTime;
      prev = s;
    }
  }
  return { scenes: out, issues };
}

/** Compares a character's identity across versions: approved fields must not change silently. */
export const IDENTITY_FIELDS = ['gender', 'ageAppearance', 'heightCm', 'body', 'skinTone', 'hairColor', 'hairstyle', 'faceReference', 'faceDescription', 'voice'] as const;

export function identityDrift(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const changed: string[] = [];
  for (const f of IDENTITY_FIELDS) if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) changed.push(f);
  return changed;
}
