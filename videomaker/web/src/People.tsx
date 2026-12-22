import { useState, type FormEvent } from 'react';
import { ago, api, usePoll, type Me } from './api.ts';
import { Link, signOut } from './main.tsx';

type Props = { me: Me; reload: () => Promise<void> };
function useForm(path: string, extra: Record<string, unknown> = {}, to = '/') {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('POST', path, { ...Object.fromEntries(new FormData(e.currentTarget)), ...extra }); location.href = to; }
    catch (x) { setError((x as Error).message); setBusy(false); }
  };
  return { error, busy, submit };
}
const Fields = ({ fresh }: { fresh: boolean }) => <>
  <label className="field" htmlFor="email">Email<input id="email" name="email" type="email" autoComplete="email" required /></label>
  <label className="field" htmlFor="password">Password{fresh && ' (at least 10 characters)'}<input id="password" name="password" type="password" autoComplete={fresh ? 'new-password' : 'current-password'} minLength={fresh ? 10 : undefined} required /></label>
</>;

export function Join({ start, me }: Props & { start: 'login' | 'join' }) {
  const join = start === 'join', f = useForm(join ? '/auth/register' : '/auth/login');
  return (
    <main className="narrow">
      <h1>{join ? 'Create your free account' : 'Sign in'}</h1>
      <p>{join ? me.user?.guest ? `Your videos stay with you, and you get ${me.site.starterCredits - me.site.guestCredits} more credits.` : `You start with ${me.site.starterCredits} credits. No payment card.` : 'Welcome back.'}</p>
      <form onSubmit={f.submit}><Fields fresh={join} />{f.error && <p className="error" role="alert">{f.error}</p>}<button className="btn" disabled={f.busy}>{join ? 'Create account' : 'Sign in'}</button></form>
      <p>{join ? <>Already have an account? <Link to="/login">Sign in</Link></> : me.site.signupsOpen && <>New here? <Link to="/join">Create an account</Link></>}</p>
    </main>
  );
}

export function Setup({ me }: Props) {
  const [code] = useState(() => location.hash.slice(1)), f = useForm('/auth/setup', code ? { code } : {}, '/admin');
  if (!me.site.needsSetup) return <main className="narrow"><h1>This site already has an owner</h1><Link to="/login">Sign in</Link></main>;
  return (
    <main className="narrow">
      <h1>Make the owner account</h1><p>This account runs the site: it sets the limits, sees all the videos and manages people.</p>
      <form onSubmit={f.submit}>{!code && <label className="field" htmlFor="code">Setup code from the installer<input id="code" name="code" required /></label>}<Fields fresh />{f.error && <p className="error" role="alert">{f.error}</p>}<button className="btn" disabled={f.busy}>Create owner account</button></form>
    </main>
  );
}

export function Account({ me }: Props) {
  const u = me.user!, { data } = usePoll<{ entries: { id: number; delta: number; reason: string; at: number; title: string | null }[] }>('/ledger', 0), [error, setError] = useState('');
  const remove = async () => {
    if (!confirm('Delete your account and all your videos? This cannot be undone.')) return;
    try { await api('DELETE', '/account'); location.href = '/'; } catch (e) { setError((e as Error).message); }
  };
  return (
    <main className="narrow">
      <h1>{u.guest ? 'Guest' : u.name}</h1>
      <p>{u.guest ? <>Your videos are tied to this browser. <Link to="/join">Create an account</Link> to keep them.</> : u.email}</p>
      <p className="big"><b>{u.credits}</b> credits left</p>
      <p>A video costs 1 credit for every 5 seconds, and half as much again in 1080p. A video that fails or is cancelled costs nothing. Credits are this site’s own allowance and have no money value.</p>
      <h2>Credit history</h2>
      <table><tbody>{data?.entries.map((e) => <tr key={e.id}><td>{e.reason}{e.title && <small>{e.title}</small>}</td><td>{ago(e.at)}</td><td className="num">{e.delta > 0 ? '+' : ''}{e.delta}</td></tr>)}</tbody></table>
      <div className="acts"><button className="btn plain" onClick={() => void signOut()}>Sign out</button>{u.role !== 'admin' && <button className="btn plain" onClick={() => void remove()}>Delete account</button>}</div>
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}
