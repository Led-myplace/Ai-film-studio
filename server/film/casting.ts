/**
 * AI Casting Director (rules layer).
 *
 * Builds a permanent identity record for every screenplay role from the character's
 * introduction line, dialogue and relationships. Locked/approved identities are never
 * replaced: casting only proposes records for roles that do not have one yet, and
 * returns "conflicts" when a role's script description no longer matches a locked design.
 * An AI pass (server/film/ai.ts) can enrich proposals; its output is labelled source=ai.
 */
import type { ActingStyle, CharacterIdentity, Costume, ParsedScreenplay, VoiceProfile } from './types.ts';

export interface CastProposal {
  name: string;
  identity: CharacterIdentity;
  costume: Costume;
  reason: string;
}

export interface ExistingCharacter {
  name: string;
  identity: CharacterIdentity;
  locked: boolean;
  status: string;
}

/** Voices available without a GPU. engine ids match the model register; voice ids are engine-specific. */
export const VOICE_LIBRARY: { engine: string; voice: string; language: string; gender: 'female' | 'male'; timbre: string; age: 'young' | 'adult' | 'older' }[] = [
  { engine: 'kokoro', voice: 'af_heart', language: 'en', gender: 'female', timbre: 'warm', age: 'adult' },
  { engine: 'kokoro', voice: 'af_bella', language: 'en', gender: 'female', timbre: 'bright', age: 'young' },
  { engine: 'kokoro', voice: 'bf_emma', language: 'en', gender: 'female', timbre: 'clear', age: 'adult' },
  { engine: 'kokoro', voice: 'am_michael', language: 'en', gender: 'male', timbre: 'warm', age: 'adult' },
  { engine: 'kokoro', voice: 'am_adam', language: 'en', gender: 'male', timbre: 'deep', age: 'older' },
  { engine: 'kokoro', voice: 'bm_george', language: 'en', gender: 'male', timbre: 'gravelly', age: 'older' },
  { engine: 'kokoro', voice: 'am_puck', language: 'en', gender: 'male', timbre: 'bright', age: 'young' },
  { engine: 'kokoro', voice: 'hf_alpha', language: 'hi', gender: 'female', timbre: 'warm', age: 'adult' },
  { engine: 'kokoro', voice: 'hf_beta', language: 'hi', gender: 'female', timbre: 'bright', age: 'young' },
  { engine: 'kokoro', voice: 'hm_omega', language: 'hi', gender: 'male', timbre: 'deep', age: 'adult' },
  { engine: 'kokoro', voice: 'hm_psi', language: 'hi', gender: 'male', timbre: 'clear', age: 'young' },
  { engine: 'espeak', voice: 'en+f3', language: 'en', gender: 'female', timbre: 'synthetic', age: 'adult' },
  { engine: 'espeak', voice: 'en+m3', language: 'en', gender: 'male', timbre: 'synthetic', age: 'adult' },
  { engine: 'espeak', voice: 'hi+f3', language: 'hi', gender: 'female', timbre: 'synthetic', age: 'adult' },
  { engine: 'espeak', voice: 'hi+m3', language: 'hi', gender: 'male', timbre: 'synthetic', age: 'adult' },
];

const FEMALE_NOUNS = /\b(woman|girl|sister|mother|maa|mom|wife|daughter|aunt|lady|queen|actress|bride|grandmother|didi|madam|miss|mrs|niece|widow)\b/i;
const MALE_NOUNS = /\b(man|boy|brother|father|papa|dad|husband|son|uncle|king|groom|grandfather|bhaiya|sir|mr|nephew|widower)\b/i;
const FEMALE_PRONOUNS = /\b(she|her|herself)\b/i;
const MALE_PRONOUNS = /\b(he|him|himself)\b/i;

const SKIN = ['#8d5524', '#c68642', '#e0ac69', '#a1665e', '#6b4226', '#f1c27d', '#7d4a2b', '#b07a52'];
const HAIR = ['#1b1b1b', '#2c1b10', '#3b2414', '#4a3020', '#6b4a2b', '#8a8a8a', '#b5b5b5'];
const PALETTES: [string, string][] = [
  ['#2f4b7c', '#d9d9d9'], ['#a05195', '#f3e9dc'], ['#665191', '#ffd166'], ['#d45087', '#1b1b1b'], ['#2a9d8f', '#e9c46a'],
  ['#e76f51', '#264653'], ['#6d6875', '#e5989b'], ['#3d5a80', '#ee6c4d'], ['#588157', '#dad7cd'], ['#9c6644', '#ede0d4'],
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function inferGender(name: string, description: string, sp: ParsedScreenplay): CharacterIdentity['gender'] {
  const ctx = description + ' ' + sp.scenes.flatMap((s) => s.beats).filter((b) => b.kind === 'action' && b.mentions?.includes(name)).map((b) => b.text).join(' ');
  // Use words near the name to avoid other characters' pronouns.
  const near = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^.]{0,80}`, 'g');
  const local = (ctx.match(near) ?? []).join(' ') + ' ' + description;
  // Role nouns in the character's own description are the strongest signal ("his younger sister" -> female).
  const fd = FEMALE_NOUNS.test(description);
  const md = MALE_NOUNS.test(description);
  if (fd !== md) return fd ? 'female' : 'male';
  const fp = FEMALE_PRONOUNS.test(local) || FEMALE_NOUNS.test(local);
  const mp = MALE_PRONOUNS.test(local) || MALE_NOUNS.test(local);
  if (fp && !mp) return 'female';
  if (mp && !fp) return 'male';
  return 'unspecified';
}

export function inferAge(description: string): string {
  const m = /\b(\d{1,2})0s\b/.exec(description) || /\b(\d{1,2})\b/.exec(description);
  if (/\b(\d0)s\b/.test(description)) return /\b(\d0s)\b/.exec(description)![1];
  if (m) {
    const n = Number(m[1]);
    if (n >= 5 && n < 100) return n < 10 ? `${n}0s` : `${Math.floor(n / 10)}0s`;
  }
  if (/\b(child|kid|boy|girl)\b/i.test(description)) return 'child';
  if (/\b(teen|teenager)\b/i.test(description)) return 'teens';
  if (/\b(old|elderly|aged|grand)\b/i.test(description)) return '70s';
  return '';
}

function ageBand(age: string): 'young' | 'adult' | 'older' {
  const n = parseInt(age, 10);
  if (age === 'child' || age === 'teens' || (n && n <= 20)) return 'young';
  if (n >= 50) return 'older';
  return 'adult';
}

export function roleType(name: string, sp: ParsedScreenplay): CharacterIdentity['roleType'] {
  const lines = sp.scenes.flatMap((s) => s.beats).filter((b) => b.kind === 'dialogue' && b.character === name).length;
  const scenes = sp.scenes.filter((s) => s.characters.includes(name)).length;
  const total = sp.scenes.length || 1;
  if (lines === 0) return 'background';
  if (scenes / total >= 0.5 || lines >= 8) return 'lead';
  if (scenes >= 2 || lines >= 3) return 'supporting';
  return 'minor';
}

export function actingStyleFor(name: string, personality: string[], description: string): ActingStyle {
  const h = hash(name);
  const big = /\b(loud|dramatic|fiery|bubbly|cheerful|energetic|flamboyant|hot-headed|sharp)\b/i.test(description + personality.join(' '));
  const quiet = /\b(quiet|reserved|stern|stoic|tired|shy|calm|weary|cold)\b/i.test(description + personality.join(' '));
  const expressiveness = big ? 0.8 : quiet ? 0.35 : 0.5 + ((h % 20) - 10) / 100;
  const tics = [['touches collar'], ['rubs back of neck'], ['taps fingers'], ['adjusts glasses'], ['tucks hair behind ear'], ['clears throat'], ['wrings hands']];
  const signatures = [['open palms when explaining'], ['points with whole hand'], ['folds arms when doubting'], ['leans in to listen'], ['tilts head when curious'], ['hand on heart when sincere']];
  return {
    expressiveness: Math.round(expressiveness * 100) / 100,
    gestureRate: big ? 1.2 : quiet ? 0.4 : 0.8,
    stillness: quiet ? 0.8 : big ? 0.3 : 0.55,
    blinkRate: 14 + (h % 8),
    signatureGestures: signatures[h % signatures.length],
    nervousTics: tics[(h >>> 3) % tics.length],
    speechPace: quiet ? 135 : big ? 170 : 150,
  };
}

export function personalityFrom(description: string): string[] {
  const words = description
    .split(/[,;]| and /)
    .map((w) => w.replace(/\b(a|an|the|his|her|their|with)\b/gi, '').trim())
    .filter((w) => w && !/^\d/.test(w) && w.length < 40);
  return words.slice(0, 4);
}

export function pickVoice(name: string, gender: CharacterIdentity['gender'], age: string, language: string, taken: Set<string>, engine = 'kokoro'): VoiceProfile {
  const band = ageBand(age);
  const pool = VOICE_LIBRARY.filter((v) => v.engine === engine && (v.language === language || (language !== 'en' && v.language === 'en')));
  const list = pool.length ? pool : VOICE_LIBRARY.filter((v) => v.engine === engine);
  const g = gender === 'unspecified' ? (hash(name) % 2 ? 'female' : 'male') : gender === 'nonbinary' ? (hash(name) % 2 ? 'female' : 'male') : gender;
  const scored = list
    .map((v) => ({ v, s: (v.gender === g ? 4 : 0) + (v.language === language ? 2 : 0) + (v.age === band ? 2 : 0) - (taken.has(v.voice) ? 3 : 0) + (hash(name + v.voice) % 10) / 100 }))
    .sort((a, b) => b.s - a.s);
  const best = scored[0].v;
  taken.add(best.voice);
  const h = hash(name);
  return { engine: best.engine, voice: best.voice, language: best.language, pitch: ((h % 21) - 10) / 50, rate: 1, timbre: best.timbre };
}

export function costumeFor(name: string, description: string, era: string, gender: CharacterIdentity['gender']): Costume {
  const h = hash(name + 'costume');
  const [primary, secondary] = PALETTES[h % PALETTES.length];
  const d = `${name} ${description}`.toLowerCase();
  let top = 'casual shirt';
  let bottom = 'trousers';
  if (/police|inspector|officer|constable/.test(d)) { top = 'khaki police uniform shirt'; bottom = 'khaki trousers'; }
  else if (/doctor|nurse/.test(d)) { top = 'white coat over shirt'; bottom = 'trousers'; }
  else if (/driver|mechanic|labou?r|worker/.test(d)) { top = 'worn cotton shirt'; bottom = 'work trousers'; }
  else if (/student|college/.test(d)) { top = gender === 'female' ? 'kurti' : 't-shirt'; bottom = 'jeans'; }
  else if (/business|ceo|lawyer|manager|executive/.test(d)) { top = 'tailored blazer'; bottom = 'formal trousers'; }
  else if (gender === 'female') { top = h % 2 ? 'cotton kurta' : 'saree blouse'; bottom = h % 2 ? 'salwar' : 'saree'; }
  if (/period|historical|17|18|19[0-4]/.test(era)) { top = `period ${top}`; }
  return { name: 'Main costume', top, bottom, footwear: /police/.test(d) ? 'black boots' : 'sandals', primaryColor: primary, secondaryColor: secondary, accessories: [], era, notes: '' };
}

export function proposeCast(sp: ParsedScreenplay, existing: ExistingCharacter[], opts: { language: string; era: string; ttsEngine?: string }): { proposals: CastProposal[]; reused: string[]; conflicts: { name: string; message: string }[] } {
  const byName = new Map(existing.map((e) => [e.name, e]));
  const taken = new Set(existing.map((e) => e.identity.voice?.voice).filter(Boolean) as string[]);
  const proposals: CastProposal[] = [];
  const reused: string[] = [];
  const conflicts: { name: string; message: string }[] = [];

  // Relationship hints from introductions: "PRIYA (20s, his sharp younger sister)"
  const relationships = new Map<string, { with: string; kind: string }[]>();
  for (const intro of sp.intros) {
    const rel = /\b(sister|brother|mother|father|wife|husband|son|daughter|friend|boss|partner|colleague|lover|uncle|aunt)\b/i.exec(intro.description);
    if (!rel) continue;
    const scene = sp.scenes.find((s) => s.number === intro.firstScene);
    const other = scene?.characters.find((c) => c !== intro.name);
    if (other) {
      relationships.set(intro.name, [...(relationships.get(intro.name) ?? []), { with: other, kind: rel[1].toLowerCase() }]);
      relationships.set(other, [...(relationships.get(other) ?? []), { with: intro.name, kind: `${rel[1].toLowerCase()}'s sibling/relative` }]);
    }
  }

  for (const name of sp.characters) {
    const intro = sp.intros.find((i) => i.name === name);
    const prev = byName.get(name);
    if (prev) {
      reused.push(name);
      if (prev.locked && intro) {
        const age = inferAge(intro.description);
        if (prev.identity.ageAppearance && age && prev.identity.ageAppearance !== age)
          conflicts.push({ name, message: `The script describes ${name} as ${age}, but the locked design is ${prev.identity.ageAppearance}. The locked design is kept; unlock it to recast.` });
      }
      continue;
    }
    const description = intro?.description ?? '';
    const gender = inferGender(name, description, sp);
    const age = inferAge(description) || '30s';
    const personality = personalityFrom(description);
    const h = hash(name);
    const identity: CharacterIdentity = {
      displayName: name.split(' ').map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(' '),
      roleType: roleType(name, sp),
      gender,
      ageAppearance: age,
      heightCm: gender === 'female' ? 155 + (h % 15) : 165 + (h % 18),
      body: ['slim', 'average', 'athletic', 'stocky', 'tall and lean'][h % 5],
      skinTone: SKIN[h % SKIN.length],
      skinDescription: 'as cast; keep identical across shots',
      hairColor: ageBand(age) === 'older' ? HAIR[5 + (h % 2)] : HAIR[h % 5],
      hairstyle: gender === 'female' ? ['long braid', 'shoulder-length open', 'low bun', 'short bob'][h % 4] : ['short side-parted', 'cropped', 'wavy medium', 'receding, combed back'][h % 4],
      faceReference: '',
      faceDescription: description || 'to be designed',
      visualTraits: [],
      accessories: /glasses/i.test(description) ? ['glasses'] : [],
      personality,
      emotionalTraits: [],
      history: description,
      storyStatus: 'alive',
      relationships: relationships.get(name) ?? [],
      voice: pickVoice(name, gender, age, opts.language, taken, opts.ttsEngine),
      acting: actingStyleFor(name, personality, description),
      defaultCostume: 'Main costume',
      variations: [],
    };
    proposals.push({ name, identity, costume: costumeFor(name, description, opts.era, gender), reason: intro ? `From introduction: "${description}"` : 'No introduction in the script; defaults chosen from dialogue and scenes. Review before approving.' });
  }
  return { proposals, reused, conflicts };
}
