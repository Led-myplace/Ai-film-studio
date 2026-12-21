import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle, Check, Clapperboard, Clock, Copy, FileText, Film, Loader2, PanelRightClose, PanelRightOpen, Pencil, RefreshCw, Sparkles, X,
} from 'lucide-react';
import { api, apiStream, ApiError, errorMessage } from '@/lib/api';
import { EDIT_SUGGESTIONS, TEMPLATES } from '@/lib/templates';
import { cn } from '@/lib/utils';
import { Markdown } from '@/components/common';
import { Composer } from '@/components/composer';
import { act } from '@/components/film';
import { Button } from '@/components/ui/button';

// ---------- Types (mirror server/routes/chat.ts and server/film/planner.ts) ----------

interface PlanScene {
  number: number; title: string; durationSec: number; setting: 'INT' | 'EXT'; location: string; timeOfDay: string; description: string;
  cameraAngle: string; cameraMovement: string; lighting: string; characters: string[]; dialogue: { character: string; line: string }[];
  voiceover: string; soundEffects: string[]; music: string;
}
export interface FilmPlan {
  title: string; concept: string; genre: string; durationSec: number; aspectRatio: string; visualStyle: string;
  characters: { name: string; description: string }[]; voiceover: { enabled: boolean; voice: string }; music: string; scenes: PlanScene[]; assumptions: string[];
}
interface PlanChanges { film: string[]; scenesChanged: number[]; scenesAdded: number[]; scenesRemoved: number[] }
interface Proposal { plan: FilmPlan; summary: string; changes: PlanChanges; basedOn: number }
interface Msg {
  id: string; role: 'user' | 'assistant'; content: string; status: 'pending' | 'complete' | 'stopped' | 'error'; action: string;
  proposal: Proposal | null; planVersion: number | null; replyTo: string | null; error: string | null; createdAt: number;
}
interface PlanInfo { id: string; version: number; status: string; locked: boolean; updatedAt: number; data: FilmPlan | null }
interface ChatState { messages: Msg[]; plan: PlanInfo | null; canEdit: boolean; aiConfigured: boolean }
interface ProjectInfo { project: { id: string; title: string } }

const fmtSec = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${Math.round(s % 60)} s` : ''}` : `${Math.round(s)} s`);

export function describeChanges(c: PlanChanges) {
  const parts: string[] = [];
  if (c.film.length) parts.push(`Film: ${c.film.map((f) => FIELD_LABELS[f] ?? f).join(', ')}`);
  if (c.scenesChanged.length) parts.push(`Scene${c.scenesChanged.length > 1 ? 's' : ''} ${c.scenesChanged.join(', ')} changed`);
  if (c.scenesAdded.length) parts.push(`${c.scenesAdded.length} scene${c.scenesAdded.length > 1 ? 's' : ''} added`);
  if (c.scenesRemoved.length) parts.push(`Scene${c.scenesRemoved.length > 1 ? 's' : ''} ${c.scenesRemoved.join(', ')} removed`);
  return parts;
}
const FIELD_LABELS: Record<string, string> = { title: 'title', concept: 'concept', genre: 'genre', aspectRatio: 'aspect ratio', visualStyle: 'visual style', characters: 'characters', voiceover: 'voiceover', music: 'music' };

export default function FilmWorkspacePage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const loc = useLocation();
  const [state, setState] = useState<ChatState | null>(null);
  const [title, setTitle] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState<{ assistantId: string | null; text: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [panelOpen, setPanelOpen] = useState(() => localStorage.getItem('afs-plan-panel') !== 'closed');
  const [mobileTab, setMobileTab] = useState<'chat' | 'plan'>('chat');
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const sentInitial = useRef(false);

  const load = useCallback(async () => {
    try {
      const [c, p] = await Promise.all([api<ChatState>(`/chat/projects/${id}`), api<ProjectInfo>(`/film/projects/${id}`)]);
      setState(c);
      setTitle(p.project.title);
      setLoadError(null);
      return c;
    } catch (e) {
      setLoadError(errorMessage(e));
      return null;
    }
  }, [id]);

  useEffect(() => { setState(null); void load(); }, [load]);

  // Someone else (or this person in another tab) is waiting for an answer: refresh until it ends.
  const lastMsg = state?.messages.at(-1);
  useEffect(() => {
    if (streaming || lastMsg?.status !== 'pending') return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 2000);
    return () => clearInterval(t);
  }, [streaming, lastMsg?.status, load]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [state?.messages.length, streaming?.text]);
  useEffect(() => { localStorage.setItem('afs-plan-panel', panelOpen ? 'open' : 'closed'); }, [panelOpen]);

  /** Streams one assistant turn. `cutFrom` = id of the first message the new turn replaces. */
  const runTurn = useCallback(async (path: string, json: unknown, cutFrom: string | null, optimisticUser: string | null) => {
    const ctl = new AbortController();
    abortRef.current = ctl;
    setStreaming({ assistantId: null, text: '' });
    const before = state?.messages ?? [];
    const cutIndex = cutFrom ? before.findIndex((m) => m.id === cutFrom) : -1;
    const kept = cutIndex >= 0 ? before.slice(0, cutIndex) : before;
    if (optimisticUser) {
      const temp: Msg = { id: 'pending-user', role: 'user', content: optimisticUser, status: 'complete', action: 'none', proposal: null, planVersion: null, replyTo: null, error: null, createdAt: Date.now() };
      setState((s) => (s ? { ...s, messages: [...kept, temp] } : s));
    }
    try {
      await apiStream(path, json, (ev, data) => {
        if (ev === 'start') {
          setStreaming({ assistantId: data.assistantId, text: '' });
          setState((s) => {
            if (!s) return s;
            const list = s.messages.filter((m) => m.id !== 'pending-user');
            const base = optimisticUser ? list : kept;
            return { ...s, messages: base.some((m) => m.id === data.userMessage.id) ? base : [...base, data.userMessage] };
          });
        } else if (ev === 'delta') {
          setStreaming((st) => (st ? { ...st, text: st.text + data.text } : st));
        } else if (ev === 'done') {
          setState((s) => (s ? { ...s, messages: [...s.messages, data.message], plan: data.plan ?? s.plan } : s));
          if (data.message.action === 'plan_created') setMobileTab('chat');
        } else if (ev === 'error') {
          setState((s) => (s ? { ...s, messages: [...s.messages, data.message] } : s));
        }
      }, ctl.signal);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        toast.error(errorMessage(e));
        if (optimisticUser) {
          setInput(optimisticUser);
          setState((s) => (s ? { ...s, messages: before } : s));
        }
      }
    } finally {
      abortRef.current = null;
      setStreaming(null);
    }
  }, [state?.messages]);

  const send = useCallback((text: string, editOf?: string) => {
    const content = text.trim();
    if (!content || streaming) return;
    setInput('');
    setEditing(null);
    void runTurn(`/chat/projects/${id}/messages`, { content, editOf }, editOf ?? null, content);
  }, [id, runTurn, streaming]);

  const stop = useCallback(async () => {
    const aid = streaming?.assistantId;
    if (aid) await api(`/chat/messages/${aid}/stop`, { json: {} }).catch(() => {});
    abortRef.current?.abort();
    setTimeout(() => void load(), 400);
  }, [streaming?.assistantId, load]);

  const regenerate = (m: Msg) => { if (!streaming) void runTurn(`/chat/messages/${m.id}/regenerate`, {}, m.id, null); };

  // A prompt typed on the new-film screen is sent once the empty conversation has loaded.
  useEffect(() => {
    const prompt = (loc.state as { prompt?: string } | null)?.prompt;
    if (!prompt || sentInitial.current || !state || state.messages.length || !state.canEdit) return;
    sentInitial.current = true;
    nav('.', { replace: true, state: null });
    send(prompt);
  }, [loc.state, state, send, nav]);

  const decide = async (m: Msg, decision: 'apply' | 'reject') => {
    const r = await act(() => api<{ plan?: PlanInfo }>(`/chat/messages/${m.id}/${decision}`, { json: {} }), decision === 'apply' ? 'Change applied to the plan' : undefined);
    if (!r) { void load(); return; }
    setState((s) => (s ? { ...s, plan: r.plan ?? s.plan, messages: s.messages.map((x) => (x.id === m.id ? { ...x, action: decision === 'apply' ? 'edit_applied' : 'edit_rejected' } : x)) } : s));
  };

  if (loadError && !state)
    return (
      <div className="p-8">
        <p className="text-sm text-destructive">{loadError}</p>
        <Button variant="outline" className="mt-3" onClick={() => void load()}>Try again</Button>
      </div>
    );
  if (!state) return <div className="flex h-full items-center justify-center" role="status" aria-label="Loading"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  const plan = state.plan?.data ?? null;
  const lastAssistant = [...state.messages].reverse().find((m) => m.role === 'assistant');
  const busy = Boolean(streaming) || lastMsg?.status === 'pending';

  const chat = (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Conversation">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
          {state.messages.length === 0 && !streaming && (
            <Welcome canEdit={state.canEdit} aiConfigured={state.aiConfigured} onPick={(p) => setInput(p)} />
          )}
          <ol className="space-y-6">
            {state.messages.map((m) => (
              <li key={m.id}>
                {m.role === 'user' ? (
                  editing?.id === m.id ? (
                    <div className="ml-auto max-w-[85%]">
                      <Composer value={editing.text} onChange={(v) => setEditing({ id: m.id, text: v })} onSend={() => send(editing.text, m.id)} autoFocus label="Edit your message" />
                      <div className="mt-2 flex justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                        <Button size="sm" onClick={() => send(editing.text, m.id)} disabled={!editing.text.trim()}>Send</Button>
                      </div>
                      <p className="mt-1 text-right text-[11px] text-muted-foreground">Sending replaces this message and everything after it. The saved plan is kept.</p>
                    </div>
                  ) : (
                    <UserBubble m={m} canEdit={state.canEdit && !busy && m.id !== 'pending-user'} onEdit={() => setEditing({ id: m.id, text: m.content })} />
                  )
                ) : (
                  <AssistantTurn
                    m={m}
                    isLast={m.id === lastAssistant?.id}
                    canEdit={state.canEdit && !busy}
                    onRegenerate={() => regenerate(m)}
                    onDecide={(d) => void decide(m, d)}
                    onShowPlan={() => { setPanelOpen(true); setMobileTab('plan'); }}
                  />
                )}
              </li>
            ))}
            {streaming && (
              <li aria-live="polite">
                <AssistantShell>
                  {streaming.text ? <Markdown>{streaming.text + ' ▍'}</Markdown> : (
                    <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Waiting for the AI model…</span>
                  )}
                </AssistantShell>
              </li>
            )}
          </ol>
          <div ref={endRef} />
        </div>
      </div>
      <div className="border-t bg-background/80 backdrop-blur">
        <div className="mx-auto w-full max-w-3xl px-4 pb-4 pt-3">
          {plan && state.canEdit && !busy && (
            <div className="mb-2 flex gap-2 overflow-x-auto pb-1" aria-label="Suggestions">
              {EDIT_SUGGESTIONS.map((s) => (
                <button key={s} type="button" onClick={() => send(s)} className="shrink-0 rounded-full border bg-card/60 px-3 py-1 text-xs text-muted-foreground transition hover:border-primary/50 hover:text-foreground">{s}</button>
              ))}
            </div>
          )}
          {state.canEdit ? (
            <Composer
              value={input}
              onChange={setInput}
              onSend={() => send(input)}
              onStop={streaming ? () => void stop() : undefined}
              busy={busy}
              placeholder={plan ? 'Ask for a change, for example "make scene 2 a sunset shot"' : 'Describe your film in your own words…'}
              autoFocus
            />
          ) : (
            <p className="rounded-xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">You can read this conversation. Your role on this project cannot change the film plan.</p>
          )}
          <p className="mt-2 text-center text-[11px] text-muted-foreground">The assistant can make mistakes. Nothing is generated or charged until you start a render in the studio.</p>
        </div>
      </div>
    </section>
  );

  const panel = (
    <PlanPanel plan={state.plan} projectId={id} canEdit={state.canEdit} onClose={() => setPanelOpen(false)} />
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:px-4">
        <Film className="h-4 w-4 shrink-0 text-primary" />
        <h1 className="min-w-0 truncate text-sm font-semibold">{plan?.title || title}</h1>
        <div className="ml-auto flex items-center gap-1">
          <Button asChild size="sm" variant="ghost"><Link to={`/projects/${id}`}><Clapperboard /> <span className="hidden sm:inline">Studio</span></Link></Button>
          <Button size="icon" variant="ghost" className="hidden lg:inline-flex" onClick={() => setPanelOpen((v) => !v)} aria-label={panelOpen ? 'Hide film plan' : 'Show film plan'} aria-pressed={panelOpen} title={panelOpen ? 'Hide plan' : 'Show plan'}>
            {panelOpen ? <PanelRightClose /> : <PanelRightOpen />}
          </Button>
        </div>
      </header>
      {/* Mobile: one column with a Chat / Plan switch. */}
      <div className="flex shrink-0 border-b lg:hidden" role="tablist" aria-label="Workspace view">
        {(['chat', 'plan'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={mobileTab === t} onClick={() => setMobileTab(t)}
            className={cn('flex-1 py-2.5 text-sm font-medium text-muted-foreground', mobileTab === t && 'border-b-2 border-primary text-foreground')}>
            {t === 'plan' ? `Plan${plan ? ` · ${plan.scenes.length} scenes` : ''}` : 'Chat'}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className={cn('min-h-0 min-w-0 flex-1 flex-col', mobileTab === 'chat' ? 'flex' : 'hidden lg:flex')}>{chat}</div>
        <aside
          aria-label="Film plan"
          className={cn('min-h-0 flex-col border-l bg-card/30 lg:w-[400px] xl:w-[440px]', mobileTab === 'plan' ? 'flex w-full' : 'hidden', panelOpen ? 'lg:flex' : 'lg:hidden')}
        >
          {panel}
        </aside>
      </div>
    </div>
  );
}

function Welcome({ canEdit, aiConfigured, onPick }: { canEdit: boolean; aiConfigured: boolean; onPick: (p: string) => void }) {
  return (
    <div className="mb-8 mt-4 text-center sm:mt-10">
      <div className="gradient-bg mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl"><Sparkles className="h-6 w-6 text-white" /></div>
      <h2 className="text-xl font-semibold">Tell me about your film</h2>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Say what it is about, how long it is and how it should feel. I'll suggest a plan with scenes, camera, lighting and music that you can change by just asking.</p>
      {!aiConfigured && (
        <p className="mx-auto mt-3 flex max-w-md items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-left text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The AI assistant is not connected on this server, so it cannot answer yet.
        </p>
      )}
      {canEdit && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {TEMPLATES.slice(0, 3).map((t) => (
            <button key={t.id} type="button" onClick={() => onPick(t.prompt)} className="rounded-full border bg-card/60 px-3 py-1.5 text-xs transition hover:border-primary/50">{t.title}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserBubble({ m, canEdit, onEdit }: { m: Msg; canEdit: boolean; onEdit: () => void }) {
  return (
    <div className="group flex flex-col items-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary/12 bg-primary/10 px-4 py-2.5 text-[15px]">{m.content}</div>
      {canEdit && (
        <button type="button" onClick={onEdit} className="mt-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground opacity-100 transition hover:text-foreground sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100">
          <Pencil className="h-3 w-3" /> Edit
        </button>
      )}
    </div>
  );
}

function AssistantShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="gradient-bg mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><Sparkles className="h-3.5 w-3.5 text-white" /></div>
      <div className="min-w-0 flex-1 text-[15px] leading-relaxed">{children}</div>
    </div>
  );
}

function AssistantTurn({ m, isLast, canEdit, onRegenerate, onDecide, onShowPlan }: {
  m: Msg; isLast: boolean; canEdit: boolean; onRegenerate: () => void; onDecide: (d: 'apply' | 'reject') => void; onShowPlan: () => void;
}) {
  return (
    <AssistantShell>
      {m.content ? <Markdown>{m.content}</Markdown> : m.status === 'pending' ? (
        <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Waiting for the AI model…</span>
      ) : null}
      {m.status === 'stopped' && <p className="mt-1 text-xs text-muted-foreground">Stopped.</p>}
      {(m.status === 'error' || m.error) && (
        <p role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {m.error ?? 'The assistant could not answer.'}
        </p>
      )}
      {m.action === 'plan_created' && (
        <button type="button" onClick={onShowPlan} className="mt-3 inline-flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm transition hover:border-primary/50">
          <FileText className="h-4 w-4 text-primary" /> Film plan created. Review it in the plan panel.
        </button>
      )}
      {m.proposal && ['edit_proposed', 'edit_applied', 'edit_rejected'].includes(m.action) && (
        <div className="mt-3 rounded-xl border bg-card p-3">
          <div className="text-sm font-medium">Proposed change</div>
          <p className="text-sm text-muted-foreground">{m.proposal.summary}</p>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {describeChanges(m.proposal.changes).map((c) => <li key={c} className="rounded-full bg-muted px-2 py-0.5 text-xs">{c}</li>)}
          </ul>
          {m.action === 'edit_proposed' ? (
            canEdit ? (
              <div className="mt-3 flex gap-2">
                <Button size="sm" onClick={() => onDecide('apply')}><Check /> Apply</Button>
                <Button size="sm" variant="outline" onClick={() => onDecide('reject')}><X /> Discard</Button>
              </div>
            ) : null
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">{m.action === 'edit_applied' ? 'Applied to the plan.' : 'Discarded.'}</p>
          )}
        </div>
      )}
      {m.status !== 'pending' && (
        <div className="mt-1.5 flex gap-1">
          {m.content && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => { void navigator.clipboard?.writeText(m.content); toast.success('Copied'); }} aria-label="Copy answer"><Copy /></Button>
          )}
          {isLast && canEdit && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={onRegenerate} aria-label="Regenerate answer" title="Regenerate"><RefreshCw /></Button>
          )}
        </div>
      )}
    </AssistantShell>
  );
}

function PlanPanel({ plan, projectId, canEdit, onClose }: { plan: PlanInfo | null; projectId: string; canEdit: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const p = plan?.data;
  const toScreenplay = async () => {
    setBusy(true);
    try {
      const r = await api<{ scenes: number; unchanged: boolean }>(`/chat/projects/${projectId}/plan/screenplay`, { json: {} });
      toast.success(r.unchanged ? 'The screenplay already matches this plan.' : `Screenplay written: ${r.scenes} scenes. Continue in the studio.`);
      nav(`/projects/${projectId}?tab=screenplay`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <span className="text-sm font-semibold">Film plan</span>
        {plan && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">v{plan.version}</span>}
        <Button size="icon" variant="ghost" className="ml-auto hidden h-8 w-8 lg:inline-flex" onClick={onClose} aria-label="Hide film plan"><X /></Button>
      </div>
      {!p ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <FileText className="mb-3 h-8 w-8 text-muted-foreground/60" />
          <p className="text-sm font-medium">No plan yet</p>
          <p className="mt-1 max-w-xs text-xs text-muted-foreground">Describe your film in the chat. The plan appears here with every scene, before anything is generated.</p>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <h2 className="text-lg font-semibold leading-tight">{p.title}</h2>
            {p.concept && <p className="mt-1 text-sm text-muted-foreground">{p.concept}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <Fact label="Length" value={fmtSec(p.durationSec)} />
              <Fact label="Format" value={`${p.aspectRatio}${p.aspectRatio === '9:16' ? ' vertical' : p.aspectRatio === '1:1' ? ' square' : p.aspectRatio === '16:9' ? ' landscape' : ''}`} />
              {p.genre && <Fact label="Genre" value={p.genre} />}
              <Fact label="Scenes" value={String(p.scenes.length)} />
              {p.visualStyle && <Fact label="Look" value={p.visualStyle} wide />}
              {p.music && <Fact label="Music" value={p.music} wide />}
              {p.voiceover.enabled && <Fact label="Voiceover" value={p.voiceover.voice || 'Yes'} wide />}
            </dl>
            {p.characters.length > 0 && (
              <div className="mt-4">
                <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Characters</h3>
                <ul className="mt-1.5 space-y-1 text-sm">{p.characters.map((c) => <li key={c.name}><span className="font-medium">{c.name}</span>{c.description && <span className="text-muted-foreground">: {c.description}</span>}</li>)}</ul>
              </div>
            )}
            {p.assumptions.length > 0 && (
              <div className="mt-4 rounded-lg border border-dashed p-3">
                <h3 className="text-xs font-medium text-muted-foreground">Choices the assistant made for you</h3>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">{p.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
              </div>
            )}
            <h3 className="mt-5 text-xs font-medium uppercase tracking-wider text-muted-foreground">Storyboard</h3>
            <ol className="mt-2 space-y-2">
              {p.scenes.map((s) => <SceneCard key={s.number} s={s} />)}
            </ol>
          </div>
          <div className="shrink-0 border-t p-4">
            {canEdit && (
              <Button className="w-full" onClick={() => void toScreenplay()} loading={busy}><Clapperboard /> Continue in the studio</Button>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">Writes this plan into the project screenplay. In the studio you cast it, approve storyboards and render. Rendering needs a connected render worker; nothing renders until you start it.</p>
          </div>
        </>
      )}
    </div>
  );
}

function Fact({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn('rounded-lg bg-muted/50 px-2.5 py-1.5', wide && 'col-span-2')}>
      <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
}

function SceneCard({ s }: { s: PlanScene }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-xl border bg-card">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-3 p-3 text-left">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-semibold text-primary">{s.number}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{s.title}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{s.description}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"><Clock className="h-3 w-3" />{fmtSec(s.durationSec)}</span>
      </button>
      {open && (
        <dl className="space-y-1.5 border-t px-3 pb-3 pt-2 text-xs">
          <Row label="Place" value={`${s.setting === 'INT' ? 'Inside' : 'Outside'}: ${s.location}, ${s.timeOfDay.toLowerCase()}`} />
          <Row label="Camera" value={[s.cameraAngle, s.cameraMovement].filter(Boolean).join(', ')} />
          <Row label="Lighting" value={s.lighting} />
          <Row label="Characters" value={s.characters.join(', ')} />
          {s.dialogue.length > 0 && <Row label="Dialogue" value={s.dialogue.map((d) => `${d.character}: “${d.line}”`).join('  ')} />}
          <Row label="Voiceover" value={s.voiceover} />
          <Row label="Sound" value={s.soundEffects.join(', ')} />
          <Row label="Music" value={s.music} />
        </dl>
      )}
    </li>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return <div className="grid grid-cols-[72px_1fr] gap-2"><dt className="text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>;
}
