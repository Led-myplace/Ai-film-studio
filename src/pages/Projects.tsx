import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Film, PauseCircle, Sparkles } from 'lucide-react';
import { NewFilmStart } from './NewFilm';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { fmtDate } from '@/lib/utils';
import { PageHeader } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { LANGUAGES, Loadable, Status, act, useLoad } from '@/components/film';

interface ProjectRow { id: string; title: string; logline: string; genre: string; format: string; status: string; paused: number; role: string; scene_count: number; updated_at: number; film_language: string; secondary_language: string | null; visibility: string }

export default function ProjectsPage() {
  const t = useT();
  const state = useLoad<{ projects: ProjectRow[] }>('/film/projects');
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Loadable state={state}>
        {(d) => d.projects.length === 0 ? (
          // First visit: welcome, one sentence about the app, the input, templates. No questionnaire.
          <>
            <NewFilmStart welcome />
            <p className="text-center text-xs text-muted-foreground">Prefer to start from a screenplay? <button type="button" className="text-primary underline" onClick={() => setOpen(true)}>Set up a project by hand</button>.</p>
          </>
        ) : (
          <>
          <PageHeader title={t('nav.myFilms')} description="Films and series you own or collaborate on." icon="Video" actions={<>
            <Button variant="outline" onClick={() => setOpen(true)}><Plus /> {t('projects.new')}</Button>
            <Button asChild><Link to="/new"><Sparkles /> {t('nav.newFilm')}</Link></Button>
          </>} />
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {d.projects.map((p) => (
              <li key={p.id}>
                <Link to={`/films/${p.id}`} className="block h-full rounded-2xl border bg-card/70 p-5 transition hover:border-primary/50">
                  <div className="mb-2 flex items-center gap-2">
                    <Film className="h-4 w-4 text-primary" />
                    <span className="truncate font-semibold">{p.title}</span>
                    {Boolean(p.paused) && <PauseCircle className="ml-auto h-4 w-4 text-amber-500" aria-label="Paused" />}
                  </div>
                  <p className="line-clamp-2 min-h-[2.5rem] text-sm text-muted-foreground">{p.logline || 'No logline yet.'}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Status value={p.status} />
                    <span className="capitalize">{p.format}</span>·<span>{p.scene_count} scenes</span>·<span className="uppercase">{p.film_language}{p.secondary_language ? ` + ${p.secondary_language}` : ''}</span>
                    <span className="ml-auto capitalize">{p.role}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">Updated {fmtDate(p.updated_at, true)}</div>
                </Link>
              </li>
            ))}
          </ul>
          </>
        )}
      </Loadable>
      <NewProject open={open} onOpenChange={setOpen} />
    </div>
  );
}

function NewProject({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const nav = useNavigate();
  const [f, setF] = useState({ title: '', logline: '', genre: '', format: 'film', filmLanguage: 'en', secondaryLanguage: '', era: 'contemporary', commercial: true });
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New project" description="You can change all of this later in project settings.">
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = await act(() => api<{ id: string }>('/film/projects', { json: { ...f, secondaryLanguage: f.secondaryLanguage || null } }), 'Project created');
          setBusy(false);
          if (r) { onOpenChange(false); nav(`/projects/${r.id}?tab=screenplay`); }
        }}>
          <Field label="Title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={120} autoFocus /></Field>
          <Field label="Logline" hint="One or two sentences: who wants what, and what stands in the way."><Textarea value={f.logline} onChange={(e) => setF({ ...f, logline: e.target.value })} rows={2} maxLength={1000} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Format"><Select value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}><option value="film">Film</option><option value="series">Series (episodes)</option></Select></Field>
            <Field label="Genre"><Input value={f.genre} onChange={(e) => setF({ ...f, genre: e.target.value })} maxLength={60} placeholder="drama, thriller…" /></Field>
            <Field label="Film language"><Select value={f.filmLanguage} onChange={(e) => setF({ ...f, filmLanguage: e.target.value })}>{LANGUAGES.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select></Field>
            <Field label="Second audio language" hint="Optional dual-language audio"><Select value={f.secondaryLanguage} onChange={(e) => setF({ ...f, secondaryLanguage: e.target.value })}><option value="">None</option>{LANGUAGES.filter(([id]) => id !== f.filmLanguage).map(([id, l]) => <option key={id} value={id}>{l}</option>)}</Select></Field>
            <Field label="Era / setting"><Input value={f.era} onChange={(e) => setF({ ...f, era: e.target.value })} maxLength={80} /></Field>
          </div>
          <label className="flex items-start gap-3 text-sm"><Switch checked={f.commercial} onCheckedChange={(v) => setF({ ...f, commercial: v })} /><span>Commercial project<br /><span className="text-xs text-muted-foreground">Commercial projects only use models whose licences allow commercial use.</span></span></label>
          <div className="flex justify-end gap-2 pt-2"><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" loading={busy}>Create</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
