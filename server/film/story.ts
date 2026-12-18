/**
 * Story Intelligence: deterministic screenplay validation run before any video generation.
 *
 * Finds contradictions (dead characters acting, time/continuity breaks), unexplained
 * character changes (emotion jumps, costume changes without cause), missing setups and
 * payoffs, structural problems (three-act balance, missing climax/resolution, missing
 * cliffhanger for series), dialogue logic problems, and builds arcs and an emotional curve.
 * An optional AI review (server/film/ai.ts) adds issues tagged source = "ai".
 */
import type { Emotion, ParsedScreenplay, Severity, StoryIssue, StoryReport } from './types.ts';

const VALENCE: Record<Emotion, number> = {
  neutral: 0, happy: 0.6, joyful: 0.9, sad: -0.5, grief: -0.9, angry: -0.6, furious: -0.9, afraid: -0.6, terrified: -0.9,
  surprised: 0.1, shocked: -0.3, disgusted: -0.6, nervous: -0.3, calm: 0.2, tender: 0.6, determined: 0.3, confused: -0.1,
  amused: 0.6, ashamed: -0.5, hopeful: 0.5,
};

const DEATH_RE = /\b(dies|is killed|was killed|lies dead|is dead|falls dead|breathes (his|her|their) last|is shot dead|passes away)\b/i;
const EXPLAIN_RE = /\b(because|realis|realiz|learns|discovers|reads|hears|sees|news|reveal|finds out|remember|letter|call|message|suddenly|turns|after)\b/i;

export interface ValidateOptions {
  format?: 'film' | 'series';
  isFinale?: boolean;
  knownCharacters?: { name: string; storyStatus?: string }[]; // statuses carried from earlier episodes
}

export function validateStory(sp: ParsedScreenplay, opts: ValidateOptions = {}): StoryReport {
  const issues: StoryIssue[] = [];
  const add = (severity: Severity, kind: string, message: string, scene?: number) => issues.push({ severity, kind, message, scene, source: 'rules' });

  if (sp.scenes.length === 0) {
    add('critical', 'empty', 'The screenplay has no scenes. Add at least one scene heading such as "INT. KITCHEN - DAY".');
    return emptyReport(issues);
  }

  // ---------- Character status (dead characters acting) ----------
  const status = new Map<string, { status: string; scene: number }>();
  for (const k of opts.knownCharacters ?? []) if (k.storyStatus && k.storyStatus !== 'alive') status.set(k.name, { status: k.storyStatus, scene: 0 });

  for (const s of sp.scenes) {
    for (const b of s.beats) {
      if (!s.flashback) {
        // Acting while dead: a dead character speaks or performs an action (not when merely mentioned as a body).
        const actors = b.kind === 'dialogue' && b.character ? [b.character] : [];
        if (b.kind === 'action' && b.mentions) {
          for (const n of b.mentions) {
            const re = new RegExp(`${n}\\s+(walks|runs|says|stands|sits|enters|smiles|laughs|looks|turns|grabs|opens|picks)`);
            if (re.test(b.text)) actors.push(n);
          }
        }
        for (const a of actors) {
          const st = status.get(a);
          if (st && /dead|deceased|killed/.test(st.status) && b.extension !== 'V.O.')
            add('critical', 'dead_character_acts', `${a} is marked ${st.status} (scene ${st.scene || 'earlier episode'}) but ${b.kind === 'dialogue' ? 'speaks' : 'acts'} in scene ${s.number} outside a flashback.`, s.number);
        }
      }
      for (const a of b.annotations ?? []) if (a.type === 'status' && !s.flashback) status.set(a.character, { status: a.status, scene: s.number });
      if (b.kind === 'action' && b.mentions && DEATH_RE.test(b.text) && !s.flashback) {
        // "RAVI dies" -> the character immediately before the verb.
        for (const n of b.mentions) if (new RegExp(`${n}[^.]{0,30}${DEATH_RE.source}`, 'i').test(b.text)) status.set(n, { status: 'dead', scene: s.number });
      }
    }
  }

  // ---------- Time continuity ----------
  for (let i = 1; i < sp.scenes.length; i++) {
    const a = sp.scenes[i - 1];
    const b = sp.scenes[i];
    if (/CONTINUOUS|SAME TIME|MOMENTS LATER/.test(b.timeOfDay)) {
      // Effective light of the previous scene (walk back through earlier CONTINUOUS scenes).
      const prevTime = sp.scenes.slice(0, i).reverse().map((x) => x.timeOfDay).find((t) => lightOf(t) !== 'unknown') ?? a.timeOfDay;
      const lightA = lightOf(prevTime);
      const lightB = lightOf(b.timeOfDay);
      if (lightA !== 'unknown' && lightB !== 'unknown' && lightA !== lightB)
        add('major', 'time_continuity', `Scene ${b.number} is ${b.timeOfDay} but continues straight from ${prevTime}; the light cannot change in a continuous cut.`, b.number);
      if (a.weather && b.weather && a.weather !== b.weather && !/LATER/.test(b.timeOfDay))
        add('minor', 'weather_continuity', `Weather changes from ${a.weather} to ${b.weather} between continuous scenes ${a.number} and ${b.number}.`, b.number);
    }
    if (a.heading === b.heading && !/LATER|CONTINUOUS/.test(b.timeOfDay))
      add('info', 'duplicate_heading', `Scenes ${a.number} and ${b.number} have the same heading; consider merging them or marking LATER.`, b.number);
  }

  // ---------- Empty / thin scenes, dialogue logic ----------
  const nameSet = new Set(sp.characters);
  for (const s of sp.scenes) {
    if (s.beats.filter((b) => b.kind !== 'note').length === 0) add('major', 'empty_scene', `Scene ${s.number} (${s.heading}) has no action or dialogue.`, s.number);
    if (s.characters.length === 0 && s.beats.some((b) => b.kind === 'action')) add('info', 'no_characters', `Scene ${s.number} has no named characters (establishing or atmosphere scene).`, s.number);
    for (const b of s.beats) {
      if (b.kind !== 'dialogue') continue;
      if (!b.text) add('minor', 'empty_dialogue', `${b.character} has a cue with no dialogue in scene ${s.number}.`, s.number);
      // Addressing a character who is not in the scene: "PRIYA, ..." / "..., Priya?"
      for (const n of nameSet) {
        if (n === b.character || s.characters.includes(n)) continue;
        const titled = n.charAt(0) + n.slice(1).toLowerCase();
        if (new RegExp(`(^|[.!?]\\s+)${titled},|,\\s*${titled}[.!?]`).test(b.text) && !/phone|call|letter|message/i.test(s.beats.map((x) => x.text).join(' ')) && b.extension !== 'V.O.' && b.extension !== 'O.S.')
          add('minor', 'absent_addressee', `${b.character} addresses ${n} in scene ${s.number}, but ${n} is not in the scene (no phone call, letter or O.S. cue).`, s.number);
      }
    }
  }

  // ---------- Emotional changes ----------
  const arcsMap = new Map<string, { stages: { scene: number; stage: string }[]; emotionPath: { scene: number; emotion: Emotion }[] }>();
  const arc = (n: string) => {
    if (!arcsMap.has(n)) arcsMap.set(n, { stages: [], emotionPath: [] });
    return arcsMap.get(n)!;
  };
  for (const s of sp.scenes) {
    const last = new Map<string, { emotion: Emotion; beat: number }>();
    for (const b of s.beats) {
      for (const a of b.annotations ?? []) if (a.type === 'arc') arc(a.character).stages.push({ scene: s.number, stage: a.stage });
      if (b.kind !== 'dialogue' || !b.character || !b.emotion) continue;
      const prev = last.get(b.character);
      if (prev) {
        const swing = Math.abs(VALENCE[b.emotion] - VALENCE[prev.emotion]);
        const between = s.beats.slice(prev.beat + 1, b.idx);
        const explained = between.some((x) => x.kind === 'action' || x.kind === 'pause' || (x.kind === 'dialogue' && x.character !== b.character && EXPLAIN_RE.test(x.text))) || EXPLAIN_RE.test(b.text);
        if (swing >= 1.2 && !explained)
          add('minor', 'unexplained_emotion_change', `${b.character} jumps from ${prev.emotion} to ${b.emotion} in scene ${s.number} with nothing in between to motivate it.`, s.number);
      }
      last.set(b.character, { emotion: b.emotion, beat: b.idx });
      const path = arc(b.character).emotionPath;
      if (!path.length || path[path.length - 1].scene !== s.number) path.push({ scene: s.number, emotion: b.emotion });
      else path[path.length - 1].emotion = b.emotion;
    }
  }

  // ---------- Costume changes ----------
  const costumeOf = new Map<string, { costume: string; scene: number; day: number }>();
  let day = 1;
  for (let i = 0; i < sp.scenes.length; i++) {
    const s = sp.scenes[i];
    if (i > 0 && isNewDay(sp.scenes[i - 1].timeOfDay, s.timeOfDay)) day++;
    for (const b of s.beats)
      for (const a of b.annotations ?? []) {
        if (a.type !== 'costume') continue;
        const prev = costumeOf.get(a.character);
        if (prev && prev.day === day && prev.costume !== a.costume && /CONTINUOUS|SAME|MOMENTS/.test(s.timeOfDay))
          add('major', 'costume_continuity', `${a.character} changes from "${prev.costume}" to "${a.costume}" in continuous scene ${s.number} without a scene break.`, s.number);
        costumeOf.set(a.character, { costume: a.costume, scene: s.number, day });
      }
  }

  // ---------- Props across consecutive scenes ----------
  const held = new Map<string, { holder?: string; scene: number; present: boolean }>();
  for (const s of sp.scenes) {
    for (const b of s.beats)
      for (const a of b.annotations ?? []) {
        if (a.type !== 'prop') continue;
        const prev = held.get(a.prop);
        if ((a.change === 'held' || a.change === 'given' || a.change === 'dropped') && prev && !prev.present && !s.flashback)
          add('major', 'prop_continuity', `The ${a.prop} is used in scene ${s.number} but it left the story in scene ${prev.scene} and never re-entered.`, s.number);
        if (a.change === 'broken' && !prev) add('minor', 'prop_setup', `The ${a.prop} breaks in scene ${s.number} but was never introduced.`, s.number);
        held.set(a.prop, { holder: a.change === 'held' || a.change === 'given' ? a.holder : a.change === 'dropped' ? undefined : prev?.holder, scene: s.number, present: a.change !== 'exits' });
      }
  }
  for (const [prop, st] of held)
    if (st.holder && !sp.scenes.find((x) => x.number === st.scene)?.characters.includes(st.holder))
      add('minor', 'prop_holder_absent', `The ${prop} is held by ${st.holder} in scene ${st.scene}, but ${st.holder} is not in that scene.`, st.scene);

  // ---------- Setups and payoffs ----------
  const fs = new Map<string, { setup?: number; payoff?: number }>();
  let twists = 0;
  let cliffhanger = false;
  for (const s of sp.scenes)
    for (const b of s.beats)
      for (const a of b.annotations ?? []) {
        if (a.type === 'foreshadow') fs.set(a.key, { ...fs.get(a.key), setup: fs.get(a.key)?.setup ?? s.number });
        if (a.type === 'payoff') {
          const e = fs.get(a.key);
          if (!e?.setup) add('major', 'payoff_without_setup', `Payoff "${a.key}" in scene ${s.number} has no earlier [[FORESHADOW: ${a.key}]] setup. The audience will not have seen it coming.`, s.number);
          fs.set(a.key, { ...e, payoff: s.number });
        }
        if (a.type === 'twist') {
          twists++;
          if (s.number <= 1) add('minor', 'early_twist', `A twist in scene ${s.number} has nothing established to overturn yet.`, s.number);
        }
        if (a.type === 'cliffhanger') cliffhanger = true;
      }
  for (const [key, e] of fs) if (e.setup && !e.payoff) add(opts.format === 'series' && !opts.isFinale ? 'info' : 'major', 'setup_without_payoff', `Foreshadowing "${key}" (scene ${e.setup}) never pays off${opts.format === 'series' && !opts.isFinale ? ' in this episode' : ''}.`, e.setup);

  // ---------- Structure ----------
  const total = sp.scenes.length;
  const actCounts = new Map<number, number>();
  for (const s of sp.scenes) if (s.act) actCounts.set(s.act, (actCounts.get(s.act) ?? 0) + 1);
  const acts = [...actCounts.entries()].sort((a, b) => a[0] - b[0]).map(([act, n]) => ({ act, scenes: n, share: n / total }));
  const threeAct = acts.length >= 3;
  if (acts.length === 0) add('info', 'no_acts', 'No act markers found. Add "# Act 1", "# Act 2", "# Act 3" sections to enable structure checks.');
  else if (acts.length < 3) add('minor', 'act_structure', `Only ${acts.length} act(s) marked; a three-act structure needs setup, confrontation and resolution.`);
  else {
    const a1 = acts[0].share;
    const a2 = acts.slice(1, -1).reduce((x, y) => x + y.share, 0);
    const a3 = acts[acts.length - 1].share;
    if (a1 > 0.4) add('minor', 'act_balance', `Act 1 is ${Math.round(a1 * 100)}% of scenes; the setup may drag (typical 20-30%).`);
    if (a2 < 0.3) add('minor', 'act_balance', `The middle act is only ${Math.round(a2 * 100)}% of scenes; conflict may feel rushed (typical ~50%).`);
    if (a3 < 0.1) add('minor', 'act_balance', `The final act is ${Math.round(a3 * 100)}% of scenes; the resolution may feel abrupt.`);
  }

  // Emotional curve per scene
  const curve = sp.scenes.map((s) => {
    const emos = s.beats.filter((b) => b.emotion).map((b) => ({ e: b.emotion!, i: b.intensity ?? 0.4 }));
    const intensity = emos.length ? emos.reduce((x, y) => x + y.i, 0) / emos.length : 0.2;
    const counts = new Map<Emotion, number>();
    emos.forEach((x) => counts.set(x.e, (counts.get(x.e) ?? 0) + x.i));
    const dominant = ([...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'neutral') as Emotion;
    return { scene: s.number, intensity: Math.round(intensity * 100) / 100, dominant };
  });
  if (total >= 6) {
    const peak = curve.reduce((m, c) => (c.intensity > m.intensity ? c : m), curve[0]);
    if (peak.scene <= Math.ceil(total * 0.25)) add('minor', 'climax_position', `The most intense scene is scene ${peak.scene}, early in the story; the climax usually comes in the last third.`, peak.scene);
  }

  if (opts.format === 'series' && !opts.isFinale && !cliffhanger)
    add('info', 'no_cliffhanger', 'This episode does not end on a marked cliffhanger ([[CLIFFHANGER]]). Series episodes usually leave a question open.');
  if (opts.isFinale) {
    for (const [key, e] of fs) if (e.setup && !e.payoff) add('major', 'finale_open_thread', `Season finale leaves "${key}" unresolved.`, e.setup);
  }

  // Characters with an intro but who never appear again, or speak without ever being introduced in a big cast.
  for (const intro of sp.intros) {
    const appearances = sp.scenes.filter((s) => s.characters.includes(intro.name)).length;
    if (appearances === 0) add('info', 'unused_character', `${intro.name} is introduced but never appears in a scene.`);
  }

  const storylines = [...new Set(sp.scenes.flatMap((s) => s.storylines))];
  const arcs = [...arcsMap.entries()].map(([character, v]) => ({ character, ...v }));
  for (const a of arcs) {
    if (a.stages.length === 1) add('info', 'arc_incomplete', `${a.character}'s arc has a single stage ("${a.stages[0].stage}"); add the change it leads to.`, a.stages[0].scene);
  }

  issues.sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || (a.scene ?? 0) - (b.scene ?? 0));
  return {
    ok: !issues.some((i) => i.severity === 'critical'),
    issues,
    structure: {
      acts,
      threeAct,
      storylines,
      flashbacks: sp.scenes.filter((s) => s.flashback).length,
      twists,
      foreshadowing: [...fs.entries()].map(([key, v]) => ({ key, ...v })),
      cliffhanger,
    },
    arcs,
    emotionalCurve: curve,
  };
}

export function sevRank(s: Severity) {
  return { critical: 0, major: 1, minor: 2, info: 3 }[s];
}

export function lightOf(t: string): 'day' | 'night' | 'unknown' {
  if (/NIGHT|MIDNIGHT|DUSK|EVENING|SUNSET/.test(t)) return 'night';
  if (/DAY|MORNING|AFTERNOON|NOON|DAWN|SUNRISE/.test(t)) return 'day';
  return 'unknown';
}

export function isNewDay(prev: string, next: string): boolean {
  if (/CONTINUOUS|SAME|LATER|MOMENTS/.test(next)) return false;
  const p = lightOf(prev);
  const n = lightOf(next);
  return p === 'night' && n === 'day' ? true : /NEXT DAY|NEXT MORNING|DAYS LATER|WEEKS LATER|YEARS LATER/.test(next);
}

function emptyReport(issues: StoryIssue[]): StoryReport {
  return { ok: false, issues, structure: { acts: [], threeAct: false, storylines: [], flashbacks: 0, twists: 0, foreshadowing: [], cliffhanger: false }, arcs: [], emotionalCurve: [] };
}
