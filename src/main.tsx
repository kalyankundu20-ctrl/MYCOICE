import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';
import { initAppTheme } from './utils/theme.ts';

declare global {
  interface Window {
    __KK_APP_MOUNTED__?: boolean;
  }
}

initAppTheme();

// Recover gracefully if a dynamic chunk 404s right after a new deploy
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const last = Number(window.sessionStorage.getItem('kk-chunk-reload-ts') || '0');
      if (Date.now() - last < 12000) return;
      window.sessionStorage.setItem('kk-chunk-reload-ts', String(Date.now()));
    } catch {
      // Ignore storage errors
    }
    window.location.reload();
  });

  // Gently check for Service Worker updates in the background without triggering
  // iOS Safari's standalone PWA controllerchange-reload white-screen deadlock.
  if ('serviceWorker' in navigator) {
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
      window.setTimeout(checkForSwUpdate, 2000);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkForSwUpdate();
      }
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);

if (typeof window !== 'undefined') {
  window.__KK_APP_MOUNTED__ = true;
}
