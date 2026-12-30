import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ASPECTS, MAX_PROMPT, STYLES, VOICES, price, readPrompt, type Options } from '../server/shared.ts';
import { api, go, mb, setCsrf, span, usePoll, type Job, type Me } from './api.ts';
import { Link } from './main.tsx';

type Props = { me: Me; reload: () => Promise<void> };
const IDEAS = [
  'A small red fox finds a lantern that shows the way home to anyone who is lost',
  'A 15-second advert for a bakery: a baker surprises a sad little girl with a rainbow cake',
  'Three surprising facts about why the sea is salty',
];
const working = (j: Job) => j.status === 'queued' || j.status === 'running';

/** The one box of the website. With `change` it asks for a new version of that video, in the same chat. */
function Composer({ me, reload, change, start = '', busy: waiting = false, onSent }: Props & { change?: { id: string; options: Options }; start?: string; busy?: boolean; onSent: (j: Job) => void }) {
  const [text, setText] = useState(start), [busy, setBusy] = useState(false), [error, setError] = useState(''), key = useRef(''), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (start) { setText(start); box.current?.focus(); } }, [start]);
  useEffect(() => { const e = box.current; if (e) { e.style.height = 'auto'; e.style.height = `${Math.min(e.scrollHeight, 260)}px`; } }, [text]);
  const o = readPrompt(text, me.site.maxSeconds, me.site.allow1080p, change?.options), cost = price(o.seconds, o.resolution), credits = me.user?.credits ?? me.site.guestCredits;
  const empty = text.trim().length < (change ? 3 : 8), short = credits < cost, off = busy || waiting || empty || short || me.site.paused;

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (off) return;
    setBusy(true); setError('');
    // The same key is sent again if the first answer got lost, so one press can never make two videos.
    key.current ||= crypto.randomUUID();
    try {
      if (!me.user) { await api('POST', '/auth/guest'); const m = await api<Me>('GET', '/me'); setCsrf(m.csrf); }
      const { job } = await api<{ job: Job }>('POST', '/jobs', { prompt: text, requestKey: key.current, change: change?.id });
      key.current = ''; setText('');
      await reload(); onSent(job);
    } catch (x) { setError((x as Error).message); key.current = ''; void reload(); } finally { setBusy(false); }
  }
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); } };
  return (
    <form className="composer" onSubmit={(e) => void send(e)}>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="box">
        <label className="hide" htmlFor="text">{change ? 'What should change' : 'Your video'}</label>
        <textarea id="text" ref={box} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={enter} maxLength={change ? 1500 : MAX_PROMPT} rows={change ? 1 : 3} autoFocus={!change}
          placeholder={waiting ? 'Making your video…' : change ? 'Ask for a change, or say what to add' : 'Describe the video you want'} disabled={waiting} />
        <div className="go">
          <span className={short && !empty ? 'bad' : ''}>{waiting ? '' : empty ? `${credits} credits left` : `${span(o.seconds)}, ${ASPECTS[o.aspect].toLowerCase()}. Uses ${cost} of ${credits} credits`}</span>
          <button className="send" disabled={off} aria-label={change ? 'Send the change' : 'Create the video'}><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg></button>
        </div>
      </div>
    </form>
  );
}

function Past({ now }: { now?: string }) {
  const { data } = usePoll<{ jobs: Job[] }>('/jobs', 15000), seen = new Set<string>();
  const chats = (data?.jobs ?? []).filter((j) => !seen.has(j.thread) && seen.add(j.thread));
  return (
    <aside className="past">
      <Link to="/" className="btn small">New video</Link>
      <nav aria-label="Earlier videos">{chats.slice(0, 30).map((j) => <Link key={j.thread} to={`/video/${j.id}`} className={j.thread === now ? 'here' : ''}>{j.title}</Link>)}</nav>
    </aside>
  );
}

export function Home(p: Props) {
  const [idea, setIdea] = useState('');
  return (
    <div className={p.me.user ? 'chat' : 'chat alone'}>
      {p.me.user && <Past />}
      <main className="home">
        <h1>What video shall we make?</h1>
        <p className="lead">Type it once, in your own words. The AI writes the story, picks the cast, writes the screenplay and gives you the finished video.</p>
        <Composer {...p} start={idea} onSent={(j) => go(`/video/${j.id}`)} />
        <div className="ideas">{IDEAS.map((i) => <button type="button" key={i} onClick={() => setIdea(i)}>{i}</button>)}</div>
        <figure><video src="/sample.mp4" poster="/sample.jpg" controls playsInline preload="none" /><figcaption>Made here from one sentence: “A small red fox finds a lantern that shows the way home to anyone who is lost”.</figcaption></figure>
      </main>
    </div>
  );
}

type Data = { job: Job; thread: Job[]; ahead: number; server: { online: boolean; ready: boolean } };
export function Chat({ id, me, reload }: Props & { id: string }) {
  const [live, setLive] = useState(true), [error, setError] = useState(''), end = useRef<HTMLDivElement>(null);
  const { data, error: missing, reload: again } = usePoll<Data>(`/jobs/${id}`, live ? 3000 : 0);
  const thread = data?.thread ?? [], last = thread.at(-1), busy = thread.some(working), mine = !!last && !!me.user;
  useEffect(() => { if (data) { setLive(busy); if (!busy) void reload(); } }, [busy, !data]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [thread.length, last?.status, !last?.plan]);
  if (!data || !last) return <main className="narrow"><p>{missing || 'Loading'}</p>{missing && <Link to="/">Make a video</Link>}</main>;
  const act = async (f: () => Promise<unknown>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); } };
  const cancel = (j: Job) => act(async () => { await api('POST', `/jobs/${j.id}/cancel`); await again(); });
  const remove = (j: Job) => act(async () => {
    if (!confirm('Delete this video from the website?')) return;
    await api('DELETE', `/jobs/${j.id}`);
    const left = thread.filter((x) => x.id !== j.id).at(-1);
    if (!left) go('/'); else if (j.id === id) go(`/video/${left.id}`); else await again();
  });
  return (
    <div className="chat">
      <Past now={last.thread} />
      <main className="talk">
        <h1 className="hide">{last.title}</h1>
        {thread.map((j) => <Turn key={j.id} j={j} data={data} me={me} cancel={() => void cancel(j)} remove={() => void remove(j)} />)}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dock">{mine && <Composer me={me} reload={reload} change={{ id: last.id, options: last.options }} busy={busy} onSent={(j) => go(`/video/${j.id}`)} />}</div>
        <div ref={end} />
      </main>
    </div>
  );
}

function Turn({ j, data, me, cancel, remove }: { j: Job; data: Data; me: Me; cancel: () => void; remove: () => void }) {
  const p = j.plan, shape = j.options.aspect.replace(':', '/');
  const waiting = !data.server.ready ? 'AI generation server is currently offline. Please try again later. Your video keeps its place and starts when the computer is back.'
    : data.ahead ? `Your video is in the queue. ${data.ahead} ${data.ahead === 1 ? 'video is' : 'videos are'} ahead of it.` : 'Your video is next.';
  return (
    <section className="turn">
      <p className="mine">{j.prompt}</p>
      <div className="answer">
        {p && <><h2>{p.title}</h2><p>{p.story}</p>
          <details><summary>Cast and screenplay</summary>
            {p.characters.length > 0 && <ul>{p.characters.map((c) => <li key={c.name}><b>{c.name}</b><small>{c.look}</small></li>)}</ul>}
            <ol>{p.scenes.map((s, i) => <li key={i}>{s.narration}<small>{s.picture} {s.motion}</small></li>)}</ol>
            <p className="quiet">{STYLES[p.style]}. Voice: {VOICES[p.voice]}.</p>
          </details></>}
        {j.status === 'queued' && <p role="status" className="doing">{waiting}</p>}
        {j.status === 'running' && <div className="doing"><p role="status">{j.message}</p><div className="bar" role="progressbar" aria-valuenow={j.progress} aria-valuemin={0} aria-valuemax={100} aria-label="Progress"><i style={{ width: `${j.progress}%` }} /></div></div>}
        {j.video && <video className="made" style={{ aspectRatio: shape }} src={`/api/jobs/${j.id}/video`} poster={`/api/jobs/${j.id}/poster`} controls playsInline />}
        {j.status === 'failed' && <p className="error" role="alert">{j.error}</p>}
        {j.status === 'cancelled' && <p>You cancelled this video.</p>}
        {j.refunded && <p>Your {j.cost} credits were given back.</p>}
        {j.expired && <p>This video was removed from the website to free space. The owner still has a copy on the AI computer.</p>}
        {j.result && <p className="quiet">{span(j.result.seconds)}, {j.result.width} × {j.result.height}{j.size > 0 && `, ${mb(j.size)}`}. {j.result.method}. Made in {span(j.result.madeIn)}.{j.video && j.expiresAt && ` Stored here until ${new Date(j.expiresAt).toLocaleDateString()}.`}{me.user?.role === 'admin' && ` Job ${j.id}.`}</p>}
        <div className="acts">
          {j.video && <a className="btn small" href={`/api/jobs/${j.id}/video?download=1`} download>Download</a>}
          {working(j) ? <button className="btn small plain" onClick={cancel}>Cancel</button> : <button className="btn small plain" onClick={remove}>Delete</button>}
        </div>
      </div>
    </section>
  );
}
