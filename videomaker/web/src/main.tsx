import '@fontsource-variable/figtree';
import './style.css';
import { StrictMode, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api, go, setCsrf, usePoll, type Me } from './api.ts';
import { Admin } from './Admin.tsx';
import { Create } from './Create.tsx';
import { Account, Join, Setup } from './People.tsx';
import { Mine, Watch } from './Videos.tsx';

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const click = (e: MouseEvent) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); go(to); } };
  return <a href={to} onClick={click} className={className} aria-current={location.pathname === to ? 'page' : undefined}>{children}</a>;
}

function App() {
  const [path, setPath] = useState(location.pathname);
  const { data: me, error, reload } = usePoll<Me>('/me', 20000);
  useEffect(() => { const f = () => setPath(location.pathname); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  if (me) setCsrf(me.csrf);
  useEffect(() => { if (me) document.title = me.site.name; }, [me?.site.name]);
  if (!me) return <main className="wait">{error || 'Loading'}</main>;
  const u = me.user, props = { me, reload };
  const page = path.startsWith('/video/') && u ? <Watch key={path} id={path.slice(7)} {...props} />
    : path === '/videos' && u ? <Mine {...props} /> : path === '/account' && u ? <Account {...props} />
      : path === '/admin' && u?.role === 'admin' ? <Admin {...props} /> : path === '/setup' ? <Setup {...props} />
        : path === '/' ? <Create {...props} /> : u && !['/login', '/join'].includes(path) ? <main className="narrow"><h1>Page not found</h1><Link to="/">Make a video</Link></main>
          : <Join key={path} start={path === '/join' ? 'join' : 'login'} {...props} />;
  return (
    <>
      <header>
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width={30} height={30} />{me.site.name}</Link>
        <nav>
          {u && <Link to="/videos">My videos</Link>}
          {u?.role === 'admin' && <Link to="/admin">Admin</Link>}
          {u ? <Link to="/account" className="credits"><b>{u.credits}</b> credits</Link> : <Link to="/login">Sign in</Link>}
          {(!u || u.guest) && me.site.signupsOpen && <Link to="/join" className="btn small">Sign up free</Link>}
        </nav>
      </header>
      {me.site.needsSetup && path !== '/setup' && <p className="notice">This site has no owner yet. The installer on the AI computer shows the link that makes the owner account.</p>}
      {me.site.paused ? <p className="notice">{me.site.pauseNote || 'New videos are paused at the moment.'}</p>
        : !me.server.online ? <p className="notice" role="status">AI generation server is currently offline. Please try again later. You can also press Generate now: your video waits in the queue and starts when the computer is back.</p>
          : !me.server.ready ? <p className="notice" role="status">The AI computer is online but still being set up. New videos will wait in the queue.</p> : null}
      {page}
      <footer>Pictures and voices are made by AI, on the owner’s own computer. Check facts before you publish, and do not use characters or brands you have no right to use.</footer>
    </>
  );
}

export const signOut = async () => { await api('POST', '/auth/logout'); location.href = '/'; };
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
