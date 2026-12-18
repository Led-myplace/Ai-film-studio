import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, setCsrf, setUnauthorizedHandler } from './api';
import { normalizeLayout, type Layout } from './layout';

export interface User {
  username: string;
  displayName: string;
  title: string;
  bio: string;
  avatarUrl: string | null;
  otpEnabled: boolean;
  recoveryCodesLeft: number;
  createdAt: number;
  isAdmin: boolean;
  status: string;
}

export interface Settings {
  theme: 'dark' | 'light';
  accent: 'blue' | 'purple' | 'cyan' | 'emerald' | 'rose' | 'amber';
  fontSize: 'sm' | 'md' | 'lg' | 'xl';
  uiLanguage: 'en' | 'hi';
  highContrast: boolean;
  reduceMotion: boolean;
  captions: boolean;
  sidebarCollapsed: boolean;
  sidebarShowLabels: boolean;
  ai: {
    model: string;
    maxTokens: number;
    temperature: number;
    responseLength: 'short' | 'medium' | 'long';
    systemPrompt: string;
    memoryEnabled: boolean;
    smartRouting: boolean;
  };
}

export interface SystemInfo {
  aiConfigured: boolean;
  defaultModel: string;
  activeModel?: string | null;
  retiredModels?: { id: string; reason: string }[];
  storage: 'r2' | 'd1';
}

interface Ctx {
  status: 'loading' | 'setup' | 'login' | 'ready';
  setupCodeConfigured: boolean;
  user: User | null;
  settings: Settings | null;
  layout: Layout;
  system: SystemInfo | null;
  refresh: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateSettings: (patch: Partial<Omit<Settings, 'ai'>> & { ai?: Partial<Settings['ai']> }) => Promise<void>;
  saveLayout: (l: Layout) => Promise<void>;
  resetLayout: () => Promise<void>;
  logout: () => Promise<void>;
}

const AppContext = createContext<Ctx | null>(null);

export function applyAppearance(s: Pick<Settings, 'theme' | 'accent' | 'fontSize'> & Partial<Pick<Settings, 'uiLanguage' | 'highContrast' | 'reduceMotion'>>) {
  const html = document.documentElement;
  html.lang = s.uiLanguage ?? 'en';
  html.classList.toggle('high-contrast', Boolean(s.highContrast));
  html.classList.toggle('reduce-motion', Boolean(s.reduceMotion));
  html.classList.toggle('dark', s.theme === 'dark');
  html.dataset.accent = s.accent;
  html.dataset.font = s.fontSize;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', s.theme === 'dark' ? '#0b1020' : '#f5f7fb');
  try {
    // Only non-sensitive appearance preferences are cached locally to avoid a flash on load.
    localStorage.setItem('afs-appearance', JSON.stringify({ theme: s.theme, accent: s.accent, fontSize: s.fontSize, uiLanguage: s.uiLanguage, highContrast: s.highContrast, reduceMotion: s.reduceMotion }));
  } catch {
    /* ignore */
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Ctx['status']>('loading');
  const [setupCodeConfigured, setSetupCodeConfigured] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [layout, setLayout] = useState<Layout>(normalizeLayout(null));
  const [system, setSystem] = useState<SystemInfo | null>(null);

  const refreshUser = useCallback(async () => {
    const me = await api<{ csrf: string; user: User }>('/auth/me');
    setCsrf(me.csrf);
    setUser(me.user);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const st = await api<{ setupRequired: boolean; authenticated: boolean; setupCodeConfigured: boolean }>('/auth/status');
      setSetupCodeConfigured(st.setupCodeConfigured);
      if (st.setupRequired) return setStatus('setup');
      if (!st.authenticated) return setStatus('login');
      await refreshUser();
      const s = await api<{ settings: Settings; layout: unknown; system: SystemInfo }>('/me/settings');
      setSettings(s.settings);
      setLayout(normalizeLayout(s.layout));
      setSystem(s.system);
      applyAppearance(s.settings);
      setStatus('ready');
    } catch {
      setStatus('login');
    }
  }, [refreshUser]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setStatus('login');
    });
    refresh();
  }, [refresh]);

  const updateSettings = useCallback(
    async (patch: Partial<Omit<Settings, 'ai'>> & { ai?: Partial<Settings['ai']> }) => {
      const r = await api<{ settings: Settings }>('/me/settings', { method: 'PUT', json: patch });
      setSettings(r.settings);
      applyAppearance(r.settings);
    },
    [],
  );

  const saveLayout = useCallback(async (l: Layout) => {
    await api('/me/layout', { method: 'PUT', json: l });
    setLayout(normalizeLayout(l));
  }, []);

  const resetLayout = useCallback(async () => {
    await api('/me/layout', { method: 'DELETE' });
    setLayout(normalizeLayout(null));
  }, []);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setCsrf('');
    setUser(null);
    setStatus('login');
  }, []);

  const value = useMemo(
    () => ({ status, setupCodeConfigured, user, settings, layout, system, refresh, refreshUser, updateSettings, saveLayout, resetLayout, logout }),
    [status, setupCodeConfigured, user, settings, layout, system, refresh, refreshUser, updateSettings, saveLayout, resetLayout, logout],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp outside provider');
  return c;
}
