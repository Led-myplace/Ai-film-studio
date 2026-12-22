import type { Env } from './env';
import { fail } from './util';

/** OpenAI-compatible NVIDIA API (build.nvidia.com). The key never leaves the server. */
const DEFAULT_BASE = 'https://integrate.api.nvidia.com/v1';
const TIMEOUT_MS = 90_000;

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export interface AiOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /** Report a retired model instead of switching to another one. */
  noFallback?: boolean;
}

export interface AiResult {
  content: string;
  model: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  latencyMs: number;
  /** Set when the requested model was unavailable and another model answered. */
  requestedModel?: string;
  notice?: string;
}

function base(env: Env) {
  // NVIDIA_BASE_URL exists only so automated tests can point at a local stub. Production uses NVIDIA directly.
  return (env.NVIDIA_BASE_URL || DEFAULT_BASE).replace(/\/$/, '');
}

export function aiConfigured(env: Env) {
  return Boolean(env.NVIDIA_API_KEY && env.NVIDIA_API_KEY.trim());
}

/**
 * NVIDIA retires hosted models regularly (HTTP 410 "end of life"). The default below is only a
 * starting point: when a model is retired or missing, the app discovers a working model from
 * NVIDIA's live /models list (preferring these, in order) and remembers it.
 */
export const PREFERRED_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'nvidia/nemotron-3-super-120b-a12b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
];

export function defaultModel(env: Env) {
  return env.NVIDIA_DEFAULT_MODEL || PREFERRED_MODELS[0];
}

// Per-isolate memory of model health. Never contains secrets.
const goneModels = new Map<string, string>(); // model -> reason shown to the owner
let workingModel: string | null = null;

export function modelHealth(env: Env) {
  return { activeModel: workingModel, retiredModels: [...goneModels.entries()].map(([id, reason]) => ({ id, reason })), defaultModel: defaultModel(env) };
}

function requireKey(env: Env): string {
  if (!aiConfigured(env)) {
    fail(
      503,
      'The AI service is not configured yet. Add NVIDIA_API_KEY as a secret in your Cloudflare Pages project settings, then redeploy.',
      'ai_not_configured',
    );
  }
  return env.NVIDIA_API_KEY!.trim();
}

function mapError(status: number, detail: string, model?: string): never {
  const d = detail.slice(0, 300);
  const m = model ? `"${model}"` : 'The selected model';
  if (status === 401 || status === 403)
    fail(502, `NVIDIA rejected the API key (HTTP ${status}, unauthorized). Check NVIDIA_API_KEY in Cloudflare settings.${d ? ` NVIDIA said: ${d}` : ''}`, 'ai_auth');
  if (status === 410)
    fail(502, `NVIDIA has retired the model ${m} (HTTP 410, end of life)${d ? `: ${d}` : ''}. No working replacement model was found automatically. Pick another model in Settings > AI.`, 'ai_model_retired');
  if (status === 404) fail(502, `The NVIDIA model ${m} is not available to your account (HTTP 404). Pick another model in Settings > AI.${d ? ` NVIDIA said: ${d}` : ''}`, 'ai_model');
  if (status === 402)
    fail(402, `NVIDIA says your free credits are used up (HTTP 402).${d ? ` ${d}` : ''}`, 'ai_credits');
  if (status === 429)
    fail(429, `NVIDIA rate limit or free credit limit reached (HTTP 429). Wait a minute and press Retry.${d ? ` NVIDIA said: ${d}` : ''}`, 'ai_rate_limited');
  if (status === 400 || status === 422) fail(502, `NVIDIA could not process this request (HTTP ${status}): ${d || 'no details given'}`, 'ai_bad_request');
  if (status >= 500)
    fail(502, `The NVIDIA AI service had a server error (HTTP ${status})${d ? `: ${d}` : ''}. This is on NVIDIA's side; please retry shortly.`, 'ai_unavailable');
  fail(502, `NVIDIA returned an unexpected response (HTTP ${status})${d ? `: ${d}` : ''}.`, 'ai_unavailable');
}

/** Errors that mean "this model can't be used", so trying another model makes sense. */
function isModelProblem(status: number, detail: string) {
  if (status === 410 || status === 404) return true;
  return (status === 400 || status === 422) && /model|end of life|not found|deprecated|retired|does not exist/i.test(detail);
}

const REASONING = /gpt-oss|reasoning|nemotron-3|deepseek-r|qwq|thinking|kimi-k/i;
const NOT_CHAT = /embed|rerank|retriev|guard|safety|reward|parse|ocr|vl\b|vision|clip|translate|asr|tts|riva|cosmos|esm|diffusion|flux|sdxl|pii|detector|bge|nv-embed|-vlm|omni-embed/i;

let modelListCache: { at: number; ids: string[] } | null = null;

async function candidateModels(env: Env, key: string, exclude: Set<string>): Promise<string[]> {
  let ids: string[] = [];
  if (modelListCache && Date.now() - modelListCache.at < 10 * 60_000) ids = modelListCache.ids;
  else {
    try {
      const res = await fetch(`${base(env)}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { data?: { id: string }[] } | null;
        ids = (data?.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === 'string');
        modelListCache = { at: Date.now(), ids };
      }
    } catch {
      /* fall back to the preferred list below */
    }
  }
  const live = new Set(ids);
  const ordered = [
    ...PREFERRED_MODELS.filter((m) => !ids.length || live.has(m)),
    ...ids.filter((m) => !PREFERRED_MODELS.includes(m) && !NOT_CHAT.test(m) && /instruct|chat|gpt|nemotron|llama|qwen|mistral|gemma|deepseek|kimi|glm|phi/i.test(m)),
  ];
  return [...new Set(ordered)].filter((m) => !exclude.has(m) && !goneModels.has(m));
}

type RawCall = { ok: true; result: AiResult } | { ok: false; status: number; detail: string };

async function callModel(env: Env, key: string, model: string, messages: ChatMessage[], opts: AiOptions, started: number): Promise<RawCall> {
  let maxTokens = Math.round(clamp(opts.maxTokens ?? 1200, 16, 8192));
  // Reasoning models spend tokens "thinking" before they answer; give them room so the answer isn't cut off.
  if (REASONING.test(model)) maxTokens = Math.max(maxTokens, 2048);
  let lastStatus = 0;
  let lastDetail = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const payload = {
      model,
      messages,
      temperature: clamp(opts.temperature ?? 0.6, 0, 1.5),
      top_p: clamp(opts.topP ?? 0.95, 0.05, 1),
      max_tokens: maxTokens,
      stream: false,
    };
    let res: Response;
    try {
      res = await fetch(`${base(env)}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError')
        fail(504, `The AI model ${model} took too long to respond (over ${TIMEOUT_MS / 1000}s). Try a shorter request, then retry.`, 'ai_timeout');
      if (attempt === 0) continue;
      fail(502, 'Could not reach the NVIDIA AI service (network error). Please retry shortly.', 'ai_network');
    }
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        choices?: { finish_reason?: string; message?: { content?: string | null; reasoning_content?: string | null } }[];
        model?: string;
        usage?: AiResult['usage'];
      } | null;
      const choice = data?.choices?.[0];
      const raw = choice?.message?.content;
      const content = typeof raw === 'string' ? stripThinking(raw).trim() : '';
      if (!content) {
        // Ran out of tokens while still reasoning: retry once with more room.
        if (choice?.finish_reason === 'length' && maxTokens < 8192 && attempt < 2) {
          maxTokens = Math.min(8192, maxTokens * 4);
          continue;
        }
        fail(502, `The AI model ${model} returned an empty answer${choice?.finish_reason ? ` (finish reason: ${choice.finish_reason})` : ''}. Please retry, or choose a longer response length in Settings > AI.`, 'ai_empty');
      }
      return { ok: true, result: { content, model: data?.model || model, usage: data?.usage, latencyMs: Date.now() - started } };
    }
    lastStatus = res.status;
    lastDetail = safeDetail(await res.text().catch(() => ''));
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500, 5000));
      continue;
    }
    break;
  }
  return { ok: false, status: lastStatus, detail: lastDetail };
}

export async function chatComplete(env: Env, messages: ChatMessage[], opts: AiOptions = {}): Promise<AiResult> {
  const key = requireKey(env);
  const requested = opts.model || defaultModel(env);
  const started = Date.now();
  // If the requested model is already known to be retired, go straight to the working replacement.
  const first = goneModels.has(requested) && workingModel ? workingModel : requested;
  const tried = new Set<string>();
  let current = first;
  let lastFail: { status: number; detail: string; model: string } | null = null;
  for (let i = 0; i < 4; i++) {
    tried.add(current);
    const r = await callModel(env, key, current, messages, opts, started);
    if (r.ok) {
      goneModels.delete(current);
      if (current !== requested || workingModel === null) workingModel = current;
      if (current !== requested) {
        r.result.requestedModel = requested;
        r.result.notice = `Model "${requested}" is unavailable (${goneModels.get(requested) ?? 'retired'}), so this answer used "${current}". You can pick a model in Settings > AI.`;
      }
      return r.result;
    }
    lastFail = { ...r, model: current };
    if (!isModelProblem(r.status, r.detail)) mapError(r.status, r.detail, current);
    goneModels.set(current, `HTTP ${r.status}${r.detail ? `: ${r.detail.slice(0, 160)}` : ''}`);
    if (workingModel === current) workingModel = null;
    if (opts.noFallback) break;
    const next = (await candidateModels(env, key, tried))[0];
    if (!next) break;
    current = next;
  }
  mapError(lastFail!.status, lastFail!.detail, lastFail!.model);
}

/**
 * Streams a chat completion: `onDelta` receives the answer text as the model produces it (reasoning
 * text is never forwarded). Same key, models, retired-model fallback and error messages as
 * chatComplete. Falls back to another model only before any text was produced.
 */
export async function chatStream(
  env: Env,
  messages: ChatMessage[],
  opts: AiOptions & { signal?: AbortSignal },
  onDelta: (text: string) => void | Promise<void>,
): Promise<AiResult> {
  const key = requireKey(env);
  const requested = opts.model || defaultModel(env);
  const started = Date.now();
  let current = goneModels.has(requested) && workingModel ? workingModel : requested;
  const tried = new Set<string>();
  let last: { status: number; detail: string; model: string } | null = null;
  for (let i = 0; i < 4; i++) {
    tried.add(current);
    let maxTokens = Math.round(clamp(opts.maxTokens ?? 1500, 16, 8192));
    if (REASONING.test(current)) maxTokens = Math.max(maxTokens, 4096);
    const payload = {
      model: current, messages, stream: true, max_tokens: maxTokens,
      temperature: clamp(opts.temperature ?? 0.6, 0, 1.5), top_p: clamp(opts.topP ?? 0.95, 0.05, 1),
    };
    const signals = [AbortSignal.timeout(TIMEOUT_MS)];
    if (opts.signal) signals.push(opts.signal);
    let res: Response | null = null;
    for (let attempt = 0; attempt < 2 && !res; attempt++) {
      try {
        const r = await fetch(`${base(env)}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'text/event-stream' },
          body: JSON.stringify(payload),
          signal: AbortSignal.any(signals),
        });
        if ((r.status === 429 || r.status >= 500) && attempt === 0) {
          const ra = Number(r.headers.get('retry-after'));
          await r.body?.cancel();
          await sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500, 5000));
          continue;
        }
        res = r;
      } catch (e) {
        if (opts.signal?.aborted) fail(499, 'Generation stopped.', 'stopped');
        const name = (e as Error)?.name;
        if (name === 'TimeoutError' || name === 'AbortError')
          fail(504, `The AI model ${current} took too long to respond (over ${TIMEOUT_MS / 1000}s). Please retry.`, 'ai_timeout');
        if (attempt === 0) continue;
        fail(502, 'Could not reach the NVIDIA AI service (network error). Please retry shortly.', 'ai_network');
      }
    }
    if (!res) fail(502, 'Could not reach the NVIDIA AI service. Please retry shortly.', 'ai_network');
    if (!res.ok) {
      const detail = safeDetail(await res.text().catch(() => ''));
      last = { status: res.status, detail, model: current };
      if (!isModelProblem(res.status, detail)) mapError(res.status, detail, current);
      goneModels.set(current, `HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
      if (workingModel === current) workingModel = null;
      if (opts.noFallback) break;
      const next = (await candidateModels(env, key, tried))[0];
      if (!next) break;
      current = next;
      continue;
    }
    const filter = thinkFilter();
    let content = '';
    let finish = '';
    let model = current;
    const emit = async (raw: string) => {
      const out = filter(raw);
      if (out) { content += out; await onDelta(out); }
    };
    const type = res.headers.get('content-type') ?? '';
    try {
      if (!type.includes('text/event-stream')) {
        // Some deployments ignore stream:true and answer in one JSON body.
        const data = (await res.json().catch(() => null)) as { model?: string; choices?: { finish_reason?: string; message?: { content?: string | null } }[] } | null;
        model = data?.model || current;
        finish = data?.choices?.[0]?.finish_reason ?? '';
        await emit(data?.choices?.[0]?.message?.content ?? '');
      } else {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        read: for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const d = line.slice(5).trim();
            if (d === '[DONE]') break read;
            const chunk = (() => { try { return JSON.parse(d) as { model?: string; choices?: { finish_reason?: string | null; delta?: { content?: string | null } }[] }; } catch { return null; } })();
            if (!chunk) continue;
            if (chunk.model) model = chunk.model;
            const ch = chunk.choices?.[0];
            if (ch?.finish_reason) finish = ch.finish_reason;
            if (typeof ch?.delta?.content === 'string') await emit(ch.delta.content);
          }
        }
      }
    } catch (e) {
      if (opts.signal?.aborted) fail(499, 'Generation stopped.', 'stopped');
      const name = (e as Error)?.name;
      if (name === 'TimeoutError') fail(504, `The AI model ${current} stopped responding mid-answer (over ${TIMEOUT_MS / 1000}s). Please retry.`, 'ai_timeout');
      throw e;
    }
    if (!content.trim())
      fail(502, `The AI model ${current} returned an empty answer${finish ? ` (finish reason: ${finish})` : ''}. Please retry.`, 'ai_empty');
    goneModels.delete(current);
    if (current !== requested || workingModel === null) workingModel = current;
    const result: AiResult = { content, model, latencyMs: Date.now() - started };
    if (current !== requested) {
      result.requestedModel = requested;
      result.notice = `Model "${requested}" is unavailable (${goneModels.get(requested) ?? 'retired'}), so this answer used "${current}". You can pick a model in Settings > AI.`;
    }
    return result;
  }
  mapError(last?.status ?? 502, last?.detail ?? '', last?.model);
}

/** Removes <think>...</think> reasoning from streamed text, even when tags are split across chunks. */
function thinkFilter() {
  let inThink = false;
  let pending = '';
  return (chunk: string) => {
    let s = pending + chunk;
    pending = '';
    let out = '';
    while (s) {
      if (inThink) {
        const e = s.indexOf('</think>');
        if (e < 0) { pending = s.slice(-7); return out; }
        inThink = false;
        s = s.slice(e + 8);
      } else {
        const b = s.indexOf('<think>');
        if (b < 0) {
          // Hold back a possible partial "<think" at the end of the chunk.
          const lt = s.lastIndexOf('<');
          if (lt >= 0 && s.length - lt < 7 && '<think>'.startsWith(s.slice(lt))) { out += s.slice(0, lt); pending = s.slice(lt); }
          else out += s;
          return out;
        }
        out += s.slice(0, b);
        inThink = true;
        s = s.slice(b + 7);
      }
    }
    return out;
  };
}

/** Ask for JSON and validate it. One repair attempt if the model returns invalid JSON. */
export async function chatJson<T = unknown>(env: Env, messages: ChatMessage[], opts: AiOptions = {}): Promise<{ data: T; result: AiResult }> {
  const sys: ChatMessage = {
    role: 'system',
    content: 'Respond with ONLY valid JSON. No markdown fences, no commentary before or after the JSON.',
  };
  const first = await chatComplete(env, [sys, ...messages], { temperature: 0.3, ...opts });
  const parsed = extractJson(first.content);
  if (parsed.ok) return { data: parsed.value as T, result: first };
  const repair = await chatComplete(
    env,
    [sys, { role: 'user', content: `Fix this so it is valid JSON. Return only the JSON:\n\n${first.content.slice(0, 6000)}` }],
    { ...opts, temperature: 0 },
  );
  const again = extractJson(repair.content);
  if (again.ok) return { data: again.value as T, result: repair };
  fail(502, 'The AI did not return valid structured data. Please retry.', 'ai_bad_json');
}

export function extractJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const t = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return { ok: true, value: JSON.parse(t) };
  } catch {
    /* fall through */
  }
  const starts = [t.indexOf('{'), t.indexOf('[')].filter((i) => i >= 0);
  if (!starts.length) return { ok: false };
  const s = Math.min(...starts);
  const close = t[s] === '{' ? '}' : ']';
  const e = t.lastIndexOf(close);
  if (e <= s) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(t.slice(s, e + 1)) };
  } catch {
    return { ok: false };
  }
}

export async function listModels(env: Env): Promise<{ id: string; owned_by?: string }[]> {
  const key = requireKey(env);
  let res: Response;
  try {
    res = await fetch(`${base(env)}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
  } catch {
    fail(502, 'Could not reach the NVIDIA API to list models.', 'ai_network');
  }
  if (!res.ok) mapError(res.status, safeDetail(await res.text().catch(() => '')));
  const data = (await res.json().catch(() => null)) as { data?: { id: string; owned_by?: string }[] } | null;
  const all = (data?.data ?? []).filter((m) => typeof m.id === 'string');
  modelListCache = { at: Date.now(), ids: all.map((m) => m.id) };
  // NVIDIA's list can still include retired models; hide the ones we've seen fail.
  return all.filter((m) => !goneModels.has(m.id));
}

function stripThinking(s: string) {
  let out = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Some models omit the opening tag and only emit "...reasoning</think> answer".
  const close = out.lastIndexOf('</think>');
  if (close >= 0) out = out.slice(close + 8);
  return out.replace(/<think>[\s\S]*$/i, '');
}

function safeDetail(s: string) {
  try {
    const j = JSON.parse(s);
    return String(j?.detail ?? j?.error?.message ?? j?.message ?? '').slice(0, 300);
  } catch {
    return s.replace(/<[^>]+>/g, ' ').slice(0, 200);
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
