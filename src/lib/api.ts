/** Small typed fetch wrapper. Session is an HttpOnly cookie; writes send the CSRF token header. */

let csrfToken = '';
export const setCsrf = (t: string) => {
  csrfToken = t;
};

export class ApiError extends Error {
  status: number;
  code: string;
  data: any;
  constructor(message: string, status: number, code: string, data?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

type Opts = { method?: string; json?: unknown; form?: FormData; raw?: BodyInit; signal?: AbortSignal; headers?: Record<string, string> };

const shownNotices = new Set<string>();
function showNotice(msg: string) {
  if (shownNotices.has(msg)) return;
  shownNotices.add(msg);
  void import('sonner').then(({ toast }) => toast.warning(msg, { duration: 12000 }));
}

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = opts.method ?? (opts.json !== undefined || opts.form || opts.raw ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  else if (opts.raw !== undefined) body = opts.raw;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body, credentials: 'same-origin', signal: opts.signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('Network error. Check your internet connection and try again.', 0, 'network');
  }
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
    throw new ApiError(data?.error ?? `Request failed (HTTP ${res.status}).`, res.status, data?.code ?? 'http_error', data);
  }
  // The server sets `notice` when NVIDIA retired the chosen model and another model answered instead.
  if (data && typeof data.notice === 'string' && data.notice) showNotice(data.notice);
  return (data ?? (await res.blob())) as T;
}

export async function downloadFromApi(path: string, fallbackName: string) {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!res.ok) {
    const d = await res.json().catch(() => null);
    throw new ApiError(d?.error ?? 'Download failed.', res.status, d?.code ?? 'http_error');
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}

/**
 * POSTs JSON and reads a Server-Sent Events reply, calling `onEvent` for each event as it arrives.
 * A JSON (non-stream) reply is an error and is thrown as ApiError. Abort with `signal`.
 */
export async function apiStream(path: string, json: unknown, onEvent: (event: string, data: any) => void, signal?: AbortSignal): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'text/event-stream' };
  if (csrfToken) headers['x-csrf-token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: 'POST', headers, body: JSON.stringify(json), credentials: 'same-origin', signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('Network error. Check your internet connection and try again.', 0, 'network');
  }
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('text/event-stream')) {
    const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
    if (res.status === 401) onUnauthorized?.();
    throw new ApiError(data?.error ?? `Request failed (HTTP ${res.status}).`, res.status, data?.code ?? 'http_error', data);
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let ev = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue;
      let parsed: unknown = null;
      try { parsed = JSON.parse(data.join('\n')); } catch { parsed = data.join('\n'); }
      if (ev === 'done' && parsed && typeof (parsed as { notice?: unknown }).notice === 'string') showNotice((parsed as { notice: string }).notice);
      onEvent(ev, parsed);
    }
  }
}
