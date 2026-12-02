import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';
import { initAppTheme } from './utils/theme.ts';

initAppTheme();

// Ensure installed iOS/Android PWAs immediately pick up newly deployed updates
// instead of staying stuck on an old cached Service Worker bundle.
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloadedForUpdate = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloadedForUpdate) return;
    try {
      const lastReload = Number(window.sessionStorage.getItem('kk-sw-reload-ts') || '0');
      if (Date.now() - lastReload < 8000) return;
      window.sessionStorage.setItem('kk-sw-reload-ts', String(Date.now()));
    } catch {
      // Ignore sessionStorage restrictions
    }
    reloadedForUpdate = true;
    window.location.reload();
  });

  const checkForSwUpdate = () => {
    if (navigator.onLine === false) return;
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        for (const reg of regs) {
          void reg.update().catch(() => {});
        }
      })
      .catch(() => {});
  };

  window.addEventListener('load', () => {
    window.setTimeout(checkForSwUpdate, 1200);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForSwUpdate();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
