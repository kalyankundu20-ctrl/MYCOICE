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
  // Strip any temporary recovery cache-buster query param without reloading
  try {
    const curUrl = new URL(window.location.href);
    if (curUrl.searchParams.has('_r')) {
      curUrl.searchParams.delete('_r');
      window.history.replaceState(window.history.state, '', curUrl.pathname + curUrl.search + curUrl.hash);
    }
  } catch {
    // Ignore history errors
  }

  const safeCacheBustReplace = (storageKey: string, cooldownMs: number) => {
    try {
      const last = Number(window.sessionStorage.getItem(storageKey) || '0');
      if (Date.now() - last < cooldownMs) return;
      window.sessionStorage.setItem(storageKey, String(Date.now()));
    } catch {
      // Ignore storage errors
    }
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('_r', String(Date.now()));
      window.location.replace(u.toString());
    } catch {
      window.location.reload();
    }
  };

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    safeCacheBustReplace('kk-chunk-reload-ts', 18_000);
  });

  // iOS Standalone PWA Wake Guard:
  // 1) NEVER call window.location.reload() on Service Worker controllerchange/visibilitychange
  //    (calling reload during iOS WKWebView wake triggers the notorious pure-white screen freeze).
  // 2) On pageshow/visibilitychange resume, nudge WebKit's GPU compositor to repaint #root
  //    so reclaimed iOS backing stores never leave a blank white canvas.
  const nudgeIosCompositorOnWake = () => {
    const rootEl = document.getElementById('root');
    if (!rootEl) return;
    if (window.__KK_APP_MOUNTED__ && rootEl.childElementCount === 0) {
      safeCacheBustReplace('kk-empty-root-recover-ts', 30_000);
      return;
    }
    window.requestAnimationFrame(() => {
      rootEl.style.opacity = '0.999';
      window.requestAnimationFrame(() => {
        rootEl.style.opacity = '';
      });
    });
  };

  if ('serviceWorker' in navigator) {
    const checkForSwUpdateQuietly = () => {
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
      window.setTimeout(checkForSwUpdateQuietly, 2500);
    });
    window.addEventListener('pageshow', (event) => {
      nudgeIosCompositorOnWake();
      if (event.persisted) {
        window.setTimeout(checkForSwUpdateQuietly, 1200);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        nudgeIosCompositorOnWake();
        window.setTimeout(checkForSwUpdateQuietly, 1500);
      }
    });
  } else {
    window.addEventListener('pageshow', nudgeIosCompositorOnWake);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        nudgeIosCompositorOnWake();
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
