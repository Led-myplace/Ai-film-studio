import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import '@fontsource-variable/inter';
import './index.css';
import { AppProvider, useApp } from './lib/app-context';
import { AppShell } from './components/shell';
import { LoadingBlock } from './components/common';
import LoginPage from './pages/Login';

// Apply cached appearance before first paint to avoid a theme flash.
try {
  const a = JSON.parse(localStorage.getItem('afs-appearance') || '{}');
  const html = document.documentElement;
  html.classList.toggle('dark', a.theme !== 'light');
  if (a.accent) html.dataset.accent = a.accent;
  if (a.fontSize) html.dataset.font = a.fontSize;
  if (a.uiLanguage) html.lang = a.uiLanguage;
  html.classList.toggle('high-contrast', Boolean(a.highContrast));
  html.classList.toggle('reduce-motion', Boolean(a.reduceMotion));
} catch {
  /* ignore */
}

const Projects = lazy(() => import('./pages/Projects'));
const Project = lazy(() => import('./pages/Project'));
const Scene = lazy(() => import('./pages/Scene'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Community = lazy(() => import('./pages/Community'));
const PublicProject = lazy(() => import('./pages/Community').then((m) => ({ default: m.PublicProjectPage })));
const Creator = lazy(() => import('./pages/Community').then((m) => ({ default: m.CreatorPage })));
const Legal = lazy(() => import('./pages/Legal'));
const Admin = lazy(() => import('./pages/Admin'));
const Invite = lazy(() => import('./pages/Invite'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const NewFilm = lazy(() => import('./pages/NewFilm'));
const FilmWorkspace = lazy(() => import('./pages/FilmWorkspace'));

function Root() {
  const { status, user } = useApp();
  if (status === 'loading')
    return (
      <div className="flex min-h-dvh items-center justify-center" role="status" aria-label="Loading">
        <div className="gradient-bg h-12 w-12 animate-pulse rounded-2xl" />
      </div>
    );
  if (status === 'setup' || status === 'login') return <LoginPage />;
  return (
    <Suspense fallback={<div className="p-8"><LoadingBlock /></div>}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Projects />} />
          <Route path="new" element={<NewFilm />} />
          <Route path="films/:id" element={<FilmWorkspace />} />
          <Route path="projects/:id" element={<Project />} />
          <Route path="scenes/:id" element={<Scene />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="community" element={<Community />} />
          <Route path="community/p/:id" element={<PublicProject />} />
          <Route path="community/c/:handle" element={<Creator />} />
          <Route path="legal" element={<Legal />} />
          <Route path="admin/*" element={user?.isAdmin ? <Admin /> : <Navigate to="/" replace />} />
          <Route path="invite/:token" element={<Invite />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <Root />
        <Toaster richColors position="top-right" closeButton theme="system" />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
