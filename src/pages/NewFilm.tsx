import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Clapperboard } from 'lucide-react';
import { api } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { TEMPLATES, titleFromPrompt } from '@/lib/templates';
import { act } from '@/components/film';
import { Composer } from '@/components/composer';

/**
 * The starting point for a new film: one sentence about the app, one large input, an example and a
 * few templates. Sending creates the project and opens it in the chat workspace.
 */
export function NewFilmStart({ welcome }: { welcome?: boolean }) {
  const nav = useNavigate();
  const { user, system } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    const prompt = text.trim();
    if (!prompt) return;
    setBusy(true);
    const r = await act(() => api<{ id: string }>('/film/projects', { json: { title: titleFromPrompt(prompt), logline: prompt.slice(0, 1000) } }));
    setBusy(false);
    if (r) nav(`/films/${r.id}`, { state: { prompt } });
  };
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-center px-1 py-6 sm:py-12">
      <div className="gradient-bg mb-5 flex h-14 w-14 items-center justify-center rounded-2xl shadow-lg shadow-primary/30">
        <Clapperboard className="h-7 w-7 text-white" />
      </div>
      <h1 className="text-center text-2xl font-semibold tracking-tight sm:text-3xl">
        {welcome ? `Welcome${user?.displayName ? `, ${user.displayName}` : ''}. What film shall we make?` : 'What film shall we make?'}
      </h1>
      <p className="mt-2 max-w-xl text-center text-sm text-muted-foreground sm:text-base">
        Describe your idea in your own words. The assistant plans the scenes with you, and the studio turns the plan into a film.
      </p>
      {system && !system.aiConfigured && (
        <p role="status" className="mt-4 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          The AI assistant is not connected on this server yet, so it cannot answer. You can still create projects and use the studio.
        </p>
      )}
      <Composer
        className="mt-8 w-full"
        value={text}
        onChange={setText}
        onSend={start}
        busy={busy}
        autoFocus
        placeholder="For example: a 60-second cinematic advert for a luxury perfume, a woman walking through Paris at night, golden lighting, emotional music…"
      />
      <div className="mt-6 w-full">
        <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">Start from a template</div>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {TEMPLATES.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setText(t.prompt)}
                className="h-full w-full rounded-xl border bg-card/60 p-3 text-left transition hover:border-primary/50 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="text-sm font-medium">{t.title}</div>
                <div className="text-xs text-muted-foreground">{t.hint}</div>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted-foreground">Picking a template fills in the box; edit it before you send.</p>
      </div>
    </div>
  );
}

export default function NewFilmPage() {
  return <NewFilmStart />;
}
