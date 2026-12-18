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
  const a = JSON.parse(localStorage.getItem('maw-appearance') || '{}');
  document.documentElement.classList.toggle('dark', a.theme !== 'light');
  if (a.accent) document.documentElement.dataset.accent = a.accent;
  if (a.fontSize) document.documentElement.dataset.font = a.fontSize;
} catch {
  /* ignore */
}

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Assistant = lazy(() => import('./pages/Assistant'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Email = lazy(() => import('./pages/Email'));
const Documents = lazy(() => import('./pages/Documents'));
const Memory = lazy(() => import('./pages/Memory'));
const Research = lazy(() => import('./pages/Research'));
const Social = lazy(() => import('./pages/Social'));
const Calendar = lazy(() => import('./pages/Calendar'));
const Seo = lazy(() => import('./pages/Seo'));
const Ads = lazy(() => import('./pages/Ads'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Modules = lazy(() => import('./pages/Modules'));
const PromptStudio = lazy(() => import('./pages/PromptStudio'));
const Drafts = lazy(() => import('./pages/Drafts'));
const Customize = lazy(() => import('./pages/Customize'));
const SettingsPage = lazy(() => import('./pages/Settings'));

function Root() {
  const { status } = useApp();
  if (status === 'loading')
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="gradient-bg h-12 w-12 animate-pulse rounded-2xl" />
      </div>
    );
  if (status === 'setup' || status === 'login') return <LoginPage />;
  return (
    <Suspense fallback={<div className="p-8"><LoadingBlock /></div>}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Dashboard />} />
          <Route path="assistant" element={<Assistant />} />
          <Route path="assistant/:id" element={<Assistant />} />
          <Route path="tasks" element={<Tasks />} />
          <Route path="email" element={<Email />} />
          <Route path="documents" element={<Documents />} />
          <Route path="memory" element={<Memory />} />
          <Route path="research" element={<Research />} />
          <Route path="marketing/social" element={<Social />} />
          <Route path="marketing/calendar" element={<Calendar />} />
          <Route path="marketing/seo" element={<Seo />} />
          <Route path="marketing/ads" element={<Ads />} />
          <Route path="marketing/analytics" element={<Analytics />} />
          <Route path="modules" element={<Modules />} />
          <Route path="modules/:id" element={<Modules />} />
          <Route path="prompt-studio" element={<PromptStudio />} />
          <Route path="drafts" element={<Drafts />} />
          <Route path="customize" element={<Customize />} />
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
