import { z } from 'zod';
import type { Env } from './env';
import { now, safeJson } from './util';

export const settingsSchema = z.object({
  theme: z.enum(['dark', 'light']).default('dark'),
  accent: z.enum(['blue', 'purple', 'cyan', 'emerald', 'rose', 'amber']).default('blue'),
  fontSize: z.enum(['sm', 'md', 'lg', 'xl']).default('md'),
  uiLanguage: z.enum(['en', 'hi']).default('en'),
  highContrast: z.boolean().default(false),
  reduceMotion: z.boolean().default(false),
  captions: z.boolean().default(true),
  sidebarCollapsed: z.boolean().default(false),
  sidebarShowLabels: z.boolean().default(true),
  ai: z
    .object({
      model: z.string().max(120).default(''),
      maxTokens: z.number().int().min(128).max(8192).default(1500),
      temperature: z.number().min(0).max(1.5).default(0.6),
      responseLength: z.enum(['short', 'medium', 'long']).default('medium'),
      systemPrompt: z.string().max(4000).default(''),
      memoryEnabled: z.boolean().default(true),
      smartRouting: z.boolean().default(true),
    })
    .default({
      model: '', maxTokens: 1500, temperature: 0.6, responseLength: 'medium', systemPrompt: '', memoryEnabled: true, smartRouting: true,
    }),
});

export type Settings = z.infer<typeof settingsSchema>;

export function normalizeSettings(raw: unknown): Settings {
  const r = settingsSchema.safeParse(raw ?? {});
  if (r.success) return r.data;
  // Partially invalid stored settings: fall back field by field.
  const base = settingsSchema.parse({});
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  for (const k of Object.keys(base) as (keyof Settings)[]) {
    const field = settingsSchema.shape[k].safeParse(obj[k]);
    if (field.success) (base as Record<string, unknown>)[k] = field.data;
  }
  return base;
}

export async function getSettings(env: Env, userId: string): Promise<Settings> {
  const row = await env.DB.prepare('SELECT settings FROM user_settings WHERE user_id = ?').bind(userId).first<{ settings: string }>();
  return normalizeSettings(safeJson(row?.settings, {}));
}

export async function saveSettings(env: Env, userId: string, s: Settings) {
  await env.DB.prepare(
    `INSERT INTO user_settings (user_id, settings, layout, updated_at) VALUES (?, ?, '{}', ?)
     ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
  )
    .bind(userId, JSON.stringify(s), now())
    .run();
}

export function lengthGuidance(s: Settings): string {
  return s.ai.responseLength === 'short'
    ? 'Keep answers brief and to the point.'
    : s.ai.responseLength === 'long'
      ? 'Give thorough, detailed answers.'
      : 'Give clear answers of moderate length.';
}
