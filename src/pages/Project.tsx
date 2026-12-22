import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Download, Pause, Play, Plus, RotateCcw, Share2, Trash2, X, Copy, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadFromApi, errorMessage } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { copyText, fmtDate } from '@/lib/utils';
import { ConfirmDialog, PageHeader } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Comments, KV, LANGUAGES, Loadable, Progress, Section, Status, act, assetUrl, bytes, useLoad } from '@/components/film';
import { CastTab, ContinuityTab, LocationsTab, ScenesTab, ScreenplayTab, useEpisode, type ProjectInfo } from './ProjectStory';

export default function ProjectPage() {
  const { id = '' } = useParams();
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'overview';
  const state = useLoad<ProjectInfo>(`/film/projects/${id}`, 15000);
  const [episodeId, setEpisodeId] = useEpisode(state.data);
  return (
    <Loadable state={state}>
      {(info) => (
        <div>
          <PageHeader title={info.project.title} description={info.project.logline || `${info.project.format} · your role: ${info.role}`} icon="Video" actions={<PauseButton info={info} onDone={state.reload} />} />
          {Boolean(info.project.paused) && <div role="status" className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">{t('project.paused')}. Queued scenes wait; running jobs hold at their next checkpoint until you resume.</div>}
          <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
            <TabsList className="flex-wrap">
              {(['overview', 'screenplay', 'cast', 'scenes', 'locations', 'continuity', 'jobs', 'export', 'team', 'activity', 'settings'] as const).map((k) => (
                <TabsTrigger key={k} value={k}>{t(`project.${k === 'settings' ? 'settings' : k}` as Parameters<typeof t>[0])}</TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="overview"><Overview info={info} reload={state.reload} /></TabsContent>
            <TabsContent value="screenplay">{episodeId && <ScreenplayTab info={info} episodeId={episodeId} onEpisode={setEpisodeId} />}</TabsContent>
            <TabsContent value="cast"><CastTab info={info} /></TabsContent>
            <TabsContent value="scenes">{episodeId && <ScenesTab info={info} episodeId={episodeId} onEpisode={setEpisodeId} />}</TabsContent>
            <TabsContent value="locations"><LocationsTab info={info} /></TabsContent>
            <TabsContent value="continuity"><ContinuityTab info={info} /></TabsContent>
            <TabsContent value="jobs"><JobsTab info={info} /></TabsContent>
            <TabsContent value="export"><ExportTab info={info} /></TabsContent>
            <TabsContent value="team"><TeamTab info={info} /></TabsContent>
            <TabsContent value="activity"><ActivityTab info={info} /></TabsContent>
            <TabsContent value="settings"><SettingsTab info={info} reload={state.reload} /></TabsContent>
          </Tabs>
        </div>
      )}
    </Loadable>
  );
}

function PauseButton({ info, onDone }: { info: ProjectInfo; onDone: () => void }) {
  const t = useT();
  if (!info.permissions.includes('pause')) return null;
  const paused = Boolean(info.project.paused);
  return (
    <Button variant={paused ? 'default' : 'outline'} onClick={async () => { await act(() => api(`/film/projects/${info.project.id}/${paused ? 'resume' : 'pause'}`, { json: {} }), paused ? 'Production resumed' : 'Production paused'); onDone(); }}>
      {paused ? <><Play /> {t('project.resume')}</> : <><Pause /> {t('project.pause')}</>}
    </Button>
  );
}

const STATE_ORDER = ['draft', 'validated', 'preproduced', 'storyboard_approved', 'queued', 'rendering', 'rendered', 'qc_done', 'approved', 'locked', 'failed'];

function Overview({ info, reload }: { info: ProjectInfo; reload: () => void }) {
  const total = info.sceneStates.reduce((s, x) => s + x.n, 0);
  const done = info.sceneStates.filter((s) => ['approved', 'locked'].includes(s.status)).reduce((s, x) => s + x.n, 0);
  const [epTitle, setEpTitle] = useState('');
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Production progress" description="Every number comes from the project's own records.">
        <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Scenes approved</span><span>{done} / {total}</span></div>
        <Progress value={total ? done / total : 0} label="Scenes approved" />
        <ul className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
          {STATE_ORDER.map((s) => { const n = info.sceneStates.find((x) => x.status === s)?.n ?? 0; return n ? <li key={s} className="flex items-center justify-between rounded-lg border px-3 py-2"><Status value={s} /><b>{n}</b></li> : null; })}
        </ul>
        {info.pendingStoryboards > 0 && <p className="mt-3 text-sm"><Link className="text-primary underline" to="?tab=scenes">{info.pendingStoryboards} storyboard(s) waiting for your approval</Link></p>}
        <div className="mt-3 text-xs text-muted-foreground">Jobs in the last 7 days: {info.jobs.map((j) => `${j.n} ${j.status}`).join(', ') || 'none'}</div>
        {info.permissions.includes('preproduce') && total > 0 && done === total && info.project.status !== 'complete' && (
          <Button className="mt-4" onClick={async () => { await act(() => api('/film/approvals', { json: { kind: 'film', id: info.project.id, decision: 'approve' } }), 'Final film approved'); reload(); }}><CheckCircle2 /> Approve final film</Button>
        )}
      </Section>
      <Section title={info.project.format === 'series' ? 'Episodes' : 'Film'} actions={info.project.format === 'series' && info.permissions.includes('edit_story') && (
        <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); await act(() => api(`/film/projects/${info.project.id}/episodes`, { json: { title: epTitle } }), 'Episode added'); setEpTitle(''); reload(); }}>
          <Input value={epTitle} onChange={(e) => setEpTitle(e.target.value)} placeholder="Episode title" className="h-8 w-40" aria-label="New episode title" /><Button size="sm" type="submit"><Plus /> Add</Button>
        </form>
      )}>
        <ul className="divide-y text-sm">
          {info.episodes.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-2 py-2">
              <b>Episode {e.number}</b><span className="min-w-0 flex-1 truncate">{e.title}</span>
              <span className="text-xs text-muted-foreground">{e.scene_count} scenes</span>
              {e.critical_issues > 0 && <Badge variant="danger">{e.critical_issues} critical</Badge>}
              <Status value={e.screenplay_locked ? 'locked' : e.screenplay_status} /><Status value={e.status} />
            </li>
          ))}
        </ul>
        <KV className="mt-4" data={{ Language: `${info.project.film_language}${info.project.secondary_language ? ` + ${info.project.secondary_language} (dual audio)` : ''}`, Era: info.project.era, Genre: info.project.genre, Licensing: info.project.commercial ? 'Commercial (only commercially licensed models)' : 'Non-commercial', Visibility: info.project.visibility }} />
      </Section>
      <Section title="Project notes" className="lg:col-span-2"><Comments projectId={info.project.id} entityKind="project" entityId={info.project.id} canComment={info.permissions.includes('comment')} /></Section>
    </div>
  );
}

// ======================= Production queue =======================

function JobsTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ jobs: { id: string; kind: string; status: string; progress: number; message: string; attempts: number; max_attempts: number; created_at: number; started_at: number | null; finished_at: number | null; scene_number: number | null; scene_id: string | null }[]; paused: boolean }>(`/film/projects/${info.project.id}/jobs`, 4000);
  const canRender = info.permissions.includes('render');
  return (
    <Section title="Production queue" description="Live status of rendering and export jobs on the render workers (updates every few seconds). Failed steps retry automatically with back-off.">
      <Loadable state={state}>
        {(d) => d.jobs.length === 0 ? <p className="text-sm text-muted-foreground">No jobs yet.</p> : (
          <ul className="divide-y">
            {d.jobs.map((j) => (
              <li key={j.id} className="py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="capitalize">{j.kind.replace('_', ' ')}</b>{j.scene_number && j.scene_id && <Link className="text-primary underline" to={`/scenes/${j.scene_id}`}>scene {j.scene_number}</Link>}
                  <Status value={j.status} /><span className="text-xs text-muted-foreground">attempt {j.attempts}/{j.max_attempts} · queued {fmtDate(j.created_at, true)}</span>
                  {canRender && (
                    <span className="ml-auto flex gap-1">
                      {['queued', 'leased'].includes(j.status) && <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/film/jobs/${j.id}/cancel`, { json: {} }), 'Cancelled'); state.reload(); }}><X /> Cancel</Button>}
                      {['failed', 'cancelled'].includes(j.status) && <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/film/jobs/${j.id}/retry`, { json: {} }), 'Queued again'); state.reload(); }}><RotateCcw /> Retry</Button>}
                    </span>
                  )}
                </div>
                {['leased', 'queued'].includes(j.status) && <Progress className="mt-2" value={j.progress} label={`${j.kind} progress`} />}
                {j.message && <p className="mt-1 text-xs text-muted-foreground">{j.message}</p>}
              </li>
            ))}
          </ul>
        )}
      </Loadable>
    </Section>
  );
}

// ======================= Export =======================

interface ExportsData {
  exports: { id: string; scope: string; status: string; job_status: string; progress: number; message: string; created_at: number; settings: Record<string, any> }[];
  renders: { id: string; kind: string; asset_key: string | null; worker_path: string | null; bytes: number; meta: Record<string, any>; job_id: string; created_at: number }[];
  presets: Record<string, { label: string; aspect: string; resolution: string; fps: number; format: string }>;
}

function ExportTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<ExportsData>(`/film/projects/${info.project.id}/exports`, 6000);
  const langs = [info.project.film_language, ...(info.project.secondary_language ? [info.project.secondary_language] : [])];
  const [f, setF] = useState({ scope: 'film', scopeId: '', platform: '', format: 'mp4', aspect: '16:9', customAspect: '', resolution: '1080p', fps: 24, audioTracks: langs, subtitles: langs, burnSubtitles: false, stems: true, opening: true, closing: true });
  const [busy, setBusy] = useState(false);
  const canExport = info.permissions.includes('export');
  const toggle = (k: 'audioTracks' | 'subtitles', l: string) => setF({ ...f, [k]: f[k].includes(l) ? f[k].filter((x) => x !== l) : [...f[k], l] });
  return (
    <div className="grid gap-5 xl:grid-cols-[420px_1fr]">
      {canExport && (
        <Section title="New export" description="Exports run on a render worker. Everything you can export is free.">
          <form className="space-y-3" onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const aspect = f.aspect === 'custom' ? f.customAspect : f.aspect;
            await act(() => api('/film/projects/' + info.project.id + '/exports', { json: { scope: f.scope, scopeId: f.scope === 'episode' ? f.scopeId || info.episodes[0]?.id : undefined, platform: f.platform || undefined, format: f.format, aspect, resolution: f.resolution, fps: f.fps, audioTracks: f.audioTracks, subtitles: f.subtitles, burnSubtitles: f.burnSubtitles, stems: f.stems, credits: { opening: f.opening, closing: f.closing, extra: [] } } }), 'Export queued');
            setBusy(false);
            state.reload();
          }}>
            <Field label="What"><Select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
              <option value="film">Whole film / series</option>{info.project.format === 'series' && <option value="episode">One episode</option>}
              <option value="trailer">Trailer</option><option value="poster">Poster + thumbnail</option><option value="thumbnail">Thumbnail</option><option value="title_card">Title card</option><option value="credits">Credits</option>
            </Select></Field>
            {f.scope === 'episode' && <Field label="Episode"><Select value={f.scopeId} onChange={(e) => setF({ ...f, scopeId: e.target.value })}>{info.episodes.map((e) => <option key={e.id} value={e.id}>Episode {e.number}</option>)}</Select></Field>}
            <Field label="Platform preset"><Select value={f.platform} onChange={(e) => { const p = state.data?.presets[e.target.value]; setF({ ...f, platform: e.target.value, ...(p ? { aspect: p.aspect, resolution: p.resolution, fps: p.fps, format: p.format } : {}) }); }}>
              <option value="">Custom</option>{Object.entries(state.data?.presets ?? {}).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
            </Select></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Format"><Select value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}><option value="mp4">MP4 (H.264)</option><option value="mkv">MKV</option><option value="webm">WebM (VP9)</option></Select></Field>
              <Field label="Aspect ratio"><Select value={f.aspect} onChange={(e) => setF({ ...f, aspect: e.target.value })}>{['16:9', '9:16', '1:1', '4:3', '4:5', '21:9', 'custom'].map((a) => <option key={a}>{a}</option>)}</Select></Field>
              {f.aspect === 'custom' && <Field label="Custom W:H"><Input value={f.customAspect} onChange={(e) => setF({ ...f, customAspect: e.target.value })} placeholder="2:1" pattern="\d{1,2}:\d{1,2}" /></Field>}
              <Field label="Resolution"><Select value={f.resolution} onChange={(e) => setF({ ...f, resolution: e.target.value })}>{['480p', '720p', '1080p', '1440p', '2160p'].map((r) => <option key={r}>{r}</option>)}</Select></Field>
              <Field label="Frame rate"><Select value={String(f.fps)} onChange={(e) => setF({ ...f, fps: Number(e.target.value) })}>{[24, 25, 30, 60].map((r) => <option key={r} value={r}>{r} fps</option>)}</Select></Field>
            </div>
            <fieldset className="text-sm"><legend className="mb-1 font-medium">Audio tracks</legend>{langs.map((l) => <label key={l} className="mr-4 inline-flex items-center gap-2"><input type="checkbox" checked={f.audioTracks.includes(l)} onChange={() => toggle('audioTracks', l)} />{LANGUAGES.find((x) => x[0] === l)?.[1] ?? l}</label>)}</fieldset>
            <fieldset className="text-sm"><legend className="mb-1 font-medium">Subtitles</legend>{langs.map((l) => <label key={l} className="mr-4 inline-flex items-center gap-2"><input type="checkbox" checked={f.subtitles.includes(l)} onChange={() => toggle('subtitles', l)} />{LANGUAGES.find((x) => x[0] === l)?.[1] ?? l}</label>)}</fieldset>
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2"><Switch checked={f.burnSubtitles} onCheckedChange={(v) => setF({ ...f, burnSubtitles: v })} /> Burn subtitles into the picture</label>
              <label className="flex items-center gap-2"><Switch checked={f.stems} onCheckedChange={(v) => setF({ ...f, stems: v })} /> Include audio stems (zip)</label>
              <label className="flex items-center gap-2"><Switch checked={f.opening} onCheckedChange={(v) => setF({ ...f, opening: v })} /> Opening title</label>
              <label className="flex items-center gap-2"><Switch checked={f.closing} onCheckedChange={(v) => setF({ ...f, closing: v })} /> Closing credits (incl. AI disclosure and model licences)</label>
            </div>
            <Button type="submit" loading={busy} className="w-full">Queue export</Button>
          </form>
        </Section>
      )}
      <Section title="Exports and deliverables">
        <Loadable state={state}>
          {(d) => (
            <div className="space-y-4">
              <ul className="divide-y text-sm">
                {d.exports.map((e) => (
                  <li key={e.id} className="py-2">
                    <div className="flex flex-wrap items-center gap-2"><b className="capitalize">{e.scope.replace('_', ' ')}</b><span className="text-xs text-muted-foreground">{e.settings.format} · {e.settings.aspect} · {e.settings.resolution} · {e.settings.fps} fps · {fmtDate(e.created_at, true)}</span><Status value={e.job_status ?? e.status} /></div>
                    {['queued', 'leased'].includes(e.job_status) && <Progress className="mt-1" value={e.progress ?? 0} />}
                    {e.message && e.job_status !== 'done' && <p className="text-xs text-muted-foreground">{e.message}</p>}
                  </li>
                ))}
                {!d.exports.length && <li className="py-2 text-muted-foreground">No exports yet. Scenes must be rendered first.</li>}
              </ul>
              <h3 className="text-sm font-semibold">Files</h3>
              <ul className="grid gap-3 sm:grid-cols-2">
                {d.renders.map((r) => (
                  <li key={r.id} className="rounded-lg border p-3 text-sm">
                    <div className="flex items-center gap-2"><Badge variant="secondary">{r.kind.replace('_', ' ')}</Badge><span className="text-xs text-muted-foreground">{bytes(r.bytes)} · {fmtDate(r.created_at, true)}</span></div>
                    {r.asset_key && ['poster', 'thumbnail'].includes(r.kind) && <img src={assetUrl(r.asset_key)} alt={r.kind} className="mt-2 max-h-48 rounded" loading="lazy" />}
                    {r.asset_key && ['export', 'trailer', 'title_card', 'credits'].includes(r.kind) && /mp4|webm/.test(r.asset_key) && <video src={assetUrl(r.asset_key)} controls preload="metadata" className="mt-2 w-full rounded" aria-label={`${r.kind} preview`} />}
                    {r.meta?.warnings?.length > 0 && <details className="mt-1 text-xs text-amber-600"><summary>{r.meta.warnings.length} warning(s)</summary><ul className="list-disc pl-4">{r.meta.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul></details>}
                    {r.asset_key ? (
                      <Button size="sm" variant="outline" className="mt-2" onClick={() => downloadFromApi(`/film/renders/${r.id}/download`, `${r.kind}`).catch((e) => toast.error(errorMessage(e)))}><Download /> Download</Button>
                    ) : <p className="mt-2 text-xs text-muted-foreground">Kept on the render worker at {r.worker_path} (too large for the app storage).</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Loadable>
      </Section>
    </div>
  );
}

// ======================= Team =======================

const ROLES = ['director', 'screenwriter', 'editor', 'character_designer', 'voice_editor', 'viewer'];

function TeamTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ owner: { id: string; username: string; display_name: string }; members: { id: string; username: string; display_name: string; role: string; created_at: number }[]; invitations: { id: string; role: string; note: string; expires_at: number; accepted_at: number | null; created_at: number }[] }>(`/film/projects/${info.project.id}/members`);
  const [role, setRole] = useState('viewer');
  const [link, setLink] = useState('');
  const manage = info.permissions.includes('manage_members');
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Team" description="Only members can see a private project. Each role has its own permissions.">
        <Loadable state={state}>
          {(d) => (
            <ul className="divide-y text-sm">
              <li className="flex items-center gap-2 py-2"><b>{d.owner.display_name}</b><span className="text-muted-foreground">@{d.owner.username}</span><Badge className="ml-auto">owner</Badge></li>
              {d.members.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 py-2">
                  <b>{m.display_name}</b><span className="text-muted-foreground">@{m.username}</span>
                  {manage ? (
                    <span className="ml-auto flex items-center gap-2">
                      <Select value={m.role} className="h-8 w-auto" aria-label={`Role of ${m.display_name}`} onChange={async (e) => { await act(() => api(`/film/projects/${info.project.id}/members/${m.id}`, { method: 'PATCH', json: { role: e.target.value } }), 'Role changed'); state.reload(); }}>{ROLES.map((r) => <option key={r}>{r}</option>)}</Select>
                      <Button size="sm" variant="ghost" aria-label={`Remove ${m.display_name}`} onClick={async () => { await act(() => api(`/film/projects/${info.project.id}/members/${m.id}`, { method: 'DELETE' }), 'Removed'); state.reload(); }}><Trash2 /></Button>
                    </span>
                  ) : <Badge variant="secondary" className="ml-auto">{m.role}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Loadable>
      </Section>
      {manage && (
        <Section title="Invite a collaborator" description="Creates a single-use link (valid 7 days). Send it privately; anyone with the link can join with the chosen role.">
          <div className="flex gap-2"><Select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">{ROLES.map((r) => <option key={r}>{r}</option>)}</Select>
            <Button onClick={async () => { const r = await act(() => api<{ link: string }>(`/film/projects/${info.project.id}/invitations`, { json: { role } })); if (r) { setLink(`${location.origin}${r.link}`); state.reload(); } }}><Plus /> Create link</Button></div>
          {link && <div className="mt-3 rounded-lg border bg-muted/40 p-3 text-xs"><p className="mb-1 font-medium">Copy this link now. It is shown only once.</p><code className="break-all">{link}</code><Button size="sm" variant="outline" className="mt-2" onClick={() => copyText(link).then(() => toast.success('Copied'))}><Copy /> Copy</Button></div>}
          <ul className="mt-4 divide-y text-sm">
            {state.data?.invitations.map((i) => (
              <li key={i.id} className="flex items-center gap-2 py-2"><Badge variant="secondary">{i.role}</Badge><span className="text-xs text-muted-foreground">{i.accepted_at ? `accepted ${fmtDate(i.accepted_at)}` : `expires ${fmtDate(i.expires_at)}`}</span>
                {!i.accepted_at && <Button size="sm" variant="ghost" className="ml-auto" onClick={async () => { await act(() => api(`/film/invitations/${i.id}`, { method: 'DELETE' }), 'Invitation revoked'); state.reload(); }}>Revoke</Button>}</li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

// ======================= Activity (approval history + all comments) =======================

function ActivityTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ approvals: { id: string; entity_kind: string; entity_id: string; version: number; decision: string; username: string; note: string; created_at: number }[] }>(`/film/projects/${info.project.id}/approvals`);
  const comments = useLoad<{ comments: { id: string; entity_kind: string; body: string; display_name: string; kind: string; created_at: number }[] }>(`/film/projects/${info.project.id}/comments`);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Approval history" description="Who approved, rejected, locked, edited or restored what, and when.">
        <Loadable state={state}>
          {(d) => (
            <ul className="max-h-[600px] divide-y overflow-y-auto text-sm">
              {d.approvals.map((a) => <li key={a.id} className="py-2"><Status value={a.decision === 'approve' ? 'approved' : a.decision === 'reject' ? 'rejected' : a.decision === 'lock' ? 'locked' : a.decision} /> <b>{a.entity_kind}</b> <span className="text-muted-foreground">v{a.version} by @{a.username ?? 'system'} · {fmtDate(a.created_at, true)}</span>{a.note && <p className="text-xs">“{a.note}”</p>}</li>)}
              {!d.approvals.length && <li className="py-2 text-muted-foreground">Nothing yet.</li>}
            </ul>
          )}
        </Loadable>
      </Section>
      <Section title="All comments and production notes">
        <ul className="max-h-[600px] divide-y overflow-y-auto text-sm">
          {comments.data?.comments.map((c) => <li key={c.id} className="py-2"><b>{c.display_name}</b> <span className="text-xs text-muted-foreground">on {c.entity_kind} · {fmtDate(c.created_at, true)}{c.kind === 'production_note' ? ' · production note' : ''}</span><p>{c.body}</p></li>)}
        </ul>
      </Section>
    </div>
  );
}

// ======================= Project settings =======================

const QC_CHECKS = ['character_identity', 'facial_expression', 'emotional_continuity', 'body_movement', 'dialogue_accuracy', 'lip_sync', 'voice_consistency', 'background_consistency', 'costume_consistency', 'prop_continuity', 'visual_defects', 'audio_defects', 'scene_transitions', 'story_continuity'];

function SettingsTab({ info, reload }: { info: ProjectInfo; reload: () => void }) {
  const nav = useNavigate();
  const p = info.project;
  const s = p.settings as { autoRegenerate?: string; regenerateChecks?: string[]; renderer?: string; visualStyle?: string };
  const [f, setF] = useState({ title: p.title, logline: p.logline, genre: p.genre, era: p.era, filmLanguage: p.film_language, secondaryLanguage: p.secondary_language ?? '', commercial: Boolean(p.commercial), autoRegenerate: s.autoRegenerate ?? 'ask', regenerateChecks: s.regenerateChecks ?? [], renderer: s.renderer ?? 'animatic', visualStyle: s.visualStyle ?? '' });
  const [del, setDel] = useState(false);
  const canEdit = info.permissions.includes('preproduce');
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Project">
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          await act(() => api(`/film/projects/${p.id}`, { method: 'PATCH', json: { title: f.title, logline: f.logline, genre: f.genre, era: f.era, filmLanguage: f.filmLanguage, secondaryLanguage: f.secondaryLanguage || null, commercial: f.commercial, settings: { autoRegenerate: f.autoRegenerate, regenerateChecks: f.regenerateChecks, renderer: f.renderer, visualStyle: f.visualStyle } } }), 'Saved');
          reload();
        }}>
          <Field label="Title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} disabled={!canEdit} /></Field>
          <Field label="Logline"><Textarea rows={2} value={f.logline} onChange={(e) => setF({ ...f, logline: e.target.value })} disabled={!canEdit} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Genre"><Input value={f.genre} onChange={(e) => setF({ ...f, genre: e.target.value })} disabled={!canEdit} /></Field>
            <Field label="Era"><Input value={f.era} onChange={(e) => setF({ ...f, era: e.target.value })} disabled={!canEdit} /></Field>
            <Field label="Film language"><Select value={f.filmLanguage} onChange={(e) => setF({ ...f, filmLanguage: e.target.value })} disabled={!canEdit}>{LANGUAGES.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select></Field>
            <Field label="Second audio language"><Select value={f.secondaryLanguage} onChange={(e) => setF({ ...f, secondaryLanguage: e.target.value })} disabled={!canEdit}><option value="">None</option>{LANGUAGES.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Switch checked={f.commercial} onCheckedChange={(v) => setF({ ...f, commercial: v })} disabled={!canEdit} /> Commercial project (restricts models to commercial licences)</label>
          <Field label="Renderer" hint={f.renderer === 'storybook' ? (info.storybookAvailable ? '3D storybook: an AI picture is painted for every shot (NVIDIA image model, uses your AI limit), then the planned camera moves bring it to life. Characters do not move their bodies or lips.' : '3D storybook needs the NVIDIA API key on the server and an up-to-date render worker that is running. Until then, renders are refused with an explanation.') : info.videoAvailable ? 'Animatic runs on any computer. AI video runs on a connected GPU worker with a video model.' : 'Animatic is drawn in code and runs on any computer. AI video is not available yet: no connected render worker has a video model installed.'}><Select value={f.renderer} onChange={(e) => setF({ ...f, renderer: e.target.value })} disabled={!canEdit}><option value="storybook">3D storybook (AI pictures + camera motion)</option><option value="animatic">Animatic (CPU, always available)</option><option value="video" disabled={!info.videoAvailable && f.renderer !== 'video'}>{info.videoAvailable ? 'AI video (GPU worker)' : 'AI video (not available: no video worker connected)'}</option></Select></Field>
          {f.renderer === 'storybook' && <Field label="Picture style" hint="Added to every AI picture so the whole film shares one look. Leave empty for the default 3D animated look."><Input value={f.visualStyle} maxLength={400} placeholder="3D animated feature film, stylised cartoon characters, soft lighting" onChange={(e) => setF({ ...f, visualStyle: e.target.value })} disabled={!canEdit} /></Field>}
          <Field label="Automatic regeneration after quality control"><Select value={f.autoRegenerate} onChange={(e) => setF({ ...f, autoRegenerate: e.target.value })} disabled={!canEdit}><option value="off">Off</option><option value="ask">Ask me (suggest only)</option><option value="auto">Automatic (max 3 tries a day per scene)</option></Select></Field>
          <fieldset className="text-xs"><legend className="mb-1 text-sm font-medium">Checks that may trigger regeneration</legend><div className="grid grid-cols-2 gap-1">{QC_CHECKS.map((c) => <label key={c} className="flex items-center gap-2"><input type="checkbox" disabled={!canEdit} checked={f.regenerateChecks.includes(c)} onChange={() => setF({ ...f, regenerateChecks: f.regenerateChecks.includes(c) ? f.regenerateChecks.filter((x) => x !== c) : [...f.regenerateChecks, c] })} />{c.replace(/_/g, ' ')}</label>)}</div></fieldset>
          {canEdit && <Button type="submit">Save settings</Button>}
        </form>
      </Section>
      <div className="space-y-5">
        {info.permissions.includes('publish') && (
          <Section title="Share with the community" description="Optional. Publishing makes the project page and its final exports visible to everyone. You keep ownership; the platform claims none.">
            <div className="flex flex-wrap gap-2">
              {p.visibility !== 'public' ? <Button variant="outline" onClick={async () => { await act(() => api(`/community/publish/${p.id}`, { json: { visibility: 'public' } }), 'Published'); reload(); }}><Share2 /> Publish</Button>
                : <Button variant="outline" onClick={async () => { await act(() => api(`/community/publish/${p.id}`, { json: { visibility: 'private' } }), 'Made private'); reload(); }}>Make private</Button>}
              <Link to="/legal" className="self-center text-xs text-primary underline">Requires a creator profile and the AI-disclosure consent</Link>
            </div>
          </Section>
        )}
        {info.permissions.includes('delete_project') && (
          <Section title="Delete project" className="border-destructive/40" description="Deletes the project, every version, render and comment. This cannot be undone.">
            <Button variant="destructive" onClick={() => setDel(true)}><Trash2 /> Delete project</Button>
            <ConfirmDialog open={del} onOpenChange={setDel} title="Delete this project?" description="Type the project title to confirm." requireText={p.title} confirmLabel="Delete project" onConfirm={async () => { await api(`/film/projects/${p.id}`, { method: 'DELETE', json: { confirm: p.title } }); toast.success('Project deleted'); nav('/'); }} />
          </Section>
        )}
      </div>
    </div>
  );
}
