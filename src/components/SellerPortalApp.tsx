import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Award,
  Calendar,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Send,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createBlankRows, createEmptyAppState, createEmptyRow } from '../data/initialState';
import {
  computeSellerBills,
  formatDateDDMMYYYY,
  formatINR,
  generatePrizeAndLimitData,
  isMyChoiceName,
  parseWinningNumbers,
  processSessionRows,
  round2,
} from '../engine/calculations';
import {
  auth,
  clearFirestoreQuotaCooldown,
  detectFirestoreQuotaType,
  getFirestoreDailyUsage,
  isFirestoreQuotaCooldownActive,
  isFirestoreQuotaExceededError,
  markFirestoreQuotaExceeded,
  subscribeFirestoreDailyUsage,
} from '../firebase';
import {
  carryForwardSubSellerBalancesCloud,
  changeOwnPartyPasswordCloud,
  CloudAgencyDoc,
  CloudPartyDoc,
  CloudPartyPrivateDoc,
  CloudPartySheetDoc,
  CloudPublicAnnouncement,
  dedupePartyArchivesByDate,
  fetchAgencyDocOnce,
  fetchPartyArchivesOnce,
  fetchSellerPartyAndSheetOnce,
  fetchSinglePartyPrivateOnce,
  getFirestoreTimestampMs,
  isPartyArchiveExpired,
  makeUniquePartyArchiveId,
  recordPartyAppCloseKeepalive,
  recordPartyAppOpen,
  sanitizeSheetEntriesForCloud,
  savePartyArchiveCloud,
  saveSellerOwnSheet,
  serializeSheetEntries,
  subscribeMasterSubChain,
  subscribeSellerPortal,
} from '../services/cloudSync';
import {
  connectPartyLiveRelay,
  relayPushPartySheet,
  relayReportQuotaUsage,
} from '../services/liveRelay';
import {
  AgencyConfig,
  ArchivedSellerSummary,
  DaySnapshot,
  PrizeListRow,
  Seller,
  SellerBillRow,
  SessionComputation,
  SessionId,
  TicketEntryRow,
} from '../types/ledger';
import { BillReceiptPayload, sendBillCardDirectToWhatsApp } from '../utils/billImageGenerator';
import { AppSounds } from '../utils/sound';
import { scheduleIdlePersistence } from '../utils/storage';
import { applyDocumentTheme } from '../utils/theme';
import { AnnouncementBanner } from './AnnouncementBanner';
import { getIstClockParts, getSellerSessionLockStatus, SessionLockStatus } from '../utils/sessionLock';
import { ArchiveView } from './ArchiveView';
import { AuroraLiveBackdrop } from './AuroraLiveBackdrop';
import { LiveChainEntriesPanel } from './LiveChainEntriesPanel';
import { MasterChainTab } from './MasterChainTab';
import { MessagePreviewModal } from './MessagePreviewModal';
import { PrizeListView } from './PrizeListView';
import { SessionSheetView } from './SessionSheetView';

interface SellerPortalBootCache {
  agency: CloudAgencyDoc | null;
  party: CloudPartyDoc | null;
  entries: Record<SessionId, TicketEntryRow[]>;
  date?: string;
  savedAt: number;
  hasUnsavedLocal?: boolean;
  dirtySessions?: SessionId[];
}

function getSellerBootCacheKey(agencyId: string, partyId: string): string {
  return `kk-seller-portal-boot-v1:${agencyId}:${partyId}`;
}

function readSellerBootCache(agencyId: string, partyId: string): SellerPortalBootCache | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getSellerBootCacheKey(agencyId, partyId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SellerPortalBootCache>;
    if (!parsed || !parsed.party) return null;
    const validDirtySessions = Array.isArray(parsed.dirtySessions)
      ? parsed.dirtySessions.filter((s): s is SessionId => s === '1PM' || s === '6PM' || s === '8PM')
      : [];
    return {
      agency: parsed.agency ?? null,
      party: parsed.party,
      entries: {
        '1PM': Array.isArray(parsed.entries?.['1PM']) && parsed.entries['1PM'].length > 0 ? parsed.entries['1PM'] : createBlankRows(1),
        '6PM': Array.isArray(parsed.entries?.['6PM']) && parsed.entries['6PM'].length > 0 ? parsed.entries['6PM'] : createBlankRows(1),
        '8PM': Array.isArray(parsed.entries?.['8PM']) && parsed.entries['8PM'].length > 0 ? parsed.entries['8PM'] : createBlankRows(1),
      },
      date: typeof parsed.date === 'string' ? parsed.date : parsed.agency?.date || '',
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      hasUnsavedLocal: Boolean(parsed.hasUnsavedLocal),
      dirtySessions: validDirtySessions,
    };
  } catch {
    return null;
  }
}

function writeSellerBootCache(
  agencyId: string,
  partyId: string,
  agency: CloudAgencyDoc | null,
  party: CloudPartyDoc | null,
  entries: Record<SessionId, TicketEntryRow[]>,
  hasUnsavedLocal = false,
  entriesDate?: string,
  dirtySessions?: SessionId[]
) {
  if (typeof window === 'undefined' || !party) return;
  try {
    const payload: SellerPortalBootCache = {
      agency,
      party,
      entries,
      date: entriesDate || agency?.date || '',
      savedAt: Date.now(),
      hasUnsavedLocal,
      dirtySessions: hasUnsavedLocal ? dirtySessions || [] : [],
    };
    window.localStorage.setItem(getSellerBootCacheKey(agencyId, partyId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

function savePartyArchiveCacheSafe(storageKey: string, snapshots: DaySnapshot[]) {
  if (typeof window === 'undefined') return;
  const trimmed = snapshots.slice(0, 12);
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(trimmed));
    return;
  } catch {
    // QuotaExceededError on iOS 5 MB limit when heavy Master archives + Admin share origin:
    // fall back to lightweight summary cache (entries stripped, bills/prizes/totals intact)
    // so ALL recent archive dates always persist locally instead of leaving stale dates behind.
  }
  try {
    const compact = trimmed.map((s) => ({
      ...s,
      entries: { '1PM': [], '6PM': [], '8PM': [] },
      entriesTruncated: true,
      prizeList: (s.prizeList || []).slice(0, 120),
    }));
    window.localStorage.setItem(storageKey, JSON.stringify(compact));
  } catch {
    try {
      const minimal = trimmed.slice(0, 4).map((s) => ({
        ...s,
        entries: { '1PM': [], '6PM': [], '8PM': [] },
        entriesTruncated: true,
        prizeList: (s.prizeList || []).slice(0, 40),
      }));
      window.localStorage.setItem(storageKey, JSON.stringify(minimal));
    } catch {
      // Ignore storage errors if quota is completely full
    }
  }
}

type SellerTab = 'My Bill' | '1PM' | '6PM' | '8PM' | 'Prize List' | 'Chain' | 'Archive';

interface SellerPortalAppProps {
  uid: string;
  agencyId: string;
  partyId: string;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onSignOut: () => Promise<void>;
  adminPreviewMode?: boolean;
  onExitAdminPreview?: () => void;
  onPreviewSubParty?: (party: CloudPartyDoc) => void;
  announcement?: CloudPublicAnnouncement | null;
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

function normalizeSellerRows(rows: TicketEntryRow[], sellerName: string): TicketEntryRow[] {
  const nonBlank = (Array.isArray(rows) ? rows : [])
    .filter((r) => !isRowBlank(r))
    .map((r) => ({
      ...r,
      name: sellerName,
    }));
  return [...nonBlank, createEmptyRow()];
}

function hasAnyNonBlankEntries(
  map: Record<SessionId, TicketEntryRow[]> | null | undefined
): boolean {
  if (!map) return false;
  return (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
    (map[sid] || []).some((r) => !isRowBlank(r))
  );
}

function collectOwnRowIds(
  r1: TicketEntryRow[],
  r6: TicketEntryRow[],
  r8: TicketEntryRow[]
): Set<string> {
  const ids = new Set<string>();
  for (const list of [r1, r6, r8]) {
    for (const r of list) {
      if (!isRowBlank(r) && r.id && !r.id.startsWith('admin::')) {
        ids.add(r.id);
      }
    }
  }
  return ids;
}

const SELLER_NAV_ITEMS: Array<{
  id: SellerTab;
  label: string;
  shortLabel: string;
  icon: typeof FileSpreadsheet;
}> = [
  { id: 'My Bill', label: 'My Bill', shortLabel: 'Bill', icon: FileSpreadsheet },
  { id: '1PM', label: '1PM Morning', shortLabel: '1PM', icon: Clock },
  { id: '6PM', label: '6PM Day', shortLabel: '6PM', icon: Clock },
  { id: '8PM', label: '8PM Evening', shortLabel: '8PM', icon: Clock },
  { id: 'Prize List', label: 'Prize List', shortLabel: 'Prize', icon: Award },
];

export function SellerPortalApp({
  uid,
  agencyId,
  partyId,
  onSignOut,
  adminPreviewMode = false,
  onExitAdminPreview,
  onPreviewSubParty,
  announcement = null,
}: SellerPortalAppProps) {
  const initialBootCache = useMemo(
    () => readSellerBootCache(agencyId, partyId),
    [agencyId, partyId]
  );

  const [activeTab, setActiveTab] = useState<SellerTab>('My Bill');
  const [agency, setAgency] = useState<CloudAgencyDoc | null>(() => initialBootCache?.agency ?? null);
  const [party, setParty] = useState<CloudPartyDoc | null>(() => initialBootCache?.party ?? null);
  const [sheetExists, setSheetExists] = useState(false);
  const [sheetHydrated, setSheetHydrated] = useState(false);
  const [loading, setLoading] = useState(() => !initialBootCache?.party);
  const [revokedReason, setRevokedReason] = useState('');
  const [portalRetryNonce, setPortalRetryNonce] = useState(0);
  const [syncState, setSyncState] = useState<'synced' | 'saving' | 'error'>('synced');
  const [syncErrorMsg, setSyncErrorMsg] = useState<string>('');
  const [sendingMyBillCard, setSendingMyBillCard] = useState<'bill' | 'prize' | null>(null);
  const [waCardToast, setWaCardToast] = useState<{ message: string; waUrl: string } | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  // Master Chain Sub-Sellers State (active only when party.role === 'master')
  const [subParties, setSubParties] = useState<CloudPartyDoc[]>([]);
  const [allChainParties, setAllChainParties] = useState<CloudPartyDoc[]>([]);
  const [subPrivates, setSubPrivates] = useState<CloudPartyPrivateDoc[]>([]);
  const [subSheets, setSubSheets] = useState<CloudPartySheetDoc[]>([]);
  const [liveChainAlert, setLiveChainAlert] = useState<string>('');
  const prevSubSheetSigsRef = useRef<Record<string, string>>({});
  const subSheetsHydratedRef = useRef<boolean>(false);

  // Self-service Change Password Modal state (for Master & Sub-Master / Client)
  const [changePassOpen, setChangePassOpen] = useState(false);
  const [changePassLoadingInfo, setChangePassLoadingInfo] = useState(false);
  const [ownLoginId, setOwnLoginId] = useState('');
  const [hasExistingPassword, setHasExistingPassword] = useState(true);
  const [currentPassInput, setCurrentPassInput] = useState('');
  const [newPassInput, setNewPassInput] = useState('');
  const [confirmPassInput, setConfirmPassInput] = useState('');
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [changePassSaving, setChangePassSaving] = useState(false);
  const [changePassError, setChangePassError] = useState('');
  const [changePassSuccess, setChangePassSuccess] = useState<{
    loginId: string;
    loginPassword: string;
  } | null>(null);
  const selfPasswordRotatedAtRef = useRef<number>(0);

  // Per-Party Daily Archive Records (Master, Sub-Master & Sub-Seller: current day + previous day only, no Recycle Bin)
  const [partyArchives, setPartyArchives] = useState<DaySnapshot[]>([]);
  const [restoredSnapshot, setRestoredSnapshot] = useState<DaySnapshot | null>(null);
  const [archiveToast, setArchiveToast] = useState<string>('');
  const [archiveCloudError, setArchiveCloudError] = useState<string>('');
  const [archiveBusy, setArchiveBusy] = useState<boolean>(false);
  const [archiveRefreshNonce, setArchiveRefreshNonce] = useState<number>(0);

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
  const [previewModal, setPreviewModal] = useState<{
    isOpen: boolean;
    title: string;
    subtitle: string;
    message: string;
    waUrl: string;
    billData?: BillReceiptPayload;
  }>({
    isOpen: false,
    title: '',
    subtitle: '',
    message: '',
    waUrl: '',
    billData: undefined,
  });

  const lastSerializedRef = useRef<string>('');
  const prevRemoteSigRef = useRef<string>('');
  const recentSelfSavedSigsRef = useRef<Set<string>>(new Set());
  const localDeletedOwnRowsRef = useRef<Map<string, number>>(new Map());
  const lastRemoteOwnRowIdsRef = useRef<Set<string>>(new Set());
  const lastRemoteOwnSigRef = useRef<string>('');
  const bootCacheHadFilledEntriesRef = useRef<boolean>(
    hasAnyNonBlankEntries(initialBootCache?.entries)
  );
  const bootCacheRowIdsRef = useRef<Set<string>>(
    initialBootCache
      ? collectOwnRowIds(
          initialBootCache.entries['1PM'],
          initialBootCache.entries['6PM'],
          initialBootCache.entries['8PM']
        )
      : new Set()
  );
  const hasEditedInCurrentSessionRef = useRef<boolean>(false);
  const sheetHydratedRef = useRef<boolean>(false);
  const pendingSaveTimerRef = useRef<number | null>(null);
  const relayPushTimerRef = useRef<number | null>(null);
  const lastRelaySigRef = useRef<string>('');
  const liveRelaySubPartyTsRef = useRef<Record<string, number>>({});
  const handleSheetDocRef = useRef<((sheetDoc: CloudPartySheetDoc | null) => void) | null>(null);
  const autoRetryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef<number>(0);
  const pendingDirtySessionsRef = useRef<Set<SessionId>>(
    new Set(initialBootCache?.hasUnsavedLocal ? initialBootCache.dirtySessions || [] : [])
  );
  const lastRemoteSessionSigsRef = useRef<Record<SessionId, string>>({
    '1PM': '',
    '6PM': '',
    '8PM': '',
  });
  const dirtyLocalRef = useRef(false);
  const lastLocalEditAtRef = useRef<number>(
    initialBootCache?.hasUnsavedLocal ? initialBootCache.savedAt || Date.now() : 0
  );
  const inFlightFlushRef = useRef(false);
  const lastCloudSaveAtRef = useRef<number>(0);
  const queuedFlushAfterFlightRef = useRef(false);
  const entriesDateRef = useRef<string>(initialBootCache?.date || initialBootCache?.agency?.date || '');
  const latestEntriesRef = useRef<Record<SessionId, TicketEntryRow[]>>(entries);
  const partyRef = useRef<CloudPartyDoc | null>(null);
  const agencyRef = useRef<CloudAgencyDoc | null>(null);
  const sheetExistsRef = useRef(false);
  const scrollRef = useRef<HTMLElement | null>(null);

  latestEntriesRef.current = entries;
  partyRef.current = party;
  agencyRef.current = agency;
  sheetExistsRef.current = sheetExists;
  sheetHydratedRef.current = sheetHydrated;

  // Permanently enforce Royal Navy theme for all Masters & Sellers (clear any old saved override)
  useEffect(() => {
    applyDocumentTheme('navy');
    if (!adminPreviewMode && partyId) {
      try {
        window.localStorage.removeItem(`kk-seller-theme-override-${partyId}`);
      } catch {
        // ignore storage errors
      }
    }
  }, [adminPreviewMode, partyId]);

  // Play "Welcome to KK Agency" greeting when any Master / Sub-Master / Client opens their app or link
  // (skipped in Admin Preview inside AI Studio / Admin dashboard).
  const welcomePlayedForPartyRef = useRef<string>('');
  useEffect(() => {
    if (adminPreviewMode || !partyId) return;
    if (welcomePlayedForPartyRef.current === partyId) return;
    welcomePlayedForPartyRef.current = partyId;
    AppSounds.welcomeMaster({ fallbackToFirstGesture: true });
  }, [adminPreviewMode, partyId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const billingDate = agency?.date || getIstClockParts(new Date(nowTick)).isoDate;
  const isArchiveViewMode = Boolean(restoredSnapshot);
  const effectiveBillingDate = restoredSnapshot ? restoredSnapshot.date : billingDate;

  const sessionLockMap = useMemo<Record<SessionId, SessionLockStatus>>(() => {
    const now = new Date(nowTick);
    return {
      '1PM': getSellerSessionLockStatus('1PM', effectiveBillingDate, now),
      '6PM': getSellerSessionLockStatus('6PM', effectiveBillingDate, now),
      '8PM': getSellerSessionLockStatus('8PM', effectiveBillingDate, now),
    };
  }, [effectiveBillingDate, nowTick]);

  const anySlotLocked =
    sessionLockMap['1PM'].isLocked ||
    sessionLockMap['6PM'].isLocked ||
    sessionLockMap['8PM'].isLocked;

  const isSessionEditLocked = useCallback(
    (sid: SessionId): boolean => isArchiveViewMode || sessionLockMap[sid].isLocked,
    [isArchiveViewMode, sessionLockMap]
  );

  const archiveStorageKey = `kk-party-archives:${agencyId}:${partyId}`;
  const liveAgencyDateStr = agency?.date || '';

  useEffect(() => {
    setRestoredSnapshot(null);
  }, [archiveStorageKey]);

  useEffect(() => {
    let parsedArchives: DaySnapshot[] = [];
    try {
      const raw = window.localStorage.getItem(archiveStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) parsedArchives = parsed;
      }
      // Clean up any legacy party Recycle Bin cache (Master/Sub-Master keeps only current + previous day, no Recycle Bin)
      window.localStorage.removeItem(`kk-party-recycle-bin:${agencyId}:${partyId}`);
    } catch {
      parsedArchives = [];
    }

    const nowMs = Date.now();
    const refDate = liveAgencyDateStr || undefined;
    const validArchives = dedupePartyArchivesByDate(
      parsedArchives.filter(
        (item) => item && item.id && !isPartyArchiveExpired(item, nowMs, refDate)
      )
    );
    setPartyArchives(validArchives);
    if (validArchives.length !== parsedArchives.length) {
      try {
        savePartyArchiveCacheSafe(archiveStorageKey, validArchives);
      } catch {
        // Ignore storage errors
      }
    }
  }, [agencyId, partyId, archiveStorageKey, liveAgencyDateStr]);

  const archiveSyncedDateKey = `kk-party-archives-synced-date:v2:${agencyId}:${partyId}`;
  const isArchiveViewOpen = activeTab === 'Archive' || Boolean(restoredSnapshot);
  const agencyUpdatedAtMs = getFirestoreTimestampMs(agency?.updatedAt);
  const lastForegroundAgencyCheckRef = useRef<number>(0);
  const lastLiveAgencyAtRef = useRef<number>(0);

  // Ultra-Low-Read foreground resume sync for already-open tabs / Home Screen PWAs / old links:
  // Live subscribeSellerPortal already holds an active onSnapshot on agencies/{agencyId}, and
  // the Archive tab auto-invalidates whenever agency.updatedAt changes on the server.
  // Only run a stateless fallback fetchAgencyDocOnce if the app resumes after >=15 min AND
  // live onSnapshot hasn't delivered an agency update in the last 10 min (saves 10K-25K+ Read Units/day
  // across Seller/Master phones switching back and forth from WhatsApp).
  useEffect(() => {
    if (!uid || !agencyId || !partyId) return;
    const handleResumeSync = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      if (isFirestoreQuotaCooldownActive()) return;
      const now = Date.now();
      const liveAgencyStale =
        lastLiveAgencyAtRef.current === 0 || now - lastLiveAgencyAtRef.current >= 30 * 60_000;
      if (liveAgencyStale && now - lastForegroundAgencyCheckRef.current >= 45 * 60_000) {
        lastForegroundAgencyCheckRef.current = now;
        void fetchAgencyDocOnce(agencyId).then((freshAgency) => {
          if (freshAgency) {
            lastLiveAgencyAtRef.current = Date.now();
            setAgency((prev) => {
              const prevTs = getFirestoreTimestampMs(prev?.updatedAt);
              const nextTs = getFirestoreTimestampMs(freshAgency.updatedAt);
              if (
                prev &&
                prev.date === freshAgency.date &&
                prevTs > 0 &&
                nextTs > 0 &&
                nextTs <= prevTs &&
                prev.winning1PM === freshAgency.winning1PM &&
                prev.winning6PM === freshAgency.winning6PM &&
                prev.winning8PM === freshAgency.winning8PM
              ) {
                return prev;
              }
              return freshAgency;
            });
          }
        });
      }
    };

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) handleResumeSync();
    };
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', handleResumeSync);
    return () => {
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', handleResumeSync);
    };
  }, [uid, agencyId, partyId]);

  // Ultra-Low-Read Archive Sync (Strictly Current Day + Previous Day, No Recycle Bin):
  // 1. Cached archives from localStorage render immediately at 0ms & 0 Firestore reads.
  // 2. When Archive tab (or a restored archive) is opened, run a SINGLE stateless one-shot
  //    fetchPartyArchivesOnce — automatically invalidated whenever Firestore server `agency.updatedAt`
  //    changes (immune to mobile clock skew!), billing date changes, or >30s elapsed (manual Refresh always bypasses).
  useEffect(() => {
    const refDate = liveAgencyDateStr || undefined;
    const archiveFetchedAtKey = `${archiveSyncedDateKey}:ts`;
    const archiveAgencyTsKey = `${archiveSyncedDateKey}:agencyTs`;
    const applyCloudArchives = (cloudSnaps: DaySnapshot[]) => {
      const nowMs = Date.now();
      const activeSnaps = dedupePartyArchivesByDate(
        cloudSnaps.filter((s) => s && s.id && !isPartyArchiveExpired(s, nowMs, refDate))
      );
      setPartyArchives(activeSnaps);
      setRestoredSnapshot((curr) => {
        if (!curr) return null;
        if (isPartyArchiveExpired(curr, nowMs, refDate)) return null;
        const fresh =
          activeSnaps.find((s) => s.id === curr.id) ||
          activeSnaps.find((s) => s.date === curr.date);
        return fresh || curr;
      });
      scheduleIdlePersistence(() => {
        savePartyArchiveCacheSafe(archiveStorageKey, activeSnaps);
        try {
          if (liveAgencyDateStr) {
            window.localStorage.setItem(archiveSyncedDateKey, liveAgencyDateStr);
          }
          window.localStorage.setItem(archiveFetchedAtKey, String(Date.now()));
          if (agencyUpdatedAtMs > 0) {
            window.localStorage.setItem(archiveAgencyTsKey, String(agencyUpdatedAtMs));
          }
        } catch {
          // Ignore storage quota errors
        }
      });
    };

    if (isArchiveViewOpen) {
      let lastSyncedDate = '';
      let lastFetchedAt = 0;
      let lastSeenAgencyTs = 0;
      let adminMutationTs = 0;
      try {
        lastSyncedDate = window.localStorage.getItem(archiveSyncedDateKey) || '';
        lastFetchedAt = Number(window.localStorage.getItem(archiveFetchedAtKey) || '0') || 0;
        lastSeenAgencyTs = Number(window.localStorage.getItem(archiveAgencyTsKey) || '0') || 0;
        adminMutationTs =
          Number(window.localStorage.getItem(`kk-admin-party-archive-mutation-ts:${agencyId}`) || '0') ||
          0;
      } catch {
        // Ignore storage errors
      }
      const sameDate = !liveAgencyDateStr || lastSyncedDate === liveAgencyDateStr;
      // Compare exact Firestore server timestamp against last seen server timestamp (zero clock-skew!)
      // Immutable same-day archives do not change when Admin pastes winning numbers or updates theme;
      // only re-fetch when billing date advances, Admin explicitly mutated archives, user taps Refresh,
      // or cache is older than 4 hours (saves thousands of daily Archive Read Units across all phones!).
      const mutatedByAdminAfterFetch = adminMutationTs > lastFetchedAt;
      const isFreshCache =
        archiveRefreshNonce === 0 &&
        !mutatedByAdminAfterFetch &&
        sameDate &&
        lastFetchedAt > 0 &&
        Date.now() - lastFetchedAt < 4 * 60 * 60_000;
      if (isFreshCache) {
        setArchiveCloudError('');
        return;
      }

      let cancelled = false;
      void fetchPartyArchivesOnce(agencyId, partyId, refDate).then((restSnaps) => {
        if (cancelled) return;
        if (restSnaps === null) {
          setArchiveCloudError(
            isFirestoreQuotaCooldownActive()
              ? 'Firebase Daily Read Limit full hai (1:30 PM IST par reset hoga) — abhi cloud se archive load nahi ho pa raha.'
              : 'Cloud se archive load nahi ho paya — network check karke Refresh dabayein.'
          );
          return;
        }
        setArchiveCloudError('');
        applyCloudArchives(restSnaps);
      });
      return () => {
        cancelled = true;
      };
    }

    // Ultra-Low-Read: Do NOT eagerly download cloud partyArchives in the background
    // on every Seller/Master phone boot when Archive tab is closed.
    return;
  }, [
    agencyId,
    partyId,
    archiveStorageKey,
    archiveSyncedDateKey,
    isArchiveViewOpen,
    liveAgencyDateStr,
    agencyUpdatedAtMs,
    archiveRefreshNonce,
  ]);

  // Persist latest Seller Portal snapshot to localStorage immediately on updates for 0ms relaunch & zero data loss on iOS minimize
  useEffect(() => {
    if (!party) return;
    writeSellerBootCache(
      agencyId,
      partyId,
      agency,
      party,
      entries,
      dirtyLocalRef.current,
      entriesDateRef.current || agency?.date || '',
      Array.from(pendingDirtySessionsRef.current)
    );
  }, [agencyId, partyId, agency, party, entries, syncState]);

  const lastLoadedPartyKeyRef = useRef<string>('');

  useEffect(() => {
    const partyKey = `${agencyId}:${partyId}`;
    const isPartySwitch = lastLoadedPartyKeyRef.current !== partyKey;
    if (isPartySwitch) {
      lastLoadedPartyKeyRef.current = partyKey;
      const cached = readSellerBootCache(agencyId, partyId);
      setRevokedReason('');
      setSheetExists(false);
      setSheetHydrated(false);
      sheetHydratedRef.current = false;
      hasEditedInCurrentSessionRef.current = false;
      prevRemoteSigRef.current = '';
      lastRemoteSessionSigsRef.current = { '1PM': '', '6PM': '', '8PM': '' };
      lastRemoteOwnRowIdsRef.current = new Set();
      lastCloudSaveAtRef.current = 0;
      setActiveTab('My Bill');
      pendingDirtySessionsRef.current.clear();
      if (cached?.party) {
        setAgency(cached.agency);
        setParty(cached.party);
        setEntries(cached.entries);
        latestEntriesRef.current = cached.entries;
        entriesDateRef.current = cached.date || cached.agency?.date || '';
        bootCacheHadFilledEntriesRef.current = hasAnyNonBlankEntries(cached.entries);
        bootCacheRowIdsRef.current = collectOwnRowIds(
          cached.entries['1PM'],
          cached.entries['6PM'],
          cached.entries['8PM']
        );
        setLoading(false);
        dirtyLocalRef.current = Boolean(cached.hasUnsavedLocal);
        if (cached.hasUnsavedLocal && Array.isArray(cached.dirtySessions)) {
          cached.dirtySessions.forEach((s) => pendingDirtySessionsRef.current.add(s));
        }
        lastLocalEditAtRef.current = cached.hasUnsavedLocal ? cached.savedAt || Date.now() : 0;
        if (cached.hasUnsavedLocal) {
          setSyncState('error');
          setSyncErrorMsg('Pichhli entries phone me safe hain — cloud par bhejne ke liye Retry dabayein.');
        }
      } else {
        const blank = {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        };
        setParty(null);
        setEntries(blank);
        latestEntriesRef.current = blank;
        entriesDateRef.current = '';
        bootCacheHadFilledEntriesRef.current = false;
        bootCacheRowIdsRef.current = new Set();
        setLoading(true);
        dirtyLocalRef.current = false;
        lastLocalEditAtRef.current = 0;
      }
      setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
      setSessionHistory({
        '1PM': { undo: [], redo: [] },
        '6PM': { undo: [], redo: [] },
        '8PM': { undo: [], redo: [] },
      });
      lastSerializedRef.current = '';
      recentSelfSavedSigsRef.current.clear();
      localDeletedOwnRowsRef.current.clear();
      lastRemoteOwnSigRef.current = '';
    }

    if (!uid) {
      return;
    }

    let cancelledAgencyFetch = false;
    let receivedLiveAgency = false;
    let receivedLiveParty = false;
    let receivedLiveSheet = false;

    const handleAgencyDoc = (docData: CloudAgencyDoc | null) => {
      if (!docData) {
        setAgency(null);
        return;
      }
      // HARD DATE-ROLLOVER GUARD: If Admin already closed yesterday and rolled agency.date forward,
      // immediately discard untouched yesterday boot-cache entries so old 6PM/8PM rows NEVER bleed into today!
      if (
        !adminPreviewMode &&
        docData.date &&
        entriesDateRef.current &&
        docData.date > entriesDateRef.current &&
        !hasEditedInCurrentSessionRef.current
      ) {
        if (pendingSaveTimerRef.current !== null) {
          window.clearTimeout(pendingSaveTimerRef.current);
          pendingSaveTimerRef.current = null;
        }
        if (autoRetryTimerRef.current !== null) {
          window.clearTimeout(autoRetryTimerRef.current);
          autoRetryTimerRef.current = null;
        }
        pendingDirtySessionsRef.current.clear();
        dirtyLocalRef.current = false;
        lastLocalEditAtRef.current = 0;
        bootCacheHadFilledEntriesRef.current = false;
        bootCacheRowIdsRef.current = new Set();
        queuedFlushAfterFlightRef.current = false;
        entriesDateRef.current = docData.date;
        const blankNext: Record<SessionId, TicketEntryRow[]> = {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        };
        latestEntriesRef.current = blankNext;
        setEntries(blankNext);
        setSyncState('synced');
        setSyncErrorMsg('');
        if (partyRef.current) {
          writeSellerBootCache(agencyId, partyId, docData, partyRef.current, blankNext, false, docData.date, []);
        }
      } else {
        const localEmpty = !hasAnyNonBlankEntries(latestEntriesRef.current);
        if (
          docData.date &&
          (localEmpty ||
            (!bootCacheHadFilledEntriesRef.current && hasEditedInCurrentSessionRef.current))
        ) {
          entriesDateRef.current = docData.date;
        }
      }
      setAgency(docData);
    };

    const handlePartyDoc = (partyDoc: CloudPartyDoc | null) => {
      setParty(partyDoc);
      if (partyDoc) {
        setRevokedReason('');
        if (partyDoc.name) {
          const curr = latestEntriesRef.current;
          const hasBlankNamedRow = (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
            (curr[sid] || []).some((r) => !isRowBlank(r) && !r.name.trim())
          );
          if (hasBlankNamedRow) {
            const stamped: Record<SessionId, TicketEntryRow[]> = {
              '1PM': normalizeSellerRows(curr['1PM'], partyDoc.name),
              '6PM': normalizeSellerRows(curr['6PM'], partyDoc.name),
              '8PM': normalizeSellerRows(curr['8PM'], partyDoc.name),
            };
            latestEntriesRef.current = stamped;
            setEntries(stamped);
          }
        }
      }
      setLoading(false);
    };

    const handleSheetDoc = (sheetDoc: CloudPartySheetDoc | null) => {
      const wasHydrated = sheetHydratedRef.current;
      setSheetExists(Boolean(sheetDoc));
      setSheetHydrated(true);
      sheetHydratedRef.current = true;
      if (!sheetDoc) {
        prevRemoteSigRef.current = serializeSheetEntries([], [], []);
        lastRemoteOwnRowIdsRef.current = new Set();
        return;
      }

      const sName = partyRef.current?.name || sheetDoc.partyName || '';
      const next1 = normalizeSellerRows(sheetDoc.entries1PM || [], sName);
      const next6 = normalizeSellerRows(sheetDoc.entries6PM || [], sName);
      const next8 = normalizeSellerRows(sheetDoc.entries8PM || [], sName);
      const cleanRemote1 = sanitizeSheetEntriesForCloud(next1, sName);
      const cleanRemote6 = sanitizeSheetEntriesForCloud(next6, sName);
      const cleanRemote8 = sanitizeSheetEntriesForCloud(next8, sName);
      const sig = serializeSheetEntries(cleanRemote1, cleanRemote6, cleanRemote8);
      lastRemoteSessionSigsRef.current = {
        '1PM': serializeSheetEntries(cleanRemote1, [], []),
        '6PM': serializeSheetEntries([], cleanRemote6, []),
        '8PM': serializeSheetEntries([], [], cleanRemote8),
      };
      const emptySig = serializeSheetEntries([], [], []);
      const isRemoteEmpty = sig === emptySig;
      const prevSig = prevRemoteSigRef.current;
      prevRemoteSigRef.current = sig;
      const remoteOwnRowIds = collectOwnRowIds(cleanRemote1, cleanRemote6, cleanRemote8);
      const prevKnownRemoteOwnIds = lastRemoteOwnRowIdsRef.current;
      const prevKnownRemoteOwnSig = lastRemoteOwnSigRef.current;
      const remoteOwnSigNow = serializeSheetEntries(
        cleanRemote1.filter((r) => !r.id.startsWith('admin::')),
        cleanRemote6.filter((r) => !r.id.startsWith('admin::')),
        cleanRemote8.filter((r) => !r.id.startsWith('admin::'))
      );
      lastRemoteOwnRowIdsRef.current = remoteOwnRowIds;
      lastRemoteOwnSigRef.current = remoteOwnSigNow;

      const localEntriesDate = entriesDateRef.current || '';
      const sheetUpdatedMs = getFirestoreTimestampMs(sheetDoc.updatedAt);
      const isStrictlyNewerDate = Boolean(
        sheetDoc.date && (!localEntriesDate || sheetDoc.date > localEntriesDate)
      );
      const isStrictlyNewerThanCachedDate = Boolean(
        sheetDoc.date && localEntriesDate && sheetDoc.date > localEntriesDate
      );
      const freshlyEnteredInThisSession =
        hasEditedInCurrentSessionRef.current &&
        (!wasHydrated ||
          prevSig === '' ||
          prevSig === emptySig ||
          !sheetUpdatedMs ||
          lastLocalEditAtRef.current > sheetUpdatedMs);
      const masterEditedAfterClear =
        dirtyLocalRef.current &&
        lastLocalEditAtRef.current > 0 &&
        (freshlyEnteredInThisSession || !sheetUpdatedMs || lastLocalEditAtRef.current > sheetUpdatedMs);
      // Clear yesterday's cached/dirty rows cleanly whenever Firestore has ALREADY advanced to a newer date
      // (even if today's 1PM already has rows!) OR when Admin cleared the new-day sheet,
      // while NEVER wiping entries freshly entered by Master during this session!
      const isNewDaySheetFromCloud =
        (isStrictlyNewerThanCachedDate && !freshlyEnteredInThisSession) ||
        (sheetDoc.updatedByUid !== uid &&
          isRemoteEmpty &&
          !masterEditedAfterClear &&
          !freshlyEnteredInThisSession &&
          isStrictlyNewerDate);

      if (isNewDaySheetFromCloud) {
        // Cloud moved to a newer billing date: discard yesterday's cached/dirty rows cleanly and adopt today's sheet
        if (pendingSaveTimerRef.current !== null) {
          window.clearTimeout(pendingSaveTimerRef.current);
          pendingSaveTimerRef.current = null;
        }
        if (autoRetryTimerRef.current !== null) {
          window.clearTimeout(autoRetryTimerRef.current);
          autoRetryTimerRef.current = null;
        }
        pendingDirtySessionsRef.current.clear();
        dirtyLocalRef.current = false;
        lastLocalEditAtRef.current = 0;
        hasEditedInCurrentSessionRef.current = false;
        bootCacheHadFilledEntriesRef.current = !isRemoteEmpty;
        bootCacheRowIdsRef.current = new Set(remoteOwnRowIds);
        queuedFlushAfterFlightRef.current = false;
        lastSerializedRef.current = sig;
        entriesDateRef.current = sheetDoc.date;
        const freshDayNext: Record<SessionId, TicketEntryRow[]> = {
          '1PM': next1,
          '6PM': next6,
          '8PM': next8,
        };
        latestEntriesRef.current = freshDayNext;
        setEntries(freshDayNext);
        setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
        setSessionHistory({
          '1PM': { undo: [], redo: [] },
          '6PM': { undo: [], redo: [] },
          '8PM': { undo: [], redo: [] },
        });
        setSyncState('synced');
        setSyncErrorMsg('');
        if (partyRef.current) {
          writeSellerBootCache(
            agencyId,
            partyId,
            agencyRef.current,
            partyRef.current,
            freshDayNext,
            false,
            sheetDoc.date,
            []
          );
        }
        return;
      }

      // Skip overwriting while seller has unsaved local entries or an in-flight upload from this phone
      if ((dirtyLocalRef.current || inFlightFlushRef.current) && sheetDoc.updatedByUid === uid) {
        const nextDate = agencyRef.current?.date || sheetDoc.date || '';
        if (nextDate && (!entriesDateRef.current || nextDate > entriesDateRef.current)) {
          entriesDateRef.current = nextDate;
        }
        return;
      }

      // Ignore stale WebChannel self-echoes arriving right after a completed dbLite REST save
      // (prevents a delayed pre-edit/pre-delete snapshot from snapping the sheet back!)
      if (
        sheetDoc.updatedByUid === uid &&
        sig !== lastSerializedRef.current &&
        (recentSelfSavedSigsRef.current.has(sig) ||
          (lastCloudSaveAtRef.current > 0 && Date.now() - lastCloudSaveAtRef.current < 15_000))
      ) {
        return;
      }

      // If Main Admin edited or deleted rows on this sheet strictly after Seller/Master's last local edit,
      // accept Admin's authoritative sheet ONLY when Seller does NOT hold unsaved local additions, edits,
      // or deletions made in this session!
      const isAuthoritativeAdminUpdate =
        sheetDoc.updatedByUid !== uid &&
        sheetUpdatedMs > 0 &&
        (!lastLocalEditAtRef.current || sheetUpdatedMs >= lastLocalEditAtRef.current);

      const currentLocalOwnSig = serializeSheetEntries(
        sanitizeSheetEntriesForCloud(latestEntriesRef.current['1PM'], sName).filter(
          (r) => !r.id.startsWith('admin::')
        ),
        sanitizeSheetEntriesForCloud(latestEntriesRef.current['6PM'], sName).filter(
          (r) => !r.id.startsWith('admin::')
        ),
        sanitizeSheetEntriesForCloud(latestEntriesRef.current['8PM'], sName).filter(
          (r) => !r.id.startsWith('admin::')
        )
      );
      const hasUnsavedFreshLocalOwn =
        hasEditedInCurrentSessionRef.current &&
        (!wasHydrated ||
          currentLocalOwnSig !== prevKnownRemoteOwnSig ||
          (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
            (latestEntriesRef.current[sid] || []).some(
              (r) =>
                !isRowBlank(r) && !r.id.startsWith('admin::') && !prevKnownRemoteOwnIds.has(r.id)
            )
          ));

      if (dirtyLocalRef.current && isAuthoritativeAdminUpdate && !hasUnsavedFreshLocalOwn) {
        if (pendingSaveTimerRef.current !== null) {
          window.clearTimeout(pendingSaveTimerRef.current);
          pendingSaveTimerRef.current = null;
        }
        if (autoRetryTimerRef.current !== null) {
          window.clearTimeout(autoRetryTimerRef.current);
          autoRetryTimerRef.current = null;
        }
        pendingDirtySessionsRef.current.clear();
        dirtyLocalRef.current = false;
        hasEditedInCurrentSessionRef.current = false;
        bootCacheHadFilledEntriesRef.current = !isRemoteEmpty;
        bootCacheRowIdsRef.current = new Set(remoteOwnRowIds);
        queuedFlushAfterFlightRef.current = false;
        lastSerializedRef.current = sig;
        lastRelaySigRef.current = '';
        entriesDateRef.current = sheetDoc.date || agencyRef.current?.date || entriesDateRef.current;
        const adminApplied: Record<SessionId, TicketEntryRow[]> = {
          '1PM': next1,
          '6PM': next6,
          '8PM': next8,
        };
        latestEntriesRef.current = adminApplied;
        setEntries(adminApplied);
        setSyncState('synced');
        setSyncErrorMsg('');
        if (partyRef.current) {
          writeSellerBootCache(
            agencyId,
            partyId,
            agencyRef.current,
            partyRef.current,
            adminApplied,
            false,
            entriesDateRef.current || agencyRef.current?.date || ''
          );
        }
        return;
      }

      // If Seller/Master has unsaved local entries (pre-hydration or typed/edited/deleted in this session),
      // preserve their newest unsaved local rows & deletions while merging Admin's admin:: rows safely.
      if (dirtyLocalRef.current) {
        const nextMergedDate = agencyRef.current?.date || sheetDoc.date || entriesDateRef.current;
        if (
          nextMergedDate &&
          (!entriesDateRef.current ||
            nextMergedDate > entriesDateRef.current ||
            hasEditedInCurrentSessionRef.current)
        ) {
          entriesDateRef.current = nextMergedDate;
        }
        const nowMergeMs = Date.now();
        const isLocallyDeleted = (sid: SessionId, rowId: string): boolean => {
          const key = `${sid}::${rowId}`;
          const ts = localDeletedOwnRowsRef.current.get(key);
          if (ts === undefined) return false;
          if (nowMergeMs - ts < 120_000) return true;
          localDeletedOwnRowsRef.current.delete(key);
          return false;
        };
        const mergeAdminIntoLocal = (
          sid: SessionId,
          localRows: TicketEntryRow[],
          remoteRows: TicketEntryRow[]
        ) => {
          const remoteOwn = remoteRows.filter((r) => !isRowBlank(r) && !r.id.startsWith('admin::'));
          const remoteOwnMap = new Map(remoteOwn.map((r) => [r.id, r]));
          const localOwn = localRows.filter((r) => {
            if (isRowBlank(r) || r.id.startsWith('admin::')) return false;
            if (
              wasHydrated &&
              isAuthoritativeAdminUpdate &&
              prevKnownRemoteOwnIds.has(r.id) &&
              !remoteOwnMap.has(r.id)
            ) {
              return false;
            }
            return true;
          });
          const localIds = new Set(localOwn.map((r) => r.id));
          const extraRemoteOwn = !wasHydrated
            ? remoteOwn.filter(
                (r) =>
                  !localIds.has(r.id) &&
                  !bootCacheRowIdsRef.current.has(r.id) &&
                  !isLocallyDeleted(sid, r.id)
              )
            : [];
          const remoteAdmin = remoteRows.filter((r) => !isRowBlank(r) && r.id.startsWith('admin::'));
          return normalizeSellerRows([...remoteAdmin, ...extraRemoteOwn, ...localOwn], sName);
        };
        const prevSnap = latestEntriesRef.current;
        const mergedNext: Record<SessionId, TicketEntryRow[]> = {
          '1PM': mergeAdminIntoLocal('1PM', prevSnap['1PM'], next1),
          '6PM': mergeAdminIntoLocal('6PM', prevSnap['6PM'], next6),
          '8PM': mergeAdminIntoLocal('8PM', prevSnap['8PM'], next8),
        };
        latestEntriesRef.current = mergedNext;
        setEntries(mergedNext);
        if (partyRef.current) {
          writeSellerBootCache(
            agencyId,
            partyId,
            agencyRef.current,
            partyRef.current,
            mergedNext,
            true,
            entriesDateRef.current || agencyRef.current?.date || ''
          );
        }
        return;
      }

      const hasAnyLocalNonBlank =
        latestEntriesRef.current['1PM'].some((r) => !isRowBlank(r)) ||
        latestEntriesRef.current['6PM'].some((r) => !isRowBlank(r)) ||
        latestEntriesRef.current['8PM'].some((r) => !isRowBlank(r));

      if (sig !== lastSerializedRef.current || (isRemoteEmpty && hasAnyLocalNonBlank)) {
        lastSerializedRef.current = sig;
        lastRelaySigRef.current = '';
        entriesDateRef.current = sheetDoc.date || agencyRef.current?.date || entriesDateRef.current;
        bootCacheHadFilledEntriesRef.current = !isRemoteEmpty;
        bootCacheRowIdsRef.current = new Set(remoteOwnRowIds);
        const nextApplied: Record<SessionId, TicketEntryRow[]> = {
          '1PM': next1,
          '6PM': next6,
          '8PM': next8,
        };
        latestEntriesRef.current = nextApplied;
        setEntries(nextApplied);
        if (isRemoteEmpty) {
          setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
          setSessionHistory({
            '1PM': { undo: [], redo: [] },
            '6PM': { undo: [], redo: [] },
            '8PM': { undo: [], redo: [] },
          });
        }
      }
    };

    // Fallback stateless dbLite read ONLY if live subscribeSellerPortal hasn't delivered /agencies/{agencyId} within 16s
    const agencyFallbackTimer = window.setTimeout(() => {
      if (cancelledAgencyFetch || receivedLiveAgency || isFirestoreQuotaCooldownActive()) return;
      void fetchAgencyDocOnce(agencyId).then((freshAgency) => {
        if (!cancelledAgencyFetch && !receivedLiveAgency && freshAgency) {
          handleAgencyDoc(freshAgency);
        }
      });
    }, 16000);

    // Fallback stateless dbLite read ONLY if live onParty or onSheet hasn't delivered within 13s
    // (rescues stalled WhatsApp In-App Browser without double-reading on normal 4G/5G handshakes).
    const fallbackArmedAt = Date.now();
    const partySheetFallbackTimer = window.setTimeout(() => {
      if (
        cancelledAgencyFetch ||
        (receivedLiveParty && receivedLiveSheet) ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      void fetchSellerPartyAndSheetOnce(agencyId, partyId).then((res) => {
        if (cancelledAgencyFetch) return;
        if (res.permissionDenied && !receivedLiveParty) {
          setRevokedReason(
            'Yeh ID kisi aur browser/WhatsApp me kholi gayi hai ya Admin ne New Password set kiya hai. Dubara Login karein.'
          );
          setLoading(false);
          return;
        }
        if (res.networkFailed) {
          if (!receivedLiveParty && !partyRef.current) {
            setRevokedReason(
              'Internet slow hone ke karan data load nahi ho paya. Network check karke Retry Connection dabayein.'
            );
            setLoading(false);
          }
          return;
        }
        if (!receivedLiveParty) {
          if (!res.partyFound || !res.party) {
            setRevokedReason('Yeh Seller account agency mein nahi mila.');
            setLoading(false);
            return;
          }
          if (!res.party.active && !adminPreviewMode) {
            setRevokedReason('Admin ne aapka Seller ID pause kar diya hai.');
            setLoading(false);
            return;
          }
          handlePartyDoc(res.party);
        }
        if (!receivedLiveSheet) {
          if (lastCloudSaveAtRef.current >= fallbackArmedAt) {
            setSheetHydrated(true);
            sheetHydratedRef.current = true;
          } else {
            handleSheetDoc(res.sheet);
          }
        }
      });
    }, 13000);

    handleSheetDocRef.current = handleSheetDoc;

    const unsub = subscribeSellerPortal(
      agencyId,
      partyId,
      {
        onAgency: (docData) => {
          receivedLiveAgency = true;
          lastLiveAgencyAtRef.current = Date.now();
          handleAgencyDoc(docData);
        },
        onParty: (partyDoc) => {
          receivedLiveParty = true;
          handlePartyDoc(partyDoc);
        },
        onSheet: (sheetDoc: CloudPartySheetDoc | null) => {
          receivedLiveSheet = true;
          handleSheetDoc(sheetDoc);
        },
        onAccessRevoked: (reason) => {
          receivedLiveParty = true;
          setRevokedReason(reason);
          setLoading(false);
        },
      },
      { allowInactive: adminPreviewMode }
    );
    return () => {
      cancelledAgencyFetch = true;
      handleSheetDocRef.current = null;
      window.clearTimeout(agencyFallbackTimer);
      window.clearTimeout(partySheetFallbackTimer);
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
      }
      if (relayPushTimerRef.current !== null) {
        window.clearTimeout(relayPushTimerRef.current);
      }
      if (autoRetryTimerRef.current !== null) {
        window.clearTimeout(autoRetryTimerRef.current);
      }
      unsub();
    };
  }, [agencyId, partyId, uid, portalRetryNonce]);

  // Live App-Open & Close Presence for Master / Sub-Master / Client:
  // - Records `lastOpenedAt` immediately on open, on foreground wake, and every 2m while visible.
  // - Records `lastClosedAt` immediately via keepalive REST commit when app is hidden/switched/closed
  //   so Admin & Parent Master stop seeing "Open Now" right away.
  const latestPartyOpenCountRef = useRef<number>(0);
  latestPartyOpenCountRef.current = Math.max(
    latestPartyOpenCountRef.current,
    Number(party?.openCount) || 0
  );
  // Only direct top-level Master / Direct Seller accounts (not Sub-Master / Sub-Seller) record live Open/Close presence
  const isPartyActiveForOpen = Boolean(party && party.active !== false && !party.parentMasterId);
  useEffect(() => {
    if (adminPreviewMode || !uid || !agencyId || !partyId || !isPartyActiveForOpen) return;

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
      const baseCount = latestPartyOpenCountRef.current;
      const nextCount = incrementCount ? baseCount + 1 : Math.max(1, baseCount);
      void recordPartyAppOpen(agencyId, partyId, nextCount, { minIntervalMs, force }).then((ok) => {
        if (ok) {
          wasHiddenSinceLastOpen = false;
          if (incrementCount) {
            latestPartyOpenCountRef.current = nextCount;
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
        recordPartyAppCloseKeepalive(agencyId, partyId, cachedIdToken);
      }
    };

    // Immediate record on fresh open (force so re-open right after close flips back to Open Now immediately)
    pingOpen(15_000, true, true, true);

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
  }, [adminPreviewMode, agencyId, partyId, uid, isPartyActiveForOpen]);

  // Zero-Firestore Quota Meter Reporter so Admin Settings accurately totals Master/Seller reads & writes (0 Firebase cost)
  const partyOwnerUid = party?.ownerUid || agency?.ownerUid || '';
  const partyRoleForQuota = party?.role === 'master' ? 'master' : 'client';
  const partyNameForQuota = party?.name || '';
  useEffect(() => {
    if (adminPreviewMode || !uid || !agencyId || !partyId || !partyOwnerUid) return;
    let lastSig = '';
    let lastMs = 0;
    let timer: number | null = null;

    const push = () => {
      const u = getFirestoreDailyUsage();
      const sig = `${u.quotaDatePst}:${u.readUnits}:${u.writeUnits}`;
      if (sig === lastSig) return;
      lastSig = sig;
      lastMs = Date.now();
      void relayReportQuotaUsage({
        agencyId,
        ownerUid: partyOwnerUid,
        role: partyRoleForQuota,
        partyId,
        label: partyNameForQuota || partyRoleForQuota,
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
        if (!ok && lastSig === sig) lastSig = '';
      });
    };

    const unsub = subscribeFirestoreDailyUsage(() => {
      const elapsed = Date.now() - lastMs;
      if (elapsed >= 30_000) {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        push();
      } else if (timer === null) {
        timer = window.setTimeout(() => {
          timer = null;
          push();
        }, 30_000 - elapsed);
      }
    });

    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [adminPreviewMode, uid, agencyId, partyId, partyOwnerUid, partyRoleForQuota, partyNameForQuota]);

  // Zero-Firestore 1-Second Live Relay for Seller / Master <-> Main Admin (& Sub-Seller Chain):
  // Delivers Admin edits & Sub-Seller entries in <1s with 0 Firebase Read/Write cost!
  const partyAccessKey = party?.accessKey || '';
  useEffect(() => {
    if (adminPreviewMode || !uid || !agencyId || !partyId) return;
    return connectPartyLiveRelay({
      agencyId,
      partyId,
      accessKey: partyAccessKey,
      onSheet: (relaySheet) => {
        if (relaySheet) {
          handleSheetDocRef.current?.(relaySheet);
        }
      },
      onSubSheetsInit: (incomingSubs) => {
        if (incomingSubs.length === 0) return;
        const nowMs = Date.now();
        setSubSheets((prev) => {
          const byId = new Map<string, CloudPartySheetDoc>();
          for (const s of prev) byId.set(s.partyId, s);
          for (const inc of incomingSubs) {
            const existing = byId.get(inc.partyId);
            const incTs = getFirestoreTimestampMs(inc.updatedAt);
            const prevTs = existing ? getFirestoreTimestampMs(existing.updatedAt) : 0;
            const prevEmpty =
              !existing ||
              ((existing.entries1PM?.length || 0) === 0 &&
                (existing.entries6PM?.length || 0) === 0 &&
                (existing.entries8PM?.length || 0) === 0);
            const incFilled =
              (inc.entries1PM?.length || 0) > 0 ||
              (inc.entries6PM?.length || 0) > 0 ||
              (inc.entries8PM?.length || 0) > 0;
            if (!existing || incTs >= prevTs || (prevEmpty && incFilled)) {
              const safeTs = Math.max(incTs, prevTs + 1, nowMs);
              byId.set(inc.partyId, prevEmpty && incFilled && incTs < prevTs ? { ...inc, updatedAt: safeTs } : inc);
              liveRelaySubPartyTsRef.current[inc.partyId] = nowMs;
            }
          }
          return Array.from(byId.values());
        });
      },
      onSubSheetUpdate: (relaySub) => {
        const nowMs = Date.now();
        liveRelaySubPartyTsRef.current[relaySub.partyId] = nowMs;
        setSubSheets((prev) => {
          const byId = new Map<string, CloudPartySheetDoc>();
          for (const s of prev) byId.set(s.partyId, s);
          const existing = byId.get(relaySub.partyId);
          const prevTs = existing ? getFirestoreTimestampMs(existing.updatedAt) : 0;
          byId.set(relaySub.partyId, {
            ...relaySub,
            updatedAt: Math.max(getFirestoreTimestampMs(relaySub.updatedAt), prevTs + 1, nowMs),
          });
          return Array.from(byId.values());
        });
        const sig = serializeSheetEntries(
          relaySub.entries1PM || [],
          relaySub.entries6PM || [],
          relaySub.entries8PM || []
        );
        const prevSig = prevSubSheetSigsRef.current[relaySub.partyId];
        if (subSheetsHydratedRef.current && prevSig !== undefined && prevSig !== sig) {
          AppSounds.add();
          const msg = `Live Chain Entry aayi: ${relaySub.partyName || 'Sub-Seller'}`;
          setLiveChainAlert(msg);
          window.setTimeout(() => {
            setLiveChainAlert((curr) => (curr === msg ? '' : curr));
          }, 4500);
        }
        prevSubSheetSigsRef.current[relaySub.partyId] = sig;
      },
      onPartyBalance: (bal) => {
        if (!bal) return;
        const currParty = partyRef.current;
        if (!currParty) return;
        const matchesParty =
          (bal.partyId && bal.partyId === currParty.partyId) ||
          (bal.name && bal.name.trim().toUpperCase() === currParty.name.trim().toUpperCase());
        if (!matchesParty) return;
        const nextRate = typeof bal.rate === 'number' ? bal.rate : currParty.rate;
        const nextDue = typeof bal.due === 'number' ? bal.due : currParty.due;
        const nextJoma = typeof bal.joma === 'number' ? bal.joma : currParty.joma;
        if (
          nextRate === currParty.rate &&
          nextDue === currParty.due &&
          nextJoma === currParty.joma
        ) {
          return;
        }
        const updatedParty: CloudPartyDoc = {
          ...currParty,
          rate: nextRate,
          due: nextDue,
          joma: nextJoma,
        };
        partyRef.current = updatedParty;
        setParty(updatedParty);
      },
      onPaused: (reason) => {
        // Ignore transient reset notifications for 15s right after this phone rotated its own password
        if (
          selfPasswordRotatedAtRef.current > 0 &&
          Date.now() - selfPasswordRotatedAtRef.current < 15_000 &&
          reason.toLowerCase().includes('reset')
        ) {
          return;
        }
        setRevokedReason(reason);
        setLoading(false);
      },
    });
  }, [adminPreviewMode, agencyId, partyId, uid, partyAccessKey]);

  // Subscribe to entire downline Chain (L2 + L3 + L4 + L5+) when this Seller has Master role
  const isMasterSeller = party?.role === 'master';
  useEffect(() => {
    if (!isMasterSeller || !party) {
      setSubParties([]);
      setAllChainParties([]);
      setSubPrivates([]);
      setSubSheets([]);
      prevSubSheetSigsRef.current = {};
      subSheetsHydratedRef.current = false;
      return;
    }
    prevSubSheetSigsRef.current = {};
    subSheetsHydratedRef.current = false;
    const unsubChain = subscribeMasterSubChain(
      agencyId,
      uid,
      party.partyId,
      adminPreviewMode,
      {
        onSubParties: setSubParties,
        onAllChainParties: setAllChainParties,
        onSubPrivates: setSubPrivates,
        onSubSheets: (incomingSheets) => {
          // NEVER wipe fresh <1s Live Relay sub-seller entries with a slower/stale Firestore snapshot!
          let mergedForAlert: CloudPartySheetDoc[] = incomingSheets;
          setSubSheets((prev) => {
            const prevById = new Map<string, CloudPartySheetDoc>();
            for (const s of prev) prevById.set(s.partyId, s);
            const nextById = new Map<string, CloudPartySheetDoc>();
            for (const inc of incomingSheets) {
              const existing = prevById.get(inc.partyId);
              const hasRelayMark = (liveRelaySubPartyTsRef.current[inc.partyId] || 0) > 0;
              const incTs = getFirestoreTimestampMs(inc.updatedAt);
              const prevTs = existing ? getFirestoreTimestampMs(existing.updatedAt) : 0;
              const isNewerDate = Boolean(inc.date && existing?.date && inc.date > existing.date);
              const prevSig = existing
                ? serializeSheetEntries(existing.entries1PM || [], existing.entries6PM || [], existing.entries8PM || [])
                : '';
              const incSig = serializeSheetEntries(inc.entries1PM || [], inc.entries6PM || [], inc.entries8PM || []);
              const prevHasRows = Boolean(
                existing &&
                  ((existing.entries1PM?.length || 0) > 0 ||
                    (existing.entries6PM?.length || 0) > 0 ||
                    (existing.entries8PM?.length || 0) > 0)
              );
              const incHasRows =
                (inc.entries1PM?.length || 0) > 0 ||
                (inc.entries6PM?.length || 0) > 0 ||
                (inc.entries8PM?.length || 0) > 0;
              if (
                existing &&
                hasRelayMark &&
                !isNewerDate &&
                incSig !== prevSig &&
                (prevTs > incTs || (prevHasRows && !incHasRows))
              ) {
                nextById.set(inc.partyId, existing);
              } else {
                if (hasRelayMark && (isNewerDate || incSig === prevSig || incTs >= prevTs)) {
                  delete liveRelaySubPartyTsRef.current[inc.partyId];
                }
                nextById.set(inc.partyId, inc);
              }
            }
            // Keep brand-new live relay sub-seller sheets until Firestore lands their first doc
            for (const [pid, existing] of prevById.entries()) {
              if (!nextById.has(pid) && (liveRelaySubPartyTsRef.current[pid] || 0) > 0) {
                nextById.set(pid, existing);
              }
            }
            mergedForAlert = Array.from(nextById.values());
            return mergedForAlert;
          });
          const changedNames: string[] = [];
          for (const sh of mergedForAlert) {
            const sig = serializeSheetEntries(
              sh.entries1PM || [],
              sh.entries6PM || [],
              sh.entries8PM || []
            );
            const prevSig = prevSubSheetSigsRef.current[sh.partyId];
            if (subSheetsHydratedRef.current && prevSig !== undefined && prevSig !== sig) {
              changedNames.push(sh.partyName || 'Sub-Seller');
            }
            prevSubSheetSigsRef.current[sh.partyId] = sig;
          }
          subSheetsHydratedRef.current = true;
          if (changedNames.length > 0) {
            AppSounds.add();
            const msg = `Live Chain Entry aayi: ${Array.from(new Set(changedNames)).join(', ')}`;
            setLiveChainAlert(msg);
            window.setTimeout(() => {
              setLiveChainAlert((curr) => (curr === msg ? '' : curr));
            }, 4500);
          }
        },
      }
    );
    return () => {
      unsubChain();
    };
  }, [isMasterSeller, party?.partyId, agencyId, uid, adminPreviewMode]);

  const flushCloudSave = useCallback(
    async (
      entriesSnapshot: Record<SessionId, TicketEntryRow[]>,
      fallbackSessionId?: SessionId
    ) => {
      const currentParty = partyRef.current;
      const currentAgency = agencyRef.current;
      if (!currentParty || !currentAgency) return;

      // HARD DATE-ROLLOVER GUARD: NEVER upload yesterday's stale boot-cache rows onto a newer Agency date!
      // (Prevents closed-day 6PM/8PM rows from auto-resurrecting after Firebase 1:30 PM quota reset!)
      if (
        !adminPreviewMode &&
        currentAgency.date &&
        entriesDateRef.current &&
        entriesDateRef.current < currentAgency.date &&
        !hasEditedInCurrentSessionRef.current
      ) {
        pendingDirtySessionsRef.current.clear();
        dirtyLocalRef.current = false;
        lastLocalEditAtRef.current = 0;
        bootCacheHadFilledEntriesRef.current = false;
        bootCacheRowIdsRef.current = new Set();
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
        setSyncErrorMsg('');
        writeSellerBootCache(agencyId, partyId, currentAgency, currentParty, blank, false, currentAgency.date, []);
        return;
      }

      if (inFlightFlushRef.current) {
        queuedFlushAfterFlightRef.current = true;
        return;
      }

      const clean1 = sanitizeSheetEntriesForCloud(entriesSnapshot['1PM'], currentParty.name);
      const clean6 = sanitizeSheetEntriesForCloud(entriesSnapshot['6PM'], currentParty.name);
      const clean8 = sanitizeSheetEntriesForCloud(entriesSnapshot['8PM'], currentParty.name);
      const sig = serializeSheetEntries(clean1, clean6, clean8);
      const localSessionSigs: Record<SessionId, string> = {
        '1PM': serializeSheetEntries(clean1, [], []),
        '6PM': serializeSheetEntries([], clean6, []),
        '8PM': serializeSheetEntries([], [], clean8),
      };

      const sessionsToSaveSet = new Set<SessionId>(
        Array.from(pendingDirtySessionsRef.current).filter(
          (sid) => !isSessionEditLocked(sid)
        )
      );
      if (!sheetExistsRef.current) {
        // On initial sheet creation, never omit non-empty unlocked sessions from boot cache
        if (clean1.length > 0 && !isSessionEditLocked('1PM')) sessionsToSaveSet.add('1PM');
        if (clean6.length > 0 && !isSessionEditLocked('6PM')) sessionsToSaveSet.add('6PM');
        if (clean8.length > 0 && !isSessionEditLocked('8PM')) sessionsToSaveSet.add('8PM');
      }
      if (sessionsToSaveSet.size === 0) {
        if (fallbackSessionId && !isSessionEditLocked(fallbackSessionId)) {
          sessionsToSaveSet.add(fallbackSessionId);
        } else {
          // NEVER blindly push untouched unlocked sessions (e.g. 6PM/8PM at 1:30 PM) — only push sessions
          // whose local rows actually differ from the last known Firestore snapshot!
          (['1PM', '6PM', '8PM'] as SessionId[]).forEach((sid) => {
            if (
              !isSessionEditLocked(sid) &&
              (!lastRemoteSessionSigsRef.current[sid] ||
                localSessionSigs[sid] !== lastRemoteSessionSigsRef.current[sid])
            ) {
              sessionsToSaveSet.add(sid);
            }
          });
        }
      }
      const sessionsToSave = Array.from(sessionsToSaveSet);
      pendingDirtySessionsRef.current.clear();

      if (sessionsToSave.length === 0) {
        dirtyLocalRef.current = false;
        setSyncState('synced');
        setSyncErrorMsg('');
        return;
      }

      const effectiveSaveDate = currentAgency.date;

      inFlightFlushRef.current = true;
      queuedFlushAfterFlightRef.current = false;
      setSyncState('saving');
      setSyncErrorMsg('');
      try {
        await saveSellerOwnSheet(
          uid,
          agencyId,
          currentParty,
          effectiveSaveDate,
          clean1,
          clean6,
          clean8,
          sheetExistsRef.current,
          sessionsToSave.length > 0 ? sessionsToSave : undefined
        );
        lastSerializedRef.current = sig;
        prevRemoteSigRef.current = sig;
        recentSelfSavedSigsRef.current.add(sig);
        if (recentSelfSavedSigsRef.current.size > 15) {
          const oldestSig = recentSelfSavedSigsRef.current.values().next().value;
          if (oldestSig !== undefined) recentSelfSavedSigsRef.current.delete(oldestSig);
        }
        for (const s of sessionsToSave) {
          lastRemoteSessionSigsRef.current[s] = localSessionSigs[s];
        }
        lastRemoteOwnRowIdsRef.current = collectOwnRowIds(clean1, clean6, clean8);
        lastRemoteOwnSigRef.current = serializeSheetEntries(
          clean1.filter((r) => !r.id.startsWith('admin::')),
          clean6.filter((r) => !r.id.startsWith('admin::')),
          clean8.filter((r) => !r.id.startsWith('admin::'))
        );
        bootCacheHadFilledEntriesRef.current =
          clean1.length > 0 || clean6.length > 0 || clean8.length > 0;
        bootCacheRowIdsRef.current = new Set(lastRemoteOwnRowIdsRef.current);
        entriesDateRef.current = effectiveSaveDate || entriesDateRef.current;
        retryAttemptRef.current = 0;
        lastCloudSaveAtRef.current = Date.now();
        setSheetExists(true);
        const latestCleanSig = serializeSheetEntries(
          sanitizeSheetEntriesForCloud(latestEntriesRef.current['1PM'], currentParty.name),
          sanitizeSheetEntriesForCloud(latestEntriesRef.current['6PM'], currentParty.name),
          sanitizeSheetEntriesForCloud(latestEntriesRef.current['8PM'], currentParty.name)
        );
        if (latestCleanSig === sig) {
          dirtyLocalRef.current = false;
          setSyncState('synced');
          setSyncErrorMsg('');
        } else {
          dirtyLocalRef.current = true;
          queuedFlushAfterFlightRef.current = true;
        }
      } catch (err) {
        sessionsToSave.forEach((s) => pendingDirtySessionsRef.current.add(s));
        // Immediately halt automatic retries if Firestore daily quota is exhausted (prevents retry storms)
        if (isFirestoreQuotaExceededError(err)) {
          markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
          retryAttemptRef.current = 0;
          if (autoRetryTimerRef.current !== null) {
            window.clearTimeout(autoRetryTimerRef.current);
            autoRetryTimerRef.current = null;
          }
          setSyncErrorMsg(
            'Firebase daily limit aaj ke liye full ho gaya hai — aapki entries phone me safe hain. Reset ya upgrade ke baad Retry dabayein.'
          );
          setSyncState('error');
          return;
        }
        // Keep dirtyLocalRef true while retrying so incoming stale snapshots don't wipe user's typed rows
        lastRelaySigRef.current = '';
        if (retryAttemptRef.current < 4) {
          const delayMs = Math.min(10_000, 1500 * Math.pow(2, retryAttemptRef.current));
          retryAttemptRef.current += 1;
          setSyncState('saving');
          if (autoRetryTimerRef.current !== null) {
            window.clearTimeout(autoRetryTimerRef.current);
          }
          autoRetryTimerRef.current = window.setTimeout(() => {
            autoRetryTimerRef.current = null;
            void flushCloudSave(latestEntriesRef.current, fallbackSessionId);
          }, delayMs);
        } else {
          console.error('[KK CloudSync] Seller sheet save failed:', err);
          const rawErr = err instanceof Error ? err.message : String(err);
          const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
          setSyncErrorMsg(
            isOffline
              ? 'Internet connect nahi hai — network aate hi Retry dabayein.'
              : rawErr.includes('permission') || rawErr.includes('PERMISSION_DENIED')
                ? 'Entry save nahi hui — Retry dabayein ya 1 baar dubara login karein.'
                : 'Entry cloud par save nahi hui — Retry button dabayein.'
          );
          setSyncState('error');
        }
      } finally {
        inFlightFlushRef.current = false;
        if (queuedFlushAfterFlightRef.current && dirtyLocalRef.current && !isFirestoreQuotaCooldownActive()) {
          queuedFlushAfterFlightRef.current = false;
          void flushCloudSave(latestEntriesRef.current, fallbackSessionId);
        }
      }
    },
    [uid, agencyId, adminPreviewMode, isSessionEditLocked]
  );

  const scheduleCloudSave = useCallback(
    (
      nextEntries: Record<SessionId, TicketEntryRow[]>,
      changedSessionId: SessionId,
      instantDiscrete = false
    ) => {
      const currentParty = partyRef.current;
      const currentAgency = agencyRef.current;
      dirtyLocalRef.current = true;
      pendingDirtySessionsRef.current.add(changedSessionId);
      if (!currentParty || !currentAgency) return;

      const clean1 = sanitizeSheetEntriesForCloud(nextEntries['1PM'], currentParty.name);
      const clean6 = sanitizeSheetEntriesForCloud(nextEntries['6PM'], currentParty.name);
      const clean8 = sanitizeSheetEntriesForCloud(nextEntries['8PM'], currentParty.name);
      const sig = serializeSheetEntries(clean1, clean6, clean8);
      if (sig === lastSerializedRef.current && pendingDirtySessionsRef.current.size === 0) return;

      retryAttemptRef.current = 0;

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

      // 1. INSTANT <1s ZERO-FIRESTORE LIVE RELAY PUSH (100ms discrete, 350ms typing — 0 Firebase Reads/Writes!)
      // Streams Seller/Master entries to Main Admin & Parent Master in <1s even if Firestore quota is 0!
      const relayDelayMs = instantDiscrete ? 100 : 350;
      relayPushTimerRef.current = window.setTimeout(() => {
        relayPushTimerRef.current = null;
        const curParty = partyRef.current;
        const curAgency = agencyRef.current;
        if (!curParty || !curAgency) return;
        const live = latestEntriesRef.current;
        const r1 = sanitizeSheetEntriesForCloud(live['1PM'], curParty.name);
        const r6 = sanitizeSheetEntriesForCloud(live['6PM'], curParty.name);
        const r8 = sanitizeSheetEntriesForCloud(live['8PM'], curParty.name);
        const liveSig = serializeSheetEntries(r1, r6, r8);
        if (liveSig === lastRelaySigRef.current) return;
        const targetDate = entriesDateRef.current || curAgency.date;
        if (curAgency.date && targetDate && targetDate < curAgency.date) return;
        const sentSessions = Array.from(pendingDirtySessionsRef.current).filter(
          (s) => !isSessionEditLocked(s)
        );
        if (sentSessions.length === 0) return;
        void relayPushPartySheet({
          agencyId,
          partyId: curParty.partyId,
          accessKey: curParty.accessKey || '',
          date: targetDate,
          entries1PM: r1,
          entries6PM: r6,
          entries8PM: r8,
          changedSessions: sentSessions,
        }).then((res) => {
          if (res.paused && !adminPreviewMode) {
            setRevokedReason('Admin ne aapka Seller ID pause kar diya hai.');
            return;
          }
          if (res.staleDate) {
            lastRelaySigRef.current = '';
            if (res.agencyDate) {
              entriesDateRef.current = res.agencyDate;
            }
            if (res.sheet) {
              handleSheetDocRef.current?.(res.sheet);
            }
            return;
          }
          if (res.ok) {
            lastRelaySigRef.current = liveSig;
            // Only mark 'synced' here if Firestore is in quota cooldown; otherwise keep 'saving'
            // until Firestore confirms permanent durability so no unsaved edit looks green!
            if (isFirestoreQuotaCooldownActive()) {
              const latestNow = latestEntriesRef.current;
              const latestSigNow = serializeSheetEntries(
                sanitizeSheetEntriesForCloud(latestNow['1PM'], curParty.name),
                sanitizeSheetEntriesForCloud(latestNow['6PM'], curParty.name),
                sanitizeSheetEntriesForCloud(latestNow['8PM'], curParty.name)
              );
              if (latestSigNow === liveSig) {
                setSyncState('synced');
              }
            }
          } else if (!isFirestoreQuotaCooldownActive()) {
            // Live Relay unreachable: accelerate Firestore save to ~300ms so Admin still gets data in <=1s!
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
    [agencyId, adminPreviewMode, flushCloudSave, isSessionEditLocked]
  );

  // Auto-push any unsaved local entries recovered from boot cache once agency, party & live sheet check settle
  // (waiting for sheetHydrated ensures yesterday's stale boot cache NEVER overwrites an Admin-cleared new day!)
  useEffect(() => {
    if (!agency || !party || !sheetHydrated || !dirtyLocalRef.current) return;
    if (pendingSaveTimerRef.current !== null) return;
    if (isFirestoreQuotaCooldownActive()) return;
    const timer = window.setTimeout(() => {
      if (dirtyLocalRef.current && pendingSaveTimerRef.current === null && !isFirestoreQuotaCooldownActive()) {
        void flushCloudSave(latestEntriesRef.current);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [agency, party, sheetHydrated, flushCloudSave]);

  // Flush pending seller edits IMMEDIATELY on background/WhatsApp switch/pagehide/online (with keepalive relay!)
  useEffect(() => {
    const flushPendingBeforeLeave = () => {
      const curParty = partyRef.current;
      const curAgency = agencyRef.current;
      if (curParty) {
        writeSellerBootCache(
          agencyId,
          partyId,
          curAgency,
          curParty,
          latestEntriesRef.current,
          dirtyLocalRef.current,
          entriesDateRef.current || curAgency?.date || '',
          Array.from(pendingDirtySessionsRef.current)
        );
      }
      if (!dirtyLocalRef.current || !curParty || !curAgency) return;

      // Always send keepalive relay POST so Admin sees edits even if app is minimized immediately
      const live = latestEntriesRef.current;
      const r1 = sanitizeSheetEntriesForCloud(live['1PM'], curParty.name);
      const r6 = sanitizeSheetEntriesForCloud(live['6PM'], curParty.name);
      const r8 = sanitizeSheetEntriesForCloud(live['8PM'], curParty.name);
      const targetDate = entriesDateRef.current || curAgency.date;
      if (!(curAgency.date && targetDate && targetDate < curAgency.date)) {
        const sentSessions = Array.from(pendingDirtySessionsRef.current).filter(
          (s) => !isSessionEditLocked(s)
        );
        if (sentSessions.length > 0) {
          void relayPushPartySheet(
            {
              agencyId,
              partyId: curParty.partyId,
              accessKey: curParty.accessKey || '',
              date: targetDate,
              entries1PM: r1,
              entries6PM: r6,
              entries8PM: r8,
              changedSessions: sentSessions,
            },
            true
          );
        }
      }

      if (relayPushTimerRef.current !== null) {
        window.clearTimeout(relayPushTimerRef.current);
        relayPushTimerRef.current = null;
      }
      if (isFirestoreQuotaCooldownActive()) return;
      if (pendingSaveTimerRef.current !== null) {
        window.clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = null;
      }
      void flushCloudSave(latestEntriesRef.current);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingBeforeLeave();
      } else if (document.visibilityState === 'visible' && dirtyLocalRef.current) {
        flushPendingBeforeLeave();
      }
    };
    const handleHardLeave = () => flushPendingBeforeLeave();
    const handleOnline = () => {
      if (dirtyLocalRef.current) {
        lastRelaySigRef.current = '';
        flushPendingBeforeLeave();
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
    };
  }, [agencyId, partyId, adminPreviewMode, isSessionEditLocked, flushCloudSave]);

  const handleManualRetrySync = useCallback(() => {
    AppSounds.tap();
    clearFirestoreQuotaCooldown();
    retryAttemptRef.current = 0;
    if (autoRetryTimerRef.current !== null) {
      window.clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    if (pendingSaveTimerRef.current !== null) {
      window.clearTimeout(pendingSaveTimerRef.current);
      pendingSaveTimerRef.current = null;
    }
    const activeSid: SessionId | undefined =
      activeTab === '1PM' || activeTab === '6PM' || activeTab === '8PM' ? activeTab : undefined;
    void flushCloudSave(latestEntriesRef.current, activeSid);
  }, [activeTab, flushCloudSave]);

  const pushUndoSnapshot = (sessionId: SessionId, rows: TicketEntryRow[]) => {
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-24), rows.map((r) => ({ ...r }))],
        redo: [],
      },
    }));
  };

  const commitSessionRows = (
    sessionId: SessionId,
    rawNextRows: TicketEntryRow[],
    instantDiscrete = false
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    const sellerName = partyRef.current?.name || party?.name || '';
    const normalized = normalizeSellerRows(rawNextRows, sellerName);
    const activeBillingDate = agencyRef.current?.date || entriesDateRef.current;
    // If local state still held yesterday's entries before Firestore synced, start fresh for the new day
    // so yesterday's 6PM/8PM rows are NEVER silently re-stamped with today's billing date!
    const isRollingOverFromOldLocalDate = Boolean(
      !adminPreviewMode &&
        entriesDateRef.current &&
        activeBillingDate &&
        entriesDateRef.current < activeBillingDate
    );
    entriesDateRef.current = activeBillingDate;
    const prev = isRollingOverFromOldLocalDate
      ? {
          '1PM': createBlankRows(1),
          '6PM': createBlankRows(1),
          '8PM': createBlankRows(1),
        }
      : latestEntriesRef.current;
    if (isRollingOverFromOldLocalDate) {
      pendingDirtySessionsRef.current.clear();
      bootCacheHadFilledEntriesRef.current = false;
      bootCacheRowIdsRef.current = new Set();
    }
    const next = { ...prev, [sessionId]: normalized };
    const nowCommitMs = Date.now();
    const afterTrackedIds = new Set(
      normalized
        .filter((r) => !isRowBlank(r) && (adminPreviewMode || !r.id.startsWith('admin::')))
        .map((r) => r.id)
    );
    for (const r of prev[sessionId] || []) {
      if (
        !isRowBlank(r) &&
        (adminPreviewMode || !r.id.startsWith('admin::')) &&
        !afterTrackedIds.has(r.id)
      ) {
        localDeletedOwnRowsRef.current.set(`${sessionId}::${r.id}`, nowCommitMs);
      }
    }
    for (const id of afterTrackedIds) {
      localDeletedOwnRowsRef.current.delete(`${sessionId}::${id}`);
    }
    latestEntriesRef.current = next;
    dirtyLocalRef.current = true;
    hasEditedInCurrentSessionRef.current = true;
    pendingDirtySessionsRef.current.add(sessionId);
    lastLocalEditAtRef.current = nowCommitMs;
    // Synchronous local backup BEFORE cloud save & React re-render so minimizing/closing app NEVER loses rows
    if (partyRef.current) {
      writeSellerBootCache(
        agencyId,
        partyId,
        agencyRef.current,
        partyRef.current,
        next,
        true,
        activeBillingDate,
        Array.from(pendingDirtySessionsRef.current)
      );
    }
    scheduleCloudSave(next, sessionId, instantDiscrete);
    setEntries(next);
  };

  const handleUpdateSessionRow = (
    sessionId: SessionId,
    rowId: string,
    patch: Partial<TicketEntryRow>
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    const sellerName = partyRef.current?.name || party?.name || '';
    const prevRows = latestEntriesRef.current[sessionId];
    const updated = prevRows.map((r) => {
      if (r.id !== rowId) return r;
      const merged = { ...r, ...patch, name: sellerName };
      const clearedData =
        !merged.item.trim() && !merged.start.trim() && !merged.end.trim() && !merged.qtyOverride.trim();
      return clearedData ? { ...merged, name: '' } : merged;
    });
    commitSessionRows(sessionId, updated, false);
  };

  const handleDeleteSessionRow = (sessionId: SessionId, rowId: string) => {
    if (isSessionEditLocked(sessionId)) return;
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    commitSessionRows(
      sessionId,
      prevRows.filter((r) => r.id !== rowId),
      true
    );
  };

  const handleDeleteSessionRows = (sessionId: SessionId, rowIds: string[]) => {
    if (isSessionEditLocked(sessionId)) return;
    if (rowIds.length === 0) return;
    const idSet = new Set(rowIds);
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    commitSessionRows(
      sessionId,
      prevRows.filter((r) => !idSet.has(r.id)),
      true
    );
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
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const updated = prevRows.map((row) => {
      const fields = map.get(row.id);
      if (!fields) return row;
      const next = { ...row };
      if (fields.has('item')) next.item = '';
      if (fields.has('start')) next.start = '';
      if (fields.has('end')) next.end = '';
      if (fields.has('qtyOverride')) next.qtyOverride = '';
      if (fields.has('item') || fields.has('start') || fields.has('end')) {
        next.qtyOverride = '';
        next.rangeOverride = '';
      }
      if (!next.item.trim() && !next.start.trim() && !next.end.trim() && !next.qtyOverride.trim()) {
        next.name = '';
      }
      return next;
    });
    commitSessionRows(sessionId, updated, true);
  };

  const handleBatchPatchSessionRows = (
    sessionId: SessionId,
    patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }>
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    if (patches.length === 0) return;
    const sellerName = partyRef.current?.name || party?.name || '';
    const map = new Map(patches.map((p) => [p.rowId, p.patch]));
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const updated = prevRows.map((row) => {
      const p = map.get(row.id);
      if (!p) return row;
      return { ...row, ...p, name: sellerName };
    });
    commitSessionRows(sessionId, updated, false);
  };

  const handleQuickAddEntry = (
    sessionId: SessionId,
    entry: Omit<TicketEntryRow, 'id'>
  ) => {
    if (isSessionEditLocked(sessionId)) return;
    const sellerName = partyRef.current?.name || party?.name || '';
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const newRow: TicketEntryRow = {
      ...entry,
      name: sellerName,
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
    const sellerName = partyRef.current?.name || party?.name || '';
    const prevRows = latestEntriesRef.current[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const newRows: TicketEntryRow[] = newEntries.map((e, i) => ({
      ...e,
      name: sellerName,
      id: `${createEmptyRow().id}-${i}`,
    }));
    setRecentlyPastedIds((prev) => ({
      ...prev,
      [sessionId]: newRows.map((r) => r.id),
    }));
    if (targetRowId) {
      const idx = prevRows.findIndex((r) => r.id === targetRowId);
      if (idx !== -1) {
        const merged = isRowBlank(prevRows[idx])
          ? [...prevRows.slice(0, idx), ...newRows, ...prevRows.slice(idx + 1)]
          : [...prevRows.slice(0, idx + 1), ...newRows, ...prevRows.slice(idx + 1)];
        commitSessionRows(sessionId, merged, true);
        return;
      }
    }
    commitSessionRows(sessionId, [...prevRows, ...newRows], true);
  };

  const handleUndoSession = (sessionId: SessionId) => {
    if (isSessionEditLocked(sessionId)) return;
    const stack = sessionHistory[sessionId];
    if (stack.undo.length === 0) return;
    const prevSnapshot = stack.undo[stack.undo.length - 1];
    const currentRows = latestEntriesRef.current[sessionId];
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: prev[sessionId].undo.slice(0, -1),
        redo: [...prev[sessionId].redo.slice(-24), currentRows.map((r) => ({ ...r }))],
      },
    }));
    commitSessionRows(sessionId, prevSnapshot, true);
  };

  const handleRedoSession = (sessionId: SessionId) => {
    if (isSessionEditLocked(sessionId)) return;
    const stack = sessionHistory[sessionId];
    if (stack.redo.length === 0) return;
    const nextSnapshot = stack.redo[stack.redo.length - 1];
    const currentRows = latestEntriesRef.current[sessionId];
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-24), currentRows.map((r) => ({ ...r }))],
        redo: prev[sessionId].redo.slice(0, -1),
      },
    }));
    commitSessionRows(sessionId, nextSnapshot, true);
  };

  // Calculations scoped strictly to this Seller's entries & Admin's official rate + winning numbers
  const sellerConfig: AgencyConfig = useMemo(() => {
    const base = createEmptyAppState().config;
    const sellerLimit =
      typeof agency?.sellerLimitThreshold === 'number' && agency.sellerLimitThreshold >= 1
        ? agency.sellerLimitThreshold
        : 20;
    return {
      ...base,
      limitThreshold: sellerLimit,
      sellerLimitThreshold: sellerLimit,
      disableOver10Watch: true,
      excludedPrizeNames: (
        agency?.excludedPrizeNames && agency.excludedPrizeNames.length > 0
          ? agency.excludedPrizeNames
          : base.excludedPrizeNames
      ).filter((n) => !isMyChoiceName(n)),
      itemOptions:
        agency?.itemOptions && agency.itemOptions.length > 0
          ? agency.itemOptions
          : base.itemOptions,
    };
  }, [agency?.sellerLimitThreshold, agency?.excludedPrizeNames, agency?.itemOptions]);

  const limitThreshold = sellerConfig.limitThreshold;
  const excludedNames = sellerConfig.excludedPrizeNames;
  const itemOptions = sellerConfig.itemOptions;

  const isEntryBlank = (r: TicketEntryRow): boolean =>
    !String(r.start || '').trim() &&
    !String(r.end || '').trim() &&
    !String(r.qtyOverride || '').trim() &&
    !String(r.rangeOverride || '').trim();

  // Reconstruct archived own entries, sub-seller sheets, sub-parties, and winning numbers when Restore mode is active
  const restoredData = useMemo(() => {
    if (!restoredSnapshot || !party) return null;

    const ownEntries: Record<SessionId, TicketEntryRow[]> = {
      '1PM': [],
      '6PM': [],
      '8PM': [],
    };
    const subSheetMap = new Map<
      string,
      { name: string; '1PM': TicketEntryRow[]; '6PM': TicketEntryRow[]; '8PM': TicketEntryRow[] }
    >();

    for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
      const list = restoredSnapshot.entries?.[sid] || [];
      for (const r of list) {
        if (!r || isEntryBlank(r)) continue;
        if (r.id && r.id.startsWith('sub::')) {
          const parts = r.id.split('::');
          const subPid = parts[1] || r.name || 'sub';
          const origId = parts.slice(2).join('::') || r.id;
          let bucket = subSheetMap.get(subPid);
          if (!bucket) {
            bucket = {
              name: (r.name || 'SUB').trim(),
              '1PM': [],
              '6PM': [],
              '8PM': [],
            };
            subSheetMap.set(subPid, bucket);
          }
          bucket[sid].push({
            ...r,
            id: origId,
          });
        } else {
          ownEntries[sid].push(r);
        }
      }
    }

    const hasRestoredEntries =
      ownEntries['1PM'].length > 0 ||
      ownEntries['6PM'].length > 0 ||
      ownEntries['8PM'].length > 0 ||
      subSheetMap.size > 0;

    const partyUpper = party.name.trim().toUpperCase();
    const liveAllById = new Map<string, CloudPartyDoc>(
      (allChainParties.length > 0 ? allChainParties : subParties).map((p) => [p.partyId, p])
    );
    const liveDirectIds = new Set(subParties.map((p) => p.partyId));

    const snapOwnSeller = (restoredSnapshot.sellers || []).find(
      (s) => s.id === party.partyId || s.name.trim().toUpperCase() === partyUpper
    );
    const restoredPartyDoc: CloudPartyDoc = snapOwnSeller
      ? {
          ...party,
          rate: snapOwnSeller.rate,
          due: snapOwnSeller.due,
          joma: snapOwnSeller.joma,
        }
      : party;

    const restoredAllChain: CloudPartyDoc[] = [];
    const restoredDirectSubs: CloudPartyDoc[] = [];
    const seenSubIds = new Set<string>([party.partyId]);

    for (const s of restoredSnapshot.sellers || []) {
      if (!s || s.id === party.partyId || s.name.trim().toUpperCase() === partyUpper) continue;
      if (seenSubIds.has(s.id)) continue;
      seenSubIds.add(s.id);
      const liveMatch = liveAllById.get(s.id);
      const isDirect = liveMatch ? liveMatch.parentMasterId === party.partyId : true;
      const doc: CloudPartyDoc = liveMatch
        ? {
            ...liveMatch,
            name: s.name || liveMatch.name,
            rate: s.rate,
            due: s.due,
            joma: s.joma,
          }
        : {
            ...party,
            partyId: s.id,
            name: s.name,
            role: 'client',
            parentMasterId: party.partyId,
            parentMasterUid: party.assignedUid || '',
            assignedUid: '',
            rate: s.rate,
            due: s.due,
            joma: s.joma,
            active: true,
          };
      restoredAllChain.push(doc);
      if (isDirect || liveDirectIds.has(s.id)) {
        restoredDirectSubs.push(doc);
      }
    }

    // Fallback for older snapshots saved before `sellers` was populated: reconstruct sub-parties from sellerSummaries
    if (isMasterSeller && restoredDirectSubs.length === 0) {
      for (let i = 0; i < (restoredSnapshot.sellerSummaries || []).length; i += 1) {
        const sum = restoredSnapshot.sellerSummaries[i];
        const sumUpper = (sum.name || '').trim().toUpperCase();
        if (!sumUpper) continue;
        if (restoredSnapshot.sellerSummaries.length === 1 && sumUpper === partyUpper) continue;
        const liveByName = subParties.find((p) => p.name.trim().toUpperCase() === sumUpper);
        const pid = liveByName?.partyId || `arch-sub-${i}-${sumUpper.replace(/[^A-Z0-9]/g, '')}`;
        if (seenSubIds.has(pid)) continue;
        seenSubIds.add(pid);
        const derivedRate = sum.sold > 0 ? round2(sum.bill / sum.sold) : liveByName?.rate || 0;
        const doc: CloudPartyDoc = liveByName
          ? {
              ...liveByName,
              rate: derivedRate,
              due: sum.due,
              joma: sum.joma,
            }
          : {
              ...party,
              partyId: pid,
              name: sum.name,
              role: 'client',
              parentMasterId: party.partyId,
              parentMasterUid: party.assignedUid || '',
              assignedUid: '',
              rate: derivedRate,
              due: sum.due,
              joma: sum.joma,
              active: true,
            };
        restoredDirectSubs.push(doc);
        restoredAllChain.push(doc);
      }
    }

    // Also include any sub-sheet party that appeared in entries but wasn't in sellers
    for (const [subPid, bucket] of subSheetMap.entries()) {
      if (seenSubIds.has(subPid)) continue;
      seenSubIds.add(subPid);
      const liveMatch = liveAllById.get(subPid);
      const doc: CloudPartyDoc = liveMatch || {
        ...party,
        partyId: subPid,
        name: bucket.name,
        role: 'client',
        parentMasterId: party.partyId,
        parentMasterUid: party.assignedUid || '',
        assignedUid: '',
        rate: 0,
        due: 0,
        joma: 0,
        active: true,
      };
      restoredAllChain.push(doc);
      if (doc.parentMasterId === party.partyId) {
        restoredDirectSubs.push(doc);
      }
    }

    const restoredSubSheets: CloudPartySheetDoc[] = Array.from(subSheetMap.entries()).map(
      ([subPid, bucket]) => {
        const matched = restoredAllChain.find((p) => p.partyId === subPid);
        return {
          agencyId: party.agencyId,
          sheetId: subPid,
          partyId: subPid,
          partyName: matched?.name || bucket.name,
          role: matched?.role || 'client',
          ownerUid: party.ownerUid,
          adminUids: party.adminUids,
          assignedUid: matched?.assignedUid || '',
          parentMasterId: matched?.parentMasterId || party.partyId,
          parentMasterUid: matched?.parentMasterUid || party.assignedUid || '',
          date: restoredSnapshot.date,
          entries1PM: bucket['1PM'],
          entries6PM: bucket['6PM'],
          entries8PM: bucket['8PM'],
          updatedByUid: '',
        };
      }
    );

    const buildFallbackBillFromSummary = (
      id: string,
      sum: ArchivedSellerSummary,
      rateHint: number,
      prizesForSeller: PrizeListRow[]
    ): SellerBillRow => {
      const rate = rateHint > 0 ? rateHint : sum.sold > 0 ? round2(sum.bill / sum.sold) : 0;
      let p1 = 0;
      let p6 = 0;
      let p8 = 0;
      for (const pr of prizesForSeller) {
        const amt = Number(pr.total) || 0;
        if (pr.time === '1PM') p1 += amt;
        else if (pr.time === '6PM') p6 += amt;
        else if (pr.time === '8PM') p8 += amt;
      }
      const amt1pm = typeof sum.amt1pm === 'number' ? round2(sum.amt1pm) : round2(p1);
      const amt6pm = typeof sum.amt6pm === 'number' ? round2(sum.amt6pm) : round2(p6);
      const amt8pm = typeof sum.amt8pm === 'number' ? round2(sum.amt8pm) : round2(p8);
      const dateLabel = formatDateDDMMYYYY(restoredSnapshot.date);
      const msg = [
        `*KK AGENCY BILL (${dateLabel})*`,
        `Name: *${sum.name}*`,
        `1PM: ${formatINR(sum.mor)} | 6PM: ${formatINR(sum.day)} | 8PM: ${formatINR(sum.eve)}`,
        `Total Sold: ${formatINR(sum.sold)}`,
        `Gross Bill: ${formatINR(sum.bill)}`,
        `Prize (-): ${formatINR(sum.prizeTotal)}`,
        `Fresh: ${formatINR(sum.fresh)}`,
        `Joma (-): ${formatINR(sum.joma)} | Due (+): ${formatINR(sum.due)}`,
        `*NET TOTAL: ${formatINR(sum.total)}*`,
      ].join('\n');
      return {
        id,
        name: sum.name,
        mobile: '',
        rate,
        due: sum.due,
        joma: sum.joma,
        mor: sum.mor,
        day: sum.day,
        eve: sum.eve,
        sold: sum.sold,
        amt1pm,
        amt6pm,
        amt8pm,
        bill: sum.bill,
        prizeTotal: sum.prizeTotal,
        fresh: sum.fresh,
        total: sum.total,
        prizes: prizesForSeller,
        waMessage: msg,
        waUrl: `https://wa.me/?text=${encodeURIComponent(msg)}`,
      };
    };

    return {
      snapshot: restoredSnapshot,
      partyDoc: restoredPartyDoc,
      ownEntries,
      subSheets: restoredSubSheets,
      subParties: restoredDirectSubs,
      allChainParties: restoredAllChain,
      hasRestoredEntries,
      winningRaw: {
        '1PM': restoredSnapshot.winningRaw?.['1PM'] || '',
        '6PM': restoredSnapshot.winningRaw?.['6PM'] || '',
        '8PM': restoredSnapshot.winningRaw?.['8PM'] || '',
      },
      buildFallbackBillFromSummary,
    };
  }, [restoredSnapshot, party, allChainParties, subParties, isMasterSeller]);

  const effectiveParty = restoredData ? restoredData.partyDoc : party;
  const effectiveEntries = restoredData ? restoredData.ownEntries : entries;
  const effectiveSubSheets = restoredData ? restoredData.subSheets : subSheets;
  const effectiveSubParties = restoredData ? restoredData.subParties : subParties;
  const effectiveAllChainParties = restoredData ? restoredData.allChainParties : allChainParties;

  // Live computations split per-session so editing 1PM never recomputes 6PM/8PM
  const liveComp1PM = useMemo(
    () => processSessionRows(entries['1PM'], '1PM', sellerConfig),
    [entries['1PM'], sellerConfig]
  );
  const liveComp6PM = useMemo(
    () => processSessionRows(entries['6PM'], '6PM', sellerConfig),
    [entries['6PM'], sellerConfig]
  );
  const liveComp8PM = useMemo(
    () => processSessionRows(entries['8PM'], '8PM', sellerConfig),
    [entries['8PM'], sellerConfig]
  );
  const liveSessionComputations: Record<SessionId, SessionComputation> = useMemo(
    () => ({
      '1PM': liveComp1PM,
      '6PM': liveComp6PM,
      '8PM': liveComp8PM,
    }),
    [liveComp1PM, liveComp6PM, liveComp8PM]
  );

  // Active view computations (switches cleanly to Restored Archive when viewing history)
  const sessionComputations: Record<SessionId, SessionComputation> = useMemo(
    () =>
      restoredData
        ? {
            '1PM': processSessionRows(effectiveEntries['1PM'], '1PM', sellerConfig),
            '6PM': processSessionRows(effectiveEntries['6PM'], '6PM', sellerConfig),
            '8PM': processSessionRows(effectiveEntries['8PM'], '8PM', sellerConfig),
          }
        : liveSessionComputations,
    [restoredData, effectiveEntries, sellerConfig, liveSessionComputations]
  );

  // Defer secondary chain rollups & prize scans so typing/pasting never drops a frame
  const deferredEffectiveEntries = useDeferredValue(effectiveEntries);
  const deferredEffectiveSubSheets = useDeferredValue(effectiveSubSheets);
  const deferredSessionComputations = useDeferredValue(sessionComputations);

  // Combined Chain Computations (Own + Sub-Sellers) split PER-SESSION so editing 1PM NEVER recomputes 6PM/8PM!
  const computeMasterRollupSession = useCallback(
    (sid: SessionId, ownRows: TicketEntryRow[], fallbackComp: SessionComputation): SessionComputation => {
      if (!isMasterSeller || !effectiveParty || deferredEffectiveSubSheets.length === 0) {
        return fallbackComp;
      }
      const subRows: TicketEntryRow[] = [];
      for (const sh of deferredEffectiveSubSheets) {
        const list =
          sid === '1PM' ? sh.entries1PM : sid === '6PM' ? sh.entries6PM : sh.entries8PM;
        for (const r of list || []) {
          subRows.push({
            ...r,
            id: `sub::${sh.partyId}::${r.id}`,
            name: effectiveParty.name,
          });
        }
      }
      return processSessionRows([...ownRows, ...subRows], sid, sellerConfig);
    },
    [isMasterSeller, effectiveParty, deferredEffectiveSubSheets, sellerConfig]
  );

  const chainMaster1PM = useMemo(
    () => computeMasterRollupSession('1PM', deferredEffectiveEntries['1PM'] || [], deferredSessionComputations['1PM']),
    [computeMasterRollupSession, deferredEffectiveEntries['1PM'], deferredSessionComputations['1PM']]
  );
  const chainMaster6PM = useMemo(
    () => computeMasterRollupSession('6PM', deferredEffectiveEntries['6PM'] || [], deferredSessionComputations['6PM']),
    [computeMasterRollupSession, deferredEffectiveEntries['6PM'], deferredSessionComputations['6PM']]
  );
  const chainMaster8PM = useMemo(
    () => computeMasterRollupSession('8PM', deferredEffectiveEntries['8PM'] || [], deferredSessionComputations['8PM']),
    [computeMasterRollupSession, deferredEffectiveEntries['8PM'], deferredSessionComputations['8PM']]
  );

  const chainMasterRollupComputations: Record<SessionId, SessionComputation> = useMemo(
    () => ({
      '1PM': chainMaster1PM,
      '6PM': chainMaster6PM,
      '8PM': chainMaster8PM,
    }),
    [chainMaster1PM, chainMaster6PM, chainMaster8PM]
  );

  // Map every descendant sheet (L2, L3, L4...) to its individual seller name for Prize List — split PER-SESSION!
  const chainPartyById = useMemo(
    () => new Map<string, CloudPartyDoc>(effectiveAllChainParties.map((p) => [p.partyId, p])),
    [effectiveAllChainParties]
  );

  const computeIndividualChainSession = useCallback(
    (sid: SessionId, ownRows: TicketEntryRow[], fallbackComp: SessionComputation): SessionComputation => {
      if (!isMasterSeller || !effectiveParty || deferredEffectiveSubSheets.length === 0) {
        return fallbackComp;
      }
      const subRows: TicketEntryRow[] = [];
      for (const sh of deferredEffectiveSubSheets) {
        const matchedSub =
          chainPartyById.get(sh.partyId) || effectiveSubParties.find((p) => p.partyId === sh.partyId);
        const subName = (matchedSub?.name || sh.partyName || 'SUB').trim();
        const list =
          sid === '1PM' ? sh.entries1PM : sid === '6PM' ? sh.entries6PM : sh.entries8PM;
        for (const r of list || []) {
          subRows.push({
            ...r,
            id: `sub::${sh.partyId}::${r.id}`,
            name: subName,
          });
        }
      }
      return processSessionRows([...ownRows, ...subRows], sid, sellerConfig);
    },
    [isMasterSeller, effectiveParty, deferredEffectiveSubSheets, chainPartyById, effectiveSubParties, sellerConfig]
  );

  const chainIndiv1PM = useMemo(
    () => computeIndividualChainSession('1PM', deferredEffectiveEntries['1PM'] || [], deferredSessionComputations['1PM']),
    [computeIndividualChainSession, deferredEffectiveEntries['1PM'], deferredSessionComputations['1PM']]
  );
  const chainIndiv6PM = useMemo(
    () => computeIndividualChainSession('6PM', deferredEffectiveEntries['6PM'] || [], deferredSessionComputations['6PM']),
    [computeIndividualChainSession, deferredEffectiveEntries['6PM'], deferredSessionComputations['6PM']]
  );
  const chainIndiv8PM = useMemo(
    () => computeIndividualChainSession('8PM', deferredEffectiveEntries['8PM'] || [], deferredSessionComputations['8PM']),
    [computeIndividualChainSession, deferredEffectiveEntries['8PM'], deferredSessionComputations['8PM']]
  );

  const chainIndividualComputations: Record<SessionId, SessionComputation> = useMemo(
    () => ({
      '1PM': chainIndiv1PM,
      '6PM': chainIndiv6PM,
      '8PM': chainIndiv8PM,
    }),
    [chainIndiv1PM, chainIndiv6PM, chainIndiv8PM]
  );

  // Roll up nested L3/L4/L5+ sheets into their direct L2 branch under this Master for accurate direct Sub-Seller billing
  const chainDirectBranchComputationsRaw: Record<SessionId, SessionComputation> | null = useMemo(() => {
    if (!isMasterSeller || !effectiveParty || deferredEffectiveSubSheets.length === 0) {
      return null;
    }
    const allById = new Map<string, CloudPartyDoc>(effectiveAllChainParties.map((p) => [p.partyId, p]));
    const directById = new Map<string, CloudPartyDoc>(effectiveSubParties.map((p) => [p.partyId, p]));

    const resolveDirectBranchName = (sh: CloudPartySheetDoc): string => {
      let currId = sh.partyId;
      let parentId = allById.get(currId)?.parentMasterId || sh.parentMasterId || '';
      const visited = new Set<string>();
      while (currId && !visited.has(currId)) {
        visited.add(currId);
        if (parentId === effectiveParty.partyId && directById.has(currId)) {
          return directById.get(currId)!.name.trim();
        }
        if (!parentId || parentId === effectiveParty.partyId) break;
        currId = parentId;
        parentId = allById.get(currId)?.parentMasterId || '';
      }
      return (directById.get(sh.partyId)?.name || allById.get(sh.partyId)?.name || sh.partyName || 'SUB').trim();
    };

    const combineBranches = (sid: SessionId): TicketEntryRow[] => {
      const subRows: TicketEntryRow[] = [];
      for (const sh of deferredEffectiveSubSheets) {
        const branchName = resolveDirectBranchName(sh);
        const list =
          sid === '1PM' ? sh.entries1PM : sid === '6PM' ? sh.entries6PM : sh.entries8PM;
        for (const r of list || []) {
          subRows.push({
            ...r,
            id: `branch::${sh.partyId}::${r.id}`,
            name: branchName,
          });
        }
      }
      return subRows;
    };
    return {
      '1PM': processSessionRows(combineBranches('1PM'), '1PM', sellerConfig),
      '6PM': processSessionRows(combineBranches('6PM'), '6PM', sellerConfig),
      '8PM': processSessionRows(combineBranches('8PM'), '8PM', sellerConfig),
    };
  }, [
    isMasterSeller,
    effectiveParty,
    deferredEffectiveSubSheets,
    effectiveAllChainParties,
    effectiveSubParties,
    sellerConfig,
  ]);

  const chainDirectBranchComputations = chainDirectBranchComputationsRaw ?? deferredSessionComputations;

  const parsedWinning = useMemo(
    () =>
      parseWinningNumbers(
        restoredData
          ? restoredData.winningRaw
          : {
              '1PM': agency?.winning1PM || '',
              '6PM': agency?.winning6PM || '',
              '8PM': agency?.winning8PM || '',
            }
      ),
    [restoredData, agency?.winning1PM, agency?.winning6PM, agency?.winning8PM]
  );

  const hasParsedWinningNumbers =
    parsedWinning['1PM'].length > 0 ||
    parsedWinning['6PM'].length > 0 ||
    parsedWinning['8PM'].length > 0;

  const hasAnyWinningNumbers =
    hasParsedWinningNumbers ||
    Boolean(restoredData && (restoredData.snapshot.prizeList?.length || 0) > 0);

  // Short-circuit all 3 prize scans when winning numbers are empty (0ms CPU overhead while typing all day!)
  const { prizeList: computedPrizeList } = useMemo(
    () =>
      hasParsedWinningNumbers
        ? generatePrizeAndLimitData(chainIndividualComputations, parsedWinning, sellerConfig)
        : { prizeList: [] as PrizeListRow[] },
    [hasParsedWinningNumbers, chainIndividualComputations, parsedWinning, sellerConfig]
  );

  const prizeList: PrizeListRow[] = useMemo(() => {
    if (restoredData) {
      const snap = restoredData.snapshot;
      const savedPrizes = snap.prizeList || [];
      if (!restoredData.hasRestoredEntries || snap.entriesTruncated) {
        return savedPrizes;
      }
      if (savedPrizes.length > 0) {
        const computedSum = round2(computedPrizeList.reduce((a, b) => a + (Number(b.total) || 0), 0));
        const savedSum = round2(savedPrizes.reduce((a, b) => a + (Number(b.total) || 0), 0));
        if (
          computedPrizeList.length === 0 ||
          Math.abs(computedSum - savedSum) > 0.01 ||
          computedPrizeList.length !== savedPrizes.length
        ) {
          return savedPrizes;
        }
      }
    }
    return computedPrizeList;
  }, [restoredData, computedPrizeList]);

  // Branch-rolled prize list (for deducting nested chain prizes from direct Sub-Seller bills)
  const { prizeList: branchRollupPrizeList } = useMemo(
    () =>
      hasParsedWinningNumbers
        ? generatePrizeAndLimitData(chainDirectBranchComputations, parsedWinning, sellerConfig)
        : { prizeList: [] as PrizeListRow[] },
    [hasParsedWinningNumbers, chainDirectBranchComputations, parsedWinning, sellerConfig]
  );

  // Master's rolled-up prize list (for Admin Bill deduction: own + entire chain combined under Master's name)
  const { prizeList: masterRollupPrizeList } = useMemo(
    () =>
      hasParsedWinningNumbers
        ? generatePrizeAndLimitData(chainMasterRollupComputations, parsedWinning, sellerConfig)
        : { prizeList: [] as PrizeListRow[] },
    [hasParsedWinningNumbers, chainMasterRollupComputations, parsedWinning, sellerConfig]
  );

  // Silently warm lazy tabs during browser idle time so tab switching feels 0ms instant
  useEffect(() => {
    const cancel = scheduleIdlePersistence(() => {
      void import('./PrizeListView');
      void import('./ArchiveView');
      if (isMasterSeller) {
        void import('./MasterChainTab');
      }
    }, 1400);
    return cancel;
  }, [isMasterSeller]);

  const sellerList: Seller[] = useMemo(() => {
    if (!effectiveParty) return [];
    const list: Seller[] = [
      {
        id: effectiveParty.partyId,
        name: effectiveParty.name,
        mobile: '',
        rate: effectiveParty.rate,
        due: effectiveParty.due,
        joma: effectiveParty.joma,
      },
    ];
    if (isMasterSeller) {
      const seen = new Set<string>([effectiveParty.partyId]);
      const sourceParties =
        effectiveAllChainParties.length > 0 ? effectiveAllChainParties : effectiveSubParties;
      for (const sp of sourceParties) {
        if (seen.has(sp.partyId)) continue;
        seen.add(sp.partyId);
        const priv = subPrivates.find((pr) => pr.partyId === sp.partyId);
        list.push({
          id: sp.partyId,
          name: sp.name,
          mobile: priv?.mobile || '',
          rate: sp.rate,
          due: sp.due,
          joma: sp.joma,
        });
      }
    }
    return list;
  }, [effectiveParty, isMasterSeller, effectiveAllChainParties, effectiveSubParties, subPrivates]);

  const myBill = useMemo(() => {
    if (!effectiveParty) return null;
    const masterOnly: Seller[] = [
      {
        id: effectiveParty.partyId,
        name: effectiveParty.name,
        mobile: '',
        rate: effectiveParty.rate,
        due: effectiveParty.due,
        joma: effectiveParty.joma,
      },
    ];
    const computedBills =
      !restoredData || (restoredData.hasRestoredEntries && !restoredData.snapshot.entriesTruncated)
        ? computeSellerBills(
            masterOnly,
            chainMasterRollupComputations,
            masterRollupPrizeList,
            effectiveBillingDate
          )
        : [];
    const computedBill = computedBills[0] || null;

    if (restoredData) {
      const snap = restoredData.snapshot;
      const partyUpper = effectiveParty.name.trim().toUpperCase();
      const matchedSum = (snap.sellerSummaries || []).find(
        (s) => s.name.trim().toUpperCase() === partyUpper
      );
      const authSum =
        isMasterSeller && effectiveSubParties.length > 0
          ? snap.adminAccountSummary || matchedSum
          : matchedSum || snap.adminAccountSummary;

      const mustUseAuthoritativeSummary =
        !restoredData.hasRestoredEntries ||
        Boolean(snap.entriesTruncated) ||
        !computedBill ||
        Boolean(
          authSum &&
            (Math.abs(computedBill.sold - authSum.sold) > 0.01 ||
              Math.abs(computedBill.bill - authSum.bill) > 0.01 ||
              Math.abs(computedBill.prizeTotal - authSum.prizeTotal) > 0.01 ||
              Math.abs(computedBill.total - authSum.total) > 0.01)
        );

      if (mustUseAuthoritativeSummary) {
        if (authSum) {
          const partyPrizes = (snap.prizeList || []).filter(
            (p) => p.name.trim().toUpperCase() === partyUpper
          );
          const effectivePrizes =
            partyPrizes.length > 0
              ? partyPrizes
              : isMasterSeller
                ? snap.prizeList || []
                : [];
          return restoredData.buildFallbackBillFromSummary(
            effectiveParty.partyId,
            authSum,
            effectiveParty.rate,
            effectivePrizes
          );
        }
        // Older Master snapshot where sellerSummaries only listed sub-sellers: build aggregate summary
        const mor = round2((snap.sellerSummaries || []).reduce((a, b) => a + b.mor, 0));
        const day = round2((snap.sellerSummaries || []).reduce((a, b) => a + b.day, 0));
        const eve = round2((snap.sellerSummaries || []).reduce((a, b) => a + b.eve, 0));
        const sold = round2(snap.totalSold || mor + day + eve);
        const bill = round2(effectiveParty.rate > 0 ? sold * effectiveParty.rate : snap.totalBill);
        const prizeTotal = round2(snap.totalPrize || 0);
        const fresh = round2(bill - prizeTotal);
        const total = round2(fresh + effectiveParty.due - effectiveParty.joma);
        return restoredData.buildFallbackBillFromSummary(
          effectiveParty.partyId,
          {
            name: effectiveParty.name,
            mor,
            day,
            eve,
            sold,
            bill,
            prizeTotal,
            fresh,
            joma: effectiveParty.joma,
            due: effectiveParty.due,
            total,
          },
          effectiveParty.rate,
          snap.prizeList || []
        );
      }
    }
    return computedBill;
  }, [
    effectiveParty,
    isMasterSeller,
    effectiveSubParties.length,
    restoredData,
    chainMasterRollupComputations,
    masterRollupPrizeList,
    effectiveBillingDate,
  ]);

  const ownDirectSold = useMemo(() => {
    const q1 = sessionComputations['1PM'].totalQty || 0;
    const q6 = sessionComputations['6PM'].totalQty || 0;
    const q8 = sessionComputations['8PM'].totalQty || 0;
    return round2(q1 + q6 + q8);
  }, [sessionComputations]);

  const subBillsByPartyId: Record<string, SellerBillRow> = useMemo(() => {
    if (!isMasterSeller || effectiveSubParties.length === 0) return {};
    const subSellerList: Seller[] = effectiveSubParties.map((sp) => {
      const priv = subPrivates.find((pr) => pr.partyId === sp.partyId);
      return {
        id: sp.partyId,
        name: sp.name,
        mobile: priv?.mobile || '',
        rate: sp.rate,
        due: sp.due,
        joma: sp.joma,
      };
    });
    const computedList =
      !restoredData || (restoredData.hasRestoredEntries && !restoredData.snapshot.entriesTruncated)
        ? computeSellerBills(
            subSellerList,
            chainDirectBranchComputations,
            branchRollupPrizeList,
            effectiveBillingDate
          )
        : [];
    const map: Record<string, SellerBillRow> = {};
    for (const b of computedList) {
      map[b.id] = b;
    }

    if (restoredData) {
      const snap = restoredData.snapshot;
      for (const sp of effectiveSubParties) {
        const spUpper = sp.name.trim().toUpperCase();
        const matchedSum = (snap.sellerSummaries || []).find(
          (s) => s.name.trim().toUpperCase() === spUpper
        );
        const cur = map[sp.partyId];
        const mustUseSummary =
          !restoredData.hasRestoredEntries ||
          Boolean(snap.entriesTruncated) ||
          !cur ||
          Boolean(
            matchedSum &&
              (Math.abs(cur.sold - matchedSum.sold) > 0.01 ||
                Math.abs(cur.bill - matchedSum.bill) > 0.01 ||
                Math.abs(cur.prizeTotal - matchedSum.prizeTotal) > 0.01 ||
                Math.abs(cur.total - matchedSum.total) > 0.01)
          );
        if (mustUseSummary && matchedSum) {
          map[sp.partyId] = restoredData.buildFallbackBillFromSummary(
            sp.partyId,
            matchedSum,
            sp.rate,
            (snap.prizeList || []).filter((p) => p.name.trim().toUpperCase() === spUpper)
          );
        }
      }
    }
    return map;
  }, [
    isMasterSeller,
    effectiveSubParties,
    restoredData,
    subPrivates,
    chainDirectBranchComputations,
    branchRollupPrizeList,
    effectiveBillingDate,
  ]);

  if (loading) {
    return (
      <div className="h-full w-full overflow-y-auto bg-[var(--kk-canvas)] flex flex-col items-center justify-center p-6 gap-3 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="w-12 h-12 rounded-2xl kk-brand-gradient text-white flex items-center justify-center shadow-lg">
          <RefreshCw className="w-6 h-6 animate-spin" />
        </div>
        <div className="text-sm font-extrabold text-slate-900">Opening Seller App...</div>
      </div>
    );
  }

  if (revokedReason || !party || !effectiveParty) {
    return (
      <div className="h-full w-full overflow-y-auto bg-[var(--kk-canvas)] flex items-center justify-center p-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="max-w-sm w-full bg-white border border-rose-200 rounded-3xl p-6 text-center shadow-xl space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-black text-slate-950">Re-Login / Connection Needed</h2>
            <p className="text-xs font-medium text-slate-600 leading-relaxed">
              {revokedReason ||
                'Yeh ID kisi aur browser/WhatsApp me kholi gayi hai ya Admin ne New Password set kiya hai. Dubara Login karke apna data kholein.'}
            </p>
          </div>
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                void onSignOut();
              }}
              className="w-full py-2.5 px-4 rounded-xl kk-brand-gradient text-white text-xs font-extrabold cursor-pointer"
            >
              Dubara Login Karein
            </button>
            {!adminPreviewMode && (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setRevokedReason('');
                  setLoading(true);
                  setPortalRetryNonce((n) => n + 1);
                }}
                className="w-full py-2 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Connection</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const openMyBillCardModal = () => {
    if (!myBill) return;
    AppSounds.tap();
    const dateStr = formatDateDDMMYYYY(effectiveBillingDate);
    setPreviewModal({
      isOpen: true,
      title: `${myBill.name} — Bill Card`,
      subtitle: `${dateStr} • Net ${formatINR(myBill.total)}`,
      message: myBill.waMessage,
      waUrl: '',
      billData: { bill: myBill, dateStr },
    });
  };

  const handleSendMyBillCard = async (photoType: 'bill' | 'prize' = 'bill') => {
    if (!myBill || sendingMyBillCard) return;
    const dateStr = formatDateDDMMYYYY(effectiveBillingDate);
    setSendingMyBillCard(photoType);
    try {
      const res = await sendBillCardDirectToWhatsApp({ bill: myBill, dateStr }, photoType);
      AppSounds.success();
      const label = res.photoType === 'prize' ? '2nd Photo (Prize List)' : '1st Photo (Bill)';
      const msg =
        res.method === 'copied_direct'
          ? `${label} copy ho gaya — WhatsApp chat me bas Paste → Send karein.`
          : `${label} PNG save ho gaya — WhatsApp chat me attach karke bhej dein.`;
      setWaCardToast({ message: msg, waUrl: res.waUrl });
      window.setTimeout(() => {
        setWaCardToast((curr) => (curr?.message === msg ? null : curr));
      }, 6500);
    } catch {
      openMyBillCardModal();
    } finally {
      setSendingMyBillCard(null);
    }
  };

  const isSubSeller = Boolean(party.parentMasterId);

  const persistLocalPartyArchives = (next: DaySnapshot[]) => {
    const nowMs = Date.now();
    const refDate = liveAgencyDateStr || undefined;
    const filtered = next.filter((s) => s && s.id && !isPartyArchiveExpired(s, nowMs, refDate));
    setPartyArchives(filtered);
    scheduleIdlePersistence(() => {
      savePartyArchiveCacheSafe(archiveStorageKey, filtered);
    });
  };

  const showArchiveNotice = (msg: string) => {
    setArchiveToast(msg);
    window.setTimeout(() => {
      setArchiveToast((curr) => (curr === msg ? '' : curr));
    }, 4500);
  };

  const buildPartyArchiveSnapshot = (trigger: DaySnapshot['trigger']): DaySnapshot => {
    const directSubBills =
      isMasterSeller && effectiveSubParties.length > 0
        ? effectiveSubParties
            .map((sp) => subBillsByPartyId[sp.partyId])
            .filter((b): b is SellerBillRow => Boolean(b))
        : [];

    const summaryRows: SellerBillRow[] =
      directSubBills.length > 0 ? directSubBills : myBill ? [myBill] : [];

    const totalSold = round2(summaryRows.reduce((a, b) => a + b.sold, 0));
    const totalBill = round2(summaryRows.reduce((a, b) => a + b.bill, 0));
    const totalPrize = round2(summaryRows.reduce((a, b) => a + b.prizeTotal, 0));
    const totalNetPayable = round2(summaryRows.reduce((a, b) => a + b.total, 0));

    // Capture full non-PII seller roster (own party + sub-sellers) for exact Restore
    const archiveSellers: Seller[] = [
      {
        id: party.partyId,
        name: party.name,
        mobile: '',
        rate: party.rate,
        due: party.due,
        joma: party.joma,
      },
    ];
    const seenSellerIds = new Set<string>([party.partyId]);
    if (isMasterSeller) {
      const chainSource = allChainParties.length > 0 ? allChainParties : subParties;
      for (const sp of [...subParties, ...chainSource]) {
        if (seenSellerIds.has(sp.partyId)) continue;
        seenSellerIds.add(sp.partyId);
        archiveSellers.push({
          id: sp.partyId,
          name: sp.name,
          mobile: '',
          rate: sp.rate,
          due: sp.due,
          joma: sp.joma,
        });
      }
    }

    // Capture own non-blank entries + sub-sellers' non-blank entries (tagged sub::partyId::rowId)
    const allById = new Map<string, CloudPartyDoc>(
      (allChainParties.length > 0 ? allChainParties : subParties).map((p) => [p.partyId, p])
    );
    const archiveEntries: Record<SessionId, TicketEntryRow[]> = {
      '1PM': [],
      '6PM': [],
      '8PM': [],
    };
    for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
      const ownRows = (entries[sid] || [])
        .filter((r) => !isEntryBlank(r))
        .map((r) => ({ ...r, name: party.name }));
      const subRows: TicketEntryRow[] = [];
      if (isMasterSeller) {
        for (const sh of subSheets) {
          const matchedSub = allById.get(sh.partyId) || subParties.find((p) => p.partyId === sh.partyId);
          const subName = (matchedSub?.name || sh.partyName || 'SUB').trim();
          const list =
            sid === '1PM' ? sh.entries1PM : sid === '6PM' ? sh.entries6PM : sh.entries8PM;
          for (const r of list || []) {
            if (isEntryBlank(r)) continue;
            subRows.push({
              ...r,
              id: `sub::${sh.partyId}::${r.id}`,
              name: subName,
            });
          }
        }
      }
      archiveEntries[sid] = [...ownRows, ...subRows];
    }

    return {
      id: makeUniquePartyArchiveId(party.partyId, billingDate),
      date: billingDate,
      savedAt: new Date().toISOString(),
      trigger,
      totalSold,
      totalBill,
      totalPrize,
      totalNetPayable,
      limitGrandTotal: 0,
      overLimitTotals: {
        '1PM': liveSessionComputations['1PM'].overLimitTotal,
        '6PM': liveSessionComputations['6PM'].overLimitTotal,
        '8PM': liveSessionComputations['8PM'].overLimitTotal,
      },
      sellerSummaries: summaryRows.map((b) => ({
        name: b.name,
        mor: b.mor,
        day: b.day,
        eve: b.eve,
        sold: b.sold,
        amt1pm: b.amt1pm,
        amt6pm: b.amt6pm,
        amt8pm: b.amt8pm,
        bill: b.bill,
        prizeTotal: b.prizeTotal,
        fresh: b.fresh,
        joma: b.joma,
        due: b.due,
        total: b.total,
      })),
      prizeList,
      limitPrizeGroups: [],
      sellers: archiveSellers,
      entries: archiveEntries,
      winningRaw: {
        '1PM': agency?.winning1PM || '',
        '6PM': agency?.winning6PM || '',
        '8PM': agency?.winning8PM || '',
      },
    };
  };

  const handleRestorePartySnapshot = (snap: DaySnapshot) => {
    AppSounds.success();
    setRestoredSnapshot(snap);
    setActiveTab('My Bill');
  };

  const handleExitRestoredArchive = () => {
    AppSounds.tap();
    setRestoredSnapshot(null);
  };

  const handleSavePartyArchive = async () => {
    if (archiveBusy) return;
    if (restoredSnapshot) {
      setRestoredSnapshot(null);
      showArchiveNotice('Live Today view open ho gaya — ab Save Archive dabayein.');
      return;
    }
    setArchiveBusy(true);
    try {
      const snap = buildPartyArchiveSnapshot('manual');
      const saved = await savePartyArchiveCloud(uid, party, snap, adminPreviewMode);
      persistLocalPartyArchives(
        dedupePartyArchivesByDate([saved, ...partyArchives.filter((s) => s.id !== saved.id && s.date !== saved.date)]).slice(0, 60)
      );
      AppSounds.success();
      showArchiveNotice(`Archive saved (${formatDateDDMMYYYY(billingDate)})`);
    } catch {
      const snap = buildPartyArchiveSnapshot('manual');
      persistLocalPartyArchives(
        dedupePartyArchivesByDate([snap, ...partyArchives.filter((s) => s.date !== snap.date)]).slice(0, 60)
      );
      AppSounds.success();
      showArchiveNotice(`Archive saved locally (${formatDateDDMMYYYY(billingDate)})`);
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleArchiveAndCarryForwardSubs = async () => {
    if (archiveBusy || !isMasterSeller || subParties.length === 0 || adminPreviewMode) return;
    if (restoredSnapshot) {
      setRestoredSnapshot(null);
      showArchiveNotice('Pehle Live Today view open ho gaya — ab Archive & Carry Due/Joma dabayein.');
      return;
    }
    setArchiveBusy(true);
    try {
      const snap = buildPartyArchiveSnapshot('day-close');
      const saved = await savePartyArchiveCloud(uid, party, snap, false);
      persistLocalPartyArchives(
        dedupePartyArchivesByDate([saved, ...partyArchives.filter((s) => s.id !== saved.id && s.date !== saved.date)]).slice(0, 60)
      );
      await carryForwardSubSellerBalancesCloud(uid, party, subParties, subBillsByPartyId);
      AppSounds.success();
      showArchiveNotice(
        `Archive saved & Sub-Sellers +Total → Due / -Total → Joma carry-forward ho gaya!`
      );
    } catch {
      showArchiveNotice('Archive save karne me dikkat aayi — internet check karke dubara try karein.');
    } finally {
      setArchiveBusy(false);
    }
  };

  const renderSessionLockNotice = (sid: SessionId) => {
    if (isArchiveViewMode && restoredSnapshot) {
      return (
        <div className="bg-indigo-50 border border-indigo-200 text-indigo-950 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shadow-xs">
          <span className="inline-flex items-center gap-1.5 font-extrabold">
            <Archive className="w-3.5 h-3.5 text-indigo-700 shrink-0" />
            <span>
              Restored Archive ({formatDateDDMMYYYY(restoredSnapshot.date)}) · {sid} Read-Only View
            </span>
          </span>
          <button
            type="button"
            onClick={handleExitRestoredArchive}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--kk-brand)] text-white text-[11px] font-extrabold cursor-pointer hover:opacity-90"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Back to Live</span>
          </button>
        </div>
      );
    }
    const st = sessionLockMap[sid];

    if (st.isLocked) {
      return (
        <div className="bg-rose-50 border border-rose-200 text-rose-950 rounded-2xl px-3.5 py-3 flex items-start gap-2.5 shadow-xs">
          <span className="w-8 h-8 rounded-xl bg-rose-100 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
            <Lock className="w-4 h-4" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs sm:text-sm font-black text-rose-900">
              {st.reason === 'past-date'
                ? `${sid} Edit Locked (${formatDateDDMMYYYY(billingDate)})`
                : `${sid} Edit Band Ho Gaya (${st.cutoffLabel} IST Cutoff)`}
            </div>
            <p className="text-[11px] font-semibold text-rose-800/90 leading-snug">
              {st.reason === 'past-date'
                ? 'Purani date ki sheet ab locked hai. Koi bhi data edit ya delete nahi ho sakta — sirf View allowed hai.'
                : `${sid} slot ka time (${st.cutoffLabel}) band ho gaya hai. Ab koi bhi data edit ya delete nahi ho sakta — sirf View allowed hai. Sirf Main Admin ke paas sab permission hai.`}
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
            : 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
        }`}
      >
        <span className="inline-flex items-center gap-1.5 font-extrabold">
          <Clock
            className={`w-3.5 h-3.5 shrink-0 ${
              st.isClosingSoon ? 'text-amber-700' : 'text-emerald-700'
            }`}
          />
          <span>
            {sid} Entry Open · Cutoff {st.cutoffLabel} IST
          </span>
        </span>
        <span
          className={`font-mono-tabular font-black text-[11px] px-2 py-0.5 rounded-lg ${
            st.isClosingSoon
              ? 'bg-amber-200/80 text-amber-950'
              : 'bg-emerald-100 text-emerald-900'
          }`}
        >
          {st.remainingLabel}
        </span>
      </div>
    );
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--kk-canvas)] kk-app-canvas text-slate-950 dark:text-slate-100 flex flex-col">
      <AuroraLiveBackdrop />
      {/* Top Executive Seller Header */}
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
                {party.name}
              </span>
              {isSubSeller ? (
                <span className="text-[11px] font-semibold text-amber-200/90 whitespace-nowrap shrink-0">
                  · Sub-Seller
                </span>
              ) : isMasterSeller ? (
                <span className="text-[11px] font-semibold text-emerald-200/90 whitespace-nowrap shrink-0">
                  · Master
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2 text-[11px] font-sans tabular-nums font-bold tracking-[0.015em]">
              <span className="inline-flex items-center gap-1 px-1.5 py-[2.5px] rounded-lg bg-white/10 border border-white/18 text-sky-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.14)] whitespace-nowrap leading-none">
                <Calendar className="w-3 h-3 text-cyan-300 shrink-0" aria-hidden="true" />
                {(() => {
                  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((effectiveBillingDate || '').trim());
                  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                  if (m && months[Number(m[2]) - 1]) return `${m[3]} ${months[Number(m[2]) - 1]} ${m[1]}`;
                  return formatDateDDMMYYYY(effectiveBillingDate);
                })()}
              </span>
              {isArchiveViewMode ? (
                <span className="text-amber-300 text-[11px] font-bold whitespace-nowrap">
                  · Archive
                </span>
              ) : syncState === 'error' ? (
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
                  title="Tap to save now"
                  className="text-amber-200 hover:text-amber-100 text-[11px] font-semibold cursor-pointer"
                >
                  · Saving...
                </button>
              ) : (
                <span className="text-emerald-200/90 text-[11px]">
                  · Live
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {adminPreviewMode && onExitAdminPreview ? (
            <button
              type="button"
              onClick={async () => {
                AppSounds.tap();
                if (pendingSaveTimerRef.current !== null) {
                  window.clearTimeout(pendingSaveTimerRef.current);
                  pendingSaveTimerRef.current = null;
                }
                if (dirtyLocalRef.current) {
                  try {
                    await flushCloudSave(latestEntriesRef.current);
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
            <>
              <button
                type="button"
                onClick={async () => {
                  AppSounds.tap();
                  setChangePassOpen(true);
                  setChangePassError('');
                  setChangePassSuccess(null);
                  setCurrentPassInput('');
                  setNewPassInput('');
                  setConfirmPassInput('');
                  setShowCurrentPass(false);
                  setShowNewPass(false);
                  setChangePassLoadingInfo(true);
                  try {
                    const priv = await fetchSinglePartyPrivateOnce(agencyId, party.partyId);
                    setOwnLoginId(priv?.loginId || '');
                    setHasExistingPassword(Boolean(priv?.loginPassword?.trim()));
                  } finally {
                    setChangePassLoadingInfo(false);
                  }
                }}
                aria-label="Change Password"
                title="Apna Password Change Karein"
                className="inline-flex items-center gap-1 h-9 px-2.5 text-xs font-bold text-white bg-white/15 hover:bg-white/25 border border-white/25 rounded-xl cursor-pointer shadow-xs transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Pass</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  void onSignOut();
                }}
                aria-label="Sign out"
                className="inline-flex items-center gap-1 h-9 px-2.5 text-xs font-bold text-[var(--kk-brand)] bg-white hover:bg-slate-100 rounded-xl cursor-pointer shadow-xs"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </>
          )}
        </div>
        </div>
      </header>

      {/* Internal Scroll Viewport (eliminates iOS 26 top blur & freezes sheet headers flush at top-0) */}
      <main
        ref={scrollRef}
        data-kk-scroll-root="true"
        className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain bg-transparent"
      >
        <div
          className={`px-2 pt-2 sm:px-5 sm:pt-4 max-w-[1200px] w-full mx-auto ${
            activeTab === '1PM' || activeTab === '6PM' || activeTab === '8PM'
              ? 'pb-1.5 sm:pb-3'
              : 'pb-24'
          }`}
        >
        {announcement?.active &&
          (announcement.title.trim() ||
            announcement.message.trim() ||
            Boolean(announcement.imageDataUrl) ||
            (announcement.imageDataUrls?.length || 0) > 0) && (
            <div className="mb-3">
              <AnnouncementBanner announcement={announcement} variant="portal" />
            </div>
          )}
        {isArchiveViewMode && restoredSnapshot && (
          <div className="mb-3 kk-brand-gradient text-white rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm border border-white/15">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-extrabold">
                <Archive className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>Restored Archive · {formatDateDDMMYYYY(restoredSnapshot.date)}</span>
              </div>
              <div className="text-[11px] font-mono-tabular text-white/85">
                Sold: {formatINR(restoredSnapshot.totalSold)} · Bill: {formatINR(restoredSnapshot.totalBill)} · Prize: {formatINR(restoredSnapshot.totalPrize)} · Net:{' '}
                <span
                  className={
                    restoredSnapshot.totalNetPayable > 0
                      ? 'text-emerald-300 font-bold'
                      : restoredSnapshot.totalNetPayable < 0
                        ? 'text-rose-300 font-bold'
                        : 'text-white font-bold'
                  }
                >
                  {formatINR(restoredSnapshot.totalNetPayable)}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleExitRestoredArchive}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white text-[var(--kk-brand)] hover:bg-slate-100 text-xs font-extrabold cursor-pointer shadow-xs"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Back to Live ({formatDateDDMMYYYY(billingDate)})</span>
            </button>
          </div>
        )}
        {adminPreviewMode && onExitAdminPreview && (
          <div className="mb-3 bg-amber-400 text-slate-950 rounded-2xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-extrabold border border-amber-500/40 shadow-xs">
            <span className="truncate">
              Admin Preview: {party.name} ({isSubSeller ? 'Sub-Seller' : isMasterSeller ? 'Master Seller' : 'Seller'}) — Same as Login View
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  AppSounds.tap();
                  if (pendingSaveTimerRef.current !== null) {
                    window.clearTimeout(pendingSaveTimerRef.current);
                    pendingSaveTimerRef.current = null;
                  }
                  if (dirtyLocalRef.current) {
                    try {
                      await flushCloudSave(latestEntriesRef.current);
                    } catch {
                      // exit cleanly even if offline
                    }
                  }
                  onExitAdminPreview();
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 text-white text-[11px] font-extrabold cursor-pointer hover:bg-slate-800"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Admin</span>
              </button>
            </div>
          </div>
        )}
        {syncState === 'error' && syncErrorMsg && (
          <div className="mb-3 bg-rose-50 border border-rose-200 text-rose-900 rounded-2xl px-3.5 py-2.5 text-xs font-bold flex items-center justify-between gap-2 shadow-xs">
            <span className="leading-snug">{syncErrorMsg}</span>
            <button
              type="button"
              onClick={handleManualRetrySync}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-extrabold cursor-pointer hover:bg-rose-700"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          </div>
        )}
        {waCardToast && (
          <div className="mb-3 bg-emerald-50 border border-emerald-200 text-emerald-950 rounded-2xl px-3.5 py-2.5 text-xs font-bold flex items-center justify-between gap-2 shadow-xs">
            <span className="leading-snug">{waCardToast.message}</span>
            <a
              href={waCardToast.waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-extrabold whitespace-nowrap"
            >
              <ExternalLink className="w-3 h-3" />
              <span>WhatsApp</span>
            </a>
          </div>
        )}
        {liveChainAlert && (
          <div className="mb-3 bg-emerald-50 border border-emerald-200 text-emerald-950 rounded-2xl px-3.5 py-2.5 text-xs font-extrabold flex items-center justify-between gap-2 shadow-xs">
            <span className="inline-flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping shrink-0" />
              <span className="truncate">{liveChainAlert}</span>
            </span>
            <button
              type="button"
              onClick={() => setLiveChainAlert('')}
              className="text-emerald-800 hover:text-emerald-950 shrink-0 cursor-pointer"
            >
              OK
            </button>
          </div>
        )}

        <div>
            {activeTab === 'My Bill' && myBill && (
              <div className="space-y-3.5">
                {/* Executive Summary KPI Strip (Matches Admin Bill Tab — All Centered, 4 Top Cards) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2.5">
                  <div className="kk-brand-gradient kk-kpi-tickets text-white rounded-xl sm:rounded-2xl px-2.5 py-2 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                    <div className="text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-white/80 whitespace-nowrap">
                      Total Sold
                    </div>
                    <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold font-mono-tabular tracking-[-0.02em] text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                      {formatINR(myBill.sold)}
                    </div>
                    <div className="text-[9.5px] sm:text-[10.5px] font-semibold text-white/65 mt-1 whitespace-nowrap">
                      1PM + 6PM + 8PM
                    </div>
                  </div>
                  <div className="kk-brand-gradient kk-kpi-gross text-white rounded-xl sm:rounded-2xl px-2.5 py-2 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                    <div className="text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-sky-100/85 whitespace-nowrap">
                      Gross Bill
                    </div>
                    <div className="mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold font-mono-tabular tracking-[-0.02em] text-sky-200 drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap">
                      {formatINR(myBill.bill)}
                    </div>
                    <div className="text-[9.5px] sm:text-[10.5px] font-semibold text-sky-100/70 mt-1 whitespace-nowrap">
                      Total Sale Value
                    </div>
                  </div>
                  <div className="kk-brand-gradient kk-kpi-prizes text-white rounded-xl sm:rounded-2xl px-2.5 py-2 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                    <div className="text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-rose-100/85 whitespace-nowrap">
                      Prize (−)
                    </div>
                    <div
                      className={`mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap ${
                        myBill.prizeTotal > 0 ? 'text-rose-300' : 'text-emerald-300'
                      }`}
                    >
                      {formatINR(myBill.prizeTotal)}
                    </div>
                    <div className="text-[9.5px] sm:text-[10.5px] font-semibold text-white/75 mt-1 whitespace-nowrap">
                      {hasAnyWinningNumbers ? `${myBill.prizes.length} Wins` : 'Waiting Win #'}
                    </div>
                  </div>
                  <div className="kk-brand-gradient kk-kpi-fresh text-white rounded-xl sm:rounded-2xl px-2.5 py-2 sm:px-4 sm:py-3 text-center border border-white/15 shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                    <div className="text-[10px] sm:text-[11px] leading-none font-bold tracking-wide text-emerald-100/85 whitespace-nowrap">
                      Fresh Bill (=)
                    </div>
                    <div
                      className={`mt-1 text-[22px] leading-none sm:text-[26px] font-extrabold font-mono-tabular tracking-[-0.02em] drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] whitespace-nowrap ${
                        myBill.fresh > 0
                          ? 'text-emerald-300 dark:text-[#34F5C5]'
                          : myBill.fresh < 0
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      {formatINR(myBill.fresh)}
                    </div>
                    <div className="text-[9.5px] sm:text-[10.5px] font-semibold text-white/65 mt-1 whitespace-nowrap">
                      Bill − Prize
                    </div>
                  </div>
                </div>

                {/* Detailed Breakdown Card: Time-Wise (1PM/6PM/8PM), Sold, Bill, Prize, Fresh, Joma, Due, Total */}
                <div className="kk-surface-card rounded-2xl overflow-hidden">
                  <div className="kk-table-head text-white px-4 py-3 flex flex-wrap items-center justify-center sm:justify-between gap-2 text-center sm:text-left">
                    <span className="text-xs sm:text-sm font-extrabold break-words">
                      {myBill.name} — Daily Bill Summary
                    </span>
                    <div className="shrink-0 flex items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={openMyBillCardModal}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold bg-white dark:bg-slate-900/90 text-[var(--kk-brand)] dark:text-teal-200 border border-transparent dark:border-teal-400/35 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer transition-colors"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Bill Card</span>
                      </button>
                      <button
                        type="button"
                        disabled={sendingMyBillCard !== null}
                        onClick={() => void handleSendMyBillCard('bill')}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg cursor-pointer transition-colors disabled:opacity-60"
                      >
                        {sendingMyBillCard === 'bill' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>{myBill.prizes.length > 0 ? '1 Photo' : 'Send Card'}</span>
                      </button>
                      {myBill.prizes.length > 0 && (
                        <button
                          type="button"
                          disabled={sendingMyBillCard !== null}
                          onClick={() => void handleSendMyBillCard('prize')}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold bg-teal-600 hover:bg-teal-500 text-white rounded-lg cursor-pointer transition-colors disabled:opacity-60"
                        >
                          {sendingMyBillCard === 'prize' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          <span>2 Photo</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="p-3 sm:p-4 space-y-2.5 font-mono-tabular">
                    {/* Row 1: Time-Wise Sold + Total Sold */}
                    <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
                      <div className="kk-brand-gradient border border-amber-300/35 rounded-xl p-2 sm:p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[9.5px] sm:text-[10.5px] font-bold tracking-wide text-amber-300 whitespace-nowrap">
                          1PM (MOR)
                        </div>
                        <div className="text-[15px] sm:text-lg font-extrabold text-white mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.mor)}
                        </div>
                        <div className="text-[10px] font-bold text-emerald-300 mt-0.5 leading-none">
                          {formatINR(myBill.amt1pm)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-sky-300/35 rounded-xl p-2 sm:p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[9.5px] sm:text-[10.5px] font-bold tracking-wide text-sky-300 whitespace-nowrap">
                          6PM (DAY)
                        </div>
                        <div className="text-[15px] sm:text-lg font-extrabold text-white mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.day)}
                        </div>
                        <div className="text-[10px] font-bold text-emerald-300 mt-0.5 leading-none">
                          {formatINR(myBill.amt6pm)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-violet-300/35 rounded-xl p-2 sm:p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[9.5px] sm:text-[10.5px] font-bold tracking-wide text-violet-300 whitespace-nowrap">
                          8PM (EVE)
                        </div>
                        <div className="text-[15px] sm:text-lg font-extrabold text-white mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.eve)}
                        </div>
                        <div className="text-[10px] font-bold text-emerald-300 mt-0.5 leading-none">
                          {formatINR(myBill.amt8pm)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-teal-300/50 rounded-xl p-2 sm:p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.42)] overflow-hidden">
                        <div className="font-sans text-[9.5px] sm:text-[10.5px] font-bold tracking-wide text-teal-200 whitespace-nowrap">
                          SOLD
                        </div>
                        <div className="text-[15px] sm:text-lg font-extrabold text-[#34F5C5] mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.sold)}
                        </div>
                        <div className="text-[10px] font-bold text-sky-200 mt-0.5 leading-none">
                          {formatINR(myBill.bill)}
                        </div>
                      </div>
                    </div>

                    {/* Row 2: Prize, Fresh, Joma, Due */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
                      <div className="kk-brand-gradient border border-emerald-300/35 rounded-xl p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[10px] font-bold tracking-wide text-emerald-200">
                          PRIZE (−)
                        </div>
                        <div className="text-lg sm:text-xl font-extrabold text-emerald-300 mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.prizeTotal)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-white/20 rounded-xl p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[10px] font-bold tracking-wide text-white/80">
                          FRESH BILL
                        </div>
                        <div
                          className={`text-lg sm:text-xl font-extrabold mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)] ${
                            myBill.fresh > 0
                              ? 'text-emerald-300 dark:text-[#34F5C5]'
                              : myBill.fresh < 0
                                ? 'text-rose-300'
                                : 'text-white'
                          }`}
                        >
                          {formatINR(myBill.fresh)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-sky-300/35 rounded-xl p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[10px] font-bold tracking-wide text-sky-200">
                          JOMA (−)
                        </div>
                        <div className="text-lg sm:text-xl font-extrabold text-sky-200 mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.joma)}
                        </div>
                      </div>
                      <div className="kk-brand-gradient border border-amber-300/40 rounded-xl p-2.5 text-center flex flex-col items-center justify-center shadow-[0_3px_10px_-3px_rgba(11,30,71,0.38)] overflow-hidden">
                        <div className="font-sans text-[10px] font-bold tracking-wide text-amber-200">
                          DUE (+)
                        </div>
                        <div className="text-lg sm:text-xl font-extrabold text-amber-300 mt-0.5 leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.28)]">
                          {formatINR(myBill.due)}
                        </div>
                      </div>
                    </div>

                    {/* Single Hero Net Payable Total Box (Enlarged, Centered) */}
                    <div className="kk-brand-gradient kk-kpi-net text-white border border-sky-300/45 rounded-2xl px-2.5 py-2.5 sm:px-4 sm:py-3.5 text-center flex flex-col items-center justify-center shadow-md overflow-hidden">
                      <div className="font-sans text-[11.5px] sm:text-[13px] font-bold tracking-wide text-white/90 whitespace-nowrap">
                        Net Payable Total
                      </div>
                      {(() => {
                        const netText = `${formatINR(myBill.total)}`;
                        const sizeClass =
                          netText.length <= 6
                            ? 'text-[52px] min-[390px]:text-[64px] min-[420px]:text-[72px] sm:text-[78px]'
                            : netText.length <= 8
                              ? 'text-[48px] min-[390px]:text-[58px] min-[420px]:text-[66px] sm:text-[72px]'
                              : netText.length <= 10
                                ? 'text-[40px] min-[390px]:text-[48px] min-[420px]:text-[54px] sm:text-[62px]'
                                : 'text-[34px] min-[390px]:text-[40px] min-[420px]:text-[44px] sm:text-[50px]';
                        return (
                          <div
                            className={`mt-0.5 ${sizeClass} leading-[0.98] font-extrabold font-mono-tabular tracking-[-0.025em] whitespace-nowrap max-w-full drop-shadow-[0_2px_10px_rgba(0,0,0,0.3)] ${
                              myBill.total > 0
                                ? 'text-emerald-300 dark:text-[#34F5C5]'
                                : myBill.total < 0
                                  ? 'text-rose-300'
                                  : 'text-white'
                            }`}
                          >
                            {netText}
                          </div>
                        );
                      })()}
                      <div className="font-sans text-[10px] font-semibold text-indigo-100/90 mt-1 whitespace-nowrap">
                        Joma − / Due +
                      </div>
                    </div>
                  </div>

                  <div className="px-4 pb-4 flex flex-wrap items-center justify-center sm:justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 text-center">
                    <span className="inline-flex items-center justify-center gap-1 font-semibold">
                      <Lock className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                      {party.parentMasterId
                        ? 'Joma aur Due aapke Master ke dwara update hota hai'
                        : 'Joma aur Due Admin ke dwara update hota hai'}
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {(['1PM', '6PM', '8PM'] as SessionId[]).map((sid) => {
                        const st = sessionLockMap[sid];
                        const locked = isArchiveViewMode || st.isLocked;
                        return (
                          <button
                            key={sid}
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              setActiveTab(sid);
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold border rounded-lg cursor-pointer ${
                              locked
                                ? 'text-rose-700 bg-rose-50 hover:bg-rose-100 border-rose-200'
                                : st.isClosingSoon
                                  ? 'text-amber-900 bg-amber-50 hover:bg-amber-100 border-amber-200'
                                  : 'text-[var(--kk-brand)] bg-indigo-50 hover:bg-indigo-100 border-indigo-200'
                            }`}
                          >
                            {locked && <Lock className="w-3 h-3 shrink-0" />}
                            <span>{locked ? `${sid} Band` : `+ ${sid} Entry`}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Agent-Style List-Wise Sub-Sellers Bill Sheet (directly on Bill tab for Master Sellers!) */}
                {isMasterSeller && (
                  <MasterChainTab
                    masterUid={uid}
                    masterParty={effectiveParty}
                    billingDate={effectiveBillingDate}
                    subParties={effectiveSubParties}
                    allChainParties={
                      effectiveAllChainParties.length > 0
                        ? effectiveAllChainParties
                        : effectiveSubParties
                    }
                    subPrivates={subPrivates}
                    subSheets={effectiveSubSheets}
                    subBillsByPartyId={subBillsByPartyId}
                    config={sellerConfig}
                    adminPreviewMode={adminPreviewMode}
                    readOnly={isArchiveViewMode}
                    disableDelete={anySlotLocked}
                    onPreviewSubParty={
                      adminPreviewMode && !isArchiveViewMode ? onPreviewSubParty : undefined
                    }
                    onPreviewMessage={(title, subtitle, message, waUrl, billData) =>
                      setPreviewModal({ isOpen: true, title, subtitle, message, waUrl, billData })
                    }
                    billSheetOnly={true}
                    onOpenManageChain={() => setActiveTab('Chain')}
                  />
                )}
              </div>
            )}

            {(activeTab === '1PM' || activeTab === '6PM' || activeTab === '8PM') && (
              <div className="space-y-4">
                {isMasterSeller && (
                  <LiveChainEntriesPanel
                    sessionId={activeTab}
                    chainSheets={effectiveSubSheets}
                    chainParties={
                      effectiveAllChainParties.length > 0
                        ? effectiveAllChainParties
                        : effectiveSubParties
                    }
                    config={sellerConfig}
                    rootMasterPartyId={effectiveParty.partyId}
                    mode="master"
                    defaultExpanded={true}
                    onPreviewChainParty={
                      adminPreviewMode && !isArchiveViewMode ? onPreviewSubParty : undefined
                    }
                  />
                )}
                <SessionSheetView
                  sessionId={activeTab}
                  date={effectiveBillingDate}
                  computation={sessionComputations[activeTab]}
                  rawRows={effectiveEntries[activeTab]}
                  availableNames={[effectiveParty.name]}
                  itemOptions={itemOptions}
                  limitThreshold={limitThreshold}
                  highlightedRowIds={isArchiveViewMode ? [] : recentlyPastedIds[activeTab]}
                  onDismissPasteHighlight={() =>
                    setRecentlyPastedIds((prev) => ({ ...prev, [activeTab]: [] }))
                  }
                  onUpdateRow={(rowId, patch) => handleUpdateSessionRow(activeTab, rowId, patch)}
                  onDeleteRow={(rowId) => handleDeleteSessionRow(activeTab, rowId)}
                  onDeleteRows={(rowIds) => handleDeleteSessionRows(activeTab, rowIds)}
                  onClearCells={(targets) => handleClearSessionCells(activeTab, targets)}
                  onBatchPatchRows={(patches) => handleBatchPatchSessionRows(activeTab, patches)}
                  canUndo={
                    !isArchiveViewMode &&
                    !isSessionEditLocked(activeTab) &&
                    sessionHistory[activeTab].undo.length > 0
                  }
                  onUndo={() => handleUndoSession(activeTab)}
                  canRedo={
                    !isArchiveViewMode &&
                    !isSessionEditLocked(activeTab) &&
                    sessionHistory[activeTab].redo.length > 0
                  }
                  onRedo={() => handleRedoSession(activeTab)}
                  onAddRows={(count) => {
                    if (isSessionEditLocked(activeTab)) return;
                    pushUndoSnapshot(activeTab, latestEntriesRef.current[activeTab]);
                    setEntries((prev) => ({
                      ...prev,
                      [activeTab]: [...prev[activeTab], ...createBlankRows(count)],
                    }));
                  }}
                  onQuickAddEntry={(entry) => handleQuickAddEntry(activeTab, entry)}
                  onBulkAddEntries={(bulk, targetId) =>
                    handleBulkAddEntries(activeTab, bulk, targetId)
                  }
                  onClearSession={() => {
                    if (isSessionEditLocked(activeTab)) return;
                    const currRows = latestEntriesRef.current[activeTab];
                    pushUndoSnapshot(activeTab, currRows);
                    setRecentlyPastedIds((prev) => ({ ...prev, [activeTab]: [] }));
                    const keptAdminRows = currRows.filter((r) => r.id.startsWith('admin::'));
                    commitSessionRows(activeTab, keptAdminRows, true);
                  }}
                  onPreviewMessage={(title, subtitle, message, waUrl) =>
                    setPreviewModal({ isOpen: true, title, subtitle, message, waUrl })
                  }
                  lockedPartyName={effectiveParty.name}
                  hideLimitDispatch={true}
                  readOnly={isSessionEditLocked(activeTab)}
                  lockNotice={renderSessionLockNotice(activeTab)}
                />
              </div>
            )}

            {activeTab === 'Prize List' && (
              <div className="space-y-4">
                {!hasAnyWinningNumbers ? (
                  <div className="kk-surface-card rounded-2xl p-8 text-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto">
                      <Trophy className="w-6 h-6" />
                    </div>
                    <div className="space-y-1 max-w-md mx-auto">
                      <h2 className="text-sm sm:text-base font-black text-slate-950">
                        Winning Numbers Pending
                      </h2>
                      <p className="text-xs font-medium text-slate-600 leading-relaxed">
                        {isArchiveViewMode
                          ? 'Is archived date me koi winning number ya prize record nahi tha.'
                          : 'Admin abhi Winning Number enter nahi kiye hain. Jaise hi Admin Winning Number daalenge, aapki 1PM, 6PM aur 8PM Prize List yahan turant live dikh jayegi.'}
                      </p>
                    </div>
                  </div>
                ) : (
                  <PrizeListView
                    date={effectiveBillingDate}
                    prizeList={prizeList}
                    sellers={sellerList}
                    excludedNames={excludedNames}
                    onPreviewMessage={(title, subtitle, message, waUrl) =>
                      setPreviewModal({ isOpen: true, title, subtitle, message, waUrl })
                    }
                  />
                )}
              </div>
            )}
            {activeTab === 'Chain' && isMasterSeller && (
              <MasterChainTab
                masterUid={uid}
                masterParty={effectiveParty}
                billingDate={effectiveBillingDate}
                subParties={effectiveSubParties}
                allChainParties={
                  effectiveAllChainParties.length > 0
                    ? effectiveAllChainParties
                    : effectiveSubParties
                }
                subPrivates={subPrivates}
                subSheets={effectiveSubSheets}
                subBillsByPartyId={subBillsByPartyId}
                config={sellerConfig}
                adminPreviewMode={adminPreviewMode}
                readOnly={isArchiveViewMode}
                disableDelete={anySlotLocked}
                onPreviewSubParty={
                  adminPreviewMode && !isArchiveViewMode ? onPreviewSubParty : undefined
                }
                onPreviewMessage={(title, subtitle, message, waUrl, billData) =>
                  setPreviewModal({ isOpen: true, title, subtitle, message, waUrl, billData })
                }
              />
            )}
            {activeTab === 'Archive' && (
              <div className="space-y-3">
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setArchiveCloudError('');
                      setArchiveRefreshNonce((n) => n + 1);
                      showArchiveNotice('Cloud se latest archive load ho raha hai...');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#0D1A33] hover:bg-slate-50 dark:hover:bg-[#132241] border border-slate-200 dark:border-teal-400/35 text-slate-800 dark:text-teal-200 text-xs font-bold shadow-2xs cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh Latest Archive</span>
                  </button>
                </div>
                {archiveCloudError && (
                  <div className="bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-400/40 text-amber-950 dark:text-amber-100 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-bold shadow-xs">
                    <span>{archiveCloudError}</span>
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        setArchiveCloudError('');
                        setArchiveRefreshNonce((n) => n + 1);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>
                )}
                {archiveToast && (
                  <div className="bg-emerald-50 border border-emerald-200 text-emerald-950 rounded-2xl px-3.5 py-2.5 text-xs font-bold shadow-xs">
                    {archiveToast}
                  </div>
                )}
                <ArchiveView
                  billingDate={billingDate}
                  snapshots={
                    restoredSnapshot
                      ? partyArchives.filter(
                          (s) => s.id !== restoredSnapshot.id && s.date !== restoredSnapshot.date
                        )
                      : partyArchives
                  }
                  sellerMobileMap={(() => {
                    const map: Record<string, string> = {};
                    const privByPartyId = new Map(subPrivates.map((pr) => [pr.partyId, pr.mobile]));
                    const chainList = allChainParties.length > 0 ? allChainParties : subParties;
                    for (const sp of [...subParties, ...chainList]) {
                      const up = sp.name.trim().toUpperCase();
                      const mob = privByPartyId.get(sp.partyId) || '';
                      if (up && mob.trim()) map[up] = mob.trim();
                    }
                    return map;
                  })()}
                  onArchiveNow={() => void handleSavePartyArchive()}
                  onRestoreSnapshot={handleRestorePartySnapshot}
                  title={`${party.name} — Daily Archive (${
                    restoredSnapshot
                      ? partyArchives.filter(
                          (s) => s.id !== restoredSnapshot.id && s.date !== restoredSnapshot.date
                        ).length
                      : partyArchives.length
                  })`}
                  partyOwnerName={party.name}
                  subtitle={
                    isMasterSeller && subParties.length > 0
                      ? 'Yahan sirf current day aur pichle din (2 din) ka Bill, 1PM/6PM/8PM Sheet, Sub-Sellers aur Prize archive rehta hai. Purane din apne aap hat jate hain. Restore dabakar details dekh sakte hain.'
                      : 'Yahan sirf current day aur pichle din (2 din) ka Bill, 1PM/6PM/8PM Sheet aur Prize archive rehta hai. Purane din apne aap hat jate hain. Restore dabakar details dekh sakte hain.'
                  }
                  archiveButtonLabel={archiveBusy ? 'Saving...' : 'Save Archive'}
                  secondaryActionLabel={
                    isMasterSeller && subParties.length > 0 && !adminPreviewMode
                      ? 'Archive & Carry Due/Joma'
                      : undefined
                  }
                  onSecondaryAction={
                    isMasterSeller && subParties.length > 0 && !adminPreviewMode
                      ? () => void handleArchiveAndCarryForwardSubs()
                      : undefined
                  }
                  hideRestore={false}
                  hideLimitPrize={true}
                />
              </div>
            )}
        </div>
        </div>
      </main>

      {/* Executive Seller Bottom Tab Bar */}
      <nav
        aria-label="Seller mobile navigation"
        className={`relative shrink-0 z-30 kk-bottom-nav bg-white border-t border-slate-200/90 shadow-[0_-4px_18px_rgba(15,36,96,0.08)] px-1 pt-1.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] grid gap-0.5 ${
          isMasterSeller ? 'grid-cols-7' : 'grid-cols-6'
        }`}
      >
        {(isMasterSeller
          ? [
              ...SELLER_NAV_ITEMS,
              { id: 'Chain' as SellerTab, label: 'Sub-IDs Chain', shortLabel: 'Chain', icon: Users },
              { id: 'Archive' as SellerTab, label: 'Daily Archive', shortLabel: 'Archive', icon: Archive },
            ]
          : [
              ...SELLER_NAV_ITEMS,
              { id: 'Archive' as SellerTab, label: 'Daily Archive', shortLabel: 'Archive', icon: Archive },
            ]
        ).map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const hasPrizeDot = item.id === 'Prize List' && prizeList.length > 0;
          const isLockedSessionTab =
            (item.id === '1PM' || item.id === '6PM' || item.id === '8PM') &&
            (isArchiveViewMode || sessionLockMap[item.id].isLocked);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (activeTab === item.id) return;
                AppSounds.tap();
                setActiveTab(item.id);
              }}
              className={`relative min-w-0 flex flex-col items-center justify-center py-2 px-1 rounded-2xl transition-colors duration-100 cursor-pointer ${
                isActive
                  ? 'kk-brand-gradient kk-nav-active text-white shadow-[0_4px_14px_rgba(15,36,96,0.32)]'
                  : 'text-slate-600 hover:bg-slate-100/90 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white'
              }`}
            >
              {hasPrizeDot && (
                <span
                  aria-hidden="true"
                  className={`absolute top-1.5 right-2.5 z-20 w-2 h-2 rounded-full bg-emerald-500 ring-2 ${
                    isActive ? 'ring-[var(--kk-brand)] dark:ring-[#1E3A8A]' : 'ring-white dark:ring-[#0B1324]'
                  }`}
                />
              )}
              {isLockedSessionTab && (
                <span
                  aria-label={`${item.shortLabel} locked`}
                  className={`absolute top-1 right-1.5 z-20 w-4 h-4 rounded-full flex items-center justify-center ring-1 ${
                    isActive
                      ? 'bg-rose-500 text-white ring-white/80'
                      : 'bg-rose-100 text-rose-700 ring-rose-200'
                  }`}
                >
                  <Lock className="w-2.5 h-2.5" />
                </span>
              )}
              <Icon
                className="w-[21px] h-[21px] shrink-0"
                strokeWidth={isActive ? 2.35 : 1.95}
                aria-hidden="true"
              />
              <span
                className={`text-[11px] leading-none mt-1.5 whitespace-nowrap ${
                  isActive ? 'font-extrabold text-white' : 'font-bold'
                }`}
              >
                {item.shortLabel}
              </span>
            </button>
          );
        })}
      </nav>

      {previewModal.isOpen && (
        <MessagePreviewModal
          isOpen={previewModal.isOpen}
          title={previewModal.title}
          subtitle={previewModal.subtitle}
          message={previewModal.message}
          waUrl={previewModal.waUrl}
          billData={previewModal.billData}
          onClose={() => setPreviewModal((prev) => ({ ...prev, isOpen: false }))}
        />
      )}

      {changePassOpen && !adminPreviewMode && party && (
        <div
          onClick={() => {
            if (!changePassSaving) setChangePassOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-0 pt-[env(safe-area-inset-top)] sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="self-change-pass-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#0B1528] rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-teal-400/25 shadow-2xl overflow-hidden flex flex-col max-h-[90%]"
          >
            <div className="kk-brand-gradient text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-white" />
                </span>
                <div className="min-w-0">
                  <h2 id="self-change-pass-title" className="text-sm font-black tracking-tight truncate">
                    Change Password
                  </h2>
                  <p className="text-[11px] text-indigo-100 font-medium truncate">
                    {party.name} · {isSubSeller ? 'Sub-Master / Seller' : isMasterSeller ? 'Master' : 'Seller'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={changePassSaving}
                onClick={() => {
                  AppSounds.tap();
                  setChangePassOpen(false);
                }}
                aria-label="Close Change Password modal"
                className="p-2 rounded-xl hover:bg-white/15 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] overflow-y-auto space-y-4">
              {changePassSuccess ? (
                <div className="space-y-4">
                  <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-500/40 p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 text-sm font-black">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Password Successfully Changed!</span>
                    </div>
                    <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 leading-relaxed">
                      Aapka naya password save ho gaya hai aur Admin ke paas bhi live update ho gaya hai. Agli baar login ke liye yeh naya password use karein:
                    </p>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="rounded-xl bg-white dark:bg-[#091326] border border-emerald-200 dark:border-emerald-500/30 px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Login ID
                        </div>
                        <div className="text-sm font-black font-mono-tabular text-slate-950 dark:text-white select-all">
                          {changePassSuccess.loginId}
                        </div>
                      </div>
                      <div className="rounded-xl bg-white dark:bg-[#091326] border border-emerald-200 dark:border-emerald-500/30 px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          New Password
                        </div>
                        <div className="text-sm font-black font-mono-tabular text-emerald-700 dark:text-emerald-300 select-all">
                          {changePassSuccess.loginPassword}
                        </div>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setChangePassOpen(false);
                    }}
                    className="w-full py-2.5 px-4 rounded-xl kk-brand-gradient text-white text-sm font-extrabold shadow-sm cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (changePassSaving) return;
                    setChangePassError('');
                    const nextPass = newPassInput.trim();
                    const confirmPass = confirmPassInput.trim();
                    if (hasExistingPassword && !currentPassInput.trim()) {
                      setChangePassError('Apna purana (current) password daalein.');
                      return;
                    }
                    if (nextPass.length < 4 || nextPass.length > 32) {
                      setChangePassError('Naya password kam se kam 4 aur max 32 characters ka hona chahiye.');
                      return;
                    }
                    if (nextPass !== confirmPass) {
                      setChangePassError('New Password aur Confirm Password match nahi kar rahe hain.');
                      return;
                    }
                    setChangePassSaving(true);
                    try {
                      selfPasswordRotatedAtRef.current = Date.now();
                      const updated = await changeOwnPartyPasswordCloud(
                        uid,
                        party,
                        currentPassInput,
                        nextPass
                      );
                      setParty((prev) =>
                        prev
                          ? {
                              ...prev,
                              accessKey: updated.accessKey,
                              assignedUid: uid,
                            }
                          : prev
                      );
                      setOwnLoginId(updated.loginId);
                      setHasExistingPassword(true);
                      setChangePassSuccess({
                        loginId: updated.loginId,
                        loginPassword: updated.loginPassword,
                      });
                      AppSounds.success();
                    } catch (err) {
                      selfPasswordRotatedAtRef.current = 0;
                      const msg =
                        err instanceof Error
                          ? err.message
                          : 'Password change nahi ho paya. Dubara try karein.';
                      setChangePassError(msg);
                      AppSounds.warning();
                    } finally {
                      setChangePassSaving(false);
                    }
                  }}
                  className="space-y-3.5"
                >
                  <div className="rounded-xl bg-slate-50 dark:bg-[#091326] border border-slate-200 dark:border-slate-700/80 px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Your Login ID
                      </div>
                      <div className="text-sm font-black font-mono-tabular text-slate-950 dark:text-white">
                        {changePassLoadingInfo ? 'Loading...' : ownLoginId || party.name}
                      </div>
                    </div>
                    <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      Fixed ID
                    </span>
                  </div>

                  {changePassError && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-500/40 text-xs font-bold text-rose-800 dark:text-rose-200">
                      {changePassError}
                    </div>
                  )}

                  {hasExistingPassword && (
                    <div className="space-y-1">
                      <label
                        htmlFor="self-current-password"
                        className="block text-xs font-extrabold text-slate-700 dark:text-slate-200"
                      >
                        Current Password (Purana Password)
                      </label>
                      <div className="relative">
                        <input
                          id="self-current-password"
                          type={showCurrentPass ? 'text' : 'password'}
                          value={currentPassInput}
                          onChange={(e) => setCurrentPassInput(e.target.value)}
                          placeholder="Purana password daalein"
                          autoComplete="current-password"
                          required
                          maxLength={32}
                          className="w-full pl-3.5 pr-10 py-2.5 text-sm font-bold font-mono-tabular bg-slate-50 dark:bg-[#091326] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCurrentPass((v) => !v)}
                          aria-label={showCurrentPass ? 'Hide current password' : 'Show current password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white cursor-pointer"
                        >
                          {showCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label
                      htmlFor="self-new-password"
                      className="block text-xs font-extrabold text-slate-700 dark:text-slate-200"
                    >
                      New Password (Naya Password)
                    </label>
                    <div className="relative">
                      <input
                        id="self-new-password"
                        type={showNewPass ? 'text' : 'password'}
                        value={newPassInput}
                        onChange={(e) => setNewPassInput(e.target.value)}
                        placeholder="Min 4 digits / characters"
                        autoComplete="new-password"
                        required
                        minLength={4}
                        maxLength={32}
                        className="w-full pl-3.5 pr-10 py-2.5 text-sm font-bold font-mono-tabular bg-slate-50 dark:bg-[#091326] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPass((v) => !v)}
                        aria-label={showNewPass ? 'Hide new password' : 'Show new password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white cursor-pointer"
                      >
                        {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="self-confirm-password"
                      className="block text-xs font-extrabold text-slate-700 dark:text-slate-200"
                    >
                      Confirm New Password (Dubara Daalein)
                    </label>
                    <input
                      id="self-confirm-password"
                      type={showNewPass ? 'text' : 'password'}
                      value={confirmPassInput}
                      onChange={(e) => setConfirmPassInput(e.target.value)}
                      placeholder="Naya password confirm karein"
                      autoComplete="new-password"
                      required
                      minLength={4}
                      maxLength={32}
                      className="w-full px-3.5 py-2.5 text-sm font-bold font-mono-tabular bg-slate-50 dark:bg-[#091326] text-slate-950 dark:text-white border border-slate-300 dark:border-slate-600 rounded-xl outline-none focus:border-[var(--kk-brand)] dark:focus:border-teal-400"
                    />
                  </div>

                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-relaxed">
                    Note: Naya password turant activate hoga aur Main Admin ke login panel me bhi update ho jayega.
                  </p>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={changePassSaving}
                      onClick={() => {
                        AppSounds.tap();
                        setChangePassOpen(false);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={changePassSaving || changePassLoadingInfo}
                      className="flex-1 py-2.5 px-4 rounded-xl kk-brand-gradient text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {changePassSaving ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Updating Password...</span>
                        </>
                      ) : (
                        <>
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>Save New Password</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
