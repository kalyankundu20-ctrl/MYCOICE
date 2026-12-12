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

  // Safely check for Service Worker updates and reload once when a genuinely newer version
  // activates (skipping first-ever SW install and deferring while typing so iOS PWAs never deadlock).
  if ('serviceWorker' in navigator) {
    let hadController = Boolean(navigator.serviceWorker.controller);
    let swUpdatePendingReload = false;

    const triggerSafeSwReload = () => {
      try {
        const last = Number(window.sessionStorage.getItem('kk-sw-reload-ts') || '0');
        if (Date.now() - last < 30_000) return;
        window.sessionStorage.setItem('kk-sw-reload-ts', String(Date.now()));
      } catch {
        // Ignore storage errors
      }
      window.location.reload();
    };

    const isUserTypingNow = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (document.visibilityState === 'visible' && !isUserTypingNow()) {
        window.setTimeout(triggerSafeSwReload, 350);
      } else {
        swUpdatePendingReload = true;
      }
    });

    const checkForSwUpdate = () => {
      if (swUpdatePendingReload && document.visibilityState === 'visible' && !isUserTypingNow()) {
        swUpdatePendingReload = false;
        triggerSafeSwReload();
        return;
      }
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
      window.setTimeout(checkForSwUpdate, 1500);
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        checkForSwUpdate();
      }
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
