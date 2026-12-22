import { AppThemeId } from '../types/ledger';

export type { AppThemeId };

export interface AppThemeOption {
  id: AppThemeId;
  name: string;
  tagline: string;
  isDark?: boolean;
  brand: string;
  brandMid: string;
  brandEnd: string;
  brandHover: string;
  canvas: string;
  surface?: string;
  tint: string;
  tintBorder: string;
  accentDot: string;
}

const STORAGE_KEY = 'kk-app-theme';

const ROYAL_NAVY_THEME: AppThemeOption = {
  id: 'navy',
  name: 'Royal Navy',
  tagline: 'Executive Blue',
  isDark: false,
  brand: '#0B1E47',
  brandMid: '#122E6B',
  brandEnd: '#1B449C',
  brandHover: '#1D4ED8',
  canvas: '#F3F6FB',
  tint: '#EEF4FF',
  tintBorder: '#C7D7FE',
  accentDot: '#60A5FA',
};

export const APP_THEMES: AppThemeOption[] = [ROYAL_NAVY_THEME];

export function resolveThemeOption(_themeId?: AppThemeId): AppThemeOption {
  return ROYAL_NAVY_THEME;
}

export function getStoredThemeId(): AppThemeId {
  return ROYAL_NAVY_THEME.id;
}

export function applyDocumentTheme(_themeId?: AppThemeId): AppThemeOption {
  const theme = ROYAL_NAVY_THEME;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty('--kk-brand', theme.brand);
    root.style.setProperty('--kk-brand-mid', theme.brandMid);
    root.style.setProperty('--kk-brand-end', theme.brandEnd);
    root.style.setProperty('--kk-brand-hover', theme.brandHover);
    root.style.setProperty('--kk-canvas', theme.canvas);
    root.style.setProperty('--kk-surface', theme.surface || '#FFFFFF');
    root.style.setProperty('--kk-tint', theme.tint);
    root.style.setProperty('--kk-tint-border', theme.tintBorder);
    root.setAttribute('data-kk-theme', theme.id);
    root.classList.remove('dark');

    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = theme.brand;
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme.id);
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(new CustomEvent<AppThemeId>('kk-theme-change', { detail: theme.id }));
  }
  return theme;
}

export function getActiveDocumentThemeId(): AppThemeId {
  return ROYAL_NAVY_THEME.id;
}

export function subscribeThemeChange(listener: (themeId: AppThemeId) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => {
    listener(ROYAL_NAVY_THEME.id);
  };
  window.addEventListener('kk-theme-change', handler);
  return () => window.removeEventListener('kk-theme-change', handler);
}

export function applyAppTheme(_themeId: AppThemeId): AppThemeOption {
  return applyDocumentTheme(ROYAL_NAVY_THEME.id);
}

export function initAppTheme() {
  applyDocumentTheme(ROYAL_NAVY_THEME.id);
}
