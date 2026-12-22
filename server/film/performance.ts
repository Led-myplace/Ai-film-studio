/**
 * AI Acting Director + scene-level performance controller.
 *
 * Produces one synchronized timeline per scene: for every beat, the speaker's delivery and
 * every other character's reaction (gaze, brows, eyes, mouth, head, shoulders, hands, body,
 * breathing, blink rate, special reactions such as crying, laughter, shock, nervous tics),
 * plus pauses and vocal direction for the dubbing engine. Render workers animate from this
 * plan, so dialogue, facial animation, gestures and voice stay in sync.
 *
 * Emotional continuity: each character's emotion moves smoothly. A listener only changes
 * emotion when the conversation gives a reason (what was said, an action, a reveal), and
 * no one changes emotion at random.
 */
import { estimateBeatMs } from './fountain.ts';
import type { ActingStyle, CharacterIdentity, CharacterPerformance, Emotion, ParsedScene, PerformanceBeat, PerformancePlan } from './types.ts';

const EXPRESSIONS: Record<Emotion, { brows: string; eyes: string; mouth: string }> = {
  neutral: { brows: 'relaxed', eyes: 'open, soft focus', mouth: 'relaxed, closed' },
  calm: { brows: 'relaxed', eyes: 'steady', mouth: 'soft' },
  happy: { brows: 'slightly raised', eyes: 'crinkled (Duchenne)', mouth: 'smile' },
  joyful: { brows: 'raised', eyes: 'bright, crinkled', mouth: 'wide open smile' },
  amused: { brows: 'one raised', eyes: 'narrowed, crinkled', mouth: 'half smile' },
  tender: { brows: 'soft, inner raised', eyes: 'warm, slow blinks', mouth: 'gentle smile' },
  hopeful: { brows: 'inner raised', eyes: 'wide, bright', mouth: 'parted, slight smile' },
  sad: { brows: 'inner corners raised', eyes: 'lowered, glistening', mouth: 'corners down' },
  grief: { brows: 'knitted, inner raised', eyes: 'squeezed, tears', mouth: 'trembling, open' },
  angry: { brows: 'lowered, drawn together', eyes: 'narrowed, hard stare', mouth: 'pressed lips' },
  furious: { brows: 'hard lowered', eyes: 'wide, glaring', mouth: 'bared teeth' },
  afraid: { brows: 'raised and drawn together', eyes: 'wide', mouth: 'stretched' },
  terrified: { brows: 'high, tense', eyes: 'very wide, darting', mouth: 'open, stretched' },
  surprised: { brows: 'high arch', eyes: 'wide', mouth: 'dropped jaw' },
  shocked: { brows: 'high, frozen', eyes: 'wide, fixed', mouth: 'open, jaw dropped' },
  disgusted: { brows: 'lowered', eyes: 'narrowed', mouth: 'upper lip raised' },
  nervous: { brows: 'slightly raised', eyes: 'darting, frequent blinks', mouth: 'lip bite / tight' },
  determined: { brows: 'level, firm', eyes: 'locked on target', mouth: 'set jaw' },
  confused: { brows: 'one lowered, one raised', eyes: 'squint', mouth: 'slightly open' },
  ashamed: { brows: 'inner raised', eyes: 'downcast, avoids contact', mouth: 'tight' },
};

const BODY_BY_EMOTION: Partial<Record<Emotion, { head: string; shoulders: string; hands: string }>> = {
  angry: { head: 'forward thrust', shoulders: 'squared, raised', hands: 'fists or sharp pointing' },
  furious: { head: 'forward, chin down', shoulders: 'tense, raised', hands: 'clenched fists, slams' },
  sad: { head: 'tilted down', shoulders: 'dropped, rounded', hands: 'loose, still' },
  grief: { head: 'bowed', shoulders: 'shaking', hands: 'covering face / clutching' },
  afraid: { head: 'pulled back', shoulders: 'hunched', hands: 'raised defensively' },
  terrified: { head: 'pulled back, darting', shoulders: 'hunched high', hands: 'trembling, raised' },
  nervous: { head: 'small quick turns', shoulders: 'tight', hands: 'fidgeting' },
  happy: { head: 'up, open', shoulders: 'relaxed, open', hands: 'open gestures' },
  joyful: { head: 'up, thrown back', shoulders: 'bouncing', hands: 'animated, open' },
  shocked: { head: 'jerks back', shoulders: 'frozen high', hands: 'freeze mid-gesture' },
  surprised: { head: 'jerks up', shoulders: 'lift', hands: 'pause' },
  determined: { head: 'level, still', shoulders: 'squared', hands: 'firm, deliberate' },
  tender: { head: 'tilted toward partner', shoulders: 'soft', hands: 'reaching, gentle touch' },
  ashamed: { head: 'turned away, down', shoulders: 'curled in', hands: 'clasped' },
};

/** How listeners tend to respond to the speaker's emotion (before personality adjustments). */
const REACTION: Record<Emotion, Emotion> = {
  neutral: 'neutral', calm: 'calm', happy: 'happy', joyful: 'happy', amused: 'amused', tender: 'tender', hopeful: 'hopeful',
  sad: 'sad', grief: 'sad', angry: 'nervous', furious: 'afraid', afraid: 'afraid', terrified: 'afraid', surprised: 'confused',
  shocked: 'surprised', disgusted: 'ashamed', nervous: 'confused', determined: 'calm', confused: 'confused', ashamed: 'tender',
};

const VALENCE: Record<Emotion, number> = {
  neutral: 0, happy: 0.6, joyful: 0.9, sad: -0.5, grief: -0.9, angry: -0.6, furious: -0.9, afraid: -0.6, terrified: -0.9,
  surprised: 0.1, shocked: -0.3, disgusted: -0.6, nervous: -0.3, calm: 0.2, tender: 0.6, determined: 0.3, confused: -0.1,
  amused: 0.6, ashamed: -0.5, hopeful: 0.5,
};

export const DEFAULT_ACTING: ActingStyle = { expressiveness: 0.5, gestureRate: 0.8, stillness: 0.55, blinkRate: 17, signatureGestures: [], nervousTics: [], speechPace: 150 };

export interface PerformanceInput {
  scene: ParsedScene;
  identities: Record<string, Pick<CharacterIdentity, 'acting' | 'relationships' | 'personality'> | undefined>;
  /** Emotional state each character ends the previous scene with (carried across scenes). */
  carryIn?: Record<string, Emotion>;
  /** Posture from the scene's action lines: sitting, standing ... */
}

function blinkFor(base: number, e: Emotion): number {
  const mult: Partial<Record<Emotion, number>> = { nervous: 1.8, afraid: 1.6, terrified: 2, angry: 0.7, furious: 0.6, shocked: 0.3, determined: 0.7, sad: 1.1, grief: 1.3, tender: 0.9 };
  return Math.round(base * (mult[e] ?? 1));
}

function breathingFor(e: Emotion, intensity: number): CharacterPerformance['breathing'] {
  if (e === 'grief' && intensity > 0.6) return 'sobbing';
  if (e === 'shocked' || e === 'surprised') return 'held';
  if (['furious', 'terrified', 'afraid', 'joyful', 'angry'].includes(e) && intensity > 0.5) return 'fast';
  if (['calm', 'tender', 'sad'].includes(e)) return 'slow';
  return 'normal';
}

function specialFor(e: Emotion, intensity: number, text: string): CharacterPerformance['special'] {
  if (/\b(sob|cries|crying|tears|weep)/i.test(text) || (e === 'grief' && intensity >= 0.8)) return 'crying';
  if (/\b(laugh|giggl|chuckl)/i.test(text) || (e === 'amused' && intensity >= 0.6) || (e === 'joyful' && intensity >= 0.85)) return 'laughing';
  if (e === 'shocked' || (e === 'surprised' && intensity >= 0.7)) return 'shock';
  if (e === 'nervous') return 'nervous';
  if (/\bsigh/i.test(text)) return 'sigh';
  return undefined;
}

/** Move from current emotion toward target; big swings need a trigger, otherwise they are damped. */
function transition(cur: { e: Emotion; i: number }, target: Emotion, targetI: number, triggered: boolean): { e: Emotion; i: number } {
  if (cur.e === target) return { e: target, i: Math.round((cur.i * 0.4 + targetI * 0.6) * 100) / 100 };
  const swing = Math.abs(VALENCE[target] - VALENCE[cur.e]);
  if (!triggered && swing > 0.8) return { e: cur.e, i: Math.max(0.2, cur.i * 0.85) }; // hold: no random flips
  return { e: target, i: Math.round((triggered ? targetI : Math.min(targetI, 0.5)) * 100) / 100 };
}

function postureFromScene(scene: ParsedScene, name: string): string {
  const txt = scene.beats.filter((b) => b.kind === 'action' && b.mentions?.includes(name)).map((b) => b.text).join(' ');
  const near = new RegExp(`${name}[^.]{0,60}`, 'i').exec(txt)?.[0] ?? '';
  if (/\b(sits|seated|sitting)\b/i.test(near)) return 'sitting';
  if (/\b(walks|walking|paces|strides)\b/i.test(near)) return 'walking';
  if (/\b(lies|lying)\b/i.test(near)) return 'lying';
  if (/\b(leans|leaning)\b/i.test(near)) return 'leaning';
  if (/\b(kneels|kneeling)\b/i.test(near)) return 'kneeling';
  return 'standing';
}

function bodyChange(text: string, name: string): string | null {
  const near = new RegExp(`${name}[^.]{0,50}`, 'i').exec(text)?.[0];
  if (!near) return null;
  if (/\b(stands up|stands|rises|gets up)\b/i.test(near)) return 'standing (rises)';
  if (/\b(sits down|sits|sinks into)\b/i.test(near)) return 'sitting (sits down)';
  if (/\b(walks|crosses|paces|steps)\b/i.test(near)) return 'walking';
  if (/\b(runs|rushes|races)\b/i.test(near)) return 'running';
  return null;
}

export function planPerformance(input: PerformanceInput): PerformancePlan {
  const { scene } = input;
  // Voice-only characters (every line V.O. or O.S. and never seen in an action line, like a narrator)
  // are heard but not on screen, so they are not performers in the frame.
  const voiceOnly = (c: string) => {
    const lines = scene.beats.filter((b) => b.kind === 'dialogue' && b.character === c);
    return lines.length > 0 && lines.every((b) => b.extension === 'V.O.' || b.extension === 'O.S.') && !scene.beats.some((b) => b.kind === 'action' && b.mentions?.includes(c));
  };
  const cast = scene.characters.filter((c) => !voiceOnly(c));
  const state = new Map<string, { e: Emotion; i: number; posture: string }>();
  for (const c of cast) state.set(c, { e: input.carryIn?.[c] ?? 'neutral', i: 0.3, posture: postureFromScene(scene, c) });

  const beats: PerformanceBeat[] = [];
  let t = 0;
  let lastSpeaker: string | undefined;

  for (const b of scene.beats) {
    if (b.kind === 'note') continue;
    let pauseBeforeMs = 0;
    if (b.kind === 'pause') pauseBeforeMs = estimateBeatMs(b);
    const style = (n: string) => input.identities[n]?.acting ?? DEFAULT_ACTING;
    let dur = b.kind === 'dialogue' ? estimateBeatMs(b, style(b.character!).speechPace) : b.kind === 'pause' ? 0 : estimateBeatMs(b);
    // Action followed by narration plays under the voice-over, so it only needs a short beat of its own.
    if (b.kind === 'action') {
      const next = scene.beats.slice(scene.beats.indexOf(b) + 1).find((x) => x.kind !== 'note');
      if (next?.kind === 'dialogue' && next.extension === 'V.O.' && voiceOnly(next.character!)) dur = Math.min(dur, 1200);
    }
    // Emotional pause: high-intensity lines get a breath before them.
    if (b.kind === 'dialogue' && (b.intensity ?? 0) >= 0.8) pauseBeforeMs += 400;
    if (b.kind === 'dialogue' && /\.\.\.|—|--/.test(b.text)) pauseBeforeMs += 250;

    const speaker = b.kind === 'dialogue' ? b.character : undefined;
    // Addressee: a named character in the line, else the previous speaker, else the other person in a two-hander.
    let addressee: string | undefined;
    if (speaker) {
      addressee = cast.find((c) => c !== speaker && new RegExp(`\\b${c.charAt(0) + c.slice(1).toLowerCase()}\\b`).test(b.text));
      if (!addressee && lastSpeaker && lastSpeaker !== speaker && cast.includes(lastSpeaker)) addressee = lastSpeaker;
      if (!addressee) addressee = cast.find((c) => c !== speaker);
    }
    const isTrigger = b.kind === 'action' || (b.intensity ?? 0) >= 0.6 || /[!?]/.test(b.text);

    const performers: CharacterPerformance[] = [];
    for (const c of cast) {
      const st = state.get(c)!;
      const ac = style(c);
      const change = b.kind === 'action' ? bodyChange(b.text, c) : null;
      if (change) st.posture = change.split(' ')[0];
      let role: CharacterPerformance['role'] = 'listener';
      let next = { e: st.e, i: st.i };
      if (c === speaker) {
        role = 'speaker';
        next = b.emotion ? transition(st, b.emotion, b.intensity ?? 0.5, true) : { e: st.e, i: st.i };
      } else if (b.kind === 'action' && b.mentions?.includes(c) && b.emotion) {
        next = transition(st, b.emotion, b.intensity ?? 0.5, true);
      } else if (speaker && b.emotion) {
        // Listener reaction: addressee reacts fully, others less. Relationship softens/hardens it.
        const rel = input.identities[c]?.relationships?.find((r) => r.with === speaker)?.kind ?? '';
        let target = REACTION[b.emotion];
        if (/sister|brother|mother|father|wife|husband|friend|lover|daughter|son/.test(rel) && (b.emotion === 'sad' || b.emotion === 'grief')) target = 'tender';
        const weight = c === addressee ? 1 : 0.5;
        next = transition(st, target, (b.intensity ?? 0.4) * weight * (0.6 + ac.expressiveness * 0.6), isTrigger && c === addressee);
      } else if (!speaker && !b.mentions?.includes(c)) {
        role = scene.speakers.includes(c) ? 'listener' : 'background';
      }
      if (!scene.speakers.includes(c) && c !== speaker && !(b.mentions ?? []).includes(c)) role = 'background';
      st.e = next.e;
      st.i = Math.max(0, Math.min(1, next.i));

      const body = BODY_BY_EMOTION[st.e];
      const expr = EXPRESSIONS[st.e];
      const gaze = role === 'speaker'
        ? (st.e === 'ashamed' || (st.e === 'sad' && st.i > 0.6) ? 'down' : addressee ?? 'away')
        : role === 'background'
          ? (b.intensity ?? 0) >= 0.8 && speaker ? speaker : 'own activity'
          : st.e === 'ashamed' ? 'down' : speaker ?? (b.mentions?.find((m) => m !== c) ?? 'scene');
      const hands = role === 'speaker'
        ? body?.hands ?? (ac.gestureRate >= 1 ? ac.signatureGestures[0] ?? 'expressive gestures' : 'small gestures on key words')
        : st.e === 'nervous' && ac.nervousTics.length ? ac.nervousTics[0] : body?.hands ?? (ac.stillness > 0.6 ? 'still' : 'relaxed');
      performers.push({
        character: c,
        role,
        emotion: st.e,
        intensity: Math.round(st.i * 100) / 100,
        expression: role === 'background' ? EXPRESSIONS.neutral : expr,
        gazeTarget: gaze,
        blinkPerMin: blinkFor(ac.blinkRate, st.e),
        head: role === 'listener' && c === addressee ? (body?.head ?? 'oriented to speaker, small nods') : body?.head ?? (role === 'speaker' ? 'natural emphasis nods' : 'still'),
        shoulders: body?.shoulders ?? 'relaxed',
        hands,
        body: change ?? st.posture,
        breathing: breathingFor(st.e, st.i),
        special: role === 'background' ? undefined : specialFor(st.e, st.i, (c === speaker ? (b.parenthetical ?? '') + ' ' + b.text : b.kind === 'action' && b.mentions?.includes(c) ? b.text : '')),
        vocal: role === 'speaker'
          ? {
            pace: Math.round((ac.speechPace / 150) * (st.e === 'furious' || st.e === 'nervous' ? 1.12 : st.e === 'sad' || st.e === 'grief' || st.e === 'tender' ? 0.88 : 1) * 100) / 100,
            pitch: Math.round(VALENCE[st.e] * 0.15 * 100) / 100 + (['afraid', 'terrified', 'surprised', 'shocked'].includes(st.e) ? 0.15 : 0),
            volume: Math.round((['furious', 'angry', 'joyful'].includes(st.e) ? 1.2 : ['sad', 'tender', 'grief', 'ashamed'].includes(st.e) ? 0.8 : 1) * 100) / 100,
            style: b.parenthetical ?? st.e,
          }
          : undefined,
      });
    }
    const startMs = t + pauseBeforeMs;
    const endMs = startMs + dur;
    beats.push({ beat: b.idx, startMs, endMs, pauseBeforeMs, line: speaker ? b.text : undefined, speaker, addressee, characters: performers });
    t = endMs;
    if (speaker) lastSpeaker = speaker;
  }
  const emotionCarry: Record<string, Emotion> = {};
  for (const [c, st] of state) emotionCarry[c] = st.e;
  return { scene: scene.number, durationMs: t, beats, emotionCarry };
}

/** Validates a plan for emotional continuity: flags unmotivated flips (used by QC and tests). */
export function emotionJumps(plan: PerformancePlan): { character: string; beat: number; from: Emotion; to: Emotion }[] {
  const out: { character: string; beat: number; from: Emotion; to: Emotion }[] = [];
  const prev = new Map<string, Emotion>();
  for (const b of plan.beats) {
    for (const c of b.characters) {
      const p = prev.get(c.character);
      if (p && p !== c.emotion && Math.abs(VALENCE[p] - VALENCE[c.emotion]) > 1.2 && c.role !== 'speaker' && b.speaker && b.speaker !== c.character && c.character !== b.addressee)
        out.push({ character: c.character, beat: b.beat, from: p, to: c.emotion });
      prev.set(c.character, c.emotion);
    }
  }
  return out;
}
