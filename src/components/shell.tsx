import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ChevronsLeft, ChevronsRight, LogOut, Menu, Moon, Sun, X, AlertTriangle, ExternalLink } from 'lucide-react';
import { useApp } from '@/lib/app-context';
import { Icon } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { Avatar } from './common';
import { Button } from './ui/button';

export function AppShell() {
  const { user, settings, layout, updateSettings, logout, system } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setMobileOpen(false), [loc.pathname]);
  const collapsed = settings?.sidebarCollapsed ?? false;
  const showLabels = settings?.sidebarShowLabels ?? true;

  const groups: { name: string; items: typeof layout.nav }[] = [];
  for (const item of layout.nav.filter((n) => !n.hidden)) {
    let g = groups.find((x) => x.name === item.group);
    if (!g) groups.push((g = { name: item.group, items: [] }));
    g.items.push(item);
  }

  const sidebar = (isMobile: boolean) => {
    const compact = collapsed && !isMobile;
    return (
      <div className="flex h-full flex-col">
        <div className={cn('flex items-center gap-2.5 px-4 pb-3 pt-5', compact && 'justify-center px-2')}>
          <Link to="/" className="flex items-center gap-2.5">
            <div className="gradient-bg flex h-9 w-9 shrink-0 items-center justify-center rounded-xl shadow-lg shadow-primary/30">
              <Icon name="Sparkles" className="h-5 w-5 text-white" />
            </div>
            {!compact && (
              <div className="leading-tight">
                <div className="text-sm font-bold tracking-wide">{layout.welcome.title || 'MY AI WORKSPACE'}</div>
                <div className="text-[10px] text-muted-foreground">Personal AI Hub</div>
              </div>
            )}
          </Link>
          {isMobile && (
            <Button size="icon" variant="ghost" className="ml-auto" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X /></Button>
          )}
        </div>

        <Link to="/settings?tab=profile" className={cn('mx-3 mb-2 flex items-center gap-3 rounded-xl border bg-card/60 p-2.5 transition hover:border-primary/40', compact && 'mx-2 justify-center p-1.5')} title="Edit profile">
          <Avatar url={user?.avatarUrl} name={user?.displayName} size={compact ? 34 : 38} />
          {!compact && (
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{user?.displayName}</div>
              <div className="truncate text-xs text-muted-foreground">{user?.title || 'Add your title'}</div>
            </div>
          )}
        </Link>

        <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-2" aria-label="Main navigation">
          {groups.map((g) => (
            <div key={g.name}>
              {!compact && <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">{g.name}</div>}
              <div className="space-y-0.5">
                {g.items.map((item) => {
                  const external = /^https?:\/\//.test(item.path);
                  const cls = (active: boolean) =>
                    cn(
                      'group flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                      active && 'bg-primary/12 text-foreground shadow-[inset_2px_0_0_hsl(var(--primary))] bg-primary/10',
                      compact && 'justify-center px-0',
                    );
                  const inner = (active: boolean) => (
                    <>
                      <Icon name={item.icon} className={cn('h-[18px] w-[18px] shrink-0', active && 'text-primary')} />
                      {!compact && showLabels && <span className="truncate">{item.label}</span>}
                      {!compact && external && <ExternalLink className="ml-auto h-3 w-3 opacity-50" />}
                    </>
                  );
                  return external ? (
                    <a key={item.id} href={item.path} target="_blank" rel="noopener noreferrer" className={cls(false)} title={item.label}>{inner(false)}</a>
                  ) : (
                    <NavLink key={item.id} to={item.path} end={item.path === '/'} className={({ isActive }) => cls(isActive)} title={item.label}>
                      {({ isActive }) => inner(isActive)}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className={cn('flex items-center gap-1 border-t p-3', compact && 'flex-col')}>
          <Button size="icon" variant="ghost" aria-label="Toggle theme" title="Toggle light/dark" onClick={() => updateSettings({ theme: settings?.theme === 'dark' ? 'light' : 'dark' })}>
            {settings?.theme === 'dark' ? <Sun /> : <Moon />}
          </Button>
          {!isMobile && (
            <Button size="icon" variant="ghost" aria-label="Collapse sidebar" title={compact ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => updateSettings({ sidebarCollapsed: !collapsed })}>
              {compact ? <ChevronsRight /> : <ChevronsLeft />}
            </Button>
          )}
          <Button size={compact ? 'icon' : 'sm'} variant="ghost" className={cn(!compact && 'ml-auto')} onClick={async () => { await logout(); nav('/'); }} title="Log out">
            <LogOut /> {!compact && 'Log out'}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-dvh">
      <aside className={cn('sticky top-0 hidden h-dvh shrink-0 border-r bg-sidebar/80 backdrop-blur-xl transition-[width] duration-200 lg:block', collapsed ? 'w-[76px]' : 'w-64')}>{sidebar(false)}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 border-r bg-sidebar shadow-2xl animate-in slide-in-from-left">{sidebar(true)}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/70 px-4 backdrop-blur-xl lg:hidden">
          <Button size="icon" variant="ghost" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu /></Button>
          <span className="text-sm font-bold">{layout.welcome.title}</span>
          <Link to="/settings?tab=profile" className="ml-auto"><Avatar url={user?.avatarUrl} name={user?.displayName} size={32} /></Link>
        </header>
        {system && !system.aiConfigured && (
          <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            AI is not connected: add the NVIDIA_API_KEY secret in your Cloudflare project settings and redeploy. AI buttons will show an error until then.
          </div>
        )}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
