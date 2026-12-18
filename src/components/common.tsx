import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, Bookmark, Check, Copy, Download, Globe, Loader2, Mic, MicOff, RefreshCw, Sparkles, User as UserIcon, Database, FlaskRound } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { cn, copyText, downloadText, fmtDate, slug } from '@/lib/utils';
import { COLOR_SWATCHES, Icon, ICON_NAMES } from '@/lib/icons';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Dialog, DialogContent } from './ui/dialog';
import { Input } from './ui/input';

export function PageHeader({ title, description, icon, actions, color }: { title: string; description?: string; icon?: string; actions?: React.ReactNode; color?: string }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between animate-fade-up">
      <div className="flex items-start gap-3">
        {icon && (
          <div className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-lg" style={{ background: color ? `linear-gradient(135deg, ${color}, ${color}bb)` : undefined }}>
            {!color ? <div className="gradient-bg flex h-full w-full items-center justify-center rounded-xl"><Icon name={icon} className="h-5 w-5" /></div> : <Icon name={icon} className="h-5 w-5" />}
          </div>
        )}
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Avatar({ url, name, size = 40, className }: { url?: string | null; name?: string; size?: number; className?: string }) {
  const initials = (name || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return url ? (
    <img src={url} alt={name ? `${name}'s profile photo` : 'Profile photo'} width={size} height={size} className={cn('shrink-0 rounded-full object-cover ring-2 ring-primary/30', className)} style={{ width: size, height: size }} />
  ) : (
    <div className={cn('gradient-bg flex shrink-0 items-center justify-center rounded-full font-semibold text-white ring-2 ring-primary/30', className)} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-label="Default avatar">
      {initials || <UserIcon className="h-1/2 w-1/2" />}
    </div>
  );
}

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn('prose-ai break-words', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer nofollow" /> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

export type DataSource = 'ai_generated' | 'live_retrieved' | 'user_provided' | 'demo';
export function SourceBadge({ source }: { source: DataSource }) {
  const map = {
    ai_generated: { label: 'AI-generated', icon: Sparkles, variant: 'purple' as const },
    live_retrieved: { label: 'Live retrieved', icon: Globe, variant: 'success' as const },
    user_provided: { label: 'Your data', icon: Database, variant: 'secondary' as const },
    demo: { label: 'DEMO data', icon: FlaskRound, variant: 'warning' as const },
  }[source];
  const I = map.icon;
  return (
    <Badge variant={map.variant}>
      <I /> {map.label}
    </Badge>
  );
}

export interface AiMeta {
  model?: string;
  latencyMs?: number;
  generatedAt?: string;
}

export function AiOutput({
  output, meta, title, onRegenerate, regenerating, save, filename, className, children,
}: {
  output: string;
  meta?: AiMeta;
  title?: string;
  onRegenerate?: () => void;
  regenerating?: boolean;
  save?: { kind: string; platform?: string; title: string; meta?: Record<string, unknown> };
  filename?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [output]);
  const doSave = async () => {
    if (!save) return;
    setSaving(true);
    try {
      await api('/data/drafts', { json: { ...save, title: save.title.slice(0, 200) || 'Untitled', content: output, meta: { ...(save.meta ?? {}), model: meta?.model, generatedAt: meta?.generatedAt } } });
      setSaved(true);
      toast.success('Saved to drafts');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={cn('rounded-2xl border bg-card/70 animate-fade-up', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <SourceBadge source="ai_generated" />
          {title && <span className="text-sm font-medium">{title}</span>}
          {meta?.model && <span className="text-xs text-muted-foreground">{meta.model}{meta.latencyMs ? ` · ${(meta.latencyMs / 1000).toFixed(1)}s` : ''}</span>}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" onClick={() => copyText(output)}><Copy /> Copy</Button>
          <Button size="sm" variant="ghost" onClick={() => downloadText(`${slug(filename || title || 'ai-output')}.md`, output)}><Download /> Download</Button>
          {save && (
            <Button size="sm" variant="ghost" onClick={doSave} loading={saving} disabled={saved}>
              {saved ? <Check /> : <Bookmark />} {saved ? 'Saved' : 'Save draft'}
            </Button>
          )}
          {onRegenerate && <Button size="sm" variant="ghost" onClick={onRegenerate} loading={regenerating}><RefreshCw /> Regenerate</Button>}
        </div>
      </div>
      <div className="p-4 sm:p-5">
        <Markdown>{output}</Markdown>
        {children}
      </div>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm sm:flex-row sm:items-center sm:justify-between animate-fade-up">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        <span>{error}</span>
      </div>
      {onRetry && <Button size="sm" variant="outline" onClick={onRetry}><RefreshCw /> Retry</Button>}
    </div>
  );
}

export function Thinking({ label = 'AI is working…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border bg-card/70 p-4 text-sm text-muted-foreground animate-fade-up" aria-live="polite">
      <div className="gradient-bg flex h-8 w-8 items-center justify-center rounded-full"><Loader2 className="h-4 w-4 animate-spin text-white" /></div>
      {label}
      <div className="ml-auto hidden w-40 sm:block"><div className="skeleton h-2" /></div>
    </div>
  );
}

export function EmptyState({ icon = 'Sparkles', title, description, action }: { icon?: string; title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed p-10 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Icon name={icon} className="h-6 w-6" /></div>
      <p className="font-medium">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-muted-foreground', className)} />;
}

export function LoadingBlock() {
  return (
    <div className="space-y-3">
      <div className="skeleton h-6 w-1/3" />
      <div className="skeleton h-20" />
      <div className="skeleton h-20" />
    </div>
  );
}

export function ConfirmDialog({
  open, onOpenChange, title, description, confirmLabel = 'Delete', onConfirm, destructive = true, requireText,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
  destructive?: boolean;
  requireText?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  useEffect(() => setTyped(''), [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={description}>
        {requireText && (
          <div className="space-y-1.5 text-sm">
            <p>Type <b>{requireText}</b> to confirm.</p>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            loading={busy}
            disabled={Boolean(requireText) && typed !== requireText}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onOpenChange(false);
              } catch (e) {
                toast.error(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function IconPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid max-h-44 grid-cols-8 gap-1 overflow-y-auto rounded-lg border p-2 sm:grid-cols-10">
      {ICON_NAMES.map((n) => (
        <button
          type="button"
          key={n}
          title={n}
          aria-label={n}
          onClick={() => onChange(n)}
          className={cn('flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent', value === n && 'bg-primary text-primary-foreground hover:bg-primary')}
        >
          <Icon name={n} className="h-4 w-4" />
        </button>
      ))}
    </div>
  );
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {COLOR_SWATCHES.map((c) => (
        <button
          type="button"
          key={c}
          aria-label={`Color ${c}`}
          onClick={() => onChange(c)}
          className={cn('h-7 w-7 rounded-full ring-offset-2 ring-offset-background transition', value.toLowerCase() === c && 'ring-2 ring-foreground')}
          style={{ background: c }}
        />
      ))}
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-7 w-10 cursor-pointer rounded border bg-transparent" aria-label="Custom color" />
    </div>
  );
}

/** Voice input via the browser's free Web Speech API (Chrome, Edge, Safari). */
type SpeechRec = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; onresult: (e: any) => void; onerror: (e: any) => void; onend: () => void };
export function VoiceButton({ onText, className }: { onText: (t: string) => void; className?: string }) {
  const [listening, setListening] = useState(false);
  const recRef = useRef<SpeechRec | null>(null);
  const Ctor = typeof window !== 'undefined' ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null;
  if (!Ctor) return null;
  const toggle = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const rec: SpeechRec = new Ctor();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const text = Array.from(e.results as ArrayLike<any>).map((r: any) => r[0].transcript).join(' ');
      if (text) onText(text);
    };
    rec.onerror = (e) => {
      toast.error(e.error === 'not-allowed' ? 'Microphone permission was denied.' : `Voice input error: ${e.error}`);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
  };
  return (
    <Button type="button" size="icon" variant={listening ? 'destructive' : 'ghost'} onClick={toggle} className={className} aria-label={listening ? 'Stop voice input' : 'Start voice input'} title="Voice input">
      {listening ? <MicOff /> : <Mic />}
    </Button>
  );
}

export function Timestamp({ ts, prefix }: { ts?: number | string | null; prefix?: string }) {
  if (!ts) return null;
  return <span className="text-xs text-muted-foreground">{prefix}{fmtDate(ts, true)}</span>;
}

export function StatCard({ label, value, icon, color, hint }: { label: string; value: React.ReactNode; icon: string; color: string; hint?: string }) {
  return (
    <div className="rounded-2xl border bg-card/70 p-4 card-hover">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
        <div className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: `${color}22`, color }}><Icon name={icon} className="h-4 w-4" /></div>
      </div>
      <div className="mt-2 text-2xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
