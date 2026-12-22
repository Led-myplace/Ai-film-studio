/**
 * Film assistant: turns an ordinary-language description into a structured film plan, and
 * understands follow-up instructions ("make it vertical", "add two scenes") as edits to that plan.
 *
 * The assistant answers in two parts: a short reply for the person (streamed as it is written),
 * then a marker line and one JSON action. The JSON is validated with zod; nothing is saved when it
 * does not validate. Edits are returned as proposals that the person applies.
 */
import { z } from 'zod';
import type { ChatMessage } from '../nvidia';

export const ACTION_MARKER = '<<<ACTION>>>';

export const ASPECTS = ['16:9', '9:16', '1:1', '4:3'] as const;

const short = (n: number) => z.string().trim().max(n).catch('');

export const PlanSceneSchema = z.object({
  number: z.number().int().min(1).max(200).catch(1),
  title: z.string().trim().min(1).max(120),
  durationSec: z.number().min(1).max(600).catch(6),
  setting: z.enum(['INT', 'EXT']).catch('EXT'),
  location: z.string().trim().min(1).max(120).catch('LOCATION'),
  timeOfDay: z.string().trim().max(30).catch('DAY'),
  weather: z.string().trim().max(30).catch(''),
  props: z.array(z.object({ item: z.string().trim().min(1).max(60), heldBy: z.string().trim().max(60).catch('') })).max(8).catch([]),
  description: z.string().trim().min(1).max(2000),
  cameraAngle: short(200),
  cameraMovement: short(200),
  lighting: short(300),
  characters: z.array(z.string().trim().max(60)).max(12).catch([]),
  dialogue: z.array(z.object({ character: z.string().trim().min(1).max(60), line: z.string().trim().min(1).max(600) })).max(40).catch([]),
  voiceover: short(1500),
  soundEffects: z.array(z.string().trim().max(120)).max(20).catch([]),
  music: short(300),
});

export const FilmPlanSchema = z.object({
  title: z.string().trim().min(1).max(120),
  concept: z.string().trim().max(1500).catch(''),
  genre: short(60),
  durationSec: z.number().min(5).max(3600).catch(60),
  aspectRatio: z.enum(ASPECTS).catch('16:9'),
  visualStyle: short(500),
  characters: z.array(z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(500).catch('') })).max(12).catch([]),
  voiceover: z.object({ enabled: z.boolean().catch(false), voice: short(120) }).catch({ enabled: false, voice: '' }),
  music: short(500),
  scenes: z.array(PlanSceneSchema).min(1).max(40),
  assumptions: z.array(z.string().trim().max(300)).max(12).catch([]),
});

export type FilmPlan = z.infer<typeof FilmPlanSchema>;
export type PlanScene = z.infer<typeof PlanSceneSchema>;

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('none') }),
  z.object({ action: z.literal('question'), question: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal('create_plan'), plan: z.unknown() }),
  z.object({ action: z.literal('edit_plan'), summary: z.string().trim().max(600).catch(''), plan: z.unknown() }),
]);

export type AssistantAction =
  | { action: 'none' }
  | { action: 'question'; question: string }
  | { action: 'create_plan'; plan: FilmPlan }
  | { action: 'edit_plan'; summary: string; plan: FilmPlan; changes: PlanChanges };

export interface PlanChanges {
  film: string[]; // film-level fields that changed (title, aspectRatio, ...)
  scenesChanged: number[];
  scenesAdded: number[];
  scenesRemoved: number[];
}

/** Puts scenes in order, numbers them 1..n, and keeps the total duration consistent. */
export function normalizePlan(plan: FilmPlan): FilmPlan {
  const scenes = [...plan.scenes].sort((a, b) => a.number - b.number).map((s, i) => ({ ...s, number: i + 1 }));
  const total = scenes.reduce((n, s) => n + s.durationSec, 0);
  return { ...plan, scenes, durationSec: Math.round(total) || plan.durationSec };
}

export function parsePlan(raw: unknown): FilmPlan | null {
  const r = FilmPlanSchema.safeParse(raw);
  return r.success ? normalizePlan(r.data) : null;
}

/** Which parts of the plan an edit touches, so a one-scene edit never re-renders the whole film. */
export function diffPlans(before: FilmPlan, after: FilmPlan): PlanChanges {
  const film = (['title', 'concept', 'genre', 'aspectRatio', 'visualStyle', 'characters', 'voiceover', 'music'] as const)
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const byTitle = (list: PlanScene[]) => new Map(list.map((s) => [s.number, s]));
  const b = byTitle(before.scenes);
  const a = byTitle(after.scenes);
  const scenesChanged: number[] = [];
  const scenesAdded: number[] = [];
  const scenesRemoved: number[] = [];
  for (const [n, s] of a) {
    const old = b.get(n);
    if (!old) scenesAdded.push(n);
    else if (JSON.stringify(old) !== JSON.stringify(s)) scenesChanged.push(n);
  }
  for (const n of b.keys()) if (!a.has(n)) scenesRemoved.push(n);
  return { film, scenesChanged, scenesAdded, scenesRemoved };
}

export function describeChanges(c: PlanChanges): string {
  const parts: string[] = [];
  if (c.film.length) parts.push(`film settings (${c.film.join(', ')})`);
  if (c.scenesChanged.length) parts.push(`scene${c.scenesChanged.length > 1 ? 's' : ''} ${c.scenesChanged.join(', ')}`);
  if (c.scenesAdded.length) parts.push(`${c.scenesAdded.length} new scene${c.scenesAdded.length > 1 ? 's' : ''}`);
  if (c.scenesRemoved.length) parts.push(`removes scene${c.scenesRemoved.length > 1 ? 's' : ''} ${c.scenesRemoved.join(', ')}`);
  return parts.length ? `Changes ${parts.join('; ')}.` : 'No change to the plan.';
}

const PLAN_SHAPE = `{"title":"...","concept":"one or two sentences","genre":"...","durationSec":60,"aspectRatio":"16:9|9:16|1:1|4:3","visualStyle":"...","characters":[{"name":"MAYA","description":"late 20s, ..."}],"voiceover":{"enabled":true,"voice":"warm female narrator"},"music":"overall music direction","scenes":[{"number":1,"title":"...","durationSec":8,"setting":"INT|EXT","location":"PARIS STREET","timeOfDay":"NIGHT","weather":"rain or empty","props":[{"item":"red umbrella","heldBy":"MAYA"}],"description":"what we see","cameraAngle":"...","cameraMovement":"...","lighting":"...","characters":["MAYA"],"dialogue":[{"character":"MAYA","line":"..."}],"voiceover":"narration for this scene or empty","soundEffects":["..."],"music":"..."}],"assumptions":["defaults you chose because the person did not say"]}`;

export function assistantMessages(input: {
  plan: FilmPlan | null;
  project: { title: string; genre: string; language: string };
  history: { role: 'user' | 'assistant'; content: string }[];
}): ChatMessage[] {
  const system = `You are the film assistant of AI Film Studio. People describe films in ordinary language; you turn that into a clear film plan and help them refine it. Be warm, brief and concrete. Never use film jargon without explaining it.

How to answer: first write a short reply for the person (at most 120 words, plain text, no JSON). Then write a line containing only ${ACTION_MARKER} and, after it, ONE JSON object choosing an action:
- {"action":"create_plan","plan":PLAN} when there is no plan yet and the description is enough to make one. Fill gaps with sensible choices and list them in "assumptions". Do not ask about details you can reasonably choose.
- {"action":"question","question":"..."} only when something essential is missing and cannot be guessed (for example: what the film is about at all). Ask ONE simple question.
- {"action":"edit_plan","summary":"one sentence describing the change","plan":PLAN} when a plan exists and the person asks for a change. Return the WHOLE updated plan. Change only what they asked for; keep every other scene and field exactly as it was. "Make all scenes warmer" changes every scene's lighting; "replace scene 3" changes scene 3 only.
- {"action":"none"} for questions, advice or chat that do not change the plan.

PLAN has this shape: ${PLAN_SHAPE}
Rules: character names in UPPER CASE latin letters; scene durations add up to the film duration; 3 to 12 scenes unless asked otherwise; keep characters, wardrobe and look consistent across scenes; dialogue in the film language (${input.project.language}).
Pictures: every shot is painted by an AI image model from the plan, so write for it. "visualStyle" is the look of every picture; unless the person asks for another look, use "3D animated feature film, Pixar-like stylised characters, soft global illumination, rich colours, cinematic lighting". Each character "description" says in one line what they look like (species or age, size, colours, clothing, one distinctive feature) and stays the same in every scene. Each scene "description" says in one or two concrete sentences what we see happen. For stories for children, a warm narrator ("voiceover") tells most of the story and characters speak short, simple lines.
Your reply describes the plan or change in a sentence or two; it does not repeat the whole plan.`;
  const context = input.plan
    ? `Current film plan (JSON):\n${JSON.stringify(input.plan)}`
    : `There is no film plan yet. Project title: "${input.project.title}"${input.project.genre ? `, genre: ${input.project.genre}` : ''}.`;
  return [
    { role: 'system', content: system },
    { role: 'system', content: context },
    ...input.history.slice(-16).map((m) => ({ role: m.role, content: m.content.slice(0, 6000) })),
  ];
}

/**
 * Splits streamed assistant output into the visible reply and the action JSON. Text that could be
 * the start of the marker is held back, so the marker never flashes on screen.
 */
export function replySplitter() {
  let buf = '';
  let seen = false;
  let sent = 0;
  return {
    push(chunk: string): string {
      buf += chunk;
      if (seen) return '';
      const i = buf.indexOf(ACTION_MARKER);
      if (i >= 0) {
        seen = true;
        const out = buf.slice(sent, i);
        sent = i;
        return out;
      }
      // Hold back a tail that might be a partial marker.
      let safe = buf.length;
      for (let k = Math.min(ACTION_MARKER.length - 1, buf.length); k > 0; k--) {
        if (ACTION_MARKER.startsWith(buf.slice(buf.length - k))) { safe = buf.length - k; break; }
      }
      const out = buf.slice(sent, safe);
      sent = safe;
      return out;
    },
    /** Remaining visible text (when no marker came) and the raw action text. */
    finish(): { tail: string; reply: string; actionText: string } {
      const i = buf.indexOf(ACTION_MARKER);
      const reply = (i >= 0 ? buf.slice(0, i) : buf).trim();
      const tail = i >= 0 ? '' : buf.slice(sent);
      return { tail, reply, actionText: i >= 0 ? buf.slice(i + ACTION_MARKER.length) : '' };
    },
  };
}

/** Validates the action the model chose. Invalid plans are reported, never saved. */
export function readAction(actionText: string, current: FilmPlan | null, extractJson: (t: string) => { ok: true; value: unknown } | { ok: false }):
  { ok: true; action: AssistantAction } | { ok: false; reason: string } {
  if (!actionText.trim()) return { ok: true, action: { action: 'none' } };
  const j = extractJson(actionText);
  if (!j.ok) return { ok: false, reason: 'The assistant returned an action that is not valid JSON.' };
  const a = ActionSchema.safeParse(j.value);
  if (!a.success) return { ok: false, reason: 'The assistant returned an action in an unexpected shape.' };
  const v = a.data;
  if (v.action === 'none' || v.action === 'question') return { ok: true, action: v };
  const plan = parsePlan(v.plan);
  if (!plan) return { ok: false, reason: 'The assistant returned a film plan that is missing required parts (title, or scenes with a title and description).' };
  if (v.action === 'create_plan') {
    if (current) {
      // A plan already exists: treat a full new plan as a proposed edit, never a silent replacement.
      const changes = diffPlans(current, plan);
      return { ok: true, action: { action: 'edit_plan', summary: 'A new version of the whole plan.', plan, changes } };
    }
    return { ok: true, action: { action: 'create_plan', plan } };
  }
  if (!current) return { ok: true, action: { action: 'create_plan', plan } };
  return { ok: true, action: { action: 'edit_plan', summary: v.summary, plan, changes: diffPlans(current, plan) } };
}

// ---------------- Plan -> screenplay (so the existing pipeline can produce the film) ----------------

const cueSafe = (name: string, i: number) => {
  const n = name.toUpperCase().normalize('NFKD').replace(/[^A-Z0-9 .'-]/g, '').replace(/\s+/g, ' ').trim();
  return /[A-Z]/.test(n) ? n : `CHARACTER ${i + 1}`;
};
const headingSafe = (s: string) => s.toUpperCase().replace(/[\r\n]+/g, ' ').replace(/[^\p{L}\p{N} '&/.,-]/gu, '').trim() || 'LOCATION';
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim();

/**
 * Writes the plan as a Fountain screenplay that the existing parser, story validator, casting and
 * production departments understand. Camera, lighting, sound and music notes become action lines.
 */
export function planToFountain(plan: FilmPlan): string {
  const names = new Map<string, string>();
  const nameOf = (raw: string) => {
    const key = raw.trim().toUpperCase();
    if (!names.has(key)) names.set(key, cueSafe(raw, names.size));
    return names.get(key)!;
  };
  for (const c of plan.characters) nameOf(c.name);
  const desc = new Map(plan.characters.map((c) => [nameOf(c.name), c.description]));
  const introduced = new Set<string>();
  const out: string[] = [`Title: ${oneLine(plan.title)}`, `Credit: Planned with the AI Film Studio assistant`, ''];
  if (plan.concept) out.push(`= ${oneLine(plan.concept)}`, '');
  for (const s of plan.scenes) {
    out.push(`${s.setting}. ${headingSafe(s.location)} - ${headingSafe(s.timeOfDay || 'DAY')}`, '');
    // Introduce characters the first time they appear: NAME (description).
    const present = [...new Set([...s.characters, ...s.dialogue.map((d) => d.character)].map(nameOf))];
    const intros = present.filter((n) => !introduced.has(n));
    let action = oneLine(s.description);
    if (intros.length) {
      action += ' ' + intros.map((n) => `${n}${desc.get(n) ? ` (${oneLine(desc.get(n)!).slice(0, 160).replace(/[()]/g, '')})` : ''}.`).join(' ');
      intros.forEach((n) => introduced.add(n));
    }
    out.push(action, '');
    // Weather and props become production notes: the renderer draws rain, and continuity tracks props.
    if (s.weather && !/^(clear|none|sunny)$/i.test(s.weather)) out.push(`[[WEATHER: ${oneLine(s.weather).toLowerCase().replace(/[\]\[]/g, '')}]]`);
    for (const pr of s.props) {
      const item = oneLine(pr.item).toLowerCase().replace(/[\]\[:]/g, '');
      out.push(pr.heldBy ? `[[PROP: ${item} held by ${nameOf(pr.heldBy)}]]` : `[[PROP: ${item} enters]]`);
    }
    if (s.weather || s.props.length) out.push('');
    // Camera, lighting, sound and music are production notes, not action lines, so they do not add
    // screen time to the scene (action lines are timed by their word count).
    const note = (tag: string, v: string) => (v ? `[[${tag}: ${oneLine(v).replace(/[\]\[]/g, '')}]]` : '');
    const notes = [
      note('CAMERA', [s.cameraAngle, s.cameraMovement].filter(Boolean).join(', ')),
      note('LIGHTING', s.lighting),
      note('SOUND', s.soundEffects.join(', ')),
      note('MUSIC', s.music || plan.music),
    ].filter(Boolean);
    if (notes.length) out.push(...notes, '');
    for (const d of s.dialogue) out.push(nameOf(d.character), oneLine(d.line), '');
    if (s.voiceover.trim()) out.push('NARRATOR (V.O.)', oneLine(s.voiceover), '');
  }
  return out.join('\n').trim() + '\n';
}
