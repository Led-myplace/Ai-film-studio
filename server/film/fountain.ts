/**
 * Fountain screenplay parser (https://fountain.io) with production annotations.
 *
 * Supported: title page, scene headings (INT./EXT./EST./INT./EXT./I/E and forced "."),
 * character cues (with extensions and dual dialogue "^"), parentheticals, dialogue, action,
 * transitions, sections (# Act, ## Sequence), synopses (=), notes ([[ ]]), centered text,
 * boneyard comments.
 *
 * Production annotations are written as notes so the screenplay stays valid Fountain:
 *   [[PROP: knife enters]]  [[PROP: knife held by RAVI]]  [[PROP: letter given to PRIYA]]
 *   [[STATUS: RAVI dead]]   [[COSTUME: PRIYA wedding saree]]  [[FORESHADOW: locket]]
 *   [[PAYOFF: locket]]      [[TWIST: the inspector is her brother]]  [[CLIFFHANGER]]
 *   [[FLASHBACK]]           [[ARC: RAVI distrust]]  [[STORYLINE: romance]]  [[WEATHER: rain]]
 */
import type { Annotation, Beat, CharacterIntro, Emotion, ParsedScene, ParsedScreenplay } from './types.ts';

const HEADING_RE = /^(INT\.?\/EXT\.?|EXT\.?\/INT\.?|I\/E\.?|INT\.?|EXT\.?|EST\.?)[\s.]+(.+)$/i;
const TRANSITION_RE = /^[A-Z\s]+TO:$|^>\s*[^<]+$|^(FADE OUT\.|FADE TO BLACK\.|CUT TO BLACK\.)$/;
const TIME_WORDS = ['DAY', 'NIGHT', 'MORNING', 'AFTERNOON', 'EVENING', 'DUSK', 'DAWN', 'SUNSET', 'SUNRISE', 'CONTINUOUS', 'LATER', 'MOMENTS LATER', 'SAME TIME', 'MIDNIGHT', 'NOON'];

/** Words that look like character cues but are not people. */
const NOT_CHARACTERS = new Set(['FADE IN:', 'FADE IN', 'THE END', 'END', 'CONTINUED', 'MORE', 'BACK TO', 'INTERCUT', 'SUPER', 'TITLE', 'MONTAGE', 'END MONTAGE', 'FLASHBACK', 'END FLASHBACK', 'BLACK', 'SILENCE', 'LATER']);

// Emotion lexicon for parentheticals and dialogue/action cues. Ordered: first match wins.
const EMOTION_CUES: [RegExp, Emotion, number][] = [
  [/\b(sobbing|sobs|weeping|in tears|tearful|crying|cries)\b/i, 'grief', 0.9],
  [/\b(furious|enraged|screaming|shouting|yells?|roars?)\b/i, 'furious', 0.9],
  [/\b(terrified|panick(ed|ing)|horrified)\b/i, 'terrified', 0.9],
  [/\b(shocked|stunned|aghast|gasps?)\b/i, 'shocked', 0.85],
  [/\b(angry|angrily|snaps?|bitter(ly)?|seething|irritated|annoyed)\b/i, 'angry', 0.7],
  [/\b(afraid|scared|fearful|frightened|trembling)\b/i, 'afraid', 0.7],
  [/\b(nervous(ly)?|anxious(ly)?|hesitant(ly)?|stammer(s|ing)?|fidget(s|ing)?)\b/i, 'nervous', 0.55],
  [/\b(laughing|laughs|giggl(es|ing)|chuckl(es|ing)|amused)\b/i, 'amused', 0.6],
  [/\b(joyful|ecstatic|overjoyed|elated|beaming)\b/i, 'joyful', 0.85],
  [/\b(happy|happily|smil(es|ing)|cheerful(ly)?|warmly|grins?)\b/i, 'happy', 0.55],
  [/\b(grieving|heartbroken|devastated)\b/i, 'grief', 0.85],
  [/\b(sad(ly)?|quiet(ly)?|softly|sighs?|downcast|gloomy)\b/i, 'sad', 0.45],
  [/\b(surprised|startled|taken aback)\b/i, 'surprised', 0.6],
  [/\b(disgusted|repulsed|sneer(s|ing)?)\b/i, 'disgusted', 0.6],
  [/\b(tender(ly)?|lovingly|gently)\b/i, 'tender', 0.4],
  [/\b(determined|resolute(ly)?|firmly|steely)\b/i, 'determined', 0.6],
  [/\b(confused|puzzled|bewildered)\b/i, 'confused', 0.45],
  [/\b(ashamed|guilty|embarrassed)\b/i, 'ashamed', 0.5],
  [/\b(hopeful(ly)?|eager(ly)?)\b/i, 'hopeful', 0.45],
  [/\b(calm(ly)?|composed|evenly|flat(ly)?)\b/i, 'calm', 0.3],
];

export function detectEmotion(text: string): { emotion: Emotion; intensity: number } | null {
  for (const [re, emotion, intensity] of EMOTION_CUES) if (re.test(text)) return { emotion, intensity };
  if (/!{2,}/.test(text)) return { emotion: 'angry', intensity: 0.65 };
  return null;
}

function isCharacterCue(line: string, next: string | undefined): boolean {
  if (!next || !next.trim()) return false;
  const t = line.trim();
  if (t.startsWith('@')) return true; // forced character
  const name = t.replace(/\^$/, '').replace(/\(.*\)$/, '').trim();
  if (!name || name.length > 40) return false;
  if (!/[A-Z]/.test(name) || name !== name.toUpperCase()) return false;
  if (!/^[A-Z0-9 .'\-#]+$/.test(name)) return false;
  if (NOT_CHARACTERS.has(name)) return false;
  if (HEADING_RE.test(t) || TRANSITION_RE.test(t)) return false;
  return true;
}

export function cueName(line: string): { name: string; extension?: string; dual: boolean } {
  let t = line.trim().replace(/^@/, '');
  const dual = t.endsWith('^');
  t = t.replace(/\^$/, '').trim();
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(t);
  if (m) return { name: m[1].trim().toUpperCase(), extension: m[2].trim().toUpperCase(), dual };
  return { name: t.toUpperCase(), dual };
}

export function parseHeading(text: string): { interior: ParsedScene['interior']; location: string; timeOfDay: string } {
  const t = text.replace(/^\./, '').replace(/#\d+#\s*$/, '').trim();
  const m = HEADING_RE.exec(t);
  let prefix = 'INT';
  let rest = t;
  if (m) {
    prefix = m[1].toUpperCase().replace(/\./g, '');
    rest = m[2];
  }
  const interior: ParsedScene['interior'] = prefix.includes('/') || prefix === 'IE' ? 'INT/EXT' : prefix.startsWith('EXT') ? 'EXT' : 'INT';
  const parts = rest.split(/\s+[-–—]\s+/);
  let timeOfDay = 'DAY';
  if (parts.length > 1) {
    timeOfDay = parts.pop()!.trim().toUpperCase();
    // "EXT. FIELD - NIGHT - CONTINUOUS" keeps both: "NIGHT (CONTINUOUS)".
    const prev = parts.length > 1 ? parts[parts.length - 1].trim().toUpperCase() : '';
    if (/CONTINUOUS|LATER|SAME TIME/.test(timeOfDay) && TIME_WORDS.includes(prev)) {
      timeOfDay = `${prev} (${timeOfDay})`;
      parts.pop();
    }
  }
  return { interior, location: parts.join(' - ').trim().toUpperCase(), timeOfDay };
}

const ANN_RE = /\[\[\s*([A-Z]+)\s*(?::\s*([^\]]*))?\]\]/gi;
const PROP_CHANGE_RE = /^(.*?)\s+(enters|exits|held by|dropped|broken|given to)\s*(.*)$/i;

export function parseAnnotations(text: string): Annotation[] {
  const out: Annotation[] = [];
  for (const m of text.matchAll(ANN_RE)) {
    const tag = m[1].toUpperCase();
    const val = (m[2] ?? '').trim();
    switch (tag) {
      case 'PROP': {
        const p = PROP_CHANGE_RE.exec(val);
        if (p) {
          const verb = p[2].toLowerCase();
          const change = verb === 'held by' ? 'held' : verb === 'given to' ? 'given' : (verb as 'enters' | 'exits' | 'dropped' | 'broken');
          out.push({ type: 'prop', prop: p[1].trim().toLowerCase(), change, holder: p[3] ? p[3].trim().toUpperCase() : undefined });
        } else if (val) out.push({ type: 'prop', prop: val.toLowerCase(), change: 'enters' });
        break;
      }
      case 'STATUS': {
        const [ch, ...st] = val.split(/\s+/);
        if (ch && st.length) out.push({ type: 'status', character: ch.toUpperCase(), status: st.join(' ').toLowerCase() });
        break;
      }
      case 'COSTUME': {
        const [ch, ...cs] = val.split(/\s+/);
        if (ch && cs.length) out.push({ type: 'costume', character: ch.toUpperCase(), costume: cs.join(' ').toLowerCase() });
        break;
      }
      case 'FORESHADOW': out.push({ type: 'foreshadow', key: val.toLowerCase() }); break;
      case 'PAYOFF': out.push({ type: 'payoff', key: val.toLowerCase() }); break;
      case 'TWIST': out.push({ type: 'twist', text: val }); break;
      case 'CLIFFHANGER': out.push({ type: 'cliffhanger' }); break;
      case 'FLASHBACK': out.push({ type: 'flashback' }); break;
      case 'ARC': {
        const [ch, ...st] = val.split(/\s+/);
        if (ch && st.length) out.push({ type: 'arc', character: ch.toUpperCase(), stage: st.join(' ').toLowerCase() });
        break;
      }
      case 'STORYLINE': out.push({ type: 'storyline', name: val.toLowerCase() }); break;
      case 'WEATHER': out.push({ type: 'weather', value: val.toLowerCase() }); break;
      default: out.push({ type: 'note', text: `${tag}${val ? ': ' + val : ''}` });
    }
  }
  return out;
}

function stripNotes(s: string) {
  return s.replace(/\[\[[\s\S]*?\]\]/g, '').replace(/\s{2,}/g, ' ').trim();
}

export function parseFountain(source: string): ParsedScreenplay {
  const text = source.replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
  let lines = text.split('\n');
  const meta: Record<string, string> = {};

  // Title page: key: value lines at the very top until the first blank line.
  if (/^[A-Za-z ]+:/.test(lines[0] ?? '') && !HEADING_RE.test(lines[0])) {
    let i = 0;
    let key = '';
    for (; i < lines.length && lines[i].trim() !== ''; i++) {
      const m = /^([A-Za-z ]+):\s*(.*)$/.exec(lines[i]);
      if (m) {
        key = m[1].trim().toLowerCase();
        meta[key] = m[2].trim();
      } else if (key) meta[key] = (meta[key] ? meta[key] + '\n' : '') + lines[i].trim();
    }
    lines = lines.slice(i + 1);
  }

  const scenes: ParsedScene[] = [];
  const intros: CharacterIntro[] = [];
  const allChars = new Set<string>();
  let act: number | undefined;
  let sequence: string | undefined;
  let current: ParsedScene | null = null;
  let words = 0;
  let pendingFlashback = false;

  const pushBeat = (b: Omit<Beat, 'idx'>) => {
    if (!current) {
      // Content before the first heading becomes an implicit opening scene.
      current = newScene('INT. UNSPECIFIED - DAY');
    }
    const beat: Beat = { idx: current.beats.length, ...b };
    current.beats.push(beat);
    words += b.text.split(/\s+/).filter(Boolean).length;
  };

  const newScene = (heading: string): ParsedScene => {
    const h = parseHeading(heading);
    const s: ParsedScene = {
      number: scenes.length + 1,
      heading: heading.replace(/^\./, '').trim().toUpperCase(),
      interior: h.interior,
      location: h.location,
      timeOfDay: h.timeOfDay,
      act,
      sequence,
      flashback: pendingFlashback || /FLASHBACK/i.test(heading),
      storylines: [],
      beats: [],
      characters: [],
      speakers: [],
    };
    pendingFlashback = false;
    scenes.push(s);
    return s;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;

    // Sections: "# Act One", "## Sequence"
    const sec = /^(#{1,3})\s*(.+)$/.exec(line);
    if (sec) {
      if (sec[1].length === 1) {
        const n = /act\s+(\d+|one|two|three|four|five|i{1,3}|iv|v)\b/i.exec(sec[2]);
        const map: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, i: 1, ii: 2, iii: 3, iv: 4, v: 5 };
        act = n ? (Number(n[1]) || map[n[1].toLowerCase()] || (act ?? 0) + 1) : (act ?? 0) + 1;
        sequence = undefined;
      } else sequence = sec[2].trim();
      continue;
    }
    // Synopsis
    if (line.startsWith('=') && !line.startsWith('===')) {
      if (current) current.synopsis = ((current.synopsis ?? '') + ' ' + line.slice(1).trim()).trim();
      continue;
    }
    if (/^===+$/.test(line)) continue; // page break

    // Scene heading
    if ((HEADING_RE.test(line) && /^(INT|EXT|EST|I\/E)/i.test(line)) || (/^\.[A-Z0-9]/i.test(line) && !line.startsWith('..'))) {
      current = newScene(line);
      continue;
    }

    // Note-only line (annotation)
    if (/^\[\[[\s\S]*\]\]$/.test(line)) {
      const anns = parseAnnotations(line);
      if (!current) {
        if (anns.some((a) => a.type === 'flashback')) pendingFlashback = true;
        continue;
      }
      if (anns.some((a) => a.type === 'flashback') && current.beats.length === 0) current.flashback = true;
      for (const a of anns) {
        if (a.type === 'storyline') current.storylines.push(a.name);
        if (a.type === 'weather') current.weather = a.value;
      }
      pushBeat({ kind: 'note', text: '', annotations: anns });
      continue;
    }

    // Transition
    if (TRANSITION_RE.test(line) && line === line.toUpperCase()) {
      pushBeat({ kind: 'transition', text: line.replace(/^>\s*/, '') });
      continue;
    }

    // Character cue + dialogue block
    if (isCharacterCue(line, lines[i + 1])) {
      const { name, extension, dual } = cueName(line);
      allChars.add(name);
      let j = i + 1;
      let paren: string | undefined;
      const dialogue: string[] = [];
      const anns: Annotation[] = [];
      while (j < lines.length && lines[j].trim()) {
        const l = lines[j].trim();
        if (/^\(.*\)$/.test(l)) {
          if (dialogue.length) {
            // A mid-speech parenthetical starts a new beat for the same speaker.
            const t = stripNotes(dialogue.join(' '));
            const emo = detectEmotion(paren ?? '') ?? detectEmotion(t);
            pushBeat({ kind: 'dialogue', character: name, text: t, parenthetical: paren, extension, dual, emotion: emo?.emotion, intensity: emo?.intensity, annotations: anns.length ? [...anns] : undefined });
            dialogue.length = 0;
            anns.length = 0;
          }
          paren = l.slice(1, -1).trim();
        } else {
          anns.push(...parseAnnotations(l));
          dialogue.push(l);
        }
        j++;
      }
      const t = stripNotes(dialogue.join(' '));
      if (t || paren) {
        const emo = detectEmotion(paren ?? '') ?? detectEmotion(t);
        pushBeat({ kind: 'dialogue', character: name, text: t, parenthetical: paren, extension, dual, emotion: emo?.emotion, intensity: emo?.intensity, annotations: anns.length ? anns : undefined });
      }
      i = j - 1;
      continue;
    }

    // Action paragraph (until blank line)
    const para = [line];
    while (i + 1 < lines.length && lines[i + 1].trim() && !HEADING_RE.test(lines[i + 1].trim()) && !isCharacterCue(lines[i + 1].trim(), lines[i + 2])) {
      para.push(lines[++i].trim());
    }
    const full = para.join(' ').replace(/^!/, '');
    const anns = parseAnnotations(full);
    const clean = stripNotes(full).replace(/^>\s*(.*?)\s*<$/, '$1');
    if (/^(beat|pause|a beat|a long pause|silence)\.?$/i.test(clean)) {
      pushBeat({ kind: 'pause', text: clean, annotations: anns.length ? anns : undefined });
      continue;
    }
    // Character introductions: "RAVI (30s, a tired cab driver) enters."
    for (const m of clean.matchAll(/\b([A-Z][A-Z' .-]{1,30}[A-Z])\s*\(([^)]{2,120})\)/g)) {
      const nm = m[1].trim();
      if (NOT_CHARACTERS.has(nm)) continue;
      allChars.add(nm);
      if (!intros.some((x) => x.name === nm)) intros.push({ name: nm, description: m[2].trim(), firstScene: current ? current.number : 1 });
    }
    const emo = detectEmotion(clean);
    if (anns.some((a) => a.type === 'weather') && current) current.weather = (anns.find((a) => a.type === 'weather') as { value: string }).value;
    pushBeat({ kind: 'action', text: clean, emotion: emo?.emotion, intensity: emo?.intensity, annotations: anns.length ? anns : undefined });
  }

  // Characters named only in annotations (prop holders, status, costume, arcs) are characters too.
  for (const sc of scenes)
    for (const b of sc.beats)
      for (const a of b.annotations ?? []) {
        if (a.type === 'prop' && a.holder) allChars.add(a.holder);
        if (a.type === 'status' || a.type === 'costume' || a.type === 'arc') allChars.add(a.character);
      }

  // Second pass: mentions (known character names appearing in action lines) and per-scene casts.
  const known = [...allChars];
  for (const s of scenes) {
    const chars = new Set<string>();
    const speakers = new Set<string>();
    for (const b of s.beats) {
      if (b.kind === 'dialogue' && b.character) {
        chars.add(b.character);
        speakers.add(b.character);
      }
      if (b.kind === 'action') {
        const mentions = known.filter((n) => new RegExp(`(^|[^A-Z])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z]|$)`).test(b.text));
        if (mentions.length) {
          b.mentions = mentions;
          mentions.forEach((n) => chars.add(n));
        }
      }
      for (const a of b.annotations ?? []) {
        if (a.type === 'prop' && a.holder) chars.add(a.holder);
      }
    }
    s.characters = [...chars];
    s.speakers = [...speakers];
  }

  const acts = [...new Set(scenes.map((s) => s.act).filter((a): a is number => typeof a === 'number'))].sort();
  return { title: meta.title, meta, scenes, characters: known, intros, acts, wordCount: words };
}

/** Estimated screen time: ~1 minute per page, ~55 lines/page; dialogue at character pace. */
export function estimateBeatMs(b: Beat, wpm = 150): number {
  const w = b.text.split(/\s+/).filter(Boolean).length;
  if (b.kind === 'dialogue') return Math.max(900, Math.round((w / wpm) * 60_000) + 250);
  if (b.kind === 'pause') return /long/i.test(b.text) ? 2500 : 1200;
  if (b.kind === 'action') return Math.max(1500, Math.round(w * 280));
  if (b.kind === 'transition') return 800;
  return 0;
}
