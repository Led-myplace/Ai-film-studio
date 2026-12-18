import { Link } from 'react-router-dom';
import { CheckCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, fmtDate } from '@/lib/utils';
import { PageHeader } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Loadable, act, useLoad } from '@/components/film';

const LABEL: Record<string, string> = {
  scene_completed: 'Scene completed', episode_completed: 'Episode completed', film_ready: 'Film ready', production_failed: 'Production failed', approval_needed: 'Approval needed',
  shared_update: 'Collaborator update', production_paused: 'Production paused', production_resumed: 'Production resumed', model_download: 'Model download', report: 'Report',
};

export default function NotificationsPage() {
  const state = useLoad<{ notifications: { id: string; kind: string; title: string; body: string; link: string; read_at: number | null; created_at: number }[]; unread: number }>('/film/notifications', 15000);
  return (
    <div>
      <PageHeader title="Notifications" description="Scene completions, failures, approvals needed, finished episodes and films, and collaborator updates." icon="Bell"
        actions={<Button variant="outline" onClick={async () => { await act(() => api('/film/notifications/read', { json: { all: true } })); state.reload(); }}><CheckCheck /> Mark all read</Button>} />
      <Loadable state={state}>
        {(d) => (
          <ul className="divide-y rounded-2xl border bg-card/70" aria-live="polite">
            {d.notifications.map((n) => (
              <li key={n.id} className={cn('flex gap-3 p-4', !n.read_at && 'bg-primary/5')}>
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.read_at ? 'bg-transparent' : 'bg-primary')} aria-label={n.read_at ? 'Read' : 'Unread'} />
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted-foreground">{LABEL[n.kind] ?? n.kind} · {fmtDate(n.created_at, true)}</div>
                  <Link to={n.link || '#'} className="font-medium hover:underline" onClick={() => api('/film/notifications/read', { json: { ids: [n.id] } }).catch(() => {})}>{n.title}</Link>
                  {n.body && <p className="text-sm text-muted-foreground">{n.body}</p>}
                </div>
              </li>
            ))}
            {!d.notifications.length && <li className="p-6 text-center text-sm text-muted-foreground">No notifications yet.</li>}
          </ul>
        )}
      </Loadable>
    </div>
  );
}
