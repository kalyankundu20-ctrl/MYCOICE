import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  setLogLevel,
  type Firestore,
} from 'firebase/firestore';
import {
  doc as docLite,
  getDoc as getDocLite,
  getFirestore as getFirestoreLite,
  setLogLevel as setLogLevelLite,
  type Firestore as FirestoreLite,
} from 'firebase/firestore/lite';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const FIRESTORE_PROJECT_ID =
  (firebaseConfig as { projectId?: string }).projectId || 'gen-lang-client-0690575028';

export const FIRESTORE_DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-kkagencyledger-4009c142-a714-4d4b-9dd5-d98e312a9f6e';

// Use persistentLocalCache(multi-tab) + experimentalAutoDetectLongPolling:
// 1. Persists Firestore watch resume tokens & cached docs in IndexedDB across page reloads,
//    app switches, and iOS Safari background evictions — unchanged docs cost 0 Read Units!
// 2. Shares a single active Watch stream across multiple open tabs on the same device.
// 3. Falls back cleanly to memoryLocalCache() if IndexedDB is restricted (e.g. private mode).
// 4. Critical one-shot reads/writes continue to use stateless dbLite so writes never queue behind cache.
let firestoreInstance: Firestore;
try {
  firestoreInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
      experimentalAutoDetectLongPolling: true,
    },
    FIRESTORE_DATABASE_ID
  );
} catch {
  try {
    firestoreInstance = initializeFirestore(
      app,
      {
        localCache: memoryLocalCache(),
        experimentalAutoDetectLongPolling: true,
      },
      FIRESTORE_DATABASE_ID
    );
  } catch {
    firestoreInstance = getFirestore(app, FIRESTORE_DATABASE_ID);
  }
}

export const db = firestoreInstance;

// Stateless REST Firestore Lite instance (same app, auth token, and database ID):
// Executes direct HTTPS fetch() calls completely independent of the full SDK's
// PersistentWriteStream FIFO queue — never hangs silently behind background uploads
// or transient retry backoff, and surfaces real server errors (e.g. quota/rules) immediately.
export const dbLite: FirestoreLite = getFirestoreLite(app, FIRESTORE_DATABASE_ID);

// Silence transient SDK-internal offline/network-handoff console noise ("Could not reach
// Cloud Firestore backend" / "RPC_ERROR HTTP error has no status"). Real permission, quota,
// and config errors are still explicitly handled and logged via handleFirestoreError & testConnection.
setLogLevel('silent');
setLogLevelLite('silent');

export async function withNetworkTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 12000,
  timeoutMessage = 'NETWORK_TIMEOUT: Server se response nahi mila. Internet check karke 1 baar dubara try karein.'
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}

let networkRecoveryPromise: Promise<void> | null = null;

/**
 * Ensures Firestore's network layer is enabled without tearing down active Watch streams.
 */
export async function recoverFirestoreNetwork(): Promise<void> {
  if (networkRecoveryPromise) return networkRecoveryPromise;
  networkRecoveryPromise = (async () => {
    try {
      await enableNetwork(db);
    } catch {
      // Ignore enable errors
    }
  })().finally(() => {
    networkRecoveryPromise = null;
  });
  return networkRecoveryPromise;
}

// Explicitly prefer durable IndexedDB + LocalStorage persistence so Admin & Seller
// logins stay permanently signed in across reloads, tab closes, and phone restarts.
let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
}

export const auth = authInstance;
export const popupRedirectResolver = browserPopupRedirectResolver;

// Primary Google provider (clean login without extra select_account hop on iOS Safari)
export const googleProvider = new GoogleAuthProvider();

// Secondary provider when user explicitly taps "Use Other Gmail"
export const googleAccountPickerProvider = new GoogleAuthProvider();
googleAccountPickerProvider.setCustomParameters({ prompt: 'select_account' });

// Minimum Google Workspace scope for live Google Sheets sync (read-only)
export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets.readonly',
];

export const googleSheetsProvider = new GoogleAuthProvider();
GOOGLE_SHEETS_SCOPES.forEach((scope) => googleSheetsProvider.addScope(scope));

// In-memory OAuth access token cache ONLY (never stored in localStorage/sessionStorage)
let cachedGoogleSheetsAccessToken: string | null = null;
let cachedGoogleSheetsTokenExpiresAt = 0;
const sheetsTokenListeners = new Set<(hasToken: boolean) => void>();

function notifySheetsTokenListeners() {
  const ready = Boolean(cachedGoogleSheetsAccessToken);
  sheetsTokenListeners.forEach((fn) => fn(ready));
}

function setCachedGoogleSheetsAccessToken(token: string, expiresInSeconds = 3300): void {
  cachedGoogleSheetsAccessToken = token;
  const safeTtlMs = Math.max(60, expiresInSeconds - 300) * 1000;
  cachedGoogleSheetsTokenExpiresAt = Date.now() + safeTtlMs;
  notifySheetsTokenListeners();
}

export function subscribeGoogleSheetsTokenState(listener: (hasToken: boolean) => void): () => void {
  sheetsTokenListeners.add(listener);
  listener(Boolean(cachedGoogleSheetsAccessToken));
  return () => {
    sheetsTokenListeners.delete(listener);
  };
}

export function getGoogleSheetsAccessToken(): string | null {
  return cachedGoogleSheetsAccessToken;
}

export function isGoogleSheetsTokenExpiringSoon(): boolean {
  if (!cachedGoogleSheetsAccessToken || cachedGoogleSheetsTokenExpiresAt <= 0) return false;
  return Date.now() >= cachedGoogleSheetsTokenExpiresAt;
}

export function clearGoogleSheetsAccessToken(): void {
  cachedGoogleSheetsTokenExpiresAt = 0;
  if (cachedGoogleSheetsAccessToken !== null) {
    cachedGoogleSheetsAccessToken = null;
    notifySheetsTokenListeners();
  }
}

// Clear cached in-memory Google Sheets access token whenever the user signs out
onAuthStateChanged(auth, (user) => {
  if (!user) {
    clearGoogleSheetsAccessToken();
  }
});

/**
 * Prompts the user with Google Sign-In to grant read-only access to Google Sheets
 * and caches the returned OAuth access token strictly in memory.
 */
export async function signInForGoogleSheets(): Promise<{ user: User; accessToken: string }> {
  const result = await signInWithPopup(auth, googleSheetsProvider, popupRedirectResolver);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  if (!accessToken) {
    throw new Error('Google Sheets access token could not be obtained. Please try signing in again.');
  }
  setCachedGoogleSheetsAccessToken(accessToken, 3600);
  return { user: result.user, accessToken };
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GisWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: { type?: string }) => void;
        }) => GisTokenClient;
      };
    };
  };
}

let gisScriptPromise: Promise<boolean> | null = null;

function loadGoogleIdentityServicesScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  const win = window as GisWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve(true);
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(win.google?.accounts?.oauth2?.initTokenClient)), {
        once: true,
      });
      existing.addEventListener('error', () => resolve(false), { once: true });
      window.setTimeout(() => resolve(Boolean(win.google?.accounts?.oauth2?.initTokenClient)), 4000);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(Boolean(win.google?.accounts?.oauth2?.initTokenClient));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

let silentRefreshPromise: Promise<string | null> | null = null;

/**
 * Attempts a silent in-memory Google OAuth access token refresh via Google Identity Services
 * (no prompt, no storage persistence). Returns null cleanly if browser blocks silent renewal.
 */
export async function trySilentGoogleSheetsTokenRefresh(
  loginHint?: string
): Promise<string | null> {
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!clientId || typeof window === 'undefined') return null;
  if (silentRefreshPromise) return silentRefreshPromise;

  silentRefreshPromise = (async () => {
    try {
      const loaded = await loadGoogleIdentityServicesScript();
      const win = window as GisWindow;
      const initTokenClient = win.google?.accounts?.oauth2?.initTokenClient;
      if (!loaded || !initTokenClient) return null;

      return await new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (tok: string | null) => {
          if (settled) return;
          settled = true;
          resolve(tok);
        };

        const timer = window.setTimeout(() => finish(null), 5000);
        try {
          const client = initTokenClient({
            client_id: clientId,
            scope: GOOGLE_SHEETS_SCOPES.join(' '),
            callback: (resp) => {
              window.clearTimeout(timer);
              if (resp && resp.access_token && !resp.error) {
                setCachedGoogleSheetsAccessToken(
                  resp.access_token,
                  typeof resp.expires_in === 'number' ? resp.expires_in : 3600
                );
                finish(resp.access_token);
              } else {
                finish(null);
              }
            },
            error_callback: () => {
              window.clearTimeout(timer);
              finish(null);
            },
          });
          client.requestAccessToken({
            prompt: '',
            ...(loginHint ? { hint: loginHint } : {}),
          });
        } catch {
          window.clearTimeout(timer);
          finish(null);
        }
      });
    } catch {
      return null;
    } finally {
      silentRefreshPromise = null;
    }
  })();

  return silentRefreshPromise;
}

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_AUTHORIZED_DOMAINS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;
export const FIREBASE_AUTH_PROVIDERS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;
export const FIREBASE_FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`;
export const FIREBASE_FIRESTORE_USAGE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${FIRESTORE_DATABASE_ID}/usage`;
export const FIREBASE_PRICING_URL = 'https://firebase.google.com/pricing#cloud-firestore';

/**
 * Ensures an active Anonymous Firebase Auth session for Master & Client direct ID+Password login
 * (no email, no Gmail, no popup — works smoothly inside WhatsApp browser, Safari, Chrome & PWA).
 */
export async function ensureAnonymousSellerAuth(): Promise<User> {
  if (auth.currentUser?.isAnonymous) {
    return auth.currentUser;
  }
  if (auth.currentUser) {
    await withNetworkTimeout(
      signOut(auth),
      8000,
      'NETWORK_TIMEOUT: Purana session clear hone me samay lag raha hai. Dubara try karein.'
    );
  }
  const cred = await withNetworkTimeout(
    signInAnonymously(auth),
    12000,
    'NETWORK_TIMEOUT: Login server se connection slow hai. Internet check karke dubara tap karein.'
  );
  return cred.user;
}

export interface AuthEnvironmentInfo {
  isEmbeddedIframe: boolean;
  isIOS: boolean;
  isInAppBrowser: boolean;
  directUrl: string;
  hostname: string;
}

export function getAuthEnvironmentInfo(): AuthEnvironmentInfo {
  if (typeof window === 'undefined') {
    return {
      isEmbeddedIframe: false,
      isIOS: false,
      isInAppBrowser: false,
      directUrl: '',
      hostname: '',
    };
  }
  let isEmbeddedIframe = false;
  try {
    isEmbeddedIframe = window.self !== window.top;
  } catch {
    isEmbeddedIframe = true;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIOS = /iPad|iPhone|iPod/i.test(ua);
  const isInAppBrowser =
    /GSA\/|FBAN|FBAV|Instagram|Line\/|WhatsApp|Snapchat|Twitter|WebView/i.test(ua);
  return {
    isEmbeddedIframe,
    isIOS,
    isInAppBrowser,
    directUrl: window.location.href,
    hostname: window.location.hostname,
  };
}

export function isUnauthorizedDomainError(errOrMessage: unknown): boolean {
  const code =
    typeof errOrMessage === 'object' && errOrMessage !== null && 'code' in errOrMessage
      ? String((errOrMessage as { code?: unknown }).code || '')
      : '';
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : '';
  return (
    code === 'auth/unauthorized-domain' ||
    raw.includes('auth/unauthorized-domain') ||
    raw.includes('Authorized domains')
  );
}

export function isFirestoreQuotaExceededError(errOrMessage: unknown): boolean {
  const code =
    typeof errOrMessage === 'object' && errOrMessage !== null && 'code' in errOrMessage
      ? String((errOrMessage as { code?: unknown }).code || '')
      : '';
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : '';
  const lower = raw.toLowerCase();
  return (
    code === 'resource-exhausted' ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('free daily read units') ||
    lower.includes('free daily write units') ||
    lower.includes('resource-exhausted')
  );
}

export type FirestoreQuotaExhaustedReason = 'write' | 'read' | 'unknown';

export function detectFirestoreQuotaType(errOrMessage: unknown): FirestoreQuotaExhaustedReason {
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : '';
  const lower = raw.toLowerCase();
  if (lower.includes('free daily read') || lower.includes('read units') || lower.includes('read quota')) {
    return 'read';
  }
  if (lower.includes('free daily write') || lower.includes('write units') || lower.includes('write quota')) {
    return 'write';
  }
  return 'unknown';
}

// Global in-memory Firestore quota circuit breaker + zero-cost local daily usage tracker
// (aligned with Google Cloud's Pacific Midnight daily reset window).
let firestoreQuotaCooldownUntil = 0;

export const FIRESTORE_FREE_DAILY_WRITE_LIMIT = 40_000;
export const FIRESTORE_FREE_DAILY_READ_LIMIT = 50_000;
const FIRESTORE_USAGE_STORAGE_KEY = 'kk_firestore_daily_usage_v1';

export type FirestoreWriteSource =
  | 'sheets'
  | 'agentSheets'
  | 'agentSync'
  | 'archives'
  | 'backup'
  | 'agency'
  | 'config'
  | 'presence'
  | 'other';

export type FirestoreReadSource =
  | 'sheets'
  | 'agentSheets'
  | 'agentSync'
  | 'archives'
  | 'vault'
  | 'agency'
  | 'external'
  | 'other';

export interface FirestoreDailyUsage {
  quotaDatePst: string;
  writeUnits: number;
  writeOps: number;
  readUnits: number;
  readOps: number;
  firstActivityAt: number;
  lastActivityAt: number;
  lastReadAt?: number;
  lastReadDelta?: number;
  lastReadSource?: FirestoreReadSource;
  lastWriteAt?: number;
  lastWriteDelta?: number;
  lastWriteSource?: FirestoreWriteSource;
  quotaExhausted: boolean;
  quotaExhaustedAt: number;
  quotaExhaustedReason?: FirestoreQuotaExhaustedReason;
  bySource: Partial<Record<FirestoreWriteSource, number>>;
  readsBySource: Partial<Record<FirestoreReadSource, number>>;
}

// Live connected audience count (Active Seller/Master IDs + Share Admin IDs) reported by Admin App
// so real-time onSnapshot fan-out pushes are accounted for immediately at 0 extra Firestore cost.
let activeAudiencePartyCount = 0;
let activeAudienceAgentCount = 0;
let liveReportingRemoteCount = 0;

export function setActiveCloudAudienceCount(partyCount: number, agentCount = 0): void {
  activeAudiencePartyCount = Math.max(0, Math.min(200, Math.floor(Number(partyCount) || 0)));
  activeAudienceAgentCount = Math.max(0, Math.min(50, Math.floor(Number(agentCount) || 0)));
}

export function setLiveReportingRemoteCount(remoteCount: number): void {
  liveReportingRemoteCount = Math.max(0, Math.min(250, Math.floor(Number(remoteCount) || 0)));
}

export function getActiveCloudAudienceCount(): { parties: number; agents: number; total: number } {
  return {
    parties: activeAudiencePartyCount,
    agents: activeAudienceAgentCount,
    total: activeAudiencePartyCount + activeAudienceAgentCount,
  };
}

/**
 * Estimates listeners that are NOT actively sending live-relay telemetry to this server
 * (e.g. phones on Shared/Preview URL, old cached tabs, or background mobile browsers) so Admin
 * captures silent server fan-out reads without double-counting live-reporting phones.
 */
export function getUnreportedAudienceCount(): number {
  const total = activeAudiencePartyCount + activeAudienceAgentCount;
  if (total <= 0) return 0;
  return Math.max(0, total - liveReportingRemoteCount);
}

/**
 * Estimates the serialized Firestore Enterprise document byte size (including document path/field
 * overhead) so 4 KiB read units and 1 KiB write units match real Cloud Firestore billing closely.
 */
export function estimateFirestoreDocBytes(data: unknown, overheadBytes = 512): number {
  if (data === null || data === undefined) return overheadBytes;
  try {
    const json = JSON.stringify(data);
    return Math.max(overheadBytes, Math.round(json.length * 1.15) + overheadBytes);
  } catch {
    return overheadBytes * 4;
  }
}

export interface FirestoreQuotaResetInfo {
  quotaDatePst: string;
  secondsUntilReset: number;
  hoursUntilReset: number;
  minutesUntilReset: number;
  nextResetIstLabel: string;
}

export function getFirestoreQuotaResetInfo(nowMs = Date.now()): FirestoreQuotaResetInfo {
  const now = new Date(nowMs);
  let year = String(now.getUTCFullYear());
  let month = String(now.getUTCMonth() + 1).padStart(2, '0');
  let day = String(now.getUTCDate()).padStart(2, '0');
  let hour = 0;
  let minute = 0;
  let second = 0;

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    for (const p of parts) {
      if (p.type === 'year') year = p.value;
      else if (p.type === 'month') month = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'hour') hour = Number(p.value) % 24;
      else if (p.type === 'minute') minute = Number(p.value) || 0;
      else if (p.type === 'second') second = Number(p.value) || 0;
    }
  } catch {
    // Fallback to UTC-8 (PST)
    const pst = new Date(nowMs - 8 * 3600_000);
    year = String(pst.getUTCFullYear());
    month = String(pst.getUTCMonth() + 1).padStart(2, '0');
    day = String(pst.getUTCDate()).padStart(2, '0');
    hour = pst.getUTCHours();
    minute = pst.getUTCMinutes();
    second = pst.getUTCSeconds();
  }

  const quotaDatePst = `${year}-${month}-${day}`;
  const elapsedSec = hour * 3600 + minute * 60 + second;
  const secondsUntilReset = Math.max(60, 86400 - elapsedSec);
  const hoursUntilReset = Math.floor(secondsUntilReset / 3600);
  const minutesUntilReset = Math.floor((secondsUntilReset % 3600) / 60);

  const resetDate = new Date(nowMs + secondsUntilReset * 1000);
  let nextResetIstLabel = '1:30 PM IST';
  try {
    const istDayNow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const istDayReset = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(resetDate);
    const istTime = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(resetDate)
      .toUpperCase();
    const dayPrefix = istDayReset === istDayNow ? 'Aaj' : 'Kal';
    nextResetIstLabel = `${dayPrefix} ${istTime} IST`;
  } catch {
    // Use default fallback label
  }

  return {
    quotaDatePst,
    secondsUntilReset,
    hoursUntilReset,
    minutesUntilReset,
    nextResetIstLabel,
  };
}

function createEmptyDailyUsage(quotaDatePst: string): FirestoreDailyUsage {
  return {
    quotaDatePst,
    writeUnits: 0,
    writeOps: 0,
    readUnits: 0,
    readOps: 0,
    firstActivityAt: 0,
    lastActivityAt: 0,
    quotaExhausted: false,
    quotaExhaustedAt: 0,
    bySource: {},
    readsBySource: {},
  };
}

function cloneUsageSnapshot(usage: FirestoreDailyUsage): FirestoreDailyUsage {
  return {
    ...usage,
    bySource: { ...(usage.bySource || {}) },
    readsBySource: { ...(usage.readsBySource || {}) },
  };
}

let cachedDailyUsage: FirestoreDailyUsage | null = null;
const usageListeners = new Set<(usage: FirestoreDailyUsage) => void>();
let usagePersistTimer: number | null = null;

function notifyUsageListeners(usage: FirestoreDailyUsage): void {
  const copy = cloneUsageSnapshot(usage);
  usageListeners.forEach((fn) => fn(copy));
}

function flushUsagePersistNow(): void {
  if (typeof window === 'undefined' || !cachedDailyUsage) return;
  if (usagePersistTimer !== null) {
    window.clearTimeout(usagePersistTimer);
    usagePersistTimer = null;
  }
  try {
    window.localStorage.setItem(FIRESTORE_USAGE_STORAGE_KEY, JSON.stringify(cachedDailyUsage));
  } catch {
    // Ignore storage restrictions
  }
}

function scheduleUsagePersist(): void {
  if (typeof window === 'undefined') return;
  if (usagePersistTimer !== null) return;
  usagePersistTimer = window.setTimeout(() => {
    usagePersistTimer = null;
    if (!cachedDailyUsage) return;
    try {
      window.localStorage.setItem(FIRESTORE_USAGE_STORAGE_KEY, JSON.stringify(cachedDailyUsage));
    } catch {
      // Ignore storage restrictions
    }
  }, 150);
}

function parseStoredDailyUsage(raw: string | null, quotaDatePst: string): FirestoreDailyUsage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreDailyUsage>;
    if (!parsed || parsed.quotaDatePst !== quotaDatePst) return null;
    const parsedBySource: Partial<Record<FirestoreWriteSource, number>> = {};
    if (parsed.bySource && typeof parsed.bySource === 'object') {
      for (const [k, v] of Object.entries(parsed.bySource)) {
        const num = Math.max(0, Math.floor(Number(v) || 0));
        if (num > 0) parsedBySource[k as FirestoreWriteSource] = num;
      }
    }
    const parsedReadsBySource: Partial<Record<FirestoreReadSource, number>> = {};
    if (parsed.readsBySource && typeof parsed.readsBySource === 'object') {
      for (const [k, v] of Object.entries(parsed.readsBySource)) {
        const num = Math.max(0, Math.floor(Number(v) || 0));
        if (num > 0) parsedReadsBySource[k as FirestoreReadSource] = num;
      }
    }
    const rawReason = parsed.quotaExhaustedReason;
    const quotaExhaustedReason: FirestoreQuotaExhaustedReason | undefined =
      rawReason === 'read' || rawReason === 'write' || rawReason === 'unknown'
        ? rawReason
        : undefined;
    return {
      quotaDatePst,
      writeUnits: Math.max(0, Math.floor(Number(parsed.writeUnits) || 0)),
      writeOps: Math.max(0, Math.floor(Number(parsed.writeOps) || 0)),
      readUnits: Math.max(0, Math.floor(Number(parsed.readUnits) || 0)),
      readOps: Math.max(0, Math.floor(Number(parsed.readOps) || 0)),
      firstActivityAt: Number(parsed.firstActivityAt) || 0,
      lastActivityAt: Number(parsed.lastActivityAt) || 0,
      ...(Number(parsed.lastReadAt) > 0 ? { lastReadAt: Number(parsed.lastReadAt) } : {}),
      ...(Number(parsed.lastReadDelta) > 0 ? { lastReadDelta: Number(parsed.lastReadDelta) } : {}),
      ...(parsed.lastReadSource ? { lastReadSource: parsed.lastReadSource } : {}),
      ...(Number(parsed.lastWriteAt) > 0 ? { lastWriteAt: Number(parsed.lastWriteAt) } : {}),
      ...(Number(parsed.lastWriteDelta) > 0 ? { lastWriteDelta: Number(parsed.lastWriteDelta) } : {}),
      ...(parsed.lastWriteSource ? { lastWriteSource: parsed.lastWriteSource } : {}),
      quotaExhausted: Boolean(parsed.quotaExhausted),
      quotaExhaustedAt: Number(parsed.quotaExhaustedAt) || 0,
      ...(quotaExhaustedReason ? { quotaExhaustedReason } : {}),
      bySource: parsedBySource,
      readsBySource: parsedReadsBySource,
    };
  } catch {
    return null;
  }
}

// Keep usage in sync instantly across browser tabs & flush before mobile background/unload
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key !== FIRESTORE_USAGE_STORAGE_KEY || !ev.newValue) return;
    const { quotaDatePst } = getFirestoreQuotaResetInfo();
    const external = parseStoredDailyUsage(ev.newValue, quotaDatePst);
    if (!external) return;
    cachedDailyUsage = external;
    notifyUsageListeners(external);
  });
  window.addEventListener('pagehide', flushUsagePersistNow);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushUsagePersistNow();
      }
    });
  }
}

export function getFirestoreDailyUsage(): FirestoreDailyUsage {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  if (cachedDailyUsage && cachedDailyUsage.quotaDatePst === quotaDatePst) {
    return cloneUsageSnapshot(cachedDailyUsage);
  }
  if (typeof window !== 'undefined') {
    const restored = parseStoredDailyUsage(
      window.localStorage.getItem(FIRESTORE_USAGE_STORAGE_KEY),
      quotaDatePst
    );
    if (restored) {
      cachedDailyUsage = restored;
      return cloneUsageSnapshot(restored);
    }
  }
  cachedDailyUsage = createEmptyDailyUsage(quotaDatePst);
  return cloneUsageSnapshot(cachedDailyUsage);
}

export function recordFirestoreWriteUnits(
  approxBytes: number,
  opCount = 1,
  source: FirestoreWriteSource = 'other'
): void {
  const current = getFirestoreDailyUsage();
  const safeOps = Math.max(1, Math.floor(opCount));
  // Firestore Enterprise bills 1 KiB per Write Unit of max(old, new) + indexed field entries (~1.25x).
  const billedBytes = Math.max(512, Math.round(approxBytes * 1.25));
  const units = Math.max(safeOps, Math.ceil(billedBytes / 1024));
  const now = Date.now();
  const nextBySource: Partial<Record<FirestoreWriteSource, number>> = {
    ...(current.bySource || {}),
    [source]: (current.bySource?.[source] || 0) + units,
  };
  cachedDailyUsage = {
    ...current,
    writeUnits: current.writeUnits + units,
    writeOps: current.writeOps + safeOps,
    firstActivityAt: current.firstActivityAt || now,
    lastActivityAt: now,
    lastWriteAt: now,
    lastWriteDelta: units,
    lastWriteSource: source,
    bySource: nextBySource,
    readsBySource: { ...(current.readsBySource || {}) },
  };
  scheduleUsagePersist();
  notifyUsageListeners(cachedDailyUsage);
}

export function recordFirestoreReadUnits(
  approxBytes: number,
  docCount = 1,
  source: FirestoreReadSource = 'other'
): void {
  const current = getFirestoreDailyUsage();
  const safeDocs = Math.max(1, Math.floor(docCount));
  // Firestore Enterprise bills 4 KiB per Read / Real-Time Update Unit (minimum 1 unit per doc)
  // including document path, field names, and index entry scan overhead (~1.45x raw payload).
  const billedBytes = Math.max(512, Math.round(approxBytes * 1.45));
  const units = Math.max(safeDocs, Math.ceil(billedBytes / 4096));
  const now = Date.now();
  const nextReadsBySource: Partial<Record<FirestoreReadSource, number>> = {
    ...(current.readsBySource || {}),
    [source]: (current.readsBySource?.[source] || 0) + units,
  };
  cachedDailyUsage = {
    ...current,
    readUnits: current.readUnits + units,
    readOps: current.readOps + safeDocs,
    firstActivityAt: current.firstActivityAt || now,
    lastActivityAt: now,
    lastReadAt: now,
    lastReadDelta: units,
    lastReadSource: source,
    bySource: { ...(current.bySource || {}) },
    readsBySource: nextReadsBySource,
  };
  scheduleUsagePersist();
  notifyUsageListeners(cachedDailyUsage);
}

/**
 * Accounts for server-side real-time onSnapshot fan-out pushes to connected Seller / Master /
 * Share Admin phones plus security-rule verification reads whenever Admin updates shared docs.
 */
export function recordFirestoreFanoutReads(
  approxDocBytes: number,
  listenerCount: number,
  source: FirestoreReadSource,
  ruleCheckDocs = 1
): void {
  const safeListeners = Math.max(0, Math.floor(listenerCount));
  const safeRuleDocs = Math.max(0, Math.floor(ruleCheckDocs));
  const totalDocs = safeListeners + safeRuleDocs;
  if (totalDocs <= 0) return;
  const fanoutBytes = Math.max(512, approxDocBytes) * safeListeners + safeRuleDocs * 4096;
  recordFirestoreReadUnits(fanoutBytes, totalDocs, source);
}

export function resetLocalFirestoreUsageCounter(): FirestoreDailyUsage {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  cachedDailyUsage = createEmptyDailyUsage(quotaDatePst);
  flushUsagePersistNow();
  notifyUsageListeners(cachedDailyUsage);
  return cloneUsageSnapshot(cachedDailyUsage);
}

export function subscribeFirestoreDailyUsage(
  listener: (usage: FirestoreDailyUsage) => void
): () => void {
  usageListeners.add(listener);
  listener(getFirestoreDailyUsage());
  return () => {
    usageListeners.delete(listener);
  };
}

// Daily Firebase Console calibration offset (captures external/Console/old-tab reads
// occurring outside this browser; auto-resets every day at Pacific Midnight / 1:30 PM IST).
const FIRESTORE_CONSOLE_CAL_KEY = 'kk_firestore_console_cal_v1';

export interface FirestoreConsoleCalibration {
  quotaDatePst: string;
  extraReadUnits: number;
  extraWriteUnits: number;
  updatedAt: number;
}

let cachedConsoleCalibration: FirestoreConsoleCalibration | null = null;
const consoleCalListeners = new Set<(cal: FirestoreConsoleCalibration) => void>();

function createEmptyConsoleCalibration(quotaDatePst: string): FirestoreConsoleCalibration {
  return {
    quotaDatePst,
    extraReadUnits: 0,
    extraWriteUnits: 0,
    updatedAt: 0,
  };
}

function parseConsoleCalibration(
  raw: string | null,
  quotaDatePst: string
): FirestoreConsoleCalibration | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreConsoleCalibration>;
    if (!parsed || parsed.quotaDatePst !== quotaDatePst) return null;
    return {
      quotaDatePst,
      extraReadUnits: Math.max(0, Math.min(500000, Math.round(Number(parsed.extraReadUnits) || 0))),
      extraWriteUnits: Math.max(0, Math.min(500000, Math.round(Number(parsed.extraWriteUnits) || 0))),
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

function notifyConsoleCalListeners(cal: FirestoreConsoleCalibration): void {
  const copy = { ...cal };
  consoleCalListeners.forEach((fn) => fn(copy));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key !== FIRESTORE_CONSOLE_CAL_KEY) return;
    const { quotaDatePst } = getFirestoreQuotaResetInfo();
    const next =
      parseConsoleCalibration(ev.newValue, quotaDatePst) ||
      createEmptyConsoleCalibration(quotaDatePst);
    cachedConsoleCalibration = next;
    notifyConsoleCalListeners(next);
  });
}

export function getFirestoreConsoleCalibration(): FirestoreConsoleCalibration {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  if (cachedConsoleCalibration && cachedConsoleCalibration.quotaDatePst === quotaDatePst) {
    return { ...cachedConsoleCalibration };
  }
  if (typeof window !== 'undefined') {
    const restored = parseConsoleCalibration(
      window.localStorage.getItem(FIRESTORE_CONSOLE_CAL_KEY),
      quotaDatePst
    );
    if (restored) {
      cachedConsoleCalibration = restored;
      return { ...restored };
    }
  }
  cachedConsoleCalibration = createEmptyConsoleCalibration(quotaDatePst);
  return { ...cachedConsoleCalibration };
}

export function calibrateWithFirebaseConsole(
  consoleReadTotal: number | null,
  consoleWriteTotal: number | null,
  trackedReadsWithoutOffset: number,
  trackedWritesWithoutOffset: number
): FirestoreConsoleCalibration {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  const prev = getFirestoreConsoleCalibration();
  const extraReadUnits =
    consoleReadTotal !== null && Number.isFinite(consoleReadTotal)
      ? Math.max(0, Math.min(500000, Math.round(consoleReadTotal) - Math.max(0, Math.round(trackedReadsWithoutOffset))))
      : prev.extraReadUnits;
  const extraWriteUnits =
    consoleWriteTotal !== null && Number.isFinite(consoleWriteTotal)
      ? Math.max(0, Math.min(500000, Math.round(consoleWriteTotal) - Math.max(0, Math.round(trackedWritesWithoutOffset))))
      : prev.extraWriteUnits;

  const next: FirestoreConsoleCalibration = {
    quotaDatePst,
    extraReadUnits,
    extraWriteUnits,
    updatedAt: Date.now(),
  };
  cachedConsoleCalibration = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FIRESTORE_CONSOLE_CAL_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage restrictions
    }
  }
  notifyConsoleCalListeners(next);
  return { ...next };
}

export function clearFirestoreConsoleCalibration(): FirestoreConsoleCalibration {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  const next = createEmptyConsoleCalibration(quotaDatePst);
  cachedConsoleCalibration = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(FIRESTORE_CONSOLE_CAL_KEY);
    } catch {
      // Ignore storage restrictions
    }
  }
  notifyConsoleCalListeners(next);
  return { ...next };
}

export function subscribeFirestoreConsoleCalibration(
  listener: (cal: FirestoreConsoleCalibration) => void
): () => void {
  consoleCalListeners.add(listener);
  listener(getFirestoreConsoleCalibration());
  return () => {
    consoleCalListeners.delete(listener);
  };
}

export function markFirestoreQuotaExceeded(
  cooldownMs = 15_000,
  reason: FirestoreQuotaExhaustedReason = 'unknown'
): void {
  // Blaze Plan active: never freeze any device for 5 minutes on a transient rate-limit hiccup (cap at 15s)
  const boundedCooldownMs = Math.min(15_000, Math.max(5_000, cooldownMs));
  const nextUntil = Date.now() + boundedCooldownMs;
  if (nextUntil > firestoreQuotaCooldownUntil) {
    firestoreQuotaCooldownUntil = nextUntil;
  }
  const current = getFirestoreDailyUsage();
  const nextReason: FirestoreQuotaExhaustedReason =
    reason !== 'unknown'
      ? reason
      : current.quotaExhaustedReason || 'unknown';
  if (!current.quotaExhausted || current.quotaExhaustedReason !== nextReason) {
    cachedDailyUsage = {
      ...current,
      quotaExhausted: true,
      quotaExhaustedAt: current.quotaExhaustedAt || Date.now(),
      quotaExhaustedReason: nextReason,
    };
    flushUsagePersistNow();
    notifyUsageListeners(cachedDailyUsage);
  }
}

export function clearFirestoreQuotaCooldown(): void {
  firestoreQuotaCooldownUntil = 0;
}

export function clearFirestoreQuotaExhaustedFlag(): void {
  firestoreQuotaCooldownUntil = 0;
  const current = getFirestoreDailyUsage();
  if (current.quotaExhausted || current.quotaExhaustedReason) {
    cachedDailyUsage = {
      ...current,
      quotaExhausted: false,
      quotaExhaustedAt: 0,
      quotaExhaustedReason: undefined,
    };
    flushUsagePersistNow();
    notifyUsageListeners(cachedDailyUsage);
  }
}

export function isFirestoreQuotaCooldownActive(): boolean {
  return firestoreQuotaCooldownUntil > Date.now();
}

export type LiveFirestoreQuotaStatus =
  | 'live'
  | 'read-full'
  | 'write-full'
  | 'quota-full'
  | 'offline'
  | 'error';

export interface LiveFirestoreQuotaProbe {
  status: LiveFirestoreQuotaStatus;
  checkedAt: number;
  readsOk: boolean;
  errorMessage?: string;
}

/**
 * Performs a real 1-document stateless REST probe against Cloud Firestore server
 * (never uses stale memory cache) so Admin Settings always reflects TRUE live server
 * quota status instead of fake local estimates.
 */
export async function checkLiveFirestoreQuotaStatus(
  agencyId = 'kk-main'
): Promise<LiveFirestoreQuotaProbe> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      status: 'offline',
      checkedAt: Date.now(),
      readsOk: false,
    };
  }

  try {
    // Probe tiny ~300-byte private/config doc (strictly 1 Read Unit, matched by firestore.rules)
    // instead of agencies/{agencyId} which carries multi-KB winning1PM/6PM/8PM pastes (up to 15 Read Units!).
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', agencyId, 'private', 'config')),
      8000,
      'NETWORK_TIMEOUT'
    );
    recordFirestoreReadUnits(
      snap.exists() ? estimateFirestoreDocBytes(snap.data(), 384) : 512,
      1,
      'agency'
    );

    const current = getFirestoreDailyUsage();
    // If a real Write call today hit the 40K/day Write limit, a Read succeeding only proves
    // Reads are working — keep Write Limit Full honestly until writes work or Pacific midnight resets.
    if (current.quotaExhausted && current.quotaExhaustedReason === 'write') {
      return {
        status: 'write-full',
        checkedAt: Date.now(),
        readsOk: true,
      };
    }

    // Server responded OK to a live read -> clear any stale read/unknown quota block
    clearFirestoreQuotaExhaustedFlag();
    return {
      status: 'live',
      checkedAt: Date.now(),
      readsOk: true,
    };
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      const reason = detectFirestoreQuotaType(err);
      markFirestoreQuotaExceeded(5 * 60_000, reason);
      return {
        status:
          reason === 'read'
            ? 'read-full'
            : reason === 'write'
              ? 'write-full'
              : 'quota-full',
        checkedAt: Date.now(),
        readsOk: false,
        errorMessage: err instanceof Error ? err.message : String(err || ''),
      };
    }

    const msg = err instanceof Error ? err.message : String(err || '');
    const lower = msg.toLowerCase();
    if (
      msg.includes('NETWORK_TIMEOUT') ||
      lower.includes('failed to fetch') ||
      lower.includes('network') ||
      lower.includes('offline')
    ) {
      return {
        status: 'offline',
        checkedAt: Date.now(),
        readsOk: false,
      };
    }

    return {
      status: 'error',
      checkedAt: Date.now(),
      readsOk: false,
      errorMessage: msg,
    };
  }
}

export function isAnonymousAuthDisabledError(errOrMessage: unknown): boolean {
  if (isFirestoreQuotaExceededError(errOrMessage)) return false;
  const code =
    typeof errOrMessage === 'object' && errOrMessage !== null && 'code' in errOrMessage
      ? String((errOrMessage as { code?: unknown }).code || '')
      : '';
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : '';
  return (
    code === 'auth/admin-restricted-operation' ||
    code === 'auth/operation-not-allowed' ||
    raw.includes('auth/admin-restricted-operation') ||
    raw.includes('auth/operation-not-allowed') ||
    raw.includes('"Anonymous" sign-in')
  );
}

export function formatFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const raw = err instanceof Error ? err.message : String(err || '');

  if (isFirestoreQuotaExceededError(err)) {
    markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
    return 'Firebase Free Daily Read/Write Quota aaj ke liye poora ho gaya hai. Quota kal apne aap reset ho jayega, ya turant chalu karne ke liye neeche button se database upgrade karein.';
  }
  if (
    code === 'auth/admin-restricted-operation' ||
    code === 'auth/operation-not-allowed' ||
    raw.includes('auth/admin-restricted-operation') ||
    raw.includes('auth/operation-not-allowed')
  ) {
    return 'Direct ID + Password Login ON karne ke liye Admin ko Firebase Console me 1 baar "Anonymous" sign-in Enable karna hoga (sirf 10 second ka 1-time setting). Neeche button par tap karein.';
  }
  if (code === 'auth/unauthorized-domain' || raw.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `auth/unauthorized-domain: Is app ka domain (${host}) Firebase Authorized domains me add karna hoga. Neeche "Copy Domain" aur "Open Firebase Settings" se 10 second me allow kar dein.`;
  }
  if (code === 'auth/popup-blocked') {
    return 'Browser ne Google Login popup block kar diya hai. Neeche "Open Direct in Safari / Chrome" button dabakar direct browser me login karein — phir kabhi logout nahi hoga.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google Login window band ho gayi. Agar "The requested action is invalid" dikha, to neeche "Open Direct in Safari / Chrome" button se direct Safari/Chrome me khol kar login karein.';
  }
  if (raw.includes('NETWORK_TIMEOUT')) {
    return raw.replace(/^NETWORK_TIMEOUT:\s*/, '');
  }
  if (code === 'auth/network-request-failed' || raw.toLowerCase().includes('client is offline')) {
    return 'Internet connection slow ya offline hai. Network check karke dubara try karein.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/internal-error') {
    return 'Is in-app browser / preview me Google popup support nahi ho raha. Neeche "Open Direct in Safari / Chrome" se app kholein aur 1 baar login karein.';
  }
  return raw.replace(/^[A-Z_]+:\s*/, '') || 'Login failed.';
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  if (isFirestoreQuotaExceededError(error)) {
    markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(error));
  }
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let isPageUnloading = false;
if (typeof window !== 'undefined') {
  const markUnloading = () => {
    isPageUnloading = true;
  };
  window.addEventListener('pagehide', markUnloading);
  window.addEventListener('beforeunload', markUnloading);
}

function markConnectionVerified(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('kk-fb-conn-ok:v1', '1');
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
}

async function testConnection(retryAttempt = 0): Promise<void> {
  if (isPageUnloading) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  try {
    if (typeof window !== 'undefined') {
      if (window.sessionStorage.getItem('kk-fb-conn-ok:v1') === '1') {
        return;
      }
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    recordFirestoreReadUnits(512, 1, 'other');
    markConnectionVerified();
  } catch (error) {
    if (isPageUnloading) return;
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    // A permission-denied or not-found response confirms the live Firestore backend responded
    if (code === 'permission-denied' || code === 'not-found' || code === 'unauthenticated') {
      recordFirestoreReadUnits(512, 1, 'other');
      markConnectionVerified();
      return;
    }
    if (error instanceof Error && error.message.includes('the client is offline')) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      // Retry once after a short delay to avoid false alarms during transient mobile network handoffs
      if (retryAttempt < 1) {
        window.setTimeout(() => {
          void testConnection(retryAttempt + 1);
        }, 2000);
        return;
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}

// Note: Do NOT call recoverFirestoreNetwork() (disableNetwork + enableNetwork) on boot or every
// window 'online' event — with memoryLocalCache(), tearing down the transport aborts active
// Watch streams (causing code=unavailable) and forces listeners to re-download collections.
// Firestore's SDK already reconnects automatically without discarding active watch targets.

void testConnection();
