// Shared building blocks for the studio: data loading, status badges, approval bar,
// version history, comments, JSON plan editor, media player.
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, History, Lock, MessageSquare, RefreshCw, Unlock, XCircle, Pencil, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { cn, fmtDate } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Dialog, DialogContent } from './ui/dialog';
import { Textarea } from './ui/input';
import { ErrorBox, LoadingBlock } from './common';

/** Loads JSON from the API; `reload` re-fetches. Optional polling interval (ms). */
export function useLoad<T>(path: string | null, pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    setLoading(true);
    reload();
    if (!pollMs) return;
    const id = setInterval(() => document.visibilityState === 'visible' && reload(), pollMs);
    return () => clearInterval(id);
  }, [reload, pollMs]);
  return { data, error, loading, reload, setData };
}

export function Loadable<T>({ state, children }: { state: { data: T | null; error: string | null; loading: boolean; reload: () => void }; children: (d: T) => React.ReactNode }) {
  if (state.loading && !state.data) return <LoadingBlock />;
  if (state.error && !state.data) return <ErrorBox error={state.error} onRetry={state.reload} />;
  if (!state.data) return null;
  return <>{children(state.data)}</>;
}

/** Runs an action with toast feedback. */
export async function act<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (success) toast.success(success);
    return r;
  } catch (e) {
    toast.error(errorMessage(e));
    return undefined;
  }
}

const STATUS_COLORS: Record<string, string> = {
  approved: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300', locked: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
  rejected: 'bg-rose-500/15 text-rose-600 dark:text-rose-300', failed: 'bg-rose-500/15 text-rose-600 dark:text-rose-300', fail: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  proposed: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', draft: 'bg-muted text-muted-foreground', queued: 'bg-violet-500/15 text-violet-600 dark:text-violet-300',
  leased: 'bg-blue-500/15 text-blue-600 dark:text-blue-300', rendering: 'bg-blue-500/15 text-blue-600 dark:text-blue-300', done: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  pass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300', warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', not_run: 'bg-muted text-muted-foreground',
  incomplete: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', critical: 'bg-rose-600 text-white', major: 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
  minor: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', info: 'bg-muted text-muted-foreground', open: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};

export function Status({ value, className }: { value?: string | null; className?: string }) {
  if (!value) return null;
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium capitalize', STATUS_COLORS[value] ?? 'bg-muted text-muted-foreground', className)}>{value.replace(/_/g, ' ')}</span>;
}

export function Section({ title, description, actions, children, className }: { title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl border bg-card/70 p-5', className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function KV({ data, className }: { data: Record<string, React.ReactNode>; className?: string }) {
  return (
    <dl className={cn('grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[minmax(120px,auto)_1fr]', className)}>
      {Object.entries(data).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => (
        <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>
      ))}
    </dl>
  );
}

export type ApprovalKind = 'screenplay' | 'episode' | 'character' | 'costume' | 'voice' | 'location' | 'plan' | 'scene' | 'film';

/**
 * Approve / reject / lock / unlock plus optional edit and regenerate hooks. Locked items cannot be
 * changed or regenerated until unlocked (enforced by the server too).
 */
export function ApprovalBar({ kind, id, department, status, locked, onDone, onEdit, onRegenerate, canEdit = true, compact }: {
  kind: ApprovalKind; id: string; department?: string; status?: string; locked?: boolean | number; onDone: () => void;
  onEdit?: () => void; onRegenerate?: () => Promise<unknown>; canEdit?: boolean; compact?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const send = async (decision: string, n = '') => {
    setBusy(decision);
    await act(() => api('/film/approvals', { json: { kind, id, department, decision, note: n } }), `${decision === 'approve' ? 'Approved' : decision === 'reject' ? 'Rejected' : decision === 'lock' ? 'Locked' : 'Unlocked'}`);
    setBusy('');
    setRejecting(false);
    setNote('');
    onDone();
  };
  const size = compact ? 'sm' : 'sm';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Status value={locked ? 'locked' : status} />
      {canEdit && !locked && (
        <>
          <Button size={size} variant="outline" loading={busy === 'approve'} onClick={() => send('approve')}><CheckCircle2 /> {t('common.approve')}</Button>
          <Button size={size} variant="outline" onClick={() => setRejecting(true)}><XCircle /> {t('common.reject')}</Button>
          {onEdit && <Button size={size} variant="ghost" onClick={onEdit}><Pencil /> {t('common.edit')}</Button>}
          {onRegenerate && <Button size={size} variant="ghost" loading={busy === 'regen'} onClick={async () => { setBusy('regen'); await act(onRegenerate, 'Regenerated'); setBusy(''); onDone(); }}><RefreshCw /> {t('common.regenerate')}</Button>}
          <Button size={size} variant="ghost" loading={busy === 'lock'} onClick={() => send('lock')} title="Locked items are never changed by regeneration"><Lock /> {t('common.lock')}</Button>
        </>
      )}
      {canEdit && Boolean(locked) && <Button size={size} variant="ghost" loading={busy === 'unlock'} onClick={() => send('unlock')}><Unlock /> {t('common.unlock')}</Button>}
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent title="Reject with a note" description="Tell the department what to change. The note is kept in the approval history.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} maxLength={500} placeholder="e.g. Make the close-up on Priya longer; the letter insert feels rushed." />
          <div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={() => setRejecting(false)}>{t('common.cancel')}</Button><Button variant="destructive" loading={busy === 'reject'} onClick={() => send('reject', note)}>{t('common.reject')}</Button></div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Version history with restore (restoring creates a new version; nothing is lost). */
export function VersionsButton({ kind, id, approvalKind, approvalId, department, onRestored }: { kind: string; id: string; approvalKind: ApprovalKind; approvalId: string; department?: string; onRestored: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ version: number; note: string; created_at: number; size: number }[] | null>(null);
  const [preview, setPreview] = useState<{ version: number; data: unknown } | null>(null);
  useEffect(() => {
    if (open) api<{ versions: typeof list }>(`/film/versions/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`).then((r) => setList(r.versions)).catch((e) => toast.error(errorMessage(e)));
  }, [open, kind, id]);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><History /> {t('common.versions')}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Version history" description="Every change is kept. Restoring a version saves it as the newest version." wide>
          {!list ? <LoadingBlock /> : list.length === 0 ? <p className="text-sm text-muted-foreground">No earlier versions yet.</p> : (
            <ul className="max-h-[50vh] divide-y overflow-y-auto text-sm">
              {list.map((v) => (
                <li key={`${v.version}-${v.created_at}`} className="flex items-center gap-3 py-2">
                  <Badge variant="secondary">v{v.version}</Badge>
                  <span className="min-w-0 flex-1 truncate">{v.note || 'Saved'} <span className="text-muted-foreground">· {fmtDate(v.created_at, true)}</span></span>
                  <Button size="sm" variant="ghost" onClick={() => api<{ data: unknown }>(`/film/versions/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/${v.version}`).then((r) => setPreview({ version: v.version, data: r.data })).catch((e) => toast.error(errorMessage(e)))}>View</Button>
                  <Button size="sm" variant="outline" onClick={async () => { await act(() => api('/film/approvals', { json: { kind: approvalKind, id: approvalId, department, decision: 'restore', version: v.version } }), `Restored v${v.version}`); setOpen(false); onRestored(); }}><RotateCcw /> {t('common.restore')}</Button>
                </li>
              ))}
            </ul>
          )}
          {preview && <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs">{JSON.stringify(preview.data, null, 2).slice(0, 20000)}</pre>}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Comments and production notes attached to any entity. */
export function Comments({ projectId, entityKind, entityId, canComment = true }: { projectId: string; entityKind: string; entityId: string; canComment?: boolean }) {
  const t = useT();
  const state = useLoad<{ comments: { id: string; body: string; kind: string; display_name: string; created_at: number; resolved: number }[] }>(`/film/projects/${projectId}/comments?kind=${encodeURIComponent(entityKind)}&entityId=${encodeURIComponent(entityId)}`);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'comment' | 'production_note'>('comment');
  return (
    <div className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><MessageSquare className="h-4 w-4" /> {t('common.comments')}</h3>
      <ul className="space-y-2">
        {state.data?.comments.map((c) => (
          <li key={c.id} className={cn('rounded-lg border p-3 text-sm', c.resolved && 'opacity-60')}>
            <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground"><b className="text-foreground">{c.display_name}</b>{c.kind === 'production_note' && <Badge variant="secondary">Production note</Badge>}<span>{fmtDate(c.created_at, true)}</span>
              {canComment && <button className="ml-auto underline" onClick={async () => { await act(() => api(`/film/comments/${c.id}`, { method: 'PATCH', json: { resolved: !c.resolved } })); state.reload(); }}>{c.resolved ? 'Reopen' : 'Resolve'}</button>}
            </div>
            <p className="whitespace-pre-wrap">{c.body}</p>
          </li>
        ))}
        {state.data && !state.data.comments.length && <li className="text-sm text-muted-foreground">No comments yet.</li>}
      </ul>
      {canComment && (
        <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (!text.trim()) return; await act(() => api(`/film/projects/${projectId}/comments`, { json: { entityKind, entityId, body: text, kind } })); setText(''); state.reload(); }}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={4000} placeholder="Add a comment or production note" aria-label="New comment" />
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={kind === 'production_note'} onChange={(e) => setKind(e.target.checked ? 'production_note' : 'comment')} /> Production note</label>
            <Button size="sm" type="submit" className="ml-auto" disabled={!text.trim()}>Post</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Edits a department plan as JSON (full control for directors who want to fine-tune). */
export function JsonEditor({ open, onOpenChange, title, value, onSave }: { open: boolean; onOpenChange: (v: boolean) => void; title: string; value: unknown; onSave: (v: unknown) => Promise<void> }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef(value);
  useEffect(() => { if (open) { ref.current = value; setText(JSON.stringify(value, null, 2)); setErr(''); } }, [open, value]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description="Edit the plan directly. It is validated on save, and the previous version stays in the history." wide>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={20} className="font-mono text-xs" spellCheck={false} aria-label="Plan JSON" />
        {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={busy} onClick={async () => {
            let v: unknown;
            try { v = JSON.parse(text); } catch (e) { setErr(`Not valid JSON: ${(e as Error).message}`); return; }
            setBusy(true);
            try { await onSave(v); onOpenChange(false); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
          }}>Save new version</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const assetUrl = (key: string) => `/api/film/assets?key=${encodeURIComponent(key)}`;

export function Progress({ value, className, label }: { value: number; className?: string; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className={cn('w-full', className)} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? 'Progress'}>
      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function bytes(n: number) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function ms(n: number | null | undefined) {
  if (n === null || n === undefined) return 'n/a';
  if (n < 1000) return `${Math.round(n)} ms`;
  if (n < 120_000) return `${(n / 1000).toFixed(1)} s`;
  if (n < 7_200_000) return `${(n / 60_000).toFixed(1)} min`;
  return `${(n / 3_600_000).toFixed(1)} h`;
}

export const LANGUAGES: [string, string][] = [['en', 'English'], ['hi', 'Hindi'], ['ta', 'Tamil'], ['te', 'Telugu'], ['bn', 'Bengali'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['pa', 'Punjabi'], ['ur', 'Urdu'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['ja', 'Japanese'], ['pt', 'Portuguese']];
