/**
 * Role permissions, model eligibility (licence gate + hardware), hardware tiers, export presets
 * and fair-use quotas. Pure functions shared by the API and the tests.
 */

// ---------------- Roles and permissions ----------------

export const ROLES = ['owner', 'director', 'screenwriter', 'editor', 'character_designer', 'voice_editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'read' | 'comment' | 'edit_story' | 'edit_characters' | 'edit_voices' | 'edit_design' | 'preproduce' | 'render'
  | 'edit_cut' | 'qc' | 'export' | 'manage_members' | 'delete_project' | 'pause' | 'publish';

const MATRIX: Record<Role, Permission[]> = {
  owner: ['read', 'comment', 'edit_story', 'edit_characters', 'edit_voices', 'edit_design', 'preproduce', 'render', 'edit_cut', 'qc', 'export', 'manage_members', 'delete_project', 'pause', 'publish'],
  director: ['read', 'comment', 'edit_story', 'edit_characters', 'edit_voices', 'edit_design', 'preproduce', 'render', 'edit_cut', 'qc', 'export', 'manage_members', 'pause'],
  screenwriter: ['read', 'comment', 'edit_story'],
  editor: ['read', 'comment', 'edit_cut', 'qc', 'export'],
  character_designer: ['read', 'comment', 'edit_characters', 'edit_design'],
  voice_editor: ['read', 'comment', 'edit_voices'],
  viewer: ['read', 'comment'],
};

export function can(role: Role | null | undefined, p: Permission): boolean {
  return Boolean(role && MATRIX[role]?.includes(p));
}

/** Which permission approving/locking a given entity requires. */
export const APPROVAL_PERMISSION: Record<string, Permission> = {
  screenplay: 'edit_story',
  episode: 'preproduce',
  character: 'edit_characters',
  costume: 'edit_characters',
  voice: 'edit_voices',
  location: 'edit_design',
  'plan:breakdown': 'preproduce',
  'plan:design': 'edit_design',
  'plan:costume': 'edit_characters',
  'plan:performance': 'preproduce',
  'plan:camera': 'preproduce',
  'plan:sound': 'edit_voices',
  'plan:storyboard': 'preproduce',
  'plan:edit': 'edit_cut',
  scene: 'preproduce',
  film: 'preproduce',
};

// ---------------- Hardware tiers ----------------

export interface Hardware {
  gpus: { name: string; vramGb: number; driver?: string }[];
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  diskFreeGb: number;
  os: string;
  tools: Record<string, boolean>; // ffmpeg, ffprobe, espeak, kokoro, python ...
}

export type Tier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';

export function tierOf(hw: Hardware): Tier {
  const v = Math.max(0, ...hw.gpus.map((g) => g.vramGb));
  if (v >= 40) return 'T4';
  if (v >= 20) return 'T3';
  if (v >= 11) return 'T2';
  if (v >= 6) return 'T1';
  return 'T0';
}

export function capabilitiesOf(hw: Hardware): string[] {
  const caps: string[] = [];
  const tier = tierOf(hw);
  if (hw.tools.ffmpeg && hw.tools.ffprobe) caps.push('ffmpeg', 'animatic', 'mix', 'export', 'measure');
  // Older workers do not know the storybook renderer, so it needs the worker to say it does.
  if (hw.tools.ffmpeg && hw.tools.ffprobe && hw.tools.storybook) caps.push('storybook');
  if (hw.tools.kokoro) caps.push('tts:kokoro');
  if (hw.tools.piper) caps.push('tts:piper');
  if (hw.tools.espeak) caps.push('tts:espeak');
  if (hw.tools.whisper) caps.push('asr:whisper');
  if (tier !== 'T0') caps.push('gpu');
  // GPU model capabilities are advertised only when the worker reports an installed runner for them.
  // A GPU alone does not mean the worker can generate AI video: without a runner it renders animatics.
  const gpuTier = ['T2', 'T3', 'T4'].includes(tier);
  if (gpuTier && hw.tools.videoRunner) caps.push('video:i2v');
  if (gpuTier && hw.tools.imageRunner) caps.push('image:t2i');
  if (gpuTier && hw.tools.lipsyncRunner) caps.push('lipsync');
  return caps;
}

// ---------------- Model eligibility ----------------

export interface ModelRecord {
  id: string;
  name: string;
  task: string;
  enabled: boolean;
  commercial_use: 'yes' | 'no' | 'conditional' | 'unknown';
  licence_verified: boolean;
  min_vram_gb: number;
  min_ram_gb: number;
  runs_on: 'api' | 'worker';
  fallback_id?: string | null;
}

export function modelEligible(m: ModelRecord, opts: { commercial: boolean; hw?: Hardware }): { ok: boolean; reason: string } {
  if (!m.enabled) return { ok: false, reason: 'Model is disabled' };
  if (!m.licence_verified) return { ok: false, reason: 'Licence not verified by an administrator' };
  if (opts.commercial && m.commercial_use === 'no') return { ok: false, reason: 'Licence does not allow commercial use and this project is commercial' };
  if (opts.commercial && m.commercial_use === 'unknown') return { ok: false, reason: 'Commercial use of this licence is unknown' };
  if (m.runs_on === 'worker' && opts.hw) {
    const vram = Math.max(0, ...opts.hw.gpus.map((g) => g.vramGb));
    if (m.min_vram_gb > vram) return { ok: false, reason: `Needs ${m.min_vram_gb} GB GPU memory, worker has ${vram} GB` };
    if (m.min_ram_gb > opts.hw.ramGb) return { ok: false, reason: `Needs ${m.min_ram_gb} GB RAM, worker has ${opts.hw.ramGb} GB` };
  }
  return { ok: true, reason: 'Eligible' };
}

/** Picks the first eligible model for a task, following fallback links. */
export function selectModel(models: ModelRecord[], task: string, opts: { commercial: boolean; hw?: Hardware }): { model: ModelRecord | null; tried: { id: string; reason: string }[] } {
  const byId = new Map(models.map((m) => [m.id, m]));
  const tried: { id: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const start of models.filter((m) => m.task === task)) {
    let cur: ModelRecord | undefined = start;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const e = modelEligible(cur, opts);
      if (e.ok) return { model: cur, tried };
      tried.push({ id: cur.id, reason: e.reason });
      cur = cur.fallback_id ? byId.get(cur.fallback_id) : undefined;
    }
  }
  return { model: null, tried };
}

// ---------------- Export presets ----------------

export const ASPECTS: Record<string, [number, number]> = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:3': [4, 3], '21:9': [21, 9], '4:5': [4, 5] };
export const RESOLUTIONS: Record<string, number> = { '480p': 480, '720p': 720, '1080p': 1080, '1440p': 1440, '2160p': 2160 };
export const FPS = [24, 25, 30, 60] as const;
export const FORMATS = { mp4: { v: 'libx264', a: 'aac', s: 'mov_text', ext: 'mp4' }, mkv: { v: 'libx264', a: 'aac', s: 'srt', ext: 'mkv' }, webm: { v: 'libvpx-vp9', a: 'libopus', s: 'webvtt', ext: 'webm' } } as const;

export interface ExportSettings {
  format: keyof typeof FORMATS;
  aspect: string; // key of ASPECTS or "W:H"
  resolution: keyof typeof RESOLUTIONS;
  fps: (typeof FPS)[number];
  audioTracks: string[]; // language codes, in order
  subtitles: string[]; // language codes
  burnSubtitles: boolean;
  stems: boolean;
  platform?: string;
}

/** Frame size for an aspect ratio at a resolution class: the short side equals the resolution, both even. */
export function frameSize(aspect: string, resolution: string): { width: number; height: number } {
  const [aw, ah] = ASPECTS[aspect] ?? parseAspect(aspect);
  const short = RESOLUTIONS[resolution] ?? 1080;
  const even = (n: number) => Math.round(n / 2) * 2;
  if (aw >= ah) return { width: even((short * aw) / ah), height: short };
  return { width: short, height: even((short * ah) / aw) };
}

export function parseAspect(a: string): [number, number] {
  const m = /^(\d{1,2}(?:\.\d+)?):(\d{1,2}(?:\.\d+)?)$/.exec(a);
  if (!m) throw new Error(`Invalid aspect ratio "${a}". Use a form like 16:9.`);
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w <= 0 || h <= 0 || w / h > 4 || h / w > 4) throw new Error('Aspect ratio must be between 1:4 and 4:1.');
  return [w, h];
}

export const PLATFORM_PRESETS: Record<string, Partial<ExportSettings> & { label: string }> = {
  youtube: { label: 'YouTube (16:9 1080p)', aspect: '16:9', resolution: '1080p', fps: 24, format: 'mp4' },
  youtube_shorts: { label: 'YouTube Shorts / Reels (9:16 1080p)', aspect: '9:16', resolution: '1080p', fps: 30, format: 'mp4' },
  instagram_feed: { label: 'Instagram feed (4:5)', aspect: '4:5', resolution: '1080p', fps: 30, format: 'mp4' },
  square: { label: 'Square (1:1)', aspect: '1:1', resolution: '1080p', fps: 30, format: 'mp4' },
  tv_4_3: { label: 'Classic TV (4:3)', aspect: '4:3', resolution: '720p', fps: 25, format: 'mp4' },
  whatsapp: { label: 'WhatsApp (16:9 720p, small file)', aspect: '16:9', resolution: '720p', fps: 25, format: 'mp4' },
};

/** Max resolution a worker tier can export (CPU can still encode 1080p; 4K needs more). */
export function maxResolutionFor(tier: Tier): keyof typeof RESOLUTIONS {
  return tier === 'T3' || tier === 'T4' ? '2160p' : tier === 'T2' ? '1440p' : '1080p';
}

// ---------------- Fair use (transparent, free) ----------------

export const FAIR_USE = {
  rendersPerDay: 60,
  exportsPerDay: 20,
  aiCallsPerHour: 120,
  storageMbPerUser: 1500,
  maxSceneSeconds: 600,
  idleProjectDays: 180, // after this the project is archived (never deleted) and renders can be regenerated
  note: 'All features are free. These limits keep the shared free infrastructure fair for everyone; they are shown to every user and never unlocked by payment.',
};
