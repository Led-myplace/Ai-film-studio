import type { Env } from './env';
import { fail } from './util';

/**
 * Text-to-image for the storybook renderer. Render workers ask the server for a picture and get the
 * image bytes back, so no key ever leaves the server. Providers, in order:
 *  1. Cloudflare Workers AI (FLUX.1 [schnell]) with CF_AI_ACCOUNT_ID + CF_AI_TOKEN: free daily allowance
 *     on the Cloudflare account that already hosts the app.
 *  2. NVIDIA's hosted image models with NVIDIA_API_KEY. In December 2026 NVIDIA's FLUX.2 [klein]
 *     endpoint marked every picture as filtered (blank image), so it is only a fallback.
 */
const DEFAULT_BASE = 'https://ai.api.nvidia.com/v1/genai';
const TIMEOUT_MS = 120_000;

export type Aspect = '16:9' | '9:16' | '1:1' | '4:3';
const SQUARE: Record<Aspect, [number, number]> = { '16:9': [1024, 1024], '9:16': [1024, 1024], '1:1': [1024, 1024], '4:3': [1024, 1024] };
/** Models tried in order. FLUX.2 [klein] takes film-friendly sizes; the FLUX.1 endpoints accept 1024x1024 (cropped later). */
// FLUX.2 [klein] on NVIDIA rejects a seed (HTTP 422 extra_forbidden), so it is sent without one.
export const IMAGE_MODELS: { id: string; sizes: Record<Aspect, [number, number]>; extra: Record<string, unknown>; seed?: false }[] = [
  { id: 'black-forest-labs/flux.2-klein-4b', sizes: { '16:9': [1248, 832], '9:16': [832, 1248], '1:1': [1024, 1024], '4:3': [1248, 832] }, extra: { steps: 4 }, seed: false },
  { id: 'black-forest-labs/flux.1-dev', sizes: SQUARE, extra: { mode: 'base', cfg_scale: 3.5, steps: 30 } },
  { id: 'black-forest-labs/flux.1-schnell', sizes: SQUARE, extra: { steps: 4 } },
];

export interface ImageResult {
  base64: string;
  mime: string;
  model: string;
  seed: number;
  width: number;
  height: number;
  /** True only when the picture came from the local test stub (placeholder, not AI-generated). */
  mock: boolean;
}

function base(env: Env) {
  if (env.NVIDIA_IMAGE_BASE_URL) return env.NVIDIA_IMAGE_BASE_URL.replace(/\/$/, '');
  // Tests point NVIDIA_BASE_URL at a local stub; image calls follow it so no real credits are used.
  if (env.NVIDIA_BASE_URL) return `${env.NVIDIA_BASE_URL.replace(/\/$/, '')}/genai`;
  return DEFAULT_BASE;
}

export function cloudflareImagesConfigured(env: Env) {
  return Boolean(env.CF_AI_ACCOUNT_ID?.trim() && env.CF_AI_TOKEN?.trim());
}

export function imagesConfigured(env: Env) {
  return cloudflareImagesConfigured(env) || Boolean(env.NVIDIA_API_KEY && env.NVIDIA_API_KEY.trim());
}

const CF_MODEL = '@cf/black-forest-labs/flux-1-schnell';

/** Cloudflare Workers AI REST API. FLUX.1 [schnell] there makes 1024x1024 JPEGs (cropped to the frame later). */
async function generateCloudflare(env: Env, input: { prompt: string; seed: number }): Promise<ImageResult> {
  const base = (env.CF_AI_BASE_URL || 'https://api.cloudflare.com/client/v4').replace(/\/$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${base}/accounts/${encodeURIComponent(env.CF_AI_ACCOUNT_ID!.trim())}/ai/run/${CF_MODEL}`, {
      method: 'POST', signal: ctrl.signal,
      headers: { authorization: `Bearer ${env.CF_AI_TOKEN!.trim()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: input.prompt.slice(0, 2000), steps: 6, seed: (input.seed >>> 0) || 1 }),
    });
  } catch (e) {
    throw new Error(ctrl.signal.aborted ? 'Cloudflare Workers AI took too long' : `could not reach Cloudflare Workers AI (${e instanceof Error ? e.message : e})`);
  } finally { clearTimeout(timer); }
  const data = (await res.json().catch(() => null)) as { success?: boolean; result?: { image?: string }; errors?: { message?: string; code?: number }[]; mock?: boolean } | null;
  if (res.status === 401 || res.status === 403) throw new Error('Cloudflare refused the Workers AI token (check CF_AI_TOKEN has the Workers AI permission)');
  if (res.status === 429 || /neuron|quota|limit/i.test(data?.errors?.[0]?.message ?? '')) throw new Error("Cloudflare Workers AI's free daily allowance is used up; it resets at 00:00 UTC");
  if (!res.ok || !data?.result?.image) throw new Error(`Cloudflare Workers AI failed (HTTP ${res.status}${data?.errors?.[0]?.message ? `: ${data.errors[0].message.slice(0, 160)}` : ''})`);
  const isStub = Boolean(env.CF_AI_BASE_URL);
  return { base64: data.result.image, mime: data.result.image.startsWith('iVBOR') ? 'image/png' : 'image/jpeg', model: `cloudflare:${CF_MODEL}`, seed: input.seed, width: 1024, height: 1024, mock: isStub && Boolean(data.mock) };
}

/** Studio and brand names can trip the image service's safety filter; describe the look instead. */
export function cleanPrompt(p: string) {
  return p.replace(/\b(pixar|disney|dreamworks|ghibli|illumination)(['’]s)?([- ](like|style|styled))?\b/gi, 'stylised').replace(/\s+/g, ' ').trim();
}

export async function generateImage(env: Env, input: { prompt: string; aspect: Aspect; seed: number; simplerPrompt?: string }): Promise<ImageResult> {
  let cfError = '';
  if (cloudflareImagesConfigured(env)) {
    try { return await generateCloudflare(env, { prompt: cleanPrompt(input.prompt), seed: input.seed }); } catch (e) { cfError = e instanceof Error ? e.message : String(e); }
    if (!env.NVIDIA_API_KEY?.trim()) fail(502, `AI pictures are unavailable: ${cfError}.`, 'images_unavailable');
  }
  try {
    return await generateOnce(env, { ...input, prompt: cleanPrompt(input.prompt) });
  } catch (e) {
    // A blocked picture is retried once with a plainer description (look, framing and who is in it).
    const code = (e as { res?: Response }).res?.status;
    if (code === 422 && input.simplerPrompt && /blocked/.test(await (e as { res: Response }).res.clone().text().catch(() => ''))) return generateOnce(env, { ...input, prompt: cleanPrompt(input.simplerPrompt) });
    if (cfError) fail(502, `AI pictures are unavailable: ${cfError}; the NVIDIA fallback failed too.`, 'images_unavailable');
    throw e;
  }
}

async function generateOnce(env: Env, input: { prompt: string; aspect: Aspect; seed: number }): Promise<ImageResult> {
  if (!imagesConfigured(env)) fail(503, 'AI pictures need the NVIDIA API key (NVIDIA_API_KEY) on the server.', 'ai_not_configured');
  const isStub = base(env) !== DEFAULT_BASE;
  const models = env.NVIDIA_IMAGE_MODEL ? IMAGE_MODELS.filter((m) => m.id === env.NVIDIA_IMAGE_MODEL) : IMAGE_MODELS;
  const errors: string[] = [];
  let lastErr = '';
  for (const m of models.length ? models : IMAGE_MODELS) {
    if (lastErr) errors.push(lastErr);
    lastErr = '';
    const [width, height] = m.sizes[input.aspect] ?? m.sizes['16:9'];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${base(env)}/${m.id}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${env.NVIDIA_API_KEY}`, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: input.prompt.slice(0, 800), width, height, ...(m.seed === false ? {} : { seed: input.seed >>> 0 }), ...m.extra }),
      });
    } catch (e) {
      clearTimeout(timer);
      lastErr = ctrl.signal.aborted ? 'the image service took too long' : `could not reach the image service (${e instanceof Error ? e.message : e})`;
      continue;
    }
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) fail(502, 'NVIDIA refused the API key for image generation. Check NVIDIA_API_KEY.', 'ai_auth');
    if (res.status === 429) fail(429, 'The NVIDIA image service is rate limiting this key. Try again in a minute.', 'rate_limited');
    // 404 "Function not found for account" / 410 retired / 422 size not accepted: try the next model.
    if (res.status === 404 || res.status === 410 || res.status === 422 || res.status === 400) {
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
      lastErr = `${m.id} is not available to this key (HTTP ${res.status}${detail ? `: ${detail}` : ''})`;
      continue;
    }
    if (!res.ok) { lastErr = `the image service failed (HTTP ${res.status})`; continue; }
    const data = (await res.json().catch(() => null)) as { artifacts?: { base64?: string; finishReason?: string; seed?: number; mock?: boolean }[] } | null;
    const a = data?.artifacts?.[0];
    if (a?.finishReason === 'CONTENT_FILTERED') fail(422, 'The image service blocked this picture as unsafe. Change the scene description and try again.', 'content_filtered');
    if (!a?.base64 || (a.finishReason && a.finishReason !== 'SUCCESS')) { lastErr = 'the image service returned no picture'; continue; }
    const mime = a.base64.startsWith('iVBOR') ? 'image/png' : 'image/jpeg';
    return { base64: a.base64, mime, model: m.id, seed: a.seed ?? input.seed, width, height, mock: isStub && Boolean(a.mock) };
  }
  if (lastErr) errors.push(lastErr);
  fail(502, `AI pictures are unavailable: ${errors.join('; ') || 'no image model answered'}.`, 'images_unavailable');
}

/** The look of the "3D storybook" renderer, used when the plan names no visual style. */
export const DEFAULT_STORYBOOK_STYLE = '3D animated feature film still, stylised cartoon characters with big expressive eyes, soft global illumination, rich saturated colours, cinematic depth of field, highly detailed, 4k';
