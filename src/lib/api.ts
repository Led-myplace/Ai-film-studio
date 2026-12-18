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
