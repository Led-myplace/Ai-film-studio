// Story and pre-production tabs: screenplay, cast, locations, scenes, continuity.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Clapperboard, FileCheck2, Play, Save, Sparkles, Upload, Users, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { cn, fmtDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ApprovalBar, Comments, KV, LANGUAGES, Loadable, Progress, Section, Status, VersionsButton, act, useLoad } from '@/components/film';

export interface ProjectInfo {
  project: { id: string; title: string; format: string; paused: number; film_language: string; secondary_language: string | null; commercial: number; settings: Record<string, unknown>; logline: string; genre: string; era: string; visibility: string; status: string; owner_id: string };
  role: string;
  permissions: string[];
  episodes: { id: string; number: number; title: string; synopsis: string; status: string; is_finale: number; screenplay_status: string; screenplay_locked: number; validated_at: number | null; scene_count: number; critical_issues: number }[];
  sceneStates: { status: string; n: number }[];
  jobs: { status: string; n: number }[];
  pendingStoryboards: number;
  aiConfigured: boolean;
  /** A connected worker reports a real AI video runner. */
  videoAvailable?: boolean;
  storybookAvailable?: boolean;
}

interface EpisodeData {
  episode: { id: string; number: number; title: string };
  screenplay: { id: string; body: string; status: string; locked: number; version: number; validation: StoryReportLite | null; validated_at: number | null; updated_at: number };
  scenes: { id: string; number: number; heading: string; status: string; locked: number }[];
  plans: { scene_id: string; department: string; status: string; locked: number; source: string; version: number }[];
  issues: { id: string; scene_number: number | null; severity: string; category: string; message: string; suggestion: string; status: string; source: string }[];
  permissions: string[];
}
interface StoryReportLite {
  ok: boolean;
  structure: { acts: { act: number; scenes: number; share: number }[]; threeAct: boolean; storylines: string[]; flashbacks: number; twists: number; foreshadowing: { key: string; setup?: number; payoff?: number }[]; cliffhanger: boolean };
  arcs: { character: string; stages: { scene: number; stage: string }[] }[];
  emotionalCurve: { scene: number; intensity: number; dominant: string }[];
}

export function EpisodePicker({ info, value, onChange }: { info: ProjectInfo; value: string; onChange: (id: string) => void }) {
  if (info.episodes.length < 2 && info.project.format !== 'series') return null;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Episode" className="w-auto">
      {info.episodes.map((e) => <option key={e.id} value={e.id}>Episode {e.number}: {e.title || 'Untitled'}</option>)}
    </Select>
  );
}

const FOUNTAIN_HELP = `INT. LOCATION - DAY            scene heading
Action lines describe what we see.
NAME (description)            first appearance introduces a character
NAME                          dialogue cue (upper case)
(quietly)                     parenthetical
The line of dialogue.
[[PROP: letter held by NAME]] [[COSTUME: NAME raincoat]] [[STATUS: NAME dead]]
[[WEATHER: rain]] [[FLASHBACK]] [[TWIST: ...]] [[FORESHADOW: key]] [[PAYOFF: key]]
[[ARC: NAME stage]] [[STORYLINE: name]] [[CLIFFHANGER]]`;

// ======================= Screenplay =======================

export function ScreenplayTab({ info, episodeId, onEpisode }: { info: ProjectInfo; episodeId: string; onEpisode: (id: string) => void }) {
  const state = useLoad<EpisodeData>(`/film/episodes/${episodeId}`);
  const [body, setBody] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [gen, setGen] = useState(false);
  const [idea, setIdea] = useState('');
  const [minutes, setMinutes] = useState(5);
  const [aiReview, setAiReview] = useState(false);
  useEffect(() => { if (state.data) { setBody(state.data.screenplay.body); setDirty(false); } }, [state.data?.screenplay.version, state.data?.screenplay.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = info.permissions.includes('edit_story');
  const save = async () => {
    setBusy('save');
    const r = await act(() => api<{ conflicts: string[]; scenes: number }>(`/film/episodes/${episodeId}/screenplay`, { method: 'PUT', json: { body } }), 'Screenplay saved');
    if (r?.conflicts?.length) toast.warning(`Locked scenes kept unchanged: ${r.conflicts.join('; ')}`, { duration: 10000 });
    setBusy('');
    state.reload();
  };
  return (
    <Loadable state={state}>
      {(d) => {
        const sp = d.screenplay;
        const open = d.issues.filter((i) => i.status === 'open');
        return (
          <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
            <Section
              title="Screenplay"
              description={`Version ${sp.version} · ${d.scenes.length} scenes · saved ${fmtDate(sp.updated_at, true)}`}
              actions={<>
                <EpisodePicker info={info} value={episodeId} onChange={onEpisode} />
                {canEdit && !sp.locked && <Button size="sm" variant="outline" onClick={() => setGen(true)}><Wand2 /> AI writer</Button>}
                {canEdit && !sp.locked && <Button size="sm" loading={busy === 'save'} disabled={!dirty} onClick={save}><Save /> Save</Button>}
              </>}
            >
              <Textarea
                value={body}
                onChange={(e) => { setBody(e.target.value); setDirty(true); }}
                readOnly={!canEdit || Boolean(sp.locked)}
                rows={28}
                spellCheck
                className="font-mono text-[13px] leading-relaxed"
                aria-label="Screenplay (Fountain format)"
                placeholder={FOUNTAIN_HELP}
              />
              <details className="mt-2 text-xs text-muted-foreground"><summary className="cursor-pointer">Screenplay format help</summary><pre className="mt-2 whitespace-pre-wrap">{FOUNTAIN_HELP}</pre></details>
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
                <ApprovalBar kind="screenplay" id={episodeId} status={sp.status} locked={sp.locked} onDone={state.reload} canEdit={canEdit} />
                <VersionsButton kind="screenplay" id={sp.id} approvalKind="screenplay" approvalId={episodeId} onRestored={state.reload} />
              </div>
            </Section>
            <div className="space-y-5">
              <Section title="Story validation" description="Checks plot holes, continuity, arcs and structure before any video is generated." actions={
                <Button size="sm" loading={busy === 'validate'} disabled={dirty} title={dirty ? 'Save first' : ''} onClick={async () => { setBusy('validate'); await act(() => api(`/film/episodes/${episodeId}/screenplay/validate`, { json: { ai: aiReview } }), 'Validation finished'); setBusy(''); state.reload(); }}><FileCheck2 /> Validate</Button>
              }>
                <label className="mb-3 flex items-center gap-2 text-xs"><Switch checked={aiReview} onCheckedChange={setAiReview} disabled={!info.aiConfigured} /> Add an AI script-doctor review {info.aiConfigured ? '' : '(AI not connected)'}</label>
                {!sp.validation ? <p className="text-sm text-muted-foreground">Not validated yet.</p> : (
                  <div className="space-y-3 text-sm">
                    <div className="flex items-center gap-2">{sp.validation.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <AlertTriangle className="h-4 w-4 text-rose-500" />}<b>{sp.validation.ok ? 'No blocking issues' : 'Critical issues block production'}</b></div>
                    <KV data={{
                      Structure: sp.validation.structure.threeAct ? 'Three acts detected' : 'Act structure unclear',
                      Acts: sp.validation.structure.acts.map((a) => `Act ${a.act}: ${a.scenes} scenes (${Math.round(a.share * 100)}%)`).join(' · '),
                      Storylines: sp.validation.structure.storylines.join(', ') || 'Main plot',
                      'Twists / flashbacks': `${sp.validation.structure.twists} / ${sp.validation.structure.flashbacks}`,
                      Cliffhanger: sp.validation.structure.cliffhanger ? 'Yes' : 'No',
                      Arcs: sp.validation.arcs.map((a) => `${a.character}: ${a.stages.map((s) => s.stage).join(' → ') || 'no explicit stages'}`).join('; '),
                    }} />
                    <EmotionCurve curve={sp.validation.emotionalCurve} />
                  </div>
                )}
              </Section>
              <Section title={`Story issues (${open.length} open)`}>
                <ul className="max-h-[480px] space-y-2 overflow-y-auto">
                  {d.issues.map((i) => (
                    <li key={i.id} className={cn('rounded-lg border p-3 text-sm', i.status !== 'open' && 'opacity-60')}>
                      <div className="mb-1 flex flex-wrap items-center gap-2"><Status value={i.severity} /><span className="text-xs text-muted-foreground">{i.category}{i.scene_number ? ` · scene ${i.scene_number}` : ''}{i.source === 'ai' ? ' · AI' : ''}</span><Status value={i.status === 'open' ? undefined : i.status} className="ml-auto" /></div>
                      <p>{i.message}</p>
                      {i.suggestion && <p className="mt-1 text-xs text-muted-foreground">Suggestion: {i.suggestion}</p>}
                      {canEdit && (
                        <div className="mt-2 flex gap-2">
                          {i.status === 'open' ? <>
                            <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/film/story-issues/${i.id}`, { method: 'PATCH', json: { status: 'fixed' } })); state.reload(); }}>Mark fixed</Button>
                            <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/film/story-issues/${i.id}`, { method: 'PATCH', json: { status: 'dismissed' } })); state.reload(); }}>Dismiss</Button>
                          </> : <Button size="sm" variant="ghost" onClick={async () => { await act(() => api(`/film/story-issues/${i.id}`, { method: 'PATCH', json: { status: 'open' } })); state.reload(); }}>Reopen</Button>}
                        </div>
                      )}
                    </li>
                  ))}
                  {!d.issues.length && <li className="text-sm text-muted-foreground">No issues recorded.</li>}
                </ul>
              </Section>
              <Section title="Notes"><Comments projectId={info.project.id} entityKind="screenplay" entityId={episodeId} canComment={info.permissions.includes('comment')} /></Section>
            </div>
            <Dialog open={gen} onOpenChange={setGen}>
              <DialogContent title="AI screenwriter" description="Describe the story. The AI writes a screenplay draft in the editor. Nothing is saved until you click Save.">
                <Field label="Story idea"><Textarea value={idea} onChange={(e) => setIdea(e.target.value)} rows={5} maxLength={4000} placeholder="A postman in Varanasi finds a letter addressed to his late father…" /></Field>
                <Field label={`Length: about ${minutes} minutes`}><input type="range" min={1} max={30} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="w-full" /></Field>
                {!info.aiConfigured && <p className="text-sm text-amber-600">AI is not connected (NVIDIA_API_KEY). Write the screenplay yourself, everything else still works.</p>}
                <div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={() => setGen(false)}>Cancel</Button>
                  <Button loading={busy === 'gen'} disabled={idea.trim().length < 10 || !info.aiConfigured} onClick={async () => {
                    setBusy('gen');
                    const r = await act(() => api<{ body: string; scenes: number }>(`/film/episodes/${episodeId}/screenplay/generate`, { json: { idea, minutes } }));
                    setBusy('');
                    if (r) { setBody(r.body); setDirty(true); setGen(false); toast.success(`Draft with ${r.scenes} scenes. Review it, then Save.`); }
                  }}><Sparkles /> Write draft</Button></div>
              </DialogContent>
            </Dialog>
          </div>
        );
      }}
    </Loadable>
  );
}

function EmotionCurve({ curve }: { curve: { scene: number; intensity: number; dominant: string }[] }) {
  if (!curve.length) return null;
  const w = 300;
  const h = 70;
  const pts = curve.map((c, i) => [curve.length === 1 ? w / 2 : (i / (curve.length - 1)) * w, h - c.intensity * (h - 8) - 4]);
  return (
    <figure>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full" role="img" aria-label={`Emotional intensity by scene: ${curve.map((c) => `scene ${c.scene} ${c.dominant} ${Math.round(c.intensity * 100)}%`).join(', ')}`}>
        <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke="hsl(var(--primary))" strokeWidth="2" />
        {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="3" fill="hsl(var(--primary))"><title>{`Scene ${curve[i].scene}: ${curve[i].dominant} (${Math.round(curve[i].intensity * 100)}%)`}</title></circle>)}
      </svg>
      <figcaption className="text-xs text-muted-foreground">Emotional intensity across scenes</figcaption>
    </figure>
  );
}

// ======================= Cast =======================

interface CharacterRow { id: string; name: string; status: string; locked: number; source: string; version: number; identity: Record<string, any>; costumes: { id: string; name: string; status: string; locked: number; data: Record<string, any> }[] }

export function CastTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ characters: CharacterRow[] }>(`/film/projects/${info.project.id}/characters`);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState(false);
  const canCast = info.permissions.includes('edit_characters');
  return (
    <div className="space-y-5">
      <Section title="Casting department" description="Builds an identity record for every character in the screenplay: appearance, voice, personality, acting style, costumes and relationships. It never replaces an existing or approved character." actions={canCast && <>
        <label className="flex items-center gap-2 text-xs"><Switch checked={ai} onCheckedChange={setAi} disabled={!info.aiConfigured} /> Enrich with AI</label>
        <Button size="sm" loading={busy} onClick={async () => {
          setBusy(true);
          const r = await act(() => api<{ proposed: { name: string }[]; reused: string[]; conflicts: string[] }>(`/film/projects/${info.project.id}/casting/run`, { json: { ai } }));
          setBusy(false);
          if (r) { toast.success(`${r.proposed.length} new character(s) proposed, ${r.reused.length} kept`); if (r.conflicts.length) toast.warning(r.conflicts.join(' '), { duration: 12000 }); }
          state.reload();
        }}><Users /> Run casting</Button>
      </>}>
        <Loadable state={state}>
          {(d) => d.characters.length === 0 ? <p className="text-sm text-muted-foreground">No characters yet. Write the screenplay, then run casting.</p> : (
            <div className="grid gap-4 lg:grid-cols-2">{d.characters.map((c) => <CharacterCard key={c.id} c={c} info={info} reload={state.reload} />)}</div>
          )}
        </Loadable>
      </Section>
    </div>
  );
}

function CharacterCard({ c, info, reload }: { c: CharacterRow; info: ProjectInfo; reload: () => void }) {
  const id = c.identity;
  const [edit, setEdit] = useState(false);
  const [voice, setVoice] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [realPerson, setRealPerson] = useState(false);
  const [consentId, setConsentId] = useState('');
  const likeness = useLoad<{ consents: { id: string; kind: string; subject: string; revoked_at: number | null }[] }>(realPerson ? '/legal/consents' : null);
  const canEdit = info.permissions.includes('edit_characters');
  const canVoice = info.permissions.includes('edit_voices');
  return (
    <article className="rounded-xl border p-4" aria-label={`Character ${c.name}`}>
      <div className="flex gap-4">
        <img src={`/api/film/characters/${c.id}/sheet.svg?v=${c.version}`} alt={`Reference sheet for ${c.name}`} className="h-40 w-auto shrink-0 rounded-lg border bg-white" loading="lazy" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{id.displayName || c.name}</h3><Badge variant="secondary">{id.roleType}</Badge>{id.storyStatus && id.storyStatus !== 'alive' && <Badge variant="danger">{id.storyStatus}</Badge>}</div>
          <KV className="mt-2 text-xs" data={{
            Appearance: [id.gender !== 'unspecified' && id.gender, id.ageAppearance, id.heightCm && `${id.heightCm} cm`, id.body].filter(Boolean).join(', '),
            Face: id.faceDescription, Hair: id.hairstyle, Personality: (id.personality ?? []).join(', '),
            Voice: id.voice ? `${id.voice.engine} · ${id.voice.voice} · ${id.voice.language}${id.voice.cloned ? ' · cloned (consented)' : ''}` : '',
            Acting: id.acting ? `expressiveness ${Math.round(id.acting.expressiveness * 100)}%, ${id.acting.signatureGestures?.join(', ') || 'no signature gesture'}` : '',
            Relationships: (id.relationships ?? []).map((r: { with: string; kind: string }) => `${r.kind} of ${r.with}`).join(', '),
          }} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
        <ApprovalBar kind="character" id={c.id} status={c.status} locked={c.locked} onDone={reload} canEdit={canEdit} onEdit={() => setEdit(true)} />
        {canVoice && !c.locked && <Button size="sm" variant="ghost" onClick={() => setVoice(true)}>Voice</Button>}
        <VersionsButton kind="character" id={c.id} approvalKind="character" approvalId={c.id} onRestored={reload} />
        {canEdit && !c.locked && <>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const form = new FormData();
            form.append('file', f);
            form.append('realPerson', realPerson ? 'true' : 'false');
            if (realPerson) form.append('consentId', consentId);
            await act(() => api(`/film/characters/${c.id}/reference`, { form }), 'Reference image saved');
            reload();
          }} />
          <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}><Upload /> Face reference</Button>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={realPerson} onChange={(e) => setRealPerson(e.target.checked)} /> real person</label>
          {realPerson && <Select className="h-8 w-auto text-xs" value={consentId} onChange={(e) => setConsentId(e.target.value)} aria-label="Likeness consent"><option value="">Likeness consent…</option>{(likeness.data?.consents ?? []).filter((x) => x.kind === 'likeness' && !x.revoked_at).map((x) => <option key={x.id} value={x.id}>{x.subject}</option>)}</Select>}
        </>}
      </div>
      <div className="mt-3">
        <h4 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Costumes</h4>
        <ul className="space-y-1.5">
          {c.costumes.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="inline-block h-3 w-3 rounded-full border" style={{ background: k.data.primaryColor }} aria-hidden />
              <span className="font-medium">{k.name}</span><span className="text-xs text-muted-foreground">{[k.data.top, k.data.bottom, k.data.footwear].filter(Boolean).join(', ')}</span>
              <span className="ml-auto"><ApprovalBar kind="costume" id={k.id} status={k.status} locked={k.locked} onDone={reload} canEdit={canEdit} compact /></span>
            </li>
          ))}
        </ul>
      </div>
      <IdentityEditor open={edit} onOpenChange={setEdit} c={c} onSaved={reload} />
      <VoiceEditor open={voice} onOpenChange={setVoice} c={c} onSaved={reload} />
    </article>
  );
}

function IdentityEditor({ open, onOpenChange, c, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; c: CharacterRow; onSaved: () => void }) {
  const [f, setF] = useState<Record<string, any>>({});
  useEffect(() => { if (open) setF({ ...c.identity }); }, [open, c.identity]);
  const list = (k: string) => (f[k] ?? []).join(', ');
  const setList = (k: string, v: string) => setF({ ...f, [k]: v.split(',').map((x) => x.trim()).filter(Boolean) });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Edit ${c.name}`} description="Saving creates a new version. An approved character goes back to 'proposed' so the change is approved deliberately." wide>
        <div className="grid max-h-[60vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
          <Field label="Display name"><Input value={f.displayName ?? ''} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></Field>
          <Field label="Role"><Select value={f.roleType ?? 'supporting'} onChange={(e) => setF({ ...f, roleType: e.target.value })}>{['lead', 'supporting', 'minor', 'background'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <Field label="Gender"><Select value={f.gender ?? 'unspecified'} onChange={(e) => setF({ ...f, gender: e.target.value })}>{['female', 'male', 'nonbinary', 'unspecified'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <Field label="Age appearance"><Input value={f.ageAppearance ?? ''} onChange={(e) => setF({ ...f, ageAppearance: e.target.value })} /></Field>
          <Field label="Height (cm)"><Input type="number" value={f.heightCm ?? 170} onChange={(e) => setF({ ...f, heightCm: Number(e.target.value) })} /></Field>
          <Field label="Body"><Input value={f.body ?? ''} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          <Field label="Skin tone"><div className="flex gap-2"><input type="color" value={f.skinTone ?? '#a0785a'} onChange={(e) => setF({ ...f, skinTone: e.target.value })} aria-label="Skin tone colour" /><Input value={f.skinDescription ?? ''} onChange={(e) => setF({ ...f, skinDescription: e.target.value })} /></div></Field>
          <Field label="Hair"><div className="flex gap-2"><input type="color" value={f.hairColor ?? '#222222'} onChange={(e) => setF({ ...f, hairColor: e.target.value })} aria-label="Hair colour" /><Input value={f.hairstyle ?? ''} onChange={(e) => setF({ ...f, hairstyle: e.target.value })} /></div></Field>
          <Field label="Face" className="sm:col-span-2"><Textarea rows={2} value={f.faceDescription ?? ''} onChange={(e) => setF({ ...f, faceDescription: e.target.value })} /></Field>
          <Field label="Visual traits (comma separated)"><Input value={list('visualTraits')} onChange={(e) => setList('visualTraits', e.target.value)} /></Field>
          <Field label="Accessories"><Input value={list('accessories')} onChange={(e) => setList('accessories', e.target.value)} /></Field>
          <Field label="Personality"><Input value={list('personality')} onChange={(e) => setList('personality', e.target.value)} /></Field>
          <Field label="Emotional traits"><Input value={list('emotionalTraits')} onChange={(e) => setList('emotionalTraits', e.target.value)} /></Field>
          <Field label="Story status"><Input value={f.storyStatus ?? 'alive'} onChange={(e) => setF({ ...f, storyStatus: e.target.value })} /></Field>
          <Field label="Default costume"><Input value={f.defaultCostume ?? ''} onChange={(e) => setF({ ...f, defaultCostume: e.target.value })} /></Field>
          <Field label="History" className="sm:col-span-2"><Textarea rows={3} value={f.history ?? ''} onChange={(e) => setF({ ...f, history: e.target.value })} /></Field>
          {f.acting && <>
            <Field label={`Expressiveness ${Math.round((f.acting.expressiveness ?? 0.5) * 100)}%`}><input type="range" min={0} max={1} step={0.05} value={f.acting.expressiveness} onChange={(e) => setF({ ...f, acting: { ...f.acting, expressiveness: Number(e.target.value) } })} className="w-full" /></Field>
            <Field label={`Stillness when listening ${Math.round((f.acting.stillness ?? 0.5) * 100)}%`}><input type="range" min={0} max={1} step={0.05} value={f.acting.stillness} onChange={(e) => setF({ ...f, acting: { ...f.acting, stillness: Number(e.target.value) } })} className="w-full" /></Field>
            <Field label="Signature gestures"><Input value={(f.acting.signatureGestures ?? []).join(', ')} onChange={(e) => setF({ ...f, acting: { ...f.acting, signatureGestures: e.target.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6) } })} /></Field>
            <Field label="Nervous tics"><Input value={(f.acting.nervousTics ?? []).join(', ')} onChange={(e) => setF({ ...f, acting: { ...f.acting, nervousTics: e.target.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6) } })} /></Field>
          </>}
        </div>
        <div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={async () => {
            const { voice: _v, faceReference: _r, ...rest } = f;
            void _v; void _r;
            const r = await act(() => api<{ reapprovalNeeded: boolean }>(`/film/characters/${c.id}`, { method: 'PATCH', json: rest }), 'Saved as a new version');
            if (r) { if (r.reapprovalNeeded) toast.info('This character was approved: approve the new version when ready.'); onOpenChange(false); onSaved(); }
          }}>Save</Button></div>
      </DialogContent>
    </Dialog>
  );
}

const VOICES: Record<string, string[]> = {
  kokoro: ['af_heart', 'af_bella', 'af_nicole', 'am_michael', 'am_fenrir', 'bf_emma', 'bm_george', 'hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi'],
  espeak: ['en+m3', 'en+f3', 'en+m7', 'en+f4', 'hi+m3', 'hi+f3'],
  piper: ['en_US-lessac-medium', 'en_US-amy-medium', 'en_GB-alan-medium', 'hi_IN-pratham-medium'],
};

function VoiceEditor({ open, onOpenChange, c, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; c: CharacterRow; onSaved: () => void }) {
  const [v, setV] = useState<Record<string, any>>({});
  const consents = useLoad<{ consents: { id: string; kind: string; subject: string; revoked_at: number | null }[] }>(open ? '/legal/consents' : null);
  useEffect(() => { if (open) setV({ ...(c.identity.voice ?? {}) }); }, [open, c.identity.voice]);
  const voiceConsents = (consents.data?.consents ?? []).filter((x) => x.kind === 'voice_clone' && !x.revoked_at);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Voice casting: ${c.name}`} description="Voices come from text-to-speech engines in the Model Centre. Cloning a real person's voice requires their recorded consent.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Engine"><Select value={v.engine ?? 'kokoro'} onChange={(e) => setV({ ...v, engine: e.target.value, voice: VOICES[e.target.value]?.[0] ?? '' })}>{['kokoro', 'piper', 'espeak', 'xtts'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <Field label="Voice"><Input list="voices" value={v.voice ?? ''} onChange={(e) => setV({ ...v, voice: e.target.value })} /><datalist id="voices">{(VOICES[v.engine] ?? []).map((x) => <option key={x} value={x} />)}</datalist></Field>
          <Field label="Language"><Select value={v.language ?? 'en'} onChange={(e) => setV({ ...v, language: e.target.value })}>{LANGUAGES.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select></Field>
          <Field label="Timbre"><Input value={v.timbre ?? ''} onChange={(e) => setV({ ...v, timbre: e.target.value })} /></Field>
          <Field label={`Pitch ${(v.pitch ?? 0).toFixed(2)}`}><input type="range" min={-1} max={1} step={0.05} value={v.pitch ?? 0} onChange={(e) => setV({ ...v, pitch: Number(e.target.value) })} className="w-full" /></Field>
          <Field label={`Rate ${(v.rate ?? 1).toFixed(2)}x`}><input type="range" min={0.5} max={1.6} step={0.05} value={v.rate ?? 1} onChange={(e) => setV({ ...v, rate: Number(e.target.value) })} className="w-full" /></Field>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(v.cloned)} onChange={(e) => setV({ ...v, cloned: e.target.checked })} /> This is a cloned voice of a real person</label>
        {v.cloned && (
          <Field label="Voice-cloning consent record" hint="Record consent under Consents & legal first.">
            <Select value={v.consentId ?? ''} onChange={(e) => setV({ ...v, consentId: e.target.value })}><option value="">Choose…</option>{voiceConsents.map((x) => <option key={x.id} value={x.id}>{x.subject}</option>)}</Select>
          </Field>
        )}
        <div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={async () => { const r = await act(() => api(`/film/characters/${c.id}`, { method: 'PATCH', json: { voice: { ...v, consentId: v.consentId || undefined } } }), 'Voice saved'); if (r) { onOpenChange(false); onSaved(); } }}>Save voice</Button></div>
      </DialogContent>
    </Dialog>
  );
}

// ======================= Locations =======================

export function LocationsTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ locations: { id: string; name: string; status: string; locked: number; version: number; data: Record<string, any> }[] }>(`/film/projects/${info.project.id}/locations`);
  const canEdit = info.permissions.includes('edit_design');
  const [editing, setEditing] = useState<{ id: string; data: Record<string, any> } | null>(null);
  return (
    <Section title="Production design: locations" description="Each location keeps its design, palette, set dressing and standing props for continuity across scenes. Locations are created during pre-production.">
      <Loadable state={state}>
        {(d) => d.locations.length === 0 ? <p className="text-sm text-muted-foreground">No locations yet. Run pre-production on the Scenes tab.</p> : (
          <ul className="grid gap-3 md:grid-cols-2">
            {d.locations.map((l) => (
              <li key={l.id} className="rounded-xl border p-4">
                <div className="flex items-center gap-2"><h3 className="font-semibold">{l.name}</h3><Badge variant="secondary">{l.data.interior ? 'interior' : 'exterior'} · {l.data.kind}</Badge></div>
                <p className="mt-1 text-sm text-muted-foreground">{l.data.description}</p>
                <div className="mt-2 flex gap-1" aria-label="Palette">{(l.data.palette ?? []).map((p: string) => <span key={p} className="h-5 w-8 rounded border" style={{ background: p }} title={p} />)}</div>
                <KV className="mt-2 text-xs" data={{ 'Set dressing': (l.data.setDressing ?? []).join(', '), 'Standing props': (l.data.standingProps ?? []).join(', ') }} />
                <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                  <ApprovalBar kind="location" id={l.id} status={l.status} locked={l.locked} onDone={state.reload} canEdit={canEdit} onEdit={() => setEditing({ id: l.id, data: l.data })} />
                  <VersionsButton kind="location" id={l.id} approvalKind="location" approvalId={l.id} onRestored={state.reload} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Loadable>
      <Dialog open={Boolean(editing)} onOpenChange={(v) => !v && setEditing(null)}>
        {editing && (
          <DialogContent title="Edit location">
            <div className="space-y-3">
              <Field label="Description"><Textarea rows={3} value={editing.data.description ?? ''} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, description: e.target.value } })} /></Field>
              <Field label="Kind"><Select value={editing.data.kind} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, kind: e.target.value } })}>{['room', 'building', 'exterior', 'vehicle', 'other'].map((k) => <option key={k}>{k}</option>)}</Select></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(editing.data.interior)} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, interior: e.target.checked } })} /> Interior</label>
              <Field label="Palette"><div className="flex gap-2">{(editing.data.palette ?? []).map((p: string, i: number) => <input key={i} type="color" value={p} aria-label={`Palette colour ${i + 1}`} onChange={(e) => { const pal = [...editing.data.palette]; pal[i] = e.target.value; setEditing({ ...editing, data: { ...editing.data, palette: pal } }); }} />)}</div></Field>
              <Field label="Set dressing (comma separated)"><Input value={(editing.data.setDressing ?? []).join(', ')} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, setDressing: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) } })} /></Field>
              <Field label="Standing props"><Input value={(editing.data.standingProps ?? []).join(', ')} onChange={(e) => setEditing({ ...editing, data: { ...editing.data, standingProps: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) } })} /></Field>
            </div>
            <div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
              <Button onClick={async () => { const { description, palette, setDressing, standingProps, kind, interior } = editing.data; const r = await act(() => api(`/film/locations/${editing.id}`, { method: 'PATCH', json: { description, palette, setDressing, standingProps, kind, interior } }), 'Location saved'); if (r) { setEditing(null); state.reload(); } }}>Save</Button></div>
          </DialogContent>
        )}
      </Dialog>
    </Section>
  );
}

// ======================= Scenes (pre-production + production status) =======================

const DEPTS = ['breakdown', 'design', 'costume', 'performance', 'camera', 'sound', 'storyboard', 'edit'];

export function ScenesTab({ info, episodeId, onEpisode }: { info: ProjectInfo; episodeId: string; onEpisode: (id: string) => void }) {
  const state = useLoad<EpisodeData>(`/film/episodes/${episodeId}`, 8000);
  const sched = useLoad<{ progress: number; counts: Record<string, number>; total: number; order: { scene: number; order: number; location: string; characters: string[]; reason: string; status: string }[]; missing: number[] }>(`/film/episodes/${episodeId}/schedule`, 15000);
  const [busy, setBusy] = useState('');
  const canPre = info.permissions.includes('preproduce');
  const canRender = info.permissions.includes('render');
  return (
    <Loadable state={state}>
      {(d) => {
        const byScene = (sid: string) => Object.fromEntries(d.plans.filter((p) => p.scene_id === sid).map((p) => [p.department, p]));
        const ready = d.scenes.filter((s) => s.status === 'storyboard_approved').length;
        return (
          <div className="space-y-5">
            <Section title="Production" description="The AI Film Director runs every department on each scene. You review and approve storyboards; only approved storyboards are rendered." actions={<>
              <EpisodePicker info={info} value={episodeId} onChange={onEpisode} />
              {canPre && <Button size="sm" variant="outline" loading={busy === 'pre'} onClick={async () => {
                setBusy('pre');
                const r = await act(() => api<{ departmentsRun: number; continuityIssues: unknown[] }>(`/film/episodes/${episodeId}/preproduce`, { json: {} }));
                setBusy('');
                if (r) toast.success(`Pre-production done: ${r.departmentsRun} department plans. Locked plans were kept.`);
                state.reload(); sched.reload();
              }}><Clapperboard /> Run pre-production</Button>}
              {canRender && <Button size="sm" loading={busy === 'render'} disabled={!ready || Boolean(info.project.paused)} title={info.project.paused ? 'Production is paused' : ''} onClick={async () => {
                setBusy('render');
                const r = await act(() => api<{ jobs: string[] }>(`/film/episodes/${episodeId}/render`, { json: {} }));
                setBusy('');
                if (r) toast.success(`${r.jobs.length} scene(s) queued for rendering`);
                state.reload();
              }}><Play /> Render {ready} approved scene{ready === 1 ? '' : 's'}</Button>}
            </>}>
              {sched.data && (
                <div className="mb-4">
                  <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>Episode progress</span><span>{Math.round(sched.data.progress * 100)}% of {sched.data.total} scenes checked</span></div>
                  <Progress value={sched.data.progress} label="Episode progress" />
                </div>
              )}
              {d.scenes.length === 0 ? <p className="text-sm text-muted-foreground">No scenes. Save a screenplay with scene headings (INT./EXT.).</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-2 pr-3">#</th><th className="pr-3">Scene</th><th className="pr-3">Status</th><th className="pr-3">Departments</th><th /></tr></thead>
                    <tbody className="divide-y">
                      {d.scenes.map((s) => {
                        const plans = byScene(s.id);
                        return (
                          <tr key={s.id}>
                            <td className="py-2 pr-3 font-mono">{s.number}</td>
                            <td className="pr-3"><Link to={`/scenes/${s.id}`} className="font-medium hover:underline">{s.heading}</Link></td>
                            <td className="pr-3"><Status value={s.locked ? 'locked' : s.status} /></td>
                            <td className="pr-3"><div className="flex flex-wrap gap-1">{DEPTS.map((dep) => <span key={dep} title={`${dep}: ${plans[dep]?.status ?? 'not planned'}${plans[dep]?.locked ? ' (locked)' : ''}`} className={cn('h-2.5 w-5 rounded-sm', !plans[dep] ? 'bg-muted' : plans[dep].locked ? 'bg-sky-500' : plans[dep].status === 'approved' ? 'bg-emerald-500' : plans[dep].status === 'rejected' ? 'bg-rose-500' : 'bg-amber-400')} />)}</div></td>
                            <td className="text-right"><Link to={`/scenes/${s.id}`} className="text-xs text-primary underline">Open</Link></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <p className="mt-2 text-xs text-muted-foreground">Department squares: {DEPTS.join(', ')}. Amber = proposed, green = approved, blue = locked, red = rejected, grey = not planned.</p>
                </div>
              )}
            </Section>
            {sched.data && sched.data.order.length > 0 && (
              <Section title="Assistant Director: production schedule" description="Scenes grouped by location to reuse sets and lighting references.">
                {sched.data.missing.length > 0 && <p className="mb-2 text-sm text-amber-600">Missing scene numbers: {sched.data.missing.join(', ')}</p>}
                <ol className="space-y-1 text-sm">{sched.data.order.map((o) => <li key={o.scene}><b>{o.order}.</b> Scene {o.scene} · {o.location} <span className="text-muted-foreground">({o.characters.join(', ')}) · {o.reason}</span> <Status value={o.status} /></li>)}</ol>
              </Section>
            )}
          </div>
        );
      }}
    </Loadable>
  );
}

// ======================= Continuity =======================

export function ContinuityTab({ info }: { info: ProjectInfo }) {
  const state = useLoad<{ issues: { severity: string; kind: string; scene: number; episode: number; message: string }[]; timeline: { episode: number; scene: number; storyDay: number; location: string; timeOfDay: string; weather: string; lighting: string; props: { prop: string; present: boolean; holder?: string; condition: string }[]; costumes: Record<string, string>; statuses: Record<string, string> }[] }>(`/film/projects/${info.project.id}/continuity`);
  const [filter, setFilter] = useState('');
  return (
    <Loadable state={state}>
      {(d) => (
        <div className="space-y-5">
          <Section title={`Continuity issues (${d.issues.length})`} description="Tracked across every scene and episode: characters, costumes, props, injuries, deaths, time of day, weather and locations.">
            <ul className="space-y-1.5 text-sm">
              {d.issues.map((i, n) => <li key={n} className="flex gap-2"><Status value={i.severity} /><span className="text-muted-foreground">Ep {i.episode} · Sc {i.scene} · {i.kind}</span><span>{i.message}</span></li>)}
              {!d.issues.length && <li className="text-muted-foreground">No continuity issues.</li>}
            </ul>
          </Section>
          <Section title="Continuity timeline" actions={<Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by character or prop" className="w-56" aria-label="Filter" />}>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-2">Ep/Sc</th><th className="pr-2">Day</th><th className="pr-2">Location</th><th className="pr-2">Time / weather</th><th className="pr-2">Costumes</th><th className="pr-2">Props</th><th>Status</th></tr></thead>
                <tbody className="divide-y">
                  {d.timeline.filter((r) => !filter || JSON.stringify(r).toLowerCase().includes(filter.toLowerCase())).map((r) => (
                    <tr key={`${r.episode}-${r.scene}`} className="align-top">
                      <td className="py-1.5 pr-2 font-mono">{r.episode}/{r.scene}</td><td className="pr-2">{r.storyDay}</td><td className="pr-2">{r.location}</td><td className="pr-2">{r.timeOfDay} · {r.weather}</td>
                      <td className="pr-2">{Object.entries(r.costumes).map(([k, v]) => `${k}: ${v}`).join('; ')}</td>
                      <td className="pr-2">{r.props.filter((p) => p.present).map((p) => `${p.prop}${p.holder ? ` (${p.holder})` : ''}${p.condition !== 'intact' ? ` [${p.condition}]` : ''}`).join(', ')}</td>
                      <td>{Object.entries(r.statuses).filter(([, s]) => s !== 'alive').map(([k, s]) => `${k}: ${s}`).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      )}
    </Loadable>
  );
}

export function useEpisode(info: ProjectInfo | null) {
  const [episodeId, setEpisodeId] = useState('');
  const first = useMemo(() => info?.episodes[0]?.id ?? '', [info]);
  useEffect(() => { if (!episodeId && first) setEpisodeId(first); }, [first, episodeId]);
  return [episodeId || first, setEpisodeId] as const;
}

export { errorMessage };
