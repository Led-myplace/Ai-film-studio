import { useState, type FormEvent } from 'react';
import type { Settings } from '../server/shared.ts';
import { ago, api, mb, usePoll, type Job, type Me } from './api.ts';
import { Link } from './main.tsx';
import { STATUS } from './Videos.tsx';

interface Gpu { name: string; vramGb: number; usedGb: number; load: number | null }
interface Overview {
  jobs: Partial<Record<Job['status'], number>>; users: { registered: number; guests: number; active: number }; storage: { bytes: number; files: number; kind: string }; creditsSpent: number; settings: Settings;
  server: { online: boolean; workers: { id: string; name: string; lastSeen: number; online: boolean; info: { ready?: boolean; missing?: string[]; gpu?: Gpu | null; ramGb?: number; ramFreeGb?: number; diskFreeGb?: number; pictures?: string; motion?: boolean; os?: string; busy?: boolean } }[] };
}
interface Person { id: string; email: string | null; name: string; role: string; guest: number; credits: number; blocked: number; lastSeen: number; videos: number }
const LABELS: [keyof Settings, string][] = [
  ['siteName', 'Name of the site'], ['pauseNote', 'Message while paused'], ['starterCredits', 'Credits for a new account'], ['guestCredits', 'Credits for a guest'], ['maxSeconds', 'Longest video, in seconds'],
  ['maxActivePerUser', 'Videos at once, per person'], ['maxPerDay', 'Videos a day, per person'], ['keepDays', 'Days a video stays on the site'], ['storageMb', 'Storage budget, in MB'],
  ['signupsOpen', 'New people can sign up'], ['guestsOpen', 'Guests can try it'], ['allow1080p', 'Offer 1080p'],
];

const ZIP = 'https://github.com/Led-myplace/Ai-film-studio/archive/refs/heads/main.zip';
function ConnectPc({ again }: { again: boolean }) {
  const [code, setCode] = useState(''), [error, setError] = useState(''), [copied, setCopied] = useState(false);
  const make = async () => {
    if (again && !confirm('Make a new code? The computer that is connected now stops working until you give it the new code.')) return;
    try { setCode((await api<{ code: string }>('POST', '/admin/pc-code')).code); setError(''); setCopied(false); } catch (e) { setError((e as Error).message); }
  };
  return (
    <details className="connect" open={!again || !!code}>
      <summary>{again ? 'Connect another computer' : 'Connect your computer, so that it makes the videos'}</summary>
      <ol>
        <li>On the Windows PC with the graphics card, <a href={ZIP}>download the program</a> and unzip it to a folder that you will keep.</li>
        <li>Open the folder <b>videomaker</b> and double-click <b>install.bat</b>.</li>
        <li>When it asks for the connection code, paste this one. Keep it private: whoever has it can act as your computer.</li>
      </ol>
      {code ? <p className="code"><input readOnly value={code} aria-label="Connection code" onFocus={(e) => e.target.select()} /><button className="btn small" onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button></p>
        : <button className="btn" onClick={() => void make()}>Make a connection code</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </details>
  );
}

export function Admin({ reload }: { me: Me; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<'videos' | 'people' | 'settings' | 'log'>('videos'), [q, setQ] = useState(''), [msg, setMsg] = useState('');
  const o = usePoll<Overview>('/admin/overview', 10000), jobs = usePoll<{ jobs: Job[] }>(tab === 'videos' ? '/admin/jobs' : null, 10000);
  const people = usePoll<{ users: Person[] }>(tab === 'people' ? `/admin/users?q=${encodeURIComponent(q)}` : null, 0), logs = usePoll<{ logs: { id: number; job_id: string | null; level: string; message: string; created_at: number }[] }>(tab === 'log' ? '/admin/logs' : null, 10000);
  const d = o.data;
  if (!d) return <main><p>{o.error || 'Loading'}</p></main>;
  const act = async (f: () => Promise<unknown>, done: string) => { try { await f(); setMsg(done); await Promise.all([o.reload(), people.reload(), reload()]); } catch (e) { setMsg((e as Error).message); } };
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    const out = Object.fromEntries(LABELS.map(([k]) => [k, typeof d.settings[k] === 'boolean' ? f.has(k) : typeof d.settings[k] === 'number' ? Number(f.get(k)) : f.get(k)]));
    void act(() => api('PUT', '/admin/settings', out), 'Settings saved');
  };
  const waiting = (d.jobs.queued ?? 0) + (d.jobs.running ?? 0);
  return (
    <main>
      <div className="head"><h1>Admin</h1><button className={d.settings.paused ? 'btn' : 'btn plain'} onClick={() => void act(() => api('PUT', '/admin/settings', { paused: !d.settings.paused }), d.settings.paused ? 'New videos are open again' : 'New videos are paused')}>{d.settings.paused ? 'Open for new videos' : 'Pause new videos'}</button></div>
      {msg && <p role="status">{msg}</p>}
      {!d.server.workers.length && <p className="server off"><b>No AI computer has connected yet.</b> Until one does, videos that people order wait in the queue.</p>}
      {d.server.workers.map((w) => <div key={w.id} className={`server ${w.online ? '' : 'off'}`}><b>{w.name}: {w.online ? w.info.missing?.length ? `online, but missing ${w.info.missing.join(', ')}` : w.info.busy ? 'online, making a video' : 'online and ready' : `offline, last seen ${ago(w.lastSeen)}`}</b>
        <span>{w.info.gpu ? `${w.info.gpu.name}, ${w.info.gpu.usedGb} of ${w.info.gpu.vramGb} GB used${w.info.gpu.load === null ? '' : `, ${w.info.gpu.load}% busy`}` : 'No graphics card'}</span><span>{w.info.ramFreeGb} of {w.info.ramGb} GB memory free</span><span>{w.info.diskFreeGb} GB disk free</span><span>{w.info.pictures === 'quality' ? 'High-quality pictures' : 'Basic pictures'}</span><span>{w.info.motion ? 'Characters move' : 'Camera movement only'}</span></div>)}
      <ConnectPc again={d.server.workers.length > 0} />
      <dl className="stats">{([['Finished', d.jobs.done ?? 0], ['Waiting', waiting], ['Failed', d.jobs.failed ?? 0], ['Accounts', d.users.registered ?? 0], ['Guests', d.users.guests ?? 0], ['Active this week', d.users.active ?? 0], ['Credits used', d.creditsSpent], [`Stored in ${d.storage.kind}`, `${mb(d.storage.bytes)} of ${d.settings.storageMb}`]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <div className="tabs" role="tablist">{(['videos', 'people', 'settings', 'log'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{{ videos: 'Videos', people: 'People', settings: 'Settings', log: 'Log' }[t]}</button>)}</div>
      {tab === 'videos' && <div className="scroll"><table><tbody>{jobs.data?.jobs.map((j) => <tr key={j.id}><td><Link to={`/video/${j.id}`}>{j.title}</Link><small>{j.error ?? j.message}</small></td><td>{j.who}</td><td>{STATUS[j.status]}{j.status === 'running' && ` ${j.progress}%`}</td><td>{ago(j.createdAt)}</td></tr>)}</tbody></table></div>}
      {tab === 'people' && <><label className="field" htmlFor="q">Find a person<input id="q" value={q} onChange={(e) => setQ(e.target.value)} /></label><div className="scroll"><table><tbody>{people.data?.users.map((u) => <tr key={u.id}><td>{u.email ?? 'Guest'}<small>{u.videos} videos, seen {ago(u.lastSeen)}</small></td>
        <td><form className="inline" onSubmit={(e) => { e.preventDefault(); const n = Number(new FormData(e.currentTarget).get('credits')); void act(() => api('PATCH', `/admin/users/${u.id}`, { credits: n }), 'Credits changed'); }}><input name="credits" type="number" min={0} defaultValue={u.credits} aria-label={`Credits for ${u.email ?? 'guest'}`} /><button className="btn small plain">Set credits</button></form></td>
        <td>{u.role === 'admin' ? 'Owner' : <button className="btn small plain" onClick={() => void act(() => api('PATCH', `/admin/users/${u.id}`, { blocked: !u.blocked }), u.blocked ? 'Unblocked' : 'Blocked')}>{u.blocked ? 'Unblock' : 'Block'}</button>}</td></tr>)}</tbody></table></div></>}
      {tab === 'settings' && <form className="settings" onSubmit={save}>{LABELS.map(([k, label]) => typeof d.settings[k] === 'boolean'
        ? <label key={k} className="check"><input type="checkbox" name={k} defaultChecked={d.settings[k] as boolean} />{label}</label>
        : <label key={k} className="field" htmlFor={k}>{label}<input id={k} name={k} type={typeof d.settings[k] === 'number' ? 'number' : 'text'} min={0} defaultValue={d.settings[k] as string} /></label>)}<button className="btn">Save settings</button></form>}
      {tab === 'log' && <div className="scroll"><table><tbody>{logs.data?.logs.map((l) => <tr key={l.id} className={l.level}><td>{ago(l.created_at)}</td><td>{l.job_id ? <Link to={`/video/${l.job_id}`}>{l.job_id.slice(0, 6)}</Link> : ''}</td><td className="pre">{l.message}</td></tr>)}</tbody></table></div>}
    </main>
  );
}
