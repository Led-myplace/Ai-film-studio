import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { CheckCircle2, Copy, Database, Download, KeyRound, LogOut, Monitor, Moon, PlugZap, Save, ShieldCheck, Sun, Trash2, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadFromApi, errorMessage } from '@/lib/api';
import { useApp, type Settings as S } from '@/lib/app-context';
import { cn, copyText, downloadText, fmtDate } from '@/lib/utils';
import { ConfirmDialog, PageHeader } from '@/components/common';
import { PhotoEditor } from '@/components/photo-editor';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'profile';
  return (
    <div>
      <PageHeader title="Settings" description="Profile, appearance, AI, security and your data. Everything is managed here, no code needed." icon="Settings" />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          <TabsTrigger value="ai">AI</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
          <TabsTrigger value="about">Limits & about</TabsTrigger>
        </TabsList>
        <TabsContent value="profile"><Profile /></TabsContent>
        <TabsContent value="appearance"><Appearance /></TabsContent>
        <TabsContent value="ai"><AiSettings /></TabsContent>
        <TabsContent value="security"><Security /></TabsContent>
        <TabsContent value="data"><DataMgmt /></TabsContent>
        <TabsContent value="about"><About /></TabsContent>
      </Tabs>
    </div>
  );
}

function Card({ title, description, children, className }: { title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl border bg-card/70 p-5', className)}>
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Profile() {
  const { user, refreshUser } = useApp();
  const [f, setF] = useState({ displayName: '', title: '', bio: '' });
  const [busy, setBusy] = useState(false);
  const reset = () => setF({ displayName: user?.displayName ?? '', title: user?.title ?? '', bio: user?.bio ?? '' });
  useEffect(reset, [user]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = user && (f.displayName !== user.displayName || f.title !== user.title || f.bio !== user.bio);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/me/profile', { method: 'PUT', json: f });
      await refreshUser();
      toast.success('Profile saved');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Profile photo" description="Shown in the sidebar and on your dashboard."><PhotoEditor /></Card>
      <Card title="Personal information">
        <form onSubmit={save} className="space-y-4">
          <Field label="Display name"><Input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} required maxLength={80} /></Field>
          <Field label="Professional title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={120} placeholder="e.g. Digital Marketing Consultant" /></Field>
          <Field label="About me" hint="The AI assistant uses this to personalise answers."><Textarea value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} rows={4} maxLength={1000} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={reset} disabled={!dirty}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!dirty}><Save /> Save changes</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function Appearance() {
  const { settings, updateSettings } = useApp();
  if (!settings) return null;
  const set = (p: Partial<S>) => updateSettings(p).catch((e) => toast.error(errorMessage(e)));
  const accents: { id: S['accent']; color: string }[] = [
    { id: 'blue', color: '#3b82f6' }, { id: 'purple', color: '#8b5cf6' }, { id: 'cyan', color: '#06b6d4' }, { id: 'emerald', color: '#10b981' }, { id: 'rose', color: '#f43f5e' }, { id: 'amber', color: '#f59e0b' },
  ];
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Theme">
        <div className="grid grid-cols-2 gap-3">
          {(['dark', 'light'] as const).map((t) => (
            <button key={t} onClick={() => set({ theme: t })} className={cn('flex items-center gap-3 rounded-xl border p-4 text-left', settings.theme === t && 'border-primary ring-2 ring-primary/30')}>
              {t === 'dark' ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
              <div><div className="font-medium capitalize">{t} mode</div><div className="text-xs text-muted-foreground">{t === 'dark' ? 'Deep navy (default)' : 'Bright & clean'}</div></div>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Accent color">
        <div className="flex flex-wrap gap-3">
          {accents.map((a) => (
            <button key={a.id} onClick={() => set({ accent: a.id })} aria-label={a.id} className={cn('h-10 w-10 rounded-full ring-offset-2 ring-offset-background transition', settings.accent === a.id && 'ring-2 ring-foreground')} style={{ background: a.color }} />
          ))}
        </div>
      </Card>
      <Card title="Font size">
        <div className="flex gap-2">
          {(['sm', 'md', 'lg'] as const).map((s) => (
            <button key={s} onClick={() => set({ fontSize: s })} className={cn('rounded-lg border px-4 py-2', settings.fontSize === s && 'border-primary bg-primary/10 text-primary', s === 'sm' ? 'text-sm' : s === 'lg' ? 'text-lg' : '')}>{s === 'sm' ? 'Small' : s === 'md' ? 'Medium' : 'Large'}</button>
          ))}
        </div>
      </Card>
      <Card title="Sidebar">
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-3"><Switch checked={settings.sidebarCollapsed} onCheckedChange={(v) => set({ sidebarCollapsed: v })} /> Collapsed (icons only) on desktop</label>
          <label className="flex items-center gap-3"><Switch checked={settings.sidebarShowLabels} onCheckedChange={(v) => set({ sidebarShowLabels: v })} /> Show labels</label>
          <p className="text-xs text-muted-foreground">Rename, reorder or hide sidebar items in Customize → Sidebar navigation.</p>
        </div>
      </Card>
    </div>
  );
}

function AiSettings() {
  const { settings, updateSettings, system } = useApp();
  const [ai, setAi] = useState(settings!.ai);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelErr, setModelErr] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [test, setTest] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setAi(settings!.ai), [settings]);
  useEffect(() => {
    api<{ models: string[] }>('/ai/models').then((r) => setModels(r.models)).catch((e) => setModelErr(errorMessage(e)));
  }, []);
  const lengthToTokens = { short: 600, medium: 1500, long: 3500 } as const;
  const dirty = JSON.stringify(ai) !== JSON.stringify(settings!.ai);
  const shown = (models ?? []).filter((m) => m.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="NVIDIA connection" description="Your API key is stored as an encrypted Cloudflare secret and never sent to the browser.">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            {system?.aiConfigured ? <Badge variant="success"><CheckCircle2 /> API key configured</Badge> : <Badge variant="danger"><XCircle /> NVIDIA_API_KEY not set</Badge>}
            <span className="text-xs text-muted-foreground">Server default model: {system?.defaultModel}</span>
          </div>
          <Button
            variant="outline"
            loading={testing}
            onClick={async () => {
              setTesting(true);
              setTest(null);
              try {
                const r = await api<{ reply: string; model: string; latencyMs: number; notice?: string | null }>('/ai/test', { json: { model: ai.model || undefined } });
                setTest({ ok: true, msg: `${r.notice ? `${r.notice} ` : ''}Connected to ${r.model} in ${(r.latencyMs / 1000).toFixed(1)}s. Reply: “${r.reply}”` });
              } catch (e) {
                setTest({ ok: false, msg: errorMessage(e) });
              } finally {
                setTesting(false);
              }
            }}
          >
            <PlugZap /> Test connection
          </Button>
          {test && <p className={cn('rounded-lg p-2 text-sm', test.ok ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-destructive/10 text-destructive')}>{test.msg}</p>}
        </div>
      </Card>
      <Card title="Model" description="Models listed live from your NVIDIA API account.">
        {modelErr ? <p className="text-sm text-destructive">{modelErr}</p> : (
          <div className="space-y-2">
            <Input placeholder={models ? `Filter ${models.length} models (e.g. gpt-oss, nemotron)` : 'Loading models…'} value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Select value={ai.model} onChange={(e) => setAi({ ...ai, model: e.target.value })} size={6} className="h-auto">
              <option value="">Server default ({system?.defaultModel})</option>
              {shown.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
            <p className="text-xs text-muted-foreground">Selected: <b>{ai.model || system?.defaultModel}</b>. Use “Test connection” to confirm your account can use it.</p>
          </div>
        )}
      </Card>
      <Card title="Response style">
        <div className="space-y-4">
          <Field label="Response length">
            <div className="flex gap-2">
              {(['short', 'medium', 'long'] as const).map((l) => (
                <button key={l} onClick={() => setAi({ ...ai, responseLength: l, maxTokens: lengthToTokens[l] })} className={cn('rounded-lg border px-4 py-2 text-sm capitalize', ai.responseLength === l && 'border-primary bg-primary/10 text-primary')}>{l}</button>
              ))}
            </div>
          </Field>
          <Field label={`Max output tokens: ${ai.maxTokens}`}><input type="range" min={256} max={8192} step={128} value={ai.maxTokens} onChange={(e) => setAi({ ...ai, maxTokens: Number(e.target.value) })} className="w-full accent-[hsl(var(--primary))]" /></Field>
          <Field label={`Creativity (temperature): ${ai.temperature.toFixed(1)}`} hint="Lower = focused and consistent. Higher = more creative. Some models ignore this.">
            <input type="range" min={0} max={1.5} step={0.1} value={ai.temperature} onChange={(e) => setAi({ ...ai, temperature: Number(e.target.value) })} className="w-full accent-[hsl(var(--primary))]" />
          </Field>
        </div>
      </Card>
      <Card title="Default instructions & memory">
        <div className="space-y-4">
          <Field label="Default system instructions" hint="Added to every AI request, e.g. your brand voice or region."><Textarea value={ai.systemPrompt} onChange={(e) => setAi({ ...ai, systemPrompt: e.target.value })} rows={5} maxLength={4000} placeholder="e.g. I'm a digital marketer in India. Use Indian English and INR when relevant." /></Field>
          <label className="flex items-center gap-3 text-sm"><Switch checked={ai.memoryEnabled} onCheckedChange={(v) => setAi({ ...ai, memoryEnabled: v })} /> Use AI Memory in answers</label>
          <label className="flex items-center gap-3 text-sm"><Switch checked={ai.smartRouting} onCheckedChange={(v) => setAi({ ...ai, smartRouting: v })} /> Suggest the best module after chat answers</label>
        </div>
      </Card>
      <div className="flex justify-end gap-2 lg:col-span-2">
        <Button variant="outline" disabled={!dirty} onClick={() => setAi(settings!.ai)}>Cancel</Button>
        <Button
          disabled={!dirty}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await updateSettings({ ai });
              toast.success('AI settings saved');
            } catch (e) {
              toast.error(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Save /> Save AI settings
        </Button>
      </div>
    </div>
  );
}

function Security() {
  const { user, refreshUser, logout } = useApp();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<{ id: string; current: boolean; userAgent: string; ip: string; lastSeenAt: number; createdAt: number }[]>([]);
  const [otp, setOtp] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [disablePw, setDisablePw] = useState('');
  const [codesPw, setCodesPw] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const loadSessions = () => api<{ sessions: typeof sessions }>('/auth/sessions').then((r) => setSessions(r.sessions)).catch(() => undefined);
  useEffect(() => {
    loadSessions();
  }, []);
  const call = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Change password" description="Other devices are signed out when you change it.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (pw.newPassword !== pw.confirm) return toast.error('New passwords do not match.');
            call(async () => {
              await api('/auth/password', { json: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } });
              setPw({ currentPassword: '', newPassword: '', confirm: '' });
              toast.success('Password changed');
              loadSessions();
            });
          }}
        >
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} required /></Field>
          <Field label="New password" hint="At least 10 characters with letters and numbers."><Input type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} required /></Field>
          <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} required /></Field>
          <Button type="submit" loading={busy}><KeyRound /> Change password</Button>
        </form>
      </Card>
      <Card title="Two-step verification (optional OTP)" description="Use a free authenticator app (Google Authenticator, Microsoft Authenticator, 2FAS, Authy).">
        {user?.otpEnabled ? (
          <div className="space-y-3">
            <Badge variant="success"><ShieldCheck /> Enabled</Badge>
            <Field label="Password to turn off"><Input type="password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} /></Field>
            <Button variant="outline" loading={busy} disabled={!disablePw} onClick={() => call(async () => { await api('/auth/otp/disable', { json: { password: disablePw } }); setDisablePw(''); await refreshUser(); toast.success('Two-step verification turned off'); })}>Turn off</Button>
          </div>
        ) : otp ? (
          <div className="space-y-3">
            <p className="text-sm">1. Scan this QR code in your authenticator app:</p>
            <img src={otp.qr} alt="Authenticator QR code" className="h-44 w-44 rounded-lg bg-white p-2" />
            <p className="text-xs text-muted-foreground">Or enter this key manually: <code className="break-all">{otp.secret}</code></p>
            <p className="text-sm">2. Enter the 6-digit code it shows:</p>
            <div className="flex gap-2">
              <Input value={otpCode} onChange={(e) => setOtpCode(e.target.value)} inputMode="numeric" maxLength={6} className="w-36 text-center font-mono tracking-widest" />
              <Button loading={busy} onClick={() => call(async () => { await api('/auth/otp/enable', { json: { code: otpCode } }); setOtp(null); setOtpCode(''); await refreshUser(); toast.success('Two-step verification enabled'); })}>Verify & enable</Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" loading={busy} onClick={() => call(async () => { const r = await api<{ secret: string; uri: string }>('/auth/otp/setup', { method: 'POST' }); setOtp({ ...r, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 300 }) }); })}><ShieldCheck /> Set up two-step verification</Button>
        )}
      </Card>
      <Card title="Account recovery codes" description={`You have ${user?.recoveryCodesLeft ?? 0} unused recovery code(s). Each resets your password once if you forget it.`}>
        {codes ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-muted p-3 font-mono text-sm">{codes.map((c) => <div key={c}>{c}</div>)}</div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => copyText(codes.join('\n'))}><Copy /> Copy</Button>
              <Button size="sm" variant="outline" onClick={() => downloadText('my-ai-workspace-recovery-codes.txt', codes.join('\n'), 'text/plain')}><Download /> Download</Button>
              <Button size="sm" onClick={() => setCodes(null)}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label="Password" className="flex-1"><Input type="password" value={codesPw} onChange={(e) => setCodesPw(e.target.value)} /></Field>
            <Button variant="outline" loading={busy} disabled={!codesPw} onClick={() => call(async () => { const r = await api<{ recoveryCodes: string[] }>('/auth/recovery-codes', { json: { password: codesPw } }); setCodes(r.recoveryCodes); setCodesPw(''); await refreshUser(); })}>Generate new codes</Button>
          </div>
        )}
      </Card>
      <Card title="Active sessions" description="Sessions last 14 days and renew while you use the app.">
        <ul className="space-y-2 text-sm">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-start gap-3 rounded-lg border p-2">
              <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs">{s.userAgent || 'Unknown device'}</div>
                <div className="text-[11px] text-muted-foreground">IP {s.ip} · last active {fmtDate(s.lastSeenAt, true)}</div>
              </div>
              {s.current && <Badge variant="success">This device</Badge>}
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={sessions.length < 2} onClick={() => call(async () => { const r = await api<{ revoked: number }>('/auth/sessions/revoke-others', { method: 'POST' }); toast.success(`Signed out ${r.revoked} other session(s)`); loadSessions(); })}>Sign out other devices</Button>
          <Button size="sm" variant="ghost" onClick={logout}><LogOut /> Log out</Button>
        </div>
      </Card>
    </div>
  );
}

function DataMgmt() {
  const { resetLayout, refresh } = useApp();
  const [confirm, setConfirm] = useState<null | { title: string; description: string; requireText?: string; label: string; run: () => Promise<void> }>(null);
  const [pw, setPw] = useState('');
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const doImport = async (f: File) => {
    if (f.size > 20 * 1024 * 1024) return toast.error('File too large (max 20 MB).');
    setImporting(true);
    try {
      const r = await api<{ imported: Record<string, number> }>('/account/import', { raw: await f.text(), headers: { 'content-type': 'application/json' } });
      toast.success(`Imported: ${Object.entries(r.imported).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ') || 'nothing'}`);
      await refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const actions: { title: string; description: string; label: string; requireText?: string; run: () => Promise<void> }[] = [
    { title: 'Delete all conversations', description: 'Removes your entire AI chat history.', label: 'Delete conversations', requireText: 'DELETE', run: async () => { await api('/data/conversations', { method: 'DELETE' }); toast.success('Conversations deleted'); } },
    { title: 'Clear AI memory', description: 'Deletes every memory and its history.', label: 'Clear memories', requireText: 'DELETE', run: async () => { await api('/data/memories', { method: 'DELETE' }); toast.success('Memory cleared'); } },
    { title: 'Delete all documents', description: 'Deletes uploaded documents and their stored files.', label: 'Delete documents', requireText: 'DELETE', run: async () => { await api('/documents', { method: 'DELETE' }); toast.success('Documents deleted'); } },
    { title: 'Reset customizations', description: 'Restores the default dashboard, navigation and welcome texts.', label: 'Reset layout', run: async () => { await resetLayout(); toast.success('Layout reset'); } },
  ];
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Export your data" description="Download everything (profile, settings, layout, tasks, drafts, calendar, memories, assistants, prompts, workflows, conversations, document text, analytics) as JSON.">
        <Button onClick={() => downloadFromApi('/account/export', 'my-ai-workspace-export.json').then(() => toast.success('Export downloaded')).catch((e) => toast.error(errorMessage(e)))}><Download /> Export data</Button>
      </Card>
      <Card title="Import data" description="Import a MY AI WORKSPACE export file. Items are added alongside existing ones (tasks, drafts, calendar, memories, assistants, prompts, workflows, layout, settings).">
        <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => e.target.files?.[0] && doImport(e.target.files[0])} />
        <Button variant="outline" onClick={() => fileRef.current?.click()} loading={importing}><Upload /> Import JSON</Button>
      </Card>
      {actions.map((a) => (
        <Card key={a.title} title={a.title} description={a.description}>
          <Button variant="outline" className="text-destructive" onClick={() => setConfirm(a)}><Trash2 /> {a.label}</Button>
        </Card>
      ))}
      <Card title="Delete personal data" description="Wipes all content, profile details, photo, settings and layout but keeps your login." className="border-destructive/40">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Confirm with password" className="flex-1"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Button
            variant="destructive"
            disabled={!pw}
            onClick={() =>
              setConfirm({
                title: 'Delete ALL personal data?',
                description: 'This cannot be undone. Export your data first if you might need it.',
                requireText: 'DELETE',
                label: 'Delete everything',
                run: async () => {
                  await api('/account/delete-personal-data', { json: { password: pw, confirm: 'DELETE' } });
                  setPw('');
                  toast.success('Personal data deleted');
                  await refresh();
                },
              })
            }
          >
            <Trash2 /> Delete personal data
          </Button>
        </div>
      </Card>
      <Card title="Delete account" description="Deletes everything including your login. The workspace returns to first-time setup (which requires your SETUP_CODE)." className="border-destructive/40">
        <Button
          variant="destructive"
          disabled={!pw}
          onClick={() =>
            setConfirm({
              title: 'Delete your account permanently?',
              description: 'Enter your password in the “Delete personal data” card first. Everything will be erased.',
              requireText: 'DELETE MY ACCOUNT',
              label: 'Delete account',
              run: async () => {
                await api('/account/delete-account', { json: { password: pw, confirm: 'DELETE MY ACCOUNT' } });
                toast.success('Account deleted');
                await refresh();
              },
            })
          }
        >
          <Trash2 /> Delete account
        </Button>
        {!pw && <p className="mt-2 text-xs text-muted-foreground">Enter your password in the card above to enable this.</p>}
      </Card>
      <ConfirmDialog open={Boolean(confirm)} onOpenChange={(v) => !v && setConfirm(null)} title={confirm?.title ?? ''} description={confirm?.description} requireText={confirm?.requireText} confirmLabel={confirm?.label} onConfirm={() => confirm!.run()} />
    </div>
  );
}

function About() {
  const { system } = useApp();
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Where your data lives">
        <ul className="space-y-2 text-sm">
          <li className="flex items-center gap-2"><Database className="h-4 w-4 text-primary" /> Database: Cloudflare D1 (your account)</li>
          <li className="flex items-center gap-2"><Database className="h-4 w-4 text-primary" /> File storage: {system?.storage === 'r2' ? 'Cloudflare R2' : 'Cloudflare D1 (R2 not enabled; files up to 1.8 MB)'}</li>
          <li className="flex items-center gap-2"><PlugZap className="h-4 w-4 text-primary" /> AI: NVIDIA API via a server-side proxy</li>
        </ul>
      </Card>
      <Card title="Free-tier limits to know (checked Dec 2026)">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>Cloudflare Workers/Pages Functions free plan: 100,000 requests per day, 10 ms CPU per request.</li>
          <li>Cloudflare D1 free: 5 million rows read and 100,000 rows written per day, 5 GB storage. Limits reset at 00:00 UTC.</li>
          <li>Cloudflare Pages free: 500 builds per month.</li>
          <li>NVIDIA build.nvidia.com free access: limited credits (about 1,000 to start) and about 40 requests per minute per model. When exhausted, AI features show a clear error.</li>
          <li>R2 (optional) free: 10 GB storage, but Cloudflare requires a payment method to enable it.</li>
          <li>No uptime guarantee: free services can change their terms.</li>
        </ul>
      </Card>
    </div>
  );
}
