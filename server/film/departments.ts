/**
 * Pre-production departments (rules layer). Each function reads the shared production data
 * model and returns that department's plan for one scene:
 *   Assistant Director  -> breakdown(), schedule()
 *   Production Designer -> design()
 *   Costume Designer    -> costumePlan()
 *   Cinematographer     -> shotList()
 *   Music & Sound       -> soundPlan()
 *   Storyboard artist   -> storyboard()
 *   Film Editor         -> editPlan()
 * The Acting Director lives in performance.ts, Casting in casting.ts.
 */
import { estimateBeatMs } from './fountain.ts';
import type { SceneContinuity } from './continuity.ts';
import type {
  AudioCue, Breakdown, CameraMove, CharacterIdentity, Costume, CostumePlan, DesignPlan, EditDecision, EditPlan, LocationDesign,
  ParsedScene, PerformancePlan, Shot, ShotSize, SoundPlan, StoryboardPanel,
} from './types.ts';

// ---------------- Assistant Director ----------------

export function breakdown(scene: ParsedScene, cont: SceneContinuity, plan?: PerformancePlan): Breakdown {
  const props = new Set<string>(cont.envIn.props.filter((p) => p.present).map((p) => p.prop));
  for (const b of scene.beats) for (const a of b.annotations ?? []) if (a.type === 'prop') props.add(a.prop);
  const sfx = new Set<string>();
  const text = scene.beats.map((b) => b.text).join(' ');
  for (const [re, name] of SFX_WORDS) if (re.test(text)) sfx.add(name);
  const background = /\b(crowd|people|passers-by|customers|students|guests|commuters|officers)\b/i.exec(text)?.[1];
  const est = plan?.durationMs ?? scene.beats.reduce((t, b) => t + estimateBeatMs(b), 0);
  const words = scene.beats.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);
  const req: string[] = [];
  if (scene.flashback) req.push('Flashback treatment: desaturated grade, softer contrast');
  if (scene.interior === 'EXT' && /NIGHT/.test(cont.envIn.timeOfDay)) req.push('Night exterior lighting setup');
  if (cont.envIn.weather !== 'clear') req.push(`Weather effect: ${cont.envIn.weather}`);
  if (background) req.push(`Background characters: ${background}`);
  for (const [c, v] of Object.entries(cont.costumes)) if (v.change) req.push(`Costume change for ${c}: ${v.costume}`);
  return {
    scene: scene.number,
    heading: scene.heading,
    summary: scene.synopsis ?? summarize(scene),
    pageEighths: Math.max(1, Math.round((words / 220) * 8)),
    estDurationMs: est,
    characters: scene.speakers.length ? [...scene.characters] : scene.characters,
    backgroundCharacters: background ? [background] : [],
    location: scene.location,
    timeOfDay: cont.envIn.timeOfDay,
    weather: cont.envIn.weather,
    props: [...props],
    costumes: Object.entries(cont.costumes).map(([character, v]) => ({ character, costume: v.costume, change: v.change })),
    sfx: [...sfx],
    requirements: req,
  };
}

function summarize(scene: ParsedScene): string {
  const first = scene.beats.find((b) => b.kind === 'action')?.text ?? '';
  const lines = scene.beats.filter((b) => b.kind === 'dialogue').length;
  return `${first.slice(0, 160)}${first.length > 160 ? '…' : ''}${lines ? ` (${lines} lines of dialogue)` : ''}`.trim();
}

const SFX_WORDS: [RegExp, string][] = [
  [/\b(door|knock)/i, 'door'], [/\b(rain|drizzle|downpour)/i, 'rain'], [/\b(thunder|storm)/i, 'thunder'], [/\b(wind|breeze)/i, 'wind'],
  [/\b(car|cab|traffic|horn|engine|bus|bike)/i, 'traffic'], [/\b(walks|footsteps|runs|paces|steps)/i, 'footsteps'], [/\b(phone|rings)/i, 'phone'],
  [/\b(crowd|market|people)/i, 'crowd'], [/\b(glass|shatter|breaks)/i, 'impact'], [/\b(gun|shot|fires)/i, 'gunshot'], [/\b(river|water|waves|sea)/i, 'water'],
  [/\b(birds|dawn|morning)/i, 'birds'], [/\b(clock|ticking)/i, 'clock'], [/\b(slam|slams|bang)/i, 'impact'],
];

export interface ScheduleItem { scene: number; order: number; status: string; location: string; characters: string[]; reason: string }

/** Generation order: group by location and cast to reuse references, locked/approved first, keep story order inside a group. */
export function schedule(scenes: { number: number; location: string; characters: string[]; status: string }[]): { order: ScheduleItem[]; missing: number[] } {
  const groups = new Map<string, typeof scenes>();
  for (const s of scenes) {
    const k = s.location;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  const order: ScheduleItem[] = [];
  let i = 1;
  for (const [loc, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
    for (const s of list.sort((a, b) => a.number - b.number))
      order.push({ scene: s.number, order: i++, status: s.status, location: loc, characters: s.characters, reason: list.length > 1 ? `Grouped with ${list.length - 1} other scene(s) at ${loc} to reuse the set and lighting references.` : 'Single scene at this location.' });
  }
  const nums = scenes.map((s) => s.number).sort((a, b) => a - b);
  const missing: number[] = [];
  for (let n = 1; n <= (nums[nums.length - 1] ?? 0); n++) if (!nums.includes(n)) missing.push(n);
  return { order, missing };
}

// ---------------- Production Designer ----------------

const LOCATION_KINDS: [RegExp, LocationDesign['kind'], string[], string[]][] = [
  [/APARTMENT|HOUSE|HOME|ROOM|BEDROOM|KITCHEN|FLAT/, 'room', ['#5b4636', '#c9a66b', '#efe6d8'], ['table', 'chairs', 'window', 'wall calendar', 'ceiling fan']],
  [/OFFICE|STATION|BANK|HOSPITAL|SCHOOL|COLLEGE|COURT/, 'building', ['#4a5759', '#b0c4b1', '#dedbd2'], ['desk', 'files', 'tube light', 'notice board']],
  [/STREET|ROAD|MARKET|LANE|CITY|HIGHWAY|SQUARE/, 'exterior', ['#2b2d42', '#8d99ae', '#ef233c'], ['shop signs', 'street lamp', 'parked scooters']],
  [/RIVER|BEACH|FIELD|FOREST|PARK|GARDEN|VILLAGE|MOUNTAIN/, 'exterior', ['#344e41', '#a3b18a', '#dad7cd'], ['trees', 'path', 'bench']],
  [/CAR|CAB|TAXI|BUS|TRAIN|AUTO|TRUCK/, 'vehicle', ['#22223b', '#4a4e69', '#c9ada7'], ['seats', 'dashboard', 'rear-view mirror']],
];

export function designLocation(location: string, interior: boolean, era: string, existing?: LocationDesign): LocationDesign {
  if (existing) return existing; // approved/locked designs are reused verbatim
  const m = LOCATION_KINDS.find(([re]) => re.test(location));
  return {
    kind: m?.[1] ?? 'other',
    interior,
    description: `${location.toLowerCase()} (${era})`,
    palette: m?.[2] ?? ['#3d405b', '#81b29a', '#f4f1de'],
    setDressing: m?.[3] ?? ['period-appropriate dressing'],
    standingProps: (m?.[3] ?? []).slice(0, 2),
  };
}

export function design(scene: ParsedScene, cont: SceneContinuity, era: string, existing?: LocationDesign): DesignPlan {
  return { location: scene.location, design: designLocation(scene.location, scene.interior !== 'EXT', era, existing), envIn: cont.envIn, envOut: cont.envOut };
}

// ---------------- Costume Designer ----------------

export function costumePlan(cont: SceneContinuity): CostumePlan {
  return { assignments: Object.entries(cont.costumes).map(([character, v]) => ({ character, costume: v.costume, change: v.change, reason: v.reason })) };
}

// ---------------- Cinematographer ----------------

export function shotList(scene: ParsedScene, perf: PerformancePlan, cont: SceneContinuity): Shot[] {
  const shots: Shot[] = [];
  const night = /NIGHT|EVENING|DUSK/.test(cont.envIn.timeOfDay);
  const mood = (i: number) => (i >= 0.75 ? 'high tension' : i >= 0.5 ? 'charged' : i <= 0.25 ? 'quiet' : 'naturalistic');
  const light = (i: number): Shot['lighting'] => ({
    key: cont.envIn.lighting,
    mood: mood(i) + (scene.flashback ? ', flashback haze' : ''),
    colorTemp: night ? 3200 : scene.interior === 'EXT' ? 5600 : 4300,
    contrast: i >= 0.7 || night ? 'high' : i <= 0.3 ? 'low' : 'medium',
  });
  // 180-degree rule: the first two speakers keep their screen sides for the whole scene.
  const sides = new Map<string, 'left' | 'right'>();
  // Who is on screen: a voice-only narrator has no performance and is never framed.
  const onScreen = scene.characters.filter((c) => perf.beats.some((b) => b.characters.some((x) => x.character === c)));
  scene.speakers.filter((c) => onScreen.includes(c)).slice(0, 2).forEach((c, i) => sides.set(c, i === 0 ? 'left' : 'right'));
  const sideOf = (c?: string) => (c ? sides.get(c) ?? 'center' : 'center');
  const push = (s: Omit<Shot, 'idx'>) => shots.push({ idx: shots.length, ...s });

  // Establishing shot.
  const firstMs = perf.beats[0]?.endMs ?? 3000;
  push({
    beatFrom: 0, beatTo: 0, size: scene.interior === 'EXT' ? 'EWS' : 'WS', angle: scene.interior === 'EXT' ? 'high' : 'eye', move: scene.interior === 'EXT' ? 'crane' : 'dolly_in',
    lensMm: 24, depthOfField: 'deep', subject: onScreen, side: 'center', composition: 'establish geography; rule of thirds, horizon on upper third',
    lighting: light(0.3), durationMs: Math.min(Math.max(2500, firstMs), 5000), purpose: 'Establish location, time of day and who is present',
  });

  let lastSpeaker: string | undefined;
  for (const pb of perf.beats) {
    const peak = Math.max(0, ...pb.characters.map((c) => c.intensity));
    const dur = Math.max(800, pb.endMs - pb.startMs + pb.pauseBeforeMs);
    if (pb.beat === 0 && shots.length === 1 && !pb.speaker) continue; // covered by establishing shot
    // A voice-only speaker (a narrator) is not on screen, so the beat is covered like an action beat.
    const sp = pb.speaker ? pb.characters.find((c) => c.character === pb.speaker) : undefined;
    if (pb.speaker && sp) {
      const size: ShotSize = sp.intensity >= 0.85 ? 'CU' : sp.intensity >= 0.6 ? 'MCU' : pb.addressee && scene.speakers.length >= 2 ? 'OTS' : 'MS';
      const move: CameraMove = sp.intensity >= 0.75 ? 'push_in' : sp.emotion === 'nervous' || sp.emotion === 'terrified' ? 'handheld' : 'static';
      push({
        beatFrom: pb.beat, beatTo: pb.beat, size, angle: sp.emotion === 'determined' || sp.emotion === 'furious' ? 'low' : sp.emotion === 'ashamed' || sp.emotion === 'afraid' ? 'high' : 'eye', move,
        lensMm: size === 'CU' ? 85 : size === 'MCU' ? 65 : size === 'OTS' ? 50 : 35, depthOfField: size === 'CU' || size === 'MCU' ? 'shallow' : 'medium',
        subject: size === 'OTS' && pb.addressee ? [pb.speaker, pb.addressee] : [pb.speaker], focus: pb.speaker, side: sideOf(pb.speaker),
        composition: size === 'OTS' ? `over ${pb.addressee}'s shoulder onto ${pb.speaker}, eyeline toward frame ${sideOf(pb.speaker) === 'left' ? 'right' : 'left'}` : `${pb.speaker} on ${sideOf(pb.speaker)} third, looking room into frame`,
        lighting: light(sp.intensity), durationMs: dur, purpose: `${pb.speaker} delivers line (${sp.emotion})`,
      });
      // Reaction shot when a listener reacts strongly or a special reaction fires.
      const reactor = pb.characters.find((c) => c.role === 'listener' && (c.special === 'shock' || c.special === 'crying' || c.intensity >= 0.6) && c.character !== pb.speaker);
      if (reactor) {
        push({
          beatFrom: pb.beat, beatTo: pb.beat, size: 'MCU', angle: 'eye', move: 'static', lensMm: 65, depthOfField: 'shallow', subject: [reactor.character], focus: reactor.character,
          side: sideOf(reactor.character), composition: `reaction: ${reactor.character} ${reactor.special ?? reactor.emotion}`, lighting: light(reactor.intensity),
          durationMs: 900 + Math.round(reactor.intensity * 800), purpose: `Show ${reactor.character}'s reaction`,
        });
      }
      lastSpeaker = pb.speaker;
    } else {
      // Action beats: insert for prop events, wide for movement, two-shot otherwise.
      const beat = scene.beats.find((b) => b.idx === pb.beat);
      const propAnn = beat?.annotations?.find((a) => a.type === 'prop');
      const moving = /\b(walks|runs|enters|exits|crosses|paces|rushes)\b/i.test(beat?.text ?? '');
      if (propAnn && propAnn.type === 'prop') {
        push({ beatFrom: pb.beat, beatTo: pb.beat, size: 'INSERT', angle: 'high', move: 'static', lensMm: 100, depthOfField: 'shallow', subject: [], focus: `object:${propAnn.prop}`, side: 'center', composition: `insert on the ${propAnn.prop}`, lighting: light(peak), durationMs: Math.min(dur, 2500), purpose: `Continuity: ${propAnn.prop} ${propAnn.change}` });
      } else if (pb.pauseBeforeMs && lastSpeaker) {
        push({ beatFrom: pb.beat, beatTo: pb.beat, size: 'TWO', angle: 'eye', move: 'static', lensMm: 35, depthOfField: 'medium', subject: onScreen.slice(0, 3), side: 'center', composition: 'hold on the silence; both faces readable', lighting: light(peak), durationMs: Math.max(dur, pb.pauseBeforeMs), purpose: 'Emotional pause' });
      } else {
        push({
          beatFrom: pb.beat, beatTo: pb.beat, size: moving ? 'WS' : 'TWO', angle: 'eye', move: moving ? 'track' : 'static', lensMm: moving ? 28 : 35, depthOfField: moving ? 'deep' : 'medium',
          subject: beat?.mentions?.length ? beat.mentions : onScreen, side: 'center', composition: moving ? 'track with movement, lead room ahead' : 'balanced two-shot', lighting: light(peak), durationMs: dur, purpose: 'Action',
        });
      }
    }
  }
  return shots;
}

// ---------------- Music and Sound Director ----------------

const AMBIENCE: [RegExp, string, string][] = [
  [/rain|storm|downpour/, 'rain', 'steady rain'], [/wind/, 'wind', 'wind gusts'], [/STREET|ROAD|CITY|MARKET|HIGHWAY/, 'traffic', 'city traffic bed'],
  [/RIVER|BEACH|SEA/, 'water', 'water lapping'], [/FOREST|PARK|FIELD|VILLAGE|GARDEN/, 'birds', 'birdsong and leaves'], [/STATION|OFFICE|HOSPITAL|BANK/, 'roomtone_busy', 'busy room tone, distant chatter'],
];

export function soundPlan(scene: ParsedScene, perf: PerformancePlan, cont: SceneContinuity, opts: { act?: number; mood?: string } = {}): SoundPlan {
  const cues: AudioCue[] = [];
  const end = perf.durationMs + 2500; // establishing tail
  // Dialogue cues (rendered by TTS in the worker, timings from the performance controller).
  for (const b of perf.beats)
    if (b.speaker && b.line)
      cues.push({ track: 'dialogue', startMs: b.startMs, endMs: b.endMs, description: `${b.speaker}: ${b.line.slice(0, 60)}`, gen: 'tts', params: { character: b.speaker, beat: b.beat }, gainDb: 0, syncBeat: b.beat, licence: 'generated' });

  // Ambience from weather and location.
  const env = `${cont.envIn.weather} ${scene.location}`;
  const amb = AMBIENCE.find(([re]) => re.test(env) || re.test(env.toUpperCase()));
  cues.push({ track: 'ambience', startMs: 0, endMs: end, description: amb?.[2] ?? (scene.interior === 'EXT' ? 'open air' : 'quiet room tone'), gen: amb?.[1] ?? (scene.interior === 'EXT' ? 'air' : 'roomtone'), params: { intensity: cont.envIn.weather === 'clear' ? 0.4 : 0.7 }, gainDb: -22, licence: 'generated' });
  if (/rain|storm/.test(cont.envIn.weather) && scene.interior === 'EXT') cues.push({ track: 'ambience', startMs: 0, endMs: end, description: 'distant thunder', gen: 'thunder', params: { count: 2 }, gainDb: -18, licence: 'generated' });

  // Foley/SFX synced to action beats.
  for (const b of perf.beats) {
    const beat = scene.beats.find((x) => x.idx === b.beat);
    if (!beat || beat.kind !== 'action') continue;
    for (const [re, gen] of SFX_WORDS) {
      if (!re.test(beat.text) || gen === 'rain' || gen === 'wind' || gen === 'traffic' || gen === 'crowd' || gen === 'birds' || gen === 'water') continue;
      cues.push({ track: gen === 'footsteps' ? 'foley' : 'sfx', startMs: b.startMs + 200, endMs: Math.min(b.endMs, b.startMs + (gen === 'footsteps' ? 3000 : 1200)), description: `${gen} (${beat.text.slice(0, 40)})`, gen, params: { surface: scene.interior === 'EXT' ? 'street' : 'floor', rate: /runs|rushes/.test(beat.text) ? 3 : 1.8 }, gainDb: gen === 'gunshot' ? -6 : -14, syncBeat: b.beat, licence: 'generated' });
    }
  }
  if (/crowd|market|people/i.test(scene.beats.map((x) => x.text).join(' '))) cues.push({ track: 'ambience', startMs: 0, endMs: end, description: 'crowd walla (no intelligible words)', gen: 'crowd', params: { density: 0.6 }, gainDb: -24, licence: 'generated' });

  // Score: key/tempo from the scene's emotional colour; swells on peaks.
  const intensities = perf.beats.flatMap((b) => b.characters.map((c) => ({ e: c.emotion, i: c.intensity })));
  const avg = intensities.length ? intensities.reduce((s, x) => s + x.i, 0) / intensities.length : 0.3;
  const negative = intensities.filter((x) => ['sad', 'grief', 'angry', 'furious', 'afraid', 'terrified', 'shocked', 'nervous'].includes(x.e)).length > intensities.length / 2;
  const tense = intensities.some((x) => ['furious', 'terrified', 'shocked', 'angry'].includes(x.e) && x.i > 0.6);
  cues.push({
    track: 'music', startMs: 0, endMs: end, description: `${tense ? 'tense pulse' : negative ? 'melancholy pad' : 'warm pad'} in ${negative ? 'minor' : 'major'} key${scene.flashback ? ', filtered for flashback' : ''}`,
    gen: tense ? 'pulse' : 'pad', params: { mode: negative ? 'minor' : 'major', root: negative ? 57 : 60, bpm: tense ? 96 : 68, intensity: Math.round(avg * 100) / 100, filtered: scene.flashback ? 1 : 0 },
    gainDb: -20, licence: 'generated',
  });
  return { cues, mix: { duckingDb: -10, dialogueTargetLufs: -23, masterLufs: -16, truePeakDb: -1.5 } };
}

// ---------------- Storyboard (procedural SVG frames) ----------------

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const SIZE_SCALE: Record<ShotSize, number> = { EWS: 0.35, WS: 0.55, MS: 0.9, OTS: 1.05, TWO: 0.75, MCU: 1.35, CU: 1.9, ECU: 2.6, INSERT: 1 };

export function storyboardFrame(shot: Shot, ids: Record<string, { identity: CharacterIdentity; costume?: Costume }>, design: LocationDesign, timeOfDay: string, w = 320, h = 180): string {
  const night = /NIGHT|EVENING|DUSK/.test(timeOfDay);
  const [c1, c2, c3] = design.palette;
  const sky = night ? '#0f1a2e' : design.interior ? c3 ?? '#ddd' : '#9cc9e8';
  const ground = c1 ?? '#555';
  const s = SIZE_SCALE[shot.size];
  let figs = '';
  const subjects = shot.subject.length ? shot.subject : [];
  if (shot.size === 'INSERT') {
    figs = `<rect x="${w * 0.35}" y="${h * 0.45}" width="${w * 0.3}" height="${h * 0.18}" rx="6" fill="${c2 ?? '#aa8'}" stroke="#222"/><text x="${w / 2}" y="${h * 0.58}" font-size="11" text-anchor="middle" fill="#111">${esc((shot.focus ?? '').replace('object:', ''))}</text>`;
  } else {
    subjects.slice(0, 4).forEach((name, i) => {
      const id = ids[name]?.identity;
      const cos = ids[name]?.costume;
      const n = subjects.length;
      const fromSide = shot.side === 'left' ? 0.33 : shot.side === 'right' ? 0.66 : 0.5;
      const x = n === 1 ? w * fromSide : shot.size === 'OTS' && i === 1 ? w * (fromSide > 0.5 ? 0.15 : 0.85) : w * ((i + 1) / (n + 1));
      const fg = shot.size === 'OTS' && i === 1; // shoulder in the foreground
      const sc = s * (fg ? 1.5 : 1);
      const headR = 14 * sc;
      const baseY = h * (shot.size === 'CU' || shot.size === 'MCU' ? 1.05 : 0.95);
      const bodyH = 70 * sc;
      const headY = baseY - bodyH - headR * 0.8;
      const skin = id?.skinTone ?? '#c68642';
      const hair = id?.hairColor ?? '#222';
      const top = cos?.primaryColor ?? '#567';
      figs += `<g opacity="${fg ? 0.85 : 1}"><rect x="${x - 22 * sc}" y="${baseY - bodyH}" width="${44 * sc}" height="${bodyH}" rx="${12 * sc}" fill="${top}"/>`
        + `<circle cx="${x}" cy="${headY}" r="${headR}" fill="${skin}"/>`
        + `<path d="M${x - headR} ${headY} a${headR} ${headR} 0 0 1 ${headR * 2} 0 q-${headR} -${headR * 0.5} -${headR * 2} 0z" fill="${hair}"/>`
        + (fg ? '' : `<text x="${x}" y="${Math.min(h - 4, baseY - bodyH - headR * 2 - 4) > 10 ? baseY - bodyH - headR * 2 - 4 : 12}" font-size="9" text-anchor="middle" fill="${night ? '#eee' : '#111'}">${esc(id?.displayName ?? name)}</text>`)
        + `</g>`;
    });
  }
  const move = shot.move !== 'static' ? `<text x="${w - 6}" y="14" font-size="9" text-anchor="end" fill="${night ? '#fc6' : '#b00'}">${esc(shot.move.replace('_', ' '))} ➜</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(`Shot ${shot.idx + 1}: ${shot.size} ${shot.purpose}`)}">`
    + `<rect width="${w}" height="${h}" fill="${sky}"/>`
    + `<rect y="${h * 0.68}" width="${w}" height="${h * 0.32}" fill="${ground}" opacity="0.85"/>`
    + (night && !design.interior ? `<circle cx="${w * 0.85}" cy="${h * 0.2}" r="10" fill="#f5f3ce"/>` : '')
    + figs + move
    + `<text x="6" y="14" font-size="10" font-weight="bold" fill="${night ? '#fff' : '#000'}">${shot.idx + 1} · ${shot.size} · ${shot.lensMm}mm</text>`
    + `</svg>`;
}

export function storyboard(shots: Shot[], ids: Record<string, { identity: CharacterIdentity; costume?: Costume }>, designPlan: DesignPlan): StoryboardPanel[] {
  return shots.map((s) => ({
    shot: s.idx,
    caption: `${s.size} ${s.angle !== 'eye' ? s.angle + ' angle ' : ''}${s.move !== 'static' ? '/ ' + s.move.replace('_', ' ') : ''}`.trim(),
    description: `${s.purpose}. ${s.composition}. Light: ${s.lighting.key}, ${s.lighting.mood}.`,
    svg: storyboardFrame(s, ids, designPlan.design, designPlan.envIn.timeOfDay),
  }));
}

// ---------------- Film Editor ----------------

export function editPlan(scene: ParsedScene, shots: Shot[], perf: PerformancePlan, ctx: { prevScene?: ParsedScene; nextScene?: ParsedScene; actEnd?: boolean }): EditPlan {
  const peak = Math.max(0, ...perf.beats.flatMap((b) => b.characters.map((c) => c.intensity)));
  const pacing: EditPlan['pacing'] = peak >= 0.85 ? 'frantic' : peak >= 0.6 ? 'brisk' : peak <= 0.3 ? 'slow' : 'measured';
  const trim = pacing === 'frantic' ? 0.85 : pacing === 'brisk' ? 0.92 : pacing === 'slow' ? 1.1 : 1;
  let t = 0;
  const decisions: EditDecision[] = shots.map((s, i) => {
    // Dialogue shots are never trimmed (the line must play in full); the editor paces the coverage around them.
    const d = Math.round(s.durationMs * (s.size === 'INSERT' || s.purpose.startsWith('Show') || s.purpose.includes('delivers line') ? 1 : trim));
    let transition: EditDecision['transition'] = 'cut';
    let transitionMs = 0;
    let note = '';
    if (i === 0) {
      if (scene.flashback || ctx.prevScene?.flashback) { transition = 'dissolve'; transitionMs = 800; note = scene.flashback ? 'Dissolve into flashback' : 'Dissolve out of flashback'; }
      else if (ctx.prevScene && ctx.prevScene.location !== scene.location && /LATER|NEXT|DAYS/.test(scene.timeOfDay)) { transition = 'dissolve'; transitionMs = 600; note = 'Time jump'; }
      else if (!ctx.prevScene) { transition = 'fade_in'; transitionMs = 1000; note = 'Opening'; }
    }
    const dec: EditDecision = { shot: s.idx, inMs: t, outMs: t + d, transition, transitionMs, note: note || s.purpose };
    t += d;
    return dec;
  });
  if (ctx.actEnd && decisions.length) decisions.push({ shot: decisions[decisions.length - 1].shot, inMs: t, outMs: t + 1000, transition: 'fade_out', transitionMs: 1000, note: 'End of act' });
  // Alternates: tighter cut drops reaction shots; coverage cut favours wides.
  const tight = decisions.filter((d) => !shots[d.shot]?.purpose.startsWith('Show'));
  let tt = 0;
  const tightRe = tight.map((d) => { const len = d.outMs - d.inMs; const nd = { ...d, inMs: tt, outMs: tt + len }; tt += len; return nd; });
  return {
    decisions,
    durationMs: t + (ctx.actEnd ? 1000 : 0),
    pacing,
    alternates: [{ name: 'Tight cut', description: 'Drops reaction inserts for pace (use if the scene drags).', decisions: tightRe }],
  };
}
