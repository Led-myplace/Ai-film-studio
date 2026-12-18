import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { CheckCircle2, Copy, Database, Download, KeyRound, LogOut, Monitor, Moon, PlugZap, Save, ShieldCheck, Sun, Trash2, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadFromApi, errorMessage } from '@/lib/api';
import { useApp, type Settings as S } from '@/lib/app-context';
import { UI_LANGUAGES } from '@/lib/i18n';
import { bytes, useLoad } from '@/components/film';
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
      <PageHeader title="Settings" description="Profile, appearance and accessibility, interface language, security and your data." icon="Settings" />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="appearance">Appearance & accessibility</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="data">Data</TabsTrigger>
          <TabsTrigger value="about">Limits & about</TabsTrigger>
        </TabsList>
        <TabsContent value="profile"><Profile /></TabsContent>
        <TabsContent value="appearance"><Appearance /></TabsContent>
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
      <Card title="Profile photo" description="Shown in the sidebar and to collaborators."><PhotoEditor /></Card>
      <Card title="Personal information">
        <form onSubmit={save} className="space-y-4">
          <Field label="Display name"><Input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} required maxLength={80} /></Field>
          <Field label="Professional title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={120} placeholder="e.g. Director, Screenwriter" /></Field>
          <Field label="About me" hint="Shown to collaborators on your projects."><Textarea value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} rows={4} maxLength={1000} /></Field>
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
      <Card title="Interface language" description="The language of menus and buttons. Each film has its own language, set in the project.">
        <Select value={settings.uiLanguage} onChange={(e) => set({ uiLanguage: e.target.value as S['uiLanguage'] })} aria-label="Interface language">
          {UI_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </Select>
      </Card>
      <Card title="Theme">
        <div className="grid grid-cols-2 gap-3">
          {(['dark', 'light'] as const).map((t) => (
            <button key={t} onClick={() => set({ theme: t })} aria-pressed={settings.theme === t} className={cn('flex items-center gap-3 rounded-xl border p-4 text-left', settings.theme === t && 'border-primary ring-2 ring-primary/30')}>
              {t === 'dark' ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
              <div className="font-medium capitalize">{t} mode</div>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Accent color">
        <div className="flex flex-wrap gap-3">
          {accents.map((a) => (
            <button key={a.id} onClick={() => set({ accent: a.id })} aria-label={`Accent ${a.id}`} aria-pressed={settings.accent === a.id} className={cn('h-10 w-10 rounded-full ring-offset-2 ring-offset-background transition', settings.accent === a.id && 'ring-2 ring-foreground')} style={{ background: a.color }} />
          ))}
        </div>
      </Card>
      <Card title="Text size">
        <div className="flex flex-wrap gap-2">
          {(['sm', 'md', 'lg', 'xl'] as const).map((s) => (
            <button key={s} onClick={() => set({ fontSize: s })} aria-pressed={settings.fontSize === s} className={cn('rounded-lg border px-4 py-2', settings.fontSize === s && 'border-primary bg-primary/10 text-primary', s === 'sm' ? 'text-sm' : s === 'lg' ? 'text-lg' : s === 'xl' ? 'text-xl' : '')}>{{ sm: 'Small', md: 'Medium', lg: 'Large', xl: 'Extra large' }[s]}</button>
          ))}
        </div>
      </Card>
      <Card title="Accessibility" description="Keyboard navigation works everywhere (Tab, Enter, Esc). A 'Skip to content' link appears on the first Tab press.">
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-3"><Switch checked={settings.highContrast} onCheckedChange={(v) => set({ highContrast: v })} /> High contrast</label>
          <label className="flex items-center gap-3"><Switch checked={settings.reduceMotion} onCheckedChange={(v) => set({ reduceMotion: v })} /> Reduce motion (no animations)</label>
          <label className="flex items-center gap-3"><Switch checked={settings.captions} onCheckedChange={(v) => set({ captions: v })} /> Show subtitles by default in previews</label>
          <label className="flex items-center gap-3"><Switch checked={settings.sidebarCollapsed} onCheckedChange={(v) => set({ sidebarCollapsed: v })} /> Compact sidebar on desktop</label>
        </div>
      </Card>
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
              <Button size="sm" variant="outline" onClick={() => downloadText('ai-film-studio-recovery-codes.txt', codes.join('\n'), 'text/plain')}><Download /> Download</Button>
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
  const { refresh } = useApp();
  const usage = useLoad<{ projects: number; storageBytes: number; rendersToday: number; exportsToday: number; limits: Record<string, unknown> }>('/account/usage');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Your usage" description="Fair-use limits keep the free service available to everyone. Nothing is paywalled.">
        {usage.data && <ul className="space-y-1 text-sm">
          <li>Projects you own: <b>{usage.data.projects}</b></li>
          <li>Stored files: <b>{bytes(usage.data.storageBytes)}</b></li>
          <li>Scene renders today: <b>{usage.data.rendersToday}</b> of {String(usage.data.limits.rendersPerDay)}</li>
          <li>Exports today: <b>{usage.data.exportsToday}</b> of {String(usage.data.limits.exportsPerDay)}</li>
        </ul>}
      </Card>
      <Card title="Export your data" description="Download your profile, settings, projects, screenplays, characters, plans, comments and consent records as JSON.">
        <Button onClick={() => downloadFromApi('/account/export', 'ai-film-studio-my-data.json').then(() => toast.success('Export downloaded')).catch((e) => toast.error(errorMessage(e)))}><Download /> Export my data</Button>
      </Card>
      <Card title="Delete account" description="Deletes your account, the projects you own and their files. Projects you only collaborate on stay with their owners. Copies in backups are removed within 30 days." className="border-destructive/40">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Confirm with password" className="flex-1"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></Field>
          <Button variant="destructive" disabled={!pw} onClick={() => setConfirm(true)}><Trash2 /> Delete account</Button>
        </div>
        <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Delete your account permanently?" description="Everything you own will be erased." requireText="DELETE MY ACCOUNT" confirmLabel="Delete account" onConfirm={async () => { await api('/account/delete-account', { json: { password: pw, confirm: 'DELETE MY ACCOUNT' } }); toast.success('Account deleted'); await refresh(); }} />
      </Card>
    </div>
  );
}

function About() {
  const { system } = useApp();
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Where your data lives">
        <ul className="space-y-2 text-sm">
          <li className="flex items-center gap-2"><Database className="h-4 w-4 text-primary" /> Database: Cloudflare D1</li>
          <li className="flex items-center gap-2"><Database className="h-4 w-4 text-primary" /> Files: {system?.storage === 'r2' ? 'Cloudflare R2' : 'Cloudflare D1 (files up to 1.8 MB; larger renders stay on the render worker)'}</li>
          <li className="flex items-center gap-2"><PlugZap className="h-4 w-4 text-primary" /> AI writing: {system?.aiConfigured ? 'NVIDIA API (server-side)' : 'not connected'}</li>
          <li className="flex items-center gap-2"><PlugZap className="h-4 w-4 text-primary" /> Rendering: your own render workers (CPU or GPU computers)</li>
        </ul>
      </Card>
      <Card title="Free-tier limits to know (checked Dec 2026)">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>Cloudflare Pages Functions free plan: 100,000 requests per day.</li>
          <li>Cloudflare D1 free: 5 million rows read and 100,000 rows written per day, 5 GB storage.</li>
          <li>R2 (optional) free: 10 GB storage; Cloudflare asks for a payment method to enable it.</li>
          <li>NVIDIA build.nvidia.com free access: limited credits and about 40 requests per minute.</li>
          <li>Video rendering is not done on Cloudflare (no GPUs there): it runs on render workers you connect.</li>
        </ul>
      </Card>
    </div>
  );
}
