import { ago, usePoll, type Job, type Me } from './api.ts';
import { Link } from './main.tsx';

type Props = { me: Me; reload: () => Promise<void> };
export const STATUS = { queued: 'In the queue', running: 'Being made', done: 'Ready', failed: 'Failed', cancelled: 'Cancelled' };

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
