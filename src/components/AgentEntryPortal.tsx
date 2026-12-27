import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Unlock,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createBlankRows, createEmptyAppState, createEmptyRow } from '../data/initialState';
import {
  formatDateDDMMYYYY,
  formatINR,
  isMyChoiceName,
  processSessionRows,
  round2,
} from '../engine/calculations';
import {
  auth,
  clearFirestoreQuotaCooldown,
  getFirestoreDailyUsage,
  isFirestoreQuotaCooldownActive,
  isFirestoreQuotaExceededError,
  markFirestoreQuotaExceeded,
  subscribeFirestoreDailyUsage,
} from '../firebase';
import {
  AgentTeamPreviewRow,
  CloudAgencyDoc,
  CloudAgentDoc,
  CloudAgentSheetDoc,
  CloudAgentSyncPreviewDoc,
  CloudPublicAnnouncement,
  fetchAgentAccountOnce,
  fetchAgentSyncPreviewOnce,
  recordAgentAppCloseKeepalive,
  recordAgentAppOpen,
  AGENT_SHEET_MAX_ROWS,
  sanitizeSheetEntriesForCloud,
  saveAgentOwnSheet,
  serializeSheetEntries,
  subscribeAgentPortal,
  toggleAgentEditUnlockedCloud,
  unpackAgentPreviewString,
} from '../services/cloudSync';
import {
  connectAgentLiveRelay,
  relayPushAgentSheet,
  relayReportQuotaUsage,
  relayToggleAgentEditUnlocked,
} from '../services/liveRelay';
import {
  AgencyConfig,
  ComputedTicketRow,
  SessionComputation,
  SessionId,
  TicketEntryRow,
} from '../types/ledger';
import {
  getAgentSessionLockStatus,
  getIstClockParts,
  type SessionLockStatus,
} from '../utils/sessionLock';
import { AppSounds } from '../utils/sound';
import { applyDocumentTheme } from '../utils/theme';
import { AnnouncementBanner } from './AnnouncementBanner';
import { AuroraLiveBackdrop } from './AuroraLiveBackdrop';
import { SessionSheetView } from './SessionSheetView';

interface AgentPortalBootCache {
  agency: CloudAgencyDoc | null;
  agent: CloudAgentDoc | null;
  entries: Record<SessionId, TicketEntryRow[]>;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  date: string;
  savedAt: number;
  hasUnsavedLocal?: boolean;
  dirtySessions?: SessionId[];
  syncedRowIds?: Record<SessionId, string[]>;
}

function getAgentBootCacheKey(agencyId: string, agentId: string): string {
  return `kk-agent-portal-boot-v1:${agencyId}:${agentId}`;
}

function readAgentBootCache(agencyId: string, agentId: string): AgentPortalBootCache | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getAgentBootCacheKey(agencyId, agentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AgentPortalBootCache>;
    if (!parsed || !parsed.agent) return null;
    return {
      agency: parsed.agency ?? null,
      agent: parsed.agent,
      entries: {
        '1PM':
          Array.isArray(parsed.entries?.['1PM']) && parsed.entries['1PM'].length > 0
            ? parsed.entries['1PM']
            : createBlankRows(1),
        '6PM':
          Array.isArray(parsed.entries?.['6PM']) && parsed.entries['6PM'].length > 0
            ? parsed.entries['6PM']
            : createBlankRows(1),
        '8PM':
          Array.isArray(parsed.entries?.['8PM']) && parsed.entries['8PM'].length > 0
            ? parsed.entries['8PM']
            : createBlankRows(1),
      },
      sellerNames: Array.isArray(parsed.sellerNames) ? parsed.sellerNames : [],
      itemOptions: Array.isArray(parsed.itemOptions) && parsed.itemOptions.length > 0
        ? parsed.itemOptions
        : ['M5', 'M10', 'M15', 'M20', 'D5', 'D10', 'D15', 'D20', 'E5', 'E10', 'E15', 'E20'],
      limitThreshold: typeof parsed.limitThreshold === 'number' ? parsed.limitThreshold : 10,
      date: typeof parsed.date === 'string' ? parsed.date : parsed.agency?.date || '',
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      hasUnsavedLocal: Boolean(parsed.hasUnsavedLocal),
      dirtySessions: Array.isArray(parsed.dirtySessions)
        ? parsed.dirtySessions.filter((s): s is SessionId => s === '1PM' || s === '6PM' || s === '8PM')
        : undefined,
      syncedRowIds:
        parsed.syncedRowIds && typeof parsed.syncedRowIds === 'object'
          ? {
              '1PM': Array.isArray(parsed.syncedRowIds['1PM']) ? parsed.syncedRowIds['1PM'] : [],
              '6PM': Array.isArray(parsed.syncedRowIds['6PM']) ? parsed.syncedRowIds['6PM'] : [],
              '8PM': Array.isArray(parsed.syncedRowIds['8PM']) ? parsed.syncedRowIds['8PM'] : [],
            }
          : undefined,
    };
  } catch {
    return null;
  }
}

function writeAgentBootCache(
  agencyId: string,
  agentId: string,
  cache: Omit<AgentPortalBootCache, 'savedAt'>
) {
  if (typeof window === 'undefined' || !cache.agent) return;
  try {
    const payload: AgentPortalBootCache = {
      ...cache,
      savedAt: Date.now(),
    };
    window.localStorage.setItem(getAgentBootCacheKey(agencyId, agentId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function isRowBlank(r: TicketEntryRow): boolean {
  return (
    !r.name.trim() &&
    !r.item.trim() &&
    !r.start.trim() &&
    !r.end.trim() &&
    !r.qtyOverride.trim() &&
    !r.rangeOverride.trim()
  );
}

function normalizeAgentRows(rows: TicketEntryRow[]): TicketEntryRow[] {
  const list = Array.isArray(rows) ? rows : [];
  const lastRow = list.length > 0 ? list[list.length - 1] : null;
  const trailingBlank = lastRow && isRowBlank(lastRow) ? lastRow : createEmptyRow();
  const nonBlank = list.filter((r) => !isRowBlank(r));
  return [...nonBlank, trailingBlank];
}

function computeResolvedNames(rows: TicketEntryRow[]): string[] {
  let lastValidName = '';
  return rows.map((row) => {
    const currName = row.name.trim();
    if (currName !== '') {
      lastValidName = currName;
    }
    const hasRealData =
      row.item.trim() !== '' || row.start.trim() !== '' || row.end.trim() !== '';
    return currName !== '' ? currName : hasRealData ? lastValidName : '';
  });
}

function preserveInheritedNamesAndCompact(
  prevRows: TicketEntryRow[],
  nextRows: TicketEntryRow[],
  explicitlyClearedNameIds?: Set<string>
): TicketEntryRow[] {
  const prevResolved = computeResolvedNames(prevRows);
  const prevResolvedById = new Map<string, string>();
  prevRows.forEach((r, idx) => {
    prevResolvedById.set(r.id, prevResolved[idx]);
  });

  let currentDonor = '';
  const adjusted = nextRows.map((row) => {
    if (isRowBlank(row)) return row;
    const currName = row.name.trim();
    if (currName !== '') {
      currentDonor = currName;
      return row;
    }
    if (explicitlyClearedNameIds?.has(row.id)) {
      return row;
    }
    const expectedName = prevResolvedById.get(row.id) || '';
    if (expectedName && currentDonor.toUpperCase() !== expectedName.toUpperCase()) {
      currentDonor = expectedName;
      return { ...row, name: expectedName };
    }
    return row;
  });

  return normalizeAgentRows(adjusted);
}

interface AgentEntryPortalProps {
  uid: string;
  agencyId: string;
  agentId: string;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onSignOut: () => Promise<void>;
  adminPreviewMode?: boolean;
  onExitAdminPreview?: () => void;
  announcement?: CloudPublicAnnouncement | null;
}

export type AgentPortalTab = 'Dashboard' | SessionId;

const AGENT_SESSION_TABS: Array<{ id: SessionId; label: string; shortLabel: string }> = [
  { id: '1PM', label: '1PM Morning', shortLabel: '1PM' },
  { id: '6PM', label: '6PM Day', shortLabel: '6PM' },
  { id: '8PM', label: '8PM Evening', shortLabel: '8PM' },
];

export function AgentEntryPortal({
  uid,
  agencyId,
  agentId,
  soundEnabled,
  onToggleSound,
  onSignOut,
  adminPreviewMode = false,
  onExitAdminPreview,
  announcement = null,
}: AgentEntryPortalProps) {
  const initialBootCache = useMemo(
    () => (adminPreviewMode ? null : readAgentBootCache(agencyId, agentId)),
    [agencyId, agentId, adminPreviewMode]
  );

  const [activeTab, setActiveTab] = useState<AgentPortalTab>('Dashboard');
  const [activeSession, setActiveSession] = useState<SessionId>('1PM');
  const selectPortalTab = useCallback((tab: AgentPortalTab) => {
    setActiveTab(tab);
    if (tab !== 'Dashboard') {
      setActiveSession(tab);
    }
    if (dirtyLocalRef.current && !isFirestoreQuotaCooldownActive()) {
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      void flushCloudSaveRef.current?.(latestEntriesRef.current);
    }
  }, []);
  const [agency, setAgency] = useState<CloudAgencyDoc | null>(() => initialBootCache?.agency ?? null);
  const [agencyHydrated, setAgencyHydrated] = useState(false);
  const [agent, setAgent] = useState<CloudAgentDoc | null>(() => initialBootCache?.agent ?? null);
  const [sheetExists, setSheetExists] = useState(false);
  const [sheetHydrated, setSheetHydrated] = useState(false);
  const [sellerNames, setSellerNames] = useState<string[]>(
    () => initialBootCache?.sellerNames ?? []
  );
  const [itemOptions, setItemOptions] = useState<string[]>(
    () =>
      initialBootCache?.itemOptions ?? [
        'M5', 'M10', 'M15', 'M20',
        'D5', 'D10', 'D15', 'D20',
        'E5', 'E10', 'E15', 'E20',
      ]
  );
  const [limitThreshold, setLimitThreshold] = useState<number>(
    () => initialBootCache?.limitThreshold ?? 10
  );
  const [previewDoc, setPreviewDoc] = useState<CloudAgentSyncPreviewDoc | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const lastPreviewFetchedAtRef = useRef<number>(0);
  const [loading, setLoading] = useState(() => !initialBootCache?.agent);
  const [revokedReason, setRevokedReason] = useState('');
  const [portalRetryNonce, setPortalRetryNonce] = useState(0);
  const [syncState, setSyncState] = useState<'synced' | 'saving' | 'error'>('synced');
  const [syncErrorMsg, setSyncErrorMsg] = useState<string>('');
  const [teamPanelOpen, setTeamPanelOpen] = useState(false);
  const [teamSearch, setTeamSearch] = useState('');

  const [entries, setEntries] = useState<Record<SessionId, TicketEntryRow[]>>(
    () =>
      initialBootCache?.entries ?? {
        '1PM': createBlankRows(1),
        '6PM': createBlankRows(1),
        '8PM': createBlankRows(1),
      }
  );
  const [recentlyPastedIds, setRecentlyPastedIds] = useState<Record<SessionId, string[]>>({
    '1PM': [],
    '6PM': [],
    '8PM': [],
  });
  const [sessionHistory, setSessionHistory] = useState<
    Record<SessionId, { undo: TicketEntryRow[][]; redo: TicketEntryRow[][] }>
  >({
    '1PM': { undo: [], redo: [] },
    '6PM': { undo: [], redo: [] },
    '8PM': { undo: [], redo: [] },
  });

  const agencyRef = useRef<CloudAgencyDoc | null>(agency);
  agencyRef.current = agency;
  const agentRef = useRef<CloudAgentDoc | null>(agent);
  agentRef.current = agent;
  const sheetExistsRef = useRef(sheetExists);
  sheetExistsRef.current = sheetExists;
  const sellerNamesRef = useRef(sellerNames);
  sellerNamesRef.current = sellerNames;
  const itemOptionsRef = useRef(itemOptions);
  itemOptionsRef.current = itemOptions;
  const limitThresholdRef = useRef(limitThreshold);
  limitThresholdRef.current = limitThreshold;

  const dirtyLocalRef = useRef(
    !adminPreviewMode && Boolean(initialBootCache?.hasUnsavedLocal)
  );
  const lastLocalEditAtRef = useRef<number>(
    !adminPreviewMode && initialBootCache?.hasUnsavedLocal
      ? initialBootCache.savedAt || Date.now()
      : 0
  );
  const lastLocalEditAtBySessionRef = useRef<Record<SessionId, number>>({
    '1PM':
      !adminPreviewMode &&
      initialBootCache?.hasUnsavedLocal &&
      (!initialBootCache.dirtySessions || initialBootCache.dirtySessions.includes('1PM'))
        ? initialBootCache.savedAt || Date.now()
        : 0,
    '6PM':
      !adminPreviewMode &&
      initialBootCache?.hasUnsavedLocal &&
      (!initialBootCache.dirtySessions || initialBootCache.dirtySessions.includes('6PM'))
        ? initialBootCache.savedAt || Date.now()
        : 0,
    '8PM':
      !adminPreviewMode &&
      initialBootCache?.hasUnsavedLocal &&
      (!initialBootCache.dirtySessions || initialBootCache.dirtySessions.includes('8PM'))
        ? initialBootCache.savedAt || Date.now()
        : 0,
  });
  const lastSerializedRef = useRef('');
  const prevRemoteSigRef = useRef('');
  const prevRemoteDateRef = useRef('');
  const recentSelfSavedSigsRef = useRef<Set<string>>(new Set());
  const localDeletedRowIdsRef = useRef<Map<string, number>>(new Map());
  const lastRemoteSessionSigsRef = useRef<Record<SessionId, string>>({
    '1PM': '',
    '6PM': '',
    '8PM': '',
  });
  const lastRemoteRowIdsBySessionRef = useRef<Record<SessionId, Set<string>>>({
    '1PM': new Set(initialBootCache?.syncedRowIds?.['1PM'] || []),
    '6PM': new Set(initialBootCache?.syncedRowIds?.['6PM'] || []),
    '8PM': new Set(initialBootCache?.syncedRowIds?.['8PM'] || []),
  });
  const lastSheetDateRef = useRef<string>('');
  const entriesDateRef = useRef<string>(
    initialBootCache?.date || initialBootCache?.agency?.date || ''
  );
  const pendingSaveTimerRef = useRef<number | null>(null);
  const relayPushTimerRef = useRef<number | null>(null);
  const lastRelaySigRef = useRef<string>('');
  const autoRetryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef<number>(0);
  const pendingDirtySessionsRef = useRef<Set<SessionId>>(
    new Set(
      !adminPreviewMode && initialBootCache?.hasUnsavedLocal && initialBootCache.dirtySessions
        ? initialBootCache.dirtySessions
        : []
    )
  );
  const sellerOnlyDirtySessionsRef = useRef<Set<SessionId>>(new Set());
  const inFlightSaveRef = useRef<boolean>(false);
  const inFlightStartedAtRef = useRef<number>(0);
  const saveTokenRef = useRef<number>(0);
  const sessionEditRevRef = useRef<Record<SessionId, number>>({
    '1PM': 0,
    '6PM': 0,
    '8PM': 0,
  });
  const firstPendingEditAtRef = useRef<number>(0);
  const lastCloudSaveAtRef = useRef<number>(0);
  const queuedFlushAfterFlightRef = useRef<boolean>(false);
  const flushCloudSaveRef = useRef<
    ((nextEntries: Record<SessionId, TicketEntryRow[]>, targetSessionId?: SessionId) => Promise<void>) | null
  >(null);
  const latestEntriesRef = useRef<Record<SessionId, TicketEntryRow[]>>(entries);
  latestEntriesRef.current = entries;

  const recordedAppOpenForRef = useRef<string>('');
  const lastLoadedAgentKeyRef = useRef<string>('');

  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const effectiveBillingDate = agency?.date || entriesDateRef.current || getIstClockParts(new Date(nowTick)).isoDate;
  const sessionLockMap = useMemo<Record<SessionId, SessionLockStatus>>(() => {
    const now = new Date(nowTick);
    return {
      '1PM': getAgentSessionLockStatus('1PM', effectiveBillingDate, now),
      '6PM': getAgentSessionLockStatus('6PM', effectiveBillingDate, now),
      '8PM': getAgentSessionLockStatus('8PM', effectiveBillingDate, now),
    };
  }, [effectiveBillingDate, nowTick]);

  const [unlockToggleBusy, setUnlockToggleBusy] = useState(false);
  const isUnlockedByAdmin = Boolean(agent?.editUnlockedAfterCutoff);
  const canBypassSessionLock = isUnlockedByAdmin;

  const handleToggleAdminEditUnlocked = useCallback(async () => {
    const currentAgent = agentRef.current;
    if (!adminPreviewMode || !currentAgent || unlockToggleBusy) return;
    const nextUnlocked = !Boolean(currentAgent.editUnlockedAfterCutoff);
    AppSounds.tap();
    setUnlockToggleBusy(true);
    const optimisticAgent: CloudAgentDoc = {
      ...currentAgent,
      editUnlockedAfterCutoff: nextUnlocked,
    };
    agentRef.current = optimisticAgent;
    setAgent(optimisticAgent);
    try {
      await Promise.allSettled([
        relayToggleAgentEditUnlocked({
          agencyId,
          agentId,
          unlocked: nextUnlocked,
        }),
        isFirestoreQuotaCooldownActive()
          ? Promise.resolve()
          : toggleAgentEditUnlockedCloud(currentAgent, nextUnlocked),
      ]);
    } finally {
      setUnlockToggleBusy(false);
    }
  }, [adminPreviewMode, agencyId, agentId, unlockToggleBusy]);

  const isSessionEditLocked = useCallback(
    (sid: SessionId): boolean => !canBypassSessionLock && sessionLockMap[sid].isLocked,
    [canBypassSessionLock, sessionLockMap]
  );

  // Live clock evaluator (zero stale closure inside debounced timers / retry callbacks)
  const isSessionEditLockedLive = useCallback(
    (sid: SessionId): boolean => {
      if (canBypassSessionLock) return false;
      const now = new Date();
      const targetDate =
        entriesDateRef.current || agencyRef.current?.date || getIstClockParts(now).isoDate;
      return getAgentSessionLockStatus(sid, targetDate, now).isLocked;
    },
    [canBypassSessionLock]
  );

  // Apply Agency theme cleanly whenever agency doc updates
  useEffect(() => {
    applyDocumentTheme(agency?.theme);
  }, [agency?.theme]);

  // Persist boot cache locally for zero-flash reloads (never pollute localStorage during Admin Preview)
  useEffect(() => {
    if (adminPreviewMode || !agent) return;
    writeAgentBootCache(agencyId, agentId, {
      agency,
      agent,
      entries,
      sellerNames,
      itemOptions,
      limitThreshold,
      date: entriesDateRef.current || agency?.date || '',
      hasUnsavedLocal: dirtyLocalRef.current,
      dirtySessions: Array.from(pendingDirtySessionsRef.current),
      syncedRowIds: {
        '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
        '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
        '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
      },
    });
  }, [adminPreviewMode, agencyId, agentId, agency, agent, entries, sellerNames, itemOptions, limitThreshold, syncState]);

  // Live App-Open & Close Presence for Share Admin (Entry Agent):
  // - Records `lastOpenedAt` immediately on open, on foreground wake, and every 2m while visible.
  // - Records `lastClosedAt` immediately via keepalive REST commit when app is hidden/switched/closed
  //   so Admin stops seeing "Open Now" right away.
  const latestAgentOpenCountRef = useRef<number>(0);
  latestAgentOpenCountRef.current = Math.max(
    latestAgentOpenCountRef.current,
    Number(agent?.openCount) || 0
  );
  const isAgentActiveForOpen = Boolean(agent && agent.active !== false);
  useEffect(() => {
    if (adminPreviewMode || !uid || !agencyId || !agentId || !isAgentActiveForOpen) return;

    let cancelled = false;
    let retryTimer: number | null = null;
    let cachedIdToken = '';
    let wasHiddenSinceLastOpen = false;

    const refreshCachedToken = () => {
      const user = auth.currentUser;
      if (!user) return;
      void user
        .getIdToken()
        .then((tok) => {
          if (!cancelled && tok) cachedIdToken = tok;
        })
        .catch(() => {});
    };
    refreshCachedToken();

    const pingOpen = (
      minIntervalMs: number,
      incrementCount: boolean,
      allowRetry = false,
      force = false
    ) => {
      if (cancelled || document.visibilityState === 'hidden' || navigator.onLine === false) return;
      const baseCount = latestAgentOpenCountRef.current;
      const nextCount = incrementCount ? baseCount + 1 : Math.max(1, baseCount);
      void recordAgentAppOpen(agencyId, agentId, nextCount, { minIntervalMs, force }).then((ok) => {
        if (ok) {
          wasHiddenSinceLastOpen = false;
          if (incrementCount) {
            latestAgentOpenCountRef.current = nextCount;
          }
        } else if (allowRetry && !cancelled) {
          retryTimer = window.setTimeout(() => {
            pingOpen(minIntervalMs, incrementCount, false, force);
          }, 5000);
        }
      });
    };

    const pingCloseKeepalive = () => {
      if (cancelled) return;
      wasHiddenSinceLastOpen = true;
      if (cachedIdToken) {
        recordAgentAppCloseKeepalive(agencyId, agentId, cachedIdToken);
      }
    };

    const marker = `${agencyId}:${agentId}:${uid}`;
    if (recordedAppOpenForRef.current !== marker) {
      recordedAppOpenForRef.current = marker;
      pingOpen(15_000, true, true, true);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        pingCloseKeepalive();
      } else if (document.visibilityState === 'visible') {
        refreshCachedToken();
        const shouldForce = wasHiddenSinceLastOpen;
        pingOpen(shouldForce ? 5_000 : 90_000, true, false, shouldForce);
      }
    };
    const onWake = () => {
      if (document.visibilityState === 'visible') {
        refreshCachedToken();
        const shouldForce = wasHiddenSinceLastOpen;
        pingOpen(shouldForce ? 5_000 : 90_000, true, false, shouldForce);
      }
    };
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted || wasHiddenSinceLastOpen) {
        refreshCachedToken();
        pingOpen(5_000, true, false, true);
      }
    };
    const onPageHide = () => {
      pingCloseKeepalive();
    };
    const heartbeatId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        pingOpen(90_000, false);
      }
    }, 2 * 60 * 1000);
    const tokenRefreshId = window.setInterval(refreshCachedToken, 30 * 60 * 1000);

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      window.clearInterval(heartbeatId);
      window.clearInterval(tokenRefreshId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
    };
  }, [adminPreviewMode, agencyId, agentId, uid, isAgentActiveForOpen]);

  // Real-time cloud subscriptions
  useEffect(() => {
    const agentKey = `${agencyId}:${agentId}`;
    const isAgentSwitch = lastLoadedAgentKeyRef.current !== agentKey;
    if (isAgentSwitch) {
      lastLoadedAgentKeyRef.current = agentKey;
      const cached = adminPreviewMode ? null : readAgentBootCache(agencyId, agentId);
      setRevokedReason('');
      setAgencyHydrated(false);
      setSheetExists(false);
      setSheetHydrated(false);
      setActiveSession('1PM');
      if (cached?.agent) {
        setAgency(cached.agency);
        setAgent(cached.agent);
        setEntries(cached.entries);
        setSellerNames(cached.sellerNames);
        setItemOptions(cached.itemOptions);
        setLimitThreshold(cached.limitThreshold);
        latestEntriesRef.current = cached.entries;
        entriesDateRef.current = cached.date || cached.agency?.date || '';
        setLoading(false);
        const allowRecoverUnsaved = !adminPreviewMode && Boolean(cached.hasUnsavedLocal);
        dirtyLocalRef.current = allowRecoverUnsaved;
        lastLocalEditAtRef.current = allowRecoverUnsaved ? cached.savedAt || Date.now() : 0;
        const recoveredDirty =
          allowRecoverUnsaved && Array.isArray(cached.dirtySessions) ? cached.dirtySessions : [];
        pendingDirtySessionsRef.current = new Set(recoveredDirty);
        lastLocalEditAtBySessionRef.current = {
          '1PM':
            allowRecoverUnsaved && (recoveredDirty.length === 0 || recoveredDirty.includes('1PM'))
              ? cached.savedAt || Date.now()
              : 0,
          '6PM':
            allowRecoverUnsaved && (recoveredDirty.length === 0 || recoveredDirty.includes('6PM'))
              ? cached.savedAt || Date.now()
              : 0,
          '8PM':
            allowRecoverUnsaved && (recoveredDirty.length === 0 || recoveredDirty.includes('8PM'))
              ? cached.savedAt || Date.now()
              : 0,
        };
        if (allowRecoverUnsaved) {
          setSyncState('error');
          setSyncErrorMsg('Pichhli entries phone me safe hain — cloud par bhejne ke liye Retry dabayein.');
        }
      } else {
        const blank = {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        };
        setAgent(null);
        setEntries(blank);
        latestEntriesRef.current = blank;
        entriesDateRef.current = '';
        setLoading(true);
      dirtyLocalRef.current = false;
      lastLocalEditAtRef.current = 0;
      pendingDirtySessionsRef.current.clear();
      sellerOnlyDirtySessionsRef.current.clear();
      lastLocalEditAtBySessionRef.current = { '1PM': 0, '6PM': 0, '8PM': 0 };
      }
      setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
      setSessionHistory({
        '1PM': { undo: [], redo: [] },
        '6PM': { undo: [], redo: [] },
        '8PM': { undo: [], redo: [] },
      });
      lastSerializedRef.current = '';
      prevRemoteSigRef.current = '';
      prevRemoteDateRef.current = '';
      recentSelfSavedSigsRef.current.clear();
      localDeletedRowIdsRef.current.clear();
      lastSheetDateRef.current = '';
      lastRemoteSessionSigsRef.current = { '1PM': '', '6PM': '', '8PM': '' };
      lastRemoteRowIdsBySessionRef.current = {
        '1PM': new Set(cached?.syncedRowIds?.['1PM'] || []),
        '6PM': new Set(cached?.syncedRowIds?.['6PM'] || []),
        '8PM': new Set(cached?.syncedRowIds?.['8PM'] || []),
      };
    }

    if (!uid) return;

    let cancelled = false;
    let receivedAgent = false;

    const resetLocalToCleanEntries = (
      nextDate: string,
      next1: TicketEntryRow[],
      next6: TicketEntryRow[],
      next8: TicketEntryRow[],
      nextSig: string,
      meta?: {
        sellerNames?: string[];
        itemOptions?: string[];
        limitThreshold?: number;
      }
    ) => {
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      if (autoRetryTimerRef.current !== null) {
        window.clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      pendingDirtySessionsRef.current.clear();
      sellerOnlyDirtySessionsRef.current.clear();
      dirtyLocalRef.current = false;
      lastLocalEditAtRef.current = 0;
      lastLocalEditAtBySessionRef.current = { '1PM': 0, '6PM': 0, '8PM': 0 };
      queuedFlushAfterFlightRef.current = false;
      lastSerializedRef.current = nextSig;
      if (nextDate) {
        entriesDateRef.current = nextDate;
      }
      const nextEntriesObj: Record<SessionId, TicketEntryRow[]> = {
        '1PM': next1,
        '6PM': next6,
        '8PM': next8,
      };
      latestEntriesRef.current = nextEntriesObj;
      setEntries(nextEntriesObj);
      setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
      setSessionHistory({
        '1PM': { undo: [], redo: [] },
        '6PM': { undo: [], redo: [] },
        '8PM': { undo: [], redo: [] },
      });
      setSyncState('synced');
      setSyncErrorMsg('');
      if (!adminPreviewMode && agentRef.current) {
        writeAgentBootCache(agencyId, agentId, {
          agency: agencyRef.current,
          agent: agentRef.current,
          entries: nextEntriesObj,
          sellerNames: meta?.sellerNames ?? sellerNamesRef.current,
          itemOptions: meta?.itemOptions ?? itemOptionsRef.current,
          limitThreshold: meta?.limitThreshold ?? limitThresholdRef.current,
          date: nextDate || agencyRef.current?.date || '',
          hasUnsavedLocal: false,
          dirtySessions: [],
          syncedRowIds: {
            '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
            '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
            '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
          },
        });
      }
    };

    const handleAgencyDoc = (docData: CloudAgencyDoc | null) => {
      setAgencyHydrated(true);
      if (!docData) {
        setAgency(null);
        return;
      }
      agencyRef.current = docData;
      setAgency(docData);
      if (Array.isArray(docData.itemOptions) && docData.itemOptions.length > 0) {
        setItemOptions(docData.itemOptions);
      }
      if (typeof docData.limitThreshold === 'number' && docData.limitThreshold >= 1) {
        setLimitThreshold(docData.limitThreshold);
      }
      // If Main Admin rolled the Agency date forward (Close Day), immediately wipe
      // yesterday's local rows & cancel any pending/retry upload so old rows can NEVER
      // overwrite the new date's cleared sheet! Also guard legacy boot caches missing `date`
      // or an earlier `onSheet` arriving before live `onAgency`.
      const localDate = entriesDateRef.current;
      const sheetDate = lastSheetDateRef.current;
      const metaUpdate = {
        itemOptions:
          Array.isArray(docData.itemOptions) && docData.itemOptions.length > 0
            ? docData.itemOptions
            : itemOptionsRef.current,
        limitThreshold:
          typeof docData.limitThreshold === 'number' && docData.limitThreshold >= 1
            ? docData.limitThreshold
            : limitThresholdRef.current,
      };
      if (
        docData.date &&
        ((localDate && docData.date > localDate) || (sheetDate && docData.date > sheetDate))
      ) {
        const emptySig = serializeSheetEntries([], [], []);
        resetLocalToCleanEntries(
          docData.date,
          createBlankRows(1),
          createBlankRows(1),
          createBlankRows(1),
          emptySig,
          metaUpdate
        );
      } else if (docData.date && !localDate) {
        const hasAnyLocalFilled = (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
          (latestEntriesRef.current[sid] || []).some((r) => !isRowBlank(r))
        );
        // Only wipe an undated legacy boot cache — NEVER wipe manual rows actively typed in this session!
        const isFreshLiveTyping = lastLocalEditAtRef.current > 0 && (
          sessionEditRevRef.current['1PM'] > 0 ||
          sessionEditRevRef.current['6PM'] > 0 ||
          sessionEditRevRef.current['8PM'] > 0
        );
        if (!isFreshLiveTyping && (hasAnyLocalFilled || dirtyLocalRef.current)) {
          const emptySig = serializeSheetEntries([], [], []);
          resetLocalToCleanEntries(
            docData.date,
            createBlankRows(1),
            createBlankRows(1),
            createBlankRows(1),
            emptySig,
            metaUpdate
          );
        } else {
          entriesDateRef.current = docData.date;
        }
      }
    };

    const handleAgentDoc = (agentDoc: CloudAgentDoc | null) => {
      receivedAgent = true;
      setAgent(agentDoc);
      if (agentDoc) {
        setRevokedReason('');
      }
      setLoading(false);
    };

    const handleSheetDoc = (sheetDoc: CloudAgentSheetDoc | null) => {
      setSheetExists(Boolean(sheetDoc));
      setSheetHydrated(true);
      if (!sheetDoc) return;

      if (Array.isArray(sheetDoc.sellerNames)) {
        setSellerNames(sheetDoc.sellerNames);
      }
      if (Array.isArray(sheetDoc.itemOptions) && sheetDoc.itemOptions.length > 0) {
        setItemOptions(sheetDoc.itemOptions);
      }
      if (typeof sheetDoc.limitThreshold === 'number' && sheetDoc.limitThreshold >= 1) {
        setLimitThreshold(sheetDoc.limitThreshold);
      }

      if (sheetDoc.date) {
        lastSheetDateRef.current = sheetDoc.date;
      }
      const activeAgencyDate = agencyRef.current?.date || '';
      // If Firestore still has a stale yesterday sheet while Agency already moved to a newer date,
      // treat it as empty for the new date so yesterday's rows never load onto today!
      const isStaleOlderSheetDoc = Boolean(
        sheetDoc.date && activeAgencyDate && sheetDoc.date < activeAgencyDate
      );

      const next1 = isStaleOlderSheetDoc ? createBlankRows(1) : normalizeAgentRows(sheetDoc.entries1PM || []);
      const next6 = isStaleOlderSheetDoc ? createBlankRows(1) : normalizeAgentRows(sheetDoc.entries6PM || []);
      const next8 = isStaleOlderSheetDoc ? createBlankRows(1) : normalizeAgentRows(sheetDoc.entries8PM || []);
      const cleanRemote1 = sanitizeSheetEntriesForCloud(next1, undefined, AGENT_SHEET_MAX_ROWS);
      const cleanRemote6 = sanitizeSheetEntriesForCloud(next6, undefined, AGENT_SHEET_MAX_ROWS);
      const cleanRemote8 = sanitizeSheetEntriesForCloud(next8, undefined, AGENT_SHEET_MAX_ROWS);
      const sig = serializeSheetEntries(cleanRemote1, cleanRemote6, cleanRemote8);
      const remoteSessionSigs: Record<SessionId, string> = {
        '1PM': serializeSheetEntries(cleanRemote1, [], []),
        '6PM': serializeSheetEntries([], cleanRemote6, []),
        '8PM': serializeSheetEntries([], [], cleanRemote8),
      };
      const prevRemoteRowIdsBySession: Record<SessionId, Set<string>> = {
        '1PM': new Set(lastRemoteRowIdsBySessionRef.current['1PM']),
        '6PM': new Set(lastRemoteRowIdsBySessionRef.current['6PM']),
        '8PM': new Set(lastRemoteRowIdsBySessionRef.current['8PM']),
      };
      lastRemoteSessionSigsRef.current = remoteSessionSigs;
      lastRemoteRowIdsBySessionRef.current = {
        '1PM': new Set(cleanRemote1.map((r) => r.id)),
        '6PM': new Set(cleanRemote6.map((r) => r.id)),
        '8PM': new Set(cleanRemote8.map((r) => r.id)),
      };
      const emptySig = serializeSheetEntries([], [], []);
      const isRemoteEmpty = sig === emptySig;
      const prevRemoteSig = prevRemoteSigRef.current;
      const prevRemoteDate = prevRemoteDateRef.current;
      prevRemoteSigRef.current = sig;
      if (sheetDoc.date) {
        prevRemoteDateRef.current = sheetDoc.date;
      }

      const localEntriesDate = entriesDateRef.current;
      const hasAnyLocalFilled = (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
        (latestEntriesRef.current[sid] || []).some((r) => !isRowBlank(r))
      );

      // Admin Close Day rolled date forward -> ALWAYS wipe yesterday's 1PM/6PM/8PM rows
      const isDateRollover =
        isStaleOlderSheetDoc ||
        Boolean(localEntriesDate && sheetDoc.date && sheetDoc.date > localEntriesDate);

      if (isDateRollover) {
        const effectiveDate = isStaleOlderSheetDoc
          ? activeAgencyDate
          : sheetDoc.date || activeAgencyDate;
        resetLocalToCleanEntries(effectiveDate, next1, next6, next8, sig, {
          sellerNames: Array.isArray(sheetDoc.sellerNames)
            ? sheetDoc.sellerNames
            : sellerNamesRef.current,
          itemOptions:
            Array.isArray(sheetDoc.itemOptions) && sheetDoc.itemOptions.length > 0
              ? sheetDoc.itemOptions
              : itemOptionsRef.current,
          limitThreshold:
            typeof sheetDoc.limitThreshold === 'number' && sheetDoc.limitThreshold >= 1
              ? sheetDoc.limitThreshold
              : limitThresholdRef.current,
        });
        return;
      }

      // In Admin Preview mode, Admin IS the active editor (`uid === adminUid`), so our own echoes
      // must NEVER be treated as external Main Admin overwrites!
      const isFromMainAdmin = !adminPreviewMode && sheetDoc.updatedByUid !== uid;
      const remoteBySession: Record<SessionId, TicketEntryRow[]> = {
        '1PM': next1,
        '6PM': next6,
        '8PM': next8,
      };
      const cleanRemoteBySession: Record<SessionId, TicketEntryRow[]> = {
        '1PM': cleanRemote1,
        '6PM': cleanRemote6,
        '8PM': cleanRemote8,
      };

      const hasPendingLocalWork =
        dirtyLocalRef.current ||
        inFlightSaveRef.current ||
        pendingDirtySessionsRef.current.size > 0;

      // Never clobber active local manual edits or an in-flight upload with our own older echo snapshot!
      if (!isFromMainAdmin && hasPendingLocalWork) {
        return;
      }

      // Clean state (no unsaved local edits and no in-flight save) when Main Admin cleared the sheet:
      const isAdminClearedWhileClean =
        isRemoteEmpty &&
        isFromMainAdmin &&
        !hasPendingLocalWork &&
        (!localEntriesDate ||
          (prevRemoteSig !== '' && prevRemoteSig !== emptySig) ||
          (prevRemoteDate !== '' && sheetDoc.date !== '' && sheetDoc.date > prevRemoteDate) ||
          hasAnyLocalFilled);

      if (isAdminClearedWhileClean) {
        const effectiveDate = sheetDoc.date || activeAgencyDate;
        resetLocalToCleanEntries(effectiveDate, next1, next6, next8, sig, {
          sellerNames: Array.isArray(sheetDoc.sellerNames)
            ? sheetDoc.sellerNames
            : sellerNamesRef.current,
          itemOptions:
            Array.isArray(sheetDoc.itemOptions) && sheetDoc.itemOptions.length > 0
              ? sheetDoc.itemOptions
              : itemOptionsRef.current,
          limitThreshold:
            typeof sheetDoc.limitThreshold === 'number' && sheetDoc.limitThreshold >= 1
              ? sheetDoc.limitThreshold
              : limitThresholdRef.current,
        });
        return;
      }

      // Per-session authoritative Main Admin merge while Share Admin has unsaved local edits / in-flight save:
      // - Clean sessions apply Main Admin's snapshot immediately (so Admin clear/delete on another session lands instantly).
      // - Dirty sessions honor Admin deletions of previously-synced rows while ALWAYS preserving brand-new unsaved manual rows!
      if (hasPendingLocalWork && isFromMainAdmin) {
        const currentLocal = latestEntriesRef.current;
        const mergedEntries: Record<SessionId, TicketEntryRow[]> = {
          '1PM': currentLocal['1PM'],
          '6PM': currentLocal['6PM'],
          '8PM': currentLocal['8PM'],
        };
        const remainingDirtySessions = new Set<SessionId>();

        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          const isSessionDirty = pendingDirtySessionsRef.current.has(sid);
          if (!isSessionDirty) {
            mergedEntries[sid] = remoteBySession[sid];
            lastLocalEditAtBySessionRef.current[sid] = 0;
          } else {
            const prevSyncedIds = prevRemoteRowIdsBySession[sid];
            const remoteNowMap = new Map(cleanRemoteBySession[sid].map((r) => [r.id, r]));
            const nowMergeMs = Date.now();
            const isLocallyDeleted = (rowId: string): boolean => {
              const key = `${sid}::${rowId}`;
              const ts = localDeletedRowIdsRef.current.get(key);
              if (ts === undefined) return false;
              if (nowMergeMs - ts < 120_000) return true;
              localDeletedRowIdsRef.current.delete(key);
              return false;
            };
            const localKept = (currentLocal[sid] || []).filter((r) => {
              if (isRowBlank(r)) return false;
              // Only drop rows that were ALREADY synced previously and explicitly removed by Main Admin
              if (prevSyncedIds.has(r.id) && !remoteNowMap.has(r.id)) {
                return false;
              }
              return true;
            });
            const localKeptIds = new Set(localKept.map((r) => r.id));
            // NEVER resurrect a row that Share Admin just deleted locally (present in localDeletedRowIdsRef
            // OR already previously synced in prevSyncedIds and now absent from localKept)!
            const remoteAdditions = cleanRemoteBySession[sid].filter(
              (r) =>
                !localKeptIds.has(r.id) &&
                !prevSyncedIds.has(r.id) &&
                !isLocallyDeleted(r.id)
            );
            mergedEntries[sid] = normalizeAgentRows([...remoteAdditions, ...localKept]);
            remainingDirtySessions.add(sid);
          }
        }

        if (remainingDirtySessions.size === 0 && !inFlightSaveRef.current) {
          const effectiveDate = sheetDoc.date || activeAgencyDate;
          resetLocalToCleanEntries(
            effectiveDate,
            mergedEntries['1PM'],
            mergedEntries['6PM'],
            mergedEntries['8PM'],
            sig,
            {
              sellerNames: Array.isArray(sheetDoc.sellerNames)
                ? sheetDoc.sellerNames
                : sellerNamesRef.current,
              itemOptions:
                Array.isArray(sheetDoc.itemOptions) && sheetDoc.itemOptions.length > 0
                  ? sheetDoc.itemOptions
                  : itemOptionsRef.current,
              limitThreshold:
                typeof sheetDoc.limitThreshold === 'number' && sheetDoc.limitThreshold >= 1
                  ? sheetDoc.limitThreshold
                  : limitThresholdRef.current,
            }
          );
          return;
        }

        pendingDirtySessionsRef.current = remainingDirtySessions;
        dirtyLocalRef.current = remainingDirtySessions.size > 0;
        latestEntriesRef.current = mergedEntries;
        if (sheetDoc.date) {
          entriesDateRef.current = sheetDoc.date;
        }
        setEntries(mergedEntries);
        if (!adminPreviewMode && agentRef.current) {
          writeAgentBootCache(agencyId, agentId, {
            agency: agencyRef.current,
            agent: agentRef.current,
            entries: mergedEntries,
            sellerNames: sellerNamesRef.current,
            itemOptions: itemOptionsRef.current,
            limitThreshold: limitThresholdRef.current,
            date: sheetDoc.date || entriesDateRef.current || activeAgencyDate,
            hasUnsavedLocal: remainingDirtySessions.size > 0,
            dirtySessions: Array.from(remainingDirtySessions),
            syncedRowIds: {
              '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
              '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
              '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
            },
          });
        }
        // Make sure kept unsaved manual rows still flush promptly to Main Admin
        if (
          remainingDirtySessions.size > 0 &&
          !inFlightSaveRef.current &&
          pendingSaveTimerRef.current === null &&
          !isFirestoreQuotaCooldownActive()
        ) {
          pendingSaveTimerRef.current = window.setTimeout(() => {
            pendingSaveTimerRef.current = null;
            void flushCloudSaveRef.current?.(latestEntriesRef.current);
          }, 300);
        }
        return;
      }

      // Ignore stale WebChannel self-echoes arriving right after a completed dbLite REST save
      if (
        !isFromMainAdmin &&
        sig !== lastSerializedRef.current &&
        (recentSelfSavedSigsRef.current.has(sig) ||
          (lastCloudSaveAtRef.current > 0 && Date.now() - lastCloudSaveAtRef.current < 15_000))
      ) {
        return;
      }

      if (sig === lastSerializedRef.current && sheetDoc.date === entriesDateRef.current && (!isRemoteEmpty || !hasAnyLocalFilled)) {
        return;
      }

      lastSerializedRef.current = sig;
      lastRelaySigRef.current = '';
      if (sheetDoc.date) {
        entriesDateRef.current = sheetDoc.date;
      }
      const nextEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': next1,
        '6PM': next6,
        '8PM': next8,
      };
      latestEntriesRef.current = nextEntries;
      setEntries(nextEntries);
    };

    const unsub = subscribeAgentPortal(
      agencyId,
      agentId,
      {
        onAgency: handleAgencyDoc,
        onAgent: handleAgentDoc,
        onSheet: handleSheetDoc,
        onAccessRevoked: (reason) => {
          setRevokedReason(reason);
          setLoading(false);
        },
      },
      { allowInactive: adminPreviewMode }
    );

    // Parallel Zero-Firestore Instant Live Relay (WebSocket + SSE fallback):
    // Keeps Share Admin fully operational even when Firestore Read/Write daily limit is 0!
    const unsubRelay = connectAgentLiveRelay({
      agencyId,
      agentId,
      accessKey: agentRef.current?.accessKey || initialBootCache?.agent?.accessKey || '',
      onAgency: (relayAgency) => {
        if (cancelled) return;
        // Preserve existing winning pastes if Firestore already delivered them
        const mergedAgency: CloudAgencyDoc = agencyRef.current
          ? {
              ...agencyRef.current,
              ...relayAgency,
              winning1PM: agencyRef.current.winning1PM || relayAgency.winning1PM,
              winning6PM: agencyRef.current.winning6PM || relayAgency.winning6PM,
              winning8PM: agencyRef.current.winning8PM || relayAgency.winning8PM,
            }
          : relayAgency;
        handleAgencyDoc(mergedAgency);
      },
      onAgent: (relayAgent) => {
        if (cancelled) return;
        handleAgentDoc(relayAgent);
      },
      onSheet: (relaySheet) => {
        if (cancelled) return;
        handleSheetDoc(relaySheet);
      },
      onPaused: (reason) => {
        if (cancelled || adminPreviewMode) return;
        setRevokedReason(reason);
        setLoading(false);
      },
    });

    const fallbackTimer = window.setTimeout(() => {
      if (cancelled || receivedAgent || isFirestoreQuotaCooldownActive()) return;
      void fetchAgentAccountOnce(agencyId, agentId).then((fetched) => {
        if (cancelled || receivedAgent || !fetched) return;
        if (!fetched.active && !adminPreviewMode) {
          setRevokedReason('Admin ne aapka Entry Agent link abhi pause kiya hua hai.');
          setLoading(false);
          return;
        }
        handleAgentDoc(fetched);
      });
    }, 12000);

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      unsub();
      unsubRelay();
    };
  }, [adminPreviewMode, agencyId, agentId, uid, portalRetryNonce]);

  // Zero-Firestore Quota Meter Reporter so Admin Settings immediately includes Share Admin reads & writes
  const agentOwnerUidForQuota = agent?.ownerUid || agency?.ownerUid || '';
  const agentNameForQuota = agent?.name || 'Share Admin';
  useEffect(() => {
    if (adminPreviewMode || !uid || !agencyId || !agentId || !agentOwnerUidForQuota) return;
    let lastQuotaSig = '';
    let lastQuotaMs = 0;
    let quotaTimer: number | null = null;

    const pushAgentQuota = () => {
      const u = getFirestoreDailyUsage();
      const sig = `${u.quotaDatePst}:${u.readUnits}:${u.writeUnits}`;
      if (sig === lastQuotaSig) return;
      lastQuotaSig = sig;
      lastQuotaMs = Date.now();
      void relayReportQuotaUsage({
        agencyId,
        ownerUid: agentOwnerUidForQuota,
        role: 'agent',
        partyId: agentId,
        label: agentNameForQuota,
        quotaDatePst: u.quotaDatePst,
        readUnits: u.readUnits,
        readOps: u.readOps,
        writeUnits: u.writeUnits,
        writeOps: u.writeOps,
        readsBySource: u.readsBySource || {},
        bySource: u.bySource || {},
        quotaExhausted: u.quotaExhausted,
        quotaExhaustedReason: u.quotaExhaustedReason,
      }).then((ok) => {
        if (!ok && lastQuotaSig === sig) lastQuotaSig = '';
      });
    };

    const unsubQuota = subscribeFirestoreDailyUsage(() => {
      const elapsed = Date.now() - lastQuotaMs;
      if (elapsed >= 25_000) {
        if (quotaTimer !== null) {
          window.clearTimeout(quotaTimer);
          quotaTimer = null;
        }
        pushAgentQuota();
      } else if (quotaTimer === null) {
        quotaTimer = window.setTimeout(() => {
          quotaTimer = null;
          pushAgentQuota();
        }, 25_000 - elapsed);
      }
    });

    return () => {
      unsubQuota();
      if (quotaTimer !== null) window.clearTimeout(quotaTimer);
    };
  }, [adminPreviewMode, uid, agencyId, agentId, agentOwnerUidForQuota, agentNameForQuota]);

  // Ultra-Low-Read On-Demand Team Preview Loader:
  // Only downloads `agentSync/preview` when Share Admin opens the Team Entries panel (or clicks Refresh),
  // cached for 60s so opening/closing repeatedly costs 0 Read Units!
  const loadTeamPreview = useCallback(
    async (force = false) => {
      if (!uid || isFirestoreQuotaCooldownActive()) return;
      if (!force && lastPreviewFetchedAtRef.current > 0 && Date.now() - lastPreviewFetchedAtRef.current < 60_000) {
        return;
      }
      setPreviewLoading(true);
      try {
        const docData = await fetchAgentSyncPreviewOnce(agencyId);
        if (docData !== null) {
          setPreviewDoc(docData);
          lastPreviewFetchedAtRef.current = Date.now();
        }
      } finally {
        setPreviewLoading(false);
      }
    },
    [agencyId, uid]
  );

  useEffect(() => {
    if (!teamPanelOpen) return;
    void loadTeamPreview(false);
  }, [teamPanelOpen, loadTeamPreview]);

  const flushCloudSave = useCallback(
    async (nextEntries: Record<SessionId, TicketEntryRow[]>, targetSessionId?: SessionId) => {
      const currentAgency = agencyRef.current;
      const currentAgent = agentRef.current;
      if (!currentAgency || !currentAgent) {
        if (!dirtyLocalRef.current) {
          setSyncState('synced');
        }
        return;
      }

      // Hard date-rollover guard: NEVER upload yesterday's (or undated legacy cache) rows onto a newer Agency date!
      if (
        currentAgency.date &&
        (!entriesDateRef.current || entriesDateRef.current < currentAgency.date)
      ) {
        pendingDirtySessionsRef.current.clear();
        sellerOnlyDirtySessionsRef.current.clear();
        dirtyLocalRef.current = false;
        firstPendingEditAtRef.current = 0;
        queuedFlushAfterFlightRef.current = false;
        entriesDateRef.current = currentAgency.date;
        const blank: Record<SessionId, TicketEntryRow[]> = {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        };
        latestEntriesRef.current = blank;
        setEntries(blank);
        setSyncState('synced');
        return;
      }

      if (targetSessionId) {
        pendingDirtySessionsRef.current.add(targetSessionId);
      }

      if (inFlightSaveRef.current) {
        // Recover automatically if a mobile network drop left an earlier Firestore write hanging > 13s
        if (Date.now() - inFlightStartedAtRef.current < 13000) {
          queuedFlushAfterFlightRef.current = true;
          return;
        }
        inFlightSaveRef.current = false;
      }

      const clean1 = sanitizeSheetEntriesForCloud(nextEntries['1PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const clean6 = sanitizeSheetEntriesForCloud(nextEntries['6PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const clean8 = sanitizeSheetEntriesForCloud(nextEntries['8PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const sig = serializeSheetEntries(clean1, clean6, clean8);
      const localSessionSigs: Record<SessionId, string> = {
        '1PM': serializeSheetEntries(clean1, [], []),
        '6PM': serializeSheetEntries([], clean6, []),
        '8PM': serializeSheetEntries([], [], clean8),
      };

      // NEVER blindly overwrite clean sessions (e.g. 1PM cleared by Main Admin) when only another session (e.g. 6PM) is dirty!
      const rawDirtySessions: SessionId[] =
        pendingDirtySessionsRef.current.size > 0
          ? Array.from(pendingDirtySessionsRef.current)
          : (['1PM', '6PM', '8PM'] as SessionId[]).filter(
              (sid) =>
                !lastRemoteSessionSigsRef.current[sid] ||
                localSessionSigs[sid] !== lastRemoteSessionSigsRef.current[sid]
            );

      const isSessionAllowedToSync = (sid: SessionId): boolean =>
        canBypassSessionLock ||
        !isSessionEditLockedLive(sid) ||
        sellerOnlyDirtySessionsRef.current.has(sid);

      // Strict IST cutoff guard: Share Admin can only push open slots, unlocked slots, or Seller-Name-only autofill changes
      const dirtySessions: SessionId[] = rawDirtySessions.filter(isSessionAllowedToSync);

      for (const sid of rawDirtySessions) {
        if (!isSessionAllowedToSync(sid)) {
          pendingDirtySessionsRef.current.delete(sid);
          sellerOnlyDirtySessionsRef.current.delete(sid);
        }
      }

      if (
        dirtySessions.length === 0 ||
        (sig === lastSerializedRef.current && pendingDirtySessionsRef.current.size === 0)
      ) {
        dirtyLocalRef.current = false;
        firstPendingEditAtRef.current = 0;
        setSyncState('synced');
        return;
      }

      const mySaveToken = ++saveTokenRef.current;
      const sentRevs: Partial<Record<SessionId, number>> = {};
      for (const s of dirtySessions) {
        sentRevs[s] = sessionEditRevRef.current[s];
      }
      const isDateAdvancingInSheet = Boolean(
        currentAgency.date &&
        lastSheetDateRef.current &&
        currentAgency.date > lastSheetDateRef.current
      );
      const effectiveTargetSessions: SessionId[] = isDateAdvancingInSheet
        ? (['1PM', '6PM', '8PM'] as SessionId[]).filter(isSessionAllowedToSync)
        : dirtySessions;
      if (effectiveTargetSessions.length === 0) {
        dirtyLocalRef.current = false;
        firstPendingEditAtRef.current = 0;
        setSyncState('synced');
        return;
      }
      // Firestore rejects writes to locked slots when editUnlockedAfterCutoff is false;
      // seller-name-only updates on closed slots are validated and persisted via Live Relay.
      const firestoreTargetSessions: SessionId[] = canBypassSessionLock
        ? effectiveTargetSessions
        : effectiveTargetSessions.filter((sid) => !isSessionEditLockedLive(sid));
      inFlightSaveRef.current = true;
      inFlightStartedAtRef.current = Date.now();
      firstPendingEditAtRef.current = 0;
      setSyncState('saving');
      setSyncErrorMsg('');

      let timeoutHandle: number | null = null;
      let relayDelivered = lastRelaySigRef.current === sig;
      try {
        const targetDate = entriesDateRef.current || currentAgency.date;

        // 1. INSTANT LIVE RELAY (0 Firestore Reads / 0 Firestore Writes):
        // Fire in parallel with Firestore when not already delivered by scheduleCloudSave's 80ms/350ms relay!
        const relayPromise = relayDelivered
          ? Promise.resolve<{ ok: boolean; paused?: boolean; slotClosed?: boolean }>({ ok: true })
          : relayPushAgentSheet({
              agencyId,
              agentId: currentAgent.agentId,
              accessKey: currentAgent.accessKey || '',
              date: targetDate,
              entries1PM: clean1,
              entries6PM: clean6,
              entries8PM: clean8,
              changedSessions: effectiveTargetSessions,
            });

        // 2. Permanent Firestore persistence in parallel when Firestore quota is available & writable
        const firestorePromise: Promise<unknown> | null =
          firestoreTargetSessions.length > 0 && !isFirestoreQuotaCooldownActive()
            ? Promise.race([
                saveAgentOwnSheet(
                  uid,
                  agencyId,
                  currentAgent,
                  targetDate,
                  sellerNamesRef.current,
                  itemOptionsRef.current,
                  limitThresholdRef.current,
                  clean1,
                  clean6,
                  clean8,
                  sheetExistsRef.current,
                  firestoreTargetSessions
                ),
                new Promise<never>((_, reject) => {
                  timeoutHandle = window.setTimeout(() => {
                    reject(new Error('Save timed out'));
                  }, 12000);
                }),
              ])
            : null;

        const [relayRes, fsResult] = await Promise.all([
          relayPromise,
          firestorePromise
            ? firestorePromise
                .then(() => ({ ok: true as const }))
                .catch((fsErr) => ({ ok: false as const, err: fsErr }))
            : Promise.resolve({ ok: false as const, err: null }),
        ]);

        if (mySaveToken !== saveTokenRef.current) return;
        if (relayRes.paused && !adminPreviewMode) {
          setRevokedReason('Admin ne aapka Share Admin link pause kar diya hai.');
          return;
        }
        if (relayRes.slotClosed) {
          for (const s of effectiveTargetSessions) {
            if (!canBypassSessionLock && isSessionEditLockedLive(s)) {
              pendingDirtySessionsRef.current.delete(s);
              sellerOnlyDirtySessionsRef.current.delete(s);
            }
          }
        }
        if (relayRes.ok) {
          relayDelivered = true;
          lastRelaySigRef.current = sig;
        }

        let firestorePendingRetry = false;
        if (firestorePromise && !fsResult.ok && fsResult.err) {
          if (isFirestoreQuotaExceededError(fsResult.err)) {
            markFirestoreQuotaExceeded();
          } else if (relayDelivered) {
            // Relay delivered in <1s, so don't scare the user — BUT DO NOT drop the Firestore write!
            // Keep dirtyLocalRef true and schedule a quiet background retry until DB confirms durability.
            firestorePendingRetry = true;
          } else {
            throw fsResult.err;
          }
        } else if (!firestorePromise && !relayDelivered) {
          throw new Error(
            firestoreTargetSessions.length === 0
              ? 'Live Relay se seller name update retry ho raha hai.'
              : 'Firebase limit full hai — Live Relay se reconnect ho raha hai.'
          );
        }

        if (mySaveToken !== saveTokenRef.current) return;

        sheetExistsRef.current = true;
        setSheetExists(true);
        if (targetDate) {
          lastSheetDateRef.current = targetDate;
        }
        let hadNewerEditsDuringFlight = false;
        const cleanBySession: Record<SessionId, TicketEntryRow[]> = {
          '1PM': clean1,
          '6PM': clean6,
          '8PM': clean8,
        };
        for (const s of dirtySessions) {
          // CRITICAL: Only mark session clean if Firestore confirmed (or quota cooldown / relay-only closed seller rename) AND user didn't edit mid-flight!
          if (!firestorePendingRetry && sessionEditRevRef.current[s] === sentRevs[s]) {
            pendingDirtySessionsRef.current.delete(s);
            sellerOnlyDirtySessionsRef.current.delete(s);
            lastRemoteSessionSigsRef.current[s] = localSessionSigs[s];
            lastRemoteRowIdsBySessionRef.current[s] = new Set(cleanBySession[s].map((r) => r.id));
          } else if (sessionEditRevRef.current[s] !== sentRevs[s]) {
            hadNewerEditsDuringFlight = true;
          }
        }
        const remainingDirty = pendingDirtySessionsRef.current.size > 0;
        dirtyLocalRef.current = remainingDirty;
        if (!firestorePendingRetry) {
          retryAttemptRef.current = 0;
        }
        lastCloudSaveAtRef.current = Date.now();

        if (!firestorePendingRetry && !remainingDirty && !hadNewerEditsDuringFlight) {
          lastSerializedRef.current = sig;
          recentSelfSavedSigsRef.current.add(sig);
          if (recentSelfSavedSigsRef.current.size > 15) {
            const oldestSig = recentSelfSavedSigsRef.current.values().next().value;
            if (oldestSig !== undefined) recentSelfSavedSigsRef.current.delete(oldestSig);
          }
        }

        if (firestorePendingRetry) {
          const attempt = Math.min(4, retryAttemptRef.current + 1);
          retryAttemptRef.current = attempt;
          const delayMs = attempt * 1500;
          if (autoRetryTimerRef.current !== null) {
            window.clearTimeout(autoRetryTimerRef.current);
          }
          autoRetryTimerRef.current = window.setTimeout(() => {
            autoRetryTimerRef.current = null;
            if (dirtyLocalRef.current && !isFirestoreQuotaCooldownActive()) {
              void flushCloudSave(latestEntriesRef.current);
            }
          }, delayMs);
        } else if ((remainingDirty || hadNewerEditsDuringFlight) && pendingSaveTimerRef.current === null) {
          queuedFlushAfterFlightRef.current = true;
        }

        if (!firestorePendingRetry && !remainingDirty && !hadNewerEditsDuringFlight && !queuedFlushAfterFlightRef.current) {
          setSyncState('synced');
          if (!adminPreviewMode && agentRef.current) {
            writeAgentBootCache(agencyId, agentId, {
              agency: agencyRef.current,
              agent: agentRef.current,
              entries: latestEntriesRef.current,
              sellerNames: sellerNamesRef.current,
              itemOptions: itemOptionsRef.current,
              limitThreshold: limitThresholdRef.current,
              date: targetDate,
              hasUnsavedLocal: false,
              dirtySessions: [],
              syncedRowIds: {
                '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
                '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
                '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
              },
            });
          }
        }
      } catch (err) {
        if (mySaveToken !== saveTokenRef.current) return;
        lastRelaySigRef.current = '';
        if (isFirestoreQuotaExceededError(err)) {
          markFirestoreQuotaExceeded();
        }
        const msg = err instanceof Error ? err.message : String(err);
        setSyncState('error');
        setSyncErrorMsg(
          msg.includes('permission') || msg.includes('PERMISSION_DENIED')
            ? 'Save permission ruki hui hai — Admin se link active check karein.'
            : 'Network slow hai — auto retry ho raha hai.'
        );
        const attempt = Math.min(4, retryAttemptRef.current + 1);
        retryAttemptRef.current = attempt;
        const delayMs = attempt * 1500;
        if (autoRetryTimerRef.current !== null) {
          window.clearTimeout(autoRetryTimerRef.current);
        }
        autoRetryTimerRef.current = window.setTimeout(() => {
          autoRetryTimerRef.current = null;
          if (dirtyLocalRef.current) {
            void flushCloudSave(latestEntriesRef.current);
          }
        }, delayMs);
      } finally {
        if (timeoutHandle !== null) {
          window.clearTimeout(timeoutHandle);
        }
        if (mySaveToken === saveTokenRef.current) {
          inFlightSaveRef.current = false;
          inFlightStartedAtRef.current = 0;
          if (queuedFlushAfterFlightRef.current) {
            queuedFlushAfterFlightRef.current = false;
            void flushCloudSave(latestEntriesRef.current);
          }
        }
      }
    },
    [adminPreviewMode, agencyId, agentId, canBypassSessionLock, isSessionEditLockedLive, uid]
  );
  flushCloudSaveRef.current = flushCloudSave;

  const scheduleCloudSave = useCallback(
    (
      nextEntries: Record<SessionId, TicketEntryRow[]>,
      changedSessionId: SessionId,
      instantDiscrete = false,
      allowSellerOnlyLocked = false
    ) => {
      if (!agentRef.current || !agencyRef.current) return;
      const canSaveChangedSession =
        canBypassSessionLock ||
        !isSessionEditLockedLive(changedSessionId) ||
        allowSellerOnlyLocked ||
        sellerOnlyDirtySessionsRef.current.has(changedSessionId);
      if (!canSaveChangedSession) return;
      const clean1 = sanitizeSheetEntriesForCloud(nextEntries['1PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const clean6 = sanitizeSheetEntriesForCloud(nextEntries['6PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const clean8 = sanitizeSheetEntriesForCloud(nextEntries['8PM'], undefined, AGENT_SHEET_MAX_ROWS);
      const sig = serializeSheetEntries(clean1, clean6, clean8);
      if (sig === lastSerializedRef.current && pendingDirtySessionsRef.current.size === 0) return;

      dirtyLocalRef.current = true;
      retryAttemptRef.current = 0;
      pendingDirtySessionsRef.current.add(changedSessionId);

      if (autoRetryTimerRef.current !== null) {
        window.clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      if (relayPushTimerRef.current !== null) {
        window.clearTimeout(relayPushTimerRef.current);
        relayPushTimerRef.current = null;
      }

      setSyncState('saving');
      setSyncErrorMsg('');
      const nowMs = Date.now();
      if (!firstPendingEditAtRef.current) {
        firstPendingEditAtRef.current = nowMs;
      }

      // 1. INSTANT LIVE RELAY PUSH (80ms on load/paste/add/delete, 300ms on inline typing — 0 Firestore Reads/Writes!)
      // Ensures Main Admin sees Share Admin's 1PM/6PM/8PM data immediately EVEN WHEN Firestore limit is 0!
      const relayDelayMs = instantDiscrete ? 80 : 300;
      relayPushTimerRef.current = window.setTimeout(() => {
        relayPushTimerRef.current = null;
        if (isFirestoreQuotaCooldownActive()) {
          // When Firestore quota is exhausted, flushCloudSave uses Instant Live Relay directly and marks synced!
          void flushCloudSave(latestEntriesRef.current, changedSessionId);
          return;
        }
        const curAgent = agentRef.current;
        const curAgency = agencyRef.current;
        if (!curAgent || !curAgency) return;
        const live = latestEntriesRef.current;
        const r1 = sanitizeSheetEntriesForCloud(live['1PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const r6 = sanitizeSheetEntriesForCloud(live['6PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const r8 = sanitizeSheetEntriesForCloud(live['8PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const liveSig = serializeSheetEntries(r1, r6, r8);
        if (liveSig === lastRelaySigRef.current) return;
        const targetDate = entriesDateRef.current || curAgency.date;
        if (curAgency.date && targetDate && targetDate < curAgency.date) return;
        const rawSentSessions = Array.from(pendingDirtySessionsRef.current);
        const canSendSid = (sid: SessionId) =>
          canBypassSessionLock ||
          !isSessionEditLockedLive(sid) ||
          sellerOnlyDirtySessionsRef.current.has(sid);
        const sentSessions = rawSentSessions.filter(canSendSid);
        const finalSentSessions =
          sentSessions.length > 0
            ? sentSessions
            : canSendSid(changedSessionId) || allowSellerOnlyLocked
              ? [changedSessionId]
              : [];
        if (finalSentSessions.length === 0) return;
        void relayPushAgentSheet({
          agencyId,
          agentId: curAgent.agentId,
          accessKey: curAgent.accessKey || '',
          date: targetDate,
          entries1PM: r1,
          entries6PM: r6,
          entries8PM: r8,
          changedSessions: finalSentSessions,
        }).then((res) => {
          if (res.paused && !adminPreviewMode) {
            setRevokedReason('Admin ne aapka Share Admin link pause kar diya hai.');
            return;
          }
          if (res.staleDate) {
            lastRelaySigRef.current = '';
            entriesDateRef.current = res.staleDate;
            return;
          }
          if (res.slotClosed) {
            for (const sid of finalSentSessions) {
              if (!canBypassSessionLock && isSessionEditLockedLive(sid)) {
                pendingDirtySessionsRef.current.delete(sid);
                sellerOnlyDirtySessionsRef.current.delete(sid);
              }
            }
            return;
          }
          if (res.ok) {
            lastRelaySigRef.current = liveSig;
            // Only mark 'synced' here if Firestore is in quota cooldown; otherwise wait for Firestore durability / flush!
            if (isFirestoreQuotaCooldownActive()) {
              const latestNow = latestEntriesRef.current;
              const latestSigNow = serializeSheetEntries(
                sanitizeSheetEntriesForCloud(latestNow['1PM'], undefined, AGENT_SHEET_MAX_ROWS),
                sanitizeSheetEntriesForCloud(latestNow['6PM'], undefined, AGENT_SHEET_MAX_ROWS),
                sanitizeSheetEntriesForCloud(latestNow['8PM'], undefined, AGENT_SHEET_MAX_ROWS)
              );
              if (latestSigNow === liveSig) {
                setSyncState('synced');
              }
            }
          } else if (!isFirestoreQuotaCooldownActive()) {
            // If Live Relay is temporarily unreachable, speed up Blaze Firestore fallback to ~300ms so Admin gets data in <=1s!
            lastRelaySigRef.current = '';
            if (pendingSaveTimerRef.current !== null) {
              window.clearTimeout(pendingSaveTimerRef.current);
            }
            pendingSaveTimerRef.current = window.setTimeout(() => {
              pendingSaveTimerRef.current = null;
              void flushCloudSave(latestEntriesRef.current, changedSessionId);
            }, 300);
          }
        });
      }, relayDelayMs);

      // 2. Fast durable Firestore backup (800ms discrete, 1500ms typing; flushes immediately on leave/background)
      if (!isFirestoreQuotaCooldownActive()) {
        const debounceMs = instantDiscrete ? 800 : 1500;
        pendingSaveTimerRef.current = window.setTimeout(() => {
          pendingSaveTimerRef.current = null;
          void flushCloudSave(latestEntriesRef.current, changedSessionId);
        }, debounceMs);
      }
    },
    [agencyId, adminPreviewMode, canBypassSessionLock, flushCloudSave, isSessionEditLockedLive]
  );

  // Auto-flush recovered unsaved cache once agency & sheet have hydrated (works via Relay even if Firestore limit is 0!)
  useEffect(() => {
    if (!agency || !agencyHydrated || !agent || !sheetHydrated || !dirtyLocalRef.current) return;
    if (pendingSaveTimerRef.current !== null || relayPushTimerRef.current !== null) return;
    const timer = window.setTimeout(() => {
      if (dirtyLocalRef.current && pendingSaveTimerRef.current === null && relayPushTimerRef.current === null) {
        void flushCloudSave(latestEntriesRef.current);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [agency, agencyHydrated, agent, sheetHydrated, flushCloudSave]);

  // Flush pending edits immediately when app is backgrounded, restored, comes back online, or unmounts
  useEffect(() => {
    const flushPendingNow = () => {
      if (!adminPreviewMode && agentRef.current) {
        writeAgentBootCache(agencyId, agentId, {
          agency: agencyRef.current,
          agent: agentRef.current,
          entries: latestEntriesRef.current,
          sellerNames: sellerNamesRef.current,
          itemOptions: itemOptionsRef.current,
          limitThreshold: limitThresholdRef.current,
          date: entriesDateRef.current || agencyRef.current?.date || '',
          hasUnsavedLocal: dirtyLocalRef.current,
          dirtySessions: Array.from(pendingDirtySessionsRef.current),
          syncedRowIds: {
            '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
            '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
            '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
          },
        });
      }
      if (!dirtyLocalRef.current) return;
      const curAgent = agentRef.current;
      const curAgency = agencyRef.current;
      if (curAgent && curAgency) {
        const live = latestEntriesRef.current;
        const r1 = sanitizeSheetEntriesForCloud(live['1PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const r6 = sanitizeSheetEntriesForCloud(live['6PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const r8 = sanitizeSheetEntriesForCloud(live['8PM'], undefined, AGENT_SHEET_MAX_ROWS);
        const targetDate = entriesDateRef.current || curAgency.date;
        if (!(curAgency.date && targetDate && targetDate < curAgency.date)) {
          const sentSessions = Array.from(pendingDirtySessionsRef.current);
          void relayPushAgentSheet(
            {
              agencyId,
              agentId: curAgent.agentId,
              accessKey: curAgent.accessKey || '',
              date: targetDate,
              entries1PM: r1,
              entries6PM: r6,
              entries8PM: r8,
              changedSessions: sentSessions.length > 0 ? sentSessions : ['1PM', '6PM', '8PM'],
            },
            true
          );
        }
      }
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      if (relayPushTimerRef.current !== null) {
        window.clearTimeout(relayPushTimerRef.current);
        relayPushTimerRef.current = null;
      }
      void flushCloudSave(latestEntriesRef.current);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingNow();
      } else if (document.visibilityState === 'visible' && dirtyLocalRef.current) {
        flushPendingNow();
      }
    };
    const handleHardLeave = () => flushPendingNow();
    const handleOnline = () => {
      if (dirtyLocalRef.current) {
        lastRelaySigRef.current = '';
        flushPendingNow();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handleHardLeave);
    window.addEventListener('beforeunload', handleHardLeave);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handleHardLeave);
      window.removeEventListener('beforeunload', handleHardLeave);
      window.removeEventListener('online', handleOnline);
      if (dirtyLocalRef.current) {
        if (pendingSaveTimerRef.current !== null) {
          window.clearTimeout(pendingSaveTimerRef.current);
          pendingSaveTimerRef.current = null;
        }
        if (relayPushTimerRef.current !== null) {
          window.clearTimeout(relayPushTimerRef.current);
          relayPushTimerRef.current = null;
        }
        void flushCloudSave(latestEntriesRef.current);
      }
    };
  }, [adminPreviewMode, agencyId, agentId, flushCloudSave]);

  const handleManualRetrySync = useCallback(() => {
    AppSounds.tap();
    clearFirestoreQuotaCooldown();
    retryAttemptRef.current = 0;
    if (inFlightSaveRef.current && Date.now() - inFlightStartedAtRef.current >= 3000) {
      inFlightSaveRef.current = false;
      inFlightStartedAtRef.current = 0;
    }
    if (autoRetryTimerRef.current !== null) {
      window.clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    if (pendingSaveTimerRef.current !== null) {
      window.clearTimeout(pendingSaveTimerRef.current);
      pendingSaveTimerRef.current = null;
    }
    void flushCloudSave(latestEntriesRef.current, activeSession);
  }, [activeSession, flushCloudSave]);

  const pushUndoSnapshot = (sessionId: SessionId, rows: TicketEntryRow[]) => {
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-24), rows.map((r) => ({ ...r }))],
        redo: [],
      },
    }));
  };

  const isSellerNameOnlyPatch = (patch: Partial<TicketEntryRow>): boolean => {
    const keys = Object.keys(patch);
    return keys.length > 0 && keys.every((k) => k === 'name');
  };

  const commitSessionRows = (
    sessionId: SessionId,
    rawNextRows: TicketEntryRow[],
    instantDiscrete = false,
    allowSellerOnlyLocked = false
  ) => {
    const locked = isSessionEditLocked(sessionId);
    if (locked && !allowSellerOnlyLocked) return;
    if (locked && allowSellerOnlyLocked) {
      sellerOnlyDirtySessionsRef.current.add(sessionId);
    } else {
      sellerOnlyDirtySessionsRef.current.delete(sessionId);
    }
    const agencyDate = agencyRef.current?.date || '';
    const localDate = entriesDateRef.current;
    // If Agency already rolled to a new date while old rows were still in state, wipe the other sessions too!
    const dateAdvanced = Boolean(agencyDate && localDate && agencyDate > localDate);
    const activeBillingDate = agencyDate || localDate;
    entriesDateRef.current = activeBillingDate;
    const normalized = normalizeAgentRows(rawNextRows);
    const prev = dateAdvanced
      ? {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        }
      : latestEntriesRef.current;
    const next = { ...prev, [sessionId]: normalized };
    const nowEdit = Date.now();
    const afterIds = new Set(normalized.filter((r) => !isRowBlank(r)).map((r) => r.id));
    for (const r of prev[sessionId] || []) {
      if (!isRowBlank(r) && !afterIds.has(r.id)) {
        localDeletedRowIdsRef.current.set(`${sessionId}::${r.id}`, nowEdit);
      }
    }
    for (const id of afterIds) {
      localDeletedRowIdsRef.current.delete(`${sessionId}::${id}`);
    }
    latestEntriesRef.current = next;
    lastLocalEditAtRef.current = nowEdit;
    lastLocalEditAtBySessionRef.current[sessionId] = nowEdit;
    sessionEditRevRef.current[sessionId] += 1;
    dirtyLocalRef.current = true;
    pendingDirtySessionsRef.current.add(sessionId);
    if (!adminPreviewMode && agentRef.current) {
      writeAgentBootCache(agencyId, agentId, {
        agency: agencyRef.current,
        agent: agentRef.current,
        entries: next,
        sellerNames: sellerNamesRef.current,
        itemOptions: itemOptionsRef.current,
        limitThreshold: limitThresholdRef.current,
        date: activeBillingDate,
        hasUnsavedLocal: true,
        dirtySessions: Array.from(pendingDirtySessionsRef.current),
        syncedRowIds: {
          '1PM': Array.from(lastRemoteRowIdsBySessionRef.current['1PM']),
          '6PM': Array.from(lastRemoteRowIdsBySessionRef.current['6PM']),
          '8PM': Array.from(lastRemoteRowIdsBySessionRef.current['8PM']),
        },
      });
    }
    scheduleCloudSave(next, sessionId, instantDiscrete, allowSellerOnlyLocked);
    setEntries(next);
  };

  const handleUpdateSessionRow = (
    sessionId: SessionId,
    rowId: string,
    patch: Partial<TicketEntryRow>
  ) => {
    const sellerOnly = isSellerNameOnlyPatch(patch);
    const locked = isSessionEditLocked(sessionId);
    if (locked && !sellerOnly) return;
    const prevRows = latestEntriesRef.current[sessionId];
    const updated = prevRows.map((r) => (r.id === rowId ? { ...r, ...patch } : r));
    commitSessionRows(sessionId, updated, locked && sellerOnly, sellerOnly);
  };

  const handleDeleteSessionRow = (sessionId: SessionId, rowId: string) => {
    if (isSessionEditLocked(sessionId)) return;
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const filtered = prevRows.filter((r) => r.id !== rowId);
    const compacted = preserveInheritedNamesAndCompact(prevRows, filtered);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleDeleteSessionRows = (sessionId: SessionId, rowIds: string[]) => {
    if (isSessionEditLocked(sessionId)) return;
    if (rowIds.length === 0) return;
    const idSet = new Set(rowIds);
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const filtered = prevRows.filter((r) => !idSet.has(r.id));
    const compacted = preserveInheritedNamesAndCompact(prevRows, filtered);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleClearSessionCells = (
    sessionId: SessionId,
    targets: Array<{
      rowId: string;
      fields: Array<'name' | 'item' | 'start' | 'end' | 'qtyOverride'>;
    }>
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    if (targets.length === 0) return;
    const map = new Map(targets.map((t) => [t.rowId, new Set(t.fields)]));
    const explicitlyClearedNameIds = new Set(
      targets.filter((t) => t.fields.includes('name')).map((t) => t.rowId)
    );
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const updated = prevRows.map((row) => {
      const fields = map.get(row.id);
      if (!fields) return row;
      const next = { ...row };
      if (fields.has('name')) next.name = '';
      if (fields.has('item')) next.item = '';
      if (fields.has('start')) next.start = '';
      if (fields.has('end')) next.end = '';
      if (fields.has('qtyOverride')) next.qtyOverride = '';
      if (fields.has('item') || fields.has('start') || fields.has('end')) {
        next.qtyOverride = '';
        next.rangeOverride = '';
      }
      return next;
    });
    const compacted = preserveInheritedNamesAndCompact(prevRows, updated, explicitlyClearedNameIds);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleBatchPatchSessionRows = (
    sessionId: SessionId,
    patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }>
  ) => {
    const sellerOnly = patches.length > 0 && patches.every((p) => isSellerNameOnlyPatch(p.patch));
    const locked = isSessionEditLocked(sessionId);
    if (locked && !sellerOnly) return;
    if (patches.length === 0) return;
    const map = new Map(patches.map((p) => [p.rowId, p.patch]));
    const prevRows = latestEntriesRef.current[sessionId];
    if (!locked) {
      pushUndoSnapshot(sessionId, prevRows);
    }
    const updated = prevRows.map((row) => {
      const p = map.get(row.id);
      if (!p) return row;
      return { ...row, ...p };
    });
    commitSessionRows(sessionId, updated, true, sellerOnly);
  };

  const handleAddRows = (sessionId: SessionId, count: number) => {
    if (isSessionEditLocked(sessionId)) return;
    const prevRows = latestEntriesRef.current[sessionId];
    commitSessionRows(sessionId, [...prevRows, ...createBlankRows(count)], false);
  };

  const handleQuickAddEntry = (
    sessionId: SessionId,
    entry: Omit<TicketEntryRow, 'id'>
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const newRow: TicketEntryRow = {
      ...entry,
      id: createEmptyRow().id,
    };
    commitSessionRows(sessionId, [...prevRows, newRow], true);
  };

  const handleBulkAddEntries = (
    sessionId: SessionId,
    newEntries: Array<Omit<TicketEntryRow, 'id'>>,
    targetRowId?: string
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    if (newEntries.length === 0) return;
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const createdRows: TicketEntryRow[] = newEntries.map((entry) => ({
      ...entry,
      id: createEmptyRow().id,
    }));

    const existingFilled = prevRows.filter((r) => !isRowBlank(r));
    let merged: TicketEntryRow[];
    if (targetRowId) {
      const targetIdx = existingFilled.findIndex((r) => r.id === targetRowId);
      if (targetIdx >= 0) {
        merged = [
          ...existingFilled.slice(0, targetIdx + 1),
          ...createdRows,
          ...existingFilled.slice(targetIdx + 1),
        ];
      } else {
        merged = [...existingFilled, ...createdRows];
      }
    } else {
      merged = [...existingFilled, ...createdRows];
    }

    setRecentlyPastedIds((prev) => ({
      ...prev,
      [sessionId]: createdRows.map((r) => r.id),
    }));
    commitSessionRows(sessionId, merged, true);
  };

  const handleClearSession = (sessionId: SessionId) => {
    if (isSessionEditLocked(sessionId)) return;
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    setRecentlyPastedIds((prev) => ({ ...prev, [sessionId]: [] }));
    commitSessionRows(sessionId, createBlankRows(1), true);
  };

  const handleUndo = (sessionId: SessionId) => {
    if (isSessionEditLocked(sessionId)) return;
    const hist = sessionHistory[sessionId];
    if (hist.undo.length === 0) return;
    const prevSnap = hist.undo[hist.undo.length - 1];
    const currRows = latestEntriesRef.current[sessionId];
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: prev[sessionId].undo.slice(0, -1),
        redo: [...prev[sessionId].redo.slice(-24), currRows.map((r) => ({ ...r }))],
      },
    }));
    commitSessionRows(sessionId, prevSnap, true);
  };

  const handleRedo = (sessionId: SessionId) => {
    if (isSessionEditLocked(sessionId)) return;
    const hist = sessionHistory[sessionId];
    if (hist.redo.length === 0) return;
    const nextSnap = hist.redo[hist.redo.length - 1];
    const currRows = latestEntriesRef.current[sessionId];
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-24), currRows.map((r) => ({ ...r }))],
        redo: prev[sessionId].redo.slice(0, -1),
      },
    }));
    commitSessionRows(sessionId, nextSnap, true);
  };

  const effectiveConfig = useMemo<AgencyConfig>(() => {
    const base = createEmptyAppState().config;
    return {
      ...base,
      limitThreshold,
      itemOptions: itemOptions.length > 0 ? itemOptions : base.itemOptions,
      excludedPrizeNames: (agency?.excludedPrizeNames || base.excludedPrizeNames).filter(
        (n) => !isMyChoiceName(n)
      ),
    };
  }, [limitThreshold, itemOptions, agency?.excludedPrizeNames]);

  const computationsBySession = useMemo<Record<SessionId, SessionComputation>>(
    () => ({
      '1PM': processSessionRows(entries['1PM'], '1PM', effectiveConfig),
      '6PM': processSessionRows(entries['6PM'], '6PM', effectiveConfig),
      '8PM': processSessionRows(entries['8PM'], '8PM', effectiveConfig),
    }),
    [entries, effectiveConfig]
  );

  const activeComputation = computationsBySession[activeSession];

  const sessionCounts = useMemo(
    () => ({
      '1PM': entries['1PM'].filter((r) => !isRowBlank(r)).length,
      '6PM': entries['6PM'].filter((r) => !isRowBlank(r)).length,
      '8PM': entries['8PM'].filter((r) => !isRowBlank(r)).length,
    }),
    [entries]
  );

  // Share Admin Seller Dashboard: strictly computed from THIS agent's own 1PM/6PM/8PM entries only
  const agentSellerDashboard = useMemo(() => {
    const buildQtyMap = (rows: ComputedTicketRow[]): Map<string, number> => {
      const map = new Map<string, number>();
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || r.statusType === 'empty') continue;
        const cleanName = r.resolvedName.trim().toUpperCase();
        if (!cleanName) continue;
        map.set(cleanName, round2((map.get(cleanName) || 0) + (r.qty || 0)));
      }
      return map;
    };

    const map1 = buildQtyMap(computationsBySession['1PM'].rows);
    const map6 = buildQtyMap(computationsBySession['6PM'].rows);
    const map8 = buildQtyMap(computationsBySession['8PM'].rows);

    const orderedNames: string[] = [];
    const seen = new Set<string>();
    const addName = (raw: string) => {
      const up = raw.trim().toUpperCase();
      if (!up || seen.has(up)) return;
      seen.add(up);
      orderedNames.push(up);
    };

    for (const sName of sellerNames) addName(sName);
    for (const key of map1.keys()) addName(key);
    for (const key of map6.keys()) addName(key);
    for (const key of map8.keys()) addName(key);

    let totalMor = 0;
    let totalDay = 0;
    let totalEve = 0;
    let totalSold = 0;

    const rows = orderedNames.map((name) => {
      const mor = round2(map1.get(name) || 0);
      const day = round2(map6.get(name) || 0);
      const eve = round2(map8.get(name) || 0);
      const sold = round2(mor + day + eve);
      totalMor = round2(totalMor + mor);
      totalDay = round2(totalDay + day);
      totalEve = round2(totalEve + eve);
      totalSold = round2(totalSold + sold);
      return { name, mor, day, eve, sold };
    });

    return {
      rows,
      totals: {
        mor: totalMor,
        day: totalDay,
        eve: totalEve,
        sold: totalSold,
      },
    };
  }, [computationsBySession, sellerNames]);

  // Team preview rows (Main Admin + Sellers + Other Agents) — excludes this agent's own rows
  const teamPreviewRows = useMemo<AgentTeamPreviewRow[]>(() => {
    if (!previewDoc) return [];
    const activeBillingDate = entriesDateRef.current || agency?.date || '';
    if (previewDoc.date && activeBillingDate && previewDoc.date !== activeBillingDate) {
      return [];
    }
    const packed =
      activeSession === '1PM'
        ? previewDoc.packed1PM
        : activeSession === '6PM'
          ? previewDoc.packed6PM
          : previewDoc.packed8PM;
    return unpackAgentPreviewString(packed, agentId);
  }, [previewDoc, activeSession, agentId, agency?.date]);

  const teamTotalQty = useMemo(
    () => teamPreviewRows.reduce((acc, r) => acc + (r.qty || 0), 0),
    [teamPreviewRows]
  );

  const filteredTeamRows = useMemo(() => {
    const q = teamSearch.trim().toUpperCase();
    if (!q) return teamPreviewRows;
    return teamPreviewRows.filter(
      (r) =>
        r.name.toUpperCase().includes(q) ||
        r.item.toUpperCase().includes(q) ||
        r.start.includes(q) ||
        r.end.includes(q)
    );
  }, [teamPreviewRows, teamSearch]);

  const billingDate = agency?.date || entriesDateRef.current || '';

  if (loading) {
    return (
      <div className="min-h-screen w-full bg-[var(--kk-canvas)] flex flex-col items-center justify-center p-6 text-center gap-3">
        <AuroraLiveBackdrop />
        <Loader2 className="w-8 h-8 animate-spin text-[var(--kk-brand)] relative z-10" />
        <div className="text-sm font-bold text-slate-700 dark:text-slate-200 relative z-10">
          Opening Staff Entry Sheet...
        </div>
      </div>
    );
  }

  if (revokedReason || !agent) {
    return (
      <div className="min-h-screen w-full bg-[var(--kk-canvas)] flex flex-col items-center justify-center p-5 text-center">
        <AuroraLiveBackdrop />
        <div className="relative z-10 max-w-md w-full kk-surface-card rounded-3xl p-6 border border-rose-200 dark:border-rose-500/35 shadow-xl space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-500/20 text-rose-600 dark:text-rose-300 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-slate-950 dark:text-white">
              Staff Entry Access Unavailable
            </h2>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {revokedReason || 'Yeh Entry Agent link valid nahi hai ya Admin ne pause kar diya hai.'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setRevokedReason('');
                setLoading(true);
                setPortalRetryNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-white/10 text-slate-800 dark:text-white text-xs font-extrabold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                void (adminPreviewMode && onExitAdminPreview ? onExitAdminPreview() : onSignOut());
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{adminPreviewMode ? 'Back to Admin' : 'Sign Out'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--kk-canvas)] kk-app-canvas text-slate-950 dark:text-slate-100 flex flex-col">
      <AuroraLiveBackdrop />

      {/* Top Entry Staff Header — Zero Financial / Admin / Prize UI */}
      <header className="relative shrink-0 z-30 kk-brand-gradient kk-header-bar text-white border-b border-black/15 dark:border-slate-700/40 pt-[env(safe-area-inset-top)]">
        <div className="min-h-16 sm:min-h-[68px] py-2 px-3 sm:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <img
              src="/kk-logo.png"
              alt="KK Agency"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl object-cover shrink-0 shadow-md ring-1 ring-white/25"
            />
            <div className="min-w-0 flex flex-col gap-0.5">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span className="text-[16px] sm:text-lg font-extrabold tracking-[-0.015em] text-white leading-tight truncate">
                  {agent.name}
                </span>
                <span className="text-[11px] font-semibold text-teal-200/95 whitespace-nowrap shrink-0">
                  · Entry Staff
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-sans tabular-nums font-bold tracking-[0.015em]">
                <span className="inline-flex items-center gap-1 px-1.5 py-[2.5px] rounded-lg bg-white/10 border border-white/18 text-sky-50 whitespace-nowrap leading-none">
                  <Calendar className="w-3 h-3 text-cyan-300 shrink-0" aria-hidden="true" />
                  {(() => {
                    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((billingDate || '').trim());
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    if (m && months[Number(m[2]) - 1]) return `${m[3]} ${months[Number(m[2]) - 1]} ${m[1]}`;
                    return billingDate ? formatDateDDMMYYYY(billingDate) : 'Today';
                  })()}
                </span>

                {syncState === 'error' ? (
                  <button
                    type="button"
                    onClick={handleManualRetrySync}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/25 border border-rose-300/40 text-rose-100 hover:bg-rose-500/40 text-[11px] cursor-pointer"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    <span>Retry</span>
                  </button>
                ) : syncState === 'saving' ? (
                  <button
                    type="button"
                    onClick={handleManualRetrySync}
                    className="text-amber-200 hover:text-amber-100 text-[11px] font-semibold cursor-pointer"
                  >
                    · Saving...
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-0.5 text-emerald-200 text-[11px]">
                    <Check className="w-3 h-3" />
                    <span>Synced</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                onToggleSound();
              }}
              aria-label={soundEnabled ? 'Mute sound' : 'Enable sound'}
              className="inline-flex items-center justify-center w-9 h-9 text-white bg-white/14 hover:bg-white/24 border border-white/25 rounded-xl cursor-pointer transition-colors"
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            {adminPreviewMode &&
              (isUnlockedByAdmin ||
                sessionLockMap['1PM'].isLocked ||
                sessionLockMap['6PM'].isLocked ||
                sessionLockMap['8PM'].isLocked) && (
                <button
                  type="button"
                  disabled={unlockToggleBusy}
                  onClick={() => {
                    void handleToggleAdminEditUnlocked();
                  }}
                  title={
                    isUnlockedByAdmin
                      ? 'Share Admin Edit Unlocked — tap to lock back to View-Only'
                      : 'Slot band hai — tap karein to Share Admin bhi edit/delete kar payega'
                  }
                  className={`inline-flex items-center gap-1 h-9 px-2.5 text-[11px] font-extrabold rounded-xl border cursor-pointer transition-colors disabled:opacity-60 ${
                    isUnlockedByAdmin
                      ? 'bg-amber-400 text-slate-950 border-amber-300 hover:bg-amber-300'
                      : 'bg-rose-500/25 text-rose-100 border-rose-300/45 hover:bg-rose-500/35'
                  }`}
                >
                  {isUnlockedByAdmin ? (
                    <>
                      <Unlock className="w-3.5 h-3.5 shrink-0" />
                      <span>Admin Edit</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>Unlock</span>
                    </>
                  )}
                </button>
              )}

            {adminPreviewMode && onExitAdminPreview ? (
              <button
                type="button"
                onClick={async () => {
                  AppSounds.tap();
                  if (pendingSaveTimerRef.current !== null) {
                    window.clearTimeout(pendingSaveTimerRef.current);
                    pendingSaveTimerRef.current = null;
                  }
                  if (dirtyLocalRef.current && flushCloudSaveRef.current) {
                    try {
                      await flushCloudSaveRef.current(latestEntriesRef.current);
                    } catch {
                      // exit cleanly even if offline
                    }
                  }
                  onExitAdminPreview();
                }}
                className="inline-flex items-center gap-1 h-9 px-3 text-xs font-extrabold text-[var(--kk-brand)] bg-white hover:bg-slate-100 rounded-xl cursor-pointer shadow-xs"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Admin</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  void onSignOut();
                }}
                className="inline-flex items-center gap-1 h-9 px-2.5 text-xs font-bold text-white bg-white/14 hover:bg-white/24 border border-white/25 rounded-xl cursor-pointer transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Scrollable Entry Body */}
      <main
        data-kk-scroll-root="true"
        className="relative z-10 flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain px-2.5 sm:px-5 pt-2.5 pb-24 space-y-2.5"
      >
        <div className="max-w-6xl mx-auto space-y-2.5">
          {announcement && announcement.active && (
            <AnnouncementBanner announcement={announcement} />
          )}

          {syncState === 'error' && syncErrorMsg && (
            <div className="bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-500/40 text-rose-900 dark:text-rose-100 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-300 shrink-0" />
                <span className="font-semibold truncate">{syncErrorMsg}</span>
              </div>
              <button
                type="button"
                onClick={handleManualRetrySync}
                className="shrink-0 px-3 py-1 rounded-xl bg-rose-600 text-white font-extrabold text-[11px] cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Desktop / Top Navigation (Seller Dashboard + 1PM Morning / 6PM Day / 8PM Evening) */}
          <div className="hidden sm:flex items-center gap-2 kk-surface-card rounded-2xl p-1.5 border border-slate-200/80 dark:border-slate-700/70">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                selectPortalTab('Dashboard');
              }}
              className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                activeTab === 'Dashboard'
                  ? 'kk-brand-gradient text-white shadow-sm'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Seller Dashboard</span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono-tabular ${
                  activeTab === 'Dashboard'
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-300'
                }`}
              >
                {formatINR(agentSellerDashboard.totals.sold)}
              </span>
            </button>
            {AGENT_SESSION_TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              const locked = isSessionEditLocked(tab.id);
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    selectPortalTab(tab.id);
                  }}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                    isActive
                      ? 'kk-brand-gradient text-white shadow-sm'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
                  }`}
                >
                  {locked ? (
                    <Lock className={`w-3.5 h-3.5 ${isActive ? 'text-rose-200' : 'text-rose-500'}`} />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono-tabular ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {sessionCounts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>

          {activeTab === 'Dashboard' ? (
            <div className="space-y-2.5 sm:space-y-3">
              {/* Executive KPI Strip (Matches Admin Bill Tab — All Centered, Zero Financial Data) */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-1.5 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    selectPortalTab('1PM');
                  }}
                  className="kk-brand-gradient kk-kpi-tickets text-white rounded-xl sm:rounded-2xl px-2.5 py-1.5 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] hover:brightness-110 transition-all cursor-pointer overflow-hidden"
                >
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-white/80 whitespace-nowrap">
                    {isSessionEditLocked('1PM') && (
                      <Lock className="w-2.5 h-2.5 text-rose-300 shrink-0" />
                    )}
                    <span>Morning (1PM)</span>
                  </div>
                  <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold text-white font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                    {formatINR(agentSellerDashboard.totals.mor)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    selectPortalTab('6PM');
                  }}
                  className="kk-brand-gradient kk-kpi-gross text-white rounded-xl sm:rounded-2xl px-2.5 py-1.5 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] hover:brightness-110 transition-all cursor-pointer overflow-hidden"
                >
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-white/80 whitespace-nowrap">
                    {isSessionEditLocked('6PM') && (
                      <Lock className="w-2.5 h-2.5 text-rose-300 shrink-0" />
                    )}
                    <span>Day (6PM)</span>
                  </div>
                  <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold text-white font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                    {formatINR(agentSellerDashboard.totals.day)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    selectPortalTab('8PM');
                  }}
                  className="kk-brand-gradient kk-kpi-prizes text-white rounded-xl sm:rounded-2xl px-2.5 py-1.5 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] hover:brightness-110 transition-all cursor-pointer overflow-hidden"
                >
                  <div className="inline-flex items-center justify-center gap-1 text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-white/80 whitespace-nowrap">
                    {isSessionEditLocked('8PM') && (
                      <Lock className="w-2.5 h-2.5 text-rose-300 shrink-0" />
                    )}
                    <span>Evening (8PM)</span>
                  </div>
                  <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold text-white font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                    {formatINR(agentSellerDashboard.totals.eve)}
                  </div>
                </button>
                <div className="kk-brand-gradient kk-kpi-fresh text-white rounded-xl sm:rounded-2xl px-2.5 py-1.5 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                  <div className="text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-white/80 whitespace-nowrap">
                    Total Sellers
                  </div>
                  <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold text-white font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                    {agentSellerDashboard.rows.length}
                  </div>
                </div>
                <div className="col-span-2 lg:col-span-1 kk-brand-gradient kk-kpi-net text-white rounded-xl sm:rounded-2xl px-2.5 py-2 sm:px-4 sm:py-3 flex flex-col items-center justify-center text-center border border-white/15 shadow-md overflow-hidden">
                  <div className="text-[11.5px] sm:text-[13px] lg:text-xs leading-tight font-bold tracking-wide text-white/90 whitespace-nowrap">
                    My Total Tickets
                  </div>
                  {(() => {
                    const totalText = formatINR(agentSellerDashboard.totals.sold);
                    const mobileSizeClass =
                      totalText.length <= 5
                        ? 'text-[48px] min-[390px]:text-[56px] sm:text-[64px]'
                        : totalText.length <= 8
                          ? 'text-[42px] min-[390px]:text-[50px] sm:text-[56px]'
                          : 'text-[34px] min-[390px]:text-[40px] sm:text-[46px]';
                    return (
                      <div
                        className={`mt-0.5 ${mobileSizeClass} lg:text-[28px] xl:text-[32px] leading-[0.98] font-extrabold font-mono-tabular tracking-[-0.025em] whitespace-nowrap drop-shadow-[0_2px_10px_rgba(0,0,0,0.28)] ${
                          agentSellerDashboard.totals.sold > 0
                            ? 'text-emerald-300 dark:text-[#34F5C5]'
                            : 'text-white'
                        }`}
                      >
                        {totalText}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Seller-Wise Entered Ticket Summary Table (Strictly Share Agent's Own Entries Only) */}
              <div className="kk-surface-card rounded-2xl border border-slate-200/90 dark:border-slate-700/70 overflow-hidden shadow-xs">
                <div className="kk-table-head text-white px-3.5 py-2.5 flex flex-wrap items-center justify-center sm:justify-between gap-2 text-center sm:text-left">
                  <div>
                    <h2 className="text-sm font-extrabold text-white">
                      Seller Dashboard — {agent.name}
                    </h2>
                    <p className="text-[10.5px] font-medium text-white/75">
                      Sirf aapki apni 1PM, 6PM &amp; 8PM entries dikh rahi hain
                    </p>
                  </div>
                  <span className="text-[10.5px] font-bold px-2.5 py-1 rounded-lg bg-emerald-400/20 text-emerald-200 border border-emerald-300/35">
                    My Entries Only
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-center border-collapse text-xs sm:text-sm">
                    <thead className="bg-[#0B1E47] text-white text-[11px] sm:text-xs font-extrabold uppercase tracking-wide border-b border-white/15">
                      <tr>
                        <th className="sticky left-0 z-10 bg-[#0B1E47] px-3 py-2.5 text-center border-r border-white/10">
                          NAME
                        </th>
                        <th className="px-2.5 py-2.5 text-center border-r border-white/10">MOR</th>
                        <th className="px-2.5 py-2.5 text-center border-r border-white/10">DAY</th>
                        <th className="px-2.5 py-2.5 text-center border-r border-white/10">EVE</th>
                        <th className="px-3 py-2.5 text-center text-emerald-300">SOLD</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 dark:divide-slate-700/50">
                      {agentSellerDashboard.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-4 py-8 text-center text-xs font-semibold text-slate-500 dark:text-slate-400"
                          >
                            Abhi tak aapne koi entry nahi daali hai — 1PM, 6PM ya 8PM tab par entry karein.
                          </td>
                        </tr>
                      ) : (
                        agentSellerDashboard.rows.map((row) => (
                          <tr
                            key={row.name}
                            className="bg-white/80 dark:bg-[#0B172F]/60 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors"
                          >
                            <td className="sticky left-0 z-10 bg-white/95 dark:bg-[#0B172F]/95 px-3 py-2 text-center font-extrabold text-slate-950 dark:text-white whitespace-nowrap border-r border-slate-100 dark:border-slate-700/40">
                              {row.name}
                            </td>
                            <td className="px-2 py-2 text-center font-mono-tabular font-bold border-r border-slate-100 dark:border-slate-700/40">
                              <span className={`inline-flex min-w-[38px] items-center justify-center rounded-lg border border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-2 py-0.5 ${row.mor > 0 ? 'text-slate-950 dark:text-white' : 'text-slate-400 dark:text-slate-500'}`}>
                                {formatINR(row.mor)}
                              </span>
                            </td>
                            <td className="px-2 py-2 text-center font-mono-tabular font-bold border-r border-slate-100 dark:border-slate-700/40">
                              <span className={`inline-flex min-w-[38px] items-center justify-center rounded-lg border border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-2 py-0.5 ${row.day > 0 ? 'text-slate-950 dark:text-white' : 'text-slate-400 dark:text-slate-500'}`}>
                                {formatINR(row.day)}
                              </span>
                            </td>
                            <td className="px-2 py-2 text-center font-mono-tabular font-bold border-r border-slate-100 dark:border-slate-700/40">
                              <span className={`inline-flex min-w-[38px] items-center justify-center rounded-lg border border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 px-2 py-0.5 ${row.eve > 0 ? 'text-slate-950 dark:text-white' : 'text-slate-400 dark:text-slate-500'}`}>
                                {formatINR(row.eve)}
                              </span>
                            </td>
                            <td className="px-2.5 py-2 text-center font-mono-tabular font-extrabold">
                              <span className={`inline-flex min-w-[44px] items-center justify-center rounded-lg border px-2.5 py-0.5 ${row.sold > 0 ? 'border-emerald-200 dark:border-emerald-400/35 bg-emerald-50/80 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 text-slate-400 dark:text-slate-500'}`}>
                                {formatINR(row.sold)}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {agentSellerDashboard.rows.length > 0 && (
                      <tfoot className="bg-[#0B1E47] text-white border-t border-white/15 font-extrabold">
                        <tr>
                          <td className="sticky left-0 z-10 bg-[#0B1E47] px-3 py-2.5 text-center text-white whitespace-nowrap border-r border-white/10">
                            TOTAL ({agentSellerDashboard.rows.length})
                          </td>
                          <td className="px-2.5 py-2.5 text-center font-mono-tabular text-white border-r border-white/10">
                            {formatINR(agentSellerDashboard.totals.mor)}
                          </td>
                          <td className="px-2.5 py-2.5 text-center font-mono-tabular text-white border-r border-white/10">
                            {formatINR(agentSellerDashboard.totals.day)}
                          </td>
                          <td className="px-2.5 py-2.5 text-center font-mono-tabular text-white border-r border-white/10">
                            {formatINR(agentSellerDashboard.totals.eve)}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono-tabular text-[#34F5C5]">
                            {formatINR(agentSellerDashboard.totals.sold)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Collapsible Live Team / Main Admin Already Entered Panel (Prevents Double Entry) */}
              <div className="kk-surface-card rounded-2xl border border-sky-200/90 dark:border-sky-400/30 overflow-hidden shadow-xs">
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    setTeamPanelOpen((v) => !v);
                  }}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-sky-50/70 dark:hover:bg-white/5 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-7 h-7 rounded-xl bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-slate-950 dark:text-white truncate">
                        Main Admin / Team Already Entered ({activeSession})
                      </div>
                      <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 font-mono-tabular">
                        {teamPreviewRows.length} rows · {teamTotalQty} qty
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-100 dark:bg-sky-500/20 text-sky-900 dark:text-sky-100 text-[11px] font-bold">
                    <span>{teamPanelOpen ? 'Hide' : 'View'}</span>
                    {teamPanelOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </span>
                </button>

                {teamPanelOpen && (
                  <div className="border-t border-slate-200/80 dark:border-slate-700/70 p-3 space-y-2 bg-slate-50/70 dark:bg-[#091326]/70">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={teamSearch}
                          onChange={(e) => setTeamSearch(e.target.value)}
                          placeholder="Filter by seller name or ticket number..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs font-semibold bg-white dark:bg-[#0F1D36] text-slate-950 dark:text-white border border-slate-200 dark:border-slate-700 rounded-xl outline-none focus:border-sky-500"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={previewLoading}
                        onClick={() => {
                          AppSounds.tap();
                          void loadTeamPreview(true);
                        }}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-sky-100 hover:bg-sky-200 dark:bg-sky-500/20 dark:hover:bg-sky-500/30 text-sky-900 dark:text-sky-100 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
                        <span>Refresh</span>
                      </button>
                    </div>

                    {previewLoading && !previewDoc ? (
                      <div className="text-center py-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                        Team entries load ho rahi hain...
                      </div>
                    ) : filteredTeamRows.length === 0 ? (
                      <div className="text-center py-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                        {teamPreviewRows.length === 0
                          ? `Abhi ${activeSession} me Main Admin / dusre staff ki koi aur entry nahi hai.`
                          : 'Search se koi entry match nahi hui.'}
                      </div>
                    ) : (
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700/70 bg-white dark:bg-[#0D1A32]">
                        <table className="w-full text-center border-collapse text-[11px]">
                          <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 font-extrabold uppercase">
                            <tr>
                              <th className="px-2.5 py-1.5 text-center">Seller</th>
                              <th className="px-2 py-1.5 text-center">Item</th>
                              <th className="px-2 py-1.5 text-center">Numbers</th>
                              <th className="px-2 py-1.5 text-center">Qty</th>
                              <th className="px-2.5 py-1.5 text-center">By</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono-tabular">
                            {filteredTeamRows.slice(0, 250).map((row, idx) => (
                              <tr key={`${row.name}-${row.item}-${row.start}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-white/5">
                                <td className="px-2.5 py-1 text-center font-sans font-bold text-slate-900 dark:text-slate-100">
                                  {row.name || '—'}
                                </td>
                                <td className="px-2 py-1 text-center font-bold text-indigo-700 dark:text-teal-300">
                                  {row.item || '—'}
                                </td>
                                <td className="px-2 py-1 text-center text-slate-800 dark:text-slate-200">
                                  {row.start}
                                  {row.end && row.end !== row.start ? `-${row.end}` : ''}
                                </td>
                                <td className="px-2 py-1 text-center font-bold text-slate-900 dark:text-white">
                                  {row.qty}
                                </td>
                                <td className="px-2.5 py-1 text-center font-sans">
                                  <span
                                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      row.source === 'sl'
                                        ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200'
                                        : row.source.startsWith('ag:')
                                          ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200'
                                          : 'bg-sky-100 dark:bg-sky-500/20 text-sky-800 dark:text-sky-200'
                                    }`}
                                  >
                                    {row.source === 'sl' ? 'Seller' : row.source.startsWith('ag:') ? 'Staff' : 'Admin'}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <SessionSheetView
                sessionId={activeSession}
                date={agency?.date || entriesDateRef.current || ''}
                computation={activeComputation}
                rawRows={entries[activeSession]}
                availableNames={sellerNames}
                itemOptions={itemOptions}
                limitThreshold={limitThreshold}
                highlightedRowIds={recentlyPastedIds[activeSession]}
                onDismissPasteHighlight={() =>
                  setRecentlyPastedIds((prev) => ({ ...prev, [activeSession]: [] }))
                }
                canUndo={!isSessionEditLocked(activeSession) && sessionHistory[activeSession].undo.length > 0}
                onUndo={() => handleUndo(activeSession)}
                canRedo={!isSessionEditLocked(activeSession) && sessionHistory[activeSession].redo.length > 0}
                onRedo={() => handleRedo(activeSession)}
                onUpdateRow={(rowId, patch) => handleUpdateSessionRow(activeSession, rowId, patch)}
                onDeleteRow={(rowId) => handleDeleteSessionRow(activeSession, rowId)}
                onDeleteRows={(rowIds) => handleDeleteSessionRows(activeSession, rowIds)}
                onClearCells={(targets) => handleClearSessionCells(activeSession, targets)}
                onBatchPatchRows={(patches) => handleBatchPatchSessionRows(activeSession, patches)}
                onAddRows={(count) => handleAddRows(activeSession, count)}
                onQuickAddEntry={(entry) => handleQuickAddEntry(activeSession, entry)}
                onBulkAddEntries={(newEntries, targetRowId) =>
                  handleBulkAddEntries(activeSession, newEntries, targetRowId)
                }
                onClearSession={() => handleClearSession(activeSession)}
                onPreviewMessage={() => {}}
                hideLimitDispatch={true}
                teamExistingRows={teamPreviewRows}
                readOnly={isSessionEditLocked(activeSession)}
                allowReadOnlyRangeDrag={true}
                allowSellerAutofillWhenReadOnly={true}
                enableAiScanner={true}
                aiScannerAuth={{
                  agencyId,
                  agentId,
                  accessKey: agent?.accessKey || '',
                }}
                lockNotice={(() => {
                  const st = sessionLockMap[activeSession];
                  if (adminPreviewMode) {
                    return (
                      <div
                        className={`border rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                          st.isLocked
                            ? isUnlockedByAdmin
                              ? 'bg-amber-50 border-amber-300 text-amber-950'
                              : 'bg-rose-50 border-rose-200 text-rose-950'
                            : 'bg-amber-50 border-amber-200 text-amber-950'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 font-extrabold">
                          {st.isLocked && !isUnlockedByAdmin ? (
                            <Lock className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                          ) : st.isLocked && isUnlockedByAdmin ? (
                            <Unlock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                          )}
                          <span>
                            Share Admin Cutoff: {st.cutoffLabel} IST{' '}
                            {st.isLocked
                              ? isUnlockedByAdmin
                                ? '(Unlocked — Share Admin bhi Edit/Delete kar sakta hai)'
                                : '(Band — View & Seller Name Autofill)'
                              : `(${st.remainingLabel})`}
                          </span>
                        </span>
                        {st.isLocked || isUnlockedByAdmin ? (
                          <button
                            type="button"
                            disabled={unlockToggleBusy}
                            onClick={() => {
                              void handleToggleAdminEditUnlocked();
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer transition-colors disabled:opacity-60 ${
                              isUnlockedByAdmin
                                ? 'bg-slate-900 text-white hover:bg-slate-800'
                                : 'bg-rose-600 text-white hover:bg-rose-700'
                            }`}
                          >
                            {isUnlockedByAdmin ? (
                              <>
                                <Lock className="w-3 h-3" />
                                <span>Lock View-Only</span>
                              </>
                            ) : (
                              <>
                                <Unlock className="w-3 h-3" />
                                <span>Admin Unlock Edit</span>
                              </>
                            )}
                          </button>
                        ) : (
                          <span className="text-[11px] font-bold text-amber-800">
                            Admin Preview — Open
                          </span>
                        )}
                      </div>
                    );
                  }
                  if (st.isLocked && isUnlockedByAdmin) {
                    return (
                      <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-2xl px-3.5 py-3 flex items-start gap-2.5 shadow-xs">
                        <span className="w-8 h-8 rounded-xl bg-amber-100 border border-amber-300 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                          <Unlock className="w-4 h-4" />
                        </span>
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs sm:text-sm font-black text-amber-950">
                            {`${activeSession} Edit Unlocked Hai (Main Admin Permission)`}
                          </div>
                          <p className="text-[11px] font-semibold text-amber-900/90 leading-snug">
                            {`Main Admin ne ${st.cutoffLabel} IST ke baad bhi Edit aur Delete unlock kar diya hai. Jab tak dobara lock na ho aap change/delete kar sakte hain.`}
                          </p>
                        </div>
                      </div>
                    );
                  }
                  if (st.isLocked) {
                    return (
                      <div className="bg-rose-50 border border-rose-200 text-rose-950 rounded-2xl px-3.5 py-3 flex items-start gap-2.5 shadow-xs">
                        <span className="w-8 h-8 rounded-xl bg-rose-100 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
                          <Lock className="w-4 h-4" />
                        </span>
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs sm:text-sm font-black text-rose-900">
                            {`${activeSession} Edit Band Ho Gaya (${st.cutoffLabel} IST Cutoff)`}
                          </div>
                          <p className="text-[11px] font-semibold text-rose-800/90 leading-snug">
                            {`${activeSession} slot ka time (${st.cutoffLabel}) band ho gaya hai. Ticket edit/delete band hai — sirf View aur Seller Name change/autofill allowed hai.`}
                          </p>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      className={`rounded-2xl px-3.5 py-2.5 border flex flex-wrap items-center justify-between gap-2 text-xs ${
                        st.isClosingSoon
                          ? 'bg-amber-50 border-amber-200 text-amber-950'
                          : 'bg-emerald-50/90 dark:bg-emerald-500/12 border-emerald-200 dark:border-emerald-400/35 text-emerald-950 dark:text-emerald-100'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 font-extrabold">
                        <Clock
                          className={`w-3.5 h-3.5 shrink-0 ${
                            st.isClosingSoon
                              ? 'text-amber-700'
                              : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        />
                        <span>
                          {activeSession} Entry Open · Cutoff {st.cutoffLabel} IST
                        </span>
                      </span>
                      <span
                        className={`font-mono-tabular font-black text-[11px] px-2 py-0.5 rounded-lg ${
                          st.isClosingSoon
                            ? 'bg-amber-200/80 text-amber-950'
                            : 'bg-emerald-100 dark:bg-emerald-500/25 text-emerald-900 dark:text-emerald-100'
                        }`}
                      >
                        {st.remainingLabel}
                      </span>
                    </div>
                  );
                })()}
              />
            </>
          )}
        </div>
      </main>

      {/* Bottom 4-Tab Navigation (Seller Dashboard + 1PM / 6PM / 8PM) */}
      <nav className="fixed bottom-0 inset-x-0 z-30 sm:hidden bg-white/95 dark:bg-[#0B162D]/95 backdrop-blur-xl border-t border-slate-200 dark:border-slate-700/70 pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-4 gap-1 px-1.5 py-1.5">
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              selectPortalTab('Dashboard');
            }}
            className={`flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all cursor-pointer ${
              activeTab === 'Dashboard'
                ? 'kk-brand-gradient text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
            }`}
          >
            <div className="flex items-center gap-1">
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="text-xs font-extrabold">Seller</span>
            </div>
            <span className="text-[10px] font-semibold opacity-90">
              Dashboard
            </span>
          </button>
          {AGENT_SESSION_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            const locked = sessionLockMap[tab.id].isLocked;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  selectPortalTab(tab.id);
                }}
                className={`relative flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all cursor-pointer ${
                  isActive
                    ? 'kk-brand-gradient text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
                }`}
              >
                {locked && (
                  <span
                    aria-label={`${tab.shortLabel} locked`}
                    className={`absolute top-0.5 right-0.5 z-20 w-3.5 h-3.5 rounded-full flex items-center justify-center ring-1 ${
                      isActive
                        ? 'bg-rose-500 text-white ring-white/80'
                        : 'bg-rose-100 text-rose-700 ring-rose-200'
                    }`}
                  >
                    <Lock className="w-2 h-2" />
                  </span>
                )}
                <div className="flex items-center gap-1">
                  {locked ? (
                    <Lock className={`w-3.5 h-3.5 ${isActive ? 'text-rose-200' : 'text-rose-600'}`} />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                  <span className="text-xs font-extrabold">{tab.shortLabel}</span>
                  <span
                    className={`px-1 rounded text-[10px] font-mono-tabular font-bold ${
                      isActive ? 'bg-white/20 text-white' : 'bg-slate-200/80 dark:bg-white/10'
                    }`}
                  >
                    {sessionCounts[tab.id]}
                  </span>
                </div>
                <span className="text-[10px] font-semibold opacity-90">
                  {tab.id === '1PM' ? 'Morning' : tab.id === '6PM' ? 'Day' : 'Evening'}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
