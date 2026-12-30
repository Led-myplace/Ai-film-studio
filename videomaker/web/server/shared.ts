// Choices and prices shared by the website, the API and (by name) the PC program in ../agent.
export const ASPECTS = { '9:16': 'Vertical', '16:9': 'Wide', '1:1': 'Square' } as const;
export const RESOLUTIONS = { '720p': '720p', '1080p': '1080p' } as const;
export const STYLES = {
  '3d': '3D animated film', cinematic: 'Cinematic', photo: 'Realistic photo', anime: 'Anime', comic: 'Comic book',
  watercolor: 'Watercolour storybook', clay: 'Clay models', product: 'Product advert',
} as const;
export const VOICES = {
  af_heart: 'Heart, warm US woman', af_bella: 'Bella, lively US woman', af_nicole: 'Nicole, soft US woman',
  am_michael: 'Michael, calm US man', am_fenrir: 'Fenrir, deep US man', am_puck: 'Puck, playful US man',
  bf_emma: 'Emma, clear British woman', bm_george: 'George, British storyteller', bm_fable: 'Fable, bright British man',
} as const;

/** The few facts that the queue and the price need. The look, voice, music, story and cast are chosen on the PC. */
export interface Options { aspect: keyof typeof ASPECTS; seconds: number; resolution: keyof typeof RESOLUTIONS; music: 'auto' | 'none'; captions: 'bold' | 'none' }

export const MAX_PROMPT = 4000;
const DEFAULT_SECONDS = 30, SHORTEST = 10;
const LENGTH = String.raw`(\d{1,3}(?:\.\d)?)\s*-?\s*(s|secs?|seconds?|m|mins?|minutes?)\b`;
const FILM = '(?:videos?|films?|movies?|clips?|ads?|adverts?|advertisements?|commercials?|reels?|shorts?|stor(?:y|ies)|trailers?|animations?|cartoons?)';
/**
 * What the prompt itself says about length, shape and so on. Whatever it leaves out gets a sensible value, so nobody is ever asked.
 * `before` holds the values of the video that the prompt changes, as in "make it 20 seconds" or "now in landscape".
 */
export function readPrompt(prompt: string, maxSeconds: number, allow1080p: boolean, before?: Options): Options {
  const t = prompt.toLowerCase().replace(/[‐‑–—]/g, '-'), secs = (n: string, unit: string) => Number(n) * (unit.startsWith('m') ? 60 : 1);
  const said = t.match(new RegExp(String.raw`\b(?:duration|length|runtime|run time)\b\D{0,15}${LENGTH}`))
    ?? t.match(new RegExp(String.raw`(?<![\d-])${LENGTH}(?:\s+long)?(?:[\s,]+[\w'’-]+){0,5}?[\s,]+${FILM}\b`))
    ?? t.match(new RegExp(String.raw`\b${FILM}\b[^.!?\n]{0,40}?(?<![\d-])${LENGTH}`))
    ?? (before ? t.match(new RegExp(String.raw`\b(?:make it|to|only|just|be)\s+(?:be\s+)?${LENGTH}`)) : null);
  // A list of scenes with times, such as "Scene 4 (12-15 sec)", ends where the video ends.
  const ends = [...t.matchAll(new RegExp(String.raw`\b\d{1,3}\s*(?:s|secs?|seconds?)?\s*(?:-|to)\s*${LENGTH}`, 'g'))].map((m) => secs(m[1]!, m[2]!));
  const usual = !before ? DEFAULT_SECONDS : /\bshorter\b/.test(t) ? before.seconds * 0.6 : /\blonger\b/.test(t) ? before.seconds * 1.5 : before.seconds;
  const wanted = said ? secs(said[1]!, said[2]!) : ends.length > 1 ? Math.max(...ends) : usual;
  const noun = before ? '' : String.raw`\s+(?:video|format|orientation|mode|film|frame)`, is = (r: string) => new RegExp(String.raw`\b(?:${r})\b`).test(t);
  const aspect = is(String.raw`9\s*[:x]\s*16`) ? '9:16' : is(String.raw`16\s*[:x]\s*9|(?:landscape|horizontal|widescreen)${noun}`) ? '16:9' : is(String.raw`1\s*:\s*1|square${noun}`) ? '1:1' : is(`vertical${noun}`) ? '9:16' : before?.aspect ?? '9:16';
  return {
    aspect,
    seconds: Math.round(Math.min(maxSeconds, Math.max(Math.min(SHORTEST, maxSeconds), wanted))),
    resolution: allow1080p && (is('1080p?|full hd|4k') || before?.resolution === '1080p') ? '1080p' : '720p',
    music: is('(?:no|without(?: any)?|remove(?: the)?) (?:background )?music') ? 'none' : is('music') ? 'auto' : before?.music ?? 'auto',
    captions: is('(?:no|without(?: any)?|remove(?: the)?) (?:captions?|subtitles?)') ? 'none' : is('captions?|subtitles?') ? 'bold' : before?.captions ?? 'bold',
  };
}
/** 1 credit per 5 seconds, half as much again for 1080p. */
export const price = (seconds: number, resolution: string) => Math.ceil(Math.ceil(seconds / 5) * (resolution === '1080p' ? 1.5 : 1));

export const SETTINGS = {
  siteName: 'Promptreel', signupsOpen: true, guestsOpen: true, paused: false, pauseNote: '',
  starterCredits: 50, guestCredits: 12, maxActivePerUser: 2, maxSeconds: 60, maxPerDay: 20,
  keepDays: 14, storageMb: 800, allow1080p: true,
};
export type Settings = typeof SETTINGS;
