import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { act } from '@/components/film';

/** Signed-in users accept an invitation here; new users register from the sign-in page. */
export default function InvitePage() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto max-w-md rounded-2xl border bg-card/70 p-6 text-center">
      <h1 className="text-xl font-semibold">Join a production</h1>
      <p className="mt-2 text-sm text-muted-foreground">You were invited to collaborate on a project. Accepting adds it to your projects with the role chosen by the owner.</p>
      <Button className="mt-4" loading={busy} onClick={async () => { setBusy(true); const r = await act(() => api<{ projectId: string }>('/film/invitations/accept', { json: { token } }), 'You joined the project'); setBusy(false); if (r) nav(`/projects/${r.projectId}`); }}>Accept invitation</Button>
    </div>
  );
}
