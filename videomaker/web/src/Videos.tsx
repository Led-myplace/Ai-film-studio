import { useEffect, useState } from 'react';
import { STYLES, VOICES } from '../server/shared.ts';
import { ago, api, go, mb, span, usePoll, type Job, type Me } from './api.ts';
import { Link } from './main.tsx';

const STEPS = [['script', 'Script'], ['voice', 'Voice'], ['pictures', 'Pictures'], ['motion', 'Movement'], ['sound', 'Sound'], ['film', 'Film'], ['upload', 'Delivery']] as const;
type Props = { me: Me; reload: () => Promise<void> };
export const STATUS = { queued: 'In the queue', running: 'Being made', done: 'Ready', failed: 'Failed', cancelled: 'Cancelled' };

export function Watch({ id, me, reload }: Props & { id: string }) {
  const [live, setLive] = useState(true), [error, setError] = useState('');
  const { data, error: missing, reload: again } = usePoll<{ job: Job; ahead: number; server: { online: boolean; ready: boolean; motion: boolean } }>(`/jobs/${id}`, live ? 3000 : 0);
  const j = data?.job;
  useEffect(() => { if (j && j.status !== 'queued' && j.status !== 'running') { setLive(false); void reload(); } }, [j?.status]);
  if (!j) return <main className="narrow"><p>{missing || 'Loading'}</p>{missing && <Link to="/videos">My videos</Link>}</main>;
  const act = async (f: () => Promise<unknown>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); } };
  const cancel = () => act(async () => { await api('POST', `/jobs/${id}/cancel`); await again(); });
  const remove = () => act(async () => { if (confirm('Delete this video from the website?')) { await api('DELETE', `/jobs/${id}`); go('/videos'); } });
  const reuse = () => {
    try { localStorage.setItem('draft', JSON.stringify({ mode: j.mode, [j.mode]: j.prompt, o: j.options })); } catch { /* private window */ }
    go('/');
  };
  const steps = STEPS.filter(([k]) => k !== 'motion' || (data.server.motion && j.options.motion !== 'camera'));
  const at = steps.findIndex(([k]) => k === j.stage), shape = j.options.aspect.replace(':', '/');
  return (
    <main className="watch">
      <div className={`screen ${j.options.aspect === '16:9' ? 'wide' : ''}`} style={{ aspectRatio: shape }}>
        {j.video ? <video src={`/api/jobs/${id}/video`} poster={`/api/jobs/${id}/poster`} controls autoPlay playsInline />
          : <div className={`making ${j.status}`}><b>{j.status === 'running' ? `${j.progress}%` : STATUS[j.status]}</b></div>}
      </div>
      <section>
        <h1>{j.title}</h1>
        {j.status === 'queued' && <p role="status">{data.server.ready ? data.ahead ? `${data.ahead} ${data.ahead === 1 ? 'video is' : 'videos are'} ahead of yours.` : 'Yours is next.' : 'AI generation server is currently offline. Please try again later. Your video keeps its place and starts when the computer is back.'}{j.message.startsWith('Trying') && ` ${j.message}`}</p>}
        {j.status === 'running' && <>
          <div className="bar" role="progressbar" aria-valuenow={j.progress} aria-valuemin={0} aria-valuemax={100} aria-label="Progress"><i style={{ width: `${j.progress}%` }} /></div>
          <p role="status">{j.message}</p>
          <ol className="steps">{steps.map(([k, v], i) => <li key={k} className={i < at ? 'past' : i === at ? 'now' : ''}>{v}</li>)}</ol>
        </>}
        {j.status === 'failed' && <p className="error" role="alert">{j.error}</p>}
        {j.refunded && <p>Your {j.cost} credits were given back.</p>}
        {j.expired && <p>This video was removed from the website to free space. The owner still has a copy on the AI computer.</p>}
        {j.result && <p>{span(j.result.seconds)}, {j.result.width} × {j.result.height}{j.size > 0 && `, ${mb(j.size)}`}. {j.result.method}. Made in {span(j.result.madeIn)}.{j.video && j.expiresAt && ` Stored here until ${new Date(j.expiresAt).toLocaleDateString()}.`}</p>}
        <div className="acts">
          {j.video && <a className="btn" href={`/api/jobs/${id}/video?download=1`} download>Download MP4</a>}
          {(j.status === 'queued' || j.status === 'running') ? <button className="btn plain" onClick={cancel}>Cancel</button> : <><button className="btn plain" onClick={reuse}>Change and make again</button><button className="btn plain" onClick={remove}>Delete</button></>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {j.result ? <><h2>Script</h2><ol className="script">{j.result.scenes.map((s, i) => <li key={i}>{s.narration}<small>{s.picture}</small></li>)}</ol></>
          : <><h2>{j.mode === 'prompt' ? 'Your idea' : 'Your script'}</h2><p className="prompt">{j.prompt}</p></>}
        <p className="quiet">{STYLES[j.options.style]}. Voice: {VOICES[j.options.voice]}.{j.result && ` Pictures by ${j.result.models.pictures}.`}{me.user?.role === 'admin' && ` Job ${j.id}.`}</p>
      </section>
    </main>
  );
}

export function Mine(_: Props) {
  const { data, error } = usePoll<{ jobs: Job[] }>('/jobs', 8000);
  return (
    <main>
      <h1>My videos</h1>
      {error && <p className="error">{error}</p>}
      {data && !data.jobs.length && <p>Your videos will appear here. <Link to="/">Make the first one</Link></p>}
      <ul className="grid">{data?.jobs.map((j) => <li key={j.id}><Link to={`/video/${j.id}`}>
        <span className="thumb">{j.video ? <img src={`/api/jobs/${j.id}/poster`} alt="" loading="lazy" /> : <em>{j.status === 'running' ? `${j.progress}%` : j.expired ? 'Removed' : STATUS[j.status]}</em>}</span>
        <b>{j.title}</b><small>{STATUS[j.status]}, {ago(j.createdAt)}</small></Link></li>)}</ul>
    </main>
  );
}
