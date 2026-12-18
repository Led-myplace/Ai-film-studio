// Administration: AI Model Management Centre, render workers, infrastructure monitoring,
// analytics (real database events only), moderation, users, audit log and backup.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Copy, Database, Download, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadFromApi, errorMessage } from '@/lib/api';
import { copyText, fmtDate } from '@/lib/utils';
import { PageHeader, StatCard } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { KV, Loadable, Section, Status, act, bytes, ms, useLoad } from '@/components/film';

export default function AdminPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'models';
  return (
    <div>
      <PageHeader title="Administration" description="Models and licences, render workers, infrastructure, analytics, moderation and backups." icon="Cpu" />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="models">Model Centre</TabsTrigger><TabsTrigger value="workers">Render workers</TabsTrigger><TabsTrigger value="infra">Infrastructure</TabsTrigger>
          <TabsTrigger value="analytics">Analytics</TabsTrigger><TabsTrigger value="moderation">Moderation</TabsTrigger><TabsTrigger value="users">Users</TabsTrigger><TabsTrigger value="audit">Audit & backup</TabsTrigger>
        </TabsList>
        <TabsContent value="models"><Models /></TabsContent>
        <TabsContent value="workers"><Workers /></TabsContent>
        <TabsContent value="infra"><Infra /></TabsContent>
        <TabsContent value="analytics"><Analytics /></TabsContent>
        <TabsContent value="moderation"><Moderation /></TabsContent>
        <TabsContent value="users"><Users /></TabsContent>
        <TabsContent value="audit"><Audit /></TabsContent>
      </Tabs>
    </div>
  );
}

// ======================= Model Centre =======================

interface ModelRow { id: string; name: string; task: string; version: string; source_url: string; licence: string; licence_url: string; commercial_use: string; min_vram_gb: number; min_ram_gb: number; size_gb: number; runs_on: string; enabled: number; fallback_id: string | null; licence_verified_at: number | null; verified_by_name: string | null; notes: string; config: Record<string, unknown>; evaluations: { n: number; avg_score: number } | null }

function Models() {
  const state = useLoad<{ models: ModelRow[]; downloads: { id: string; model_name: string; worker_name: string; size_gb: number; status: string; created_at: number }[]; llmUsage: { model: string; n: number }[]; register: number }>('/admin/models');
  const [edit, setEdit] = useState<ModelRow | null>(null);
  const [test, setTest] = useState<ModelRow | null>(null);
  return (
    <Loadable state={state}>
      {(d) => (
        <div className="space-y-5">
          <Section title="AI Model Register" description="Every model is disabled until an administrator reviews its licence and enables it. Commercial projects never use models whose licence forbids or is unclear about commercial use. Fallbacks are used when a model is unavailable."
            actions={<><Button size="sm" variant="outline" onClick={async () => { const r = await act(() => api<{ added: number }>('/admin/models/seed', { json: {} })); if (r) toast.success(`${r.added} model(s) added from the built-in register`); state.reload(); }}><Database /> Load built-in register ({d.register})</Button>
              <Button size="sm" onClick={() => setEdit({ id: '', name: '', task: 'tts', version: '', source_url: '', licence: '', licence_url: '', commercial_use: 'unknown', min_vram_gb: 0, min_ram_gb: 0, size_gb: 0, runs_on: 'worker', enabled: 0, fallback_id: null, licence_verified_at: null, verified_by_name: null, notes: '', config: {}, evaluations: null })}><Plus /> Register model</Button></>}>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-muted-foreground"><th className="py-2 pr-2">Model</th><th className="pr-2">Task</th><th className="pr-2">Licence</th><th className="pr-2">Commercial</th><th className="pr-2">Needs</th><th className="pr-2">Fallback</th><th className="pr-2">Reviews</th><th className="pr-2">Status</th><th /></tr></thead>
                <tbody className="divide-y">
                  {d.models.map((m) => (
                    <tr key={m.id} className="align-top">
                      <td className="py-2 pr-2"><b>{m.name}</b><div className="text-muted-foreground">{m.id} · v{m.version}</div>{m.source_url && <a className="text-primary underline" href={m.source_url} target="_blank" rel="noopener noreferrer">source</a>}</td>
                      <td className="pr-2">{m.task}</td>
                      <td className="pr-2">{m.licence_url ? <a className="underline" href={m.licence_url} target="_blank" rel="noopener noreferrer">{m.licence}</a> : m.licence}<div className="text-muted-foreground">{m.licence_verified_at ? `verified ${fmtDate(m.licence_verified_at)} by ${m.verified_by_name ?? '?'}` : 'not verified'}</div></td>
                      <td className="pr-2"><Status value={m.commercial_use === 'yes' ? 'pass' : m.commercial_use === 'no' ? 'fail' : 'warn'} /> {m.commercial_use}</td>
                      <td className="pr-2">{m.runs_on === 'api' ? 'API' : `${m.min_vram_gb} GB VRAM, ${m.min_ram_gb} GB RAM, ${m.size_gb} GB`}</td>
                      <td className="pr-2">{m.fallback_id ?? '-'}</td>
                      <td className="pr-2">{m.evaluations ? `${m.evaluations.avg_score.toFixed(1)}/10 (${m.evaluations.n})` : '-'}</td>
                      <td className="pr-2">{m.enabled ? <Badge variant="success">enabled</Badge> : <Badge variant="outline">disabled</Badge>}</td>
                      <td className="whitespace-nowrap">
                        {!m.licence_verified_at && <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/admin/models/${m.id}`, { method: 'PATCH', json: { verifyLicence: true } }), 'Licence marked as verified'); state.reload(); }}><ShieldCheck /> Verify licence</Button>}
                        <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/admin/models/${m.id}`, { method: 'PATCH', json: { enabled: !m.enabled } }), m.enabled ? 'Disabled' : 'Enabled'); state.reload(); }}>{m.enabled ? 'Disable' : 'Enable'}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEdit(m)}>Edit</Button>
                        <Button size="sm" variant="ghost" onClick={() => setTest(m)}>Test / rate</Button>
                      </td>
                    </tr>
                  ))}
                  {!d.models.length && <tr><td colSpan={9} className="py-4 text-center text-muted-foreground">No models registered. Load the built-in register to start.</td></tr>}
                </tbody>
              </table>
            </div>
          </Section>
          <Section title="Model download requests" description="Render workers never download large model files on their own. Approve or deny each request.">
            <ul className="divide-y text-sm">
              {d.downloads.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-2 py-2"><b>{x.model_name}</b> <span className="text-muted-foreground">({x.size_gb} GB) for worker {x.worker_name} · {fmtDate(x.created_at, true)}</span><Status value={x.status} />
                  {x.status === 'requested' && <span className="ml-auto flex gap-2"><Button size="sm" onClick={async () => { await act(() => api(`/admin/downloads/${x.id}/approve`, { json: {} }), 'Approved'); state.reload(); }}>Approve</Button><Button size="sm" variant="outline" onClick={async () => { await act(() => api(`/admin/downloads/${x.id}/deny`, { json: {} }), 'Denied'); state.reload(); }}>Deny</Button></span>}
                </li>
              ))}
              {!d.downloads.length && <li className="py-2 text-muted-foreground">No requests.</li>}
            </ul>
          </Section>
          {d.llmUsage.length > 0 && <Section title="Language model usage"><KV data={Object.fromEntries(d.llmUsage.map((u) => [u.model ?? 'unknown', `${u.n} calls`]))} /></Section>}
          <ModelEditor m={edit} onClose={() => setEdit(null)} onSaved={state.reload} />
          <ModelTest m={test} onClose={() => setTest(null)} />
        </div>
      )}
    </Loadable>
  );
}

function ModelEditor({ m, onClose, onSaved }: { m: ModelRow | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<ModelRow | null>(null);
  const cur = f && m && f.id === m.id ? f : m;
  const set = (p: Partial<ModelRow>) => setF({ ...(cur as ModelRow), ...p });
  const isNew = m ? !m.name : false;
  const [cfg, setCfg] = useState('');
  return (
    <Dialog open={Boolean(m)} onOpenChange={(v) => { if (!v) { onClose(); setF(null); setCfg(''); } }}>
      {cur && (
        <DialogContent title={isNew ? 'Register a model' : `Edit ${cur.name}`} description="Changing the version, licence or commercial-use field clears the licence verification." wide>
          <div className="grid max-h-[60vh] gap-3 overflow-y-auto sm:grid-cols-2">
            <Field label="ID"><Input value={cur.id} disabled={!isNew} onChange={(e) => set({ id: e.target.value })} placeholder="my-model" /></Field>
            <Field label="Name"><Input value={cur.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Task"><Select value={cur.task} onChange={(e) => set({ task: e.target.value })}>{['llm', 'tts', 'music', 'sfx', 'image', 'video', 'lipsync', 'asr', 'face_qc', 'encoder'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field label="Version"><Input value={cur.version} onChange={(e) => set({ version: e.target.value })} /></Field>
            <Field label="Source URL"><Input value={cur.source_url} onChange={(e) => set({ source_url: e.target.value })} /></Field>
            <Field label="Licence"><Input value={cur.licence} onChange={(e) => set({ licence: e.target.value })} /></Field>
            <Field label="Licence URL"><Input value={cur.licence_url} onChange={(e) => set({ licence_url: e.target.value })} /></Field>
            <Field label="Commercial use"><Select value={cur.commercial_use} onChange={(e) => set({ commercial_use: e.target.value })}>{['yes', 'no', 'conditional', 'unknown'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field label="Runs on"><Select value={cur.runs_on} onChange={(e) => set({ runs_on: e.target.value })}><option value="worker">Render worker</option><option value="api">Hosted API</option></Select></Field>
            <Field label="Fallback model ID"><Input value={cur.fallback_id ?? ''} onChange={(e) => set({ fallback_id: e.target.value || null })} /></Field>
            <Field label="Min GPU memory (GB)"><Input type="number" value={cur.min_vram_gb} onChange={(e) => set({ min_vram_gb: Number(e.target.value) })} /></Field>
            <Field label="Min RAM (GB)"><Input type="number" value={cur.min_ram_gb} onChange={(e) => set({ min_ram_gb: Number(e.target.value) })} /></Field>
            <Field label="Download size (GB)"><Input type="number" value={cur.size_gb} onChange={(e) => set({ size_gb: Number(e.target.value) })} /></Field>
            <Field label="Worker config (JSON)" hint='e.g. {"engine":"kokoro"}'><Input value={cfg || JSON.stringify(cur.config ?? {})} onChange={(e) => setCfg(e.target.value)} className="font-mono" /></Field>
            <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={cur.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
          </div>
          <div className="mt-3 flex justify-between gap-2">
            {!isNew ? <Button variant="ghost" className="text-destructive" onClick={async () => { await act(() => api(`/admin/models/${cur.id}`, { method: 'DELETE' }), 'Removed'); onClose(); onSaved(); }}><Trash2 /> Remove</Button> : <span />}
            <Button onClick={async () => {
              let config: unknown;
              try { config = JSON.parse(cfg || JSON.stringify(cur.config ?? {})); } catch { toast.error('Config is not valid JSON'); return; }
              const { id, name, task, version, source_url, licence, licence_url, commercial_use, min_vram_gb, min_ram_gb, size_gb, runs_on, fallback_id, notes } = cur;
              const payload = { name, task, version, source_url, licence, licence_url, commercial_use, min_vram_gb, min_ram_gb, size_gb, runs_on, fallback_id, notes, config };
              const r = await act(() => isNew ? api('/admin/models', { json: { id, ...payload } }) : api(`/admin/models/${id}`, { method: 'PATCH', json: payload }), 'Saved');
              if (r) { onClose(); setF(null); setCfg(''); onSaved(); }
            }}>Save</Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

function ModelTest({ m, onClose }: { m: ModelRow | null; onClose: () => void }) {
  const projects = useLoad<{ projects: { id: string; title: string }[] }>(m ? '/film/projects' : null);
  const [prompt, setPrompt] = useState('The rain had not stopped for three days.');
  const [projectId, setProjectId] = useState('');
  const [score, setScore] = useState(7);
  const [notes, setNotes] = useState('');
  return (
    <Dialog open={Boolean(m)} onOpenChange={(v) => !v && onClose()}>
      {m && (
        <DialogContent title={`Test and rate ${m.name}`} description="A test job runs on a render worker; the output is attached to the chosen project. Ratings feed the model comparison.">
          <Field label="Test prompt / text"><Textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field>
          <Field label="Attach output to project"><Select value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">Choose…</option>{projects.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select></Field>
          <Button className="mt-2" variant="outline" disabled={!projectId} onClick={async () => { await act(() => api(`/admin/models/${m.id}/test`, { json: { prompt, projectId } }), 'Test queued: see the project production queue'); }}>Run test</Button>
          <hr className="my-4" />
          <Field label={`Your rating: ${score}/10`}><input type="range" min={0} max={10} value={score} onChange={(e) => setScore(Number(e.target.value))} className="w-full" /></Field>
          <Field label="Notes"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <Button className="mt-2" onClick={async () => { await act(() => api(`/admin/models/${m.id}/evaluations`, { json: { score, notes, prompt } }), 'Rating saved'); onClose(); }}>Save rating</Button>
        </DialogContent>
      )}
    </Dialog>
  );
}

// ======================= Workers =======================

function Workers() {
  const state = useLoad<{ workers: { id: string; name: string; tier: string; status: string; online: boolean; last_seen_at: number | null; hardware: { gpus?: { name: string; vramGb: number }[]; cpuModel?: string; cpuCores?: number; ramGb?: number; diskFreeGb?: number; os?: string; tools?: Record<string, boolean> }; capabilities: string[]; lastSample: { cpu: number; ramUsedGb: number; ramTotalGb: number; diskFreeGb: number; gpus: { util: number; memUsedGb: number; memTotalGb: number }[]; at: number } | null }[] }>('/admin/workers', 15000);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  return (
    <div className="space-y-5">
      <Section title="Add a render worker" description="Run the worker on any computer with Node.js 20+ and ffmpeg (GPU optional). It detects its own hardware.">
        <form className="flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await act(() => api<{ token: string }>('/admin/workers', { json: { name } })); if (r) { setToken(r.token); setName(''); state.reload(); } }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Studio PC (RTX 4070)" className="max-w-xs" required aria-label="Worker name" /><Button type="submit"><Plus /> Create token</Button>
        </form>
        {token && (
          <div className="mt-3 rounded-lg border bg-muted/40 p-3 text-xs">
            <p className="mb-1 font-medium">Copy this token now. It is shown only once.</p>
            <pre className="whitespace-pre-wrap break-all">{`AFS_API=${location.origin}/api AFS_WORKER_TOKEN=${token} npm run worker`}</pre>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => copyText(`AFS_API=${location.origin}/api AFS_WORKER_TOKEN=${token} npm run worker`).then(() => toast.success('Copied'))}><Copy /> Copy command</Button>
            <p className="mt-2 text-muted-foreground">On Windows PowerShell: <code>{`$env:AFS_API="${location.origin}/api"; $env:AFS_WORKER_TOKEN="${token}"; npm run worker`}</code></p>
          </div>
        )}
      </Section>
      <Section title="Workers">
        <Loadable state={state}>
          {(d) => (
            <ul className="grid gap-4 lg:grid-cols-2">
              {d.workers.map((w) => (
                <li key={w.id} className="rounded-xl border p-4 text-sm">
                  <div className="flex items-center gap-2"><b>{w.name}</b><Badge variant={w.online ? 'success' : 'outline'}>{w.online ? 'online' : 'offline'}</Badge><Badge variant="secondary">tier {w.tier ?? '?'}</Badge>{w.status === 'disabled' && <Badge variant="danger">disabled</Badge>}</div>
                  <KV className="mt-2 text-xs" data={{
                    GPU: w.hardware.gpus?.length ? w.hardware.gpus.map((g) => `${g.name} (${g.vramGb} GB)`).join(', ') : 'none (CPU only)',
                    CPU: w.hardware.cpuModel ? `${w.hardware.cpuModel} · ${w.hardware.cpuCores} cores` : '', RAM: w.hardware.ramGb ? `${w.hardware.ramGb} GB` : '', Disk: w.hardware.diskFreeGb ? `${w.hardware.diskFreeGb} GB free` : '', OS: w.hardware.os,
                    Tools: Object.entries(w.hardware.tools ?? {}).filter(([, v]) => v).map(([k]) => k).join(', '), Capabilities: w.capabilities.join(', '),
                    'Last seen': w.last_seen_at ? fmtDate(w.last_seen_at, true) : 'never',
                    Load: w.lastSample ? `CPU ${Math.round(w.lastSample.cpu)}% · RAM ${w.lastSample.ramUsedGb.toFixed(1)}/${w.lastSample.ramTotalGb.toFixed(1)} GB${w.lastSample.gpus.map((g) => ` · GPU ${Math.round(g.util)}% ${g.memUsedGb.toFixed(1)}/${g.memTotalGb.toFixed(1)} GB`).join('')}` : '',
                  }} />
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" variant="outline" onClick={async () => { await act(() => api(`/admin/workers/${w.id}`, { method: 'PATCH', json: { status: w.status === 'disabled' ? 'registered' : 'disabled' } })); state.reload(); }}>{w.status === 'disabled' ? 'Enable' : 'Disable'}</Button>
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={async () => { await act(() => api(`/admin/workers/${w.id}`, { method: 'DELETE' }), 'Worker removed'); state.reload(); }}><Trash2 /> Remove</Button>
                  </div>
                </li>
              ))}
              {!d.workers.length && <li className="text-muted-foreground">No workers yet. Without a worker, scenes queue but do not render.</li>}
            </ul>
          )}
        </Loadable>
      </Section>
    </div>
  );
}

// ======================= Infrastructure =======================

function Infra() {
  const state = useLoad<{ queue: { kind: string; status: string; n: number }[]; failed24h: number; retries24h: number; processing: { kind: string; n: number; avg_ms: number; avg_queue_ms: number }[]; concurrentUsers: number; storagePerUser: { username: string; bytes: number; files: number }[]; appStorage: { backend: string; d1BlobBytes: number; d1Blobs: number }; workers: { total: number; online: number }; fairUse: Record<string, unknown>; idleProjects: number }>('/admin/infrastructure', 20000);
  return (
    <Loadable state={state}>
      {(d) => {
        const queued = d.queue.filter((q) => q.status === 'queued').reduce((s, q) => s + q.n, 0);
        const running = d.queue.filter((q) => q.status === 'leased').reduce((s, q) => s + q.n, 0);
        return (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Queued jobs" value={queued} icon="ListTodo" color="#8b5cf6" />
              <StatCard label="Running jobs" value={running} icon="Activity" color="#3b82f6" />
              <StatCard label="Workers online" value={`${d.workers.online ?? 0} / ${d.workers.total ?? 0}`} icon="Cpu" color="#10b981" />
              <StatCard label="Active users (15 min)" value={d.concurrentUsers} icon="Users" color="#f59e0b" />
              <StatCard label="Failed jobs (24 h)" value={d.failed24h} icon="Flag" color="#f43f5e" />
              <StatCard label="Retries (24 h)" value={d.retries24h} icon="Workflow" color="#06b6d4" />
              <StatCard label="App storage" value={d.appStorage.backend === 'r2' ? 'R2' : bytes(d.appStorage.d1BlobBytes)} icon="Database" color="#64748b" hint={d.appStorage.backend === 'd1' ? `${d.appStorage.d1Blobs} files in D1` : ''} />
              <StatCard label="Idle projects" value={d.idleProjects} icon="Clock" color="#6366f1" />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Section title="Processing time (7 days, measured)"><KV data={Object.fromEntries(d.processing.map((p) => [p.kind, `${p.n} jobs · avg ${ms(p.avg_ms)} · avg wait ${ms(p.avg_queue_ms)}`]))} /></Section>
              <Section title="Queue by kind"><KV data={Object.fromEntries(d.queue.map((q) => [`${q.kind} ${q.status}`, q.n]))} /></Section>
              <Section title="Storage per user"><KV data={Object.fromEntries(d.storagePerUser.map((u) => [`@${u.username}`, `${bytes(u.bytes)} in ${u.files} files`]))} /></Section>
              <Section title="Fair-use limits (free for everyone)"><KV data={Object.fromEntries(Object.entries(d.fairUse).map(([k, v]) => [k, String(v)]))} /></Section>
            </div>
          </div>
        );
      }}
    </Loadable>
  );
}

// ======================= Analytics =======================

function Analytics() {
  const [cat, setCat] = useState<'production' | 'director' | 'infrastructure' | 'community'>('production');
  const [days, setDays] = useState(90);
  const [rates, setRates] = useState({ gpuHour: '', cpuHour: '' });
  const q = cat === 'infrastructure' && (rates.gpuHour || rates.cpuHour) ? `&rates=${encodeURIComponent(JSON.stringify({ gpuHour: Number(rates.gpuHour || 0), cpuHour: Number(rates.cpuHour || 0) }))}` : '';
  const state = useLoad<Record<string, unknown>>(`/admin/analytics/${cat}?days=${days}${q}`);
  const fmt = (k: string, v: unknown): React.ReactNode => {
    if (v === null || v === undefined) return 'no data yet';
    if (typeof v === 'number') return /Ms$/.test(k) ? ms(v) : /Bytes|bytes/.test(k) ? bytes(v) : /Rate$/.test(k) ? `${Math.round(v * 100)}%` : Number.isInteger(v) ? v : v.toFixed(2);
    if (Array.isArray(v)) return v.length ? v.map((x) => typeof x === 'object' ? Object.values(x as object).join(' · ') : String(x)).join('; ') : 'none';
    if (typeof v === 'object') return Object.entries(v as object).map(([a, b]) => `${a}: ${typeof b === 'number' ? (Number.isInteger(b) ? b : b.toFixed(2)) : b}`).join(', ') || 'none';
    return String(v);
  };
  return (
    <Section title="Analytics" description="Computed only from real database events. Nothing is sampled or estimated; empty means no data yet." actions={<>
      <Select value={cat} onChange={(e) => setCat(e.target.value as typeof cat)} className="w-auto" aria-label="Category"><option value="production">Production</option><option value="director">AI Director</option><option value="infrastructure">Infrastructure & cost</option><option value="community">Community</option></Select>
      <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-auto" aria-label="Period"><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="365">1 year</option></Select>
    </>}>
      {cat === 'infrastructure' && (
        <div className="mb-4 flex flex-wrap gap-3 text-sm">
          <Field label="Your GPU cost per hour"><Input type="number" min={0} step="0.01" value={rates.gpuHour} onChange={(e) => setRates({ ...rates, gpuHour: e.target.value })} className="w-32" /></Field>
          <Field label="Your CPU cost per hour"><Input type="number" min={0} step="0.01" value={rates.cpuHour} onChange={(e) => setRates({ ...rates, cpuHour: e.target.value })} className="w-32" /></Field>
        </div>
      )}
      <Loadable state={state}>{(d) => <KV data={Object.fromEntries(Object.entries(d).map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()), fmt(k, v)]))} />}</Loadable>
    </Section>
  );
}

// ======================= Moderation =======================

function Moderation() {
  const reports = useLoad<{ reports: { id: string; kind: string; target_kind: string; target_id: string; reason: string; details: string; claimant_contact: string; status: string; resolution: string | null; reporter: string; created_at: number }[] }>('/admin/reports');
  const appeals = useLoad<{ appeals: { id: string; username: string; subject_kind: string; subject_id: string; statement: string; status: string; created_at: number }[] }>('/admin/appeals');
  const [note, setNote] = useState('');
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Reports and copyright complaints" description="Acknowledge within 24 hours; resolve within 15 days.">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Decision note (sent to the user when an action is taken)" className="mb-3" aria-label="Decision note" />
        <Loadable state={reports}>
          {(d) => (
            <ul className="divide-y text-sm">
              {d.reports.map((r) => (
                <li key={r.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-2"><Badge variant={r.kind === 'copyright' ? 'warning' : 'secondary'}>{r.kind}</Badge><b>{r.reason}</b><Status value={r.status} /><span className="text-xs text-muted-foreground">{r.target_kind} {r.target_id} · by @{r.reporter} · {fmtDate(r.created_at, true)}</span></div>
                  {r.details && <p className="mt-1 text-xs">{r.details}</p>}{r.claimant_contact && <p className="text-xs">Contact: {r.claimant_contact}</p>}
                  {r.status === 'open' && <div className="mt-2 flex flex-wrap gap-1">{(['dismiss', 'hide_comment', 'unpublish', 'restrict_user', 'suspend_user'] as const).map((a) => <Button key={a} size="sm" variant={a === 'dismiss' ? 'ghost' : 'outline'} onClick={async () => { await act(() => api(`/admin/reports/${r.id}/resolve`, { json: { action: a, note } }), 'Resolved'); reports.reload(); }}>{a.replace('_', ' ')}</Button>)}</div>}
                </li>
              ))}
              {!d.reports.length && <li className="py-2 text-muted-foreground">No reports.</li>}
            </ul>
          )}
        </Loadable>
      </Section>
      <Section title="Appeals">
        <Loadable state={appeals}>
          {(d) => (
            <ul className="divide-y text-sm">
              {d.appeals.map((a) => (
                <li key={a.id} className="py-3"><div className="flex items-center gap-2"><b>@{a.username}</b><span className="text-xs">{a.subject_kind} {a.subject_id}</span><Status value={a.status} /></div><p className="mt-1">{a.statement}</p>
                  {a.status === 'open' && <div className="mt-2 flex gap-2"><Button size="sm" onClick={async () => { await act(() => api(`/admin/appeals/${a.id}/decide`, { json: { decision: 'overturned', note } }), 'Decision reversed'); appeals.reload(); }}>Accept appeal</Button><Button size="sm" variant="outline" onClick={async () => { await act(() => api(`/admin/appeals/${a.id}/decide`, { json: { decision: 'upheld', note } }), 'Decision upheld'); appeals.reload(); }}>Uphold decision</Button></div>}
                </li>
              ))}
              {!d.appeals.length && <li className="py-2 text-muted-foreground">No appeals.</li>}
            </ul>
          )}
        </Loadable>
      </Section>
    </div>
  );
}

// ======================= Users =======================

function Users() {
  const state = useLoad<{ users: { id: string; username: string; display_name: string; is_admin: number; status: string; created_at: number }[] }>('/admin/users');
  return (
    <Section title="Users" description="Anyone can sign up at /signup, and project owners can also invite collaborators. Administrators manage models, workers and moderation.">
      <Loadable state={state}>
        {(d) => (
          <ul className="divide-y text-sm">
            {d.users.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
                <b>{u.display_name}</b><span className="text-muted-foreground">@{u.username} · joined {fmtDate(u.created_at)}</span>{Boolean(u.is_admin) && <Badge>admin</Badge>}<Status value={u.status === 'active' ? undefined : u.status} />
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/admin/users/${u.id}`, { method: 'PATCH', json: { isAdmin: !u.is_admin } }), 'Updated'); state.reload(); }}>{u.is_admin ? 'Remove admin' : 'Make admin'}</Button>
                  <Select className="h-8 w-auto text-xs" value={u.status} aria-label={`Status of ${u.username}`} onChange={async (e) => { await act(() => api(`/admin/users/${u.id}`, { method: 'PATCH', json: { status: e.target.value } }), 'Status changed'); state.reload(); }}><option value="active">active</option><option value="restricted">restricted</option><option value="suspended">suspended</option></Select>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Loadable>
    </Section>
  );
}

// ======================= Audit and backup =======================

function Audit() {
  const state = useLoad<{ audit: { id: string; username: string | null; action: string; target_kind: string; target_id: string; detail: string; created_at: number }[] }>('/admin/audit');
  const [filter, setFilter] = useState('');
  return (
    <div className="space-y-5">
      <Section title="Backup" description="Download a JSON backup of the whole database (password hashes, 2-step secrets and session tokens are excluded). For a full SQL backup run wrangler d1 export from your own computer (see the deploy guide).">
        <Button onClick={() => downloadFromApi('/admin/backup', `ai-film-studio-backup-${new Date().toISOString().slice(0, 10)}.json`).then(() => toast.success('Backup downloaded')).catch((e) => toast.error(errorMessage(e)))}><Download /> Download backup</Button>
      </Section>
      <Section title="Audit log" actions={<Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="w-48" aria-label="Filter audit log" />}>
        <Loadable state={state}>
          {(d) => (
            <ul className="max-h-[600px] divide-y overflow-y-auto text-xs">
              {d.audit.filter((a) => !filter || JSON.stringify(a).toLowerCase().includes(filter.toLowerCase())).map((a) => <li key={a.id} className="py-1.5"><span className="text-muted-foreground">{fmtDate(a.created_at, true)}</span> <b>@{a.username ?? 'system'}</b> {a.action} <span className="text-muted-foreground">{a.target_kind} {a.target_id}</span> {a.detail}</li>)}
            </ul>
          )}
        </Loadable>
      </Section>
    </div>
  );
}
