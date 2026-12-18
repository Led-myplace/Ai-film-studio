// One scene in production: every department's plan, storyboard approval, render, QC, versions, comments.
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Play, ShieldCheck, Download } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadFromApi, errorMessage } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn, fmtDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApprovalBar, Comments, JsonEditor, KV, Loadable, Progress, Section, Status, VersionsButton, act, assetUrl, bytes, ms, useLoad } from '@/components/film';

type Plan = { status: string; locked: number; source: string; version: number; updated_at: number; data: any };
interface SceneData {
  scene: { id: string; number: number; heading: string; status: string; locked: number; version: number; project_id: string; data: { characters: string[]; location: string; timeOfDay: string; beats: { idx: number; kind: string; text: string; character?: string }[] } };
  permissions: string[];
  project: { id: string; title: string; paused: number; settings: Record<string, unknown> };
  plans: Record<string, Plan>;
  renders: { id: string; kind: string; asset_key: string | null; worker_path: string | null; bytes: number; meta: Record<string, any>; created_at: number }[];
  qc: { overall: string; created_at: number; checks: { overall: string; checks: { check: string; status: string; severity: string; message: string; method: string; findings: { severity: string; message: string }[] }[]; counts: Record<string, number>; regenerate: { check: string; reason: string }[] } | null } | null;
  jobs: { id: string; kind: string; status: string; progress: number; message: string; created_at: number }[];
  cast: Record<string, { displayName: string } | null>;
}

const PERM: Record<string, string> = { breakdown: 'preproduce', design: 'edit_design', costume: 'edit_characters', performance: 'preproduce', camera: 'preproduce', sound: 'edit_voices', storyboard: 'preproduce', edit: 'edit_cut' };

export default function ScenePage() {
  const { id = '' } = useParams();
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'storyboard';
  const state = useLoad<SceneData>(`/film/scenes/${id}`, 6000);
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <Loadable state={state}>
      {(d) => {
        const plan = (k: string) => d.plans[k];
        const bar = (dept: string) => plan(dept) ? (
          <div className="flex flex-wrap items-center gap-2">
            <ApprovalBar kind="plan" id={d.scene.id} department={dept} status={plan(dept).status} locked={plan(dept).locked} onDone={state.reload} canEdit={d.permissions.includes(PERM[dept])}
              onEdit={() => setEditing(dept)} onRegenerate={() => api(`/film/scenes/${d.scene.id}/plans/${dept}/regenerate`, { json: {} })} />
            <VersionsButton kind={`plan:${dept}`} id={d.scene.id} approvalKind="plan" approvalId={d.scene.id} department={dept} onRestored={state.reload} />
            <span className="text-xs text-muted-foreground">v{plan(dept).version} · {plan(dept).source === 'ai' ? 'AI' : plan(dept).source === 'user' ? 'edited by you' : 'rules'} · {fmtDate(plan(dept).updated_at, true)}</span>
          </div>
        ) : <p className="text-sm text-muted-foreground">Not planned yet: run pre-production from the project's Scenes tab.</p>;
        return (
          <div>
            <Link to={`/projects/${d.project.id}?tab=scenes`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> {d.project.title}</Link>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold">Scene {d.scene.number}: {d.scene.heading}</h1>
              <ApprovalBar kind="scene" id={d.scene.id} status={d.scene.status} locked={d.scene.locked} onDone={state.reload} canEdit={d.permissions.includes('qc')} />
              <VersionsButton kind="scene" id={d.scene.id} approvalKind="scene" approvalId={d.scene.id} onRestored={state.reload} />
            </div>
            <Tabs value={tab} onValueChange={(v) => setParams({ tab: v })}>
              <TabsList className="flex-wrap">
                {(['storyboard', 'breakdown', 'performance', 'shots', 'sound', 'design', 'edit', 'render'] as const).map((k) => <TabsTrigger key={k} value={k}>{t(`scene.${k}` as Parameters<typeof t>[0])}</TabsTrigger>)}
              </TabsList>

              <TabsContent value="storyboard">
                <Section title="Storyboard" description="Approve the storyboard to allow video generation for this scene." actions={bar('storyboard')}>
                  {plan('storyboard') && (
                    <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {plan('storyboard').data.panels.map((p: { shot: number; caption: string; description: string; svg: string; imageKey?: string }) => {
                        const shot = plan('camera')?.data.shots[p.shot];
                        return (
                          <li key={p.shot} className="overflow-hidden rounded-xl border">
                            {p.imageKey ? <img src={assetUrl(p.imageKey)} alt={p.description} className="aspect-video w-full object-cover" /> : <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.svg)}`} alt={p.description} className="aspect-video w-full bg-white" />}
                            <div className="p-3 text-sm"><b>{p.caption}</b><p className="text-xs text-muted-foreground">{p.description}</p>
                              {shot && <p className="mt-1 text-xs">{shot.size} · {shot.angle} · {shot.move} · {shot.lensMm}mm · {ms(shot.durationMs)}</p>}</div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </Section>
              </TabsContent>

              <TabsContent value="breakdown">
                <Section title="Script breakdown and continuity" actions={bar('breakdown')}>
                  {plan('breakdown') && (
                    <div className="grid gap-5 lg:grid-cols-2">
                      <KV data={{ Summary: plan('breakdown').data.summary, Duration: ms(plan('breakdown').data.estDurationMs), 'Time / weather': `${plan('breakdown').data.timeOfDay} · ${plan('breakdown').data.weather}`, Characters: plan('breakdown').data.characters.join(', '), Background: plan('breakdown').data.backgroundCharacters.join(', '), Props: plan('breakdown').data.props.join(', '), Effects: plan('breakdown').data.sfx.join(', '), Requirements: plan('breakdown').data.requirements.join('; ') }} />
                      <div>
                        <h3 className="mb-2 text-sm font-semibold">Script</h3>
                        <div className="max-h-96 space-y-1.5 overflow-y-auto rounded-lg bg-muted/40 p-3 font-mono text-xs">
                          {d.scene.data.beats.map((b) => <p key={b.idx} className={cn(b.kind === 'dialogue' && 'pl-8')}>{b.character && <b>{b.character}: </b>}{b.text}</p>)}
                        </div>
                      </div>
                    </div>
                  )}
                </Section>
              </TabsContent>

              <TabsContent value="performance">
                <Section title="Acting Director: performance plan" description="Per beat: who speaks, who listens, emotion, face, gaze, body, breathing and voice delivery for every character in frame." actions={bar('performance')}>
                  {plan('performance') && <PerformanceTimeline plan={plan('performance').data} />}
                </Section>
              </TabsContent>

              <TabsContent value="shots">
                <Section title="Cinematographer: shot list" actions={bar('camera')}>
                  {plan('camera') && (
                    <div className="overflow-x-auto"><table className="w-full text-xs">
                      <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-2">#</th><th className="pr-2">Size</th><th className="pr-2">Angle / move</th><th className="pr-2">Lens</th><th className="pr-2">Subject</th><th className="pr-2">Lighting</th><th className="pr-2">Length</th><th>Purpose</th></tr></thead>
                      <tbody className="divide-y">{plan('camera').data.shots.map((s: any) => <tr key={s.idx}><td className="py-1.5 pr-2">{s.idx + 1}</td><td className="pr-2">{s.size}</td><td className="pr-2">{s.angle} / {s.move}</td><td className="pr-2">{s.lensMm}mm {s.depthOfField}</td><td className="pr-2">{s.subject.join(', ')}{s.focus ? ` (focus ${s.focus})` : ''}</td><td className="pr-2">{s.lighting.key}, {s.lighting.mood}, {s.lighting.colorTemp}K</td><td className="pr-2">{ms(s.durationMs)}</td><td>{s.purpose}</td></tr>)}</tbody>
                    </table></div>
                  )}
                </Section>
              </TabsContent>

              <TabsContent value="sound">
                <Section title="Music & Sound department" description="Dialogue, ambience, foley, effects and score cues. All non-dialogue audio is generated (no third-party recordings)." actions={bar('sound')}>
                  {plan('sound') && (
                    <>
                      <KV className="mb-3" data={{ Mix: `dialogue ${plan('sound').data.mix.dialogueTargetLufs} LUFS · master ${plan('sound').data.mix.masterLufs} LUFS · true peak ${plan('sound').data.mix.truePeakDb} dBTP · music ducking ${plan('sound').data.mix.duckingDb} dB` }} />
                      <ul className="divide-y text-sm">{plan('sound').data.cues.map((c: any, i: number) => <li key={i} className="flex flex-wrap gap-2 py-1.5"><Badge variant="secondary">{c.track}</Badge><span>{c.description}</span><span className="ml-auto text-xs text-muted-foreground">{ms(c.startMs)}–{ms(c.endMs)} · {c.gainDb} dB · {c.licence}</span></li>)}</ul>
                    </>
                  )}
                </Section>
              </TabsContent>

              <TabsContent value="design">
                <div className="grid gap-5 lg:grid-cols-2">
                  <Section title="Production design" actions={bar('design')}>
                    {plan('design') && <KV data={{ Location: plan('design').data.location, Design: plan('design').data.design.description, Palette: <span className="flex gap-1">{plan('design').data.design.palette.map((p: string) => <span key={p} className="h-4 w-6 rounded border" style={{ background: p }} title={p} />)}</span>, 'Set dressing': plan('design').data.design.setDressing.join(', '), Lighting: plan('design').data.envIn.lighting, 'Props at start': plan('design').data.envIn.props.filter((p: any) => p.present).map((p: any) => p.prop + (p.holder ? ` (${p.holder})` : '')).join(', ') }} />}
                  </Section>
                  <Section title="Costume department" actions={bar('costume')}>
                    {plan('costume') && <ul className="space-y-1 text-sm">{plan('costume').data.assignments.map((a: any) => <li key={a.character}><b>{a.character}</b>: {a.costume}{a.change && <Badge variant="warning" className="ml-2">change</Badge>} <span className="text-xs text-muted-foreground">{a.reason}</span></li>)}</ul>}
                  </Section>
                </div>
              </TabsContent>

              <TabsContent value="edit">
                <Section title="Film Editor: cut" description="Shot order, timing and transitions. Dialogue and reaction shots are never trimmed into a line." actions={bar('edit')}>
                  {plan('edit') && (
                    <>
                      <KV className="mb-3" data={{ Length: ms(plan('edit').data.durationMs), Pacing: plan('edit').data.pacing, Alternates: plan('edit').data.alternates.map((a: any) => `${a.name}: ${a.description}`).join('; ') }} />
                      <div className="flex h-10 overflow-hidden rounded-lg border" aria-label="Cut timeline">
                        {plan('edit').data.decisions.map((e: any, i: number) => <div key={i} title={`Shot ${e.shot + 1}: ${ms(e.outMs - e.inMs)} ${e.transition}${e.note ? ` (${e.note})` : ''}`} className={cn('flex items-center justify-center border-r text-[10px]', i % 2 ? 'bg-primary/20' : 'bg-primary/35')} style={{ flexGrow: Math.max(1, e.outMs - e.inMs) }}>{e.shot + 1}</div>)}
                      </div>
                    </>
                  )}
                </Section>
              </TabsContent>

              <TabsContent value="render"><RenderTab d={d} reload={state.reload} /></TabsContent>
            </Tabs>
            <Section title="Scene notes" className="mt-5"><Comments projectId={d.project.id} entityKind="scene" entityId={d.scene.id} canComment={d.permissions.includes('comment')} /></Section>
            <JsonEditor open={Boolean(editing)} onOpenChange={(v) => !v && setEditing(null)} title={`Edit ${editing} plan`} value={editing ? plan(editing)?.data : null}
              onSave={async (v) => { await api(`/film/scenes/${d.scene.id}/plans/${editing}`, { method: 'PUT', json: { data: v } }); toast.success('Saved as a new version'); state.reload(); }} />
          </div>
        );
      }}
    </Loadable>
  );
}

function PerformanceTimeline({ plan }: { plan: { durationMs: number; beats: { beat: number; startMs: number; endMs: number; pauseBeforeMs: number; line?: string; speaker?: string; addressee?: string; characters: any[] }[] } }) {
  return (
    <ol className="space-y-3">
      {plan.beats.map((b) => (
        <li key={b.beat} className="rounded-lg border p-3 text-sm">
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant="secondary">beat {b.beat}</Badge>{ms(b.startMs)}–{ms(b.endMs)}{b.pauseBeforeMs ? ` · pause ${ms(b.pauseBeforeMs)} before` : ''}</div>
          {b.line && <p className="mb-2"><b>{b.speaker}</b>{b.addressee ? ` → ${b.addressee}` : ''}: “{b.line}”</p>}
          <div className="grid gap-2 md:grid-cols-2">
            {b.characters.map((c) => (
              <div key={c.character} className="rounded-md bg-muted/40 p-2 text-xs">
                <div className="mb-0.5 flex items-center gap-2"><b>{c.character}</b><Badge variant={c.role === 'speaker' ? 'default' : 'outline'}>{c.role}</Badge><span>{c.emotion} {Math.round(c.intensity * 100)}%</span>{c.special && <Badge variant="warning">{c.special}</Badge>}</div>
                <p>Face: brows {c.expression.brows}, eyes {c.expression.eyes}, mouth {c.expression.mouth}; looks at {c.gazeTarget}; blinks {c.blinkPerMin}/min</p>
                <p>Body: {c.body}; head {c.head}; shoulders {c.shoulders}; hands {c.hands}; breathing {c.breathing}</p>
                {c.vocal && <p>Voice: {c.vocal.style}, pace {c.vocal.pace.toFixed(2)}x, pitch {c.vocal.pitch.toFixed(2)}, volume {c.vocal.volume.toFixed(2)}</p>}
              </div>
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

function RenderTab({ d, reload }: { d: SceneData; reload: () => void }) {
  const [busy, setBusy] = useState('');
  const video = d.renders.find((r) => r.kind === 'scene_animatic' || r.kind === 'scene_video');
  const job = d.jobs.find((j) => ['queued', 'leased'].includes(j.status));
  const report = d.qc?.checks;
  const canRender = d.permissions.includes('render');
  const sbApproved = d.plans.storyboard?.status === 'approved';
  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
      <Section title="Render" description="Renders run on a render worker. The CPU tier produces an animatic with real voices, music and sound; GPU workers add AI video." actions={canRender && (
        <Button loading={busy === 'render'} disabled={!sbApproved || Boolean(job) || Boolean(d.project.paused) || Boolean(d.scene.locked)} title={!sbApproved ? 'Approve the storyboard first' : ''} onClick={async () => { setBusy('render'); await act(() => api(`/film/scenes/${d.scene.id}/render`, { json: {} }), 'Queued for rendering'); setBusy(''); reload(); }}><Play /> {video ? 'Render again' : 'Render scene'}</Button>
      )}>
        {!sbApproved && <p className="mb-3 text-sm text-amber-600">Approve the storyboard before generating video.</p>}
        {job && <div className="mb-4"><div className="mb-1 flex justify-between text-xs"><span><Status value={job.status} /> {job.message}</span><span>{Math.round(job.progress * 100)}%</span></div><Progress value={job.progress} label="Render progress" /></div>}
        {video ? (
          <div>
            {video.asset_key ? (
              <video key={video.id} src={assetUrl(video.asset_key)} controls preload="metadata" className="w-full rounded-lg bg-black" aria-label={`Scene ${d.scene.number} render`}>
                {Object.entries(video.meta.subtitles ?? {}).filter(([, k]) => typeof k === 'string' && (k as string).startsWith('p/')).map(([lang, k], i) => <track key={lang} kind="subtitles" srcLang={lang} label={lang} src={assetUrl(k as string)} default={i === 0} />)}
              </video>
            ) : <p className="rounded-lg border p-4 text-sm">This render is larger than the app's storage allows, so it was kept on the render worker at <code>{video.worker_path}</code>.</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {fmtDate(video.created_at, true)} · {bytes(video.bytes)} · {video.meta.width}×{video.meta.height} @ {video.meta.fps} fps · audio: {(video.meta.audioLanguages ?? []).join(' + ')}
              {video.asset_key && <Button size="sm" variant="ghost" onClick={() => downloadFromApi(`/film/renders/${video.id}/download`, `scene-${d.scene.number}.mp4`).catch((e) => toast.error(errorMessage(e)))}><Download /> Download</Button>}
            </div>
            {video.meta.warnings?.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-amber-600">{video.meta.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}
            {video.meta.measurements?.dialogueLines?.length > 0 && (
              <details className="mt-3 text-xs"><summary className="cursor-pointer">Dialogue as rendered</summary>
                <ul className="mt-1 space-y-0.5">{video.meta.measurements.dialogueLines.map((l: any) => <li key={l.beat}>{ms(l.startMs)} {l.character}: {l.synthesized ? `${l.ttsEngine} (${l.voice})` : 'not voiced'}</li>)}</ul>
              </details>
            )}
          </div>
        ) : !job && <p className="text-sm text-muted-foreground">Not rendered yet.</p>}
      </Section>
      <Section title="Quality control" description="Every check states how it was measured. Checks that could not run are shown as 'not run', never as passed." actions={d.permissions.includes('qc') && video && <Button size="sm" variant="outline" loading={busy === 'qc'} onClick={async () => { setBusy('qc'); await act(() => api(`/film/scenes/${d.scene.id}/qc`, { json: {} }), 'Quality control re-run'); setBusy(''); reload(); }}><ShieldCheck /> Re-run</Button>}>
        {!report ? <p className="text-sm text-muted-foreground">No report yet. It runs automatically after each render.</p> : (
          <div>
            <div className="mb-3 flex items-center gap-2"><Status value={report.overall} /><span className="text-xs text-muted-foreground">{report.counts.critical} critical · {report.counts.major} major · {report.counts.minor} minor · {fmtDate(d.qc!.created_at, true)}</span></div>
            <ul className="space-y-2">
              {report.checks.map((c) => (
                <li key={c.check} className="rounded-lg border p-2.5 text-xs">
                  <div className="flex items-center gap-2"><b className="capitalize">{c.check.replace(/_/g, ' ')}</b><Status value={c.status} className="ml-auto" />{c.status === 'fail' && <Status value={c.severity} />}</div>
                  <p className="mt-0.5">{c.message}</p>
                  <p className="text-muted-foreground">{c.method}</p>
                  {c.findings.length > 0 && <ul className="mt-1 list-disc pl-4">{c.findings.slice(0, 6).map((f, i) => <li key={i}>{f.message}</li>)}</ul>}
                </li>
              ))}
            </ul>
            {report.regenerate.length > 0 && <p className="mt-3 text-xs">Suggested regeneration: {report.regenerate.map((r) => r.check.replace(/_/g, ' ')).join(', ')}</p>}
          </div>
        )}
      </Section>
    </div>
  );
}
