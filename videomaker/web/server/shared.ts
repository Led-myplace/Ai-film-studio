// Choices and prices shared by the website, the API and (by name) the PC program in ../agent.
export const ASPECTS = { '9:16': 'Vertical', '16:9': 'Wide', '1:1': 'Square' } as const;
export const DURATIONS = [15, 30, 45, 60, 90] as const;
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
export const MUSIC = { auto: 'Match the story', calm: 'Calm', happy: 'Happy', epic: 'Epic', sad: 'Sad', tense: 'Tense', none: 'No music' } as const;
export const MOTION = { characters: 'Characters move', camera: 'Still pictures, moving camera (faster)' } as const;
export const CAPTIONS = { bold: 'Bold, word by word', plain: 'Plain subtitles', none: 'No captions' } as const;

export interface Options {
  aspect: keyof typeof ASPECTS; seconds: number; resolution: keyof typeof RESOLUTIONS; style: keyof typeof STYLES;
  voice: keyof typeof VOICES; music: keyof typeof MUSIC; captions: keyof typeof CAPTIONS; motion: keyof typeof MOTION;
}
export const DEFAULTS: Options = { aspect: '9:16', seconds: 30, resolution: '720p', style: 'cinematic', voice: 'af_heart', music: 'auto', captions: 'bold', motion: 'characters' };

export const MAX_PROMPT = 1000, MAX_SCRIPT = 1800;
/** About how long a script takes to read aloud. */
export const scriptSeconds = (text: string) => Math.max(5, Math.round((text.trim().split(/\s+/).filter(Boolean).length / 2.5)));
/** 1 credit per 5 seconds, half as much again for 1080p. */
export const price = (seconds: number, resolution: string) => Math.ceil(Math.ceil(seconds / 5) * (resolution === '1080p' ? 1.5 : 1));

export const SETTINGS = {
  siteName: 'Promptreel', signupsOpen: true, guestsOpen: true, paused: false, pauseNote: '',
  starterCredits: 50, guestCredits: 12, maxActivePerUser: 2, maxSeconds: 60, maxPerDay: 20,
  keepDays: 14, storageMb: 800, allow1080p: true,
};
export type Settings = typeof SETTINGS;
