import { useCallback, useEffect, useRef, useState } from 'react';
import type { Options, STYLES, VOICES } from '../server/shared.ts';

export interface Me {
  user: { id: string; email: string | null; name: string; role: 'user' | 'admin'; guest: boolean; credits: number } | null;
  csrf: string;
  site: { name: string; signupsOpen: boolean; guestsOpen: boolean; paused: boolean; pauseNote: string; maxSeconds: number; allow1080p: boolean; starterCredits: number; guestCredits: number; keepDays: number; needsSetup: boolean };
  server: { online: boolean; ready: boolean; motion: boolean; waiting: number };
}
export interface Job {
  id: string; thread: string; prompt: string; options: Options; title: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; stage: string; progress: number;
  message: string; error: string | null; cost: number; refunded: boolean; createdAt: number; startedAt: number | null; finishedAt: number | null; video: boolean; expired: boolean; size: number; expiresAt: number | null;
  result: { seconds: number; width: number; height: number; method: string; madeIn: number; models: Record<string, string> } | null;
  plan: { title: string; story: string; style: keyof typeof STYLES; voice: keyof typeof VOICES; characters: { name: string; look: string }[]; scenes: { narration: string; picture: string; motion: string }[] } | null;
  who?: string; attempts?: number;
}

let csrf = '';
export const setCsrf = (t: string) => { csrf = t; };
export async function api<T = { ok: true }>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(`/api${path}`, { method, headers: { 'x-csrf': csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error('No connection. Please check your internet and try again.'); }
  const data = await r.json().catch(() => null) as { error?: string } | null;
  if (!r.ok) throw new Error(data?.error ?? 'Something went wrong. Please try again.');
  return data as T;
}

/** Loads now and again every `ms` while the tab is visible. */
export function usePoll<T>(path: string | null, ms: number) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState(''), alive = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++alive.current;
    try { const d = await api<T>('GET', path); if (n === alive.current) { setData(d); setError(''); } }
    catch (e) { if (n === alive.current) setError((e as Error).message); }
  }, [path]);
  useEffect(() => { setData(null); setError(''); }, [path]);
  useEffect(() => {
    void load();
    const t = ms ? setInterval(() => { if (!document.hidden) void load(); }, ms) : 0;
    return () => { clearInterval(t); alive.current++; };
  }, [load, ms]);
  return { data, error, reload: load };
}

export const go = (to: string) => { history.pushState(null, '', to); dispatchEvent(new PopStateEvent('popstate')); scrollTo(0, 0); };
export const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
export const mb = (b: number) => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;
export const span = (s: number) => (s < 60 ? `${Math.round(s)} seconds` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
