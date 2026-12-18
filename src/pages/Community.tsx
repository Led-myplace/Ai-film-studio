// Optional creator community: feed, public production pages, creator profiles, follows,
// likes, comments, playlists and reporting. Joining is opt-in (community consent).
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Flag, Heart, ListPlus, UserPlus, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/utils';
import { EmptyState, PageHeader } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Loadable, Section, act, useLoad } from '@/components/film';

interface FeedItem { id: string; title: string; logline: string; genre: string; format: string; film_language: string; updated_at: number; handle: string; likes: number; views: number }

export default function CommunityPage() {
  const [sort, setSort] = useState('recent');
  const feed = useLoad<{ items: FeedItem[] }>(`/community/feed?sort=${sort}`);
  return (
    <div>
      <PageHeader title="Community" description="Optional. Browse public films and web series from other creators, or share your own." icon="Users" />
      <Tabs defaultValue="feed">
        <TabsList><TabsTrigger value="feed">Discover</TabsTrigger><TabsTrigger value="me">My creator profile</TabsTrigger><TabsTrigger value="playlists">My playlists</TabsTrigger></TabsList>
        <TabsContent value="feed">
          <div className="mb-3 flex justify-end"><Select value={sort} onChange={(e) => setSort(e.target.value)} className="w-auto" aria-label="Sort"><option value="recent">Most recent</option><option value="popular">Most liked</option></Select></div>
          <Loadable state={feed}>
            {(d) => d.items.length === 0 ? <EmptyState icon="Video" title="Nothing published yet" description="Public productions will appear here." /> : (
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {d.items.map((p) => (
                  <li key={p.id} className="rounded-2xl border bg-card/70 p-5">
                    <Link to={`/community/p/${p.id}`} className="font-semibold hover:underline">{p.title}</Link>
                    <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{p.logline}</p>
                    <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground"><Link to={`/community/c/${p.handle}`} className="text-primary">@{p.handle}</Link><span>{p.format}</span><span>{p.genre}</span><span>♥ {p.likes}</span><span>{p.views} views</span><Badge variant="outline">AI-generated</Badge></div>
                  </li>
                ))}
              </ul>
            )}
          </Loadable>
        </TabsContent>
        <TabsContent value="me"><MyProfile /></TabsContent>
        <TabsContent value="playlists"><Playlists /></TabsContent>
      </Tabs>
    </div>
  );
}

function MyProfile() {
  const state = useLoad<{ profile: { handle: string; bio: string; visibility: string } | null }>('/community/me');
  const [f, setF] = useState<{ handle: string; bio: string; visibility: string } | null>(null);
  const cur = f ?? state.data?.profile ?? { handle: '', bio: '', visibility: 'public' };
  return (
    <Section title="Creator profile" description="Joining requires accepting the community guidelines under Consents & legal. Leaving makes your published films private again.">
      <form className="max-w-lg space-y-3" onSubmit={async (e) => { e.preventDefault(); await act(() => api('/community/me', { method: 'PUT', json: cur }), 'Profile saved'); state.reload(); }}>
        <Field label="Handle"><Input value={cur.handle} onChange={(e) => setF({ ...cur, handle: e.target.value.toLowerCase() })} required pattern="[a-z0-9_]{3,30}" /></Field>
        <Field label="Bio"><Textarea rows={3} value={cur.bio} onChange={(e) => setF({ ...cur, bio: e.target.value })} maxLength={500} /></Field>
        <Field label="Visibility"><Select value={cur.visibility} onChange={(e) => setF({ ...cur, visibility: e.target.value })}><option value="public">Public</option><option value="hidden">Hidden</option></Select></Field>
        <div className="flex gap-2"><Button type="submit">Save profile</Button>{state.data?.profile && <Button type="button" variant="outline" onClick={async () => { const r = await act(() => api<{ note: string }>('/community/me', { method: 'DELETE' })); if (r) toast.info(r.note); state.reload(); }}>Leave community</Button>}</div>
      </form>
    </Section>
  );
}

function Playlists() {
  const state = useLoad<{ playlists: { id: string; title: string; visibility: string; items: string[] }[] }>('/community/playlists');
  const [title, setTitle] = useState('');
  return (
    <Section title="Playlists">
      <form className="mb-4 flex gap-2" onSubmit={async (e) => { e.preventDefault(); await act(() => api('/community/playlists', { json: { title } }), 'Playlist created'); setTitle(''); state.reload(); }}><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New playlist" className="max-w-xs" required aria-label="Playlist title" /><Button type="submit">Create</Button></form>
      <ul className="divide-y text-sm">{state.data?.playlists.map((p) => <li key={p.id} className="flex items-center gap-2 py-2"><b>{p.title}</b><span className="text-muted-foreground">{p.items.length} item(s) · {p.visibility}</span><Button size="sm" variant="ghost" className="ml-auto" onClick={async () => { await act(() => api(`/community/playlists/${p.id}`, { method: 'DELETE' }), 'Deleted'); state.reload(); }}>Delete</Button></li>)}</ul>
    </Section>
  );
}

export function PublicProjectPage() {
  const { id = '' } = useParams();
  const state = useLoad<{ project: { id: string; title: string; logline: string; format: string; genre: string; handle: string }; episodes: { number: number; title: string; synopsis: string }[]; likes: number; liked: boolean; comments: { id: string; body: string; handle: string | null; created_at: number }[]; renderId: string | null; aiDisclosure: string }>(`/community/projects/${id}`);
  const playlists = useLoad<{ playlists: { id: string; title: string; items: string[] }[] }>('/community/playlists');
  const [text, setText] = useState('');
  return (
    <Loadable state={state}>
      {(d) => (
        <div className="space-y-5">
          <PageHeader title={d.project.title} description={d.project.logline} icon="Video" />
          <p className="text-sm">By <Link className="text-primary" to={`/community/c/${d.project.handle}`}>@{d.project.handle}</Link> · {d.project.format} · {d.project.genre} <Badge variant="warning" className="ml-2">{d.aiDisclosure}</Badge></p>
          {d.renderId ? <video src={`/api/community/projects/${d.project.id}/media`} controls preload="metadata" className="w-full max-w-4xl rounded-xl bg-black" aria-label={`${d.project.title} video`} /> : <p className="text-sm text-muted-foreground">The creator has not attached a video yet.</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant={d.liked ? 'default' : 'outline'} onClick={async () => { await act(() => api(`/community/projects/${id}/like`, { json: { like: !d.liked } })); state.reload(); }}><Heart /> {d.likes}</Button>
            {playlists.data?.playlists.map((p) => <Button key={p.id} variant="ghost" size="sm" onClick={async () => { await act(() => api(`/community/playlists/${p.id}`, { method: 'PUT', json: { items: [...new Set([...p.items, id])] } }), `Added to ${p.title}`); playlists.reload(); }}><ListPlus /> {p.title}</Button>)}
            <Link to="/legal" className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground"><Flag className="h-3 w-3" /> Report (ID {d.project.id})</Link>
          </div>
          {d.episodes.length > 1 && <Section title="Episodes"><ol className="space-y-1 text-sm">{d.episodes.map((e) => <li key={e.number}><b>{e.number}.</b> {e.title} <span className="text-muted-foreground">{e.synopsis}</span></li>)}</ol></Section>}
          <Section title="Comments">
            <form className="mb-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); await act(() => api(`/community/projects/${id}/comments`, { json: { body: text } })); setText(''); state.reload(); }}><Input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder="Say something kind and useful" aria-label="Comment" /><Button type="submit" disabled={!text.trim()}>Post</Button></form>
            <ul className="divide-y text-sm">{d.comments.map((c) => <li key={c.id} className="py-2"><b>@{c.handle ?? 'member'}</b> <span className="text-xs text-muted-foreground">{fmtDate(c.created_at, true)} · ID {c.id}</span><p>{c.body}</p></li>)}</ul>
          </Section>
        </div>
      )}
    </Loadable>
  );
}

export function CreatorPage() {
  const { handle = '' } = useParams();
  const state = useLoad<{ creator: { handle: string; bio: string }; projects: { id: string; title: string; logline: string; format: string }[]; followers: number; following: boolean; playlists: { id: string; title: string; items: string[] }[] }>(`/community/creators/${handle}`);
  return (
    <Loadable state={state}>
      {(d) => (
        <div className="space-y-5">
          <PageHeader title={`@${d.creator.handle}`} description={d.creator.bio} icon="Users" actions={<Button variant={d.following ? 'outline' : 'default'} onClick={async () => { await act(() => api(`/community/creators/${handle}/follow`, { json: { follow: !d.following } })); state.reload(); }}>{d.following ? <><UserMinus /> Unfollow</> : <><UserPlus /> Follow</>} ({d.followers})</Button>} />
          <Section title="Productions"><ul className="grid gap-3 sm:grid-cols-2">{d.projects.map((p) => <li key={p.id} className="rounded-xl border p-4"><Link to={`/community/p/${p.id}`} className="font-semibold hover:underline">{p.title}</Link><p className="text-sm text-muted-foreground">{p.logline}</p></li>)}</ul></Section>
          {d.playlists.length > 0 && <Section title="Playlists"><ul className="text-sm">{d.playlists.map((p) => <li key={p.id}>{p.title} ({p.items.length})</li>)}</ul></Section>}
        </div>
      )}
    </Loadable>
  );
}
