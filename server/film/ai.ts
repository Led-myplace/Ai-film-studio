/**
 * LLM-backed departments (NVIDIA API). Every output is labelled source = "ai", validated with
 * zod, and saved as a proposal the user approves. If the AI service is unavailable the call
 * fails with the real reason; nothing is invented in its place.
 */
import { z } from 'zod';
import type { Env } from '../env';
import { chatComplete, chatJson } from '../nvidia';
import { fail } from '../util';
import type { CharacterIdentity, StoryIssue } from './types';

const FOUNTAIN_GUIDE = `Write in Fountain screenplay format:
- Scene headings like "INT. LOCATION - DAY" or "EXT. LOCATION - NIGHT".
- Introduce each character the first time in an action line as NAME (age, short description).
- Character cues in UPPER CASE on their own line, then dialogue; parentheticals like (angrily) on their own line.
- Mark acts with "# Act 1", "# Act 2", "# Act 3".
- Use these production notes where relevant, each on its own line:
  [[PROP: object enters]] [[PROP: object held by NAME]] [[PROP: object exits]] [[COSTUME: NAME description]]
  [[STATUS: NAME injured|dead|missing]] [[FORESHADOW: key]] [[PAYOFF: key]] [[TWIST: text]] [[FLASHBACK]]
  [[ARC: NAME stage]] [[STORYLINE: name]] [[WEATHER: rain]] [[CLIFFHANGER]]
Output ONLY the screenplay text, no commentary.`;

export async function writeScreenplay(env: Env, input: { title: string; idea: string; genre: string; language: string; format: 'film' | 'series'; episode: number; isFinale: boolean; minutes: number; previously?: string; castNotes?: string }) {
  const lang = input.language === 'hi' ? 'Hindi (dialogue in Devanagari script; scene headings and notes in English)' : input.language === 'en' ? 'English' : input.language;
  const series = input.format === 'series'
    ? `This is episode ${input.episode} of a web series.${input.isFinale ? ' It is the season finale: resolve the main storyline and all foreshadowing.' : ' End on a cliffhanger and mark it [[CLIFFHANGER]].'}${input.previously ? ` Previously: ${input.previously}` : ''}`
    : 'This is a complete short film with a three-act structure and a clear resolution.';
  const res = await chatComplete(env, [
    { role: 'system', content: `You are the AI Writer of a film studio. You write original, logical, emotionally truthful screenplays with a three-act structure, character arcs, conflict, setups and payoffs, and natural dialogue. ${FOUNTAIN_GUIDE}` },
    { role: 'user', content: `Title: ${input.title}\nGenre: ${input.genre || 'drama'}\nLanguage: ${lang}\nTarget length: about ${input.minutes} minutes (roughly ${Math.max(3, Math.round(input.minutes * 1.2))} scenes).\n${series}\n${input.castNotes ? `Existing cast to reuse: ${input.castNotes}\n` : ''}Idea: ${input.idea}` },
  ], { maxTokens: 6000, temperature: 0.8 });
  const text = res.content.replace(/^```[a-z]*\n?|```$/g, '').trim();
  if (!/(INT|EXT)\.?\s/.test(text)) fail(502, 'The AI Writer did not return a usable screenplay (no scene headings). Please try again.', 'ai_bad_output');
  return { body: text, model: res.model, notice: res.notice };
}

const ReviewSchema = z.object({
  issues: z.array(z.object({
    severity: z.enum(['critical', 'major', 'minor', 'info']),
    kind: z.string().max(60),
    message: z.string().max(500),
    scene: z.number().int().optional().nullable(),
  })).max(30),
});

/** AI story review: plot holes, logic, character motivation. Merged with the rules-based report. */
export async function reviewStory(env: Env, body: string): Promise<StoryIssue[]> {
  const { data } = await chatJson<unknown>(env, [
    { role: 'system', content: 'You are a professional script editor. Find plot holes, contradictory events, unexplained character changes, illogical dialogue and unresolved storylines. Be specific and cite scene numbers (count scene headings from 1). Do not praise. Return ONLY valid JSON: {"issues":[{"severity":"critical|major|minor|info","kind":"plot_hole|contradiction|motivation|dialogue_logic|pacing|unresolved","message":"...","scene":3}]}' },
    { role: 'user', content: body.slice(0, 60_000) },
  ], { maxTokens: 3000, temperature: 0.2 });
  const parsed = ReviewSchema.safeParse(data);
  if (!parsed.success) fail(502, 'The AI review returned data in an unexpected shape. The rules-based validation still ran.', 'ai_bad_output');
  return parsed.data.issues.map((i) => ({ severity: i.severity, kind: `ai_${i.kind}`, message: i.message, scene: i.scene ?? undefined, source: 'ai' as const }));
}

const EnrichSchema = z.object({
  characters: z.array(z.object({
    name: z.string(),
    faceDescription: z.string().max(400),
    hairstyle: z.string().max(80).optional(),
    body: z.string().max(80).optional(),
    personality: z.array(z.string().max(40)).max(6),
    emotionalTraits: z.array(z.string().max(60)).max(6),
    visualTraits: z.array(z.string().max(60)).max(6),
    history: z.string().max(600),
  })),
});

/** AI Casting Director: richer appearance/personality for proposals that are not yet approved. */
export async function enrichCast(env: Env, script: string, names: string[], era: string): Promise<Record<string, Partial<CharacterIdentity>>> {
  if (!names.length) return {};
  const { data } = await chatJson<unknown>(env, [
    { role: 'system', content: `You are a casting director. For each named character, design a consistent on-screen look and personality that fits the script and the ${era} setting. Describe faces in neutral, respectful terms. Return ONLY valid JSON: {"characters":[{"name":"RAVI","faceDescription":"...","hairstyle":"...","body":"...","personality":["..."],"emotionalTraits":["..."],"visualTraits":["..."],"history":"..."}]}` },
    { role: 'user', content: `Characters: ${names.join(', ')}\n\nScript:\n${script.slice(0, 40_000)}` },
  ], { maxTokens: 3000, temperature: 0.5 });
  const parsed = EnrichSchema.safeParse(data);
  if (!parsed.success) fail(502, 'The AI casting pass returned data in an unexpected shape. The rules-based cast was kept.', 'ai_bad_output');
  const out: Record<string, Partial<CharacterIdentity>> = {};
  for (const c of parsed.data.characters) if (names.includes(c.name.toUpperCase())) out[c.name.toUpperCase()] = { ...c, name: undefined } as Partial<CharacterIdentity>;
  return out;
}

/** Translates dialogue lines for dual-language audio and subtitles. */
export async function translateLines(env: Env, lines: { id: string; text: string }[], target: string): Promise<Record<string, string>> {
  if (!lines.length) return {};
  const { data } = await chatJson<{ lines?: { id: string; text: string }[] }>(env, [
    { role: 'system', content: `Translate film dialogue into ${target === 'hi' ? 'Hindi (Devanagari)' : target}. Keep tone, emotion and length similar so it can be dubbed. Return ONLY valid JSON: {"lines":[{"id":"...","text":"..."}]}` },
    { role: 'user', content: JSON.stringify({ lines }) },
  ], { maxTokens: 4000, temperature: 0.2 });
  const out: Record<string, string> = {};
  for (const l of data?.lines ?? []) if (typeof l?.id === 'string' && typeof l?.text === 'string') out[l.id] = l.text.slice(0, 1000);
  return out;
}
