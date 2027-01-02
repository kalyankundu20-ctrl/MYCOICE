import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { Archive, RefreshCw, RotateCcw } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AdminAnnouncementModal } from './components/AdminAnnouncementModal';
import { AgentEntryPortal } from './components/AgentEntryPortal';
import { AnnouncementBanner } from './components/AnnouncementBanner';
import { AppShell } from './components/AppShell';
import { ArchiveView } from './components/ArchiveView';
import { LimitPrizeView } from './components/LimitPrizeView';
import { LiveChainEntriesPanel } from './components/LiveChainEntriesPanel';
import { MessagePreviewModal } from './components/MessagePreviewModal';
import { PrizeListView } from './components/PrizeListView';
import { SellerBillView } from './components/SellerBillView';
import { SellerIdManagerModal } from './components/SellerIdManagerModal';
import { SellerLoginView } from './components/SellerLoginView';
import { SellerPortalApp } from './components/SellerPortalApp';
import { SessionSheetView } from './components/SessionSheetView';
import { SettingsDrawer } from './components/SettingsDrawer';
import { WinningNumberView } from './components/WinningNumberView';
import type { BillReceiptPayload } from './utils/billImageGenerator';
import {
  auth,
  clearFirestoreQuotaCooldown,
  ensureAnonymousSellerAuth,
  formatFirebaseAuthError,
  getFirestoreDailyUsage,
  getFirestoreQuotaResetInfo,
  googleProvider,
  isFirestoreQuotaCooldownActive,
  isFirestoreQuotaExceededError,
  popupRedirectResolver,
  recoverFirestoreNetwork,
  setActiveCloudAudienceCount,
  subscribeFirestoreDailyUsage,
  withNetworkTimeout,
} from './firebase';
import {
  AGENCY_ID,
  bootstrapAdminAgency,
  claimSellerAccessKey,
  CloudAgencyDoc,
  CloudAgentDoc,
  CloudAgentSheetDoc,
  CloudAnnouncementKind,
  CloudPartyDoc,
  CloudPartyPrivateDoc,
  CloudPartySheetDoc,
  CloudPublicAnnouncement,
  CloudQuotaUsageReport,
  computeFullAncestorChainFromParties,
  createAgentAccountCloud,
  createOrSyncSellerParty,
  createSubSellerForMasterByAdmin,
  deleteAdminArchivesByIdCloud,
  deleteAgentCloud,
  deleteSellerPartyCloud,
  deleteSubSellerParty,
  fetchAdminAgentsAndSheetsOnce,
  fetchAdminPartiesAndSheetsOnce,
  fetchAdminPartiesOnlyOnce,
  fetchAdminPartyPrivatesOnce,
  fetchAgentAccountOnce,
  fetchPublicAnnouncementCached,
  fetchSellerPartyDocOnce,
  generateEasyLoginId,
  generateEasyPassword,
  getFirestoreTimestampMs,
  isArchiveSnapshotExpired,
  isPartyArchiveExpired,
  loadAdminCloudVault,
  loadUserCloudSession,
  loginSellerWithIdPassword,
  lookupPartyInvite,
  makeAdminArchiveDocId,
  makePartyIdFromSeller,
  makeUniquePartyArchiveId,
  normalizeLoginId,
  packRowsForAgentPreview,
  removeAdminArchiveFromPartiesCloud,
  pushAdminAgentSheetSyncCloud,
  pushAdminSheetRowsForParty,
  readCachedPublicAnnouncement,
  recordAgentAppClose,
  recordPartyAppClose,
  resetAgentAccessKeyCloud,
  resetSellerAccessKey,
  resolveTopLevelMasterParty,
  AGENT_SHEET_MAX_ROWS,
  sanitizeSheetEntriesForCloud,
  savePartyArchiveCloud,
  savePublicAnnouncementCloud,
  serializeFullSheetCanonical,
  serializeSheetEntries,
  serializeSheetEntriesCanonical,
  subscribeAdminAgents,
  subscribeAdminAgentSheets,
  subscribeAdminParties,
  subscribeAdminSheets,
  syncAdminAgencyState,
  syncAdminAgencyTheme,
  syncAdminAgentPreviewCloud,
  syncAdminArchivesBatchToPartiesCloud,
  syncAdminArchivesCloud,
  syncAdminLedgerChunksCloud,
  syncAdminPrivateConfigCloud,
  syncAdminRestoredArchiveToPartiesCloud,
  syncAllSellerPartiesBatch,
  syncSubSellerChainLineage,
  toggleAgentActiveCloud,
  toggleSellerChainRole,
  toggleSellerPartyActive,
  updatePartyBalancesAdminCloud,
  updatePartyLoginCredentials,
  updateSubSellerParty,
} from './services/cloudSync';
import {
  connectAdminLiveRelay,
  relayBootstrapAgent,
  relayFetchQuotaSummary,
  relayPushAdminAgentSheet,
  relayPushAdminPartyBalance,
  relayPushAdminPartySheet,
  relayReportQuotaUsage,
  relaySyncAdminRegistry,
  type RelayPartyBalanceWire,
} from './services/liveRelay';
import {
  createBlankRows,
  createEmptyAppState,
  createEmptyRow,
  getTodayIsoDate,
} from './data/initialState';
import {
  computeSellerBills,
  formatDateDDMM,
  generatePrizeAndLimitData,
  getRangeEndInt,
  isMyChoiceName,
  parseItemMultiplier,
  parseWinningNumbers,
  processSessionRows,
  round2,
} from './engine/calculations';
import {
  AgencyConfig,
  AppState,
  ArchivedSellerSummary,
  DaySnapshot,
  LimitBillState,
  PrizeListRow,
  Seller,
  SessionComputation,
  SessionId,
  SheetTab,
  TicketEntryRow,
} from './types/ledger';
import {
  computeManualLimitPrizes,
  computeSentLimitPrizes,
  loadManualLimitEntries,
  loadSentLimitRecord,
  summarizeSentLimitForBill,
} from './utils/limitDispatchTracker';
import { AppSounds, initSoundEngine, setSoundEnabled, wakeSoundEngine } from './utils/sound';
import {
  PERMANENT_SELLERS_KEY,
  readIndexedDbEnvelope,
  readLocalStorageEnvelope,
  readPermanentSellersIdb,
  readPermanentSellersLocal,
  requestPersistentStorage,
  scheduleIdlePersistence,
  STORAGE_KEY,
  writeIndexedDbEnvelope,
  writeLocalStorageSafe,
  writePermanentSellers,
} from './utils/storage';
import { applyDocumentTheme, resolveThemeOption } from './utils/theme';

const CLOUD_SESSION_CACHE_KEY = 'kk_agency_cloud_session_v1';

type CachedCloudSession =
  | { uid: string; kind: 'admin'; agencyId: string; ownerUid: string }
  | { uid: string; kind: 'seller'; agencyId: string; partyId: string; loginId?: string }
  | { uid: string; kind: 'agent'; agencyId: string; agentId: string; agentKey?: string };

function readCachedCloudSession(): CachedCloudSession | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(CLOUD_SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCloudSession>;
    if (!parsed || typeof parsed.uid !== 'string' || !parsed.uid) return null;
    if (
      parsed.kind === 'admin' &&
      typeof parsed.agencyId === 'string' &&
      typeof parsed.ownerUid === 'string'
    ) {
      return {
        uid: parsed.uid,
        kind: 'admin',
        agencyId: parsed.agencyId,
        ownerUid: parsed.ownerUid,
      };
    }
    if (
      parsed.kind === 'seller' &&
      typeof parsed.agencyId === 'string' &&
      typeof parsed.partyId === 'string'
    ) {
      return {
        uid: parsed.uid,
        kind: 'seller',
        agencyId: parsed.agencyId,
        partyId: parsed.partyId,
        loginId: typeof parsed.loginId === 'string' ? parsed.loginId : undefined,
      };
    }
    if (
      parsed.kind === 'agent' &&
      typeof parsed.agencyId === 'string' &&
      typeof parsed.agentId === 'string'
    ) {
      return {
        uid: parsed.uid,
        kind: 'agent',
        agencyId: parsed.agencyId,
        agentId: parsed.agentId,
        agentKey: typeof parsed.agentKey === 'string' ? parsed.agentKey : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedCloudSession(session: CachedCloudSession): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(CLOUD_SESSION_CACHE_KEY, JSON.stringify(session));
  } catch {
    // ignore storage quota errors
  }
}

function clearCachedCloudSession(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(CLOUD_SESSION_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

const LAST_SELLER_LOGIN_ID_KEY = 'kk_last_seller_login_id_v1';

function readLastSellerLoginId(): string {
  try {
    if (typeof window === 'undefined') return '';
    return normalizeLoginId(window.localStorage.getItem(LAST_SELLER_LOGIN_ID_KEY) || '');
  } catch {
    return '';
  }
}

function writeLastSellerLoginId(loginId: string): void {
  try {
    if (typeof window === 'undefined') return;
    const clean = normalizeLoginId(loginId);
    if (clean) {
      window.localStorage.setItem(LAST_SELLER_LOGIN_ID_KEY, clean);
    }
  } catch {
    // ignore storage errors
  }
}

function readPartyLoginIdCache(agencyId: string, partyId: string): string {
  try {
    if (typeof window === 'undefined' || !partyId) return '';
    return normalizeLoginId(
      window.localStorage.getItem(`kk_party_login_id_v1:${agencyId}:${partyId}`) || ''
    );
  } catch {
    return '';
  }
}

function writePartyLoginIdCache(agencyId: string, partyId: string, loginId: string): void {
  try {
    if (typeof window === 'undefined' || !partyId) return;
    const clean = normalizeLoginId(loginId);
    if (clean) {
      window.localStorage.setItem(`kk_party_login_id_v1:${agencyId}:${partyId}`, clean);
      writeLastSellerLoginId(clean);
    }
  } catch {
    // ignore storage errors
  }
}

const PENDING_SELLER_SYNC_KEY = 'kk-pending-seller-sync:v1';

function readPendingSellerSyncMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PENDING_SELLER_SYNC_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function markPendingSellerSync(keys: string[], ts = Date.now()): void {
  if (typeof window === 'undefined' || keys.length === 0) return;
  try {
    const map = readPendingSellerSyncMap();
    let changed = false;
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim().toUpperCase();
      if (!k) continue;
      if (!map[k] || ts >= map[k]) {
        map[k] = ts;
        changed = true;
      }
    }
    if (changed) {
      window.localStorage.setItem(PENDING_SELLER_SYNC_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

function clearPendingSellerSync(keys: string[], syncedUpToTs: number): void {
  if (typeof window === 'undefined') return;
  try {
    const map = readPendingSellerSyncMap();
    let changed = false;
    for (const rawKey of keys) {
      const k = String(rawKey || '').trim().toUpperCase();
      if (k && map[k] !== undefined && map[k] <= syncedUpToTs) {
        delete map[k];
        changed = true;
      }
    }
    if (!changed) return;
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(PENDING_SELLER_SYNC_KEY);
    } else {
      window.localStorage.setItem(PENDING_SELLER_SYNC_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

function clearAllPendingSellerSync(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_SELLER_SYNC_KEY);
  } catch {
    // ignore storage errors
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

function sanitizeRowQtyOverride(r: TicketEntryRow): TicketEntryRow {
  const qStr = r.qtyOverride.trim();
  const sStr = r.start.trim();
  const eStr = r.end.trim();
  if (!qStr || !sStr || !eStr) return r;
  const mult = parseItemMultiplier(r.item);
  const sInt = parseInt(sStr, 10);
  const qVal = Number(qStr);
  if (mult > 0 && Number.isFinite(sInt) && Number.isFinite(qVal) && qVal > 0) {
    const eInt = getRangeEndInt(sInt, eStr, 0);
    const numCount = Math.max(1, eInt - sInt + 1);
    if (numCount > 1 && qVal % numCount !== 0) {
      return { ...r, qtyOverride: '' };
    }
  }
  return r;
}

function normalizeRowsKeepOneTrailing(rows: TicketEntryRow[]): TicketEntryRow[] {
  if (!Array.isArray(rows) || rows.length === 0) return createBlankRows(1);
  const nonBlank = rows.filter((r) => !isRowBlank(r)).map(sanitizeRowQtyOverride);
  return [...nonBlank, createEmptyRow()];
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

  return normalizeRowsKeepOneTrailing(adjusted);
}

const DELETED_ARCHIVE_TOMBSTONES_KEY = `kk-deleted-archive-ids:v1:${AGENCY_ID}`;
const BINNED_ARCHIVE_IDS_KEY = `kk-binned-archive-ids:v1:${AGENCY_ID}`;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface DeletedArchiveTombstone {
  id: string;
  docId: string;
  deletedAtMs: number;
}

function readDeletedArchiveTombstones(): {
  idSet: Set<string>;
  docIdSet: Set<string>;
  list: DeletedArchiveTombstone[];
} {
  const idSet = new Set<string>();
  const docIdSet = new Set<string>();
  const list: DeletedArchiveTombstone[] = [];
  if (typeof window === 'undefined') return { idSet, docIdSet, list };
  try {
    const raw = window.localStorage.getItem(DELETED_ARCHIVE_TOMBSTONES_KEY);
    if (!raw) return { idSet, docIdSet, list };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { idSet, docIdSet, list };
    const now = Date.now();
    for (const item of parsed) {
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      const ts = typeof item.deletedAtMs === 'number' ? item.deletedAtMs : now;
      if (now - ts > TOMBSTONE_TTL_MS) continue;
      const docId = typeof item.docId === 'string' && item.docId ? item.docId : makeAdminArchiveDocId(item.id);
      list.push({ id: item.id, docId, deletedAtMs: ts });
      idSet.add(item.id);
      idSet.add(docId);
      docIdSet.add(docId);
      docIdSet.add(item.id);
    }
  } catch {
    // Ignore storage read errors
  }
  return { idSet, docIdSet, list };
}

function recordDeletedArchiveIds(ids: string[]): void {
  if (typeof window === 'undefined' || !Array.isArray(ids) || ids.length === 0) return;
  try {
    const { list } = readDeletedArchiveTombstones();
    const byId = new Map<string, DeletedArchiveTombstone>();
    for (const item of list) byId.set(item.id, item);
    const now = Date.now();
    for (const rawId of ids) {
      if (!rawId) continue;
      byId.set(rawId, {
        id: rawId,
        docId: makeAdminArchiveDocId(rawId),
        deletedAtMs: now,
      });
    }
    const next = Array.from(byId.values())
      .sort((a, b) => b.deletedAtMs - a.deletedAtMs)
      .slice(0, 150);
    window.localStorage.setItem(DELETED_ARCHIVE_TOMBSTONES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write errors
  }
}

function removeDeletedArchiveIds(ids: string[]): void {
  if (typeof window === 'undefined' || !Array.isArray(ids) || ids.length === 0) return;
  try {
    const removeSet = new Set<string>();
    for (const id of ids) {
      if (!id) continue;
      removeSet.add(id);
      removeSet.add(makeAdminArchiveDocId(id));
    }
    const { list } = readDeletedArchiveTombstones();
    const next = list.filter((item) => !removeSet.has(item.id) && !removeSet.has(item.docId));
    window.localStorage.setItem(DELETED_ARCHIVE_TOMBSTONES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write errors
  }
}

function isSnapshotTombstoned(
  snap: Pick<DaySnapshot, 'id'> | null | undefined,
  tombstones = readDeletedArchiveTombstones()
): boolean {
  if (!snap || !snap.id) return false;
  return (
    tombstones.idSet.has(snap.id) ||
    tombstones.docIdSet.has(snap.id) ||
    tombstones.docIdSet.has(makeAdminArchiveDocId(snap.id))
  );
}

function readBinnedArchiveIdSet(): Set<string> {
  const out = new Set<string>();
  if (typeof window === 'undefined') return out;
  try {
    const raw = window.localStorage.getItem(BINNED_ARCHIVE_IDS_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id) out.add(id);
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return out;
}

function addBinnedArchiveId(id: string): void {
  if (typeof window === 'undefined' || !id) return;
  try {
    const set = readBinnedArchiveIdSet();
    set.add(id);
    window.localStorage.setItem(BINNED_ARCHIVE_IDS_KEY, JSON.stringify(Array.from(set).slice(-120)));
  } catch {
    // Ignore storage write errors
  }
}

function removeBinnedArchiveIds(ids: string[]): void {
  if (typeof window === 'undefined' || !Array.isArray(ids) || ids.length === 0) return;
  try {
    const set = readBinnedArchiveIdSet();
    for (const id of ids) set.delete(id);
    window.localStorage.setItem(BINNED_ARCHIVE_IDS_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage write errors
  }
}

function preserveSavedSnapshots(history: DaySnapshot[]): DaySnapshot[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const tombstones = readDeletedArchiveTombstones();
  return history.filter((snap) => snap && snap.id && !isSnapshotTombstoned(snap, tombstones));
}

function partitionArchiveSnapshots(
  rawHistory: DaySnapshot[] | undefined,
  rawRecycleBin: DaySnapshot[] | undefined,
  nowMs = Date.now(),
  referenceIsoDate?: string
): { history: DaySnapshot[]; recycleBin: DaySnapshot[] } {
  const tombstones = readDeletedArchiveTombstones();
  const binnedIds = readBinnedArchiveIdSet();
  const binMap = new Map<string, DaySnapshot>();
  const historyList: DaySnapshot[] = [];

  for (const b of rawRecycleBin || []) {
    if (!b || !b.id || isSnapshotTombstoned(b, tombstones)) continue;
    binMap.set(b.id, b);
  }

  for (const h of rawHistory || []) {
    if (!h || !h.id || isSnapshotTombstoned(h, tombstones)) continue;
    if (binMap.has(h.id) || binnedIds.has(h.id) || isArchiveSnapshotExpired(h, nowMs, referenceIsoDate)) {
      addBinnedArchiveId(h.id);
      if (!binMap.has(h.id)) {
        binMap.set(h.id, {
          ...h,
          deletedAt: h.deletedAt || new Date(nowMs).toISOString(),
        });
      }
      continue;
    }
    historyList.push(h);
  }

  const sortNewest = (a: DaySnapshot, b: DaySnapshot) =>
    String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
  return {
    history: historyList.sort(sortNewest).slice(0, 180),
    recycleBin: Array.from(binMap.values())
      .sort((a, b) =>
        String(b.deletedAt || b.savedAt || '').localeCompare(String(a.deletedAt || a.savedAt || ''))
      )
      .slice(0, 120),
  };
}

function normalizeLoadedState(parsed: Partial<AppState> | null | undefined): AppState {
  if (!parsed || !Array.isArray(parsed.sellers) || !parsed.entries) {
    return createEmptyAppState();
  }
  const emptyBase = createEmptyAppState();
  const loadedItemOptions = parsed.config?.itemOptions;
  const needsItemMigration =
    !Array.isArray(loadedItemOptions) ||
    loadedItemOptions.length === 0 ||
    loadedItemOptions.some((opt) => /^S\d+$/i.test(String(opt).trim()));

  return {
    ...emptyBase,
    ...parsed,
    sellers: parsed.sellers.map((s) => {
      if (s.due < 0) {
        return {
          ...s,
          due: 0,
          joma: round2((s.joma || 0) + Math.abs(s.due)),
        };
      }
      return s;
    }),
    extraNames: Array.isArray(parsed.extraNames) ? parsed.extraNames : [],
    entries: {
      '1PM': normalizeRowsKeepOneTrailing(parsed.entries['1PM'] || []),
      '6PM': normalizeRowsKeepOneTrailing(parsed.entries['6PM'] || []),
      '8PM': normalizeRowsKeepOneTrailing(parsed.entries['8PM'] || []),
    },
    config: {
      ...emptyBase.config,
      ...(parsed.config || {}),
      limitThreshold:
        typeof parsed.config?.limitThreshold === 'number' && parsed.config.limitThreshold >= 1
          ? parsed.config.limitThreshold
          : 10,
      sellerLimitThreshold:
        typeof parsed.config?.sellerLimitThreshold === 'number' &&
        parsed.config.sellerLimitThreshold >= 1
          ? parsed.config.sellerLimitThreshold
          : 20,
      excludedPrizeNames: (() => {
        const list = Array.isArray(parsed.config?.excludedPrizeNames)
          ? parsed.config.excludedPrizeNames
          : [];
        return list.filter((n) => !isMyChoiceName(n));
      })(),
      autoArchiveDaily: false,
      soundEnabled:
        typeof parsed.config?.soundEnabled === 'boolean' ? parsed.config.soundEnabled : true,
      ...(needsItemMigration ? { itemOptions: emptyBase.config.itemOptions } : {}),
      ...((parsed.config?.themeVersion ?? 1) < 4
        ? { theme: emptyBase.config.theme, themeVersion: 4 }
        : {}),
      ...((parsed.config?.whatsappVersion ?? 0) < 1 || !parsed.config?.whatsappNumber?.trim()
        ? { whatsappNumber: emptyBase.config.whatsappNumber, whatsappVersion: 1 }
        : {}),
    },
    winningRaw: {
      ...emptyBase.winningRaw,
      ...(parsed.winningRaw || {}),
    },
    limitBill: {
      rate:
        typeof parsed.limitBill?.rate === 'number' &&
        Number.isFinite(parsed.limitBill.rate) &&
        parsed.limitBill.rate >= 0
          ? round2(parsed.limitBill.rate)
          : 10.3,
      joma:
        typeof parsed.limitBill?.joma === 'number' && Number.isFinite(parsed.limitBill.joma)
          ? round2(parsed.limitBill.joma)
          : 0,
      due:
        typeof parsed.limitBill?.due === 'number' && Number.isFinite(parsed.limitBill.due)
          ? round2(parsed.limitBill.due)
          : 0,
    },
    ...(() => {
      const partitioned = partitionArchiveSnapshots(
        Array.isArray(parsed.history) ? parsed.history : [],
        Array.isArray(parsed.recycleBin) ? parsed.recycleBin : [],
        Date.now(),
        typeof parsed.date === 'string' ? parsed.date : undefined
      );
      return {
        history: partitioned.history,
        recycleBin: partitioned.recycleBin,
      };
    })(),
  };
}

function mergeWithPermanentSellers(
  primarySellers: Seller[],
  vaultSellers: Seller[]
): Seller[] {
  if (!Array.isArray(vaultSellers) || vaultSellers.length === 0) {
    return primarySellers;
  }
  const existingByKey = new Set(
    primarySellers.map((s) => `${s.id}::${s.name.trim().toUpperCase()}`)
  );
  const existingNames = new Set(primarySellers.map((s) => s.name.trim().toUpperCase()));
  const existingIds = new Set(primarySellers.map((s) => s.id));

  const missingFromPrimary: Seller[] = [];
  for (const vs of vaultSellers) {
    const key = `${vs.id}::${vs.name.trim().toUpperCase()}`;
    const nameKey = vs.name.trim().toUpperCase();
    if (!existingByKey.has(key) && !existingIds.has(vs.id) && (!nameKey || !existingNames.has(nameKey))) {
      missingFromPrimary.push(vs);
    }
  }
  return missingFromPrimary.length > 0 ? [...primarySellers, ...missingFromPrimary] : primarySellers;
}

function loadInitialEnvelope(): { state: AppState; updatedAt: number } {
  const env = readLocalStorageEnvelope();
  const sellerVault = readPermanentSellersLocal();
  if (!env) {
    const empty = createEmptyAppState();
    if (sellerVault && sellerVault.sellers.length > 0) {
      return {
        state: normalizeLoadedState({ ...empty, sellers: sellerVault.sellers }),
        updatedAt: sellerVault.updatedAt || 0,
      };
    }
    return { state: empty, updatedAt: 0 };
  }
  const normalized = normalizeLoadedState(env.state);
  const mergedSellers =
    sellerVault && sellerVault.sellers.length > 0
      ? mergeWithPermanentSellers(normalized.sellers, sellerVault.sellers)
      : normalized.sellers;
  return {
    state: { ...normalized, sellers: mergedSellers },
    updatedAt: env.updatedAt || 0,
  };
}

export default function App() {
  const initialRef = useRef<{ state: AppState; updatedAt: number } | null>(null);
  if (!initialRef.current) {
    initialRef.current = loadInitialEnvelope();
  }

  const [state, setRawState] = useState<AppState>(initialRef.current.state);
  const latestStateRef = useRef<AppState>(initialRef.current.state);
  const lastSavedAtRef = useRef<number>(initialRef.current.updatedAt);
  const persistTimerRef = useRef<number | null>(null);
  const hasLocalMutatedSinceBootRef = useRef<boolean>(false);

  const flushPersistNow = useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const curr = latestStateRef.current;
    const ts = lastSavedAtRef.current > 0 ? lastSavedAtRef.current : Date.now();
    lastSavedAtRef.current = ts;
    writeLocalStorageSafe(curr, ts);
    void writeIndexedDbEnvelope(curr, ts);
  }, []);

  const applyImmediateState = useCallback(
    (next: AppState, flushImmediately = false) => {
      if (next === latestStateRef.current) return;
      const now = Math.max(Date.now(), lastSavedAtRef.current + 1);
      hasLocalMutatedSinceBootRef.current = true;
      latestStateRef.current = next;
      lastSavedAtRef.current = now;
      if (next.sellers.length > 0 && !isAdminRestoredViewRef.current) {
        writePermanentSellers(next.sellers, now);
      }
      if (flushImmediately) {
        if (persistTimerRef.current !== null) {
          window.clearTimeout(persistTimerRef.current);
          persistTimerRef.current = null;
        }
        writeLocalStorageSafe(next, now);
        void writeIndexedDbEnvelope(next, now);
      } else {
        const totalRows =
          (next.entries['1PM']?.length || 0) +
          (next.entries['6PM']?.length || 0) +
          (next.entries['8PM']?.length || 0);
        const delayMs = totalRows > 3000 ? 220 : totalRows > 300 ? 120 : 35;
        if (persistTimerRef.current !== null) {
          window.clearTimeout(persistTimerRef.current);
        }
        persistTimerRef.current = window.setTimeout(() => {
          persistTimerRef.current = null;
          writeLocalStorageSafe(latestStateRef.current, lastSavedAtRef.current);
          void writeIndexedDbEnvelope(latestStateRef.current, lastSavedAtRef.current);
        }, delayMs);
      }
      setRawState(next);
    },
    []
  );

  const setState = useCallback(
    (updater: AppState | ((prev: AppState) => AppState)) => {
      const prev = latestStateRef.current;
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (next !== prev) {
        hasLocalMutatedSinceBootRef.current = true;
        const now = Math.max(Date.now(), lastSavedAtRef.current + 1);
        latestStateRef.current = next;
        lastSavedAtRef.current = now;
        if (next.sellers !== prev.sellers && next.sellers.length > 0 && !isAdminRestoredViewRef.current) {
          writePermanentSellers(next.sellers, now);
        }
        const totalRows =
          (next.entries['1PM']?.length || 0) +
          (next.entries['6PM']?.length || 0) +
          (next.entries['8PM']?.length || 0);
        const delayMs = totalRows > 3000 ? 220 : totalRows > 300 ? 120 : 35;
        if (persistTimerRef.current !== null) {
          window.clearTimeout(persistTimerRef.current);
        }
        persistTimerRef.current = window.setTimeout(() => {
          persistTimerRef.current = null;
          writeLocalStorageSafe(latestStateRef.current, lastSavedAtRef.current);
          void writeIndexedDbEnvelope(latestStateRef.current, lastSavedAtRef.current);
        }, delayMs);
      }
      setRawState(next);
    },
    []
  );

  const [activeTab, setActiveTab] = useState<SheetTab>('Seller Bill');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sellerIdsOpen, setSellerIdsOpen] = useState(false);
  const [announcementModalOpen, setAnnouncementModalOpen] = useState(false);
  const [announcementBusy, setAnnouncementBusy] = useState(false);
  const [announcementError, setAnnouncementError] = useState('');
  const [publicAnnouncement, setPublicAnnouncement] = useState<CloudPublicAnnouncement | null>(
    () => readCachedPublicAnnouncement(AGENCY_ID)
  );
  const [archiveNotice, setArchiveNotice] = useState('');

  // Cloud Multi-User & Seller Mobile ID State
  const DEVICE_PORTAL_MODE_KEY = 'kk-device-portal-mode:v1';
  const readDevicePortalMode = (): 'admin' | 'seller' | 'agent' | null => {
    try {
      const v = window.localStorage.getItem(DEVICE_PORTAL_MODE_KEY);
      if (v === 'admin' || v === 'seller' || v === 'agent') return v;
    } catch {
      // Ignore storage errors
    }
    return null;
  };
  const writeDevicePortalMode = (mode: 'admin' | 'seller' | 'agent') => {
    try {
      window.localStorage.setItem(DEVICE_PORTAL_MODE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  };

  const initialUrlLoginParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { loginId: '', legacySellerId: '', agentKey: '', forceLogin: false, forceAdmin: false };
    }
    const sp = new URLSearchParams(window.location.search);
    const rawId = sp.get('id')?.trim() || '';
    const legacySellerId = sp.get('sellerId')?.trim() || '';
    const agentKey = sp.get('agent')?.trim() || '';
    const forceLogin = sp.get('login') === '1';
    const forceAdmin = sp.get('admin') === '1';
    return {
      loginId: rawId ? normalizeLoginId(rawId) : '',
      legacySellerId,
      agentKey,
      forceLogin,
      forceAdmin,
    };
  }, []);
  const hasUrlLoginTrigger = Boolean(
    initialUrlLoginParams.loginId ||
      initialUrlLoginParams.legacySellerId ||
      initialUrlLoginParams.forceLogin
  );
  const [devicePortalMode, setDevicePortalMode] = useState<'admin' | 'seller' | 'agent' | null>(() => {
    if (initialUrlLoginParams.agentKey) {
      writeDevicePortalMode('agent');
      return 'agent';
    }
    if (hasUrlLoginTrigger) {
      writeDevicePortalMode('seller');
      return 'seller';
    }
    if (initialUrlLoginParams.forceAdmin) {
      writeDevicePortalMode('admin');
      return 'admin';
    }
    return readDevicePortalMode();
  });
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [cloudSession, setCloudSession] = useState<
    | { kind: 'none' }
    | { kind: 'admin'; agencyId: string; ownerUid: string }
    | { kind: 'seller'; agencyId: string; partyId: string }
    | { kind: 'agent'; agencyId: string; agentId: string }
  >(() => {
    const cached = readCachedCloudSession();
    if (initialUrlLoginParams.agentKey) {
      if (
        cached?.kind === 'agent' &&
        cached.agentKey &&
        cached.agentKey === initialUrlLoginParams.agentKey
      ) {
        return { kind: 'agent', agencyId: cached.agencyId, agentId: cached.agentId };
      }
      return { kind: 'none' };
    }
    if (initialUrlLoginParams.forceLogin || initialUrlLoginParams.legacySellerId) {
      return { kind: 'none' };
    }
    if (initialUrlLoginParams.loginId) {
      if (cached?.kind === 'seller') {
        const knownId = cached.loginId || readPartyLoginIdCache(cached.agencyId, cached.partyId);
        if (knownId && knownId === initialUrlLoginParams.loginId) {
          return { kind: 'seller', agencyId: cached.agencyId, partyId: cached.partyId };
        }
      }
      return { kind: 'none' };
    }
    if (!cached) return { kind: 'none' };
    if (cached.kind === 'admin') {
      return { kind: 'admin', agencyId: cached.agencyId, ownerUid: cached.ownerUid };
    }
    if (cached.kind === 'agent') {
      return { kind: 'agent', agencyId: cached.agencyId, agentId: cached.agentId };
    }
    return { kind: 'seller', agencyId: cached.agencyId, partyId: cached.partyId };
  });
  const [sellerLoginMode, setSellerLoginMode] = useState<boolean>(() => {
    if (initialUrlLoginParams.agentKey) return false;
    if (initialUrlLoginParams.forceLogin) return true;
    if (initialUrlLoginParams.legacySellerId) return false;
    if (initialUrlLoginParams.loginId) {
      const cached = readCachedCloudSession();
      if (cached?.kind === 'seller') {
        const knownId = cached.loginId || readPartyLoginIdCache(cached.agencyId, cached.partyId);
        if (knownId && knownId === initialUrlLoginParams.loginId) {
          return false;
        }
      }
      return true;
    }
    return false;
  });
  const [autoClaimBusy, setAutoClaimBusy] = useState<boolean>(() => {
    if (initialUrlLoginParams.legacySellerId) return true;
    if (initialUrlLoginParams.agentKey) {
      const cached = readCachedCloudSession();
      return !(
        cached?.kind === 'agent' &&
        cached.agentKey === initialUrlLoginParams.agentKey
      );
    }
    return false;
  });
  const [activeSellerResume, setActiveSellerResume] = useState<{
    label: string;
    agencyId: string;
    partyId: string;
  } | null>(null);
  const legacyAutoClaimAttemptedRef = useRef<string>('');
  const agentAutoClaimAttemptedRef = useRef<string>('');
  const pendingAdminPreviewLoginIdRef = useRef<string>(initialUrlLoginParams.loginId || '');
  const claimInFlightRef = useRef<boolean>(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudError, setCloudError] = useState('');
  const [cloudAgency, setCloudAgency] = useState<CloudAgencyDoc | null>(null);
  const [cloudParties, setCloudParties] = useState<CloudPartyDoc[]>([]);
  const [cloudPrivates, setCloudPrivates] = useState<CloudPartyPrivateDoc[]>([]);
  const [cloudSheets, setCloudSheets] = useState<CloudPartySheetDoc[]>([]);
  const [cloudAgents, setCloudAgents] = useState<CloudAgentDoc[]>([]);
  const [cloudAgentSheets, setCloudAgentSheets] = useState<CloudAgentSheetDoc[]>([]);
  const [cloudQuotaReports, setCloudQuotaReports] = useState<CloudQuotaUsageReport[]>([]);
  const [cloudHydrated, setCloudHydrated] = useState(false);
  const [localIdbReady, setLocalIdbReady] = useState(false);
  const [adminVaultHydrated, setAdminVaultHydrated] = useState(false);
  const [vaultRetryNonce, setVaultRetryNonce] = useState(0);
  const [adminPreviewParty, setAdminPreviewParty] = useState<{
    agencyId: string;
    partyId: string;
  } | null>(null);
  const [adminPreviewAgent, setAdminPreviewAgent] = useState<{
    agencyId: string;
    agentId: string;
  } | null>(null);

  const lastAgencySigRef = useRef<string>('');
  const lastPrivateConfigSigRef = useRef<string>('');
  const adminChunkSigsRef = useRef<Record<string, string>>({});
  const vaultHydratedKeyRef = useRef<string>('');
  const adminChunkIdsRef = useRef<Set<string>>(new Set());
  const adminArchiveSigsRef = useRef<Record<string, string>>({});
  const adminArchiveDocIdsRef = useRef<Set<string>>(new Set());
  const wasFreshLocalBootRef = useRef<boolean>(false);
  const hasLocalSellerMutationRef = useRef<boolean>(
    Object.keys(readPendingSellerSyncMap()).length > 0
  );
  const flushSellerCloudSyncNowRef = useRef<() => void>(() => {});
  const adminVaultHydratedRef = useRef<boolean>(false);
  const lastCloudSheetSigRef = useRef<Record<string, string>>({});
  const lastAdminPushSigRef = useRef<Record<string, string>>({});
  const recentAdminPartyPushSigsRef = useRef<Record<string, Set<string>>>({});
  const inFlightPartyPushSigRef = useRef<Record<string, string>>({});
  const partyPushRetryCountRef = useRef<Record<string, number>>({});
  const flushPartySheetSyncNowRef = useRef<(targetPartyId?: string) => void>(() => {});
  const subSheetMergedSigRef = useRef<Record<string, string>>({});
  const recentAdminSubPushSigsRef = useRef<Record<string, Set<string>>>({});
  const subPartyPushTimersRef = useRef<Record<string, number>>({});
  const subPartyLastQueuedSigRef = useRef<Record<string, string>>({});
  const inFlightSubPartyPushSigRef = useRef<Record<string, string>>({});
  const sheetsHydratedOnceRef = useRef<boolean>(false);
  const adminExplicitlyDeletedSellerRowsRef = useRef<Map<string, number>>(new Map());
  const adminExplicitlyDeletedSubRowsRef = useRef<Map<string, number>>(new Map());
  const adminEditedRemoteRowsRef = useRef<Map<string, { row: TicketEntryRow; ts: number }>>(new Map());
  const adminPendingRemoteMutationPartiesRef = useRef<Set<string>>(new Set());
  const adminDeletedSellerKeysRef = useRef<Map<string, number>>(new Map());
  const lastCloudAgentSheetSigRef = useRef<Record<string, string>>({});
  const lastAdminAgentPushSigRef = useRef<Record<string, string>>({});
  const recentAdminAgentPushSigsRef = useRef<Record<string, Set<string>>>({});
  const inFlightAgentPushSigRef = useRef<Record<string, string>>({});
  const agentPushRetryCountRef = useRef<Record<string, number>>({});
  const flushAgentSheetSyncNowRef = useRef<(targetAgentId?: string) => void>(() => {});
  const agentSheetsHydratedOnceRef = useRef<boolean>(false);
  const adminExplicitlyDeletedAgentRowsRef = useRef<Map<string, number>>(new Map());
  const adminEditedAgentRowsRef = useRef<Map<string, { row: TicketEntryRow; ts: number }>>(new Map());
  const adminPendingRemoteMutationAgentsRef = useRef<Set<string>>(new Set());
  const agentPushTimersRef = useRef<Record<string, number>>({});
  const agentLastQueuedSigRef = useRef<Record<string, string>>({});
  const lastAgentPreviewSigRef = useRef<string>('');
  const inFlightLedgerChunkSyncRef = useRef<boolean>(false);
  const cloudPartiesRef = useRef<CloudPartyDoc[]>([]);
  const cloudPrivatesRef = useRef<CloudPartyPrivateDoc[]>([]);
  const cloudSheetsRef = useRef<CloudPartySheetDoc[]>([]);
  const cloudAgentsRef = useRef<CloudAgentDoc[]>([]);
  const cloudAgentSheetsRef = useRef<CloudAgentSheetDoc[]>([]);
  const cloudAgencyRef = useRef<CloudAgencyDoc | null>(null);
  const cloudSessionRef = useRef(cloudSession);

  adminVaultHydratedRef.current = adminVaultHydrated;
  cloudPartiesRef.current = cloudParties;
  cloudPrivatesRef.current = cloudPrivates;
  cloudSheetsRef.current = cloudSheets;
  cloudAgentsRef.current = cloudAgents;
  cloudAgentSheetsRef.current = cloudAgentSheets;
  cloudAgencyRef.current = cloudAgency;
  cloudSessionRef.current = cloudSession;

  const skipAutoRolloverDateRef = useRef<string | null>(null);

  // Admin-only Restored Archive Mode (persisted locally so page reload NEVER overwrites
  // live Master / Sub-Master cloud date or live sheets with an old restored date,
  // while Admin edits on the restored date auto-sync to all Master/Sub-Master archives
  // and cleanly cascade Due/Joma balances to the live current day).
  type AdminRestoredArchiveMode = {
    restoredDate: string;
    restoredSnapId?: string;
    restoredTrigger?: DaySnapshot['trigger'];
    restoredOriginalTotals?: Record<string, number>;
    restoredComputedBaselineTotals?: Record<string, number>;
    restoredOriginalSellers?: Seller[];
    restoredOriginalEntriesWinSig?: string;
    restoredChangedSellerNames?: string[];
    restoredOriginalLimitBill?: LimitBillState;
    restoredOriginalLimitClosingNet?: number;
    restoredLimitBillChanged?: boolean;
    liveDate: string;
    liveBackup: DaySnapshot;
    liveOriginalSellers?: Seller[];
    liveOriginalLimitBill?: LimitBillState;
    intermediateOriginalHistory?: DaySnapshot[];
  };
  const ADMIN_RESTORED_MODE_KEY = 'kk-admin-restored-archive-mode:v1';
  const [adminRestoredMode, setAdminRestoredMode] = useState<AdminRestoredArchiveMode | null>(() => {
    try {
      const raw = window.localStorage.getItem(ADMIN_RESTORED_MODE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as AdminRestoredArchiveMode;
      if (parsed && parsed.restoredDate && parsed.liveDate && parsed.liveBackup) {
        return parsed;
      }
    } catch {
      // Ignore corrupt local flag
    }
    return null;
  });
  const isAdminRestoredView = Boolean(adminRestoredMode);
  const isAdminRestoredViewRef = useRef<boolean>(isAdminRestoredView);
  isAdminRestoredViewRef.current = isAdminRestoredView;
  const adminRestoredModeRef = useRef<AdminRestoredArchiveMode | null>(adminRestoredMode);
  adminRestoredModeRef.current = adminRestoredMode;
  const lastRestoredEditSigRef = useRef<string>('');
  const restoredCloudDirtyRef = useRef<boolean>(false);
  const restoredCloudFlushTimerRef = useRef<number | null>(null);
  const pendingRestoredCloudPayloadRef = useRef<{
    nextHistory: DaySnapshot[];
    recycleBin: DaySnapshot[];
    cascadedSnapshots: DaySnapshot[];
    updatedLiveSellers: Seller[];
    changedSellerNames: string[];
    config: AgencyConfig;
    updatedLiveLimitBill?: LimitBillState;
    limitBillChanged?: boolean;
  } | null>(null);
  const [restoredSyncState, setRestoredSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const pendingRestoredCloudPromiseRef = useRef<Promise<void> | null>(null);
  const reconciledHistorySigRef = useRef<string>('');
  const dayCloseSyncingRef = useRef<boolean>(false);
  const sheetsSnapshotSeqRef = useRef<number>(0);
  const agentSheetsSnapshotSeqRef = useRef<number>(0);
  const dayCloseGuardRef = useRef<{
    closedDate: string;
    nextDate: string;
    startedAtMs: number;
    guardUntilMs: number;
    startedSheetsSeq: number;
    startedAgentSheetsSeq: number;
    pendingClearPartyIds: Set<string>;
    preCloseSigs: Record<string, string>;
    pendingClearAgentIds: Set<string>;
    preCloseAgentSigs: Record<string, string>;
  } | null>(null);
  const [closeDayDoneTick, setCloseDayDoneTick] = useState<number>(0);

  const collectPriorArchivedAgentRowIds = useCallback(
    (
      historyList: DaySnapshot[],
      liveDate: string,
      recycleBinList?: DaySnapshot[]
    ): Set<string> => {
      const ids = new Set<string>();
      if (!liveDate) {
        return ids;
      }
      const scanList = (list: DaySnapshot[] | undefined, limit: number) => {
        if (!Array.isArray(list) || list.length === 0) return;
        let checked = 0;
        for (const snap of list) {
          if (!snap?.date || snap.date >= liveDate) continue;
          const snapEntries = snap.entries;
          if (!snapEntries) continue;
          for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
            const rows = snapEntries[sid] || [];
            for (const r of rows) {
              if (r?.id && r.id.startsWith('agent::')) {
                ids.add(r.id);
              }
            }
          }
          checked += 1;
          if (checked >= limit) break;
        }
      };
      scanList(historyList, 30);
      scanList(recycleBinList, 15);
      return ids;
    },
    []
  );

  // Collect already-archived Seller/Master (`seller::`) and Sub-Seller (`sub::`) row IDs from strictly
  // older closed dates (`snap.date < liveDate`) so yesterday's closed rows can NEVER resurrect onto today's
  // bill after a Firebase 1:30 PM quota reset or stale mobile boot-cache sync.
  const collectPriorArchivedPartyRowIds = useCallback(
    (
      historyList: DaySnapshot[],
      liveDate: string,
      recycleBinList?: DaySnapshot[]
    ): Set<string> => {
      const ids = new Set<string>();
      if (!liveDate) return ids;
      const scanList = (list: DaySnapshot[] | undefined, limit: number) => {
        if (!Array.isArray(list) || list.length === 0) return;
        let checked = 0;
        for (const snap of list) {
          if (!snap?.date || snap.date >= liveDate) continue;
          const snapEntries = snap.entries;
          if (!snapEntries) continue;
          for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
            const rows = snapEntries[sid] || [];
            for (const r of rows) {
              const id = r?.id;
              if (!id) continue;
              if (id.startsWith('seller::') || id.startsWith('sub::')) {
                ids.add(id);
                const firstSep = id.indexOf('::');
                const secondSep = firstSep >= 0 ? id.indexOf('::', firstSep + 2) : -1;
                if (secondSep > firstSep + 2) {
                  const rawId = id.slice(secondSep + 2);
                  if (rawId.length >= 12) ids.add(rawId);
                }
              }
            }
          }
          checked += 1;
          if (checked >= limit) break;
        }
      };
      scanList(historyList, 30);
      scanList(recycleBinList, 15);
      return ids;
    },
    []
  );

  const updateAdminRestoredMode = useCallback(
    (next: AdminRestoredArchiveMode | null) => {
      isAdminRestoredViewRef.current = Boolean(next);
      adminRestoredModeRef.current = next;
      setAdminRestoredMode(next);
      try {
        if (next) {
          window.localStorage.setItem(ADMIN_RESTORED_MODE_KEY, JSON.stringify(next));
        } else {
          window.localStorage.removeItem(ADMIN_RESTORED_MODE_KEY);
        }
      } catch {
        // Ignore storage quota errors
      }
    },
    []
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
  const lastRowEditUndoRef = useRef<{ sessionId: SessionId; rowId: string; ts: number } | null>(
    null
  );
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

  const showToast = useCallback((msg: string, ms = 4200) => {
    setArchiveNotice(msg);
    window.setTimeout(() => {
      setArchiveNotice((curr) => (curr === msg ? '' : curr));
    }, ms);
  }, []);

  // Cloud sync deduplication & coalescing refs (ultra-low Firebase Read/Write footprint)
  const lastOwnLedgerSyncSigRef = useRef<string>('');
  const lastOwnLedgerFlushAtRef = useRef<number>(0);
  const lastSheetPushFlushAtRef = useRef<number>(0);
  const partyPushTimersRef = useRef<Record<string, number>>({});
  const lastPartyVisFlushAtRef = useRef<number>(0);
  const lastAgentVisFlushAtRef = useRef<number>(0);
  const partyLastQueuedSigRef = useRef<Record<string, string>>({});
  const attemptedLineageSigRef = useRef<Record<string, string>>({});

  useEffect(() => {
    initSoundEngine();
    requestPersistentStorage();
    // Always mirror existing sellers into both localStorage & IndexedDB Permanent Seller Vault
    if (latestStateRef.current.sellers.length > 0) {
      writePermanentSellers(latestStateRef.current.sellers, Math.max(Date.now(), lastSavedAtRef.current));
    }
  }, []);

  useEffect(() => {
    setSoundEnabled(state.config.soundEnabled);
  }, [state.config.soundEnabled]);

  useEffect(() => {
    applyDocumentTheme(state.config.theme);
  }, [state.config.theme]);

  useEffect(() => {
    latestStateRef.current = state;
  }, [state]);

  const clearLoginQueryParams = () => {
    if (typeof window === 'undefined') return;
    const cleanUrl = new URL(window.location.href);
    let changed = false;
    ['id', 'sellerId', 'agent', 'login', 'admin'].forEach((k) => {
      if (cleanUrl.searchParams.has(k)) {
        cleanUrl.searchParams.delete(k);
        changed = true;
      }
    });
    if (changed) {
      window.history.replaceState({}, '', cleanUrl.toString());
    }
  };

  const claimAgentInvite = useCallback(async (accessKey: string) => {
    const cleanKey = accessKey.trim();
    if (!cleanKey) return;
    agentAutoClaimAttemptedRef.current = cleanKey;
    claimInFlightRef.current = true;
    setAutoClaimBusy(true);
    setCloudBusy(true);
    setCloudError('');
    try {
      const { anonUser, claimed } = await withNetworkTimeout(
        (async () => {
          const anon = await ensureAnonymousSellerAuth();
          try {
            if (isFirestoreQuotaCooldownActive()) {
              throw new Error('FIRESTORE_QUOTA_ACTIVE');
            }
            const res = await claimSellerAccessKey(anon.uid, cleanKey, anon.email);
            return { anonUser: anon, claimed: res };
          } catch (claimErr) {
            // Zero-Firestore fallback: allow Share Admin to open their link via Instant Live Relay
            // even when Firestore Read/Write daily limit is 100% exhausted!
            const relayBoot = await relayBootstrapAgent({
              agencyId: AGENCY_ID,
              accessKey: cleanKey,
            });
            if (!relayBoot) {
              throw claimErr;
            }
            try {
              window.localStorage.setItem(
                `kk-agent-portal-boot-v1:${relayBoot.agent.agencyId}:${relayBoot.agent.agentId}`,
                JSON.stringify({
                  agency: relayBoot.agency,
                  agent: relayBoot.agent,
                  entries: {
                    '1PM':
                      relayBoot.sheet?.entries1PM && relayBoot.sheet.entries1PM.length > 0
                        ? relayBoot.sheet.entries1PM
                        : [],
                    '6PM':
                      relayBoot.sheet?.entries6PM && relayBoot.sheet.entries6PM.length > 0
                        ? relayBoot.sheet.entries6PM
                        : [],
                    '8PM':
                      relayBoot.sheet?.entries8PM && relayBoot.sheet.entries8PM.length > 0
                        ? relayBoot.sheet.entries8PM
                        : [],
                  },
                  sellerNames: relayBoot.sheet?.sellerNames || [],
                  itemOptions: relayBoot.agency.itemOptions || [],
                  limitThreshold: relayBoot.agency.limitThreshold || 10,
                  date: relayBoot.sheet?.date || relayBoot.agency.date || '',
                  savedAt: Date.now(),
                })
              );
            } catch {
              // Ignore storage quota errors
            }
            return {
              anonUser: anon,
              claimed: {
                agencyId: relayBoot.agent.agencyId,
                partyId: relayBoot.agent.agentId,
                partyName: relayBoot.agent.name,
                role: 'agent' as const,
              },
            };
          }
        })(),
        22000,
        'NETWORK_TIMEOUT: Staff link khulne me samay lag raha hai. Internet check karke dubara koshish karein.'
      );
      clearLoginQueryParams();
      writeDevicePortalMode('agent');
      setDevicePortalMode('agent');
      setCloudSession({
        kind: 'agent',
        agencyId: claimed.agencyId,
        agentId: claimed.partyId,
      });
      writeCachedCloudSession({
        uid: anonUser.uid,
        kind: 'agent',
        agencyId: claimed.agencyId,
        agentId: claimed.partyId,
        agentKey: cleanKey,
      });
      setActiveSellerResume(null);
      setSellerLoginMode(false);
      AppSounds.welcomeMaster({ fallbackToFirstGesture: true });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('NOT_FOUND') || raw.includes('INVALID_ID')) {
        setCloudError(
          'Yeh Staff Entry link expire ho gaya hai ya Admin ne naya link banaya hai. Admin se naya link maangein.'
        );
      } else {
        setCloudError(formatFirebaseAuthError(err));
      }
    } finally {
      claimInFlightRef.current = false;
      setAutoClaimBusy(false);
      setCloudBusy(false);
    }
  }, []);

  const claimLegacySellerInvite = useCallback(async (accessKey: string) => {
    const cleanKey = accessKey.trim();
    if (!cleanKey) return;
    legacyAutoClaimAttemptedRef.current = cleanKey;
    claimInFlightRef.current = true;
    setAutoClaimBusy(true);
    setCloudBusy(true);
    setCloudError('');
    try {
      const { anonUser, claimed } = await withNetworkTimeout(
        (async () => {
          const anon = await ensureAnonymousSellerAuth();
          const res = await claimSellerAccessKey(anon.uid, cleanKey, anon.email);
          return { anonUser: anon, claimed: res };
        })(),
        22000,
        'NETWORK_TIMEOUT: Link khulne me samay lag raha hai. Internet check karke dubara koshish karein.'
      );
      clearLoginQueryParams();
      writeDevicePortalMode('seller');
      setDevicePortalMode('seller');
      const inferredId = readPartyLoginIdCache(claimed.agencyId, claimed.partyId);
      setCloudSession({
        kind: 'seller',
        agencyId: claimed.agencyId,
        partyId: claimed.partyId,
      });
      writeCachedCloudSession({
        uid: anonUser.uid,
        kind: 'seller',
        agencyId: claimed.agencyId,
        partyId: claimed.partyId,
        ...(inferredId ? { loginId: inferredId } : {}),
      });
      setActiveSellerResume(null);
      setSellerLoginMode(false);
      AppSounds.welcomeMaster({ fallbackToFirstGesture: true });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('NOT_FOUND') || raw.includes('INVALID_ID')) {
        setCloudError(
          'Yeh purana link expire ho gaya hai ya Admin ne New Password banaya hai. Apna Login ID aur Password daal kar login karein.'
        );
      } else {
        setCloudError(formatFirebaseAuthError(err));
      }
      setSellerLoginMode(true);
    } finally {
      claimInFlightRef.current = false;
      setAutoClaimBusy(false);
      setCloudBusy(false);
    }
  }, []);

  const hydrateCloudSessionForUser = useCallback(async (user: User) => {
    if (claimInFlightRef.current) return;
    const sp =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const urlLoginId = sp?.get('id')?.trim() ? normalizeLoginId(sp.get('id') || '') : '';
    const urlSellerId = sp?.get('sellerId')?.trim() || '';
    const urlAgentKey = sp?.get('agent')?.trim() || '';
    const urlForceLogin = sp?.get('login') === '1';

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const resolved = await loadUserCloudSession(user.uid, user.email);
        if (resolved.kind === 'agent') {
          if (urlAgentKey && agentAutoClaimAttemptedRef.current !== urlAgentKey) {
            const fetchedAgent = await fetchAgentAccountOnce(resolved.agencyId, resolved.agentId);
            if (!fetchedAgent || fetchedAgent.accessKey !== urlAgentKey || !fetchedAgent.active) {
              await claimAgentInvite(urlAgentKey);
              return;
            }
          }
          writeDevicePortalMode('agent');
          setDevicePortalMode('agent');
          setCloudSession(resolved);
          writeCachedCloudSession({
            uid: user.uid,
            kind: 'agent',
            agencyId: resolved.agencyId,
            agentId: resolved.agentId,
            ...(urlAgentKey ? { agentKey: urlAgentKey } : {}),
          });
          if (urlAgentKey) {
            clearLoginQueryParams();
          }
          setActiveSellerResume(null);
          setSellerLoginMode(false);
          setAutoClaimBusy(false);
          setCloudError('');
          return;
        }
        if (resolved.kind === 'seller') {
          if (urlAgentKey && agentAutoClaimAttemptedRef.current !== urlAgentKey) {
            await claimAgentInvite(urlAgentKey);
            return;
          }
          const prevCached = readCachedCloudSession();
          let savedLoginId =
            (prevCached?.kind === 'seller' && prevCached.uid === user.uid
              ? prevCached.loginId
              : undefined) || readPartyLoginIdCache(resolved.agencyId, resolved.partyId);

          let fetchedParty: CloudPartyDoc | null = null;
          if (urlLoginId) {
            fetchedParty = await fetchSellerPartyDocOnce(resolved.agencyId, resolved.partyId);
          }

          if (
            urlLoginId &&
            !savedLoginId &&
            fetchedParty &&
            fetchedParty.active &&
            fetchedParty.assignedUid === user.uid &&
            normalizeLoginId(fetchedParty.name) === urlLoginId
          ) {
            savedLoginId = urlLoginId;
            writePartyLoginIdCache(resolved.agencyId, resolved.partyId, urlLoginId);
          }

          writeDevicePortalMode('seller');
          setDevicePortalMode('seller');
          setCloudSession(resolved);
          writeCachedCloudSession({
            uid: user.uid,
            kind: 'seller',
            agencyId: resolved.agencyId,
            partyId: resolved.partyId,
            ...(savedLoginId ? { loginId: savedLoginId } : {}),
          });

          if (urlLoginId) {
            if (savedLoginId && savedLoginId === urlLoginId) {
              setActiveSellerResume(null);
              setSellerLoginMode(false);
              clearLoginQueryParams();
            } else {
              // Opened another account's ?id=... link — prefill ID & offer 1-tap resume for active session
              setActiveSellerResume(
                fetchedParty && fetchedParty.active === false
                  ? null
                  : {
                      label: fetchedParty?.name || 'My Seller',
                      agencyId: resolved.agencyId,
                      partyId: resolved.partyId,
                    }
              );
              setSellerLoginMode(true);
            }
          } else if (urlSellerId) {
            const invite = await lookupPartyInvite(urlSellerId);
            if (invite && invite.partyId === resolved.partyId && invite.active) {
              setActiveSellerResume(null);
              setSellerLoginMode(false);
              setAutoClaimBusy(false);
              clearLoginQueryParams();
            } else if (invite && invite.active && legacyAutoClaimAttemptedRef.current !== urlSellerId) {
              await claimLegacySellerInvite(urlSellerId);
              return;
            } else if (invite && !invite.active) {
              setCloudError('Admin / Master ne is Seller ID ko pause kiya hua hai.');
              setSellerLoginMode(true);
              setAutoClaimBusy(false);
            } else {
              setActiveSellerResume(null);
              setSellerLoginMode(false);
              setAutoClaimBusy(false);
              clearLoginQueryParams();
            }
          } else if (urlForceLogin) {
            setSellerLoginMode(true);
          } else {
            setActiveSellerResume(null);
            setSellerLoginMode(false);
          }
          setAutoClaimBusy(false);
          setCloudError('');
          return;
        }
        if (resolved.kind === 'admin') {
          const agencyDoc = await bootstrapAdminAgency(user.uid, latestStateRef.current);
          setCloudAgency(agencyDoc);
          const nextAdminSession = {
            kind: 'admin' as const,
            agencyId: agencyDoc.agencyId,
            ownerUid: agencyDoc.ownerUid,
          };
          writeDevicePortalMode('admin');
          setDevicePortalMode('admin');
          setCloudSession((prev) =>
            prev.kind === 'admin' &&
            prev.agencyId === nextAdminSession.agencyId &&
            prev.ownerUid === nextAdminSession.ownerUid
              ? prev
              : nextAdminSession
          );
          writeCachedCloudSession({
            uid: user.uid,
            kind: 'admin',
            agencyId: agencyDoc.agencyId,
            ownerUid: agencyDoc.ownerUid,
          });
          setSellerLoginMode(false);
          setAutoClaimBusy(false);
          if (urlLoginId) {
            pendingAdminPreviewLoginIdRef.current = urlLoginId;
          }
          if (urlSellerId) {
            const invite = await lookupPartyInvite(urlSellerId);
            if (invite && invite.agencyId === agencyDoc.agencyId) {
              setAdminPreviewParty({ agencyId: invite.agencyId, partyId: invite.partyId });
            }
          }
          if (urlAgentKey) {
            const invite = await lookupPartyInvite(urlAgentKey);
            if (invite && invite.agencyId === agencyDoc.agencyId && invite.role === 'agent') {
              setAdminPreviewAgent({ agencyId: invite.agencyId, agentId: invite.partyId });
            }
          }
          if (urlLoginId || urlSellerId || urlAgentKey || urlForceLogin) {
            clearLoginQueryParams();
          }
          setCloudError('');
          return;
        }
        clearCachedCloudSession();
        setCloudSession({ kind: 'none' });
        setActiveSellerResume(null);
        if (urlAgentKey && agentAutoClaimAttemptedRef.current !== urlAgentKey) {
          await claimAgentInvite(urlAgentKey);
          return;
        }
        if (urlSellerId && legacyAutoClaimAttemptedRef.current !== urlSellerId) {
          await claimLegacySellerInvite(urlSellerId);
          return;
        }
        setAutoClaimBusy(false);
        setCloudError('');
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await new Promise((resolve) => window.setTimeout(resolve, 900 * (attempt + 1)));
        }
      }
    }

    // Transient network error: preserve cached session so Admin/Seller/Agent never gets logged out!
    const cached = readCachedCloudSession();
    if (cached && cached.uid === user.uid) {
      if (cached.kind === 'admin') {
        setCloudSession({
          kind: 'admin',
          agencyId: cached.agencyId,
          ownerUid: cached.ownerUid,
        });
      } else if (cached.kind === 'agent') {
        setCloudSession({
          kind: 'agent',
          agencyId: cached.agencyId,
          agentId: cached.agentId,
        });
      } else {
        setCloudSession({
          kind: 'seller',
          agencyId: cached.agencyId,
          partyId: cached.partyId,
        });
      }
      setAutoClaimBusy(false);
      setCloudError('');
    } else {
      setAutoClaimBusy(false);
      setCloudError(formatFirebaseAuthError(lastErr));
      setCloudSession({ kind: 'none' });
    }
  }, [claimAgentInvite, claimLegacySellerInvite]);

  // Listen to Firebase Auth state and resolve Admin vs Seller vs Entry Agent Mobile Portal permanently
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      if (claimInFlightRef.current) {
        setAuthReady(true);
        return;
      }
      setCloudError('');
      if (!user) {
        clearCachedCloudSession();
        setCloudSession({ kind: 'none' });
        setActiveSellerResume(null);
        setCloudAgency(null);
        setCloudParties([]);
        setCloudPrivates([]);
        setCloudSheets([]);
        setCloudAgents([]);
        setCloudAgentSheets([]);
        setCloudHydrated(false);
        setAdminVaultHydrated(false);
        wasFreshLocalBootRef.current = false;
        adminChunkSigsRef.current = {};
        adminChunkIdsRef.current = new Set();
        adminArchiveSigsRef.current = {};
        adminArchiveDocIdsRef.current = new Set();
        lastPrivateConfigSigRef.current = '';
        setAuthReady(true);
        const sp =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const urlSellerId = sp?.get('sellerId')?.trim() || '';
        const urlAgentKey = sp?.get('agent')?.trim() || '';
        if (urlAgentKey && agentAutoClaimAttemptedRef.current !== urlAgentKey) {
          void claimAgentInvite(urlAgentKey);
        } else if (urlSellerId && legacyAutoClaimAttemptedRef.current !== urlSellerId) {
          void claimLegacySellerInvite(urlSellerId);
        } else {
          setAutoClaimBusy(false);
        }
        return;
      }

      // Restore cached session immediately so page reloads never flash logged-out
      const cached = readCachedCloudSession();
      if (cached && cached.uid === user.uid && !initialUrlLoginParams.legacySellerId && !initialUrlLoginParams.forceLogin) {
        if (cached.kind === 'admin') {
          setCloudSession({
            kind: 'admin',
            agencyId: cached.agencyId,
            ownerUid: cached.ownerUid,
          });
        } else if (cached.kind === 'agent') {
          if (!initialUrlLoginParams.agentKey || cached.agentKey === initialUrlLoginParams.agentKey) {
            setCloudSession({
              kind: 'agent',
              agencyId: cached.agencyId,
              agentId: cached.agentId,
            });
          }
        } else if (
          !initialUrlLoginParams.agentKey &&
          (!initialUrlLoginParams.loginId ||
            (cached.loginId || readPartyLoginIdCache(cached.agencyId, cached.partyId)) ===
              initialUrlLoginParams.loginId)
        ) {
          setCloudSession({
            kind: 'seller',
            agencyId: cached.agencyId,
            partyId: cached.partyId,
          });
        }
      }

      try {
        await hydrateCloudSessionForUser(user);
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsub();
  }, [
    hydrateCloudSessionForUser,
    claimAgentInvite,
    claimLegacySellerInvite,
    initialUrlLoginParams.legacySellerId,
    initialUrlLoginParams.forceLogin,
    initialUrlLoginParams.loginId,
    initialUrlLoginParams.agentKey,
  ]);

  // Ultra-Low-Read Advertisement Loader (2-hour localStorage TTL):
  // Serves cached ads at 0ms & 0 Firestore Read Units instead of re-downloading multi-photo
  // Base64 banner docs (40-200 Read Units each!) on every phone reload or iOS Safari wake.
  const activeAnnouncementAgencyId =
    cloudSession.kind === 'admin' || cloudSession.kind === 'seller' || cloudSession.kind === 'agent'
      ? cloudSession.agencyId
      : AGENCY_ID;
  useEffect(() => {
    let cancelled = false;
    void fetchPublicAnnouncementCached(activeAnnouncementAgencyId, 2 * 60 * 60 * 1000).then((ad) => {
      if (!cancelled) {
        setPublicAnnouncement(ad);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeAnnouncementAgencyId]);

  // Silent Keep-Alive & Auto-Reconnect: refresh auth token on wake/online and every 45 mins
  // so Admin & Seller logins stay permanently active without burning Firestore reads on every wake.
  useEffect(() => {
    let lastKeepAliveAt = 0;
    const keepAlive = () => {
      const user = auth.currentUser;
      if (!user) return;
      const now = Date.now();
      if (now - lastKeepAliveAt < 30_000) return;
      lastKeepAliveAt = now;
      void user.getIdToken(false).catch(() => {});
      const sess = cloudSessionRef.current;
      // Only re-hydrate when session is unresolved or Admin agency doc hasn't loaded yet
      // (NEVER re-run hydrateCloudSessionForUser on Seller/Master phones where cloudAgency is always null!).
      if (sess.kind === 'none' || (sess.kind === 'admin' && !cloudAgencyRef.current)) {
        void hydrateCloudSessionForUser(user);
      }
      if (sess.kind === 'admin' && !adminVaultHydratedRef.current) {
        setVaultRetryNonce((n) => n + 1);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        keepAlive();
      }
    };

    window.addEventListener('online', keepAlive);
    document.addEventListener('visibilitychange', handleVisibility);
    const interval = window.setInterval(() => {
      const user = auth.currentUser;
      if (user) {
        void user.getIdToken(true).catch(() => {});
      }
    }, 45 * 60 * 1000);

    return () => {
      window.removeEventListener('online', keepAlive);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(interval);
    };
  }, [hydrateCloudSessionForUser]);

  // Helper: map Admin's direct local Seller objects to their Firestore Party docs (excluding sub-sellers)
  const partiesBySellerId = useMemo(() => {
    const map: Record<string, CloudPartyDoc> = {};
    const directParties = cloudParties.filter((p) => !p.parentMasterId);
    for (const seller of state.sellers) {
      const expectedId = makePartyIdFromSeller(seller);
      const upperName = seller.name.trim().toUpperCase();
      const match =
        directParties.find((p) => p.partyId === expectedId) ||
        directParties.find((p) => p.name.trim().toUpperCase() === upperName);
      if (match) {
        map[seller.id] = match;
      }
    }
    return map;
  }, [state.sellers, cloudParties]);

  const subSellersCountByMasterId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const party of cloudParties) {
      if (party.parentMasterId) {
        counts[party.parentMasterId] = (counts[party.parentMasterId] || 0) + 1;
      }
    }
    return counts;
  }, [cloudParties]);

  const privatesByPartyId = useMemo(() => {
    const map: Record<string, CloudPartyPrivateDoc> = {};
    for (const priv of cloudPrivates) {
      map[priv.partyId] = priv;
    }
    return map;
  }, [cloudPrivates]);

  const adminChainSheets = useMemo(
    () => cloudSheets.filter((s) => Boolean(s.parentMasterId)),
    [cloudSheets]
  );

  const extractSellerRowsFromEntries = useCallback(
    (
      entriesObj: Record<SessionId, TicketEntryRow[]>,
      sellerName: string,
      partyId?: string
    ) => {
      const targetUpper = sellerName.trim().toUpperCase();
      const sellerPrefix = partyId ? `seller::${partyId}::` : '';
      const pick = (sid: SessionId): TicketEntryRow[] => {
        const rows = entriesObj[sid] || [];
        const resolved = computeResolvedNames(rows);
        const matched: TicketEntryRow[] = [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          if (isRowBlank(row)) continue;
          // Never push sub-seller chain rows back into Master's own sheet
          if (row.id.startsWith('sub::')) continue;
          if (resolved[i].trim().toUpperCase() === targetUpper) {
            let cloudRowId = row.id;
            if (sellerPrefix && row.id.startsWith(sellerPrefix)) {
              // Unwrap seller's own phone-authored row ID so their sheet stays clean
              cloudRowId = row.id.slice(sellerPrefix.length) || row.id;
            } else {
              // Mark Admin's manually entered/pasted (or reassigned) rows with admin:: so remote seller edits NEVER delete them
              cloudRowId = row.id.startsWith('admin::') ? row.id : `admin::${row.id}`;
            }
            matched.push({ ...row, id: cloudRowId, name: sellerName });
          }
        }
        return matched;
      };
      return {
        '1PM': pick('1PM'),
        '6PM': pick('6PM'),
        '8PM': pick('8PM'),
      };
    },
    []
  );

  // Admin Real-time Subscriptions: parties, live seller sheets, and entry agents.
  // Ultra-Low-Read: partyPrivate (mobiles/login IDs) is cached in localStorage and fetched one-shot
  // only on cold start, missing partyId, credential edit, Sync IDs, or IDs modal open — saving
  // constant Config/IDs reads on every reload/reconnect!
  // agentSheets listener ONLY attaches when at least 1 active Share Admin exists!
  const adminSubKind = cloudSession.kind;
  const adminSubOwnerUid = cloudSession.kind === 'admin' ? cloudSession.ownerUid : '';
  const authUserUid = authUser?.uid || '';
  const privatesFetchedAtRef = useRef<number>(0);
  const refreshAdminPrivatesRef = useRef<((force?: boolean) => Promise<void>) | null>(null);
  const liveRelayPartyTsRef = useRef<Record<string, number>>({});
  const liveRelayAgentTsRef = useRef<Record<string, number>>({});
  const sellerSyncRetryTimerRef = useRef<number | null>(null);
  const sellerSyncRetryCountRef = useRef<number>(0);
  const balanceRelayTimersRef = useRef<Record<string, number>>({});

  // Merge incoming Seller/Master sheets so <1s Zero-Firestore Live Relay pushes are NEVER overwritten by slower Firestore snapshots
  const mergeIncomingAdminPartySheets = useCallback(
    (incomingList: CloudPartySheetDoc[], forceLive = false, isFullFirestoreSnapshot = false) => {
      if (!Array.isArray(incomingList)) return;
      if (!isFullFirestoreSnapshot && incomingList.length === 0) return;
      const nowMs = Date.now();
      const hasAnySheetRows = (sh: CloudPartySheetDoc | undefined): boolean =>
        Boolean(
          sh &&
            ((sh.entries1PM && sh.entries1PM.length > 0) ||
              (sh.entries6PM && sh.entries6PM.length > 0) ||
              (sh.entries8PM && sh.entries8PM.length > 0))
        );

      if (isFullFirestoreSnapshot) {
        const prevById = new Map<string, CloudPartySheetDoc>();
        for (const existing of cloudSheetsRef.current) {
          prevById.set(existing.partyId, existing);
        }
        const activeAdminDate = latestStateRef.current.date || '';
        const nextById = new Map<string, CloudPartySheetDoc>();
        for (const inc of incomingList) {
          const prev = prevById.get(inc.partyId);
          const hasRelayMark = (liveRelayPartyTsRef.current[inc.partyId] || 0) > 0;
          const incTs = getFirestoreTimestampMs(inc.updatedAt);
          const prevTs = prev ? getFirestoreTimestampMs(prev.updatedAt) : 0;
          const isNewerDate = Boolean(inc.date && prev?.date && inc.date > prev.date);
          const isSameDateOrNewer = !inc.date || !prev?.date || inc.date >= prev.date;
          const prevSig = prev
            ? serializeFullSheetCanonical(prev.entries1PM || [], prev.entries6PM || [], prev.entries8PM || [])
            : '';
          const incSig = serializeFullSheetCanonical(
            inc.entries1PM || [],
            inc.entries6PM || [],
            inc.entries8PM || []
          );
          // Keep live relay sheet until Firestore ACTUALLY catches up (newer date, matching content, or newer timestamp)
          if (
            prev &&
            hasRelayMark &&
            !isNewerDate &&
            incSig !== prevSig &&
            (prevTs > incTs || (!isSameDateOrNewer) || (hasAnySheetRows(prev) && !hasAnySheetRows(inc)))
          ) {
            nextById.set(inc.partyId, prev);
          } else {
            if (hasRelayMark && (isNewerDate || incSig === prevSig || incTs >= prevTs)) {
              delete liveRelayPartyTsRef.current[inc.partyId];
            }
            nextById.set(inc.partyId, inc);
          }
        }
        // Preserve brand-new Seller/Master sheets pushed via Live Relay until their first Firestore doc lands
        for (const [pid, prev] of prevById.entries()) {
          if (!nextById.has(pid) && (liveRelayPartyTsRef.current[pid] || 0) > 0) {
            if (!activeAdminDate || !prev.date || prev.date >= activeAdminDate) {
              nextById.set(pid, prev);
            }
          }
        }
        const nextList = Array.from(nextById.values());
        sheetsSnapshotSeqRef.current += 1;
        cloudSheetsRef.current = nextList;
        setCloudSheets(nextList);
        return;
      }

      const byId = new Map<string, CloudPartySheetDoc>();
      for (const existing of cloudSheetsRef.current) {
        byId.set(existing.partyId, existing);
      }
      let changed = false;
      for (const inc of incomingList) {
        const prev = byId.get(inc.partyId);
        const incTs = getFirestoreTimestampMs(inc.updatedAt);
        const prevTs = prev ? getFirestoreTimestampMs(prev.updatedAt) : 0;
        const isOlderDate = Boolean(prev?.date && inc.date && inc.date < prev.date);
        if (isOlderDate) continue;
        const isNewerDate = Boolean(inc.date && prev?.date && inc.date > prev.date);
        const prevEmptyIncFilled = !hasAnySheetRows(prev) && hasAnySheetRows(inc);
        if (forceLive) {
          const bumpedTs = Math.max(incTs, prevTs + 1, nowMs);
          byId.set(inc.partyId, { ...inc, updatedAt: bumpedTs });
          liveRelayPartyTsRef.current[inc.partyId] = nowMs;
          changed = true;
        } else if (!prev || isNewerDate || incTs >= prevTs || incTs === 0 || prevEmptyIncFilled) {
          const safeTs = Math.max(incTs, prevTs + 1);
          byId.set(inc.partyId, prevEmptyIncFilled && incTs < prevTs ? { ...inc, updatedAt: safeTs } : inc);
          if (prevEmptyIncFilled && incTs < prevTs) {
            liveRelayPartyTsRef.current[inc.partyId] = nowMs;
          }
          changed = true;
        }
      }
      if (!changed) return;
      const nextList = Array.from(byId.values());
      sheetsSnapshotSeqRef.current += 1;
      cloudSheetsRef.current = nextList;
      setCloudSheets(nextList);
    },
    []
  );

  useEffect(() => {
    if (adminSubKind !== 'admin' || !authUserUid || !adminSubOwnerUid) {
      setCloudHydrated(false);
      sheetsHydratedOnceRef.current = false;
      agentSheetsHydratedOnceRef.current = false;
      subSheetMergedSigRef.current = {};
      refreshAdminPrivatesRef.current = null;
      return;
    }
    const ownerUid = adminSubOwnerUid;
    const privCacheKey = `kk-admin-privates-cache:v1:${ownerUid}`;
    let cancelled = false;
    let gotParties = false;
    let gotPrivates = false;
    let gotSheets = false;
    sheetsHydratedOnceRef.current = false;
    agentSheetsHydratedOnceRef.current = false;
    const markHydrated = () => {
      if (gotParties && gotPrivates && gotSheets) {
        setCloudHydrated(true);
      }
    };

    const loadPrivatesOnce = async (force = false) => {
      if (cancelled) return;
      if (!force && Date.now() - privatesFetchedAtRef.current < 15_000) return;
      privatesFetchedAtRef.current = Date.now();
      try {
        const privates = await fetchAdminPartyPrivatesOnce(ownerUid);
        if (cancelled) return;
        cloudPrivatesRef.current = privates;
        setCloudPrivates(privates);
        try {
          window.localStorage.setItem(privCacheKey, JSON.stringify(privates));
        } catch {
          // Ignore storage quota errors
        }
      } catch {
        // Keep cached privates if offline or quota cooldown
      } finally {
        if (!cancelled) {
          gotPrivates = true;
          markHydrated();
        }
      }
    };
    refreshAdminPrivatesRef.current = loadPrivatesOnce;

    // 0-read instant boot from localStorage cache for partyPrivate docs
    try {
      const rawCachedPrivs = window.localStorage.getItem(privCacheKey);
      if (rawCachedPrivs) {
        const parsed = JSON.parse(rawCachedPrivs) as CloudPartyPrivateDoc[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          cloudPrivatesRef.current = parsed;
          setCloudPrivates(parsed);
          gotPrivates = true;
        }
      }
    } catch {
      // Fall through to one-shot fetch
    }
    if (!gotPrivates) {
      void loadPrivatesOnce(true);
    }

    // 0-read instant boot of cached Share Admin roster so Live Relay stays authorized even if Firestore limit is 0
    const agentsCacheKey = `kk-admin-agents-cache:v1:${ownerUid}`;
    try {
      const rawCachedAgents = window.localStorage.getItem(agentsCacheKey);
      if (rawCachedAgents) {
        const parsedAgents = JSON.parse(rawCachedAgents) as CloudAgentDoc[];
        if (Array.isArray(parsedAgents) && parsedAgents.length > 0 && cloudAgentsRef.current.length === 0) {
          cloudAgentsRef.current = parsedAgents;
          setCloudAgents(parsedAgents);
        }
      }
    } catch {
      // Ignore storage errors
    }

    // Safety timer: never leave cloudHydrated stuck false when Firestore Read Limit is 0
    const hydrateFallbackTimer = window.setTimeout(() => {
      if (!cancelled) {
        setCloudHydrated(true);
      }
    }, 3500);

    const unsubParties = subscribeAdminParties(
      ownerUid,
      (parties) => {
        cloudPartiesRef.current = parties;
        setCloudParties(parties);
        setActiveCloudAudienceCount(
          parties.filter((p) => p.active !== false && p.role !== 'admin').length,
          cloudAgentsRef.current.filter((a) => a.active !== false).length
        );
        // If a Master created a new Sub-Seller or any partyId is missing from cached privates,
        // run a single one-shot refresh so loginId/mobile stay in sync.
        const cachedPrivIds = new Set(cloudPrivatesRef.current.map((pr) => pr.partyId));
        const hasUnknownParty = parties.some(
          (p) => p.role !== 'admin' && p.active !== false && !cachedPrivIds.has(p.partyId)
        );
        if (hasUnknownParty) {
          void loadPrivatesOnce(false);
        }
        gotParties = true;
        markHydrated();
      },
      (err) => {
        if (isFirestoreQuotaExceededError(err)) {
          gotParties = true;
          markHydrated();
        }
      }
    );
    const unsubSheets = subscribeAdminSheets(
      ownerUid,
      (sheets) => {
        mergeIncomingAdminPartySheets(sheets, false, true);
        gotSheets = true;
        markHydrated();
      },
      (err) => {
        if (isFirestoreQuotaExceededError(err)) {
          gotSheets = true;
          markHydrated();
        }
      }
    );
    const unsubAgents = subscribeAdminAgents(ownerUid, (agents) => {
      cloudAgentsRef.current = agents;
      setCloudAgents(agents);
      try {
        window.localStorage.setItem(agentsCacheKey, JSON.stringify(agents));
      } catch {
        // Ignore storage errors
      }
      setActiveCloudAudienceCount(
        cloudPartiesRef.current.filter((p) => p.active !== false && p.role !== 'admin').length,
        agents.filter((a) => a.active !== false).length
      );
    });

    return () => {
      cancelled = true;
      window.clearTimeout(hydrateFallbackTimer);
      refreshAdminPrivatesRef.current = null;
      unsubParties();
      unsubSheets();
      unsubAgents();
    };
  }, [adminSubKind, adminSubOwnerUid, authUserUid, mergeIncomingAdminPartySheets]);

  // Helper: merge incoming agent sheets so live relay pushes are NEVER overwritten by stale Firestore snapshots
  const mergeIncomingAdminAgentSheets = useCallback(
    (incomingList: CloudAgentSheetDoc[], forceLive = false, isFullFirestoreSnapshot = false) => {
      if (!Array.isArray(incomingList)) return;
      if (!isFullFirestoreSnapshot && incomingList.length === 0) return;
      const nowMs = Date.now();
      const hasAnyAgentRows = (sh: CloudAgentSheetDoc | undefined): boolean =>
        Boolean(
          sh &&
            ((sh.entries1PM && sh.entries1PM.length > 0) ||
              (sh.entries6PM && sh.entries6PM.length > 0) ||
              (sh.entries8PM && sh.entries8PM.length > 0))
        );

      if (isFullFirestoreSnapshot) {
        const prevById = new Map<string, CloudAgentSheetDoc>();
        for (const existing of cloudAgentSheetsRef.current) {
          prevById.set(existing.agentId, existing);
        }
        const activeAdminDate = latestStateRef.current.date || '';
        const nextById = new Map<string, CloudAgentSheetDoc>();
        for (const inc of incomingList) {
          const prev = prevById.get(inc.agentId);
          const hasRelayMark = (liveRelayAgentTsRef.current[inc.agentId] || 0) > 0;
          const incTs = getFirestoreTimestampMs(inc.updatedAt);
          const prevTs = prev ? getFirestoreTimestampMs(prev.updatedAt) : 0;
          const isNewerDate = Boolean(inc.date && prev?.date && inc.date > prev.date);
          const isSameDateOrNewer = !inc.date || !prev?.date || inc.date >= prev.date;
          const prevSig = prev
            ? serializeFullSheetCanonical(prev.entries1PM || [], prev.entries6PM || [], prev.entries8PM || [])
            : '';
          const incSig = serializeFullSheetCanonical(
            inc.entries1PM || [],
            inc.entries6PM || [],
            inc.entries8PM || []
          );
          if (
            prev &&
            hasRelayMark &&
            !isNewerDate &&
            incSig !== prevSig &&
            (prevTs > incTs || !isSameDateOrNewer || (hasAnyAgentRows(prev) && !hasAnyAgentRows(inc)))
          ) {
            nextById.set(inc.agentId, prev);
          } else {
            if (hasRelayMark && (isNewerDate || incSig === prevSig || incTs >= prevTs)) {
              delete liveRelayAgentTsRef.current[inc.agentId];
            }
            nextById.set(inc.agentId, inc);
          }
        }
        for (const [aid, prev] of prevById.entries()) {
          if (!nextById.has(aid) && (liveRelayAgentTsRef.current[aid] || 0) > 0) {
            if (!activeAdminDate || !prev.date || prev.date >= activeAdminDate) {
              nextById.set(aid, prev);
            }
          }
        }
        const nextList = Array.from(nextById.values());
        agentSheetsSnapshotSeqRef.current += 1;
        cloudAgentSheetsRef.current = nextList;
        setCloudAgentSheets(nextList);
        return;
      }

      const byId = new Map<string, CloudAgentSheetDoc>();
      for (const existing of cloudAgentSheetsRef.current) {
        byId.set(existing.agentId, existing);
      }
      let changed = false;
      for (const inc of incomingList) {
        const prev = byId.get(inc.agentId);
        const incTs = getFirestoreTimestampMs(inc.updatedAt);
        const prevTs = prev ? getFirestoreTimestampMs(prev.updatedAt) : 0;
        const isOlderDate = Boolean(prev?.date && inc.date && inc.date < prev.date);
        if (isOlderDate) continue;
        const isNewerDate = Boolean(inc.date && prev?.date && inc.date > prev.date);
        const prevEmptyIncFilled = !hasAnyAgentRows(prev) && hasAnyAgentRows(inc);
        if (forceLive) {
          const bumpedTs = Math.max(incTs, prevTs + 1, nowMs);
          byId.set(inc.agentId, { ...inc, updatedAt: bumpedTs });
          liveRelayAgentTsRef.current[inc.agentId] = nowMs;
          changed = true;
        } else if (!prev || isNewerDate || incTs >= prevTs || incTs === 0 || prevEmptyIncFilled) {
          const safeTs = Math.max(incTs, prevTs + 1);
          byId.set(inc.agentId, prevEmptyIncFilled && incTs < prevTs ? { ...inc, updatedAt: safeTs } : inc);
          if (prevEmptyIncFilled && incTs < prevTs) {
            liveRelayAgentTsRef.current[inc.agentId] = nowMs;
          }
          changed = true;
        }
      }
      if (!changed) return;
      const nextList = Array.from(byId.values());
      agentSheetsSnapshotSeqRef.current += 1;
      cloudAgentSheetsRef.current = nextList;
      setCloudAgentSheets(nextList);
    },
    []
  );

  // Attach live Firestore agentSheets listener ONLY when at least 1 active Share Admin exists (0 reads otherwise!)
  const hasActiveCloudAgents = useMemo(
    () => cloudAgents.some((a) => a.active !== false),
    [cloudAgents]
  );
  useEffect(() => {
    if (adminSubKind !== 'admin' || !authUserUid || !adminSubOwnerUid || !hasActiveCloudAgents) {
      if (!hasActiveCloudAgents) {
        cloudAgentSheetsRef.current = [];
        setCloudAgentSheets([]);
      }
      return;
    }
    const unsubAgentSheets = subscribeAdminAgentSheets(adminSubOwnerUid, (agentSheets) => {
      mergeIncomingAdminAgentSheets(agentSheets, false, true);
    });
    return () => {
      unsubAgentSheets();
    };
  }, [adminSubKind, adminSubOwnerUid, authUserUid, hasActiveCloudAgents, mergeIncomingAdminAgentSheets]);

  const latestRelayRegistryPayloadRef = useRef<Parameters<typeof relaySyncAdminRegistry>[0] | null>(null);
  const lastRelayRegistrySigRef = useRef<string>('');

  const applyRelayPartyBalances = useCallback((balances: RelayPartyBalanceWire[]) => {
    if (!Array.isArray(balances) || balances.length === 0) return;
    if (isAdminRestoredViewRef.current) return;
    const pendingMap = readPendingSellerSyncMap();
    const byId = new Map<string, RelayPartyBalanceWire>();
    const byName = new Map<string, RelayPartyBalanceWire>();
    for (const b of balances) {
      if (!b || !b.updatedAtMs) continue;
      if (b.partyId) byId.set(b.partyId, b);
      const up = (b.name || '').trim().toUpperCase();
      if (up) byName.set(up, b);
    }
    if (byId.size === 0 && byName.size === 0) return;

    // Update cloudPartiesRef optimistically (respecting any local pending edits on this device)
    let partiesChanged = false;
    const nextParties = cloudPartiesRef.current.map((p) => {
      const hit = byId.get(p.partyId) || byName.get(p.name.trim().toUpperCase());
      if (!hit) return p;
      const up = p.name.trim().toUpperCase();
      if (pendingMap[p.partyId.trim().toUpperCase()] || (up && pendingMap[up])) return p;
      const nextRate = typeof hit.rate === 'number' ? hit.rate : p.rate;
      const nextDue = typeof hit.due === 'number' ? hit.due : p.due;
      const nextJoma = typeof hit.joma === 'number' ? hit.joma : p.joma;
      if (nextRate === p.rate && nextDue === p.due && nextJoma === p.joma) return p;
      partiesChanged = true;
      return { ...p, rate: nextRate, due: nextDue, joma: nextJoma };
    });
    if (partiesChanged) {
      cloudPartiesRef.current = nextParties;
      setCloudParties(nextParties);
    }

    // Update local Admin sellers state immediately when another Admin device edited Joma/Due/Rate
    setState((prev) => {
      let changed = false;
      const nextSellers = prev.sellers.map((s) => {
        const up = s.name.trim().toUpperCase();
        const partyIdKey = makePartyIdFromSeller(s);
        if (
          pendingMap[s.id.trim().toUpperCase()] ||
          pendingMap[partyIdKey.trim().toUpperCase()] ||
          (up && pendingMap[up])
        ) {
          return s;
        }
        const hit = byId.get(s.id) || byId.get(partyIdKey) || byName.get(up);
        if (!hit) return s;
        // Skip older relay balance if local state already saved more recently
        if (hit.updatedAtMs && lastSavedAtRef.current > hit.updatedAtMs + 2500) return s;
        const nextRate = typeof hit.rate === 'number' ? hit.rate : s.rate;
        const nextDue = typeof hit.due === 'number' ? hit.due : s.due;
        const nextJoma = typeof hit.joma === 'number' ? hit.joma : s.joma;
        if (nextRate === s.rate && nextDue === s.due && nextJoma === s.joma) return s;
        changed = true;
        return { ...s, rate: nextRate, due: nextDue, joma: nextJoma };
      });
      return changed ? { ...prev, sellers: nextSellers } : prev;
    });
  }, []);

  // Zero-Firestore Instant 1-Second Live Relay for Main Admin <-> Share Admin + Seller/Master portals:
  // Receives Share Admin & Seller/Master 1PM/6PM/8PM entries AND Joma/Due/Rate edits instantaneously!
  useEffect(() => {
    if (adminSubKind !== 'admin' || !authUserUid || !adminSubOwnerUid) return;
    return connectAdminLiveRelay({
      agencyId: AGENCY_ID,
      onSheets: (relaySheets) => {
        mergeIncomingAdminAgentSheets(relaySheets, false, false);
      },
      onSheetUpdate: (relaySheet) => {
        mergeIncomingAdminAgentSheets([relaySheet], true, false);
      },
      onPartySheets: (relayPartySheets) => {
        mergeIncomingAdminPartySheets(relayPartySheets, false, false);
      },
      onPartySheetUpdate: (relayPartySheet) => {
        mergeIncomingAdminPartySheets([relayPartySheet], true, false);
      },
      onPartyBalances: (relayBalances) => {
        applyRelayPartyBalances(relayBalances);
      },
      onPartyBalanceUpdate: (relayBalance) => {
        applyRelayPartyBalances([relayBalance]);
      },
      onQuotaReports: (reports) => {
        setCloudQuotaReports(reports);
      },
      onQuotaUpdate: (report) => {
        setCloudQuotaReports((prev) => {
          const next = prev.filter((r) => r.uid !== report.uid);
          next.push(report);
          return next;
        });
      },
      onConnectedChange: (connected) => {
        if (connected && latestRelayRegistryPayloadRef.current) {
          // Immediately re-register Share Admin & Seller/Master roster after any server restart or reconnect
          lastRelayRegistrySigRef.current = '';
          const payload = latestRelayRegistryPayloadRef.current;
          void relaySyncAdminRegistry(payload).then((res) => {
            if (res?.ok) {
              lastRelayRegistrySigRef.current = JSON.stringify(payload);
              if (res.sheets.length > 0) {
                mergeIncomingAdminAgentSheets(res.sheets, false, false);
              }
              if (res.partySheets.length > 0) {
                mergeIncomingAdminPartySheets(res.partySheets, false, false);
              }
            }
          });
        }
      },
    });
  }, [
    adminSubKind,
    adminSubOwnerUid,
    authUserUid,
    mergeIncomingAdminAgentSheets,
    mergeIncomingAdminPartySheets,
    applyRelayPartyBalances,
  ]);

  // Zero-Firestore Admin Quota Meter Reporter (HTTP to server relay only — 0 Firebase Reads/Writes)
  useEffect(() => {
    if (adminSubKind !== 'admin' || !authUserUid || !adminSubOwnerUid) return;
    let lastSentSig = '';
    let lastSentMs = 0;
    let pendingTimer: number | null = null;

    const pushUsage = (keepalive = false) => {
      const u = getFirestoreDailyUsage();
      const sig = `${u.quotaDatePst}:${u.readUnits}:${u.writeUnits}`;
      if (!keepalive && sig === lastSentSig) return;
      lastSentSig = sig;
      lastSentMs = Date.now();
      void relayReportQuotaUsage(
        {
          agencyId: AGENCY_ID,
          ownerUid: adminSubOwnerUid,
          role: 'admin',
          partyId: 'admin',
          label: 'Admin',
          quotaDatePst: u.quotaDatePst,
          readUnits: u.readUnits,
          readOps: u.readOps,
          writeUnits: u.writeUnits,
          writeOps: u.writeOps,
          readsBySource: u.readsBySource || {},
          bySource: u.bySource || {},
          quotaExhausted: u.quotaExhausted,
          quotaExhaustedReason: u.quotaExhaustedReason,
        },
        keepalive
      ).then((ok) => {
        if (!ok && lastSentSig === sig) lastSentSig = '';
      });
    };

    const schedulePush = () => {
      const elapsed = Date.now() - lastSentMs;
      if (elapsed >= 25_000) {
        if (pendingTimer !== null) {
          window.clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        pushUsage(false);
      } else if (pendingTimer === null) {
        pendingTimer = window.setTimeout(() => {
          pendingTimer = null;
          pushUsage(false);
        }, 25_000 - elapsed);
      }
    };

    const unsub = subscribeFirestoreDailyUsage(() => {
      schedulePush();
    });

    return () => {
      unsub();
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
      }
    };
  }, [adminSubKind, adminSubOwnerUid, authUserUid]);

  // Keep Server Live Relay updated with Main Admin's current billing date, sellers, items, Share Admins & Seller/Master roster
  useEffect(() => {
    if (adminSubKind !== 'admin' || !authUserUid || !adminSubOwnerUid) return;
    const sellerNamesList = Array.from(
      new Set(
        [...state.sellers.map((s) => s.name), ...state.extraNames]
          .map((n) => n.trim().toUpperCase())
          .filter(Boolean)
      )
    ).slice(0, 200);
    const agentsRoster = cloudAgents.map((a) => ({
      agentId: a.agentId,
      name: a.name,
      active: a.active !== false,
      accessKey: a.accessKey || '',
      assignedUid: a.assignedUid || '',
      editUnlockedAfterCutoff: Boolean(a.editUnlockedAfterCutoff),
    }));
    const localSellerByUpper = new Map<string, Seller>();
    for (const s of state.sellers) {
      const up = s.name.trim().toUpperCase();
      if (up) localSellerByUpper.set(up, s);
    }
    const partiesRoster = cloudParties
      .filter((p) => p.role !== 'admin')
      .map((p) => {
        const directMatch = !p.parentMasterId
          ? localSellerByUpper.get(p.name.trim().toUpperCase())
          : undefined;
        return {
          partyId: p.partyId,
          name: p.name,
          role: (p.role === 'master' ? 'master' : 'client') as 'master' | 'client',
          parentMasterId: p.parentMasterId || '',
          parentMasterUid: p.parentMasterUid || '',
          ancestorMasterIds: Array.isArray(p.ancestorMasterIds) ? p.ancestorMasterIds : [],
          ancestorMasterUids: Array.isArray(p.ancestorMasterUids) ? p.ancestorMasterUids : [],
          active: p.active !== false,
          accessKey: p.accessKey || '',
          assignedUid: p.assignedUid || '',
          rate: typeof directMatch?.rate === 'number' ? directMatch.rate : p.rate,
          due: typeof directMatch?.due === 'number' ? directMatch.due : p.due,
          joma: typeof directMatch?.joma === 'number' ? directMatch.joma : p.joma,
        };
      });
    const payload = {
      agencyId: AGENCY_ID,
      name: 'KK Agency',
      ownerUid: cloudAgencyRef.current?.ownerUid || adminSubOwnerUid,
      adminUids: cloudAgencyRef.current?.adminUids || [adminSubOwnerUid],
      date: state.date,
      sellerNames: sellerNamesList,
      itemOptions: state.config.itemOptions,
      limitThreshold: state.config.limitThreshold,
      sellerLimitThreshold: state.config.sellerLimitThreshold ?? 20,
      excludedPrizeNames: state.config.excludedPrizeNames,
      theme: resolveThemeOption(state.config.theme).id,
      agents: agentsRoster,
      parties: partiesRoster,
    };
    latestRelayRegistryPayloadRef.current = payload;
    const sig = JSON.stringify(payload);
    if (sig === lastRelayRegistrySigRef.current) return;
    const timer = window.setTimeout(() => {
      void relaySyncAdminRegistry(payload).then((res) => {
        if (res?.ok) {
          lastRelayRegistrySigRef.current = sig;
          if (res.sheets.length > 0) {
            mergeIncomingAdminAgentSheets(res.sheets, false);
          }
          if (res.partySheets.length > 0) {
            mergeIncomingAdminPartySheets(res.partySheets, false, false);
          }
        }
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    adminSubKind,
    adminSubOwnerUid,
    authUserUid,
    cloudAgents,
    cloudParties,
    state.date,
    state.sellers,
    state.extraNames,
    state.config.itemOptions,
    state.config.limitThreshold,
    state.config.sellerLimitThreshold,
    state.config.excludedPrizeNames,
    state.config.theme,
    mergeIncomingAdminAgentSheets,
    mergeIncomingAdminPartySheets,
  ]);

  // Refresh partyPrivate cache on demand when Admin opens the Seller IDs manager modal
  useEffect(() => {
    if (!sellerIdsOpen || adminSubKind !== 'admin') return;
    if (Date.now() - privatesFetchedAtRef.current > 2 * 60_000) {
      void refreshAdminPrivatesRef.current?.(true);
    }
  }, [sellerIdsOpen, adminSubKind]);

  // If Admin opened a Seller/Master ?id= link directly, open Preview Mode once parties/privates hydrate
  useEffect(() => {
    if (cloudSession.kind !== 'admin' || !cloudHydrated || cloudParties.length === 0) return;
    const targetLoginId = pendingAdminPreviewLoginIdRef.current;
    if (!targetLoginId) return;
    pendingAdminPreviewLoginIdRef.current = '';
    const matchedPriv = cloudPrivates.find(
      (pr) => normalizeLoginId(pr.loginId || '') === targetLoginId
    );
    const matchedParty = matchedPriv
      ? cloudParties.find((p) => p.partyId === matchedPriv.partyId)
      : cloudParties.find((p) => normalizeLoginId(p.name) === targetLoginId);
    if (matchedParty) {
      setAdminPreviewParty({ agencyId: matchedParty.agencyId, partyId: matchedParty.partyId });
    }
  }, [cloudSession.kind, cloudHydrated, cloudParties, cloudPrivates]);

  // Reactive Live Merge: once BOTH cloudParties and cloudSheets are hydrated,
  // merge every Direct Seller & Multi-Level Chain Sub-Seller sheet live into Admin's ledger
  // (including Admin Preview entries and deep L2/L3/L4/L5+ sub-sellers).
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current
    ) {
      return;
    }
    const adminUid = authUser.uid;
    const emptySig = serializeFullSheetCanonical([], [], []);
    const isInitialHydration = !sheetsHydratedOnceRef.current;
    sheetsHydratedOnceRef.current = true;
    const closeGuard = dayCloseGuardRef.current;
    const liveDate = latestStateRef.current.date;
    const priorArchivedPartyIds = collectPriorArchivedPartyRowIds(
      latestStateRef.current.history || [],
      liveDate,
      latestStateRef.current.recycleBin || []
    );
    const hasRealSheetSnapshotSinceClose = Boolean(
      closeGuard && sheetsSnapshotSeqRef.current > closeGuard.startedSheetsSeq
    );

    const partiesNeedingArchivePurge = new Set<string>();
    const filterUnarchivedPartyRows = (
      sheet: CloudPartySheetDoc,
      isSubSheet: boolean,
      sid: SessionId,
      rows: TicketEntryRow[] | undefined
    ): { raw: TicketEntryRow[]; filtered: TicketEntryRow[] } => {
      const cleaned = sanitizeSheetEntriesForCloud(rows || [], sheet.partyName);
      if (priorArchivedPartyIds.size === 0) {
        return { raw: cleaned, filtered: cleaned };
      }
      const prefix = isSubSheet ? `sub::${sheet.partyId}::` : `seller::${sheet.partyId}::`;
      const filtered = cleaned.filter((r) => {
        if (r.id.startsWith('admin::')) return true;
        const rawId = r.id.startsWith(prefix) ? r.id.slice(prefix.length) : r.id;
        const taggedId = `${prefix}${rawId}`;
        const isArchivedGhost =
          priorArchivedPartyIds.has(taggedId) ||
          (rawId.length >= 12 && priorArchivedPartyIds.has(rawId));
        if (isArchivedGhost) {
          const delKey = `${sheet.partyId}::${sid}::${rawId}`;
          if (isSubSheet) {
            adminExplicitlyDeletedSubRowsRef.current.set(delKey, Date.now());
          } else {
            adminExplicitlyDeletedSellerRowsRef.current.set(delKey, Date.now());
          }
          return false;
        }
        return true;
      });
      return { raw: cleaned, filtered };
    };

    const changedRemoteSheets: {
      sheet: CloudPartySheetDoc;
      effectiveSellerName: string;
      rootMasterName: string;
      isSubSheet: boolean;
      isFromAdminPreview?: boolean;
    }[] = [];

    for (const rawSheet of cloudSheets) {
      const isSubSheet = Boolean(rawSheet.parentMasterId);

      // STRICT DATE GUARD: Yesterday's Master/Seller/Sub-Seller sheet (`sheet.date < liveDate`)
      // MUST NEVER merge onto today's live billing date — even if a stale phone auto-pushed it
      // after a Firebase 1:30 PM quota reset!
      if (rawSheet.date && liveDate && rawSheet.date < liveDate) {
        lastCloudSheetSigRef.current[rawSheet.partyId] = emptySig;
        if (isSubSheet) {
          const rootMaster =
            resolveTopLevelMasterParty(rawSheet.partyId, cloudParties) ||
            cloudParties.find((p) => p.partyId === rawSheet.parentMasterId);
          const effName = (rootMaster?.name || rawSheet.partyName).trim();
          subSheetMergedSigRef.current[rawSheet.partyId] = `${effName.toUpperCase()}::${emptySig}`;
        }
        continue;
      }

      const res1 = filterUnarchivedPartyRows(rawSheet, isSubSheet, '1PM', rawSheet.entries1PM);
      const res6 = filterUnarchivedPartyRows(rawSheet, isSubSheet, '6PM', rawSheet.entries6PM);
      const res8 = filterUnarchivedPartyRows(rawSheet, isSubSheet, '8PM', rawSheet.entries8PM);
      const sheet: CloudPartySheetDoc = {
        ...rawSheet,
        entries1PM: res1.filtered,
        entries6PM: res6.filtered,
        entries8PM: res8.filtered,
      };
      if (
        res1.filtered.length !== res1.raw.length ||
        res6.filtered.length !== res6.raw.length ||
        res8.filtered.length !== res8.raw.length
      ) {
        partiesNeedingArchivePurge.add(sheet.partyId);
        adminPendingRemoteMutationPartiesRef.current.add(sheet.partyId);
        try {
          window.localStorage.removeItem(
            `kk-seller-portal-boot-v1:${cloudSession.agencyId}:${sheet.partyId}`
          );
        } catch {
          // ignore storage errors
        }
      }

      // Use order-independent canonical signature so partial changedSessions pushes NEVER echo back as false edits.
      const sig = serializeFullSheetCanonical(res1.filtered, res6.filtered, res8.filtered);

      // Skip stale pre-Close-Day snapshots while Firestore onSnapshot catches up with cleared new-day sheets.
      if (closeGuard && closeGuard.pendingClearPartyIds.has(sheet.partyId)) {
        if (sig === emptySig) {
          lastCloudSheetSigRef.current[sheet.partyId] = emptySig;
          if (isSubSheet) {
            const rootMaster =
              resolveTopLevelMasterParty(sheet.partyId, cloudParties) ||
              cloudParties.find((p) => p.partyId === sheet.parentMasterId);
            const effName = (rootMaster?.name || sheet.partyName).trim();
            subSheetMergedSigRef.current[sheet.partyId] = `${effName.toUpperCase()}::${emptySig}`;
          }
          // Only release the close guard once a REAL Firestore snapshot (not our optimistic local reset)
          // confirms the cleared sheet, or after the post-close settle window expires.
          if (hasRealSheetSnapshotSinceClose || Date.now() >= closeGuard.guardUntilMs) {
            closeGuard.pendingClearPartyIds.delete(sheet.partyId);
            if (
              closeGuard.pendingClearPartyIds.size === 0 &&
              closeGuard.pendingClearAgentIds.size === 0
            ) {
              dayCloseGuardRef.current = null;
            }
          }
          continue;
        }
        const sheetUpdatedMs = getFirestoreTimestampMs(sheet.updatedAt);
        const isStalePreCloseSnapshot =
          (sheet.date && sheet.date <= closeGuard.closedDate) ||
          (sig === closeGuard.preCloseSigs[sheet.partyId] &&
            (!sheetUpdatedMs || sheetUpdatedMs <= closeGuard.startedAtMs + 15000));
        if (isStalePreCloseSnapshot) {
          continue;
        }
        // Truly new post-Close-Day entry arrived from Master/Sub-Master
        closeGuard.pendingClearPartyIds.delete(sheet.partyId);
        if (
          closeGuard.pendingClearPartyIds.size === 0 &&
          closeGuard.pendingClearAgentIds.size === 0
        ) {
          dayCloseGuardRef.current = null;
        }
      }

      if (isSubSheet) {
        // Ignore Admin's own stale push echoes (or echoes arriving while Admin has an in-flight/pending sub-sheet edit)
        const isStaleAdminSubEcho =
          sheet.updatedByUid === adminUid &&
          (Boolean(recentAdminSubPushSigsRef.current[sheet.partyId]?.has(sig)) ||
            Boolean(inFlightSubPartyPushSigRef.current[sheet.partyId]) ||
            subPartyPushTimersRef.current[sheet.partyId] !== undefined ||
            adminPendingRemoteMutationPartiesRef.current.has(sheet.partyId));
        if (isStaleAdminSubEcho) {
          continue;
        }
        const rootMaster =
          resolveTopLevelMasterParty(sheet.partyId, cloudParties) ||
          cloudParties.find((p) => p.partyId === sheet.parentMasterId);
        const effectiveSellerName = (rootMaster?.name || sheet.partyName).trim();
        const compositeSig = `${effectiveSellerName.toUpperCase()}::${sig}`;
        if (compositeSig !== subSheetMergedSigRef.current[sheet.partyId]) {
          subSheetMergedSigRef.current[sheet.partyId] = compositeSig;
          changedRemoteSheets.push({
            sheet,
            effectiveSellerName,
            rootMasterName: rootMaster?.name || '',
            isSubSheet: true,
            isFromAdminPreview: sheet.updatedByUid === adminUid && !isStaleAdminSubEcho,
          });
        }
      } else {
        const prevSig = lastCloudSheetSigRef.current[sheet.partyId];
        const lastPushed = lastAdminPushSigRef.current[sheet.partyId];
        const isStaleOwnAdminPushEcho =
          sheet.updatedByUid === adminUid &&
          (Boolean(recentAdminPartyPushSigsRef.current[sheet.partyId]?.has(sig)) ||
            Boolean(inFlightPartyPushSigRef.current[sheet.partyId]) ||
            partyPushTimersRef.current[sheet.partyId] !== undefined ||
            adminPendingRemoteMutationPartiesRef.current.has(sheet.partyId));
        if (sheet.updatedByUid !== adminUid && sig !== prevSig) {
          lastCloudSheetSigRef.current[sheet.partyId] = sig;
          // NOTE: Do NOT clear adminExplicitlyDeletedSellerRowsRef here — tombstones stay alive for 120s
          // so delayed saves from Seller/Master phones can NEVER resurrect rows Admin just deleted/edited!
          changedRemoteSheets.push({
            sheet,
            effectiveSellerName: sheet.partyName.trim(),
            rootMasterName: '',
            isSubSheet: false,
          });
        } else if (
          sheet.updatedByUid === adminUid &&
          !isStaleOwnAdminPushEcho &&
          prevSig !== undefined &&
          sig !== lastPushed &&
          sig !== prevSig
        ) {
          // Updated via Admin Preview on a direct Seller/Master — sync live back to Admin ledger
          lastCloudSheetSigRef.current[sheet.partyId] = sig;
          changedRemoteSheets.push({
            sheet,
            effectiveSellerName: sheet.partyName.trim(),
            rootMasterName: '',
            isSubSheet: false,
            isFromAdminPreview: true,
          });
        } else if (prevSig === undefined) {
          lastCloudSheetSigRef.current[sheet.partyId] = sig;
          // Ensure Master/Seller's cloud-backed rows are NEVER orphaned/wiped on boot
          // even when localStorage already had Admin data or updatedByUid === adminUid:
          // if ANY seller-authored cloud rows are missing locally (and weren't explicitly deleted), merge them now!
          const liveEntriesSnap = latestStateRef.current.entries;
          const sellerPrefix = `seller::${sheet.partyId}::`;
          let hasMissingSellerRows = false;
          if (sig !== emptySig) {
            if (wasFreshLocalBootRef.current) {
              hasMissingSellerRows = true;
            } else {
              for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
                const remoteSellerList = sanitizeSheetEntriesForCloud(
                  (sid === '1PM'
                    ? sheet.entries1PM
                    : sid === '6PM'
                      ? sheet.entries6PM
                      : sheet.entries8PM) || [],
                  sheet.partyName
                ).filter((r) => !r.id.startsWith('admin::'));
                if (remoteSellerList.length === 0) continue;
                const localIdSet = new Set(
                  (liveEntriesSnap[sid] || [])
                    .filter((r) => !isRowBlank(r))
                    .map((r) => (r.id.startsWith(sellerPrefix) ? r.id.slice(sellerPrefix.length) : r.id))
                );
                if (
                  remoteSellerList.some(
                    (r) =>
                      !localIdSet.has(r.id) &&
                      !adminExplicitlyDeletedSellerRowsRef.current.has(
                        `${sheet.partyId}::${sid}::${r.id}`
                      )
                  )
                ) {
                  hasMissingSellerRows = true;
                  break;
                }
              }
            }
          }
          if (hasMissingSellerRows) {
            changedRemoteSheets.push({
              sheet,
              effectiveSellerName: sheet.partyName.trim(),
              rootMasterName: '',
              isSubSheet: false,
            });
          }
        }
      }
    }

    if (changedRemoteSheets.length === 0) return;

    const nowMergePartyMs = Date.now();
    const isPartyRowDeletedTombstone = (
      isSub: boolean,
      partyId: string,
      sid: SessionId,
      rawId: string
    ): boolean => {
      const map = isSub
        ? adminExplicitlyDeletedSubRowsRef.current
        : adminExplicitlyDeletedSellerRowsRef.current;
      const k = `${partyId}::${sid}::${rawId}`;
      const ts = map.get(k);
      if (ts === undefined) return false;
      if (adminPendingRemoteMutationPartiesRef.current.has(partyId) || nowMergePartyMs - ts < 120_000) {
        return true;
      }
      map.delete(k);
      return false;
    };
    const getActivePartyEditOverride = (
      kind: 'seller' | 'sub',
      partyId: string,
      sid: SessionId,
      rawId: string
    ): TicketEntryRow | undefined => {
      const k = `${kind}::${partyId}::${sid}::${rawId}`;
      const entry = adminEditedRemoteRowsRef.current.get(k);
      if (!entry) return undefined;
      if (adminPendingRemoteMutationPartiesRef.current.has(partyId) || nowMergePartyMs - entry.ts < 120_000) {
        return entry.row;
      }
      adminEditedRemoteRowsRef.current.delete(k);
      return undefined;
    };
    const rowsDifferContent = (a: TicketEntryRow, b: TicketEntryRow): boolean =>
      (a.name || '').trim().toUpperCase() !== (b.name || '').trim().toUpperCase() ||
      (a.item || '').trim().toUpperCase() !== (b.item || '').trim().toUpperCase() ||
      (a.start || '').trim() !== (b.start || '').trim() ||
      (a.end || '').trim() !== (b.end || '').trim() ||
      (a.qtyOverride || '').trim() !== (b.qtyOverride || '').trim() ||
      (a.rangeOverride || '').trim() !== (b.rangeOverride || '').trim();

    const bouncedPartyIds = new Set<string>();

    setState((prev) => {
      const nextEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': [...prev.entries['1PM']],
        '6PM': [...prev.entries['6PM']],
        '8PM': [...prev.entries['8PM']],
      };

      for (const item of changedRemoteSheets) {
        const { sheet, effectiveSellerName, isSubSheet, isFromAdminPreview } = item;
        const targetUpper = effectiveSellerName.toUpperCase();
        if (!targetUpper) continue;

        const subPrefix = `sub::${sheet.partyId}::`;
        const sellerPrefix = `seller::${sheet.partyId}::`;

        const mergeSession = (sid: SessionId, incomingRows: TicketEntryRow[]) => {
          const current = nextEntries[sid];
          const resolved = computeResolvedNames(current);
          const sanitizedIncoming = sanitizeSheetEntriesForCloud(
            incomingRows || [],
            effectiveSellerName
          );

          if (isSubSheet) {
            const kept: TicketEntryRow[] = [];
            for (let i = 0; i < current.length; i++) {
              if (isRowBlank(current[i])) continue;
              const row = current[i];
              if (!row.id.startsWith(subPrefix)) {
                kept.push(row.name.trim() ? row : { ...row, name: resolved[i] });
              }
            }
            const taggedIncoming: TicketEntryRow[] = [];
            for (const r of sanitizedIncoming) {
              const rawId = r.id.startsWith(subPrefix) ? r.id.slice(subPrefix.length) : r.id;
              if (!isFromAdminPreview && isPartyRowDeletedTombstone(true, sheet.partyId, sid, rawId)) {
                bouncedPartyIds.add(sheet.partyId);
                continue;
              }
              const pendingEdit = isFromAdminPreview
                ? undefined
                : getActivePartyEditOverride('sub', sheet.partyId, sid, rawId);
              if (pendingEdit) {
                if (rowsDifferContent(pendingEdit, r)) {
                  bouncedPartyIds.add(sheet.partyId);
                }
                taggedIncoming.push({
                  ...pendingEdit,
                  id: `${subPrefix}${rawId}`,
                });
              } else {
                taggedIncoming.push({
                  ...r,
                  id: r.id.startsWith(subPrefix) ? r.id : `${subPrefix}${r.id}`,
                });
              }
            }
            nextEntries[sid] = normalizeRowsKeepOneTrailing([...kept, ...taggedIncoming]);
            return;
          }

          // Direct Seller / Master Sheet:
          // Partition incoming rows into Seller's own phone entries vs Admin's echoed admin:: rows.
          // NEVER delete Admin's manually entered or pasted rows when Master/Seller enters data,
          // EXCEPT when Main Admin explicitly edited/deleted them inside Admin Preview!
          const incomingAdminRows = sanitizedIncoming.filter((r) => r.id.startsWith('admin::'));
          const incomingSellerRows = sanitizedIncoming.filter((r) => !r.id.startsWith('admin::'));
          const incomingSellerRawIds = new Set(incomingSellerRows.map((r) => r.id));
          const incomingAdminByRawId = new Map<string, TicketEntryRow>();
          for (const r of incomingAdminRows) {
            const rawAdminId = r.id.slice('admin::'.length);
            if (rawAdminId && !rawAdminId.startsWith('agent::')) {
              incomingAdminByRawId.set(rawAdminId, r);
            }
          }

          const kept: TicketEntryRow[] = [];
          const keptIds = new Set<string>();
          for (let i = 0; i < current.length; i++) {
            if (isRowBlank(current[i])) continue;
            const row = current[i];
            const isOldTaggedSellerRow = row.id.startsWith(sellerPrefix);
            // Upgrade legacy pre-prefix seller rows matching incoming seller IDs without duplicating
            const isLegacyMatchingSellerRow =
              !row.id.startsWith('sub::') &&
              !row.id.startsWith('seller::') &&
              !row.id.startsWith('agent::') &&
              resolved[i].trim().toUpperCase() === targetUpper &&
              incomingSellerRawIds.has(row.id);

            if (!isOldTaggedSellerRow && !isLegacyMatchingSellerRow) {
              const isOwnAdminRowForTarget =
                isFromAdminPreview &&
                !row.id.startsWith('sub::') &&
                !row.id.startsWith('seller::') &&
                !row.id.startsWith('agent::') &&
                resolved[i].trim().toUpperCase() === targetUpper;
              if (isOwnAdminRowForTarget) {
                const rawKey = row.id.startsWith('admin::')
                  ? row.id.slice('admin::'.length)
                  : row.id;
                const updatedFromPreview = incomingAdminByRawId.get(rawKey);
                if (!updatedFromPreview) {
                  // Admin deleted this admin:: row inside Admin Preview — honor deletion!
                  continue;
                }
                const patched = {
                  ...updatedFromPreview,
                  id: row.id,
                  name: effectiveSellerName,
                };
                kept.push(patched);
                keptIds.add(patched.id);
                keptIds.add(rawKey);
                incomingAdminByRawId.delete(rawKey);
                continue;
              }
              const preserved = row.name.trim() ? row : { ...row, name: resolved[i] };
              kept.push(preserved);
              keptIds.add(preserved.id);
              if (preserved.id.startsWith('admin::')) {
                keptIds.add(preserved.id.slice('admin::'.length));
              }
            }
          }

          // On initial hydration of a fresh/second Admin device, restore Admin's cloud-backed rows if missing locally.
          // NEVER restore echoed `admin::agent::...` rows from a Seller sheet back into Main Admin:
          // Share Admin's single source of truth is `agentSheets/{agentId}`, so closed-day agent rows
          // echoed to seller sheets can NEVER resurrect onto Main Admin's new date!
          const restoredAdminRows: TicketEntryRow[] = [];
          if (isInitialHydration) {
            for (const r of incomingAdminRows) {
              const rawAdminId = r.id.slice('admin::'.length);
              if (
                rawAdminId &&
                !rawAdminId.startsWith('agent::') &&
                !keptIds.has(rawAdminId) &&
                !keptIds.has(r.id)
              ) {
                restoredAdminRows.push({ ...r, id: rawAdminId });
                keptIds.add(rawAdminId);
              }
            }
          }

          const taggedSellerRows: TicketEntryRow[] = [];
          for (const r of incomingSellerRows) {
            const rawId = r.id.startsWith(sellerPrefix) ? r.id.slice(sellerPrefix.length) : r.id;
            if (!isFromAdminPreview && isPartyRowDeletedTombstone(false, sheet.partyId, sid, rawId)) {
              bouncedPartyIds.add(sheet.partyId);
              continue;
            }
            const pendingEdit = isFromAdminPreview
              ? undefined
              : getActivePartyEditOverride('seller', sheet.partyId, sid, rawId);
            if (pendingEdit) {
              if (rowsDifferContent(pendingEdit, r)) {
                bouncedPartyIds.add(sheet.partyId);
              }
              taggedSellerRows.push({
                ...pendingEdit,
                id: `${sellerPrefix}${rawId}`,
              });
            } else {
              taggedSellerRows.push({
                ...r,
                id: r.id.startsWith(sellerPrefix) ? r.id : `${sellerPrefix}${r.id}`,
              });
            }
          }

          nextEntries[sid] = normalizeRowsKeepOneTrailing([
            ...kept,
            ...restoredAdminRows,
            ...taggedSellerRows,
          ]);
        };

        mergeSession('1PM', sheet.entries1PM || []);
        mergeSession('6PM', sheet.entries6PM || []);
        mergeSession('8PM', sheet.entries8PM || []);
      }

      if (bouncedPartyIds.size > 0) {
        for (const pid of bouncedPartyIds) {
          adminPendingRemoteMutationPartiesRef.current.add(pid);
        }
      }

      return {
        ...prev,
        entries: nextEntries,
      };
    });

    const allPartiesToFlush = new Set<string>([...partiesNeedingArchivePurge, ...bouncedPartyIds]);
    if (allPartiesToFlush.size > 0) {
      const pids = Array.from(allPartiesToFlush);
      window.setTimeout(() => {
        for (const pid of pids) {
          flushPartySheetSyncNowRef.current?.(pid);
        }
      }, 150);
    }

    if (!isInitialHydration) {
      const names = changedRemoteSheets
        .map((item) =>
          item.isSubSheet
            ? `${item.sheet.partyName}${item.rootMasterName ? ` → ${item.rootMasterName}` : ' (Chain)'}`
            : item.sheet.partyName
        )
        .join(', ');
      AppSounds.add();
      showToast(`Live Entry synced: ${names}`);
    }
  }, [
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    cloudParties,
    cloudSheets,
    isAdminRestoredView,
    closeDayDoneTick,
    collectPriorArchivedPartyRowIds,
    setState,
    showToast,
  ]);

  // Reactive Live Merge for Entry Agents: merge cloudAgentSheets live into Admin's ledger
  // Partitioned with prefix `agent::${agentId}::${rawRowId}` so Admin, Sellers, and multiple Entry Agents
  // can all enter data simultaneously with ZERO duplicate entries or overwrite conflicts.
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current
    ) {
      return;
    }
    const adminUid = authUser.uid;
    const emptySig = serializeFullSheetCanonical([], [], []);
    const isInitialHydration = !agentSheetsHydratedOnceRef.current;
    agentSheetsHydratedOnceRef.current = true;
    const closeGuard = dayCloseGuardRef.current;
    const hasRealAgentSnapshotSinceClose = Boolean(
      closeGuard && agentSheetsSnapshotSeqRef.current > closeGuard.startedAgentSheetsSeq
    );

    const changedAgentSheets: CloudAgentSheetDoc[] = [];

    const liveDate = latestStateRef.current.date;
    const priorArchivedAgentIds = collectPriorArchivedAgentRowIds(
      latestStateRef.current.history || [],
      liveDate,
      latestStateRef.current.recycleBin || []
    );
    const filterUnarchivedAgentRows = (
      agentId: string,
      rows: TicketEntryRow[] | undefined
    ): { raw: TicketEntryRow[]; filtered: TicketEntryRow[] } => {
      const cleaned = sanitizeSheetEntriesForCloud(rows || [], undefined, AGENT_SHEET_MAX_ROWS);
      if (priorArchivedAgentIds.size === 0) {
        return { raw: cleaned, filtered: cleaned };
      }
      const agentPrefix = `agent::${agentId}::`;
      const filtered = cleaned.filter((r) => {
        const taggedId = r.id.startsWith(agentPrefix) ? r.id : `${agentPrefix}${r.id}`;
        return !priorArchivedAgentIds.has(taggedId);
      });
      return { raw: cleaned, filtered };
    };

    const agentsNeedingArchivePurge = new Set<string>();

    for (const sheet of cloudAgentSheets) {
      // STRICT DATE GUARD: Yesterday's Share Admin sheet MUST NEVER merge onto today's new billing date!
      // Yesterday's rows are already safely preserved inside Main Admin's Archive for that closed date.
      if (sheet.date && liveDate && sheet.date < liveDate) {
        lastCloudAgentSheetSigRef.current[sheet.agentId] = emptySig;
        continue;
      }

      const res1 = filterUnarchivedAgentRows(sheet.agentId, sheet.entries1PM);
      const res6 = filterUnarchivedAgentRows(sheet.agentId, sheet.entries6PM);
      const res8 = filterUnarchivedAgentRows(sheet.agentId, sheet.entries8PM);
      const filtered1 = res1.filtered;
      const filtered6 = res6.filtered;
      const filtered8 = res8.filtered;
      if (
        filtered1.length !== res1.raw.length ||
        filtered6.length !== res6.raw.length ||
        filtered8.length !== res8.raw.length
      ) {
        agentsNeedingArchivePurge.add(sheet.agentId);
        adminPendingRemoteMutationAgentsRef.current.add(sheet.agentId);
        try {
          window.localStorage.removeItem(
            `kk-agent-portal-boot-v1:${cloudSession.agencyId}:${sheet.agentId}`
          );
        } catch {
          // ignore storage errors
        }
      }
      const sig = serializeFullSheetCanonical(filtered1, filtered6, filtered8);

      // Skip stale pre-Close-Day snapshots while Firestore onSnapshot catches up with cleared agent sheets.
      if (closeGuard && closeGuard.pendingClearAgentIds.has(sheet.agentId)) {
        if (sig === emptySig) {
          lastCloudAgentSheetSigRef.current[sheet.agentId] = emptySig;
          // Only release the close guard once a REAL Firestore snapshot (not our optimistic local reset)
          // confirms the cleared agent sheet, or after the post-close settle window expires.
          if (hasRealAgentSnapshotSinceClose || Date.now() >= closeGuard.guardUntilMs) {
            closeGuard.pendingClearAgentIds.delete(sheet.agentId);
            if (
              closeGuard.pendingClearPartyIds.size === 0 &&
              closeGuard.pendingClearAgentIds.size === 0
            ) {
              dayCloseGuardRef.current = null;
            }
          }
          continue;
        }
        const sheetUpdatedMs = getFirestoreTimestampMs(sheet.updatedAt);
        const isStalePreCloseSnapshot =
          (sheet.date && sheet.date <= closeGuard.closedDate) ||
          (sig === closeGuard.preCloseAgentSigs[sheet.agentId] &&
            (!sheetUpdatedMs || sheetUpdatedMs <= closeGuard.startedAtMs + 25000));
        if (isStalePreCloseSnapshot) {
          continue;
        }
        closeGuard.pendingClearAgentIds.delete(sheet.agentId);
        if (
          closeGuard.pendingClearPartyIds.size === 0 &&
          closeGuard.pendingClearAgentIds.size === 0
        ) {
          dayCloseGuardRef.current = null;
        }
      }

      const prevSig = lastCloudAgentSheetSigRef.current[sheet.agentId];
      const lastPushed = lastAdminAgentPushSigRef.current[sheet.agentId];
      const isStaleOwnAdminAgentEcho =
        sheet.updatedByUid === adminUid &&
        (Boolean(recentAdminAgentPushSigsRef.current[sheet.agentId]?.has(sig)) ||
          Boolean(inFlightAgentPushSigRef.current[sheet.agentId]) ||
          agentPushTimersRef.current[sheet.agentId] !== undefined ||
          adminPendingRemoteMutationAgentsRef.current.has(sheet.agentId));
      if (sheet.updatedByUid !== adminUid && sig !== prevSig) {
        lastCloudAgentSheetSigRef.current[sheet.agentId] = sig;
        // NOTE: Do NOT clear adminExplicitlyDeletedAgentRowsRef here — tombstones stay alive for 120s
        // so concurrent Share Admin edits can NEVER resurrect rows Admin deleted!
        changedAgentSheets.push({
          ...sheet,
          entries1PM: filtered1,
          entries6PM: filtered6,
          entries8PM: filtered8,
        });
      } else if (
        sheet.updatedByUid === adminUid &&
        !isStaleOwnAdminAgentEcho &&
        prevSig !== undefined &&
        sig !== lastPushed &&
        sig !== prevSig
      ) {
        // Updated via Admin Preview on an Entry Agent — sync live back to Admin ledger
        lastCloudAgentSheetSigRef.current[sheet.agentId] = sig;
        changedAgentSheets.push({
          ...sheet,
          entries1PM: filtered1,
          entries6PM: filtered6,
          entries8PM: filtered8,
        });
      } else if (prevSig === undefined) {
        lastCloudAgentSheetSigRef.current[sheet.agentId] = sig;
        const liveEntriesSnap = latestStateRef.current.entries;
        const agentPrefix = `agent::${sheet.agentId}::`;
        let hasMissingAgentRows = false;
        if (sig !== emptySig) {
          if (wasFreshLocalBootRef.current) {
            hasMissingAgentRows = true;
          } else {
            for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
              const remoteAgentList = sid === '1PM' ? filtered1 : sid === '6PM' ? filtered6 : filtered8;
              if (remoteAgentList.length === 0) continue;
              const localIdSet = new Set(
                (liveEntriesSnap[sid] || [])
                  .filter((r) => !isRowBlank(r) && r.id.startsWith(agentPrefix))
                  .map((r) => r.id.slice(agentPrefix.length))
              );
              if (
                remoteAgentList.some(
                  (r) =>
                    !localIdSet.has(r.id) &&
                    !adminExplicitlyDeletedAgentRowsRef.current.has(
                      `${sheet.agentId}::${sid}::${r.id}`
                    )
                )
              ) {
                hasMissingAgentRows = true;
                break;
              }
            }
          }
        }
        if (hasMissingAgentRows) {
          changedAgentSheets.push({
            ...sheet,
            entries1PM: filtered1,
            entries6PM: filtered6,
            entries8PM: filtered8,
          });
        }
      }
    }

    if (agentsNeedingArchivePurge.size > 0) {
      const purgeIds = Array.from(agentsNeedingArchivePurge);
      window.setTimeout(() => {
        for (const aid of purgeIds) {
          flushAgentSheetSyncNowRef.current?.(aid);
        }
      }, 60);
    }

    if (changedAgentSheets.length === 0) return;

    const nowMergeMs = Date.now();
    const isAgentRowDeletedTombstone = (agentId: string, sid: SessionId, rawId: string): boolean => {
      const k = `${agentId}::${sid}::${rawId}`;
      const ts = adminExplicitlyDeletedAgentRowsRef.current.get(k);
      if (ts === undefined) return false;
      if (adminPendingRemoteMutationAgentsRef.current.has(agentId) || nowMergeMs - ts < 120_000) {
        return true;
      }
      adminExplicitlyDeletedAgentRowsRef.current.delete(k);
      return false;
    };

    const getActiveAgentEditOverride = (
      agentId: string,
      sid: SessionId,
      rawId: string
    ): TicketEntryRow | undefined => {
      const k = `${agentId}::${sid}::${rawId}`;
      const entry = adminEditedAgentRowsRef.current.get(k);
      if (!entry) return undefined;
      if (adminPendingRemoteMutationAgentsRef.current.has(agentId) || nowMergeMs - entry.ts < 120_000) {
        return entry.row;
      }
      adminEditedAgentRowsRef.current.delete(k);
      return undefined;
    };
    const agentRowsDiffer = (a: TicketEntryRow, b: TicketEntryRow): boolean =>
      (a.name || '').trim().toUpperCase() !== (b.name || '').trim().toUpperCase() ||
      (a.item || '').trim().toUpperCase() !== (b.item || '').trim().toUpperCase() ||
      (a.start || '').trim() !== (b.start || '').trim() ||
      (a.end || '').trim() !== (b.end || '').trim() ||
      (a.qtyOverride || '').trim() !== (b.qtyOverride || '').trim() ||
      (a.rangeOverride || '').trim() !== (b.rangeOverride || '').trim();

    const bouncedDeletedAgentIds = new Set<string>();

    setState((prev) => {
      const nextEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': [...prev.entries['1PM']],
        '6PM': [...prev.entries['6PM']],
        '8PM': [...prev.entries['8PM']],
      };

      for (const sheet of changedAgentSheets) {
        const isFromAdminAgentPreview = sheet.updatedByUid === adminUid;
        const agentPrefix = `agent::${sheet.agentId}::`;
        const mergeAgentSession = (sid: SessionId, incomingRows: TicketEntryRow[]) => {
          const current = nextEntries[sid];
          const resolved = computeResolvedNames(current);
          const sanitizedIncoming = sanitizeSheetEntriesForCloud(
            incomingRows || [],
            undefined,
            AGENT_SHEET_MAX_ROWS
          ).filter((r) => {
            if (!isFromAdminAgentPreview && isAgentRowDeletedTombstone(sheet.agentId, sid, r.id)) {
              bouncedDeletedAgentIds.add(sheet.agentId);
              return false;
            }
            const taggedId = r.id.startsWith(agentPrefix) ? r.id : `${agentPrefix}${r.id}`;
            return !priorArchivedAgentIds.has(taggedId);
          });
          const agentResolved = computeResolvedNames(sanitizedIncoming);

          const kept: TicketEntryRow[] = [];
          for (let i = 0; i < current.length; i++) {
            if (isRowBlank(current[i])) continue;
            const row = current[i];
            if (!row.id.startsWith(agentPrefix)) {
              kept.push(row.name.trim() ? row : { ...row, name: resolved[i] });
            }
          }

          const taggedIncoming = sanitizedIncoming.map((r, idx) => {
            const rawId = r.id.startsWith(agentPrefix) ? r.id.slice(agentPrefix.length) : r.id;
            const pendingEdit = isFromAdminAgentPreview
              ? undefined
              : getActiveAgentEditOverride(sheet.agentId, sid, rawId);
            if (pendingEdit) {
              const incomingWithName = { ...r, name: r.name.trim() ? r.name : agentResolved[idx] || '' };
              if (agentRowsDiffer(pendingEdit, incomingWithName)) {
                bouncedDeletedAgentIds.add(sheet.agentId);
              }
              return {
                ...pendingEdit,
                id: `${agentPrefix}${rawId}`,
              };
            }
            return {
              ...r,
              name: r.name.trim() ? r.name : agentResolved[idx] || '',
              id: r.id.startsWith(agentPrefix) ? r.id : `${agentPrefix}${r.id}`,
            };
          });

          nextEntries[sid] = normalizeRowsKeepOneTrailing([...kept, ...taggedIncoming]);
        };

        mergeAgentSession('1PM', sheet.entries1PM || []);
        mergeAgentSession('6PM', sheet.entries6PM || []);
        mergeAgentSession('8PM', sheet.entries8PM || []);
      }

      if (bouncedDeletedAgentIds.size > 0) {
        for (const aid of bouncedDeletedAgentIds) {
          adminPendingRemoteMutationAgentsRef.current.add(aid);
        }
      }

      return {
        ...prev,
        entries: nextEntries,
      };
    });

    if (bouncedDeletedAgentIds.size > 0) {
      const bouncedIds = Array.from(bouncedDeletedAgentIds);
      window.setTimeout(() => {
        for (const aid of bouncedIds) {
          flushAgentSheetSyncNowRef.current?.(aid);
        }
      }, 150);
    }

    if (!isInitialHydration) {
      const names = changedAgentSheets
        .map((s) => `${s.agentName || 'Agent'} (Agent)`)
        .join(', ');
      AppSounds.add();
      showToast(`Live Agent Entry: ${names}`);
    }
  }, [
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    cloudAgentSheets,
    isAdminRestoredView,
    closeDayDoneTick,
    collectPriorArchivedAgentRowIds,
    setState,
    showToast,
  ]);

  // Self-heal guard: if any closed-day Share Admin (`agent::`) rows leaked onto a newer live date
  // while already safely preserved inside a prior Archive snapshot (`h.date < state.date`),
  // scrub ONLY those already-archived ghost rows from live entries AND purge them from Firestore agentSheets!
  useEffect(() => {
    if (!localIdbReady || isAdminRestoredView || dayCloseSyncingRef.current) return;
    const live = latestStateRef.current;
    if (!live.date) return;
    const priorArchivedAgentIds = collectPriorArchivedAgentRowIds(
      live.history || [],
      live.date,
      live.recycleBin || []
    );
    if (priorArchivedAgentIds.size === 0) return;

    let removedCount = 0;
    const scrubbedAgentIds = new Set<string>();
    const cleanedEntries: Record<SessionId, TicketEntryRow[]> = {
      '1PM': live.entries['1PM'],
      '6PM': live.entries['6PM'],
      '8PM': live.entries['8PM'],
    };

    for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
      const rows = live.entries[sid] || [];
      const hasStale = rows.some((r) => r?.id && r.id.startsWith('agent::') && priorArchivedAgentIds.has(r.id));
      if (!hasStale) continue;
      const resolved = computeResolvedNames(rows);
      const kept: TicketEntryRow[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (isRowBlank(r)) continue;
        if (r.id.startsWith('agent::') && priorArchivedAgentIds.has(r.id)) {
          removedCount += 1;
          const rest = r.id.slice('agent::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            scrubbedAgentIds.add(rest.slice(0, sepIdx));
          }
          continue;
        }
        kept.push(r.name.trim() ? r : { ...r, name: resolved[i] });
      }
      cleanedEntries[sid] = normalizeRowsKeepOneTrailing(kept);
    }

    if (removedCount === 0) return;
    for (const aid of scrubbedAgentIds) {
      adminPendingRemoteMutationAgentsRef.current.add(aid);
      if (cloudSession.kind === 'admin') {
        try {
          window.localStorage.removeItem(`kk-agent-portal-boot-v1:${cloudSession.agencyId}:${aid}`);
        } catch {
          // ignore storage errors
        }
      }
    }
    applyImmediateState(
      {
        ...live,
        entries: cleanedEntries,
      },
      true
    );
    if (scrubbedAgentIds.size > 0) {
      const idsToFlush = Array.from(scrubbedAgentIds);
      window.setTimeout(() => {
        for (const aid of idsToFlush) {
          flushAgentSheetSyncNowRef.current?.(aid);
        }
      }, 80);
    }
  }, [
    localIdbReady,
    isAdminRestoredView,
    cloudSession,
    state.date,
    state.entries,
    state.history,
    state.recycleBin,
    collectPriorArchivedAgentRowIds,
    applyImmediateState,
  ]);

  // Self-heal guard for Seller / Master (`seller::`) & Sub-Seller (`sub::`) rows:
  // If any closed-day rows leaked onto a newer live date (e.g. after a Firebase 1:30 PM quota reset)
  // while already safely preserved inside a prior Archive snapshot (`h.date < state.date`),
  // automatically scrub ONLY those stale archived ghost rows from today's live bill AND purge them from Firestore!
  useEffect(() => {
    if (!localIdbReady || isAdminRestoredView || dayCloseSyncingRef.current) return;
    const live = latestStateRef.current;
    if (!live.date) return;
    const priorArchivedPartyIds = collectPriorArchivedPartyRowIds(
      live.history || [],
      live.date,
      live.recycleBin || []
    );
    if (priorArchivedPartyIds.size === 0) return;

    let removedCount = 0;
    const scrubbedPartyIds = new Set<string>();
    const cleanedEntries: Record<SessionId, TicketEntryRow[]> = {
      '1PM': live.entries['1PM'],
      '6PM': live.entries['6PM'],
      '8PM': live.entries['8PM'],
    };

    const parsePartyRowId = (
      id: string
    ): { kind: 'seller' | 'sub'; partyId: string; rawId: string } | null => {
      if (id.startsWith('seller::')) {
        const rest = id.slice('seller::'.length);
        const sep = rest.indexOf('::');
        if (sep > 0) return { kind: 'seller', partyId: rest.slice(0, sep), rawId: rest.slice(sep + 2) };
      } else if (id.startsWith('sub::')) {
        const rest = id.slice('sub::'.length);
        const sep = rest.indexOf('::');
        if (sep > 0) return { kind: 'sub', partyId: rest.slice(0, sep), rawId: rest.slice(sep + 2) };
      }
      return null;
    };

    for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
      const rows = live.entries[sid] || [];
      const hasStale = rows.some((r) => {
        if (!r?.id) return false;
        const parsed = parsePartyRowId(r.id);
        if (!parsed) return false;
        return (
          priorArchivedPartyIds.has(r.id) ||
          (parsed.rawId.length >= 12 && priorArchivedPartyIds.has(parsed.rawId))
        );
      });
      if (!hasStale) continue;
      const resolved = computeResolvedNames(rows);
      const kept: TicketEntryRow[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (isRowBlank(r)) continue;
        const parsed = parsePartyRowId(r.id);
        if (
          parsed &&
          (priorArchivedPartyIds.has(r.id) ||
            (parsed.rawId.length >= 12 && priorArchivedPartyIds.has(parsed.rawId)))
        ) {
          removedCount += 1;
          scrubbedPartyIds.add(parsed.partyId);
          const delKey = `${parsed.partyId}::${sid}::${parsed.rawId}`;
          if (parsed.kind === 'sub') {
            adminExplicitlyDeletedSubRowsRef.current.set(delKey, Date.now());
          } else {
            adminExplicitlyDeletedSellerRowsRef.current.set(delKey, Date.now());
          }
          continue;
        }
        kept.push(r.name.trim() ? r : { ...r, name: resolved[i] });
      }
      cleanedEntries[sid] = normalizeRowsKeepOneTrailing(kept);
    }

    if (removedCount === 0) return;
    for (const pid of scrubbedPartyIds) {
      adminPendingRemoteMutationPartiesRef.current.add(pid);
      if (cloudSession.kind === 'admin') {
        try {
          window.localStorage.removeItem(`kk-seller-portal-boot-v1:${cloudSession.agencyId}:${pid}`);
        } catch {
          // ignore storage errors
        }
      }
    }
    applyImmediateState(
      {
        ...live,
        entries: cleanedEntries,
      },
      true
    );
    if (scrubbedPartyIds.size > 0) {
      const idsToFlush = Array.from(scrubbedPartyIds);
      window.setTimeout(() => {
        for (const pid of idsToFlush) {
          flushPartySheetSyncNowRef.current?.(pid);
        }
      }, 100);
    }
  }, [
    localIdbReady,
    isAdminRestoredView,
    cloudSession,
    state.date,
    state.entries,
    state.history,
    state.recycleBin,
    collectPriorArchivedPartyRowIds,
    applyImmediateState,
  ]);

  // Permanent Admin Cloud Vault Hydration (Ultra-Low-Read Mode):
  // Runs ONCE per Admin login session (NEVER re-triggered when Winning Numbers / Date / Sync IDs
  // update /agencies/kk-main). On warm reloads where local IndexedDB already has current data and
  // no other Admin device wrote newer data, skips heavy adminLedgerChunks & archives collection scans!
  const hasCloudAgency = Boolean(cloudAgency);
  const persistAdminVaultMetaLocal = useCallback((agencyId: string, ownerUid: string) => {
    try {
      window.localStorage.setItem(
        `kk-admin-vault-meta:v1:${agencyId}`,
        JSON.stringify({
          sigVersion: 2,
          ownerUid,
          syncedAtMs: Date.now(),
          privateConfigSig: lastPrivateConfigSigRef.current || '',
          chunkSigs: adminChunkSigsRef.current,
          chunkIds: Array.from(adminChunkIdsRef.current),
          archiveSigs: adminArchiveSigsRef.current,
          archiveDocIds: Array.from(adminArchiveDocIdsRef.current),
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  useEffect(() => {
    if (cloudSession.kind !== 'admin' || !authUser || !hasCloudAgency || !localIdbReady) {
      if (cloudSession.kind !== 'admin' || !authUser) {
        vaultHydratedKeyRef.current = '';
        setAdminVaultHydrated(false);
      }
      return;
    }

    const ownerUid = cloudSession.ownerUid;
    const agencyId = cloudSession.agencyId;
    const sessionVaultKey = `${ownerUid}:${agencyId}:${vaultRetryNonce}`;
    if (vaultHydratedKeyRef.current === sessionVaultKey) {
      return;
    }

    let cancelled = false;

    const hydrateAdminVault = async () => {
      try {
        const local = latestStateRef.current;
        const localUpdatedAt = lastSavedAtRef.current;

        const countFilled = (entriesObj: Record<SessionId, TicketEntryRow[]>) => {
          let n = 0;
          for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
            const list = entriesObj[sid] || [];
            for (let i = 0; i < list.length; i += 1) {
              if (!isRowBlank(list[i])) n += 1;
            }
          }
          return n;
        };

        const localFilledCount = countFilled(local.entries);
        const localHasWinning = Boolean(
          local.winningRaw['1PM'].trim() ||
            local.winningRaw['6PM'].trim() ||
            local.winningRaw['8PM'].trim()
        );
        const localHasHistory =
          local.history.length > 0 || (local.recycleBin?.length || 0) > 0;
        const isFreshLocalDevice =
          localUpdatedAt === 0 ||
          (localFilledCount === 0 && !localHasWinning && !localHasHistory);

        // Fast-path: by this point localIdbReady is true so IndexedDB already holds 100% of local
        // live entries & archive history (even when localStorage trimmed history via historyTruncated!).
        // Skip downloading multi-MB archives & adminLedgerChunks whenever IndexedDB is already up to date!
        const deletedTombstones = readDeletedArchiveTombstones();
        let cachedMetaArchiveCount = 0;
        let cachedMetaArchiveSigs: Record<string, string> = {};
        let cachedMetaArchiveDocIds: string[] = [];
        let cachedMetaChunkSigs: Record<string, string> = {};
        let cachedMetaChunkIds: string[] = [];
        let hasValidVaultMeta = false;
        const remoteAgency = cloudAgencyRef.current;
        const sameAgencyDate = !remoteAgency?.date || remoteAgency.date === local.date;
        if (!isFreshLocalDevice && vaultRetryNonce === 0) {
          try {
            const rawMeta = window.localStorage.getItem(`kk-admin-vault-meta:v1:${agencyId}`);
            if (rawMeta) {
              const meta = JSON.parse(rawMeta) as {
                sigVersion?: number;
                ownerUid?: string;
                syncedAtMs?: number;
                privateConfigSig?: string;
                chunkSigs?: Record<string, string>;
                chunkIds?: string[];
                archiveSigs?: Record<string, string>;
                archiveDocIds?: string[];
              };
              const metaDocIds = Array.isArray(meta?.archiveDocIds) ? meta.archiveDocIds : [];
              cachedMetaArchiveCount = metaDocIds.length;
              cachedMetaArchiveSigs = meta?.archiveSigs || {};
              cachedMetaArchiveDocIds = metaDocIds;
              cachedMetaChunkSigs = meta?.chunkSigs || {};
              cachedMetaChunkIds = Array.isArray(meta?.chunkIds) ? meta.chunkIds : [];
              const hasPendingTombstoneCleanup = metaDocIds.some(
                (docId) => deletedTombstones.docIdSet.has(docId) || deletedTombstones.idSet.has(docId)
              );
              if (
                meta &&
                meta.sigVersion === 2 &&
                meta.ownerUid === ownerUid &&
                typeof meta.syncedAtMs === 'number' &&
                meta.syncedAtMs > 0
              ) {
                hasValidVaultMeta = true;
                if (!hasPendingTombstoneCleanup && (localHasHistory || cachedMetaArchiveCount === 0)) {
                  // Reuse the already-loaded cloudAgencyRef.current timestamp (0 extra Firestore reads!)
                  const remoteAgencyUpdatedAtMs = getFirestoreTimestampMs(
                    (remoteAgency as (CloudAgencyDoc & { updatedAt?: unknown }) | null)?.updatedAt
                  );
                  const sameAgencyWinning =
                    !remoteAgency ||
                    ((remoteAgency.winning1PM || '') === (local.winningRaw['1PM'] || '') &&
                      (remoteAgency.winning6PM || '') === (local.winningRaw['6PM'] || '') &&
                      (remoteAgency.winning8PM || '') === (local.winningRaw['8PM'] || ''));
                  const localWatermark = Math.max(meta.syncedAtMs, localUpdatedAt);
                  // On warm reloads of the same billing date, live sheets & agency doc already stream
                  // updates in real time — never waste 500-1,500 Read Units re-scanning vault archives/chunks!
                  if (
                    sameAgencyDate &&
                    sameAgencyWinning &&
                    (localFilledCount > 0 ||
                      remoteAgencyUpdatedAtMs === 0 ||
                      remoteAgencyUpdatedAtMs <= localWatermark + 60_000)
                  ) {
                    adminChunkSigsRef.current = { ...cachedMetaChunkSigs };
                    adminChunkIdsRef.current = new Set(cachedMetaChunkIds);
                    adminArchiveSigsRef.current = { ...cachedMetaArchiveSigs };
                    adminArchiveDocIdsRef.current = new Set(metaDocIds);
                    if (typeof meta.privateConfigSig === 'string' && meta.privateConfigSig) {
                      lastPrivateConfigSigRef.current = meta.privateConfigSig;
                    }
                    vaultHydratedKeyRef.current = sessionVaultKey;
                    setAdminVaultHydrated(true);
                    return;
                  }
                }
              }
            }
          } catch {
            // Fall through to cloud vault hydration
          }
        }

        // Even on a partial vault sync (e.g. agency date/winning changed), skip re-downloading
        // multi-MB immutable 7-day archives (~500-2,000 Read Units!) and same-day ledger chunks
        // whenever IndexedDB already holds them on this warm device.
        const canSkipArchivesScan =
          !isFreshLocalDevice &&
          vaultRetryNonce === 0 &&
          hasValidVaultMeta &&
          (localHasHistory || cachedMetaArchiveCount === 0);
        const canSkipChunksScan =
          !isFreshLocalDevice &&
          vaultRetryNonce === 0 &&
          hasValidVaultMeta &&
          sameAgencyDate &&
          localFilledCount > 0;
        const vault = await loadAdminCloudVault(ownerUid, agencyId, {
          skipArchives: canSkipArchivesScan,
          skipChunks: canSkipChunksScan,
        });
        if (cancelled) return;
        if (canSkipArchivesScan) {
          vault.archiveSigs = { ...cachedMetaArchiveSigs };
          vault.archiveDocIds = [...cachedMetaArchiveDocIds];
        }
        if (canSkipChunksScan) {
          vault.chunkSigs = { ...cachedMetaChunkSigs };
          vault.chunkIds = [...cachedMetaChunkIds];
        }

        // Filter out any locally permanently-deleted archives that still existed in Firestore
        // (e.g. if iOS closed the app before an in-flight deleteDoc finished) and finish deleting them now!
        const activeTombstones = readDeletedArchiveTombstones();
        const activeBinnedIds = readBinnedArchiveIdSet();
        const zombieIdsToDelete: string[] = [];
        const cleanVaultHistory: DaySnapshot[] = [];
        const cleanVaultRecycleBin: DaySnapshot[] = [];

        const vaultNowMs = Date.now();
        const vaultRefDate = vault.agency?.date || vault.ledgerDate || latestStateRef.current.date || '';
        for (const h of vault.history) {
          if (isSnapshotTombstoned(h, activeTombstones)) {
            zombieIdsToDelete.push(h.id);
            continue;
          }
          if (activeBinnedIds.has(h.id) || isArchiveSnapshotExpired(h, vaultNowMs, vaultRefDate)) {
            addBinnedArchiveId(h.id);
            cleanVaultRecycleBin.push({
              ...h,
              deletedAt: h.deletedAt || new Date(vaultNowMs).toISOString(),
            });
            continue;
          }
          cleanVaultHistory.push(h);
        }
        for (const b of vault.recycleBin) {
          if (isSnapshotTombstoned(b, activeTombstones)) {
            zombieIdsToDelete.push(b.id);
            continue;
          }
          if (!cleanVaultRecycleBin.some((x) => x.id === b.id)) {
            cleanVaultRecycleBin.push(b);
          }
        }
        vault.history = cleanVaultHistory;
        vault.recycleBin = cleanVaultRecycleBin;

        // Seed incremental chunk, archive & private-config tracking maps from Firestore snapshot
        // so opening the app to view never triggers redundant writes.
        adminChunkSigsRef.current = { ...vault.chunkSigs };
        adminChunkIdsRef.current = new Set(vault.chunkIds);
        adminArchiveSigsRef.current = { ...vault.archiveSigs };
        adminArchiveDocIdsRef.current = new Set(vault.archiveDocIds);
        if (vault.privateConfig) {
          lastPrivateConfigSigRef.current = JSON.stringify({
            whatsappNumber: vault.privateConfig.whatsappNumber || '',
            autoArchiveDaily: Boolean(vault.privateConfig.autoArchiveDaily),
            pausedAutoArchiveDate: vault.privateConfig.pausedAutoArchiveDate || '',
            extraNames: vault.privateConfig.extraNames || [],
            limitBillRate:
              typeof vault.privateConfig.limitBillRate === 'number'
                ? vault.privateConfig.limitBillRate
                : 10.3,
            limitBillJoma:
              typeof vault.privateConfig.limitBillJoma === 'number'
                ? vault.privateConfig.limitBillJoma
                : 0,
            limitBillDue:
              typeof vault.privateConfig.limitBillDue === 'number'
                ? vault.privateConfig.limitBillDue
                : 0,
          });
        }
        if (zombieIdsToDelete.length > 0) {
          void deleteAdminArchivesByIdCloud(
            zombieIdsToDelete,
            adminArchiveSigsRef.current,
            adminArchiveDocIdsRef.current,
            agencyId
          )
            .then(() => {
              persistAdminVaultMetaLocal(agencyId, ownerUid);
            })
            .catch(() => {});
        }
        persistAdminVaultMetaLocal(agencyId, ownerUid);

        // Re-read freshest in-memory local state AFTER async cloud fetch so any rows Admin
        // pasted/edited while cloud vault was downloading are NEVER overwritten!
        const liveLocal = latestStateRef.current;
        const liveLocalUpdatedAt = lastSavedAtRef.current;
        const liveLocalFilledCount = countFilled(liveLocal.entries);
        const liveLocalHasWinning = Boolean(
          liveLocal.winningRaw['1PM'].trim() ||
            liveLocal.winningRaw['6PM'].trim() ||
            liveLocal.winningRaw['8PM'].trim()
        );
        const liveLocalHasHistory =
          liveLocal.history.length > 0 || (liveLocal.recycleBin?.length || 0) > 0;
        const liveIsFreshLocalDevice =
          !hasLocalMutatedSinceBootRef.current &&
          (liveLocalUpdatedAt === 0 ||
            (liveLocalFilledCount === 0 && !liveLocalHasWinning && !liveLocalHasHistory));

        const cloudFilledCount = countFilled(vault.entries);
        const cloudHasWinning = Boolean(
          (vault.agency?.winning1PM || '').trim() ||
            (vault.agency?.winning6PM || '').trim() ||
            (vault.agency?.winning8PM || '').trim()
        );
        const cloudHasHistory = vault.history.length > 0 || vault.recycleBin.length > 0;
        const cloudHasAnyData =
          cloudFilledCount > 0 ||
          cloudHasWinning ||
          cloudHasHistory ||
          Boolean(vault.privateConfig?.extraNames?.length);

        // NEVER automatically discard Admin's cloud-loaded entries on date mismatch;
        // NEVER overwrite live edits made after boot or during cloud vault hydration!
        const agencyDateAdvanced = Boolean(
          vault.agency?.date && liveLocal.date && vault.agency.date > liveLocal.date
        );
        const cloudIsStrictlyNewer =
          !hasLocalMutatedSinceBootRef.current &&
          liveLocalUpdatedAt <= localUpdatedAt &&
          vault.ledgerRevisionMs > liveLocalUpdatedAt + 2500 &&
          (cloudFilledCount > 0 || cloudHasWinning || agencyDateAdvanced);

        const unionSnapshots = (primary: DaySnapshot[], secondary: DaySnapshot[]): DaySnapshot[] => {
          const byId = new Map<string, DaySnapshot>();
          for (const s of primary) {
            if (s && s.id) byId.set(s.id, s);
          }
          for (const s of secondary) {
            if (s && s.id && !byId.has(s.id)) byId.set(s.id, s);
          }
          return Array.from(byId.values()).sort((a, b) =>
            String(b.savedAt || '').localeCompare(String(a.savedAt || ''))
          );
        };

        if (liveIsFreshLocalDevice && cloudHasAnyData && !isAdminRestoredViewRef.current) {
          wasFreshLocalBootRef.current = true;
          const agency = vault.agency;
          const priv = vault.privateConfig;
          const restoredDate = agency?.date || vault.ledgerDate || liveLocal.date;
          const restoredWinning = {
            '1PM': agency?.winning1PM ?? liveLocal.winningRaw['1PM'],
            '6PM': agency?.winning6PM ?? liveLocal.winningRaw['6PM'],
            '8PM': agency?.winning8PM ?? liveLocal.winningRaw['8PM'],
          };
          const stripAgentRowsFromVault = (rows: TicketEntryRow[] | undefined) =>
            (rows || []).filter((r) => r && !isRowBlank(r) && !r.id.startsWith('agent::'));
          const restoredEntries: Record<SessionId, TicketEntryRow[]> = {
            '1PM': normalizeRowsKeepOneTrailing(stripAgentRowsFromVault(vault.entries['1PM'])),
            '6PM': normalizeRowsKeepOneTrailing(stripAgentRowsFromVault(vault.entries['6PM'])),
            '8PM': normalizeRowsKeepOneTrailing(stripAgentRowsFromVault(vault.entries['8PM'])),
          };
          const restoredConfig: AgencyConfig = {
            ...liveLocal.config,
            limitThreshold:
              typeof agency?.limitThreshold === 'number' && agency.limitThreshold >= 1
                ? agency.limitThreshold
                : liveLocal.config.limitThreshold,
            sellerLimitThreshold:
              typeof agency?.sellerLimitThreshold === 'number' && agency.sellerLimitThreshold >= 1
                ? agency.sellerLimitThreshold
                : liveLocal.config.sellerLimitThreshold ?? 20,
            excludedPrizeNames: (
              Array.isArray(agency?.excludedPrizeNames) && agency.excludedPrizeNames.length > 0
                ? agency.excludedPrizeNames
                : liveLocal.config.excludedPrizeNames
            ).filter((n) => !isMyChoiceName(n)),
            itemOptions:
              Array.isArray(agency?.itemOptions) && agency.itemOptions.length > 0
                ? agency.itemOptions
                : liveLocal.config.itemOptions,
            whatsappNumber:
              priv && priv.whatsappNumber.trim()
                ? priv.whatsappNumber
                : liveLocal.config.whatsappNumber,
            autoArchiveDaily: priv ? Boolean(priv.autoArchiveDaily) : liveLocal.config.autoArchiveDaily,
            pausedAutoArchiveDate: priv
              ? priv.pausedAutoArchiveDate
              : liveLocal.config.pausedAutoArchiveDate,
            theme: agency?.theme
              ? resolveThemeOption(agency.theme).id
              : liveLocal.config.theme,
            themeVersion: 4,
          };
          const restoredExtraNames =
            priv && priv.extraNames.length > 0 ? priv.extraNames : liveLocal.extraNames;
          const restoredHistory = unionSnapshots(vault.history, liveLocal.history);
          const restoredRecycleBin = unionSnapshots(vault.recycleBin, liveLocal.recycleBin || []);

          // Pre-seed agency & private signatures so restoring doesn't bounce redundant writes
          // (use remote agency's raw excludedPrizeNames so legacy MY CHOICE gets cleaned in Firestore once)
          lastAgencySigRef.current = JSON.stringify({
            date: restoredDate,
            limitThreshold: restoredConfig.limitThreshold,
            sellerLimitThreshold: restoredConfig.sellerLimitThreshold ?? 20,
            excludedPrizeNames: Array.isArray(agency?.excludedPrizeNames)
              ? agency.excludedPrizeNames
              : restoredConfig.excludedPrizeNames,
            itemOptions: restoredConfig.itemOptions,
            winning1PM: restoredWinning['1PM'],
            winning6PM: restoredWinning['6PM'],
            winning8PM: restoredWinning['8PM'],
            theme: resolveThemeOption(restoredConfig.theme).id,
          });
          const restoredLimitBill: LimitBillState = {
            rate:
              typeof priv?.limitBillRate === 'number'
                ? round2(priv.limitBillRate)
                : liveLocal.limitBill?.rate ?? 10.3,
            joma:
              typeof priv?.limitBillJoma === 'number'
                ? round2(priv.limitBillJoma)
                : liveLocal.limitBill?.joma ?? 0,
            due:
              typeof priv?.limitBillDue === 'number'
                ? round2(priv.limitBillDue)
                : liveLocal.limitBill?.due ?? 0,
          };
          lastPrivateConfigSigRef.current = JSON.stringify({
            whatsappNumber: restoredConfig.whatsappNumber,
            autoArchiveDaily: restoredConfig.autoArchiveDaily,
            pausedAutoArchiveDate: restoredConfig.pausedAutoArchiveDate || '',
            extraNames: restoredExtraNames,
            limitBillRate: restoredLimitBill.rate,
            limitBillJoma: restoredLimitBill.joma,
            limitBillDue: restoredLimitBill.due,
          });

          const nextRestored: AppState = {
            ...liveLocal,
            date: restoredDate,
            config: restoredConfig,
            extraNames: restoredExtraNames,
            entries: restoredEntries,
            winningRaw: restoredWinning,
            limitBill: restoredLimitBill,
            history: restoredHistory,
            recycleBin: restoredRecycleBin,
          };
          const ts = Math.max(Date.now(), vault.ledgerRevisionMs, vault.agencyUpdatedAtMs);
          latestStateRef.current = nextRestored;
          lastSavedAtRef.current = ts;
          writeLocalStorageSafe(nextRestored, ts);
          void writeIndexedDbEnvelope(nextRestored, ts);
          setRawState(nextRestored);
          AppSounds.success();
          showToast('Cloud Backup Restored — Sab Admin Data Wapas Aa Gaya!');
        } else if (cloudIsStrictlyNewer && !isAdminRestoredViewRef.current) {
          const agency = vault.agency;
          const priv = vault.privateConfig;
          const mergedDate = agency?.date || vault.ledgerDate || liveLocal.date;
          const mergedWinning = {
            '1PM': agency?.winning1PM ?? liveLocal.winningRaw['1PM'],
            '6PM': agency?.winning6PM ?? liveLocal.winningRaw['6PM'],
            '8PM': agency?.winning8PM ?? liveLocal.winningRaw['8PM'],
          };
          const mergeCloudWithLocalProtected = (sid: SessionId): TicketEntryRow[] => {
            const cloudRows = (vault.entries[sid] || []).filter(
              (r) => r && !isRowBlank(r) && !r.id.startsWith('agent::')
            );
            // If another Admin device already closed yesterday and rolled agency.date forward,
            // NEVER carry yesterday's local rows (including old agent::/seller:: rows) onto mergedDate!
            if (agencyDateAdvanced) {
              return normalizeRowsKeepOneTrailing(cloudRows);
            }
            const seenIds = new Set(cloudRows.map((r) => r.id));
            // Same date: NEVER lose local Seller, Sub-Seller, or unsaved Admin rows during cloud sync
            const localProtected = (liveLocal.entries[sid] || []).filter(
              (r) => r && !isRowBlank(r) && !seenIds.has(r.id)
            );
            return normalizeRowsKeepOneTrailing([...cloudRows, ...localProtected]);
          };
          const mergedEntries: Record<SessionId, TicketEntryRow[]> = {
            '1PM': mergeCloudWithLocalProtected('1PM'),
            '6PM': mergeCloudWithLocalProtected('6PM'),
            '8PM': mergeCloudWithLocalProtected('8PM'),
          };
          const mergedConfig: AgencyConfig = {
            ...liveLocal.config,
            limitThreshold:
              typeof agency?.limitThreshold === 'number' && agency.limitThreshold >= 1
                ? agency.limitThreshold
                : liveLocal.config.limitThreshold,
            sellerLimitThreshold:
              typeof agency?.sellerLimitThreshold === 'number' && agency.sellerLimitThreshold >= 1
                ? agency.sellerLimitThreshold
                : liveLocal.config.sellerLimitThreshold ?? 20,
            excludedPrizeNames: (
              Array.isArray(agency?.excludedPrizeNames) && agency.excludedPrizeNames.length > 0
                ? agency.excludedPrizeNames
                : liveLocal.config.excludedPrizeNames
            ).filter((n) => !isMyChoiceName(n)),
            itemOptions:
              Array.isArray(agency?.itemOptions) && agency.itemOptions.length > 0
                ? agency.itemOptions
                : liveLocal.config.itemOptions,
            whatsappNumber:
              priv && priv.whatsappNumber.trim()
                ? priv.whatsappNumber
                : liveLocal.config.whatsappNumber,
            theme: agency?.theme
              ? resolveThemeOption(agency.theme).id
              : liveLocal.config.theme,
            themeVersion: 4,
          };
          const mergedExtraNames =
            priv && priv.extraNames.length > 0
              ? Array.from(new Set([...liveLocal.extraNames, ...priv.extraNames]))
              : liveLocal.extraNames;
          const mergedHistory = unionSnapshots(vault.history, liveLocal.history);
          const mergedRecycleBin = unionSnapshots(vault.recycleBin, liveLocal.recycleBin || []);

          lastAgencySigRef.current = JSON.stringify({
            date: mergedDate,
            limitThreshold: mergedConfig.limitThreshold,
            sellerLimitThreshold: mergedConfig.sellerLimitThreshold ?? 20,
            excludedPrizeNames: Array.isArray(agency?.excludedPrizeNames)
              ? agency.excludedPrizeNames
              : mergedConfig.excludedPrizeNames,
            itemOptions: mergedConfig.itemOptions,
            winning1PM: mergedWinning['1PM'],
            winning6PM: mergedWinning['6PM'],
            winning8PM: mergedWinning['8PM'],
            theme: resolveThemeOption(mergedConfig.theme).id,
          });

          const mergedLimitBill: LimitBillState = {
            rate:
              typeof priv?.limitBillRate === 'number'
                ? round2(priv.limitBillRate)
                : liveLocal.limitBill?.rate ?? 10.3,
            joma:
              typeof priv?.limitBillJoma === 'number'
                ? round2(priv.limitBillJoma)
                : liveLocal.limitBill?.joma ?? 0,
            due:
              typeof priv?.limitBillDue === 'number'
                ? round2(priv.limitBillDue)
                : liveLocal.limitBill?.due ?? 0,
          };

          const nextMerged: AppState = {
            ...liveLocal,
            date: mergedDate,
            config: mergedConfig,
            extraNames: mergedExtraNames,
            entries: mergedEntries,
            winningRaw: mergedWinning,
            limitBill: mergedLimitBill,
            history: mergedHistory,
            recycleBin: mergedRecycleBin,
          };
          const ts = Math.max(Date.now(), vault.ledgerRevisionMs);
          latestStateRef.current = nextMerged;
          lastSavedAtRef.current = ts;
          writeLocalStorageSafe(nextMerged, ts);
          void writeIndexedDbEnvelope(nextMerged, ts);
          setRawState(nextMerged);
          showToast('Latest Admin Data Synced from Cloud');
        } else {
          // Local has current/newer data: safely union-merge any cloud archives missing locally
          // (never resurrecting tombstoned or locally-binned records!)
          const localBin = liveLocal.recycleBin || [];
          const missingHistory = vault.history.filter(
            (ch) =>
              !liveLocal.history.some((lh) => lh.id === ch.id) &&
              !localBin.some((lb) => lb.id === ch.id) &&
              !activeBinnedIds.has(ch.id) &&
              !isSnapshotTombstoned(ch, activeTombstones)
          );
          const missingBin = vault.recycleBin.filter(
            (cb) =>
              !localBin.some((lb) => lb.id === cb.id) &&
              !local.history.some((lh) => lh.id === cb.id) &&
              !isSnapshotTombstoned(cb, activeTombstones)
          );
          const missingExtra = (vault.privateConfig?.extraNames || []).filter(
            (n) => !liveLocal.extraNames.some((ln) => ln.toUpperCase() === n.toUpperCase())
          );

          if (missingHistory.length > 0 || missingBin.length > 0 || missingExtra.length > 0) {
            setState((prev) => ({
              ...prev,
              extraNames:
                missingExtra.length > 0
                  ? Array.from(new Set([...prev.extraNames, ...missingExtra]))
                  : prev.extraNames,
              history:
                missingHistory.length > 0
                  ? unionSnapshots(prev.history, missingHistory)
                  : prev.history,
              recycleBin:
                missingBin.length > 0
                  ? unionSnapshots(prev.recycleBin || [], missingBin)
                  : prev.recycleBin,
            }));
          }
        }

        if (!cancelled) {
          vaultHydratedKeyRef.current = sessionVaultKey;
          setAdminVaultHydrated(true);
        }
      } catch (err) {
        if (!cancelled) {
          setCloudError(err instanceof Error ? err.message : 'Admin cloud vault load error');
        }
      }
    };

    void hydrateAdminVault();

    return () => {
      cancelled = true;
    };
  }, [cloudSession, authUser, hasCloudAgency, localIdbReady, vaultRetryNonce, persistAdminVaultMetaLocal, setState, showToast]);

  // Admin -> Cloud Sync: Date, Limit Threshold, Item Options & Official Winning Numbers
  // Strictly gated on adminVaultHydrated and paused while Admin is viewing a locally restored Archive date.
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !cloudAgency ||
      !adminVaultHydrated ||
      isAdminRestoredView
    ) {
      return;
    }
    const resolvedTheme = resolveThemeOption(state.config.theme).id;
    const sigPayload = {
      date: state.date,
      limitThreshold: state.config.limitThreshold,
      sellerLimitThreshold: state.config.sellerLimitThreshold ?? 20,
      excludedPrizeNames: state.config.excludedPrizeNames,
      itemOptions: state.config.itemOptions,
      winning1PM: state.winningRaw['1PM'],
      winning6PM: state.winningRaw['6PM'],
      winning8PM: state.winningRaw['8PM'],
      theme: resolvedTheme,
    };
    const sig = JSON.stringify(sigPayload);
    const remoteAgencySig = JSON.stringify({
      date: cloudAgency.date || '',
      limitThreshold: cloudAgency.limitThreshold,
      sellerLimitThreshold: cloudAgency.sellerLimitThreshold ?? 20,
      excludedPrizeNames: cloudAgency.excludedPrizeNames || [],
      itemOptions: cloudAgency.itemOptions || [],
      winning1PM: cloudAgency.winning1PM || '',
      winning6PM: cloudAgency.winning6PM || '',
      winning8PM: cloudAgency.winning8PM || '',
      theme: resolveThemeOption(cloudAgency.theme).id,
    });
    // Zero writes on view/reload when Firestore agency doc already matches local state
    if (sig === remoteAgencySig) {
      lastAgencySigRef.current = sig;
      return;
    }
    const agencyDateDrifted = Boolean(cloudAgency.date && state.date && cloudAgency.date !== state.date);
    const agencyThemeDrifted = !cloudAgency.theme || cloudAgency.theme !== resolvedTheme;
    const agencyExcludedDrifted = (cloudAgency.excludedPrizeNames || []).some((n) => isMyChoiceName(n));
    if (sig === lastAgencySigRef.current && !agencyDateDrifted && !agencyThemeDrifted && !agencyExcludedDrifted) return;

    const timer = window.setTimeout(() => {
      if (
        isAdminRestoredViewRef.current ||
        !adminVaultHydratedRef.current ||
        dayCloseSyncingRef.current ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      const snapshotState = latestStateRef.current;
      const syncedTheme = resolveThemeOption(snapshotState.config.theme).id;
      const syncAgencyId = cloudSession.agencyId;
      const syncOwnerUid = cloudSession.ownerUid;
      void syncAdminAgencyState(snapshotState)
        .then(() => {
          lastAgencySigRef.current = sig;
          persistAdminVaultMetaLocal(syncAgencyId, syncOwnerUid);
          setCloudAgency((prev) =>
            prev
              ? {
                  ...prev,
                  date: snapshotState.date,
                  limitThreshold: snapshotState.config.limitThreshold,
                  sellerLimitThreshold: snapshotState.config.sellerLimitThreshold ?? 20,
                  excludedPrizeNames: snapshotState.config.excludedPrizeNames,
                  itemOptions: snapshotState.config.itemOptions,
                  winning1PM: snapshotState.winningRaw['1PM'],
                  winning6PM: snapshotState.winningRaw['6PM'],
                  winning8PM: snapshotState.winningRaw['8PM'],
                  theme: syncedTheme,
                }
              : prev
          );
        })
        .catch((err) => {
          if (!isFirestoreQuotaExceededError(err)) {
            lastAgencySigRef.current = '';
          }
          setCloudError(err instanceof Error ? err.message : 'Agency sync error');
        });
    }, 2500);

    return () => window.clearTimeout(timer);
  }, [
    cloudSession,
    cloudAgency,
    adminVaultHydrated,
    isAdminRestoredView,
    state.date,
    state.config.limitThreshold,
    state.config.sellerLimitThreshold,
    state.config.excludedPrizeNames,
    state.config.itemOptions,
    state.config.theme,
    state.winningRaw,
    persistAdminVaultMetaLocal,
  ]);

  // Admin -> Cloud Vault Sync: Private Settings (WhatsApp Dispatch Number & Extra Seller Names)
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !cloudAgency ||
      !adminVaultHydrated ||
      isAdminRestoredView
    ) {
      return;
    }
    const sig = JSON.stringify({
      whatsappNumber: state.config.whatsappNumber,
      autoArchiveDaily: state.config.autoArchiveDaily,
      pausedAutoArchiveDate: state.config.pausedAutoArchiveDate || '',
      extraNames: state.extraNames,
      limitBillRate: state.limitBill?.rate ?? 10.3,
      limitBillJoma: state.limitBill?.joma ?? 0,
      limitBillDue: state.limitBill?.due ?? 0,
    });
    if (sig === lastPrivateConfigSigRef.current) return;

    const timer = window.setTimeout(() => {
      if (
        isAdminRestoredViewRef.current ||
        !adminVaultHydratedRef.current ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      lastPrivateConfigSigRef.current = sig;
      void syncAdminPrivateConfigCloud(
        cloudSession.ownerUid,
        latestStateRef.current,
        cloudSession.agencyId
      )
        .then(() => {
          persistAdminVaultMetaLocal(cloudSession.agencyId, cloudSession.ownerUid);
        })
        .catch(() => {});
    }, 1000);

    return () => window.clearTimeout(timer);
  }, [
    cloudSession,
    cloudAgency,
    adminVaultHydrated,
    isAdminRestoredView,
    state.config.whatsappNumber,
    state.config.autoArchiveDaily,
    state.config.pausedAutoArchiveDate,
    state.extraNames,
    state.limitBill?.rate,
    state.limitBill?.joma,
    state.limitBill?.due,
    persistAdminVaultMetaLocal,
  ]);

  // Admin -> Cloud Vault Sync: Admin-owned 1PM, 6PM & 8PM Ledger Backup (Chunked, Incremental)
  // Skips seller:: and sub:: rows (already stored in /sheets/{partyId}) and batches Admin edits
  // with generous quiet windows (60s-120s, immediate flush on pagehide) to cut Firebase writes by ~75%!
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudAgency ||
      !adminVaultHydrated ||
      isAdminRestoredView
    ) {
      return;
    }
    const adminUid = authUser.uid;
    const ownerUid = cloudSession.ownerUid;
    const agencyId = cloudSession.agencyId;
    const adminUids = cloudAgency.adminUids;

    const filterAdminVaultEntries = (
      rawEntries: Record<SessionId, TicketEntryRow[]>
    ): Record<SessionId, TicketEntryRow[]> => {
      const keepOwn = (rows: TicketEntryRow[]) =>
        (rows || []).filter((r) => {
          if (!r || isRowBlank(r)) return false;
          if (
            r.id.startsWith('seller::') ||
            r.id.startsWith('sub::') ||
            r.id.startsWith('agent::')
          ) {
            return false;
          }
          return true;
        });
      return {
        '1PM': keepOwn(rawEntries['1PM']),
        '6PM': keepOwn(rawEntries['6PM']),
        '8PM': keepOwn(rawEntries['8PM']),
      };
    };

    const previewFiltered = filterAdminVaultEntries(state.entries);
    const ownSig = `${state.date}::${serializeFullSheetCanonical(
      previewFiltered['1PM'],
      previewFiltered['6PM'],
      previewFiltered['8PM']
    )}`;
    // Skip scheduling timer or attaching visibility listeners when Admin's own rows didn't change
    if (ownSig === lastOwnLedgerSyncSigRef.current) {
      return;
    }
    const debounceMs = 2500;

    let pendingTimer: number | null = null;
    const runLedgerChunkSync = () => {
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      if (
        inFlightLedgerChunkSyncRef.current ||
        isAdminRestoredViewRef.current ||
        !adminVaultHydratedRef.current ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      const curr = latestStateRef.current;
      const revMs = Math.max(Date.now(), lastSavedAtRef.current);
      const filtered = filterAdminVaultEntries(curr.entries);
      const runOwnSig = `${curr.date}::${serializeFullSheetCanonical(
        filtered['1PM'],
        filtered['6PM'],
        filtered['8PM']
      )}`;
      if (runOwnSig === lastOwnLedgerSyncSigRef.current) return;
      inFlightLedgerChunkSyncRef.current = true;
      lastOwnLedgerFlushAtRef.current = Date.now();
      void syncAdminLedgerChunksCloud(
        adminUid,
        ownerUid,
        adminUids,
        curr.date,
        filtered,
        revMs,
        adminChunkSigsRef.current,
        adminChunkIdsRef.current,
        agencyId
      )
        .then(() => {
          lastOwnLedgerSyncSigRef.current = runOwnSig;
          persistAdminVaultMetaLocal(agencyId, ownerUid);
        })
        .catch(() => {})
        .finally(() => {
          inFlightLedgerChunkSyncRef.current = false;
        });
    };

    pendingTimer = window.setTimeout(runLedgerChunkSync, debounceMs);

    const handleVisibility = () => {
      if (
        document.visibilityState === 'hidden' &&
        pendingTimer !== null &&
        Date.now() - lastOwnLedgerFlushAtRef.current >= 1000
      ) {
        runLedgerChunkSync();
      }
    };
    const handlePageHide = () => {
      if (pendingTimer !== null) {
        runLedgerChunkSync();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [
    cloudSession,
    authUser,
    cloudAgency,
    adminVaultHydrated,
    isAdminRestoredView,
    state.entries,
    state.date,
    persistAdminVaultMetaLocal,
  ]);

  // Admin -> Cloud Vault Sync: All Archive History & Recycle Bin Snapshots
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !cloudAgency ||
      !adminVaultHydrated ||
      isAdminRestoredView
    ) {
      return;
    }
    const ownerUid = cloudSession.ownerUid;
    const agencyId = cloudSession.agencyId;
    const adminUids = cloudAgency.adminUids;

    const timer = window.setTimeout(() => {
      if (
        isAdminRestoredViewRef.current ||
        !adminVaultHydratedRef.current ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      const curr = latestStateRef.current;
      void syncAdminArchivesCloud(
        ownerUid,
        adminUids,
        curr.history,
        curr.recycleBin || [],
        adminArchiveSigsRef.current,
        adminArchiveDocIdsRef.current,
        agencyId,
        false,
        curr.date
      )
        .then(() => {
          persistAdminVaultMetaLocal(agencyId, ownerUid);
        })
        .catch(() => {});
    }, 6000);

    return () => window.clearTimeout(timer);
  }, [
    cloudSession,
    cloudAgency,
    adminVaultHydrated,
    isAdminRestoredView,
    state.history,
    state.recycleBin,
    persistAdminVaultMetaLocal,
  ]);

  // Automatic 7-day Daily Archive -> Recycle Bin move (runs on boot, date/history change & hourly while open)
  useEffect(() => {
    if (!localIdbReady) return;

    const pruneExpiredArchives = () => {
      if (isAdminRestoredViewRef.current) return;
      const nowMs = Date.now();
      const curr = latestStateRef.current;
      const refDate = curr.date || getTodayIsoDate();
      const expiredFromHistory = curr.history.filter((s) =>
        isArchiveSnapshotExpired(s, nowMs, refDate)
      );
      if (expiredFromHistory.length > 0) {
        const deletedIso = new Date(nowMs).toISOString();
        const expiredIdSet = new Set(expiredFromHistory.map((s) => s.id));
        expiredFromHistory.forEach((s) => addBinnedArchiveId(s.id));
        const movedSnaps: DaySnapshot[] = expiredFromHistory.map((s) => ({
          ...s,
          deletedAt: s.deletedAt || deletedIso,
        }));
        const nextHistory = curr.history.filter((s) => !expiredIdSet.has(s.id));
        const existingBin = Array.isArray(curr.recycleBin) ? curr.recycleBin : [];
        const nextRecycleBin = [
          ...movedSnaps,
          ...existingBin.filter((b) => !expiredIdSet.has(b.id)),
        ].slice(0, 120);
        const nextState: AppState = {
          ...curr,
          history: nextHistory,
          recycleBin: nextRecycleBin,
        };
        const ts = Math.max(Date.now(), lastSavedAtRef.current + 1);
        latestStateRef.current = nextState;
        lastSavedAtRef.current = ts;
        setRawState(nextState);
        flushPersistNow();
        // Zero-Write Auto-Recycle: 7-day expiration is applied deterministically by date on every
        // device & cloud load, so no heavy Firestore archive rewrites are needed here.
      }

      // Zero-Read Party Archive Expiration: expired (>previous day) partyArchives are already
      // filtered out client-side at 0 Firestore reads, and Admin has manual Remove IDs when needed.
    };

    pruneExpiredArchives();
    const interval = window.setInterval(pruneExpiredArchives, 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [
    localIdbReady,
    adminVaultHydrated,
    cloudSession,
    state.date,
    state.history.length,
    persistAdminVaultMetaLocal,
    setState,
  ]);

  // Admin -> Cloud Sync: Instant parallel batch sync for ALL Master, Direct Seller & Sub-Seller IDs
  const syncAllSellersToCloud = useCallback(
    async (isManual = false) => {
      if (
        cloudSession.kind !== 'admin' ||
        !authUser ||
        !cloudAgencyRef.current ||
        isAdminRestoredViewRef.current
      ) {
        return;
      }
      if (isManual) {
        clearFirestoreQuotaCooldown();
        setCloudBusy(true);
      } else if (isFirestoreQuotaCooldownActive()) {
        return;
      }
      setCloudError('');
      const syncStartedAt = Date.now();
      try {
        const agencyDoc = cloudAgencyRef.current;
        const currState = latestStateRef.current;
        const syncedSellersSnapshot = currState.sellers;
        const directParties = cloudPartiesRef.current.filter((p) => !p.parentMasterId);
        const directById = new Map<string, CloudPartyDoc>();
        const directByName = new Map<string, CloudPartyDoc>();
        for (const p of directParties) {
          directById.set(p.partyId, p);
          const up = p.name.trim().toUpperCase();
          if (up && !directByName.has(up)) directByName.set(up, p);
        }

        const privByPartyId = new Map<string, CloudPartyPrivateDoc>();
        const usedLoginIds = new Set<string>();
        for (const pr of cloudPrivatesRef.current) {
          privByPartyId.set(pr.partyId, pr);
          const lid = (pr.loginId || '').trim().toUpperCase();
          if (lid) usedLoginIds.add(lid);
        }

        // Only scan entries ONCE if there is at least 1 brand-new seller (or manual force sheet flush)
        const newPartyNameToId = new Map<string, string>();
        for (const seller of currState.sellers) {
          const expectedId = makePartyIdFromSeller(seller);
          const upperName = seller.name.trim().toUpperCase();
          if (!directById.has(expectedId) && !directByName.has(upperName) && upperName) {
            newPartyNameToId.set(upperName, expectedId);
          }
        }

        const initialEntriesByPartyId: Record<string, Record<SessionId, TicketEntryRow[]>> = {};
        const manualSheetGrouped: Record<string, Record<SessionId, TicketEntryRow[]>> = {};
        const shouldScanEntries = newPartyNameToId.size > 0 || (isManual && directParties.length > 0);

        if (shouldScanEntries) {
          for (const pid of newPartyNameToId.values()) {
            initialEntriesByPartyId[pid] = { '1PM': [], '6PM': [], '8PM': [] };
          }
          if (isManual) {
            for (const p of directParties) {
              manualSheetGrouped[p.partyId] = { '1PM': [], '6PM': [], '8PM': [] };
            }
          }
          for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
            const rows = currState.entries[sid] || [];
            let lastValidName = '';
            for (let i = 0; i < rows.length; i++) {
              const row = rows[i];
              const currName = row.name.trim();
              if (currName !== '') lastValidName = currName;
              if (isRowBlank(row)) continue;
              const resolvedName = currName !== '' ? currName : lastValidName;
              if (!resolvedName) continue;
              const up = resolvedName.toUpperCase();

              const newPid = newPartyNameToId.get(up);
              if (newPid) {
                if (row.id.startsWith('sub::')) continue;
                initialEntriesByPartyId[newPid][sid].push({
                  ...row,
                  id: row.id.startsWith('admin::') ? row.id : `admin::${row.id}`,
                  name: resolvedName,
                });
                continue;
              }
              if (isManual) {
                const party = directByName.get(up);
                if (party) {
                  // Only skip sub:: rows for Master accounts (Master portal rolls up subSheets directly)
                  if (row.id.startsWith('sub::') && party.role === 'master') continue;
                  const sellerPrefix = `seller::${party.partyId}::`;
                  const cloudRowId = row.id.startsWith(sellerPrefix)
                    ? row.id.slice(sellerPrefix.length) || row.id
                    : row.id.startsWith('admin::')
                      ? row.id
                      : `admin::${row.id}`;
                  manualSheetGrouped[party.partyId][sid].push({
                    ...row,
                    id: cloudRowId,
                    name: party.name,
                  });
                }
              }
            }
          }
        }

        const parallelTasks: Promise<unknown>[] = [];

        // 1. Single-batch sync for ALL direct Master/Seller IDs (balances, rates, credentials, new IDs)
        parallelTasks.push(
          syncAllSellerPartiesBatch(
            authUser.uid,
            agencyDoc.ownerUid,
            agencyDoc.adminUids,
            currState.sellers,
            directParties,
            cloudPrivatesRef.current,
            currState.date,
            initialEntriesByPartyId,
            usedLoginIds
          )
        );

        // 2. Parallel credential backfill for any Sub-Sellers (preserving manual Pause state)
        const existingSheetIds = new Set(cloudSheetsRef.current.map((s) => s.partyId));
        for (const subParty of cloudPartiesRef.current) {
          if (!subParty.parentMasterId) continue;
          const subPriv = privByPartyId.get(subParty.partyId);
          if (
            subPriv?.loginId &&
            subPriv?.loginPassword &&
            subParty.accessKey?.startsWith('cred_')
          ) {
            continue;
          }
          const loginId = subPriv?.loginId
            ? normalizeLoginId(subPriv.loginId)
            : generateEasyLoginId(subParty.name, usedLoginIds);
          const loginPassword = subPriv?.loginPassword || generateEasyPassword();
          parallelTasks.push(
            updatePartyLoginCredentials(
              authUser.uid,
              subParty,
              subPriv,
              loginId,
              loginPassword,
              existingSheetIds.has(subParty.partyId),
              false
            )
          );
        }

        // 3. On manual "Sync IDs" tap: Sync Agency Date/Winning/Config + any missing/changed Live Sheets + Sub-Seller Lineage
        // via stateless dbLite REST calls regardless of whether each Master/Sub-Master is logged in or logged out!
        if (isManual) {
          parallelTasks.push(syncAdminAgencyState(currState));

          const sheetByPartyId = new Map(cloudSheetsRef.current.map((s) => [s.partyId, s]));
          const manualArchivedSavedAtByDate = new Map<string, number>();
          for (const h of currState.history || []) {
            if (!h?.date || (currState.date && h.date >= currState.date)) continue;
            const ms = h.savedAt ? Date.parse(h.savedAt) : 0;
            const prevMs = manualArchivedSavedAtByDate.get(h.date) ?? 0;
            manualArchivedSavedAtByDate.set(
              h.date,
              Number.isFinite(ms) && ms > prevMs ? ms : prevMs
            );
          }
          for (const party of directParties) {
            const sliced = manualSheetGrouped[party.partyId] || { '1PM': [], '6PM': [], '8PM': [] };
            const rawClean1 = sanitizeSheetEntriesForCloud(sliced['1PM'], party.name);
            const rawClean6 = sanitizeSheetEntriesForCloud(sliced['6PM'], party.name);
            const rawClean8 = sanitizeSheetEntriesForCloud(sliced['8PM'], party.name);
            const remoteSheet = sheetByPartyId.get(party.partyId);
            const closedAtMs =
              remoteSheet?.date && currState.date && remoteSheet.date < currState.date
                ? manualArchivedSavedAtByDate.get(remoteSheet.date)
                : undefined;
            const remoteUpdatedMs = remoteSheet ? getFirestoreTimestampMs(remoteSheet.updatedAt) : 0;
            const isRemoteClosedArchivedDate = Boolean(
              closedAtMs !== undefined && !(closedAtMs > 0 && remoteUpdatedMs > closedAtMs + 30_000)
            );
            const preserveManualRemoteSellerRows = (
              sid: SessionId,
              localCleaned: TicketEntryRow[],
              remoteRaw: TicketEntryRow[] | undefined
            ): TicketEntryRow[] => {
              if (
                isRemoteClosedArchivedDate ||
                dayCloseSyncingRef.current ||
                dayCloseGuardRef.current?.pendingClearPartyIds.has(party.partyId)
              ) {
                return localCleaned;
              }
              const remSellerRows = sanitizeSheetEntriesForCloud(remoteRaw || [], party.name).filter(
                (r) => !r.id.startsWith('admin::')
              );
              if (remSellerRows.length === 0) return localCleaned;
              const localIds = new Set(localCleaned.map((r) => r.id));
              const preserved: TicketEntryRow[] = [];
              for (const remRow of remSellerRows) {
                if (localIds.has(remRow.id)) continue;
                if (
                  adminExplicitlyDeletedSellerRowsRef.current.has(
                    `${party.partyId}::${sid}::${remRow.id}`
                  )
                ) {
                  continue;
                }
                preserved.push(remRow);
              }
              return preserved.length > 0 ? [...localCleaned, ...preserved] : localCleaned;
            };
            const clean1 = remoteSheet
              ? preserveManualRemoteSellerRows('1PM', rawClean1, remoteSheet.entries1PM)
              : rawClean1;
            const clean6 = remoteSheet
              ? preserveManualRemoteSellerRows('6PM', rawClean6, remoteSheet.entries6PM)
              : rawClean6;
            const clean8 = remoteSheet
              ? preserveManualRemoteSellerRows('8PM', rawClean8, remoteSheet.entries8PM)
              : rawClean8;
            const sig = serializeFullSheetCanonical(clean1, clean6, clean8);
            const rem1 = remoteSheet
              ? sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], party.name)
              : [];
            const rem6 = remoteSheet
              ? sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], party.name)
              : [];
            const rem8 = remoteSheet
              ? sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], party.name)
              : [];
            const remoteSig = remoteSheet ? serializeFullSheetCanonical(rem1, rem6, rem8) : '';
            const changedSessions: SessionId[] = [];
            if (remoteSheet) {
              if (serializeSheetEntriesCanonical(clean1) !== serializeSheetEntriesCanonical(rem1)) {
                changedSessions.push('1PM');
              }
              if (serializeSheetEntriesCanonical(clean6) !== serializeSheetEntriesCanonical(rem6)) {
                changedSessions.push('6PM');
              }
              if (serializeSheetEntriesCanonical(clean8) !== serializeSheetEntriesCanonical(rem8)) {
                changedSessions.push('8PM');
              }
            }
            if (!remoteSheet || remoteSheet.date !== currState.date || changedSessions.length > 0) {
              lastCloudSheetSigRef.current[party.partyId] = sig;
              lastAdminPushSigRef.current[party.partyId] = sig;
              inFlightPartyPushSigRef.current[party.partyId] = sig;
              parallelTasks.push(
                pushAdminSheetRowsForParty(
                  authUser.uid,
                  party,
                  currState.date,
                  clean1,
                  clean6,
                  clean8,
                  Boolean(remoteSheet),
                  remoteSheet ? changedSessions : undefined
                )
                  .catch((err) => {
                    if (remoteSig) {
                      lastCloudSheetSigRef.current[party.partyId] = remoteSig;
                    } else {
                      delete lastCloudSheetSigRef.current[party.partyId];
                    }
                    delete lastAdminPushSigRef.current[party.partyId];
                    throw err;
                  })
                  .finally(() => {
                    if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
                      delete inFlightPartyPushSigRef.current[party.partyId];
                    }
                  })
              );
            } else {
              lastCloudSheetSigRef.current[party.partyId] = sig;
              lastAdminPushSigRef.current[party.partyId] = sig;
            }
          }

          const privateIds = new Set(cloudPrivatesRef.current.map((pr) => pr.partyId));
          const sameArr = (a?: string[], b?: string[]) => {
            const la = a || [];
            const lb = b || [];
            if (la.length !== lb.length) return false;
            for (let i = 0; i < la.length; i++) if (la[i] !== lb[i]) return false;
            return true;
          };
          for (const sub of cloudPartiesRef.current) {
            if (!sub.parentMasterId) continue;
            const lineage = computeFullAncestorChainFromParties(sub, cloudPartiesRef.current);
            const sheet = sheetByPartyId.get(sub.partyId);
            const needsLineage =
              (sub.parentMasterUid || '') !== lineage.parentMasterUid ||
              !sameArr(sub.ancestorMasterIds, lineage.ancestorMasterIds) ||
              !sameArr(sub.ancestorMasterUids, lineage.ancestorMasterUids) ||
              Boolean(
                sheet &&
                  ((sheet.parentMasterUid || '') !== lineage.parentMasterUid ||
                    !sameArr(sheet.ancestorMasterIds, lineage.ancestorMasterIds) ||
                    !sameArr(sheet.ancestorMasterUids, lineage.ancestorMasterUids))
              );
            if (needsLineage) {
              parallelTasks.push(
                syncSubSellerChainLineage(
                  authUser.uid,
                  sub,
                  lineage,
                  privateIds.has(sub.partyId),
                  Boolean(sheet)
                ).catch(() => {})
              );
            }
          }
        }

        const results = await withNetworkTimeout(
          Promise.allSettled(parallelTasks),
          20000,
          'NETWORK_TIMEOUT: Sync IDs me server response slow hai. 1 baar dubara Sync IDs dabayein.'
        );
        const rejectedResults = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected'
        );
        if (rejectedResults.length > 0) {
          const quotaErr = rejectedResults.find((r) => isFirestoreQuotaExceededError(r.reason));
          throw (quotaErr || rejectedResults[0]).reason;
        }

        // Optimistically update cloudPartiesRef with the newly committed Due/Joma/Rate so
        // any concurrent listener/hydration check immediately sees the latest synced balances.
        const syncedByUpper = new Map<string, Seller>();
        const syncedPendingKeys: string[] = [];
        for (const s of syncedSellersSnapshot) {
          const up = s.name.trim().toUpperCase();
          if (up) {
            syncedByUpper.set(up, s);
            syncedPendingKeys.push(up);
          }
          if (s.id) syncedPendingKeys.push(s.id);
        }
        if (syncedByUpper.size > 0 && cloudPartiesRef.current.length > 0) {
          cloudPartiesRef.current = cloudPartiesRef.current.map((p) => {
            if (p.parentMasterId || p.role === 'admin') return p;
            const matched = syncedByUpper.get(p.name.trim().toUpperCase());
            if (!matched) return p;
            return {
              ...p,
              rate: matched.rate,
              due: matched.due,
              joma: matched.joma,
            };
          });
        }
        clearPendingSellerSync(syncedPendingKeys, syncStartedAt);
        sellerSyncRetryCountRef.current = 0;
        if (sellerSyncRetryTimerRef.current !== null) {
          window.clearTimeout(sellerSyncRetryTimerRef.current);
          sellerSyncRetryTimerRef.current = null;
        }

        if (isManual) {
          // Refresh cached partyPrivate credentials once on manual Sync IDs (0 archive scans —
          // Close Day, Restore, and Archive tab's Sync IDs button handle partyArchives directly!).
          void refreshAdminPrivatesRef.current?.(true);
          const totalSyncedIds = Math.max(
            currState.sellers.length,
            cloudPartiesRef.current.filter((p) => p.role !== 'admin').length
          );
          AppSounds.success();
          showToast(
            `All ${totalSyncedIds} Master & Seller IDs synced instantly ✓`
          );
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('NETWORK_TIMEOUT') || msg.toLowerCase().includes('offline')) {
          void recoverFirestoreNetwork();
        }
        setCloudError(formatFirebaseAuthError(err));
        if (!isFirestoreQuotaExceededError(err) && sellerSyncRetryCountRef.current < 3) {
          const delayMs = 2000 * Math.pow(2, sellerSyncRetryCountRef.current);
          sellerSyncRetryCountRef.current += 1;
          if (sellerSyncRetryTimerRef.current !== null) {
            window.clearTimeout(sellerSyncRetryTimerRef.current);
          }
          sellerSyncRetryTimerRef.current = window.setTimeout(() => {
            sellerSyncRetryTimerRef.current = null;
            if (!isAdminRestoredViewRef.current && Object.keys(readPendingSellerSyncMap()).length > 0) {
              void syncAllSellersToCloud(false);
            }
          }, delayMs);
        }
        return false;
      } finally {
        if (isManual) {
          setCloudBusy(false);
        }
      }
    },
    [cloudSession, authUser, showToast]
  );

  // Cloud -> Local Hydration: restore direct sellers & carry-forward balances already saved in Firestore
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      cloudParties.length === 0
    ) {
      return;
    }

    const isFreshBoot = wasFreshLocalBootRef.current;
    const directParties = cloudParties.filter((p) => p.role !== 'admin' && !p.parentMasterId);
    if (directParties.length === 0) return;

    const remoteAgency = cloudAgencyRef.current;
    const localSavedAt = lastSavedAtRef.current;
    const remoteDateAdvanced = Boolean(
      remoteAgency?.date && remoteAgency.date > latestStateRef.current.date
    );
    const pendingSyncMap = readPendingSellerSyncMap();

    setState((prev) => {
      const privByPartyId = new Map<string, CloudPartyPrivateDoc>();
      for (const pr of cloudPrivates) {
        privByPartyId.set(pr.partyId, pr);
      }

      let changed = false;
      const nextSellers: Seller[] = prev.sellers.map((s) => {
        const up = s.name.trim().toUpperCase();
        // NEVER overwrite a seller that has unsynced local Joma/Due/Rate edits waiting to push to cloud
        const hasPendingLocalEdit = Boolean(
          (s.id && pendingSyncMap[s.id.trim().toUpperCase()]) || (up && pendingSyncMap[up])
        );
        if (hasPendingLocalEdit) return s;

        const match =
          directParties.find((p) => p.partyId === s.id) ||
          directParties.find((p) => p.name.trim().toUpperCase() === up);
        if (!match) return s;

        // Ignore party.updatedAt bumps caused purely by a seller opening their app (recordPartyAppOpen
        // sets lastOpenedAt == updatedAt == request.time). Never use agency.updatedAt (which changes
        // on winning numbers/limits/theme) to overwrite local seller Joma/Due balances!
        const partyUpdatedAtMs = getFirestoreTimestampMs(
          (match as CloudPartyDoc & { updatedAt?: unknown }).updatedAt
        );
        const partyLastOpenedAtMs = getFirestoreTimestampMs(match.lastOpenedAt);
        const partyLastClosedAtMs = getFirestoreTimestampMs(match.lastClosedAt);
        const wasPresenceOnlyUpdate =
          (partyLastOpenedAtMs > 0 && Math.abs(partyUpdatedAtMs - partyLastOpenedAtMs) < 3000) ||
          (partyLastClosedAtMs > 0 && Math.abs(partyUpdatedAtMs - partyLastClosedAtMs) < 3000);
        const partyHasNewerBalanceEdit =
          !wasPresenceOnlyUpdate && partyUpdatedAtMs > localSavedAt + 3000;

        const canHydrateThisSeller =
          isFreshBoot ||
          remoteDateAdvanced ||
          (!hasLocalSellerMutationRef.current && partyHasNewerBalanceEdit);
        if (!canHydrateThisSeller) return s;

        const priv = privByPartyId.get(match.partyId);
        const nextRate = Number.isFinite(match.rate) ? match.rate : s.rate;
        const nextDue = Number.isFinite(match.due) ? match.due : s.due;
        const nextJoma = Number.isFinite(match.joma) ? match.joma : s.joma;
        const nextMobile = priv?.mobile ?? s.mobile;
        if (
          nextRate === s.rate &&
          nextDue === s.due &&
          nextJoma === s.joma &&
          nextMobile === s.mobile
        ) {
          return s;
        }
        changed = true;
        return {
          ...s,
          rate: nextRate,
          due: nextDue,
          joma: nextJoma,
          mobile: nextMobile,
        };
      });

      const existingIds = new Set(nextSellers.map((s) => s.id));
      const existingNames = new Set(nextSellers.map((s) => s.name.trim().toUpperCase()));
      const restoredFromCloud: Seller[] = [];

      const nowSellerHydrateMs = Date.now();
      for (const party of directParties) {
        const upperName = party.name.trim().toUpperCase();
        if (!upperName) continue;
        if (existingIds.has(party.partyId) || existingNames.has(upperName)) continue;
        const delByIdTs = adminDeletedSellerKeysRef.current.get(party.partyId);
        const delByNameTs = adminDeletedSellerKeysRef.current.get(upperName);
        if (
          (delByIdTs !== undefined && nowSellerHydrateMs - delByIdTs < 120_000) ||
          (delByNameTs !== undefined && nowSellerHydrateMs - delByNameTs < 120_000)
        ) {
          continue;
        }
        const priv = privByPartyId.get(party.partyId);
        restoredFromCloud.push({
          id: party.partyId,
          name: upperName,
          mobile: priv?.mobile || '',
          rate: Number.isFinite(party.rate) ? party.rate : 10,
          due: Number.isFinite(party.due) ? party.due : 0,
          joma: Number.isFinite(party.joma) ? party.joma : 0,
        });
      }

      if (isFreshBoot) {
        wasFreshLocalBootRef.current = false;
      }

      if (!changed && restoredFromCloud.length === 0) return prev;
      return {
        ...prev,
        sellers: [...nextSellers, ...restoredFromCloud],
      };
    });
  }, [
    cloudSession,
    cloudHydrated,
    adminVaultHydrated,
    isAdminRestoredView,
    cloudParties,
    cloudPrivates,
    setState,
  ]);

  // Automatic Previous-Archive Carry-Forward Recovery:
  // If current live date (e.g. 04/12) has all sellers at 0 Due & 0 Joma while the immediately
  // preceding archived date (e.g. 03/12) has non-zero closing totals, automatically carry forward
  // +Total -> DUE & -Total -> JOMA onto current date and sync to Firestore parties.
  const prevArchiveCarryInFlightRef = useRef<string>('');
  useEffect(() => {
    if (isAdminRestoredView || dayCloseSyncingRef.current || !localIdbReady) return;
    if (cloudSession.kind === 'seller') return;
    if (cloudSession.kind === 'admin' && (!cloudHydrated || !adminVaultHydrated)) return;

    const curr = latestStateRef.current;
    if (!curr.date || curr.sellers.length === 0 || curr.history.length === 0) return;

    const visibleCurrSellers = curr.sellers;
    if (visibleCurrSellers.length === 0) return;

    const allZeroBalances = visibleCurrSellers.every(
      (s) => Math.abs(Number(s.due) || 0) < 0.001 && Math.abs(Number(s.joma) || 0) < 0.001
    );
    if (!allZeroBalances) return;

    // Pick the immediately preceding archived snapshot (strictly before curr.date)
    const priorSnapshots = curr.history
      .filter((h) => h && h.date && h.date < curr.date)
      .sort((a, b) => {
        const byDate = b.date.localeCompare(a.date);
        if (byDate !== 0) return byDate;
        return String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
      });
    const prevSnap = priorSnapshots[0];
    if (!prevSnap) return;

    const carryKey = `${curr.date}::${prevSnap.id}::${prevSnap.savedAt || ''}`;
    if (prevArchiveCarryInFlightRef.current === carryKey) return;
    const RECOVERY_GUARD_KEY = 'kk-prev-archive-carry-recovered:v1';
    try {
      if (window.localStorage.getItem(RECOVERY_GUARD_KEY) === carryKey) {
        return;
      }
    } catch {
      // Ignore storage errors
    }

    // Build closing totals from previous archive's sellerSummaries (falling back to exact computation)
    const closingTotalsByUpper = new Map<string, number>();
    const summaries = Array.isArray(prevSnap.sellerSummaries) ? prevSnap.sellerSummaries : [];
    if (summaries.length > 0) {
      for (const sum of summaries) {
        const up = String(sum.name || '').trim().toUpperCase();
        if (up && Number.isFinite(sum.total)) {
          closingTotalsByUpper.set(up, round2(sum.total));
        }
      }
    } else if (Array.isArray(prevSnap.sellers) && prevSnap.sellers.length > 0) {
      const snapComps: Record<SessionId, SessionComputation> = {
        '1PM': processSessionRows(prevSnap.entries?.['1PM'] || [], '1PM', curr.config),
        '6PM': processSessionRows(prevSnap.entries?.['6PM'] || [], '6PM', curr.config),
        '8PM': processSessionRows(prevSnap.entries?.['8PM'] || [], '8PM', curr.config),
      };
      const snapWin = parseWinningNumbers(
        prevSnap.winningRaw || { '1PM': '', '6PM': '', '8PM': '' }
      );
      const snapPrizes = generatePrizeAndLimitData(snapComps, snapWin, curr.config);
      const snapVisible = prevSnap.sellers;
      const snapBills = computeSellerBills(snapVisible, snapComps, snapPrizes.prizeList, prevSnap.date);
      for (const b of snapBills) {
        const up = String(b.name || '').trim().toUpperCase();
        if (up) closingTotalsByUpper.set(up, round2(b.total));
      }
    }

    const hasCarryData = visibleCurrSellers.some((s) => {
      const up = s.name.trim().toUpperCase();
      return Math.abs(closingTotalsByUpper.get(up) || 0) >= 0.001;
    });
    if (!hasCarryData) return;

    prevArchiveCarryInFlightRef.current = carryKey;
    try {
      window.localStorage.setItem(RECOVERY_GUARD_KEY, carryKey);
    } catch {
      // Ignore storage errors
    }

    const carriedSellers: Seller[] = curr.sellers.map((s) => {
      const up = s.name.trim().toUpperCase();
      if (!closingTotalsByUpper.has(up)) return s;
      const net = round2(closingTotalsByUpper.get(up) || 0);
      return {
        ...s,
        due: net > 0 ? net : 0,
        joma: net < 0 ? round2(Math.abs(net)) : 0,
      };
    });

    hasLocalSellerMutationRef.current = true;
    applyImmediateState(
      {
        ...curr,
        sellers: carriedSellers,
      },
      true
    );

    if (cloudSession.kind === 'admin' && authUser && cloudAgencyRef.current) {
      const agencyDoc = cloudAgencyRef.current;
      const directParties = cloudPartiesRef.current.filter(
        (p) => !p.parentMasterId && p.role !== 'admin'
      );
      const usedLoginIds = new Set<string>();
      for (const pr of cloudPrivatesRef.current) {
        const lid = (pr.loginId || '').trim().toUpperCase();
        if (lid) usedLoginIds.add(lid);
      }
      const carriedByUpper = new Map<string, Seller>();
      for (const cs of carriedSellers) {
        carriedByUpper.set(cs.name.trim().toUpperCase(), cs);
      }
      const optimisticParties = cloudPartiesRef.current.map((p) => {
        if (p.parentMasterId || p.role === 'admin') return p;
        const matched = carriedByUpper.get(p.name.trim().toUpperCase());
        if (!matched) return p;
        return { ...p, due: matched.due, joma: matched.joma };
      });
      cloudPartiesRef.current = optimisticParties;
      setCloudParties(optimisticParties);

      for (const cs of carriedSellers) {
        const matchedParty = directParties.find(
          (p) => p.name.trim().toUpperCase() === cs.name.trim().toUpperCase()
        );
        void relayPushAdminPartyBalance({
          agencyId: AGENCY_ID,
          partyId: matchedParty?.partyId || makePartyIdFromSeller(cs),
          name: cs.name.trim().toUpperCase(),
          due: cs.due,
          joma: cs.joma,
          rate: cs.rate,
        });
      }

      void syncAllSellerPartiesBatch(
        authUser.uid,
        agencyDoc.ownerUid,
        agencyDoc.adminUids,
        carriedSellers,
        directParties,
        cloudPrivatesRef.current,
        curr.date,
        {},
        usedLoginIds
      ).catch((err) => {
        console.error('[KK Agency] Previous archive carry-forward cloud sync failed:', err);
      });
    }

    showToast(
      `${formatDateDDMM(prevSnap.date)} ka Joma/Due ${formatDateDDMM(curr.date)} par carry-forward ho gaya ✓`,
      4500
    );
  }, [
    isAdminRestoredView,
    localIdbReady,
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    state.date,
    state.sellers,
    state.history,
    applyImmediateState,
    showToast,
  ]);

  // One-time migration: promote legacy MY CHOICE (previously trapped in extraNames) into a real normal Seller
  // so it immediately appears on the Bill tab, Rate & Mob, Seller IDs, and Cloud Parties like every other seller.
  useEffect(() => {
    if (isAdminRestoredView || dayCloseSyncingRef.current || !localIdbReady) return;
    if (cloudSession.kind === 'seller') return;
    if (cloudSession.kind === 'admin' && (!cloudHydrated || !adminVaultHydrated)) return;

    const PROMOTE_GUARD_KEY = 'kk-mychoice-promoted-to-seller:v1';
    try {
      if (window.localStorage.getItem(PROMOTE_GUARD_KEY) === '1') return;
    } catch {
      // Ignore storage errors
    }

    const curr = latestStateRef.current;
    const alreadyInSellers = curr.sellers.some((s) => isMyChoiceName(s.name));
    if (alreadyInSellers) {
      try {
        window.localStorage.setItem(PROMOTE_GUARD_KEY, '1');
      } catch {
        // Ignore
      }
      if (curr.extraNames.some((n) => isMyChoiceName(n))) {
        applyImmediateState(
          {
            ...curr,
            extraNames: curr.extraNames.filter((n) => !isMyChoiceName(n)),
          },
          true
        );
      }
      return;
    }

    const hasInExtra = curr.extraNames.some((n) => isMyChoiceName(n));
    const hasInEntries = (['1PM', '6PM', '8PM'] as SessionId[]).some((sid) =>
      (curr.entries[sid] || []).some((r) => !isRowBlank(r) && isMyChoiceName(r.name))
    );
    if (!hasInExtra && !hasInEntries) {
      return;
    }

    try {
      window.localStorage.setItem(PROMOTE_GUARD_KEY, '1');
    } catch {
      // Ignore
    }

    const newMyChoiceSeller: Seller = {
      id: 'seller-my-choice',
      name: 'MY CHOICE',
      mobile: '',
      rate: 10,
      due: 0,
      joma: 0,
    };
    const nextSellers = [...curr.sellers, newMyChoiceSeller];
    const cleanedExtraNames = curr.extraNames.filter((n) => !isMyChoiceName(n));

    hasLocalSellerMutationRef.current = true;
    markPendingSellerSync([newMyChoiceSeller.id, newMyChoiceSeller.name]);
    writePermanentSellers(nextSellers, Math.max(Date.now(), lastSavedAtRef.current + 1));
    applyImmediateState(
      {
        ...curr,
        sellers: nextSellers,
        extraNames: cleanedExtraNames,
      },
      true
    );
  }, [
    isAdminRestoredView,
    localIdbReady,
    cloudSession.kind,
    cloudHydrated,
    adminVaultHydrated,
    state.sellers,
    state.extraNames,
    applyImmediateState,
  ]);

  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudAgency ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current
    ) {
      flushSellerCloudSyncNowRef.current = () => {};
      return;
    }
    // Never let an unedited second-device PWA boot overwrite newer Firestore cloudParties balances
    const directParties = cloudPartiesRef.current.filter((p) => !p.parentMasterId && p.role !== 'admin');
    const knownIds = new Set(directParties.map((p) => p.partyId));
    const knownNames = new Set(directParties.map((p) => p.name.trim().toUpperCase()));
    const hasUnsyncedNewSeller = state.sellers.some(
      (s) =>
        !knownIds.has(makePartyIdFromSeller(s)) &&
        !knownNames.has(s.name.trim().toUpperCase())
    );
    const hasPersistedPendingEdits = Object.keys(readPendingSellerSyncMap()).length > 0;
    if (hasPersistedPendingEdits) {
      hasLocalSellerMutationRef.current = true;
    }

    const flushNow = () => {
      if (isAdminRestoredViewRef.current || !adminVaultHydratedRef.current || dayCloseSyncingRef.current) {
        return;
      }
      if (Object.keys(readPendingSellerSyncMap()).length === 0 && !hasLocalSellerMutationRef.current) {
        return;
      }
      void syncAllSellersToCloud(false);
    };
    flushSellerCloudSyncNowRef.current = flushNow;

    const retryIfPending = () => {
      if (Object.keys(readPendingSellerSyncMap()).length > 0) {
        flushNow();
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        retryIfPending();
      }
    };
    window.addEventListener('online', retryIfPending);
    document.addEventListener('visibilitychange', onVis);

    let timer: number | null = null;
    if (hasLocalSellerMutationRef.current || hasPersistedPendingEdits || hasUnsyncedNewSeller) {
      timer = window.setTimeout(() => {
        timer = null;
        if (isAdminRestoredViewRef.current || !adminVaultHydratedRef.current || dayCloseSyncingRef.current) {
          return;
        }
        void syncAllSellersToCloud(false);
      }, 200);
    }

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('online', retryIfPending);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [
    cloudSession,
    authUser,
    cloudAgency,
    cloudHydrated,
    adminVaultHydrated,
    isAdminRestoredView,
    state.sellers,
    syncAllSellersToCloud,
  ]);

  // Admin -> Cloud Sync: Push Admin's edits for a seller's 1PM/6PM/8PM rows to that seller's sheet.
  // Optimized for 5,000+ rows/day inside the 20,000 free daily Write Unit limit:
  // 1. Google Sheet pulls into Admin screen every 2s (0 Firebase WU).
  // 2. Skips pushing to unclaimed sellers who have never logged into a mobile phone (!party.assignedUid && !remoteSheet);
  //    the instant they log in, cloudParties updates and their rows sync automatically!
  // 3. Uses independent PER-PARTY quiet timers (6s-18s based on party row count) so typing Party B in Google Sheet
  //    never resets Party A's timer, and typing 10-30 rows for one party batches into 1 single compact Firestore write (~4-5 WU)!
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      cloudParties.length === 0 ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current
    ) {
      return;
    }
    const adminUid = authUser.uid;
    const currState = latestStateRef.current;
    const cloudSheetsByPartyId = new Map(cloudSheetsRef.current.map((s) => [s.partyId, s]));
    const directParties = cloudPartiesRef.current.filter((p) => !p.parentMasterId);
    if (directParties.length === 0) return;

    // Single O(N) grouping pass per session by resolved seller name
    const partyByUpperName = new Map<string, CloudPartyDoc>();
    for (const party of directParties) {
      const up = party.name.trim().toUpperCase();
      if (up) partyByUpperName.set(up, party);
    }

    const grouped: Record<
      string,
      { '1PM': TicketEntryRow[]; '6PM': TicketEntryRow[]; '8PM': TicketEntryRow[] }
    > = {};
    for (const party of directParties) {
      grouped[party.partyId] = { '1PM': [], '6PM': [], '8PM': [] };
    }

    for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
      const rows = currState.entries[sid] || [];
      let lastValidName = '';
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const currName = row.name.trim();
        if (currName !== '') {
          lastValidName = currName;
        }
        if (isRowBlank(row)) continue;
        const resolvedName = currName !== '' ? currName : lastValidName;
        if (!resolvedName) continue;
        const party = partyByUpperName.get(resolvedName.toUpperCase());
        if (!party) continue;
        // Skip sub:: rows ONLY when party is a Master (Master portal already sums live subSheets)
        if (row.id.startsWith('sub::') && party.role === 'master') continue;

        const sellerPrefix = `seller::${party.partyId}::`;
        let cloudRowId = row.id;
        if (row.id.startsWith(sellerPrefix)) {
          cloudRowId = row.id.slice(sellerPrefix.length) || row.id;
        } else {
          cloudRowId = row.id.startsWith('admin::') ? row.id : `admin::${row.id}`;
        }
        grouped[party.partyId][sid].push({ ...row, id: cloudRowId, name: party.name });
      }
    }

    const priorArchivedPartyIdsForPush = collectPriorArchivedPartyRowIds(
      currState.history || [],
      currState.date,
      currState.recycleBin || []
    );

    const preserveRemoteSellerRowsUnlessDeleted = (
      partyId: string,
      partyName: string,
      sid: SessionId,
      localCleaned: TicketEntryRow[],
      remoteRaw: TicketEntryRow[] | undefined,
      isRemoteClosedArchivedDate = false
    ): TicketEntryRow[] => {
      if (
        isRemoteClosedArchivedDate ||
        dayCloseSyncingRef.current ||
        dayCloseGuardRef.current?.pendingClearPartyIds.has(partyId)
      ) {
        return localCleaned;
      }
      const remSellerRows = sanitizeSheetEntriesForCloud(remoteRaw || [], partyName).filter(
        (r) => !r.id.startsWith('admin::')
      );
      if (remSellerRows.length === 0) return localCleaned;
      const localIds = new Set(localCleaned.map((r) => r.id));
      const preserved: TicketEntryRow[] = [];
      const sellerPrefix = `seller::${partyId}::`;
      for (const remRow of remSellerRows) {
        if (localIds.has(remRow.id)) continue;
        if (adminExplicitlyDeletedSellerRowsRef.current.has(`${partyId}::${sid}::${remRow.id}`)) {
          continue;
        }
        if (
          priorArchivedPartyIdsForPush.has(`${sellerPrefix}${remRow.id}`) ||
          (remRow.id.length >= 12 && priorArchivedPartyIdsForPush.has(remRow.id))
        ) {
          continue;
        }
        preserved.push(remRow);
      }
      return preserved.length > 0 ? [...localCleaned, ...preserved] : localCleaned;
    };

    const pushSinglePartyNow = (targetPartyId: string) => {
      const existingTimer = partyPushTimersRef.current[targetPartyId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        delete partyPushTimersRef.current[targetPartyId];
      }
      if (dayCloseSyncingRef.current || isAdminRestoredViewRef.current) {
        return;
      }
      const liveState = latestStateRef.current;
      const party = cloudPartiesRef.current.find(
        (p) => p.partyId === targetPartyId && !p.parentMasterId
      );
      if (!party) return;

      const remoteSheet = cloudSheetsRef.current.find((s) => s.partyId === party.partyId);
      const isRemoteClosedArchivedDate = Boolean(
        remoteSheet?.date && liveState.date && remoteSheet.date < liveState.date
      );
      const remoteHasExistingRows = Boolean(
        remoteSheet &&
          ((remoteSheet.entries1PM?.length || 0) > 0 ||
            (remoteSheet.entries6PM?.length || 0) > 0 ||
            (remoteSheet.entries8PM?.length || 0) > 0)
      );
      const isAuthoritativeAdminPartyMutation = adminPendingRemoteMutationPartiesRef.current.has(
        party.partyId
      );
      // Only skip explicitly paused sellers when remote has no rows to clear and Admin has no explicit edit/delete;
      // ALWAYS sync Admin's entered/edited/deleted rows even on paused sellers!
      if (party.active === false && !remoteHasExistingRows && !isAuthoritativeAdminPartyMutation) return;

      const partyUpper = party.name.trim().toUpperCase();
      const sliced: Record<SessionId, TicketEntryRow[]> = { '1PM': [], '6PM': [], '8PM': [] };
      const sellerPrefix = `seller::${party.partyId}::`;

      for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
        const rows = liveState.entries[sid] || [];
        let lastValidName = '';
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const currName = row.name.trim();
          if (currName !== '') lastValidName = currName;
          if (isRowBlank(row)) continue;
          if (row.id.startsWith('sub::') && party.role === 'master') continue;
          const resolvedName = currName !== '' ? currName : lastValidName;
          if (!resolvedName || resolvedName.toUpperCase() !== partyUpper) continue;
          let cloudRowId = row.id;
          if (row.id.startsWith(sellerPrefix)) {
            cloudRowId = row.id.slice(sellerPrefix.length) || row.id;
          } else {
            cloudRowId = row.id.startsWith('admin::') ? row.id : `admin::${row.id}`;
          }
          sliced[sid].push({ ...row, id: cloudRowId, name: party.name });
        }
      }

      const rawClean1 = sanitizeSheetEntriesForCloud(sliced['1PM'], party.name);
      const rawClean6 = sanitizeSheetEntriesForCloud(sliced['6PM'], party.name);
      const rawClean8 = sanitizeSheetEntriesForCloud(sliced['8PM'], party.name);
      const clean1 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '1PM',
            rawClean1,
            remoteSheet.entries1PM,
            isRemoteClosedArchivedDate
          )
        : rawClean1;
      const clean6 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '6PM',
            rawClean6,
            remoteSheet.entries6PM,
            isRemoteClosedArchivedDate
          )
        : rawClean6;
      const clean8 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '8PM',
            rawClean8,
            remoteSheet.entries8PM,
            isRemoteClosedArchivedDate
          )
        : rawClean8;
      const sig = serializeFullSheetCanonical(clean1, clean6, clean8);
      const localHasRows = clean1.length > 0 || clean6.length > 0 || clean8.length > 0;
      if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
        return;
      }

      if (remoteSheet) {
        // SAFETY SHIELD: Never let Admin overwrite a Master/Sub-Master's newly arrived sheet
        // before Admin's live listener has merged it into local state!
        if (!sheetsHydratedOnceRef.current) return;
        const rem1 = sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], party.name);
        const rem6 = sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], party.name);
        const rem8 = sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], party.name);
        const remoteSigNow = serializeFullSheetCanonical(rem1, rem6, rem8);
        if (
          !isRemoteClosedArchivedDate &&
          !isAuthoritativeAdminPartyMutation &&
          remoteSheet.updatedByUid !== adminUid &&
          lastCloudSheetSigRef.current[party.partyId] !== remoteSigNow
        ) {
          return;
        }
        const remoteHasRows = rem1.length > 0 || rem6.length > 0 || rem8.length > 0;
        const dateChanged = Boolean(
          remoteSheet.date !== liveState.date && (localHasRows || remoteHasRows)
        );
        const nameChanged = Boolean(remoteSheet.partyName !== party.name);

        const changedSessions: SessionId[] = [];
        if (serializeSheetEntriesCanonical(clean1) !== serializeSheetEntriesCanonical(rem1)) {
          changedSessions.push('1PM');
        }
        if (serializeSheetEntriesCanonical(clean6) !== serializeSheetEntriesCanonical(rem6)) {
          changedSessions.push('6PM');
        }
        if (serializeSheetEntriesCanonical(clean8) !== serializeSheetEntriesCanonical(rem8)) {
          changedSessions.push('8PM');
        }
        if (!dateChanged && !nameChanged && changedSessions.length === 0) {
          lastCloudSheetSigRef.current[party.partyId] = sig;
          delete partyLastQueuedSigRef.current[party.partyId];
          delete partyPushRetryCountRef.current[party.partyId];
          return;
        }
        lastCloudSheetSigRef.current[party.partyId] = sig;
        lastAdminPushSigRef.current[party.partyId] = sig;
        const partySigSet = recentAdminPartyPushSigsRef.current[party.partyId] || new Set<string>();
        partySigSet.add(sig);
        if (partySigSet.size > 15) {
          const oldest = partySigSet.values().next().value;
          if (oldest !== undefined) partySigSet.delete(oldest);
        }
        recentAdminPartyPushSigsRef.current[party.partyId] = partySigSet;
        inFlightPartyPushSigRef.current[party.partyId] = sig;
        delete partyLastQueuedSigRef.current[party.partyId];
        lastSheetPushFlushAtRef.current = Date.now();
        // Zero-Firestore Instant 1-Second Live Relay push to Seller/Master & parent Masters
        void relayPushAdminPartySheet({
          agencyId: party.agencyId,
          partyId: party.partyId,
          partyName: party.name,
          role: party.role === 'master' ? 'master' : 'client',
          parentMasterId: party.parentMasterId,
          parentMasterUid: party.parentMasterUid,
          ancestorMasterIds: party.ancestorMasterIds,
          ancestorMasterUids: party.ancestorMasterUids,
          date: liveState.date,
          entries1PM: clean1,
          entries6PM: clean6,
          entries8PM: clean8,
          changedSessions,
        });
        if (isFirestoreQuotaCooldownActive()) {
          if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
            delete inFlightPartyPushSigRef.current[party.partyId];
          }
          if (partyPushTimersRef.current[party.partyId] === undefined) {
            adminPendingRemoteMutationPartiesRef.current.delete(party.partyId);
          }
          return;
        }
        void pushAdminSheetRowsForParty(
          adminUid,
          party,
          liveState.date,
          clean1,
          clean6,
          clean8,
          true,
          changedSessions
        )
          .then(() => {
            delete partyPushRetryCountRef.current[party.partyId];
            // Only clear pending flag if Admin didn't queue a newer edit/delete while this push was in flight!
            // Keep adminExplicitlyDeletedSellerRowsRef & adminEditedRemoteRowsRef alive for 120s TTL
            // so delayed saves from Seller/Master phones or stale echoes can NEVER revert Admin's change!
            if (partyPushTimersRef.current[party.partyId] === undefined) {
              adminPendingRemoteMutationPartiesRef.current.delete(party.partyId);
            }
          })
          .catch(() => {
            // Roll back optimistic signatures so the mismatch is never permanently dropped
            lastCloudSheetSigRef.current[party.partyId] = remoteSigNow;
            delete lastAdminPushSigRef.current[party.partyId];
            const prevRetries = partyPushRetryCountRef.current[party.partyId] || 0;
            if (prevRetries < 2 && !isFirestoreQuotaCooldownActive() && !dayCloseSyncingRef.current) {
              partyPushRetryCountRef.current[party.partyId] = prevRetries + 1;
              const retryDelayMs = prevRetries === 0 ? 3500 : 8000;
              partyPushTimersRef.current[party.partyId] = window.setTimeout(() => {
                pushSinglePartyNow(party.partyId);
              }, retryDelayMs);
            }
          })
          .finally(() => {
            if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
              delete inFlightPartyPushSigRef.current[party.partyId];
            }
          });
      } else if (localHasRows) {
        lastCloudSheetSigRef.current[party.partyId] = sig;
        lastAdminPushSigRef.current[party.partyId] = sig;
        const partySigSet = recentAdminPartyPushSigsRef.current[party.partyId] || new Set<string>();
        partySigSet.add(sig);
        if (partySigSet.size > 15) {
          const oldest = partySigSet.values().next().value;
          if (oldest !== undefined) partySigSet.delete(oldest);
        }
        recentAdminPartyPushSigsRef.current[party.partyId] = partySigSet;
        inFlightPartyPushSigRef.current[party.partyId] = sig;
        delete partyLastQueuedSigRef.current[party.partyId];
        lastSheetPushFlushAtRef.current = Date.now();
        // Zero-Firestore Instant 1-Second Live Relay push to Seller/Master & parent Masters
        void relayPushAdminPartySheet({
          agencyId: party.agencyId,
          partyId: party.partyId,
          partyName: party.name,
          role: party.role === 'master' ? 'master' : 'client',
          parentMasterId: party.parentMasterId,
          parentMasterUid: party.parentMasterUid,
          ancestorMasterIds: party.ancestorMasterIds,
          ancestorMasterUids: party.ancestorMasterUids,
          date: liveState.date,
          entries1PM: clean1,
          entries6PM: clean6,
          entries8PM: clean8,
        });
        if (isFirestoreQuotaCooldownActive()) {
          if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
            delete inFlightPartyPushSigRef.current[party.partyId];
          }
          return;
        }
        void pushAdminSheetRowsForParty(
          adminUid,
          party,
          liveState.date,
          clean1,
          clean6,
          clean8,
          false
        )
          .then(() => {
            delete partyPushRetryCountRef.current[party.partyId];
          })
          .catch(() => {
            delete lastCloudSheetSigRef.current[party.partyId];
            delete lastAdminPushSigRef.current[party.partyId];
            const prevRetries = partyPushRetryCountRef.current[party.partyId] || 0;
            if (prevRetries < 2 && !isFirestoreQuotaCooldownActive() && !dayCloseSyncingRef.current) {
              partyPushRetryCountRef.current[party.partyId] = prevRetries + 1;
              const retryDelayMs = prevRetries === 0 ? 3500 : 8000;
              partyPushTimersRef.current[party.partyId] = window.setTimeout(() => {
                pushSinglePartyNow(party.partyId);
              }, retryDelayMs);
            }
          })
          .finally(() => {
            if (inFlightPartyPushSigRef.current[party.partyId] === sig) {
              delete inFlightPartyPushSigRef.current[party.partyId];
            }
          });
      }
    };

    for (const party of directParties) {
      const remoteSheet = cloudSheetsByPartyId.get(party.partyId);
      const isRemoteClosedArchivedDate = Boolean(
        remoteSheet?.date && currState.date && remoteSheet.date < currState.date
      );

      const sliced = grouped[party.partyId];
      const rawClean1 = sanitizeSheetEntriesForCloud(sliced['1PM'], party.name);
      const rawClean6 = sanitizeSheetEntriesForCloud(sliced['6PM'], party.name);
      const rawClean8 = sanitizeSheetEntriesForCloud(sliced['8PM'], party.name);
      const clean1 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '1PM',
            rawClean1,
            remoteSheet.entries1PM,
            isRemoteClosedArchivedDate
          )
        : rawClean1;
      const clean6 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '6PM',
            rawClean6,
            remoteSheet.entries6PM,
            isRemoteClosedArchivedDate
          )
        : rawClean6;
      const clean8 = remoteSheet
        ? preserveRemoteSellerRowsUnlessDeleted(
            party.partyId,
            party.name,
            '8PM',
            rawClean8,
            remoteSheet.entries8PM,
            isRemoteClosedArchivedDate
          )
        : rawClean8;
      const sig = serializeFullSheetCanonical(clean1, clean6, clean8);
      const localHasRows = clean1.length > 0 || clean6.length > 0 || clean8.length > 0;
      const partyRowCount = clean1.length + clean6.length + clean8.length;

      const remoteHasAny = Boolean(
        remoteSheet &&
          ((remoteSheet.entries1PM?.length || 0) > 0 ||
            (remoteSheet.entries6PM?.length || 0) > 0 ||
            (remoteSheet.entries8PM?.length || 0) > 0)
      );
      const hasAdminRemoteMutation = adminPendingRemoteMutationPartiesRef.current.has(party.partyId);
      // Skip empty sellers cleanly (0 writes); allow pushing to paused sellers when clearing old rows or Admin explicitly edited/deleted.
      if (!localHasRows && !remoteHasAny) continue;
      if (party.active === false && !remoteHasAny && !hasAdminRemoteMutation) continue;
      if (inFlightPartyPushSigRef.current[party.partyId] === sig) continue;

      let needsPush = false;
      if (remoteSheet) {
        if (!sheetsHydratedOnceRef.current) continue;
        const rem1 = sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], party.name);
        const rem6 = sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], party.name);
        const rem8 = sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], party.name);
        const remoteSigNow = serializeFullSheetCanonical(rem1, rem6, rem8);
        // SAFETY SHIELD: wait for Admin's live merge listener to absorb newly arrived Seller edits first,
        // EXCEPT when Main Admin explicitly edited/deleted this party's rows (Admin always wins!).
        if (
          !isRemoteClosedArchivedDate &&
          !hasAdminRemoteMutation &&
          remoteSheet.updatedByUid !== adminUid &&
          lastCloudSheetSigRef.current[party.partyId] !== remoteSigNow
        ) {
          continue;
        }
        const remoteHasRows = rem1.length > 0 || rem6.length > 0 || rem8.length > 0;
        const dateChanged = Boolean(
          remoteSheet.date !== currState.date && (localHasRows || remoteHasRows)
        );
        const nameChanged = Boolean(remoteSheet.partyName !== party.name);
        const rowsChanged =
          serializeSheetEntriesCanonical(clean1) !== serializeSheetEntriesCanonical(rem1) ||
          serializeSheetEntriesCanonical(clean6) !== serializeSheetEntriesCanonical(rem6) ||
          serializeSheetEntriesCanonical(clean8) !== serializeSheetEntriesCanonical(rem8);
        if (!dateChanged && !nameChanged && !rowsChanged) {
          lastCloudSheetSigRef.current[party.partyId] = sig;
          if (partyPushTimersRef.current[party.partyId] !== undefined) {
            window.clearTimeout(partyPushTimersRef.current[party.partyId]);
            delete partyPushTimersRef.current[party.partyId];
          }
          delete partyLastQueuedSigRef.current[party.partyId];
          delete partyPushRetryCountRef.current[party.partyId];
          continue;
        }
        needsPush = dateChanged || nameChanged || rowsChanged;
      } else if (localHasRows) {
        needsPush = true;
      }

      if (!needsPush) continue;

      const queuedKey = `${currState.date}::${party.name}::${sig}`;
      // Do NOT reset this party's timer if THIS specific party's data didn't change
      // (so typing Party B in Google Sheet lets Party A flush right on schedule!)
      if (
        partyPushTimersRef.current[party.partyId] !== undefined &&
        partyLastQueuedSigRef.current[party.partyId] === queuedKey
      ) {
        continue;
      }

      if (partyPushTimersRef.current[party.partyId] !== undefined) {
        window.clearTimeout(partyPushTimersRef.current[party.partyId]);
      }
      partyLastQueuedSigRef.current[party.partyId] = queuedKey;

      // Instant 1-second sync from Admin to Master/Seller sheets (~600ms on direct Admin edit/delete)
      const partyDebounceMs = hasAdminRemoteMutation ? 600 : 1000;

      partyPushTimersRef.current[party.partyId] = window.setTimeout(() => {
        pushSinglePartyNow(party.partyId);
      }, partyDebounceMs);
    }

    // ALSO push Main Admin edits & deletes of Sub-Seller / Sub-Master chain rows (`sub::subPartyId::rawId`)
    // directly back to each Sub-Party's Firestore sheet so Main Admin has 100% edit/delete control over
    // the entire Master -> Sub-Master -> Sub-Seller chain!
    const subParties = cloudPartiesRef.current.filter((p) => Boolean(p.parentMasterId));
    const pushSingleSubPartyNow = (targetSubPartyId: string) => {
      const existingTimer = subPartyPushTimersRef.current[targetSubPartyId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        delete subPartyPushTimersRef.current[targetSubPartyId];
      }
      if (
        dayCloseSyncingRef.current ||
        isAdminRestoredViewRef.current ||
        !sheetsHydratedOnceRef.current
      ) {
        return;
      }
      const subParty = cloudPartiesRef.current.find(
        (p) => p.partyId === targetSubPartyId && Boolean(p.parentMasterId)
      );
      if (!subParty) return;
      const remoteSheet = cloudSheetsRef.current.find((s) => s.partyId === subParty.partyId);
      if (!remoteSheet) return;
      const liveState = latestStateRef.current;
      const subPrefix = `sub::${subParty.partyId}::`;
      const extractSubSession = (sid: SessionId): TicketEntryRow[] => {
        const rows = liveState.entries[sid] || [];
        const matched: TicketEntryRow[] = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (isRowBlank(r) || !r.id.startsWith(subPrefix)) continue;
          const rawId = r.id.slice(subPrefix.length) || r.id;
          matched.push({ ...r, id: rawId, name: subParty.name });
        }
        return sanitizeSheetEntriesForCloud(matched, subParty.name);
      };
      const clean1 = extractSubSession('1PM');
      const clean6 = extractSubSession('6PM');
      const clean8 = extractSubSession('8PM');
      const sig = serializeFullSheetCanonical(clean1, clean6, clean8);
      if (inFlightSubPartyPushSigRef.current[subParty.partyId] === sig) return;

      const rem1 = sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], subParty.name);
      const rem6 = sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], subParty.name);
      const rem8 = sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], subParty.name);
      const changedSessions: SessionId[] = [];
      if (serializeSheetEntriesCanonical(clean1) !== serializeSheetEntriesCanonical(rem1)) {
        changedSessions.push('1PM');
      }
      if (serializeSheetEntriesCanonical(clean6) !== serializeSheetEntriesCanonical(rem6)) {
        changedSessions.push('6PM');
      }
      if (serializeSheetEntriesCanonical(clean8) !== serializeSheetEntriesCanonical(rem8)) {
        changedSessions.push('8PM');
      }
      if (changedSessions.length === 0) {
        delete subPartyLastQueuedSigRef.current[subParty.partyId];
        adminPendingRemoteMutationPartiesRef.current.delete(subParty.partyId);
        return;
      }
      const rootMaster =
        resolveTopLevelMasterParty(subParty.partyId, cloudPartiesRef.current) ||
        cloudPartiesRef.current.find((p) => p.partyId === subParty.parentMasterId);
      const effName = (rootMaster?.name || subParty.name).trim();
      const prevMergedSig = subSheetMergedSigRef.current[subParty.partyId];
      subSheetMergedSigRef.current[subParty.partyId] = `${effName.toUpperCase()}::${sig}`;
      const subSigSet = recentAdminSubPushSigsRef.current[subParty.partyId] || new Set<string>();
      subSigSet.add(sig);
      if (subSigSet.size > 15) {
        const oldest = subSigSet.values().next().value;
        if (oldest !== undefined) subSigSet.delete(oldest);
      }
      recentAdminSubPushSigsRef.current[subParty.partyId] = subSigSet;
      inFlightSubPartyPushSigRef.current[subParty.partyId] = sig;
      delete subPartyLastQueuedSigRef.current[subParty.partyId];
      const subPushDate =
        remoteSheet.date && liveState.date && remoteSheet.date >= liveState.date
          ? remoteSheet.date
          : liveState.date;
      // Zero-Firestore Instant 1-Second Live Relay push to Sub-Seller & ancestor Masters
      void relayPushAdminPartySheet({
        agencyId: subParty.agencyId,
        partyId: subParty.partyId,
        partyName: subParty.name,
        role: subParty.role === 'master' ? 'master' : 'client',
        parentMasterId: subParty.parentMasterId,
        parentMasterUid: subParty.parentMasterUid,
        ancestorMasterIds: subParty.ancestorMasterIds,
        ancestorMasterUids: subParty.ancestorMasterUids,
        date: subPushDate,
        entries1PM: clean1,
        entries6PM: clean6,
        entries8PM: clean8,
        changedSessions,
      });
      if (isFirestoreQuotaCooldownActive()) {
        if (inFlightSubPartyPushSigRef.current[subParty.partyId] === sig) {
          delete inFlightSubPartyPushSigRef.current[subParty.partyId];
        }
        if (subPartyPushTimersRef.current[subParty.partyId] === undefined) {
          adminPendingRemoteMutationPartiesRef.current.delete(subParty.partyId);
        }
        return;
      }
      void pushAdminSheetRowsForParty(
        adminUid,
        subParty,
        subPushDate,
        clean1,
        clean6,
        clean8,
        true,
        changedSessions
      )
        .then(() => {
          // Only clear pending flag if no newer sub-party edit/delete was queued during flight.
          // Keep tombstones & edited rows alive for 120s TTL to defeat delayed Sub-Seller phone echoes!
          if (subPartyPushTimersRef.current[subParty.partyId] === undefined) {
            adminPendingRemoteMutationPartiesRef.current.delete(subParty.partyId);
          }
        })
        .catch(() => {
          if (prevMergedSig !== undefined) {
            subSheetMergedSigRef.current[subParty.partyId] = prevMergedSig;
          } else {
            delete subSheetMergedSigRef.current[subParty.partyId];
          }
        })
        .finally(() => {
          if (inFlightSubPartyPushSigRef.current[subParty.partyId] === sig) {
            delete inFlightSubPartyPushSigRef.current[subParty.partyId];
          }
        });
    };

    flushPartySheetSyncNowRef.current = (targetPartyId?: string) => {
      if (targetPartyId) {
        const isSub = cloudPartiesRef.current.some(
          (p) => p.partyId === targetPartyId && Boolean(p.parentMasterId)
        );
        if (isSub) {
          pushSingleSubPartyNow(targetPartyId);
        } else {
          pushSinglePartyNow(targetPartyId);
        }
        return;
      }
      for (const pid of Object.keys(partyPushTimersRef.current)) {
        pushSinglePartyNow(pid);
      }
      for (const spid of Object.keys(subPartyPushTimersRef.current)) {
        pushSingleSubPartyNow(spid);
      }
    };

    for (const subParty of subParties) {
      if (!adminPendingRemoteMutationPartiesRef.current.has(subParty.partyId)) continue;
      const remoteSheet = cloudSheetsByPartyId.get(subParty.partyId);
      if (!remoteSheet || !sheetsHydratedOnceRef.current) continue;
      const subPrefix = `sub::${subParty.partyId}::`;
      const extractSub = (sid: SessionId) =>
        sanitizeSheetEntriesForCloud(
          (currState.entries[sid] || [])
            .filter((r) => !isRowBlank(r) && r.id.startsWith(subPrefix))
            .map((r) => ({ ...r, id: r.id.slice(subPrefix.length) || r.id, name: subParty.name })),
          subParty.name
        );
      const c1 = extractSub('1PM');
      const c6 = extractSub('6PM');
      const c8 = extractSub('8PM');
      const r1 = sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], subParty.name);
      const r6 = sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], subParty.name);
      const r8 = sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], subParty.name);
      const subChanged =
        serializeSheetEntriesCanonical(c1) !== serializeSheetEntriesCanonical(r1) ||
        serializeSheetEntriesCanonical(c6) !== serializeSheetEntriesCanonical(r6) ||
        serializeSheetEntriesCanonical(c8) !== serializeSheetEntriesCanonical(r8);
      if (!subChanged) {
        adminPendingRemoteMutationPartiesRef.current.delete(subParty.partyId);
        continue;
      }
      const subSig = serializeFullSheetCanonical(c1, c6, c8);
      if (
        subPartyPushTimersRef.current[subParty.partyId] !== undefined &&
        subPartyLastQueuedSigRef.current[subParty.partyId] === subSig
      ) {
        continue;
      }
      if (subPartyPushTimersRef.current[subParty.partyId] !== undefined) {
        window.clearTimeout(subPartyPushTimersRef.current[subParty.partyId]);
      }
      subPartyLastQueuedSigRef.current[subParty.partyId] = subSig;
      subPartyPushTimersRef.current[subParty.partyId] = window.setTimeout(() => {
        pushSingleSubPartyNow(subParty.partyId);
      }, 600);
    }

    const flushAllPendingOnLeave = (forceAll: boolean) => {
      const now = Date.now();
      const allowBackgroundFlush = forceAll || now - lastPartyVisFlushAtRef.current >= 1000;
      const pendingIds = Object.keys(partyPushTimersRef.current);
      let flushedAnyBackground = false;
      for (const pid of pendingIds) {
        const isPriorityMutation = adminPendingRemoteMutationPartiesRef.current.has(pid);
        if (isPriorityMutation || allowBackgroundFlush) {
          pushSinglePartyNow(pid);
          if (!isPriorityMutation) flushedAnyBackground = true;
        }
      }
      if (flushedAnyBackground) {
        lastPartyVisFlushAtRef.current = now;
      }
      const pendingSubIds = Object.keys(subPartyPushTimersRef.current);
      for (const spid of pendingSubIds) {
        pushSingleSubPartyNow(spid);
      }
    };
    const handleVisibilityLeave = () => {
      if (document.visibilityState === 'hidden') {
        flushAllPendingOnLeave(false);
      }
    };
    const handleHardPageHide = () => flushAllPendingOnLeave(true);
    document.addEventListener('visibilitychange', handleVisibilityLeave);
    window.addEventListener('pagehide', handleHardPageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityLeave);
      window.removeEventListener('pagehide', handleHardPageHide);
    };
  }, [
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    cloudParties,
    cloudSheets,
    isAdminRestoredView,
    state.entries,
    state.date,
    collectPriorArchivedPartyRowIds,
  ]);

  useEffect(() => {
    return () => {
      Object.values(partyPushTimersRef.current).forEach((t) => window.clearTimeout(t));
      partyPushTimersRef.current = {};
      partyLastQueuedSigRef.current = {};
      Object.values(subPartyPushTimersRef.current).forEach((t) => window.clearTimeout(t));
      subPartyPushTimersRef.current = {};
      subPartyLastQueuedSigRef.current = {};
      Object.values(agentPushTimersRef.current).forEach((t) => window.clearTimeout(t));
      agentPushTimersRef.current = {};
      agentLastQueuedSigRef.current = {};
    };
  }, []);

  // Admin -> Entry Agent Bidirectional Sync (Admin edits/deletes of agent:: rows + live sellers/date/config metadata)
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current ||
      cloudAgents.length === 0
    ) {
      return;
    }

    const adminUid = authUser.uid;
    const ownerUid = cloudAgencyRef.current?.ownerUid || cloudSession.ownerUid;
    const adminUids = cloudAgencyRef.current?.adminUids || [ownerUid];
    const currState = latestStateRef.current;
    const sellerNamesList = Array.from(
      new Set(
        [...currState.sellers.map((s) => s.name), ...currState.extraNames]
          .map((n) => n.trim().toUpperCase())
          .filter(Boolean)
      )
    ).slice(0, 200);
    const itemsList = currState.config.itemOptions;
    const limitVal = currState.config.limitThreshold;
    const sheetByAgentId = new Map<string, CloudAgentSheetDoc>();
    for (const s of cloudAgentSheetsRef.current) {
      sheetByAgentId.set(s.agentId, s);
    }

    const currPriorArchivedAgentIds = collectPriorArchivedAgentRowIds(
      currState.history || [],
      currState.date,
      currState.recycleBin || []
    );

    const extractAgentSlice = (
      agentId: string,
      entriesObj: Record<SessionId, TicketEntryRow[]>,
      archivedIdSet: Set<string>
    ) => {
      const prefix = `agent::${agentId}::`;
      const pick = (sid: SessionId): TicketEntryRow[] =>
        sanitizeSheetEntriesForCloud(
          (entriesObj[sid] || [])
            .filter(
              (r) => !isRowBlank(r) && r.id.startsWith(prefix) && !archivedIdSet.has(r.id)
            )
            .map((r) => ({ ...r, id: r.id.slice(prefix.length) || r.id })),
          undefined,
          AGENT_SHEET_MAX_ROWS
        );
      return {
        '1PM': pick('1PM'),
        '6PM': pick('6PM'),
        '8PM': pick('8PM'),
      };
    };

    const filterRemoteAgentRowsByArchive = (
      agentId: string,
      rows: TicketEntryRow[],
      archivedIdSet: Set<string>
    ): { filtered: TicketEntryRow[]; hadArchived: boolean } => {
      if (archivedIdSet.size === 0 || rows.length === 0) {
        return { filtered: rows, hadArchived: false };
      }
      const prefix = `agent::${agentId}::`;
      const filtered = rows.filter((r) => {
        const tagged = r.id.startsWith(prefix) ? r.id : `${prefix}${r.id}`;
        return !archivedIdSet.has(tagged);
      });
      return { filtered, hadArchived: filtered.length !== rows.length };
    };

    const pushSingleAgentNow = (targetAgentId: string) => {
      const existingTimer = agentPushTimersRef.current[targetAgentId];
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        delete agentPushTimersRef.current[targetAgentId];
      }
      if (
        dayCloseSyncingRef.current ||
        isAdminRestoredViewRef.current
      ) {
        return;
      }
      const agent = cloudAgentsRef.current.find((a) => a.agentId === targetAgentId);
      if (!agent) return;
      const remoteSheet = cloudAgentSheetsRef.current.find((s) => s.agentId === agent.agentId);
      const liveState = latestStateRef.current;
      const liveArchivedIds = collectPriorArchivedAgentRowIds(
        liveState.history || [],
        liveState.date,
        liveState.recycleBin || []
      );
      const liveSellers = Array.from(
        new Set(
          [...liveState.sellers.map((s) => s.name), ...liveState.extraNames]
            .map((n) => n.trim().toUpperCase())
            .filter(Boolean)
        )
      ).slice(0, 200);
      const sliced = extractAgentSlice(agent.agentId, liveState.entries, liveArchivedIds);
      const sig = serializeFullSheetCanonical(sliced['1PM'], sliced['6PM'], sliced['8PM']);

      if (remoteSheet) {
        if (!agentSheetsHydratedOnceRef.current) return;
        const isRemoteOlderDate = Boolean(
          remoteSheet.date && liveState.date && remoteSheet.date < liveState.date
        );
        const rem1 = sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], undefined, AGENT_SHEET_MAX_ROWS);
        const rem6 = sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], undefined, AGENT_SHEET_MAX_ROWS);
        const rem8 = sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], undefined, AGENT_SHEET_MAX_ROWS);
        const f1 = filterRemoteAgentRowsByArchive(agent.agentId, rem1, liveArchivedIds);
        const f6 = filterRemoteAgentRowsByArchive(agent.agentId, rem6, liveArchivedIds);
        const f8 = filterRemoteAgentRowsByArchive(agent.agentId, rem8, liveArchivedIds);
        const hasPriorArchivedRemoteRows = f1.hadArchived || f6.hadArchived || f8.hadArchived;
        const remoteSigNow = serializeFullSheetCanonical(f1.filtered, f6.filtered, f8.filtered);
        const isAuthoritativeAdminMutation = adminPendingRemoteMutationAgentsRef.current.has(
          agent.agentId
        );
        // Only defer to an unmerged remote Agent snapshot when Admin has NOT explicitly deleted/edited rows
        // and Firestore does NOT contain prior-archived ghost rows that need immediate purging.
        if (
          !isRemoteOlderDate &&
          !hasPriorArchivedRemoteRows &&
          !isAuthoritativeAdminMutation &&
          remoteSheet.updatedByUid !== adminUid &&
          lastCloudAgentSheetSigRef.current[agent.agentId] !== remoteSigNow
        ) {
          return;
        }
        // If Share Admin's sheet is still stuck on yesterday's date (e.g. interrupted Close Day),
        // self-heal clear ALL 3 sessions immediately onto liveState.date (never carry old rows forward!).
        const out1 = isRemoteOlderDate ? [] : sliced['1PM'];
        const out6 = isRemoteOlderDate ? [] : sliced['6PM'];
        const out8 = isRemoteOlderDate ? [] : sliced['8PM'];
        const outSig = serializeFullSheetCanonical(out1, out6, out8);
        const allowRowOverwrite =
          isRemoteOlderDate || hasPriorArchivedRemoteRows || isAuthoritativeAdminMutation;
        const changedSessions: SessionId[] = isRemoteOlderDate
          ? ['1PM', '6PM', '8PM']
          : [];
        if (!isRemoteOlderDate && allowRowOverwrite) {
          if (serializeSheetEntriesCanonical(out1) !== serializeSheetEntriesCanonical(rem1)) {
            changedSessions.push('1PM');
          }
          if (serializeSheetEntriesCanonical(out6) !== serializeSheetEntriesCanonical(rem6)) {
            changedSessions.push('6PM');
          }
          if (serializeSheetEntriesCanonical(out8) !== serializeSheetEntriesCanonical(rem8)) {
            changedSessions.push('8PM');
          }
        }
        const metaChanged =
          remoteSheet.date !== liveState.date ||
          JSON.stringify(remoteSheet.sellerNames || []) !== JSON.stringify(liveSellers) ||
          JSON.stringify(remoteSheet.itemOptions || []) !== JSON.stringify(liveState.config.itemOptions) ||
          remoteSheet.limitThreshold !== liveState.config.limitThreshold;
        if (!metaChanged && changedSessions.length === 0) {
          lastCloudAgentSheetSigRef.current[agent.agentId] = outSig;
          adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
          delete agentLastQueuedSigRef.current[agent.agentId];
          return;
        }
        const effectiveOutSig = changedSessions.length > 0 ? outSig : remoteSigNow;
        if (inFlightAgentPushSigRef.current[agent.agentId] === effectiveOutSig && !metaChanged && !hasPriorArchivedRemoteRows) {
          return;
        }
        inFlightAgentPushSigRef.current[agent.agentId] = effectiveOutSig;
        if (changedSessions.length > 0) {
          lastCloudAgentSheetSigRef.current[agent.agentId] = outSig;
          lastAdminAgentPushSigRef.current[agent.agentId] = outSig;
          const agSigSet = recentAdminAgentPushSigsRef.current[agent.agentId] || new Set<string>();
          agSigSet.add(outSig);
          if (agSigSet.size > 15) {
            const oldest = agSigSet.values().next().value;
            if (oldest !== undefined) agSigSet.delete(oldest);
          }
          recentAdminAgentPushSigsRef.current[agent.agentId] = agSigSet;
        }
        delete agentLastQueuedSigRef.current[agent.agentId];
        // Push immediately via Instant Live Relay (0 Firestore quota!) so Share Admin gets Admin edits/deletes instantly
        const relayPromise = relayPushAdminAgentSheet({
          agencyId: agent.agencyId,
          agentId: agent.agentId,
          agentName: agent.name,
          date: liveState.date,
          sellerNames: liveSellers,
          itemOptions: liveState.config.itemOptions,
          limitThreshold: liveState.config.limitThreshold,
          entries1PM: out1,
          entries6PM: out6,
          entries8PM: out8,
          changedSessions,
        });
        if (isFirestoreQuotaCooldownActive()) {
          void relayPromise.finally(() => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === effectiveOutSig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            if (agentPushTimersRef.current[agent.agentId] === undefined) {
              adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
            }
          });
          return;
        }
        void pushAdminAgentSheetSyncCloud(
          adminUid,
          ownerUid,
          adminUids,
          agent,
          liveState.date,
          liveSellers,
          liveState.config.itemOptions,
          liveState.config.limitThreshold,
          out1,
          out6,
          out8,
          true,
          changedSessions
        )
          .then(() => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === effectiveOutSig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            agentPushRetryCountRef.current[agent.agentId] = 0;
            if (agentPushTimersRef.current[agent.agentId] === undefined) {
              adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
            }
            // Keep BOTH adminExplicitlyDeletedAgentRowsRef AND adminEditedAgentRowsRef alive for 120s
            // (TTL pruned in live merge) so a delayed/in-flight save from Share Admin's phone can NEVER
            // resurrect Admin-cleared rows OR revert Admin-edited rows!
          })
          .catch((err) => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === effectiveOutSig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            if (isFirestoreQuotaExceededError(err)) {
              // Relay already delivered Admin's edit/delete to Share Admin; don't revert local sig on quota block!
              adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
              return;
            }
            // Restore remote sig so the next sync / retry KNOWS the delete/edit did NOT land in Firestore!
            if (changedSessions.length > 0 && lastCloudAgentSheetSigRef.current[agent.agentId] === outSig) {
              lastCloudAgentSheetSigRef.current[agent.agentId] = remoteSigNow;
            }
            if (changedSessions.length > 0 && lastAdminAgentPushSigRef.current[agent.agentId] === outSig) {
              delete lastAdminAgentPushSigRef.current[agent.agentId];
            }
            console.error('[KK Agency] Agent sheet sync push failed, scheduling retry:', agent.name, err);
            const attempt = (agentPushRetryCountRef.current[agent.agentId] || 0) + 1;
            agentPushRetryCountRef.current[agent.agentId] = attempt;
            if (attempt <= 4 && !isFirestoreQuotaCooldownActive()) {
              agentPushTimersRef.current[agent.agentId] = window.setTimeout(() => {
                pushSingleAgentNow(agent.agentId);
              }, Math.min(12000, attempt * 2500));
            }
          });
      } else {
        inFlightAgentPushSigRef.current[agent.agentId] = sig;
        lastCloudAgentSheetSigRef.current[agent.agentId] = sig;
        lastAdminAgentPushSigRef.current[agent.agentId] = sig;
        delete agentLastQueuedSigRef.current[agent.agentId];
        const relayCreatePromise = relayPushAdminAgentSheet({
          agencyId: agent.agencyId,
          agentId: agent.agentId,
          agentName: agent.name,
          date: liveState.date,
          sellerNames: liveSellers,
          itemOptions: liveState.config.itemOptions,
          limitThreshold: liveState.config.limitThreshold,
          entries1PM: sliced['1PM'],
          entries6PM: sliced['6PM'],
          entries8PM: sliced['8PM'],
          changedSessions: ['1PM', '6PM', '8PM'],
        });
        if (isFirestoreQuotaCooldownActive()) {
          void relayCreatePromise.finally(() => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === sig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
          });
          return;
        }
        void pushAdminAgentSheetSyncCloud(
          adminUid,
          ownerUid,
          adminUids,
          agent,
          liveState.date,
          liveSellers,
          liveState.config.itemOptions,
          liveState.config.limitThreshold,
          sliced['1PM'],
          sliced['6PM'],
          sliced['8PM'],
          false
        )
          .then(() => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === sig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            agentPushRetryCountRef.current[agent.agentId] = 0;
            adminPendingRemoteMutationAgentsRef.current.delete(agent.agentId);
          })
          .catch((err) => {
            if (inFlightAgentPushSigRef.current[agent.agentId] === sig) {
              delete inFlightAgentPushSigRef.current[agent.agentId];
            }
            delete lastCloudAgentSheetSigRef.current[agent.agentId];
            delete lastAdminAgentPushSigRef.current[agent.agentId];
            console.error('[KK Agency] Agent sheet create push failed:', agent.name, err);
          });
      }
    };

    flushAgentSheetSyncNowRef.current = (targetAgentId?: string) => {
      if (targetAgentId) {
        if (
          agentPushTimersRef.current[targetAgentId] !== undefined ||
          adminPendingRemoteMutationAgentsRef.current.has(targetAgentId)
        ) {
          pushSingleAgentNow(targetAgentId);
        }
        return;
      }
      const ids = new Set<string>([
        ...Object.keys(agentPushTimersRef.current),
        ...Array.from(adminPendingRemoteMutationAgentsRef.current),
      ]);
      for (const aid of ids) {
        pushSingleAgentNow(aid);
      }
    };

    for (const agent of cloudAgents) {
      const remoteSheet = sheetByAgentId.get(agent.agentId);
      const isRemoteOlderDate = Boolean(
        remoteSheet?.date && currState.date && remoteSheet.date < currState.date
      );
      const rem1 = remoteSheet
        ? sanitizeSheetEntriesForCloud(remoteSheet.entries1PM || [], undefined, AGENT_SHEET_MAX_ROWS)
        : [];
      const rem6 = remoteSheet
        ? sanitizeSheetEntriesForCloud(remoteSheet.entries6PM || [], undefined, AGENT_SHEET_MAX_ROWS)
        : [];
      const rem8 = remoteSheet
        ? sanitizeSheetEntriesForCloud(remoteSheet.entries8PM || [], undefined, AGENT_SHEET_MAX_ROWS)
        : [];
      const hasPriorArchivedRemoteRows = Boolean(
        remoteSheet &&
          (filterRemoteAgentRowsByArchive(agent.agentId, rem1, currPriorArchivedAgentIds).hadArchived ||
            filterRemoteAgentRowsByArchive(agent.agentId, rem6, currPriorArchivedAgentIds).hadArchived ||
            filterRemoteAgentRowsByArchive(agent.agentId, rem8, currPriorArchivedAgentIds).hadArchived)
      );
      const hasAdminAgentMutation =
        adminPendingRemoteMutationAgentsRef.current.has(agent.agentId) ||
        hasPriorArchivedRemoteRows;
      // Always allow Main Admin's explicit edits/deletes even on paused Share Admins!
      if (!agent.active && !isRemoteOlderDate && !hasAdminAgentMutation) continue;
      const sliced = extractAgentSlice(agent.agentId, currState.entries, currPriorArchivedAgentIds);
      const sig = isRemoteOlderDate
        ? serializeFullSheetCanonical([], [], [])
        : serializeFullSheetCanonical(sliced['1PM'], sliced['6PM'], sliced['8PM']);
      let needsPush = false;
      if (remoteSheet) {
        const rowsChanged =
          serializeSheetEntriesCanonical(sliced['1PM']) !== serializeSheetEntriesCanonical(rem1) ||
          serializeSheetEntriesCanonical(sliced['6PM']) !== serializeSheetEntriesCanonical(rem6) ||
          serializeSheetEntriesCanonical(sliced['8PM']) !== serializeSheetEntriesCanonical(rem8);
        const metaChanged =
          remoteSheet.date !== currState.date ||
          JSON.stringify(remoteSheet.sellerNames || []) !== JSON.stringify(sellerNamesList) ||
          JSON.stringify(remoteSheet.itemOptions || []) !== JSON.stringify(itemsList) ||
          remoteSheet.limitThreshold !== limitVal;
        needsPush =
          isRemoteOlderDate ||
          hasPriorArchivedRemoteRows ||
          metaChanged ||
          (rowsChanged && hasAdminAgentMutation);
      } else {
        needsPush = true;
      }

      if (!needsPush) continue;
      const queuedKey = `${currState.date}::${sellerNamesList.join(',')}::${limitVal}::${hasPriorArchivedRemoteRows ? 'P' : hasAdminAgentMutation ? 'M' : 'B'}::${sig}`;
      if (
        agentPushTimersRef.current[agent.agentId] !== undefined &&
        agentLastQueuedSigRef.current[agent.agentId] === queuedKey
      ) {
        continue;
      }
      if (agentPushTimersRef.current[agent.agentId] !== undefined) {
        window.clearTimeout(agentPushTimersRef.current[agent.agentId]);
      }
      agentLastQueuedSigRef.current[agent.agentId] = queuedKey;
      const agentDebounceMs =
        isRemoteOlderDate || hasPriorArchivedRemoteRows
          ? 200
          : hasAdminAgentMutation
            ? 300
            : 1000;
      agentPushTimersRef.current[agent.agentId] = window.setTimeout(() => {
        pushSingleAgentNow(agent.agentId);
      }, agentDebounceMs);
    }

    const flushPendingAgentsOnLeave = (forceAll: boolean) => {
      const now = Date.now();
      const allowBackgroundFlush = forceAll || now - lastAgentVisFlushAtRef.current >= 1000;
      const pendingIds = Object.keys(agentPushTimersRef.current);
      let flushedBackground = false;
      for (const aid of pendingIds) {
        const isPriorityMutation = adminPendingRemoteMutationAgentsRef.current.has(aid);
        if (isPriorityMutation || allowBackgroundFlush) {
          pushSingleAgentNow(aid);
          if (!isPriorityMutation) flushedBackground = true;
        }
      }
      if (flushedBackground) {
        lastAgentVisFlushAtRef.current = now;
      }
    };
    const handleAgentVisibilityLeave = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingAgentsOnLeave(false);
      }
    };
    const handleAgentPageHide = () => flushPendingAgentsOnLeave(true);
    document.addEventListener('visibilitychange', handleAgentVisibilityLeave);
    window.addEventListener('pagehide', handleAgentPageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleAgentVisibilityLeave);
      window.removeEventListener('pagehide', handleAgentPageHide);
    };
  }, [
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    cloudAgents,
    cloudAgentSheets,
    isAdminRestoredView,
    state.entries,
    state.date,
    state.sellers,
    state.extraNames,
    state.config.itemOptions,
    state.config.limitThreshold,
    state.history,
    state.recycleBin,
    collectPriorArchivedAgentRowIds,
  ]);

  // Admin -> agentSync/preview (ONLY runs when >= 1 active Entry Agent exists — 0 reads/writes otherwise!)
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      dayCloseSyncingRef.current ||
      isFirestoreQuotaCooldownActive()
    ) {
      return;
    }
    const activeAgents = cloudAgents.filter((a) => a.active);
    if (activeAgents.length === 0) {
      return;
    }
    const adminUid = authUser.uid;
    const ownerUid = cloudAgencyRef.current?.ownerUid || cloudSession.ownerUid;
    const adminUids = cloudAgencyRef.current?.adminUids || [ownerUid];
    // When only 1 Entry Agent is active, exclude their own agent:: rows so Agent typing triggers 0 preview writes!
    const excludeAgentId = activeAgents.length === 1 ? activeAgents[0].agentId : undefined;
    const p1 = packRowsForAgentPreview(state.entries['1PM'] || [], excludeAgentId);
    const p6 = packRowsForAgentPreview(state.entries['6PM'] || [], excludeAgentId);
    const p8 = packRowsForAgentPreview(state.entries['8PM'] || [], excludeAgentId);
    const sig = `${state.date}::${excludeAgentId || '*'}::${p1}::${p6}::${p8}`;
    const cacheKey = `kk-agent-preview-sig:v2:${cloudSession.agencyId}`;
    if (!lastAgentPreviewSigRef.current) {
      try {
        const persisted = window.localStorage.getItem(cacheKey);
        if (persisted) lastAgentPreviewSigRef.current = persisted;
      } catch {
        // ignore storage errors
      }
    }
    if (sig === lastAgentPreviewSigRef.current) return;

    // Detect which specific sessions changed since last push to avoid re-uploading unchanged sessions
    const prevParts = lastAgentPreviewSigRef.current.split('::');
    const prevDate = prevParts[0] || '';
    const prevExcl = prevParts[1] || '';
    const changedSessions: SessionId[] | undefined =
      prevParts.length >= 5 && prevDate === state.date && prevExcl === (excludeAgentId || '*')
        ? (['1PM', '6PM', '8PM'] as SessionId[]).filter((sid, idx) => {
            const currVal = sid === '1PM' ? p1 : sid === '6PM' ? p6 : p8;
            return currVal !== prevParts[2 + idx];
          })
        : undefined;

    let timer: number | null = null;
    const flushPreviewNow = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (
        dayCloseSyncingRef.current ||
        isAdminRestoredViewRef.current ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      const liveEntries = latestStateRef.current.entries;
      const liveDate = latestStateRef.current.date;
      const lp1 = packRowsForAgentPreview(liveEntries['1PM'] || [], excludeAgentId);
      const lp6 = packRowsForAgentPreview(liveEntries['6PM'] || [], excludeAgentId);
      const lp8 = packRowsForAgentPreview(liveEntries['8PM'] || [], excludeAgentId);
      const liveSig = `${liveDate}::${excludeAgentId || '*'}::${lp1}::${lp6}::${lp8}`;
      if (liveSig === lastAgentPreviewSigRef.current) return;
      lastAgentPreviewSigRef.current = liveSig;
      void syncAdminAgentPreviewCloud(
        adminUid,
        ownerUid,
        adminUids,
        liveDate,
        liveEntries,
        cloudSession.agencyId,
        { excludeAgentId, changedSessions }
      )
        .then(() => {
          try {
            window.localStorage.setItem(cacheKey, liveSig);
          } catch {
            // ignore storage errors
          }
        })
        .catch(() => {
          lastAgentPreviewSigRef.current = '';
        });
    };

    const previewDebounceMs = 20000;
    timer = window.setTimeout(flushPreviewNow, previewDebounceMs);

    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    cloudSession,
    authUser,
    cloudHydrated,
    adminVaultHydrated,
    cloudAgents,
    isAdminRestoredView,
    state.entries,
    state.date,
  ]);

  // Admin Handoff & Multi-Level Lineage Backfill: keep parentMasterUid, ancestorMasterIds,
  // and ancestorMasterUids updated on every Sub-Seller (L2, L3, L4, L5+) and their sheets
  // so every ancestor Agent/Master in the chain receives live entries immediately.
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudHydrated ||
      cloudParties.length === 0 ||
      isFirestoreQuotaCooldownActive()
    ) {
      return;
    }
    const adminUid = authUser.uid;
    const privateIds = new Set(cloudPrivates.map((pr) => pr.partyId));
    const sheetByPartyId = new Map<string, CloudPartySheetDoc>();
    for (const s of cloudSheets) {
      sheetByPartyId.set(s.partyId, s);
    }

    const sameList = (a?: string[], b?: string[]): boolean => {
      const la = a || [];
      const lb = b || [];
      if (la.length !== lb.length) return false;
      for (let i = 0; i < la.length; i++) {
        if (la[i] !== lb[i]) return false;
      }
      return true;
    };

    for (const sub of cloudParties) {
      if (!sub.parentMasterId) continue;
      const lineage = computeFullAncestorChainFromParties(sub, cloudParties);
      const sheet = sheetByPartyId.get(sub.partyId);

      const partyNeedsUpdate =
        (sub.parentMasterUid || '') !== lineage.parentMasterUid ||
        !sameList(sub.ancestorMasterIds, lineage.ancestorMasterIds) ||
        !sameList(sub.ancestorMasterUids, lineage.ancestorMasterUids);

      const sheetNeedsUpdate = Boolean(
        sheet &&
          ((sheet.parentMasterUid || '') !== lineage.parentMasterUid ||
            !sameList(sheet.ancestorMasterIds, lineage.ancestorMasterIds) ||
            !sameList(sheet.ancestorMasterUids, lineage.ancestorMasterUids))
      );

      if (!partyNeedsUpdate && !sheetNeedsUpdate) continue;

      const attemptSig = `${lineage.parentMasterUid}|${lineage.ancestorMasterIds.join(',')}|${lineage.ancestorMasterUids.join(',')}|${Boolean(sheet)}`;
      if (attemptedLineageSigRef.current[sub.partyId] === attemptSig) continue;
      attemptedLineageSigRef.current[sub.partyId] = attemptSig;

      void syncSubSellerChainLineage(
        adminUid,
        sub,
        lineage,
        privateIds.has(sub.partyId),
        Boolean(sheet)
      ).catch(() => {});
    }
  }, [cloudSession, authUser, cloudHydrated, cloudParties, cloudPrivates, cloudSheets]);

  const handleAdminGoogleSignIn = async () => {
    setCloudBusy(true);
    setCloudError('');
    try {
      // Reuse already-signed-in verified Google account without triggering a popup if possible;
      // never reuse an Anonymous Seller session for Admin login.
      let user = auth.currentUser;
      if (!user || user.isAnonymous) {
        const cred = await signInWithPopup(auth, googleProvider, popupRedirectResolver);
        user = cred.user;
      }
      const resolved = await loadUserCloudSession(user.uid, user.email);
      if (resolved.kind === 'seller') {
        setCloudSession(resolved);
        writeCachedCloudSession({
          uid: user.uid,
          kind: 'seller',
          agencyId: resolved.agencyId,
          partyId: resolved.partyId,
        });
        setSellerIdsOpen(false);
        return;
      }
      const agencyDoc = await bootstrapAdminAgency(user.uid, latestStateRef.current);
      setCloudAgency(agencyDoc);
      writeDevicePortalMode('admin');
      setDevicePortalMode('admin');
      setCloudSession({
        kind: 'admin',
        agencyId: agencyDoc.agencyId,
        ownerUid: agencyDoc.ownerUid,
      });
      writeCachedCloudSession({
        uid: user.uid,
        kind: 'admin',
        agencyId: agencyDoc.agencyId,
        ownerUid: agencyDoc.ownerUid,
      });
      setSellerLoginMode(false);
      clearLoginQueryParams();
      AppSounds.success();
      showToast('Admin Cloud Sync Activated — Auto-Login Saved!');
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    } finally {
      setCloudBusy(false);
    }
  };

  const handleCloudSignOut = async () => {
    const wasSellerSession = cloudSession.kind === 'seller' || devicePortalMode === 'seller';
    const wasAgentSession = cloudSession.kind === 'agent' || devicePortalMode === 'agent';
    setCloudBusy(true);
    try {
      // Immediately record logout close timestamp BEFORE signOut(auth) so Admin/Master
      // sees "Last open" instead of "Open Now" within 1 second.
      if (cloudSession.kind === 'seller' && cloudSession.partyId) {
        await recordPartyAppClose(cloudSession.agencyId, cloudSession.partyId).catch(() => {});
      } else if (cloudSession.kind === 'agent' && cloudSession.agentId) {
        await recordAgentAppClose(cloudSession.agencyId, cloudSession.agentId).catch(() => {});
      }
      clearCachedCloudSession();
      updateAdminRestoredMode(null);
      await signOut(auth);
      setCloudSession({ kind: 'none' });
      setCloudAgency(null);
      setCloudParties([]);
      setCloudPrivates([]);
      setCloudSheets([]);
      setCloudAgents([]);
      setCloudAgentSheets([]);
      setAdminVaultHydrated(false);
      wasFreshLocalBootRef.current = false;
      hasLocalSellerMutationRef.current = false;
      clearAllPendingSellerSync();
      adminChunkSigsRef.current = {};
      adminChunkIdsRef.current = new Set();
      adminArchiveSigsRef.current = {};
      adminArchiveDocIdsRef.current = new Set();
      lastCloudAgentSheetSigRef.current = {};
      lastAdminAgentPushSigRef.current = {};
      lastAgentPreviewSigRef.current = '';
      lastPrivateConfigSigRef.current = '';
      setAdminPreviewParty(null);
      setAdminPreviewAgent(null);
      clearLoginQueryParams();
      if (wasAgentSession) {
        writeDevicePortalMode('agent');
        setDevicePortalMode('agent');
        setSellerLoginMode(false);
      } else if (wasSellerSession) {
        writeDevicePortalMode('seller');
        setDevicePortalMode('seller');
        setSellerLoginMode(true);
      } else {
        setSellerLoginMode(false);
      }
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSavePublicAnnouncement = async (input: {
    active: boolean;
    kind: CloudAnnouncementKind;
    title: string;
    message: string;
    imageDataUrl?: string;
    imageDataUrls?: string[];
  }) => {
    if (cloudSession.kind !== 'admin' || !authUser) {
      setAnnouncementError('Pehle Admin Google Sign-In karein.');
      return;
    }
    setAnnouncementBusy(true);
    setAnnouncementError('');
    try {
      const saved = await savePublicAnnouncementCloud(
        authUser.uid,
        cloudSession.agencyId,
        cloudSession.ownerUid,
        input
      );
      setPublicAnnouncement(saved);
      AppSounds.success();
      if (saved.active) {
        showToast('Advertisement / Message sabhi App, Link, Master & Sub-Master par LIVE ho gaya!');
        setAnnouncementModalOpen(false);
      } else {
        showToast('Advertisement hide / clear kar diya gaya.');
      }
    } catch (err) {
      setAnnouncementError(formatFirebaseAuthError(err));
    } finally {
      setAnnouncementBusy(false);
    }
  };

  const handleLoginWithIdPassword = async (loginId: string, password: string) => {
    claimInFlightRef.current = true;
    setCloudBusy(true);
    setCloudError('');
    try {
      // Direct ID + Password Login using Firebase Anonymous Auth (zero email, zero Google popup)
      const { anonUser, claimed } = await withNetworkTimeout(
        (async () => {
          const user = await ensureAnonymousSellerAuth();
          const claimResult = await loginSellerWithIdPassword(user.uid, loginId, password);
          return { anonUser: user, claimed: claimResult };
        })(),
        22000,
        'NETWORK_TIMEOUT: Login server se response nahi aaya. Internet check karke dubara Login dabayein.'
      );
      const cleanNormalizedLoginId = normalizeLoginId(loginId);
      writePartyLoginIdCache(claimed.agencyId, claimed.partyId, cleanNormalizedLoginId);
      clearLoginQueryParams();
      writeDevicePortalMode('seller');
      setDevicePortalMode('seller');
      setCloudSession({
        kind: 'seller',
        agencyId: claimed.agencyId,
        partyId: claimed.partyId,
      });
      writeCachedCloudSession({
        uid: anonUser.uid,
        kind: 'seller',
        agencyId: claimed.agencyId,
        partyId: claimed.partyId,
        loginId: cleanNormalizedLoginId,
      });
      setActiveSellerResume(null);
      setSellerLoginMode(false);
      AppSounds.welcomeMaster();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('NETWORK_TIMEOUT') || msg.toLowerCase().includes('offline')) {
        void recoverFirestoreNetwork();
      }
      setCloudError(formatFirebaseAuthError(err));
    } finally {
      claimInFlightRef.current = false;
      setCloudBusy(false);
    }
  };

  const handleCreateAgent = async (agentName: string) => {
    if (cloudSession.kind !== 'admin' || !authUser) return;
    setCloudError('');
    try {
      const ownerUid = cloudAgencyRef.current?.ownerUid || cloudSession.ownerUid;
      const adminUids = cloudAgencyRef.current?.adminUids || [ownerUid];
      const created = await createAgentAccountCloud(
        authUser.uid,
        ownerUid,
        adminUids,
        agentName,
        latestStateRef.current.date,
        availableNames,
        latestStateRef.current.config.itemOptions,
        latestStateRef.current.config.limitThreshold
      );
      showToast(`Entry Agent "${created.name}" Link Ready! Copy ya WhatsApp par share karein.`);
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    }
  };

  const handleToggleAgentActive = async (agent: CloudAgentDoc, nextActive: boolean) => {
    setCloudError('');
    try {
      await toggleAgentActiveCloud(agent, nextActive);
      showToast(
        nextActive
          ? `${agent.name} Entry Link Resume ho gaya`
          : `${agent.name} Entry Link Pause ho gaya`
      );
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    }
  };

  const handleResetAgentKey = async (agent: CloudAgentDoc) => {
    if (!authUser) return;
    setCloudError('');
    try {
      await resetAgentAccessKeyCloud(authUser.uid, agent);
      showToast(`${agent.name} ke liye naya Share Link ban gaya (purana link band)`);
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    }
  };

  const handleDeleteAgent = async (agent: CloudAgentDoc) => {
    setCloudError('');
    try {
      // Unwrap agent:: prefix on already-entered rows so Admin never loses staff's submitted numbers
      const agentPrefix = `agent::${agent.agentId}::`;
      setState((prev) => {
        const unwrapSession = (rows: TicketEntryRow[]) =>
          rows.map((r) =>
            r.id.startsWith(agentPrefix) ? { ...r, id: r.id.slice(agentPrefix.length) || r.id } : r
          );
        return {
          ...prev,
          entries: {
            '1PM': unwrapSession(prev.entries['1PM']),
            '6PM': unwrapSession(prev.entries['6PM']),
            '8PM': unwrapSession(prev.entries['8PM']),
          },
        };
      });
      await deleteAgentCloud(agent);
      showToast(`${agent.name} Entry Agent delete ho gaya`);
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    }
  };

  const handleTogglePartyChainRole = async (
    party: CloudPartyDoc,
    nextRole: 'master' | 'client'
  ) => {
    setCloudError('');
    try {
      await toggleSellerChainRole(party, nextRole);
      showToast(
        nextRole === 'master'
          ? `${party.name}: Chain System ON (ab aage Sub-Seller ID de sakta hai)`
          : `${party.name}: Chain System OFF (Direct Seller only)`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to update Chain role.');
    }
  };

  const handleTogglePartyActive = async (party: CloudPartyDoc, nextActive: boolean) => {
    setCloudError('');
    try {
      await toggleSellerPartyActive(party, nextActive);
      showToast(
        nextActive
          ? `${party.name} ID Resume ho gaya`
          : `${party.name} ID Pause ho gaya`
      );
    } catch (err) {
      setCloudError(formatFirebaseAuthError(err));
    }
  };

  const handleResetPartyKey = async (party: CloudPartyDoc) => {
    if (!authUser) return;
    setCloudError('');
    try {
      const exists = cloudSheetsRef.current.some((s) => s.partyId === party.partyId);
      const existingPriv = cloudPrivatesRef.current.find((pr) => pr.partyId === party.partyId);
      const updated = await resetSellerAccessKey(authUser.uid, party, exists, existingPriv);
      void refreshAdminPrivatesRef.current?.(true);
      showToast(
        `${party.name} New Password ready — ID: ${updated.loginId} · Pass: ${updated.loginPassword}`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to reset Password.');
    }
  };

  const handleUpdatePartyCredentials = async (
    party: CloudPartyDoc,
    loginId: string,
    loginPassword: string
  ) => {
    if (!authUser) return;
    setCloudError('');
    try {
      const exists = cloudSheetsRef.current.some((s) => s.partyId === party.partyId);
      const existingPriv = cloudPrivatesRef.current.find((pr) => pr.partyId === party.partyId);
      const updated = await updatePartyLoginCredentials(
        authUser.uid,
        party,
        existingPriv,
        loginId,
        loginPassword,
        exists,
        false
      );
      void refreshAdminPrivatesRef.current?.(true);
      showToast(`${party.name} updated — ID: ${updated.loginId} · Pass: ${updated.loginPassword}`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to update Login ID & Password.');
      throw err;
    }
  };

  const handleEnableChainAll = async () => {
    if (cloudSession.kind !== 'admin') return;
    const targets = cloudPartiesRef.current.filter(
      (p) => !p.parentMasterId && p.role !== 'master'
    );
    if (targets.length === 0) {
      showToast('All direct Sellers already have Master Chain ON');
      return;
    }
    setCloudBusy(true);
    setCloudError('');
    try {
      await Promise.all(targets.map((party) => toggleSellerChainRole(party, 'master')));
      AppSounds.success();
      showToast(`Chain System ON enabled for ${targets.length} Master Seller(s)`);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to enable Chain for all.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleCreateSubSellerForMaster = async (
    parentMaster: CloudPartyDoc,
    subInput: { name: string; rate: number; mobile: string; allowChain: boolean }
  ) => {
    if (!authUser) return;
    setCloudError('');
    try {
      const usedLoginIds = new Set(
        cloudPrivatesRef.current
          .map((pr) => (pr.loginId || '').trim().toUpperCase())
          .filter(Boolean)
      );
      const created = await createSubSellerForMasterByAdmin(
        authUser.uid,
        parentMaster,
        subInput,
        latestStateRef.current.date,
        cloudPartiesRef.current,
        usedLoginIds
      );
      void refreshAdminPrivatesRef.current?.(true);
      showToast(
        `${created.name} under ${parentMaster.name} — ID: ${created.loginId} · Pass: ${created.loginPassword}`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to assign Sub-Seller ID.');
      throw err;
    }
  };

  const handleDeleteSubParty = async (subParty: CloudPartyDoc) => {
    setCloudError('');
    try {
      // Collect the target sub-seller plus any nested L3+ descendants so no orphans remain
      const all = cloudPartiesRef.current;
      const toDelete: CloudPartyDoc[] = [];
      const visited = new Set<string>();
      const queue: CloudPartyDoc[] = [subParty];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (visited.has(curr.partyId)) continue;
        visited.add(curr.partyId);
        toDelete.push(curr);
        for (const candidate of all) {
          if (candidate.parentMasterId === curr.partyId && !visited.has(candidate.partyId)) {
            queue.push(candidate);
          }
        }
      }

      for (const node of toDelete) {
        await deleteSubSellerParty(node);
        delete lastCloudSheetSigRef.current[node.partyId];
        delete subSheetMergedSigRef.current[node.partyId];
      }

      const prefixes = toDelete.map((n) => `sub::${n.partyId}::`);
      setState((prev) => {
        const stripSession = (rows: TicketEntryRow[]) =>
          normalizeRowsKeepOneTrailing(
            rows.filter((r) => !prefixes.some((pf) => r.id.startsWith(pf)))
          );
        return {
          ...prev,
          entries: {
            '1PM': stripSession(prev.entries['1PM']),
            '6PM': stripSession(prev.entries['6PM']),
            '8PM': stripSession(prev.entries['8PM']),
          },
        };
      });

      AppSounds.remove();
      showToast(
        toDelete.length > 1
          ? `Deleted ${subParty.name} and ${toDelete.length - 1} nested Sub-Seller(s)`
          : `Deleted Sub-Seller ${subParty.name}`
      );
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Failed to delete Sub-Seller.');
    }
  };

  // Recover from IndexedDB & Permanent Seller Vault if newer than localStorage
  useEffect(() => {
    let cancelled = false;

    const syncFromNewestStore = async () => {
      const lsEnv = readLocalStorageEnvelope();
      const idbEnv = await readIndexedDbEnvelope();
      const lsVault = readPermanentSellersLocal();
      const idbVault = await readPermanentSellersIdb();
      if (cancelled) return;

      const bootTombstones = readDeletedArchiveTombstones();
      const bootBinnedIds = readBinnedArchiveIdSet();
      const bootNowMs = Date.now();
      const unionSnapsById = (
        primary: DaySnapshot[] | undefined,
        secondary: DaySnapshot[] | undefined
      ): DaySnapshot[] => {
        const byId = new Map<string, DaySnapshot>();
        for (const s of primary || []) {
          if (!s || !s.id) continue;
          if (isSnapshotTombstoned(s, bootTombstones)) continue;
          byId.set(s.id, s);
        }
        for (const s of secondary || []) {
          if (!s || !s.id || byId.has(s.id)) continue;
          if (isSnapshotTombstoned(s, bootTombstones)) continue;
          byId.set(s.id, s);
        }
        return Array.from(byId.values()).sort((a, b) =>
          String(b.savedAt || '').localeCompare(String(a.savedAt || ''))
        );
      };

      const countEnvFilledRows = (entriesObj: AppState['entries'] | undefined): number => {
        if (!entriesObj) return 0;
        let count = 0;
        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          const rows = entriesObj[sid] || [];
          for (let i = 0; i < rows.length; i += 1) {
            if (!isRowBlank(rows[i])) count += 1;
          }
        }
        return count;
      };

      const lsFilled = countEnvFilledRows(lsEnv?.state?.entries);
      const idbFilled = countEnvFilledRows(idbEnv?.state?.entries);
      const liveFilled = countEnvFilledRows(latestStateRef.current.entries);

      let winner = lsEnv;
      // HARD DATA-LOSS SHIELD: Prefer IndexedDB whenever:
      // 1) localStorage truncated entries or had 0 entries while IndexedDB has saved rows, OR
      // 2) IndexedDB is newer, OR
      // 3) localStorage truncated history and IndexedDB is at least as fresh.
      if (
        idbEnv &&
        (!winner ||
          Boolean(lsEnv?.entriesTruncated) ||
          (lsFilled === 0 && idbFilled > 0 && idbEnv.updatedAt >= (lsEnv?.updatedAt || 0) - 5000) ||
          idbEnv.updatedAt > winner.updatedAt ||
          (Boolean(lsEnv?.historyTruncated) && idbEnv.updatedAt >= winner.updatedAt))
      ) {
        winner = idbEnv;
      }

      let newestVault = lsVault;
      if (idbVault && (!newestVault || idbVault.updatedAt > newestVault.updatedAt)) {
        newestVault = idbVault;
      }

      const winnerFilled = countEnvFilledRows(winner?.state?.entries);
      // NEVER let an older IndexedDB/localStorage shell overwrite live user pastes/edits
      // or overwrite newer in-memory Admin rows (note: historyTruncated is handled safely in the else branch!).
      const shouldApplyWinner =
        !hasLocalMutatedSinceBootRef.current &&
        Boolean(winner) &&
        !(liveFilled > 0 && winnerFilled === 0 && Boolean(winner?.entriesTruncated || winner?.historyTruncated)) &&
        (winner!.updatedAt > lastSavedAtRef.current ||
          (winner === idbEnv &&
            winner!.updatedAt >= (lsEnv?.updatedAt || 0) &&
            (Boolean(lsEnv?.entriesTruncated) || (liveFilled === 0 && idbFilled > 0))));

      if (winner && shouldApplyWinner) {
        const normalized = normalizeLoadedState(winner.state);
        const restoredSellers =
          newestVault && newestVault.sellers.length > 0
            ? mergeWithPermanentSellers(normalized.sellers, newestVault.sellers)
            : normalized.sellers;
        const rawMergedHistory = idbEnv
          ? unionSnapsById(normalized.history, idbEnv.state.history)
          : unionSnapsById(normalized.history, []);
        const rawMergedBin = idbEnv
          ? unionSnapsById(normalized.recycleBin, idbEnv.state.recycleBin)
          : unionSnapsById(normalized.recycleBin, []);
        // Move 7-day-old or locally binned history records into Recycle Bin cleanly
        const bootRefDate = normalized.date || '';
        const movedToBin = rawMergedHistory
          .filter(
            (h) => bootBinnedIds.has(h.id) || isArchiveSnapshotExpired(h, bootNowMs, bootRefDate)
          )
          .map((h) => {
            addBinnedArchiveId(h.id);
            return { ...h, deletedAt: h.deletedAt || new Date(bootNowMs).toISOString() };
          });
        const mergedHistory = rawMergedHistory.filter(
          (h) => !bootBinnedIds.has(h.id) && !isArchiveSnapshotExpired(h, bootNowMs, bootRefDate)
        );
        const mergedRecycleBin = unionSnapsById(rawMergedBin, movedToBin);
        const nextNormalized: AppState = {
          ...normalized,
          sellers: restoredSellers,
          history: mergedHistory,
          recycleBin: mergedRecycleBin,
        };
        latestStateRef.current = nextNormalized;
        lastSavedAtRef.current = Math.max(winner.updatedAt, lastSavedAtRef.current);
        writeLocalStorageSafe(nextNormalized, lastSavedAtRef.current);
        void writeIndexedDbEnvelope(nextNormalized, lastSavedAtRef.current);
        if (restoredSellers.length > 0) {
          writePermanentSellers(restoredSellers, lastSavedAtRef.current);
        }
        setRawState(nextNormalized);
      } else {
        // Even if localStorage matched IndexedDB's timestamp, always recover any full archives
        // or recycleBin records stored in IndexedDB that localStorage trimmed for size/quota
        // (while NEVER resurrecting tombstoned permanently-deleted archives!).
        const curr = latestStateRef.current;
        const currRefDate = curr.date || '';
        const idbHistory = Array.isArray(idbEnv?.state?.history) ? idbEnv.state.history : [];
        const idbBin = Array.isArray(idbEnv?.state?.recycleBin) ? idbEnv.state.recycleBin : [];
        const missingHistory = idbHistory.filter(
          (ih) =>
            ih &&
            ih.id &&
            !isArchiveSnapshotExpired(ih, bootNowMs, currRefDate) &&
            !isSnapshotTombstoned(ih, bootTombstones) &&
            !bootBinnedIds.has(ih.id) &&
            !curr.history.some((ch) => ch.id === ih.id) &&
            !(curr.recycleBin || []).some((cb) => cb.id === ih.id)
        );
        const missingBin = [
          ...idbBin,
          ...idbHistory
            .filter(
              (ih) =>
                ih &&
                ih.id &&
                (bootBinnedIds.has(ih.id) || isArchiveSnapshotExpired(ih, bootNowMs, currRefDate))
            )
            .map((ih) => {
              addBinnedArchiveId(ih.id);
              return { ...ih, deletedAt: ih.deletedAt || new Date(bootNowMs).toISOString() };
            }),
        ].filter(
          (ib) =>
            ib &&
            ib.id &&
            !isSnapshotTombstoned(ib, bootTombstones) &&
            !(curr.recycleBin || []).some((cb) => cb.id === ib.id) &&
            !curr.history.some((ch) => ch.id === ib.id)
        );
        const mergedSellers =
          newestVault && newestVault.sellers.length > 0
            ? mergeWithPermanentSellers(curr.sellers, newestVault.sellers)
            : curr.sellers;
        const sellersAdded = mergedSellers.length > curr.sellers.length;

        if (missingHistory.length > 0 || missingBin.length > 0 || sellersAdded) {
          const ts = Math.max(
            lastSavedAtRef.current,
            newestVault?.updatedAt || 0,
            idbEnv?.updatedAt || 0
          );
          const recovered: AppState = {
            ...curr,
            sellers: mergedSellers,
            history:
              missingHistory.length > 0
                ? unionSnapsById(curr.history, missingHistory)
                : curr.history,
            recycleBin:
              missingBin.length > 0
                ? unionSnapsById(curr.recycleBin, missingBin)
                : curr.recycleBin,
          };
          latestStateRef.current = recovered;
          lastSavedAtRef.current = ts;
          writeLocalStorageSafe(recovered, ts);
          void writeIndexedDbEnvelope(recovered, ts);
          setRawState(recovered);
        } else if (!lsEnv && lastSavedAtRef.current > 0) {
          writeLocalStorageSafe(curr, lastSavedAtRef.current);
        }
      }

      if (!cancelled) {
        setLocalIdbReady(true);
      }
    };

    void syncFromNewestStore().catch(() => {
      if (!cancelled) {
        setLocalIdbReady(true);
      }
    });

    const flushCurrent = () => {
      // Preserve true lastSavedAtRef (NEVER artificially bump timestamp ahead of IndexedDB!)
      const ts = lastSavedAtRef.current > 0 ? lastSavedAtRef.current : Date.now();
      lastSavedAtRef.current = ts;
      flushPersistNow();
      if (latestStateRef.current.sellers.length > 0 && !isAdminRestoredViewRef.current) {
        writePermanentSellers(latestStateRef.current.sellers, ts);
      }
      if (Object.keys(readPendingSellerSyncMap()).length > 0) {
        flushSellerCloudSyncNowRef.current();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushCurrent();
      }
      // Note: Do NOT re-read storage on visibilityState === 'visible' in the same live tab;
      // in-memory React state is already the newest source of truth (prevents iOS resume race).
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && !hasLocalMutatedSinceBootRef.current && lastSavedAtRef.current === 0) {
        void syncFromNewestStore();
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if ((e.key === STORAGE_KEY || e.key === PERMANENT_SELLERS_KEY) && !hasLocalMutatedSinceBootRef.current) {
        void syncFromNewestStore();
      }
    };

    window.addEventListener('pagehide', flushCurrent);
    window.addEventListener('beforeunload', flushCurrent);
    window.addEventListener('blur', flushCurrent);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('storage', handleStorage);

    return () => {
      cancelled = true;
      flushCurrent();
      window.removeEventListener('pagehide', flushCurrent);
      window.removeEventListener('beforeunload', flushCurrent);
      window.removeEventListener('blur', flushCurrent);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('storage', handleStorage);
    };
  }, [flushPersistNow]);

  // Core Lottery Calculations — split per session so editing 1PM NEVER recomputes 6PM or 8PM!
  const comp1PM = useMemo(
    () => processSessionRows(state.entries['1PM'], '1PM', state.config),
    [state.entries['1PM'], state.config]
  );
  const comp6PM = useMemo(
    () => processSessionRows(state.entries['6PM'], '6PM', state.config),
    [state.entries['6PM'], state.config]
  );
  const comp8PM = useMemo(
    () => processSessionRows(state.entries['8PM'], '8PM', state.config),
    [state.entries['8PM'], state.config]
  );

  const sessionComputations = useMemo<Record<SessionId, SessionComputation>>(
    () => ({
      '1PM': comp1PM,
      '6PM': comp6PM,
      '8PM': comp8PM,
    }),
    [comp1PM, comp6PM, comp8PM]
  );

  // Defer secondary bill & prize recalculations during rapid 30,000-row sheet entry so typing stays 60fps
  const deferredSessionComputations = useDeferredValue(sessionComputations);

  const parsedWinning = useMemo(
    () => parseWinningNumbers(state.winningRaw),
    [state.winningRaw]
  );

  const hasParsedWinning =
    parsedWinning['1PM'].length > 0 ||
    parsedWinning['6PM'].length > 0 ||
    parsedWinning['8PM'].length > 0;

  const { prizeList, limitPrizeGroups, limitGrandTotal } = useMemo(
    () =>
      hasParsedWinning
        ? generatePrizeAndLimitData(deferredSessionComputations, parsedWinning, state.config)
        : { prizeList: [], limitPrizeGroups: [], limitGrandTotal: 0 },
    [hasParsedWinning, deferredSessionComputations, parsedWinning, state.config]
  );

  const sellerBills = useMemo(
    () =>
      computeSellerBills(
        state.sellers,
        deferredSessionComputations,
        prizeList,
        state.date
      ),
    [state.sellers, deferredSessionComputations, prizeList, state.date]
  );

  const availableNames = useMemo(() => {
    const names = [
      ...state.sellers.map((s) => s.name.trim().toUpperCase()),
      ...state.extraNames.map((n) => n.trim().toUpperCase()),
    ].filter(Boolean);
    return Array.from(new Set(names));
  }, [state.sellers, state.extraNames]);

  const limitPrizeCount = useMemo(
    () => limitPrizeGroups.reduce((acc, g) => acc + g.rows.length, 0),
    [limitPrizeGroups]
  );

  const prizeTotalAmount = useMemo(
    () => prizeList.reduce((sum, p) => sum + p.total, 0),
    [prizeList]
  );

  const prizeTotalBySession = useMemo<Record<SessionId, number>>(() => {
    const totals: Record<SessionId, number> = { '1PM': 0, '6PM': 0, '8PM': 0 };
    for (const p of prizeList) {
      if (totals[p.time] !== undefined) {
        totals[p.time] += p.total;
      }
    }
    return totals;
  }, [prizeList]);

  // While an archived date is currently restored/open on screen, hide that date from
  // the Archive list display (it remains 100% safely stored in state.history & Cloud
  // and immediately reappears when Back to Live is tapped).
  const visibleArchiveSnapshots = useMemo(() => {
    if (!adminRestoredMode) return state.history;
    return state.history.filter(
      (h) =>
        h.id !== adminRestoredMode.restoredSnapId &&
        h.date !== adminRestoredMode.restoredDate
    );
  }, [state.history, adminRestoredMode]);

  const shellCounts = useMemo(
    () => ({
      sellers: sellerBills.length,
      overLimit1PM: sessionComputations['1PM'].overLimitTotal,
      overLimit6PM: sessionComputations['6PM'].overLimitTotal,
      overLimit8PM: sessionComputations['8PM'].overLimitTotal,
      prizes: prizeList.length,
      limitPrizes: limitPrizeCount,
      archives: visibleArchiveSnapshots.length,
    }),
    [
      sellerBills.length,
      sessionComputations,
      prizeList.length,
      limitPrizeCount,
      visibleArchiveSnapshots.length,
    ]
  );

  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleOpenSellerIds = useCallback(() => setSellerIdsOpen(true), []);
  const handleOpenAnnouncementModal = useCallback(() => {
    setAnnouncementError('');
    setAnnouncementModalOpen(true);
  }, []);

  const commitSessionRows = useCallback(
    (sessionId: SessionId, nextRows: TicketEntryRow[], flushImmediately = true) => {
      const normalized = normalizeRowsKeepOneTrailing(nextRows);
      const prev = latestStateRef.current;
      const next: AppState = {
        ...prev,
        entries: {
          ...prev.entries,
          [sessionId]: normalized,
        },
      };
      applyImmediateState(next, flushImmediately);
    },
    [applyImmediateState]
  );

  // Archive & Rollover Helpers

  const getNextIsoDate = (isoDate: string): string => {
    const parts = isoDate.split('-').map(Number);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      const dt = new Date(parts[0], parts[1] - 1, parts[2] + 1);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return getTodayIsoDate();
  };

  const applyCarryForwardDelta = useCallback(
    (
      currentDue: number,
      currentJoma: number,
      oldPrevTotal: number,
      newPrevTotal: number
    ): { due: number; joma: number } => {
      const oldCarriedDue = oldPrevTotal > 0 ? round2(oldPrevTotal) : 0;
      const oldCarriedJoma = oldPrevTotal < 0 ? round2(Math.abs(oldPrevTotal)) : 0;
      const newCarriedDue = newPrevTotal > 0 ? round2(newPrevTotal) : 0;
      const newCarriedJoma = newPrevTotal < 0 ? round2(Math.abs(newPrevTotal)) : 0;

      const deltaDue = round2(newCarriedDue - oldCarriedDue);
      const deltaJoma = round2(newCarriedJoma - oldCarriedJoma);

      let nextDue = round2((Number(currentDue) || 0) + deltaDue);
      let nextJoma = round2((Number(currentJoma) || 0) + deltaJoma);

      if (nextDue < 0) {
        nextJoma = round2(nextJoma + Math.abs(nextDue));
        nextDue = 0;
      }
      if (nextJoma < 0) {
        nextDue = round2(nextDue + Math.abs(nextJoma));
        nextJoma = 0;
      }
      return { due: nextDue, joma: nextJoma };
    },
    []
  );

  const computeLimitBillFreshForDate = useCallback(
    (
      targetDate: string,
      winningRaw: Record<SessionId, string> | undefined,
      cfg: AgencyConfig,
      rate: number
    ): { billableCount: number; prizeTotal: number; fresh: number } => {
      const sent1PM = loadSentLimitRecord('sheet', targetDate, '1PM');
      const sent6PM = loadSentLimitRecord('sheet', targetDate, '6PM');
      const sent8PM = loadSentLimitRecord('sheet', targetDate, '8PM');
      const manual1PM = loadManualLimitEntries(targetDate, '1PM');
      const manual6PM = loadManualLimitEntries(targetDate, '6PM');
      const manual8PM = loadManualLimitEntries(targetDate, '8PM');
      const manualCount = round2(
        manual1PM.reduce((a, e) => a + e.totalQty, 0) +
          manual6PM.reduce((a, e) => a + e.totalQty, 0) +
          manual8PM.reduce((a, e) => a + e.totalQty, 0)
      );
      const p1 = cfg.sheetPrefixMap?.['1PM'] || 'M';
      const p6 = cfg.sheetPrefixMap?.['6PM'] || 'D';
      const p8 = cfg.sheetPrefixMap?.['8PM'] || 'E';
      const billableCount = round2(
        summarizeSentLimitForBill(targetDate, '1PM', p1, sent1PM).billableCount +
          summarizeSentLimitForBill(targetDate, '6PM', p6, sent6PM).billableCount +
          summarizeSentLimitForBill(targetDate, '8PM', p8, sent8PM).billableCount +
          manualCount
      );
      const parsedWin = parseWinningNumbers(winningRaw || { '1PM': '', '6PM': '', '8PM': '' });
      const prizeTotal = round2(
        computeSentLimitPrizes(sent1PM, parsedWin['1PM'] || [], p1).total +
          computeSentLimitPrizes(sent6PM, parsedWin['6PM'] || [], p6).total +
          computeSentLimitPrizes(sent8PM, parsedWin['8PM'] || [], p8).total +
          computeManualLimitPrizes(manual1PM, parsedWin['1PM'] || []).total +
          computeManualLimitPrizes(manual6PM, parsedWin['6PM'] || []).total +
          computeManualLimitPrizes(manual8PM, parsedWin['8PM'] || []).total
      );
      const safeRate = typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : 10.3;
      const fresh = round2(round2(billableCount * safeRate) - prizeTotal);
      return { billableCount, prizeTotal, fresh };
    },
    []
  );

  const resolveSnapshotLimitBill = useCallback(
    (
      targetSnap: DaySnapshot,
      liveBackupSnap: DaySnapshot,
      historyList: DaySnapshot[],
      cfg: AgencyConfig,
      fallbackLimitBill?: LimitBillState
    ): LimitBillState => {
      if (
        targetSnap.limitBill &&
        typeof targetSnap.limitBill.rate === 'number' &&
        Number.isFinite(targetSnap.limitBill.rate)
      ) {
        return {
          rate: round2(targetSnap.limitBill.rate),
          joma: round2(Number(targetSnap.limitBill.joma) || 0),
          due: round2(Number(targetSnap.limitBill.due) || 0),
        };
      }

      // Backward-compatible reconstruction for legacy archived days closed before limitBill
      // was stored per snapshot: walk backward from the nearest subsequent day with a known
      // opening limitBill (intermediate archive or liveBackup) subtracting each day's Fresh.
      const byDate = new Map<string, DaySnapshot>();
      for (const h of historyList || []) {
        if (!h?.date || h.date <= targetSnap.date || h.date >= liveBackupSnap.date) continue;
        const prev = byDate.get(h.date);
        if (!prev || (h.savedAt || '') > (prev.savedAt || '')) {
          byDate.set(h.date, h);
        }
      }
      const intermediates = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

      const chain: DaySnapshot[] = [targetSnap];
      let anchorLB: LimitBillState =
        liveBackupSnap.limitBill || fallbackLimitBill || { rate: 10.3, joma: 0, due: 0 };

      for (const inter of intermediates) {
        if (
          inter.limitBill &&
          typeof inter.limitBill.rate === 'number' &&
          Number.isFinite(inter.limitBill.rate)
        ) {
          anchorLB = inter.limitBill;
          break;
        }
        chain.push(inter);
      }

      const rate = round2(
        typeof anchorLB.rate === 'number' && Number.isFinite(anchorLB.rate) ? anchorLB.rate : 10.3
      );
      let net = round2((Number(anchorLB.due) || 0) - (Number(anchorLB.joma) || 0));
      for (let i = chain.length - 1; i >= 0; i--) {
        const dayFresh = computeLimitBillFreshForDate(
          chain[i].date,
          chain[i].winningRaw,
          cfg,
          rate
        ).fresh;
        net = round2(net - dayFresh);
      }
      return {
        rate,
        due: net > 0 ? net : 0,
        joma: net < 0 ? round2(Math.abs(net)) : 0,
      };
    },
    [computeLimitBillFreshForDate]
  );

  const buildExactSnapshotFromState = useCallback(
    (
      curState: AppState,
      trigger: DaySnapshot['trigger'],
      preserveId?: string,
      preserveSavedAt?: string
    ): DaySnapshot => {
      const comps: Record<SessionId, SessionComputation> = {
        '1PM': processSessionRows(curState.entries['1PM'] || [], '1PM', curState.config),
        '6PM': processSessionRows(curState.entries['6PM'] || [], '6PM', curState.config),
        '8PM': processSessionRows(curState.entries['8PM'] || [], '8PM', curState.config),
      };
      const winMap = parseWinningNumbers(curState.winningRaw);
      const pData = generatePrizeAndLimitData(comps, winMap, curState.config);
      const visibleSnapSellers = curState.sellers || [];
      const bills = computeSellerBills(visibleSnapSellers, comps, pData.prizeList, curState.date);
      const totalSold = round2(bills.reduce((a, b) => a + b.sold, 0));
      const totalBill = round2(bills.reduce((a, b) => a + b.bill, 0));
      const totalPrize = round2(bills.reduce((a, b) => a + b.prizeTotal, 0));
      const totalNetPayable = round2(bills.reduce((a, b) => a + b.total, 0));

      return {
        id: preserveId || `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: curState.date,
        savedAt: preserveSavedAt || new Date().toISOString(),
        trigger,
        totalSold,
        totalBill,
        totalPrize,
        totalNetPayable,
        limitGrandTotal: pData.limitGrandTotal,
        overLimitTotals: {
          '1PM': comps['1PM'].overLimitTotal,
          '6PM': comps['6PM'].overLimitTotal,
          '8PM': comps['8PM'].overLimitTotal,
        },
        sellerSummaries: bills.map((b) => ({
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
        prizeList: pData.prizeList,
        limitPrizeGroups: pData.limitPrizeGroups,
        sellers: curState.sellers,
        entries: curState.entries,
        winningRaw: curState.winningRaw,
        ...(curState.limitBill
          ? {
              limitBill: {
                rate: round2(Number(curState.limitBill.rate) || 0),
                joma: round2(Number(curState.limitBill.joma) || 0),
                due: round2(Number(curState.limitBill.due) || 0),
              },
            }
          : {}),
      };
    },
    []
  );

  const serializeEntriesAndWinningSig = useCallback(
    (entries: Record<SessionId, TicketEntryRow[]>, winningRaw: Record<SessionId, string>): string => {
      const winSig = `${winningRaw['1PM'] || ''}|${winningRaw['6PM'] || ''}|${winningRaw['8PM'] || ''}`;
      const entriesSig = (['1PM', '6PM', '8PM'] as SessionId[])
        .map((sid) =>
          (entries[sid] || [])
            .filter((r) => !isRowBlank(r))
            .map((r) => `${r.id}:${r.name}:${r.item}:${r.start}:${r.end}:${r.qtyOverride}:${r.rangeOverride}`)
            .join(',')
        )
        .join('||');
      return `${winSig}##${entriesSig}`;
    },
    []
  );

  const serializeRestoredWorkingSig = useCallback(
    (curState: AppState): string => {
      const sellersSig = curState.sellers
        .map((s) => `${s.id}|${s.name.trim().toUpperCase()}|${s.rate}|${s.due}|${s.joma}`)
        .join(';');
      const lbSig = curState.limitBill
        ? `${round2(curState.limitBill.rate)}|${round2(curState.limitBill.joma)}|${round2(curState.limitBill.due)}`
        : '';
      return `${curState.date}##${sellersSig}##${lbSig}##${serializeEntriesAndWinningSig(
        curState.entries,
        curState.winningRaw
      )}`;
    },
    [serializeEntriesAndWinningSig]
  );

  // Surgical Restored Snapshot Builder:
  // When Admin edits ONLY 1 seller's Due/Joma (or Rate) on a Restored Archive, NEVER recompute or overwrite
  // any other seller's saved archive numbers! Only the edited seller(s) are updated.
  const buildSurgicalRestoredSnapshot = useCallback(
    (
      curState: AppState,
      mode: AdminRestoredArchiveMode,
      existingBaselineSnap: DaySnapshot | undefined
    ): {
      editedSnap: DaySnapshot;
      changedSellerNames: Set<string>;
      baselineTotalsForDelta: Record<string, number>;
      limitBillChanged: boolean;
    } => {
      const trigger = mode.restoredTrigger || existingBaselineSnap?.trigger || 'manual';
      const preserveId = mode.restoredSnapId || existingBaselineSnap?.id;
      const preserveSavedAt = existingBaselineSnap?.savedAt;

      const curLB: LimitBillState | undefined = curState.limitBill
        ? {
            rate: round2(Number(curState.limitBill.rate) || 0),
            joma: round2(Number(curState.limitBill.joma) || 0),
            due: round2(Number(curState.limitBill.due) || 0),
          }
        : existingBaselineSnap?.limitBill;
      const origLB = mode.restoredOriginalLimitBill || existingBaselineSnap?.limitBill;
      const directLimitBillChanged = Boolean(
        mode.restoredLimitBillChanged ||
          (curLB &&
            origLB &&
            (Math.abs((curLB.rate || 0) - (origLB.rate || 0)) >= 0.001 ||
              Math.abs((curLB.joma || 0) - (origLB.joma || 0)) >= 0.001 ||
              Math.abs((curLB.due || 0) - (origLB.due || 0)) >= 0.001))
      );
      const origWin = existingBaselineSnap?.winningRaw;
      const winningChanged = Boolean(
        origWin &&
          ((curState.winningRaw['1PM'] || '') !== (origWin['1PM'] || '') ||
            (curState.winningRaw['6PM'] || '') !== (origWin['6PM'] || '') ||
            (curState.winningRaw['8PM'] || '') !== (origWin['8PM'] || ''))
      );
      const limitBillChanged = directLimitBillChanged || winningChanged;

      const curEntriesWinSig = serializeEntriesAndWinningSig(curState.entries, curState.winningRaw);
      const baselineEntriesWinSig =
        mode.restoredOriginalEntriesWinSig !== undefined
          ? mode.restoredOriginalEntriesWinSig
          : existingBaselineSnap
          ? serializeEntriesAndWinningSig(
              existingBaselineSnap.entries,
              existingBaselineSnap.winningRaw
            )
          : '';
      const entriesOrWinningChanged =
        Boolean(baselineEntriesWinSig) && curEntriesWinSig !== baselineEntriesWinSig;

      const origSellers = mode.restoredOriginalSellers || existingBaselineSnap?.sellers || [];
      const origByUpper = new Map<string, Seller>();
      for (const os of origSellers) {
        const k = (os.name || '').trim().toUpperCase();
        if (k) origByUpper.set(k, os);
      }

      const sellerBalanceOrRateChanged = new Set<string>(
        (mode.restoredChangedSellerNames || [])
          .map((n) => (n || '').trim().toUpperCase())
          .filter(Boolean)
      );
      const sellerRateChanged = new Set<string>();
      const curByUpper = new Map<string, Seller>();
      for (const cs of curState.sellers || []) {
        const k = (cs.name || '').trim().toUpperCase();
        if (!k) continue;
        curByUpper.set(k, cs);
        const orig = origByUpper.get(k);
        if (!orig) {
          if (Math.abs(Number(cs.due) || 0) >= 0.001 || Math.abs(Number(cs.joma) || 0) >= 0.001) {
            sellerBalanceOrRateChanged.add(k);
          }
          continue;
        }
        const dueChanged = Math.abs((Number(cs.due) || 0) - (Number(orig.due) || 0)) >= 0.001;
        const jomaChanged = Math.abs((Number(cs.joma) || 0) - (Number(orig.joma) || 0)) >= 0.001;
        const rateChanged = Math.abs((Number(cs.rate) || 0) - (Number(orig.rate) || 0)) >= 0.001;
        if (dueChanged || jomaChanged || rateChanged) {
          sellerBalanceOrRateChanged.add(k);
        }
        if (rateChanged) {
          sellerRateChanged.add(k);
        }
      }

      // FAST, ZERO-DATA-LOSS PATH: Admin ONLY edited Due / Joma (or Rate) on specific seller(s).
      // Keep every untouched seller's archived summary & saved data 100% intact!
      if (!entriesOrWinningChanged && existingBaselineSnap) {
        const baselineTotals: Record<string, number> = {};
        if (mode.restoredOriginalTotals) {
          Object.assign(baselineTotals, mode.restoredOriginalTotals);
        } else {
          for (const sum of existingBaselineSnap.sellerSummaries || []) {
            const k = (sum.name || '').trim().toUpperCase();
            if (k) baselineTotals[k] = round2(sum.total);
          }
        }

        const recomputedForRate =
          sellerRateChanged.size > 0
            ? buildExactSnapshotFromState(curState, trigger, preserveId, preserveSavedAt)
            : null;
        const recomputedSummaryByUpper = new Map<
          string,
          DaySnapshot['sellerSummaries'][number]
        >();
        if (recomputedForRate) {
          for (const rs of recomputedForRate.sellerSummaries || []) {
            const k = (rs.name || '').trim().toUpperCase();
            if (k) recomputedSummaryByUpper.set(k, rs);
          }
        }

        const existingSummaryNames = new Set<string>();
        const nextSummaries = (existingBaselineSnap.sellerSummaries || []).map((sum) => {
          const k = (sum.name || '').trim().toUpperCase();
          if (k) existingSummaryNames.add(k);
          if (!k || !sellerBalanceOrRateChanged.has(k)) {
            // Untouched seller: preserve exact saved archive summary byte-for-byte!
            return sum;
          }
          const editedSeller = curByUpper.get(k);
          if (!editedSeller) return sum;
          const nextDue = round2(Number(editedSeller.due) || 0);
          const nextJoma = round2(Number(editedSeller.joma) || 0);
          if (sellerRateChanged.has(k)) {
            const rs = recomputedSummaryByUpper.get(k);
            if (rs) {
              return {
                ...rs,
                due: nextDue,
                joma: nextJoma,
                total: round2(rs.fresh + nextDue - nextJoma),
              };
            }
          }
          return {
            ...sum,
            due: nextDue,
            joma: nextJoma,
            total: round2(sum.fresh + nextDue - nextJoma),
          };
        });

        // If an edited seller wasn't previously in sellerSummaries (e.g. had 0 activity before), add only that seller
        for (const k of sellerBalanceOrRateChanged) {
          if (existingSummaryNames.has(k)) continue;
          const editedSeller = curByUpper.get(k);
          if (!editedSeller) continue;
          const nextDue = round2(Number(editedSeller.due) || 0);
          const nextJoma = round2(Number(editedSeller.joma) || 0);
          nextSummaries.push({
            name: editedSeller.name,
            mor: 0,
            day: 0,
            eve: 0,
            sold: 0,
            amt1pm: 0,
            amt6pm: 0,
            amt8pm: 0,
            bill: 0,
            prizeTotal: 0,
            fresh: 0,
            joma: nextJoma,
            due: nextDue,
            total: round2(nextDue - nextJoma),
          });
        }

        const baseSellersList =
          existingBaselineSnap.sellers && existingBaselineSnap.sellers.length > 0
            ? existingBaselineSnap.sellers
            : origSellers;
        const baseSellerNames = new Set<string>();
        const nextSellers: Seller[] = baseSellersList.map((bs) => {
          const k = (bs.name || '').trim().toUpperCase();
          if (k) baseSellerNames.add(k);
          if (!k || !sellerBalanceOrRateChanged.has(k)) return bs;
          const editedSeller = curByUpper.get(k);
          if (!editedSeller) return bs;
          return {
            ...bs,
            rate: editedSeller.rate,
            due: round2(Number(editedSeller.due) || 0),
            joma: round2(Number(editedSeller.joma) || 0),
            mobile: editedSeller.mobile ?? bs.mobile,
          };
        });
        for (const k of sellerBalanceOrRateChanged) {
          if (baseSellerNames.has(k)) continue;
          const editedSeller = curByUpper.get(k);
          if (editedSeller) nextSellers.push(editedSeller);
        }

        const nextTotalBill = round2(nextSummaries.reduce((a, b) => a + b.bill, 0));
        const nextTotalNetPayable = round2(nextSummaries.reduce((a, b) => a + b.total, 0));

        const surgicalSnap: DaySnapshot = {
          ...existingBaselineSnap,
          id: preserveId || existingBaselineSnap.id,
          savedAt: preserveSavedAt || existingBaselineSnap.savedAt,
          trigger,
          totalBill: sellerRateChanged.size > 0 ? nextTotalBill : existingBaselineSnap.totalBill,
          totalNetPayable: nextTotalNetPayable,
          sellerSummaries: nextSummaries,
          sellers: nextSellers,
          ...(curLB ? { limitBill: curLB } : {}),
        };

        return {
          editedSnap: surgicalSnap,
          changedSellerNames: sellerBalanceOrRateChanged,
          baselineTotalsForDelta: baselineTotals,
          limitBillChanged,
        };
      }

      // ENTRIES / WINNING NUMBERS CHANGED PATH: recompute full snapshot, but compare against
      // computed baseline at restore time so untouched sellers with config drift NEVER get fake deltas!
      const recomputedSnap = buildExactSnapshotFromState(curState, trigger, preserveId, preserveSavedAt);
      const baselineTotals: Record<string, number> = {};
      if (mode.restoredComputedBaselineTotals) {
        Object.assign(baselineTotals, mode.restoredComputedBaselineTotals);
      } else if (mode.restoredOriginalTotals) {
        Object.assign(baselineTotals, mode.restoredOriginalTotals);
      } else if (existingBaselineSnap) {
        for (const sum of existingBaselineSnap.sellerSummaries || []) {
          const k = (sum.name || '').trim().toUpperCase();
          if (k) baselineTotals[k] = round2(sum.total);
        }
      }

      const changedSet = new Set<string>(sellerBalanceOrRateChanged);
      for (const sum of recomputedSnap.sellerSummaries || []) {
        const k = (sum.name || '').trim().toUpperCase();
        if (!k) continue;
        const oldT = baselineTotals[k] ?? 0;
        if (Math.abs(round2(sum.total) - oldT) >= 0.001) {
          changedSet.add(k);
        }
      }
      for (const k of Object.keys(baselineTotals)) {
        const match = (recomputedSnap.sellerSummaries || []).find(
          (sum) => (sum.name || '').trim().toUpperCase() === k
        );
        const newT = match ? round2(match.total) : 0;
        if (Math.abs(newT - (baselineTotals[k] ?? 0)) >= 0.001) {
          changedSet.add(k);
        }
      }

      return {
        editedSnap: recomputedSnap,
        changedSellerNames: changedSet,
        baselineTotalsForDelta: baselineTotals,
        limitBillChanged,
      };
    },
    [serializeEntriesAndWinningSig, buildExactSnapshotFromState]
  );

  const cascadeRestoredEdit = useCallback(
    (
      editedRestoredSnap: DaySnapshot,
      mode: AdminRestoredArchiveMode,
      currentHistory: DaySnapshot[],
      changedSellerNames?: Set<string>,
      baselineTotalsOverride?: Record<string, number>,
      limitBillChangedHint?: boolean,
      cfg?: AgencyConfig
    ): {
      nextHistory: DaySnapshot[];
      updatedLiveSellers: Seller[];
      updatedLiveLimitBill?: LimitBillState;
      limitBillChanged: boolean;
      cascadedSnapshots: DaySnapshot[];
      changedSellerNames: Set<string>;
    } => {
      const nextHistory = [...currentHistory];
      const existingRestoredIdx = nextHistory.findIndex(
        (h) =>
          (mode.restoredSnapId && h.id === mode.restoredSnapId) ||
          h.date === editedRestoredSnap.date
      );
      const existingBaselineSnap =
        existingRestoredIdx !== -1 ? nextHistory[existingRestoredIdx] : undefined;

      // Baseline pre-edit totals on restoredDate
      const baselinePrevTotals: Record<string, number> = {};
      if (baselineTotalsOverride) {
        Object.assign(baselinePrevTotals, baselineTotalsOverride);
      } else if (mode.restoredOriginalTotals) {
        Object.assign(baselinePrevTotals, mode.restoredOriginalTotals);
      } else if (existingBaselineSnap) {
        for (const sum of existingBaselineSnap.sellerSummaries || []) {
          const k = (sum.name || '').trim().toUpperCase();
          if (k) baselinePrevTotals[k] = round2(sum.total);
        }
      }

      // New edited totals on restoredDate
      let prevOldTotals: Record<string, number> = { ...baselinePrevTotals };
      let prevNewTotals: Record<string, number> = {};
      for (const sum of editedRestoredSnap.sellerSummaries || []) {
        const k = (sum.name || '').trim().toUpperCase();
        if (k) prevNewTotals[k] = round2(sum.total);
      }

      // Strictly track which sellers ACTUALLY changed (never cascade untouched sellers!)
      const effectiveChanged = new Set<string>(changedSellerNames ? Array.from(changedSellerNames) : []);
      if (!changedSellerNames) {
        const allKeys = new Set<string>([
          ...Object.keys(prevOldTotals),
          ...Object.keys(prevNewTotals),
        ]);
        for (const k of allKeys) {
          if (Math.abs((prevNewTotals[k] ?? 0) - (prevOldTotals[k] ?? 0)) >= 0.001) {
            effectiveChanged.add(k);
          }
        }
      }

      // Track Limit Bill closing net delta on restoredDate so Limit Bill edits cascade cleanly
      const effectiveCfg = cfg || latestStateRef.current.config;
      const origRestoredLB = mode.restoredOriginalLimitBill || existingBaselineSnap?.limitBill;
      const editedRestoredLB = editedRestoredSnap.limitBill || origRestoredLB;
      let prevOldLimitClosing = 0;
      let prevNewLimitClosing = 0;
      let hasLimitBillCascadeDelta = false;
      if (origRestoredLB && editedRestoredLB) {
        prevOldLimitClosing =
          typeof mode.restoredOriginalLimitClosingNet === 'number' &&
          Number.isFinite(mode.restoredOriginalLimitClosingNet)
            ? mode.restoredOriginalLimitClosingNet
            : round2(
                computeLimitBillFreshForDate(
                  editedRestoredSnap.date,
                  existingBaselineSnap?.winningRaw || editedRestoredSnap.winningRaw,
                  effectiveCfg,
                  origRestoredLB.rate
                ).fresh -
                  (Number(origRestoredLB.joma) || 0) +
                  (Number(origRestoredLB.due) || 0)
              );
        const newRestoredFresh = computeLimitBillFreshForDate(
          editedRestoredSnap.date,
          editedRestoredSnap.winningRaw,
          effectiveCfg,
          editedRestoredLB.rate
        ).fresh;
        prevNewLimitClosing = round2(
          newRestoredFresh -
            (Number(editedRestoredLB.joma) || 0) +
            (Number(editedRestoredLB.due) || 0)
        );
        hasLimitBillCascadeDelta = Math.abs(prevNewLimitClosing - prevOldLimitClosing) >= 0.001;
      }
      const effectiveLimitBillChanged = Boolean(limitBillChangedHint || hasLimitBillCascadeDelta);

      if (existingRestoredIdx !== -1) {
        nextHistory[existingRestoredIdx] = editedRestoredSnap;
      } else {
        nextHistory.unshift(editedRestoredSnap);
      }

      const cascadedSnapshots: DaySnapshot[] = [editedRestoredSnap];

      // Cascade ONLY for sellers in effectiveChanged (and Limit Bill if changed) through intermediate archived dates
      const intermediateOriginals = (
        mode.intermediateOriginalHistory && mode.intermediateOriginalHistory.length > 0
          ? mode.intermediateOriginalHistory
          : currentHistory.filter(
              (h) => h.date > editedRestoredSnap.date && h.date < mode.liveDate
            )
      )
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));

      for (const origInter of intermediateOriginals) {
        const nextOldTotals: Record<string, number> = {};
        const nextNewTotals: Record<string, number> = {};

        const updatedInterSellers = (origInter.sellers || []).map((s) => {
          const k = (s.name || '').trim().toUpperCase();
          if (!effectiveChanged.has(k)) return s;
          const oldPrev = prevOldTotals[k] ?? 0;
          const newPrev = prevNewTotals[k] ?? 0;
          if (Math.abs(newPrev - oldPrev) < 0.001) return s;
          const { due, joma } = applyCarryForwardDelta(s.due, s.joma, oldPrev, newPrev);
          return { ...s, due, joma };
        });

        const updatedInterSummaries = (origInter.sellerSummaries || []).map((sum) => {
          const k = (sum.name || '').trim().toUpperCase();
          const oldTotal = round2(sum.total);
          if (k) nextOldTotals[k] = oldTotal;
          if (!effectiveChanged.has(k)) {
            if (k) nextNewTotals[k] = oldTotal;
            return sum;
          }
          const oldPrev = prevOldTotals[k] ?? 0;
          const newPrev = prevNewTotals[k] ?? 0;
          if (Math.abs(newPrev - oldPrev) < 0.001) {
            if (k) nextNewTotals[k] = oldTotal;
            return sum;
          }
          const { due, joma } = applyCarryForwardDelta(sum.due, sum.joma, oldPrev, newPrev);
          const newTotal = round2(sum.fresh + due - joma);
          if (k) nextNewTotals[k] = newTotal;
          return { ...sum, due, joma, total: newTotal };
        });

        let updatedInterLimitBill = origInter.limitBill;
        if (hasLimitBillCascadeDelta) {
          const baseInterLB =
            origInter.limitBill ||
            resolveSnapshotLimitBill(
              origInter,
              mode.liveBackup,
              currentHistory,
              effectiveCfg,
              mode.liveOriginalLimitBill || mode.liveBackup.limitBill
            );
          const interFresh = computeLimitBillFreshForDate(
            origInter.date,
            origInter.winningRaw,
            effectiveCfg,
            baseInterLB.rate
          ).fresh;
          const interOldClosing = round2(
            interFresh - (Number(baseInterLB.joma) || 0) + (Number(baseInterLB.due) || 0)
          );
          const { due, joma } = applyCarryForwardDelta(
            baseInterLB.due,
            baseInterLB.joma,
            prevOldLimitClosing,
            prevNewLimitClosing
          );
          updatedInterLimitBill = { rate: baseInterLB.rate, due, joma };
          const interNewClosing = round2(interFresh - joma + due);
          prevOldLimitClosing = interOldClosing;
          prevNewLimitClosing = interNewClosing;
        }

        const updatedInterSnap: DaySnapshot = {
          ...origInter,
          sellers: updatedInterSellers,
          sellerSummaries: updatedInterSummaries,
          totalNetPayable: round2(updatedInterSummaries.reduce((a, b) => a + b.total, 0)),
          ...(updatedInterLimitBill ? { limitBill: updatedInterLimitBill } : {}),
        };

        const idx = nextHistory.findIndex(
          (h) => h.id === origInter.id || h.date === origInter.date
        );
        if (idx !== -1) {
          nextHistory[idx] = updatedInterSnap;
        }
        cascadedSnapshots.push(updatedInterSnap);
        prevOldTotals = nextOldTotals;
        prevNewTotals = nextNewTotals;
      }

      // Finally cascade carried-forward Due/Joma into Current Day (liveDate) STRICTLY for edited seller(s) ONLY!
      // NEVER touch any unedited seller's Live Due/Joma!
      const baseLiveSellers = mode.liveOriginalSellers || mode.liveBackup.sellers || [];
      const updatedLiveSellers = baseLiveSellers.map((s) => {
        const k = (s.name || '').trim().toUpperCase();
        if (!effectiveChanged.has(k)) return s;
        const oldPrev = prevOldTotals[k] ?? 0;
        const newPrev = prevNewTotals[k] ?? 0;
        if (Math.abs(newPrev - oldPrev) < 0.001) return s;
        const { due, joma } = applyCarryForwardDelta(s.due, s.joma, oldPrev, newPrev);
        return { ...s, due, joma };
      });

      const baseLiveLimitBill = mode.liveOriginalLimitBill || mode.liveBackup.limitBill;
      const updatedLiveLimitBill: LimitBillState | undefined =
        baseLiveLimitBill && hasLimitBillCascadeDelta
          ? {
              rate: baseLiveLimitBill.rate,
              ...applyCarryForwardDelta(
                baseLiveLimitBill.due,
                baseLiveLimitBill.joma,
                prevOldLimitClosing,
                prevNewLimitClosing
              ),
            }
          : baseLiveLimitBill;

      return {
        nextHistory: preserveSavedSnapshots(nextHistory).slice(0, 180),
        updatedLiveSellers,
        updatedLiveLimitBill,
        limitBillChanged: effectiveLimitBillChanged,
        cascadedSnapshots,
        changedSellerNames: effectiveChanged,
      };
    },
    [applyCarryForwardDelta, computeLimitBillFreshForDate, resolveSnapshotLimitBill]
  );

  const pushRestoredCascadeToCloud = useCallback(
    async (
      nextHistory: DaySnapshot[],
      recycleBin: DaySnapshot[],
      cascadedSnapshots: DaySnapshot[],
      updatedLiveSellers: Seller[],
      configSnapshot: AgencyConfig,
      changedSellerNames?: Set<string> | string[],
      updatedLiveLimitBill?: LimitBillState,
      limitBillChanged?: boolean
    ): Promise<boolean> => {
      if (cloudSession.kind !== 'admin' || !authUser || !cloudAgencyRef.current) return false;
      const agencyId = cloudSession.agencyId;
      const ownerUid = cloudAgencyRef.current.ownerUid || cloudSession.ownerUid;
      const actorUid = authUser.uid;
      const adminUids = cloudAgencyRef.current.adminUids;

      const changedSet = new Set<string>(
        changedSellerNames
          ? Array.from(changedSellerNames).map((n) => n.trim().toUpperCase()).filter(Boolean)
          : []
      );
      const hasScopedSellers = changedSellerNames !== undefined;
      if (hasScopedSellers && changedSet.size === 0 && !limitBillChanged) {
        setRestoredSyncState('synced');
        return true;
      }

      setRestoredSyncState('syncing');
      let syncedOk = false;
      const formatShortSyncErr = (err: unknown): string => {
        if (isFirestoreQuotaExceededError(err)) return 'Quota khatam';
        const raw = err instanceof Error ? err.message : String(err || '');
        let code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        let detail = raw;
        let opTag = '';
        let evTag = '';
        if (raw.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(raw) as {
              error?: string;
              code?: string;
              operationType?: string;
              path?: string;
              authInfo?: { emailVerified?: boolean | null };
            };
            if (parsed.error) detail = String(parsed.error);
            if (!code && parsed.code) code = String(parsed.code);
            if (parsed.path) {
              const col = parsed.path.includes('partyArchives')
                ? 'partyArchives'
                : parsed.path.includes('/archives/')
                  ? 'archives'
                  : '';
              if (col) opTag = parsed.operationType ? `${col}/${parsed.operationType}` : col;
            }
            if (parsed.authInfo && parsed.authInfo.emailVerified === false) {
              evTag = 'unverified';
            }
          } catch {
            // Keep raw string
          }
        }
        const suffixParts = [opTag, evTag].filter(Boolean);
        const suffix = suffixParts.length > 0 ? ` · ${suffixParts.join(' · ')}` : '';
        const combined = `${code} ${detail}`.toLowerCase();
        if (combined.includes('quota') || combined.includes('resource-exhausted')) return `Quota khatam${suffix}`;
        if (combined.includes('permission-denied') || combined.includes('insufficient permissions')) return `Permission denied${suffix}`;
        if (combined.includes('unauthenticated') || combined.includes('token')) return `Login expired${suffix}`;
        if (combined.includes('timeout') || combined.includes('deadline-exceeded') || combined.includes('unavailable') || combined.includes('network')) return `Network/Timeout${suffix}`;
        if (combined.includes('exceeds the maximum allowed size') || combined.includes('too large')) return `Doc size bada hai${suffix}`;
        const short = (code || detail).replace(/\s+/g, ' ').trim().slice(0, 42);
        return (short || 'Sync error') + suffix;
      };

      const runSync = async (): Promise<void> => {
        let hadFailure = false;
        let syncedPartyDocs = 0;
        let lastErrReason = '';

        // 1. Save ONLY the edited/cascaded restored snapshot(s) to Admin Cloud Vault
        //    (never re-upload up to 180 unrelated old history snapshots during Retry Sync!)
        try {
          const forceIds = new Set<string>(
            cascadedSnapshots.filter((s) => s && s.id).map((s) => makeAdminArchiveDocId(s.id))
          );
          await syncAdminArchivesCloud(
            ownerUid,
            adminUids,
            cascadedSnapshots,
            [],
            adminArchiveSigsRef.current,
            adminArchiveDocIdsRef.current,
            agencyId,
            false,
            undefined,
            forceIds
          );
        } catch (err) {
          hadFailure = true;
          lastErrReason = formatShortSyncErr(err);
          console.error('[KK Agency] Restored Admin archive vault sync failed:', err);
        }

        // 2. Propagate edited archive date ONLY to the edited seller(s) (and their Sub-Master/Sub-Seller chain)
        //    so unedited sellers' saved partyArchives are NEVER touched or overwritten!
        let partialFailedNames: string[] = [];
        try {
          const liveBillingDate =
            adminRestoredModeRef.current?.liveBackup?.date ||
            latestStateRef.current.date ||
            getTodayIsoDate();
          const allPartiesNow = cloudPartiesRef.current;
          const scopedParties = hasScopedSellers
            ? allPartiesNow.filter((p) => {
                if (p.role === 'admin') return false;
                const ownUp = (p.name || '').trim().toUpperCase();
                if (changedSet.has(ownUp)) return true;
                const root = resolveTopLevelMasterParty(p.partyId, allPartiesNow);
                return Boolean(root && changedSet.has((root.name || '').trim().toUpperCase()));
              })
            : allPartiesNow;
          if (scopedParties.length > 0) {
            syncedPartyDocs = await syncAdminArchivesBatchToPartiesCloud(
              agencyId,
              ownerUid,
              actorUid,
              cascadedSnapshots,
              scopedParties,
              configSnapshot,
              true,
              (names) => {
                partialFailedNames = names;
              },
              liveBillingDate
            );
          }
          if (partialFailedNames.length > 0) {
            hadFailure = true;
          }
        } catch (err) {
          hadFailure = true;
          if (!lastErrReason) lastErrReason = formatShortSyncErr(err);
          console.error('[KK Agency] Restored partyArchives sync failed:', err);
        }

        // ATOMIC SAFETY GUARD:
        // NEVER update Current Day (Live) Due/Joma in Firestore or local liveBackup if the Archived Day failed to sync!
        if (hadFailure) {
          setRestoredSyncState('error');
          const reasonSuffix = lastErrReason ? ` (${lastErrReason})` : '';
          showToast(
            partialFailedNames.length > 0
              ? `Archive sync adhura (${partialFailedNames.slice(0, 2).join(', ')}) — Current Day update roka gaya hai, Retry Sync dabayein`
              : `Archived day sync nahi hua${reasonSuffix} — Current Day update roka gaya hai, Retry Sync dabayein`,
            5500
          );
          return;
        }

        // 3. ONLY AFTER Archived Day synced cleanly:
        //    Update LIVE Current Day Due & Joma in Firestore STRICTLY for the edited seller(s) ONLY!
        const liveByUpper = new Map<string, Seller>();
        for (const s of updatedLiveSellers) {
          const k = (s.name || '').trim().toUpperCase();
          if (k) liveByUpper.set(k, s);
        }
        const directParties = cloudPartiesRef.current.filter(
          (p) => p.active && !p.parentMasterId && p.role !== 'admin'
        );
        for (const party of directParties) {
          const k = (party.name || '').trim().toUpperCase();
          if (hasScopedSellers && !changedSet.has(k)) continue;
          const target = liveByUpper.get(k);
          if (!target) continue;
          const nextDue = round2(target.due || 0);
          const nextJoma = round2(target.joma || 0);
          if (
            Math.abs((party.due || 0) - nextDue) < 0.001 &&
            Math.abs((party.joma || 0) - nextJoma) < 0.001
          ) {
            continue;
          }
          try {
            await updatePartyBalancesAdminCloud(agencyId, party.partyId, nextDue, nextJoma);
          } catch (err) {
            hadFailure = true;
            console.error('[KK Agency] Live Due/Joma carry-forward failed for', party.name, err);
          }
        }

        if (limitBillChanged && updatedLiveLimitBill) {
          try {
            await syncAdminPrivateConfigCloud(
              ownerUid,
              {
                ...latestStateRef.current,
                limitBill: updatedLiveLimitBill,
              },
              agencyId
            );
          } catch (err) {
            hadFailure = true;
            console.error('[KK Agency] Live Limit Bill carry-forward sync failed:', err);
          }
        }

        if (hadFailure) {
          setRestoredSyncState('error');
          showToast('Live Current Day Due/Joma sync pending — Retry Sync dabayein', 4500);
        } else {
          syncedOk = true;
          // Archive + Live balances ALL synced cleanly — commit ONLY edited sellers' Due/Joma (and Limit Bill if changed) into liveBackup!
          const activeMode = adminRestoredModeRef.current;
          if (activeMode) {
            const mergedChangedNames = Array.from(
              new Set([
                ...(activeMode.restoredChangedSellerNames || []),
                ...Array.from(changedSet),
              ])
            );
            const nextLiveBackupSellers = (activeMode.liveBackup.sellers || []).map((ls) => {
              const k = (ls.name || '').trim().toUpperCase();
              if (hasScopedSellers && !changedSet.has(k)) return ls;
              const match = liveByUpper.get(k);
              return match ? { ...ls, due: match.due, joma: match.joma } : ls;
            });
            updateAdminRestoredMode({
              ...activeMode,
              restoredChangedSellerNames: mergedChangedNames,
              restoredLimitBillChanged: Boolean(activeMode.restoredLimitBillChanged || limitBillChanged),
              liveBackup: {
                ...activeMode.liveBackup,
                sellers: nextLiveBackupSellers,
                ...(limitBillChanged && updatedLiveLimitBill
                  ? { limitBill: updatedLiveLimitBill }
                  : {}),
              },
            });
          }
          setRestoredSyncState('synced');
          // Stamp all cascaded snapshots as already synced so background reconcile won't re-scan!
          try {
            const partyArchCacheKey = `kk-synced-party-archive-dates:v1:${agencyId}`;
            const rawExisting = window.localStorage.getItem(partyArchCacheKey);
            const map = rawExisting ? (JSON.parse(rawExisting) as Record<string, string>) : {};
            for (const snap of cascadedSnapshots) {
              if (!snap?.date) continue;
              map[snap.date] = `${snap.date}:${snap.totalSold}:${snap.totalBill}:${snap.totalPrize}:${snap.totalNetPayable}:${(snap.prizeList || []).length}:${(snap.sellerSummaries || []).map((s) => `${s.name}=${s.mor}/${s.day}/${s.eve}/${s.sold}/${s.prizeTotal}/${s.due}/${s.joma}/${s.total}`).join(',')}`;
            }
            window.localStorage.setItem(partyArchCacheKey, JSON.stringify(map));
          } catch {
            // Ignore storage errors
          }
          if (syncedPartyDocs > 0) {
            reconciledHistorySigRef.current = '';
          }
        }
      };

      const promise = runSync();
      pendingRestoredCloudPromiseRef.current = promise;
      try {
        await promise;
      } finally {
        if (pendingRestoredCloudPromiseRef.current === promise) {
          pendingRestoredCloudPromiseRef.current = null;
        }
      }
      return syncedOk;
    },
    [cloudSession, authUser, showToast, updateAdminRestoredMode]
  );

  const flushRestoredArchiveEditNow = useCallback(async () => {
    const mode = adminRestoredModeRef.current;
    const cur = latestStateRef.current;
    if (!mode || cur.date !== mode.restoredDate) {
      if (pendingRestoredCloudPromiseRef.current) {
        await pendingRestoredCloudPromiseRef.current;
      }
      return;
    }

    lastRestoredEditSigRef.current = serializeRestoredWorkingSig(cur);
    const existingSnap = cur.history.find(
      (h) => (mode.restoredSnapId && h.id === mode.restoredSnapId) || h.date === mode.restoredDate
    );
    const { editedSnap, changedSellerNames, baselineTotalsForDelta, limitBillChanged } =
      buildSurgicalRestoredSnapshot(cur, mode, existingSnap);

    const {
      nextHistory,
      updatedLiveSellers,
      updatedLiveLimitBill,
      limitBillChanged: finalLimitBillChanged,
      cascadedSnapshots,
      changedSellerNames: finalChanged,
    } = cascadeRestoredEdit(
      editedSnap,
      mode,
      cur.history,
      changedSellerNames,
      baselineTotalsForDelta,
      limitBillChanged,
      cur.config
    );

    const isCloudAdminMode =
      cloudSession.kind === 'admin' && Boolean(authUser) && Boolean(cloudAgencyRef.current);

    updateAdminRestoredMode({
      ...mode,
      restoredSnapId: editedSnap.id,
      restoredChangedSellerNames: Array.from(
        new Set([...(mode.restoredChangedSellerNames || []), ...Array.from(finalChanged)])
      ),
      restoredLimitBillChanged: Boolean(mode.restoredLimitBillChanged || finalLimitBillChanged),
      ...(isCloudAdminMode
        ? {}
        : {
            liveBackup: {
              ...mode.liveBackup,
              sellers: updatedLiveSellers,
              ...(finalLimitBillChanged && updatedLiveLimitBill
                ? { limitBill: updatedLiveLimitBill }
                : {}),
            },
          }),
    });

    setState((prev) => ({
      ...prev,
      history: nextHistory,
    }));

    await pushRestoredCascadeToCloud(
      nextHistory,
      cur.recycleBin || [],
      cascadedSnapshots,
      updatedLiveSellers,
      cur.config,
      finalChanged,
      updatedLiveLimitBill,
      finalLimitBillChanged
    );
  }, [
    cloudSession.kind,
    authUser,
    serializeRestoredWorkingSig,
    buildSurgicalRestoredSnapshot,
    cascadeRestoredEdit,
    updateAdminRestoredMode,
    setState,
    pushRestoredCascadeToCloud,
  ]);

  const handleSyncSingleArchiveToParties = useCallback(
    async (snap: DaySnapshot) => {
      if (cloudSession.kind !== 'admin' || !authUser || !cloudAgencyRef.current) {
        showToast('Cloud Admin sign-in required to sync Master/Sub-Master archives');
        return;
      }
      const agencyId = cloudSession.agencyId;
      const ownerUid = cloudAgencyRef.current.ownerUid || cloudSession.ownerUid;
      const liveBillingDate =
        adminRestoredModeRef.current?.liveBackup?.date ||
        latestStateRef.current.date ||
        getTodayIsoDate();
      // Default Master/Sub-Master retention is current day + previous day (2 days).
      // If Admin explicitly pushes an older date via Sync IDs, mark `adminShared: true`
      // so it stays visible on Master/Sub-Master portals until Admin clicks Remove IDs.
      const isOlderThanDefaultWindow = isPartyArchiveExpired(
        { date: snap.date, savedAt: snap.savedAt },
        Date.now(),
        liveBillingDate
      );
      try {
        let partiesToSync = cloudPartiesRef.current;
        if (partiesToSync.length === 0) {
          partiesToSync = await fetchAdminPartiesOnlyOnce(ownerUid, agencyId);
        }
        const shouldSyncAgencyDate = Boolean(
          !isAdminRestoredViewRef.current &&
            cloudAgencyRef.current.date &&
            latestStateRef.current.date &&
            cloudAgencyRef.current.date !== latestStateRef.current.date
        );
        const failedNames: string[] = [];
        const [updatedCount] = await Promise.all([
          syncAdminRestoredArchiveToPartiesCloud(
            agencyId,
            ownerUid,
            snap.date,
            snap,
            partiesToSync,
            latestStateRef.current.config,
            authUser.uid,
            (names) => failedNames.push(...names),
            isOlderThanDefaultWindow,
            true
          ),
          shouldSyncAgencyDate
            ? syncAdminAgencyState(latestStateRef.current).catch(() => {})
            : Promise.resolve(),
        ]);
        if (failedNames.length > 0) {
          showToast(
            `${formatDateDDMM(snap.date)} sync incomplete (${failedNames.slice(0, 3).join(', ')}) — 1 baar dubara Sync IDs dabayein`,
            5000
          );
          return;
        }
        // Clear any previous Admin-removed flag for this date and notify local preview caches to refresh
        try {
          const removedKey = `kk-admin-removed-party-archive-dates:v1:${agencyId}`;
          const rawRemoved = window.localStorage.getItem(removedKey);
          if (rawRemoved) {
            const arr = JSON.parse(rawRemoved) as string[];
            if (Array.isArray(arr)) {
              const filtered = arr.filter((d) => d !== snap.date);
              window.localStorage.setItem(removedKey, JSON.stringify(filtered));
            }
          }
          window.localStorage.setItem(
            `kk-admin-party-archive-mutation-ts:${agencyId}`,
            String(Date.now())
          );
        } catch {
          // Ignore storage error
        }
        AppSounds.success();
        if (updatedCount > 0) {
          showToast(
            `${formatDateDDMM(snap.date)} ${updatedCount} Master / Sub-Master ID${updatedCount === 1 ? '' : 's'} ko de diya gaya ✓`
          );
        } else {
          showToast(`${formatDateDDMM(snap.date)} already up to date on all Master / Seller IDs ✓`);
        }
      } catch (err) {
        console.error('[KK Agency] Manual archive sync failed:', err);
        if (isFirestoreQuotaExceededError(err)) {
          showToast(
            'Firebase Daily Limit full hai — 1:30 PM IST reset ya Upgrade ke baad Sync IDs dabayein',
            5200
          );
          return;
        }
        let reason = '';
        const rawMsg = err instanceof Error ? err.message : String(err || '');
        if (rawMsg.startsWith('{')) {
          try {
            const parsed = JSON.parse(rawMsg) as { error?: string };
            reason = String(parsed.error || '').slice(0, 90);
          } catch {
            reason = rawMsg.slice(0, 90);
          }
        } else {
          reason = rawMsg.slice(0, 90);
        }
        showToast(reason ? `Sync failed: ${reason}` : 'Sync failed — please try again', 4500);
      }
    },
    [cloudSession, authUser, showToast]
  );

  const handleRemoveSingleArchiveFromParties = useCallback(
    async (snap: DaySnapshot) => {
      if (cloudSession.kind !== 'admin' || !authUser || !cloudAgencyRef.current) {
        showToast('Cloud Admin sign-in required to remove Master/Sub-Master archives');
        return;
      }
      const agencyId = cloudSession.agencyId;
      const ownerUid = cloudAgencyRef.current.ownerUid || cloudSession.ownerUid;
      try {
        let partiesToSync = cloudPartiesRef.current;
        if (partiesToSync.length === 0) {
          partiesToSync = await fetchAdminPartiesOnlyOnce(ownerUid, agencyId);
        }
        const deletedCount = await removeAdminArchiveFromPartiesCloud(
          agencyId,
          ownerUid,
          authUser.uid,
          snap.date,
          partiesToSync
        );
        // Remember removed date so automatic background reconcile does not re-push it,
        // and purge this date from same-device Admin Preview localStorage caches.
        try {
          const removedKey = `kk-admin-removed-party-archive-dates:v1:${agencyId}`;
          const rawRemoved = window.localStorage.getItem(removedKey);
          const existing = rawRemoved ? (JSON.parse(rawRemoved) as string[]) : [];
          const nextRemoved = Array.from(
            new Set([...(Array.isArray(existing) ? existing : []), snap.date])
          ).slice(-30);
          window.localStorage.setItem(removedKey, JSON.stringify(nextRemoved));
          window.localStorage.setItem(
            `kk-admin-party-archive-mutation-ts:${agencyId}`,
            String(Date.now())
          );
          const prefix = `kk-party-archives:${agencyId}:`;
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (!k || !k.startsWith(prefix)) continue;
            const rawVal = window.localStorage.getItem(k);
            if (!rawVal) continue;
            const parsed = JSON.parse(rawVal) as DaySnapshot[];
            if (Array.isArray(parsed)) {
              const cleaned = parsed.filter((item) => item && item.date !== snap.date);
              if (cleaned.length !== parsed.length) {
                window.localStorage.setItem(k, JSON.stringify(cleaned));
              }
            }
          }
        } catch {
          // Ignore storage error
        }
        AppSounds.success();
        if (deletedCount > 0) {
          showToast(
            `${formatDateDDMM(snap.date)} ${deletedCount} Master / Sub-Master ID${deletedCount === 1 ? '' : 's'} se remove ho gaya (Admin me safe hai) ✓`
          );
        } else {
          showToast(
            `${formatDateDDMM(snap.date)} Master / Sub-Master IDs me maujood nahi tha (Admin me safe hai) ✓`
          );
        }
      } catch (err) {
        if (isFirestoreQuotaExceededError(err)) {
          showToast(
            'Firebase Daily Limit full hai — 1:30 PM IST reset ya Upgrade ke baad Remove IDs dabayein',
            5200
          );
          return;
        }
        showToast(
          `Remove IDs failed (${formatDateDDMM(snap.date)}) — internet check karke dubara try karein`,
          4500
        );
      }
    },
    [cloudSession, authUser, showToast]
  );

  // Automatic Background Reconciliation (Admin-only, 1 read pass, writes ONLY diffs or missing dates):
  // Ensures every Admin Archive (both Close Day snapshots and restored edits) is automatically synced
  // to every Master, Sub-Master & Seller's `partyArchives` without needing manual re-edits.
  const cloudAgencyOwnerUid = cloudAgency?.ownerUid || '';
  useEffect(() => {
    if (
      cloudSession.kind !== 'admin' ||
      !authUser ||
      !cloudAgencyOwnerUid ||
      !cloudHydrated ||
      !adminVaultHydrated ||
      isAdminRestoredView ||
      cloudParties.length === 0 ||
      state.history.length === 0
    ) {
      return;
    }

    const agencyId = cloudSession.agencyId;
    const removedDatesSet = new Set<string>();
    try {
      const rawRemoved = window.localStorage.getItem(`kk-admin-removed-party-archive-dates:v1:${agencyId}`);
      if (rawRemoved) {
        const parsed = JSON.parse(rawRemoved) as string[];
        if (Array.isArray(parsed)) parsed.forEach((d) => removedDatesSet.add(d));
      }
    } catch {
      // Ignore storage error
    }

    const activeRefDate = state.date || getTodayIsoDate();
    const nowMs = Date.now();
    const recentUnique: DaySnapshot[] = [];
    const seenDates = new Set<string>();
    for (const h of state.history) {
      if (!h?.date || seenDates.has(h.date)) continue;
      seenDates.add(h.date);
      if (removedDatesSet.has(h.date)) continue;
      if (isPartyArchiveExpired(h, nowMs, activeRefDate)) continue;
      recentUnique.push(h);
      if (recentUnique.length >= 2) break;
    }
    if (recentUnique.length === 0) return;

    const partyArchCacheKey = `kk-synced-party-archive-dates:v1:${agencyId}`;
    let syncedDateMap: Record<string, string> = {};
    try {
      const raw = window.localStorage.getItem(partyArchCacheKey);
      if (raw) syncedDateMap = JSON.parse(raw) as Record<string, string>;
    } catch {
      syncedDateMap = {};
    }

    // Ultra-Low-Read & Ultra-Low-Write: ONLY reconcile current/previous-day archive dates whose snapshot
    // content actually changed or is newly created (NEVER sync >1-day-old dates to Master/Sub-Master!).
    const unsyncedItems: Array<{ snap: DaySnapshot; sig: string }> = [];
    for (const h of recentUnique) {
      const snapSig = `${h.date}:${h.totalSold}:${h.totalBill}:${h.totalPrize}:${h.totalNetPayable}:${(h.prizeList || []).length}:${(h.sellerSummaries || []).map((s) => `${s.name}=${s.mor}/${s.day}/${s.eve}/${s.sold}/${s.prizeTotal}/${s.due}/${s.joma}/${s.total}`).join(',')}`;
      const cachedSig = syncedDateMap[h.date] || '';
      const cachedSnapPart = cachedSig.split('##')[0];
      if (cachedSnapPart !== snapSig) {
        unsyncedItems.push({ snap: h, sig: snapSig });
      }
    }
    if (unsyncedItems.length === 0) return;

    const fullSig = unsyncedItems.map((u) => u.sig).join('|');
    if (fullSig === reconciledHistorySigRef.current) return;

    const ownerUid = cloudAgencyOwnerUid || cloudSession.ownerUid;
    const actorUid = authUser.uid;
    const timer = window.setTimeout(() => {
      if (
        isAdminRestoredViewRef.current ||
        dayCloseSyncingRef.current ||
        Boolean(pendingRestoredCloudPromiseRef.current) ||
        isFirestoreQuotaCooldownActive()
      ) {
        return;
      }
      reconciledHistorySigRef.current = fullSig;
      const partialFailed: string[] = [];
      void syncAdminArchivesBatchToPartiesCloud(
        agencyId,
        ownerUid,
        actorUid,
        unsyncedItems.map((u) => u.snap),
        cloudPartiesRef.current,
        latestStateRef.current.config,
        true,
        (names) => partialFailed.push(...names),
        activeRefDate
      )
        .then((syncedCount) => {
          if (partialFailed.length === 0) {
            for (const u of unsyncedItems) {
              syncedDateMap[u.snap.date] = u.sig;
            }
            try {
              window.localStorage.setItem(partyArchCacheKey, JSON.stringify(syncedDateMap));
            } catch {
              // Ignore storage quota errors
            }
          } else {
            reconciledHistorySigRef.current = '';
          }
          if (syncedCount > 0) {
            showToast(`Master / Sub-Master archives synced (${syncedCount} updated) ✓`, 3500);
          }
        })
        .catch((err) => {
          // Allow retry on next state change if offline or failed
          reconciledHistorySigRef.current = '';
          console.error('[KK Agency] Background archive reconcile skipped:', err);
        });
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    cloudSession,
    authUser,
    cloudAgencyOwnerUid,
    cloudHydrated,
    adminVaultHydrated,
    isAdminRestoredView,
    cloudParties,
    state.history,
    showToast,
  ]);

  // One-time self-heal if Admin reloaded while ALREADY inside a Restored Archive view created
  // before per-day limitBill tracking existed (prevents live day's Due/Joma from leaking onto the restored archive).
  useEffect(() => {
    if (!adminRestoredMode || state.date !== adminRestoredMode.restoredDate) return;
    if (adminRestoredMode.restoredOriginalLimitBill) return;
    const cur = latestStateRef.current;
    const targetSnap = cur.history.find(
      (h) =>
        (adminRestoredMode.restoredSnapId && h.id === adminRestoredMode.restoredSnapId) ||
        h.date === adminRestoredMode.restoredDate
    );
    const liveLB: LimitBillState = adminRestoredMode.liveBackup.limitBill ||
      cur.limitBill || { rate: 10.3, joma: 0, due: 0 };
    const updatedLiveBackup: DaySnapshot = {
      ...adminRestoredMode.liveBackup,
      limitBill: liveLB,
    };
    const effectiveTargetSnap: DaySnapshot =
      targetSnap ||
      buildExactSnapshotFromState(cur, adminRestoredMode.restoredTrigger || 'manual');
    const resolvedLB = resolveSnapshotLimitBill(
      effectiveTargetSnap,
      updatedLiveBackup,
      cur.history,
      cur.config,
      liveLB
    );
    const origClosingNet = round2(
      computeLimitBillFreshForDate(
        effectiveTargetSnap.date,
        effectiveTargetSnap.winningRaw,
        cur.config,
        resolvedLB.rate
      ).fresh -
        resolvedLB.joma +
        resolvedLB.due
    );
    lastRestoredEditSigRef.current = '';
    updateAdminRestoredMode({
      ...adminRestoredMode,
      restoredOriginalLimitBill: resolvedLB,
      restoredOriginalLimitClosingNet: origClosingNet,
      restoredLimitBillChanged: false,
      liveBackup: updatedLiveBackup,
      liveOriginalLimitBill: liveLB,
    });
    setState((prev) => {
      if (prev.date !== adminRestoredMode.restoredDate) return prev;
      return {
        ...prev,
        limitBill: resolvedLB,
      };
    });
  }, [
    adminRestoredMode,
    state.date,
    buildExactSnapshotFromState,
    resolveSnapshotLimitBill,
    computeLimitBillFreshForDate,
    updateAdminRestoredMode,
    setState,
  ]);

  // Admin-only Restored Archive Auto-Sync:
  // Whenever Admin edits Joma, Due, Rate, Entries, Winning numbers, or Limit Bill on a restored date (e.g. 24/11),
  // automatically update Admin Archive, every Master/Sub-Master/Seller's Archive for that date,
  // AND cleanly cascade the carry-forward Due/Joma adjustment to Current Day (liveDate) without touching live entries!
  useEffect(() => {
    if (!adminRestoredMode || state.date !== adminRestoredMode.restoredDate) return;

    const sig = serializeRestoredWorkingSig(state);
    if (!lastRestoredEditSigRef.current) {
      lastRestoredEditSigRef.current = sig;
      return;
    }
    if (sig === lastRestoredEditSigRef.current) return;

    const timer = window.setTimeout(() => {
      const mode = adminRestoredModeRef.current;
      const cur = latestStateRef.current;
      if (!mode || cur.date !== mode.restoredDate) return;

      const latestSig = serializeRestoredWorkingSig(cur);
      if (latestSig === lastRestoredEditSigRef.current) return;
      lastRestoredEditSigRef.current = latestSig;

      const existingSnap = cur.history.find(
        (h) => (mode.restoredSnapId && h.id === mode.restoredSnapId) || h.date === mode.restoredDate
      );
      const { editedSnap, changedSellerNames, baselineTotalsForDelta, limitBillChanged } =
        buildSurgicalRestoredSnapshot(cur, mode, existingSnap);

      if (changedSellerNames.size === 0 && !limitBillChanged) return;

      const {
        nextHistory,
        updatedLiveSellers,
        updatedLiveLimitBill,
        limitBillChanged: finalLimitBillChanged,
        cascadedSnapshots,
        changedSellerNames: finalChanged,
      } = cascadeRestoredEdit(
        editedSnap,
        mode,
        cur.history,
        changedSellerNames,
        baselineTotalsForDelta,
        limitBillChanged,
        cur.config
      );

      // Only update liveBackup immediately in local-only mode; in Cloud Admin mode
      // pushRestoredCascadeToCloud commits ONLY edited sellers & Limit Bill into liveBackup strictly AFTER archive cloud sync succeeds!
      const isCloudAdminMode =
        cloudSession.kind === 'admin' && Boolean(authUser) && Boolean(cloudAgencyRef.current);
      const changedList = Array.from(finalChanged);
      updateAdminRestoredMode({
        ...mode,
        restoredSnapId: editedSnap.id,
        restoredChangedSellerNames: Array.from(
          new Set([...(mode.restoredChangedSellerNames || []), ...changedList])
        ),
        restoredLimitBillChanged: Boolean(mode.restoredLimitBillChanged || finalLimitBillChanged),
        ...(isCloudAdminMode
          ? {}
          : {
              liveBackup: {
                ...mode.liveBackup,
                sellers: updatedLiveSellers,
                ...(finalLimitBillChanged && updatedLiveLimitBill
                  ? { limitBill: updatedLiveLimitBill }
                  : {}),
              },
            }),
      });

      setState((prev) => ({
        ...prev,
        history: nextHistory,
      }));

      // Coalesce rapid archive edits (~700ms quiet window; instant flush on minimize/Back-to-Live)
      // syncing STRICTLY the edited seller(s) / Limit Bill only!
      setRestoredSyncState('syncing');
      restoredCloudDirtyRef.current = true;
      pendingRestoredCloudPayloadRef.current = {
        nextHistory,
        recycleBin: cur.recycleBin || [],
        cascadedSnapshots,
        updatedLiveSellers,
        changedSellerNames: changedList,
        config: cur.config,
        updatedLiveLimitBill,
        limitBillChanged: finalLimitBillChanged,
      };
      if (restoredCloudFlushTimerRef.current !== null) {
        window.clearTimeout(restoredCloudFlushTimerRef.current);
      }
      restoredCloudFlushTimerRef.current = window.setTimeout(() => {
        restoredCloudFlushTimerRef.current = null;
        const payload = pendingRestoredCloudPayloadRef.current;
        if (!restoredCloudDirtyRef.current || !payload) return;
        restoredCloudDirtyRef.current = false;
        pendingRestoredCloudPayloadRef.current = null;
        void pushRestoredCascadeToCloud(
          payload.nextHistory,
          payload.recycleBin,
          payload.cascadedSnapshots,
          payload.updatedLiveSellers,
          payload.config,
          payload.changedSellerNames,
          payload.updatedLiveLimitBill,
          payload.limitBillChanged
        );
      }, 700);
    }, 300);

    return () => window.clearTimeout(timer);
  }, [
    adminRestoredMode,
    state.date,
    state.sellers,
    state.entries,
    state.winningRaw,
    state.limitBill,
    serializeRestoredWorkingSig,
    buildSurgicalRestoredSnapshot,
    cascadeRestoredEdit,
    updateAdminRestoredMode,
    pushRestoredCascadeToCloud,
    setState,
  ]);

  // Flush any pending Restored Archive cloud edits when app is minimized/closed
  useEffect(() => {
    if (!adminRestoredMode) return;
    const flushRestoredBeforeLeave = () => {
      if (restoredCloudFlushTimerRef.current !== null) {
        window.clearTimeout(restoredCloudFlushTimerRef.current);
        restoredCloudFlushTimerRef.current = null;
      }
      const payload = pendingRestoredCloudPayloadRef.current;
      if (!restoredCloudDirtyRef.current || !payload) return;
      restoredCloudDirtyRef.current = false;
      pendingRestoredCloudPayloadRef.current = null;
      void pushRestoredCascadeToCloud(
        payload.nextHistory,
        payload.recycleBin,
        payload.cascadedSnapshots,
        payload.updatedLiveSellers,
        payload.config,
        payload.changedSellerNames,
        payload.updatedLiveLimitBill,
        payload.limitBillChanged
      );
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushRestoredBeforeLeave();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flushRestoredBeforeLeave);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flushRestoredBeforeLeave);
    };
  }, [adminRestoredMode, pushRestoredCascadeToCloud]);

  const handleExitAdminRestoredMode = () => {
    if (!adminRestoredMode) return;
    AppSounds.tap();
    if (restoredCloudFlushTimerRef.current !== null) {
      window.clearTimeout(restoredCloudFlushTimerRef.current);
      restoredCloudFlushTimerRef.current = null;
    }
    const mode = adminRestoredModeRef.current || adminRestoredMode;
    const { liveBackup, liveDate } = mode;
    const cur = latestStateRef.current;
    const latestWorkingSig = serializeRestoredWorkingSig(cur);
    const hasUnflushedEdits =
      restoredCloudDirtyRef.current ||
      Boolean(lastRestoredEditSigRef.current && latestWorkingSig !== lastRestoredEditSigRef.current);
    restoredCloudDirtyRef.current = false;
    pendingRestoredCloudPayloadRef.current = null;

    const isCloudAdminMode =
      cloudSession.kind === 'admin' && Boolean(authUser) && Boolean(cloudAgencyRef.current);
    let nextHistory = cur.history;
    let updatedLiveSellers = liveBackup.sellers;
    let updatedLiveLimitBill: LimitBillState | undefined =
      liveBackup.limitBill || mode.liveOriginalLimitBill;
    let cascadedSnapshots: DaySnapshot[] = [];
    let unflushedChangedSet = new Set<string>();
    let unflushedUpdatedLiveForCloud: Seller[] = liveBackup.sellers;
    let unflushedUpdatedLiveLimitBill: LimitBillState | undefined = updatedLiveLimitBill;
    let unflushedLimitBillChanged = false;
    if (hasUnflushedEdits) {
      const existingSnap = cur.history.find(
        (h) => (mode.restoredSnapId && h.id === mode.restoredSnapId) || h.date === mode.restoredDate
      );
      const { editedSnap, changedSellerNames, baselineTotalsForDelta, limitBillChanged } =
        buildSurgicalRestoredSnapshot(cur, mode, existingSnap);
      const cascaded = cascadeRestoredEdit(
        editedSnap,
        mode,
        cur.history,
        changedSellerNames,
        baselineTotalsForDelta,
        limitBillChanged,
        cur.config
      );
      nextHistory = cascaded.nextHistory;
      // In Cloud Admin mode, do NOT apply unsynced archive deltas onto Current Day before cloud archive sync succeeds!
      updatedLiveSellers = isCloudAdminMode ? liveBackup.sellers : cascaded.updatedLiveSellers;
      updatedLiveLimitBill = isCloudAdminMode
        ? liveBackup.limitBill || mode.liveOriginalLimitBill
        : cascaded.updatedLiveLimitBill || liveBackup.limitBill || mode.liveOriginalLimitBill;
      unflushedUpdatedLiveForCloud = cascaded.updatedLiveSellers;
      unflushedUpdatedLiveLimitBill = cascaded.updatedLiveLimitBill;
      unflushedLimitBillChanged = cascaded.limitBillChanged;
      cascadedSnapshots = cascaded.cascadedSnapshots;
      unflushedChangedSet = cascaded.changedSellerNames;
    }

    // Clear restored flag FIRST so cloud live sync can resume cleanly on the live date
    lastRestoredEditSigRef.current = '';
    setRestoredSyncState('idle');
    updateAdminRestoredMode(null);
    const today = getTodayIsoDate();
    skipAutoRolloverDateRef.current = liveDate < today ? liveDate : null;

    // Reset sheet tracking refs so any Master/Sub-Master entries submitted while Admin
    // was viewing an old archive merge back into Admin's Live ledger immediately.
    lastAgencySigRef.current = '';
    lastCloudSheetSigRef.current = {};
    lastAdminPushSigRef.current = {};
    subSheetMergedSigRef.current = {};
    sheetsHydratedOnceRef.current = false;
    lastCloudAgentSheetSigRef.current = {};
    lastAdminAgentPushSigRef.current = {};
    agentSheetsHydratedOnceRef.current = false;

    const prevCur = latestStateRef.current;
    const preservedCurrentSellers = prevCur.sellers.map((s) => ({
      ...s,
      due: 0,
      joma: 0,
    }));
    const mergedLiveSellers = mergeWithPermanentSellers(
      updatedLiveSellers,
      preservedCurrentSellers
    );
    // ONLY mark the actually edited seller(s) as pending sync (NEVER mark untouched sellers!)
    const allEditedNamesInSession = new Set<string>([
      ...(mode.restoredChangedSellerNames || []),
      ...Array.from(unflushedChangedSet),
    ]);
    if (allEditedNamesInSession.size > 0) {
      hasLocalSellerMutationRef.current = true;
      const editedKeys = mergedLiveSellers
        .filter((s) => allEditedNamesInSession.has(s.name.trim().toUpperCase()))
        .flatMap((s) => [s.id, s.name.trim().toUpperCase()]);
      if (editedKeys.length > 0) {
        markPendingSellerSync(editedKeys);
      }
    }
    const nextLiveLimitBill: LimitBillState = updatedLiveLimitBill ||
      liveBackup.limitBill ||
      mode.liveOriginalLimitBill ||
      prevCur.limitBill || { rate: 10.3, joma: 0, due: 0 };
    applyImmediateState(
      {
        ...prevCur,
        date: liveDate,
        config: {
          ...prevCur.config,
          pausedAutoArchiveDate: liveDate < today ? liveDate : undefined,
        },
        sellers: mergedLiveSellers,
        limitBill: nextLiveLimitBill,
        entries: {
          '1PM': normalizeRowsKeepOneTrailing(liveBackup.entries['1PM'] || []),
          '6PM': normalizeRowsKeepOneTrailing(liveBackup.entries['6PM'] || []),
          '8PM': normalizeRowsKeepOneTrailing(liveBackup.entries['8PM'] || []),
        },
        winningRaw: liveBackup.winningRaw,
        history: nextHistory,
      },
      true
    );

    // Only push archive cascade to Firestore if Admin actually edited seller(s) or Limit Bill on this restored archive
    if (hasUnflushedEdits && (unflushedChangedSet.size > 0 || unflushedLimitBillChanged)) {
      void pushRestoredCascadeToCloud(
        nextHistory,
        cur.recycleBin || [],
        cascadedSnapshots,
        unflushedUpdatedLiveForCloud,
        cur.config,
        unflushedChangedSet,
        unflushedUpdatedLiveLimitBill,
        unflushedLimitBillChanged
      ).then((syncedOk) => {
        // Apply updated Due/Joma (and Limit Bill if edited) onto live state ONLY after cloud archive sync succeeded!
        if (syncedOk) {
          setState((prevLive) => {
            if (prevLive.date !== liveDate) return prevLive;
            const liveByUpper = new Map<string, Seller>();
            for (const s of unflushedUpdatedLiveForCloud) {
              const k = (s.name || '').trim().toUpperCase();
              if (k) liveByUpper.set(k, s);
            }
            return {
              ...prevLive,
              sellers: prevLive.sellers.map((s) => {
                const k = (s.name || '').trim().toUpperCase();
                if (!unflushedChangedSet.has(k)) return s;
                const match = liveByUpper.get(k);
                return match ? { ...s, due: match.due, joma: match.joma } : s;
              }),
              ...(unflushedLimitBillChanged && unflushedUpdatedLiveLimitBill
                ? { limitBill: unflushedUpdatedLiveLimitBill }
                : {}),
            };
          });
        }
      });
    }

    setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
    setSessionHistory({
      '1PM': { undo: [], redo: [] },
      '6PM': { undo: [], redo: [] },
      '8PM': { undo: [], redo: [] },
    });
    showToast(
      `Back to Live (${formatDateDDMM(liveDate)}) · Archive & Current Day Due/Joma synced`
    );
  };

  const performArchiveAndRollover = (
    trigger: DaySnapshot['trigger'] = 'manual',
    explicitNextDate?: string
  ) => {
    // Never accidentally close day / overwrite Master & Sub-Master while Admin is viewing a restored old archive
    if (adminRestoredMode) {
      const liveDateLabel = formatDateDDMM(adminRestoredMode.liveDate);
      handleExitAdminRestoredMode();
      showToast(
        `Pehle Live date (${liveDateLabel}) par wapas aa gaye — ab dubara Close Day / Archive dabayein.`,
        5200
      );
      return;
    }

    // Always compute snapshot & carry-forward balances synchronously from latestStateRef.current
    // (never rely on deferredSessionComputations or stale React closure state!)
    const curr = latestStateRef.current;
    const closedDate = curr.date;
    // Guarantee any Share Admin rows present in cloudAgentSheets for this closedDate (or earlier)
    // that haven't finished merging into curr.entries are preserved inside Main Admin's Archive
    // before clearAgentSheetsTask resets Share Admin's live sheet.
    const closedEntries: Record<SessionId, TicketEntryRow[]> = {
      '1PM': [...(curr.entries['1PM'] || [])],
      '6PM': [...(curr.entries['6PM'] || [])],
      '8PM': [...(curr.entries['8PM'] || [])],
    };
    if (cloudSession.kind === 'admin' && cloudAgentSheetsRef.current.length > 0) {
      for (const ash of cloudAgentSheetsRef.current) {
        if (ash.date && closedDate && ash.date > closedDate) continue;
        const agentPrefix = `agent::${ash.agentId}::`;
        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          const rawList =
            sid === '1PM' ? ash.entries1PM : sid === '6PM' ? ash.entries6PM : ash.entries8PM;
          const sanitized = sanitizeSheetEntriesForCloud(rawList || [], undefined, AGENT_SHEET_MAX_ROWS).filter(
            (r) =>
              !adminExplicitlyDeletedAgentRowsRef.current.has(`${ash.agentId}::${sid}::${r.id}`)
          );
          if (sanitized.length === 0) continue;
          const resolvedAgentNames = computeResolvedNames(sanitized);
          const existingIds = new Set(
            closedEntries[sid]
              .filter((r) => !isRowBlank(r))
              .map((r) => r.id)
          );
          const missingRows: TicketEntryRow[] = [];
          for (let i = 0; i < sanitized.length; i += 1) {
            const r = sanitized[i];
            const prefixedId = r.id.startsWith(agentPrefix) ? r.id : `${agentPrefix}${r.id}`;
            if (!existingIds.has(prefixedId) && !existingIds.has(r.id)) {
              missingRows.push({
                ...r,
                id: prefixedId,
                name: r.name.trim() ? r.name : resolvedAgentNames[i] || '',
              });
            }
          }
          if (missingRows.length > 0) {
            const currentResolved = computeResolvedNames(closedEntries[sid]);
            const preservedCurrent = closedEntries[sid]
              .filter((r) => !isRowBlank(r))
              .map((r, idx) => (r.name.trim() ? r : { ...r, name: currentResolved[idx] || '' }));
            closedEntries[sid] = normalizeRowsKeepOneTrailing([
              ...preservedCurrent,
              ...missingRows,
            ]);
          }
        }
      }
    }
    const closedWinningRaw = {
      '1PM': curr.winningRaw['1PM'] || '',
      '6PM': curr.winningRaw['6PM'] || '',
      '8PM': curr.winningRaw['8PM'] || '',
    };
    const closedConfig = curr.config;
    const closedComps: Record<SessionId, SessionComputation> = {
      '1PM': processSessionRows(closedEntries['1PM'] || [], '1PM', closedConfig),
      '6PM': processSessionRows(closedEntries['6PM'] || [], '6PM', closedConfig),
      '8PM': processSessionRows(closedEntries['8PM'] || [], '8PM', closedConfig),
    };
    const closedParsedWinning = parseWinningNumbers(closedWinningRaw);
    const closedHasWinning =
      closedParsedWinning['1PM'].length > 0 ||
      closedParsedWinning['6PM'].length > 0 ||
      closedParsedWinning['8PM'].length > 0;
    const closedPrizeData = closedHasWinning
      ? generatePrizeAndLimitData(closedComps, closedParsedWinning, closedConfig)
      : { prizeList: [], limitPrizeGroups: [], limitGrandTotal: 0 };
    const closedPrizeList = closedPrizeData.prizeList;
    const closedVisibleSellers = curr.sellers;
    const closedSellerBills = computeSellerBills(
      closedVisibleSellers,
      closedComps,
      closedPrizeList,
      closedDate
    );

    const closedTotalSold = round2(closedSellerBills.reduce((a, b) => a + b.sold, 0));
    const closedTotalBill = round2(closedSellerBills.reduce((a, b) => a + b.bill, 0));
    const closedTotalPrize = round2(closedSellerBills.reduce((a, b) => a + b.prizeTotal, 0));
    const closedTotalNetPayable = round2(closedSellerBills.reduce((a, b) => a + b.total, 0));

    const currLimitBill: LimitBillState = {
      rate: round2(curr.limitBill?.rate ?? 10.3),
      joma: round2(curr.limitBill?.joma ?? 0),
      due: round2(curr.limitBill?.due ?? 0),
    };
    const closedLimitFresh = computeLimitBillFreshForDate(
      closedDate,
      closedWinningRaw,
      closedConfig,
      currLimitBill.rate
    ).fresh;
    const closedLimitBillNet = round2(
      closedLimitFresh - currLimitBill.joma + currLimitBill.due
    );
    const nextLimitBill: LimitBillState = {
      rate: currLimitBill.rate,
      due: closedLimitBillNet > 0 ? closedLimitBillNet : 0,
      joma: closedLimitBillNet < 0 ? round2(Math.abs(closedLimitBillNet)) : 0,
    };

    const snapshot: DaySnapshot = {
      id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: closedDate,
      savedAt: new Date().toISOString(),
      trigger,
      totalSold: closedTotalSold,
      totalBill: closedTotalBill,
      totalPrize: closedTotalPrize,
      totalNetPayable: closedTotalNetPayable,
      limitGrandTotal: closedPrizeData.limitGrandTotal,
      overLimitTotals: {
        '1PM': closedComps['1PM'].overLimitTotal,
        '6PM': closedComps['6PM'].overLimitTotal,
        '8PM': closedComps['8PM'].overLimitTotal,
      },
      sellerSummaries: closedSellerBills.map((b) => ({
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
      prizeList: closedPrizeList,
      limitPrizeGroups: closedPrizeData.limitPrizeGroups,
      sellers: curr.sellers,
      entries: closedEntries,
      winningRaw: closedWinningRaw,
      limitBill: currLimitBill,
    };

    const nextDate = explicitNextDate || getNextIsoDate(closedDate);

    skipAutoRolloverDateRef.current = null;
    setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
    setSessionHistory({
      '1PM': { undo: [], redo: [] },
      '6PM': { undo: [], redo: [] },
      '8PM': { undo: [], redo: [] },
    });

    const nextSellers: Seller[] = closedSellerBills.map((b) => {
      const net = round2(b.total);
      return {
        id: b.id,
        name: b.name,
        mobile: b.mobile,
        rate: b.rate,
        due: net > 0 ? net : 0,
        joma: net < 0 ? round2(Math.abs(net)) : 0,
      };
    });
    hasLocalSellerMutationRef.current = true;
    markPendingSellerSync(
      nextSellers.flatMap((s) => [s.id, s.name.trim().toUpperCase()])
    );
    const nextAgencyState: AppState = {
      ...curr,
      date: nextDate,
      config: {
        ...curr.config,
        pausedAutoArchiveDate: undefined,
      },
      sellers: nextSellers,
      limitBill: nextLimitBill,
      entries: {
        '1PM': createBlankRows(1),
        '6PM': createBlankRows(1),
        '8PM': createBlankRows(1),
      },
      winningRaw: { '1PM': '', '6PM': '', '8PM': '' },
      ...(() => {
        const partitionedClose = partitionArchiveSnapshots(
          preserveSavedSnapshots([snapshot, ...curr.history]),
          curr.recycleBin || [],
          Date.now(),
          nextDate
        );
        return {
          history: partitionedClose.history,
          recycleBin: partitionedClose.recycleBin,
        };
      })(),
    };

    const activeActorUid = authUser?.uid || auth.currentUser?.uid || '';
    const initialParties =
      cloudSession.kind === 'admin' && activeActorUid ? [...cloudPartiesRef.current] : [];
    const initialSheets =
      cloudSession.kind === 'admin' && activeActorUid ? [...cloudSheetsRef.current] : [];
    const emptySig = serializeFullSheetCanonical([], [], []);

    if (cloudSession.kind === 'admin' && activeActorUid) {
      const initialAgents = [...cloudAgentsRef.current];
      const initialAgentSheets = [...cloudAgentSheetsRef.current];

      // Lock Reactive Live Merge & pending Admin->Seller/Agent push timers BEFORE flushing nextDate
      // so yesterday's Master/Sub-Master/Agent entries can NEVER bounce back onto nextDate!
      dayCloseSyncingRef.current = true;
      Object.values(partyPushTimersRef.current).forEach((t) => window.clearTimeout(t));
      partyPushTimersRef.current = {};
      partyLastQueuedSigRef.current = {};
      Object.values(agentPushTimersRef.current).forEach((t) => window.clearTimeout(t));
      agentPushTimersRef.current = {};
      agentLastQueuedSigRef.current = {};

      const pendingClearPartyIds = new Set<string>();
      const preCloseSigs: Record<string, string> = {};
      for (const sh of initialSheets) {
        const shSig = serializeFullSheetCanonical(
          sanitizeSheetEntriesForCloud(sh.entries1PM || [], sh.partyName),
          sanitizeSheetEntriesForCloud(sh.entries6PM || [], sh.partyName),
          sanitizeSheetEntriesForCloud(sh.entries8PM || [], sh.partyName)
        );
        preCloseSigs[sh.partyId] = shSig;
        if (shSig !== emptySig || (sh.date && sh.date <= closedDate)) {
          pendingClearPartyIds.add(sh.partyId);
        }
      }
      for (const party of initialParties) {
        if (party.role === 'admin') continue;
        lastCloudSheetSigRef.current[party.partyId] = emptySig;
        lastAdminPushSigRef.current[party.partyId] = emptySig;
        if (party.parentMasterId) {
          const rootMaster =
            resolveTopLevelMasterParty(party.partyId, initialParties) ||
            initialParties.find((p) => p.partyId === party.parentMasterId);
          const effectiveSellerName = (rootMaster?.name || party.name).trim();
          subSheetMergedSigRef.current[party.partyId] = `${effectiveSellerName.toUpperCase()}::${emptySig}`;
        }
      }

      const pendingClearAgentIds = new Set<string>();
      const preCloseAgentSigs: Record<string, string> = {};
      for (const ash of initialAgentSheets) {
        const ashSig = serializeFullSheetCanonical(
          sanitizeSheetEntriesForCloud(ash.entries1PM || [], undefined, AGENT_SHEET_MAX_ROWS),
          sanitizeSheetEntriesForCloud(ash.entries6PM || [], undefined, AGENT_SHEET_MAX_ROWS),
          sanitizeSheetEntriesForCloud(ash.entries8PM || [], undefined, AGENT_SHEET_MAX_ROWS)
        );
        preCloseAgentSigs[ash.agentId] = ashSig;
        if (ashSig !== emptySig || (ash.date && ash.date <= closedDate)) {
          pendingClearAgentIds.add(ash.agentId);
        }
      }
      for (const ag of initialAgents) {
        lastCloudAgentSheetSigRef.current[ag.agentId] = emptySig;
        lastAdminAgentPushSigRef.current[ag.agentId] = emptySig;
      }
      adminExplicitlyDeletedAgentRowsRef.current.clear();
      adminEditedAgentRowsRef.current.clear();
      adminPendingRemoteMutationAgentsRef.current.clear();
      const activeInitialAgents = initialAgents.filter((a) => a.active);
      const closePreviewExcl = activeInitialAgents.length === 1 ? activeInitialAgents[0].agentId : '*';
      const emptyPreviewSig = `${nextDate}::${closePreviewExcl}::[]::[]::[]`;
      lastAgentPreviewSigRef.current = emptyPreviewSig;
      try {
        window.localStorage.setItem(`kk-agent-preview-sig:v2:${cloudSession.agencyId}`, emptyPreviewSig);
      } catch {
        // ignore storage errors
      }

      const closeStartedAtMs = Date.now();
      dayCloseGuardRef.current = {
        closedDate,
        nextDate,
        startedAtMs: closeStartedAtMs,
        guardUntilMs: closeStartedAtMs + 25000,
        startedSheetsSeq: sheetsSnapshotSeqRef.current,
        startedAgentSheetsSeq: agentSheetsSnapshotSeqRef.current,
        pendingClearPartyIds,
        preCloseSigs,
        pendingClearAgentIds,
        preCloseAgentSigs,
      };

      // Immediately wipe any cached Admin Preview boot storage for Entry Agents on this device
      // and optimistically reset local cloudAgentSheets to empty for nextDate so Preview or
      // sync effects can NEVER resurrect yesterday's Share Admin entries!
      try {
        const bootPrefix = `kk-agent-portal-boot-v1:${cloudSession.agencyId}:`;
        for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(bootPrefix)) {
            window.localStorage.removeItem(k);
          }
        }
      } catch {
        // ignore storage errors
      }
      if (initialAgentSheets.length > 0) {
        const optimisticAgentsCleared = initialAgentSheets.map((s) => ({
          ...s,
          date: nextDate,
          entries1PM: [],
          entries6PM: [],
          entries8PM: [],
          updatedByUid: activeActorUid,
        }));
        cloudAgentSheetsRef.current = optimisticAgentsCleared;
        setCloudAgentSheets(optimisticAgentsCleared);
      }
    }

    // Flush immediately & atomically to localStorage + IndexedDB + Permanent Sellers Vault
    applyImmediateState(nextAgencyState, true);

    if (cloudSession.kind === 'admin' && activeActorUid) {
      const adminUid = activeActorUid;
      const ownerUid = cloudAgencyRef.current?.ownerUid || cloudSession.ownerUid;
      const agencyId = cloudSession.agencyId;
      const adminUids = cloudAgencyRef.current?.adminUids || [ownerUid];

      // Mark empty ledger sig synchronously so debounced chunk sync doesn't trigger a duplicate clear write
      lastOwnLedgerSyncSigRef.current = `${nextDate}::${emptySig}`;

      // Immediately flush cleared live ledger chunks + newly closed Admin archive to Cloud Vault
      // (no debounce delay so a quick reload/switch can NEVER resurrect yesterday's ledger!)
      const rolloverRevMs = Math.max(Date.now(), lastSavedAtRef.current);
      const adminLedgerClearPromise = syncAdminLedgerChunksCloud(
        adminUid,
        ownerUid,
        adminUids,
        nextDate,
        nextAgencyState.entries,
        rolloverRevMs,
        adminChunkSigsRef.current,
        adminChunkIdsRef.current,
        agencyId
      ).catch((err) => {
        console.error('[KK Agency] Day Close live ledger clear sync failed:', err);
      });
      const adminArchiveSavePromise = syncAdminArchivesCloud(
        ownerUid,
        adminUids,
        nextAgencyState.history,
        nextAgencyState.recycleBin || [],
        adminArchiveSigsRef.current,
        adminArchiveDocIdsRef.current,
        agencyId,
        false,
        nextDate
      ).catch((err) => {
        console.error('[KK Agency] Day Close Admin archive cloud sync failed:', err);
      });

      showToast(
        `Closing ${formatDateDDMM(closedDate)} — Admin + sab Master/Sub-Master archive save ho raha hai...`,
        3200
      );

      void (async () => {
        try {
          // Immediately clear ALL Share Admin live sheets in Firestore right at the start of Close Day
          // (in parallel with STEP 1 party archives) — closedDate snapshot already captured 100% of
          // Share Admin's entries for Main Admin's Archive above, and awaiting this BEFORE agencyRolloverTask
          // ensures Share Admin devices NEVER see nextDate with yesterday's rows still sitting in Firestore!
          const clearAgentSheetsTask = (async () => {
            let agentsToClear = [...cloudAgentsRef.current];
            let existingAgentSheetIds = new Set(
              cloudAgentSheetsRef.current.map((s) => s.agentId)
            );
            if (agentsToClear.length === 0) {
              try {
                const fetchedAgents = await fetchAdminAgentsAndSheetsOnce(ownerUid, agencyId);
                agentsToClear = fetchedAgents.agents;
                existingAgentSheetIds = new Set(fetchedAgents.sheets.map((s) => s.agentId));
              } catch {
                // Ignore if no agents exist
              }
            }
            if (agentsToClear.length === 0) return;

            const nextSellerNames = Array.from(
              new Set(
                [...nextSellers.map((s) => s.name), ...curr.extraNames]
                  .map((n) => n.trim().toUpperCase())
                  .filter(Boolean)
              )
            ).slice(0, 200);
            const clearedAgentIds = new Set<string>();

            await Promise.all(
              agentsToClear.map(async (agent) => {
                lastCloudAgentSheetSigRef.current[agent.agentId] = emptySig;
                lastAdminAgentPushSigRef.current[agent.agentId] = emptySig;
                const relayCleared = await relayPushAdminAgentSheet({
                  agencyId: agent.agencyId,
                  agentId: agent.agentId,
                  agentName: agent.name,
                  date: nextDate,
                  sellerNames: nextSellerNames,
                  itemOptions: closedConfig.itemOptions,
                  limitThreshold: closedConfig.limitThreshold,
                  entries1PM: [],
                  entries6PM: [],
                  entries8PM: [],
                  changedSessions: ['1PM', '6PM', '8PM'],
                });
                if (relayCleared) {
                  clearedAgentIds.add(agent.agentId);
                }
                const hasExisting = existingAgentSheetIds.has(agent.agentId);
                for (let attempt = 0; attempt < 3; attempt += 1) {
                  try {
                    await pushAdminAgentSheetSyncCloud(
                      adminUid,
                      ownerUid,
                      adminUids,
                      agent,
                      nextDate,
                      nextSellerNames,
                      closedConfig.itemOptions,
                      closedConfig.limitThreshold,
                      [],
                      [],
                      [],
                      hasExisting,
                      ['1PM', '6PM', '8PM']
                    );
                    clearedAgentIds.add(agent.agentId);
                    break;
                  } catch (clearErr) {
                    if (isFirestoreQuotaExceededError(clearErr) || attempt === 2) {
                      console.error('[KK Agency] Could not clear Agent sheet on Day Close:', agent.name, clearErr);
                      break;
                    } else {
                      await new Promise((r) => window.setTimeout(r, 400 * (attempt + 1)));
                    }
                  }
                }
              })
            );

            try {
              await syncAdminAgentPreviewCloud(
                adminUid,
                ownerUid,
                adminUids,
                nextDate,
                { '1PM': [], '6PM': [], '8PM': [] },
                agencyId
              );
            } catch {
              // Non-blocking preview reset
            }

            if (clearedAgentIds.size > 0) {
              const optimisticAgentsCleared = cloudAgentSheetsRef.current.map((s) =>
                clearedAgentIds.has(s.agentId)
                  ? {
                      ...s,
                      date: nextDate,
                      entries1PM: [],
                      entries6PM: [],
                      entries8PM: [],
                      updatedByUid: adminUid,
                    }
                  : s
              );
              cloudAgentSheetsRef.current = optimisticAgentsCleared;
              setCloudAgentSheets(optimisticAgentsCleared);
            }
          })();

          let allParties = initialParties;
          let allSheets = initialSheets;

          // Safety net: if live subscriptions haven't settled yet, fetch fresh parties & sheets from Firestore
          if (allParties.length === 0 || allSheets.length === 0) {
            try {
              const fetched = await fetchAdminPartiesAndSheetsOnce(ownerUid, agencyId);
              if (fetched.parties.length > 0) allParties = fetched.parties;
              if (fetched.sheets.length > 0) allSheets = fetched.sheets;
            } catch (err) {
              console.error('[KK Agency] Could not load parties/sheets during Day Close:', err);
            }
          }

        const activeParties = allParties.filter((p) => p.active !== false && p.role !== 'admin');
        const existingSheetIds = new Set(allSheets.map((s) => s.partyId));
        const billByName = new Map(
          closedSellerBills.map((b) => [b.name.trim().toUpperCase(), b] as const)
        );
        const sheetByPartyId = new Map(
          allSheets.map((s) => [s.partyId, s] as const)
        );
        const resolvedNamesBySession: Record<SessionId, string[]> = {
          '1PM': computeResolvedNames(closedEntries['1PM'] || []),
          '6PM': computeResolvedNames(closedEntries['6PM'] || []),
          '8PM': computeResolvedNames(closedEntries['8PM'] || []),
        };

        const carriedSubBalances = new Map<string, { party: CloudPartyDoc; due: number; joma: number }>();
        const partyArchiveJobs: Array<{ party: CloudPartyDoc; snap: DaySnapshot }> = [];

        // Build full isolated daily archive snapshot (bills + entries + prizes + winning numbers)
        // for EVERY active Master, Sub-Master, Direct Seller & Sub-Seller so ALL of them get this closed date archived.
        for (const party of activeParties) {
          const partyUpper = party.name.trim().toUpperCase();
          const ownSheet = sheetByPartyId.get(party.partyId);
          const matchedTopBill = !party.parentMasterId ? billByName.get(partyUpper) : undefined;
          const directSubParties = allParties.filter(
            (sp) =>
              sp.parentMasterId === party.partyId &&
              sp.role !== 'admin' &&
              (sp.active ||
                Boolean(
                  sheetByPartyId.get(sp.partyId)?.entries1PM?.length ||
                    sheetByPartyId.get(sp.partyId)?.entries6PM?.length ||
                    sheetByPartyId.get(sp.partyId)?.entries8PM?.length
                ))
          );

          // Collect all descendant sub-parties under this party (L2, L3, L4...)
          const descendantParties: CloudPartyDoc[] = [];
          if (party.role === 'master' && directSubParties.length > 0) {
            const queue = [...directSubParties];
            const seenIds = new Set<string>([party.partyId]);
            while (queue.length > 0) {
              const cur = queue.shift()!;
              if (seenIds.has(cur.partyId)) continue;
              seenIds.add(cur.partyId);
              descendantParties.push(cur);
              for (const child of allParties) {
                if (
                  child.parentMasterId === cur.partyId &&
                  child.role !== 'admin' &&
                  !seenIds.has(child.partyId)
                ) {
                  queue.push(child);
                }
              }
            }
          }

          const collectOwnSessionRows = (sid: SessionId): TicketEntryRow[] => {
            const sheetRowsRaw =
              sid === '1PM'
                ? ownSheet?.entries1PM
                : sid === '6PM'
                  ? ownSheet?.entries6PM
                  : ownSheet?.entries8PM;
            const sheetRows = (sheetRowsRaw || []).filter((r) => !isRowBlank(r));

            if (!party.parentMasterId) {
              // For top-level Master/Seller: Admin's live closedEntries (with inherited blank names resolved)
              // is the freshest source, plus any unmerged rows from their cloud sheet.
              const sessionList = closedEntries[sid] || [];
              const resolvedList = resolvedNamesBySession[sid] || [];
              const adminMatched: TicketEntryRow[] = [];
              const seenRawIds = new Set<string>();
              const sellerPrefix = `seller::${party.partyId}::`;
              for (let i = 0; i < sessionList.length; i += 1) {
                const r = sessionList[i];
                if (isRowBlank(r)) continue;
                if (r.id.startsWith('sub::')) continue;
                if ((resolvedList[i] || '').trim().toUpperCase() === partyUpper) {
                  adminMatched.push({ ...r, name: party.name });
                  seenRawIds.add(r.id);
                  if (r.id.startsWith(sellerPrefix)) {
                    seenRawIds.add(r.id.slice(sellerPrefix.length));
                  }
                  if (r.id.startsWith('admin::')) {
                    seenRawIds.add(r.id.slice('admin::'.length));
                  } else {
                    seenRawIds.add(`admin::${r.id}`);
                  }
                }
              }
              for (const sr of sheetRows) {
                const rawSrId = sr.id.startsWith('admin::') ? sr.id.slice('admin::'.length) : sr.id;
                if (
                  seenRawIds.has(sr.id) ||
                  seenRawIds.has(rawSrId) ||
                  seenRawIds.has(`${sellerPrefix}${sr.id}`)
                ) {
                  continue;
                }
                adminMatched.push({ ...sr, name: party.name });
                seenRawIds.add(sr.id);
              }
              return adminMatched;
            }

            // For Sub-Seller / Sub-Master: prefer their cloud sheet, falling back to sub:: rows in Admin ledger
            if (sheetRows.length > 0) {
              return sheetRows;
            }
            const subPrefix = `sub::${party.partyId}::`;
            return (closedEntries[sid] || [])
              .filter((r) => !isRowBlank(r) && r.id.startsWith(subPrefix))
              .map((r) => ({ ...r, name: party.name }));
          };

          const collectBranchEntriesForDirectSub = (
            directSubId: string,
            sid: SessionId
          ): TicketEntryRow[] => {
            const branchIds = new Set<string>([directSubId]);
            const q = [directSubId];
            while (q.length > 0) {
              const curId = q.shift()!;
              for (const child of allParties) {
                if (child.parentMasterId === curId && !branchIds.has(child.partyId)) {
                  branchIds.add(child.partyId);
                  q.push(child.partyId);
                }
              }
            }
            const directParty = allParties.find((p) => p.partyId === directSubId);
            const branchName = (directParty?.name || 'SUB').trim();
            const rows: TicketEntryRow[] = [];
            for (const bid of branchIds) {
              const sh = sheetByPartyId.get(bid);
              const list =
                sid === '1PM' ? sh?.entries1PM : sid === '6PM' ? sh?.entries6PM : sh?.entries8PM;
              const filled = (list || []).filter((r) => !isRowBlank(r));
              if (filled.length > 0) {
                for (const r of filled) {
                  rows.push({
                    ...r,
                    id: `branch::${bid}::${r.id}`,
                    name: branchName,
                  });
                }
              } else {
                const subPrefix = `sub::${bid}::`;
                for (const r of closedEntries[sid] || []) {
                  if (isRowBlank(r) || !r.id.startsWith(subPrefix)) continue;
                  rows.push({
                    ...r,
                    id: `branch::${bid}::${r.id.slice(subPrefix.length)}`,
                    name: branchName,
                  });
                }
              }
            }
            return rows;
          };

          const partySummaries: ArchivedSellerSummary[] = [];
          const collectedSubPrizes: PrizeListRow[] = [];
          let adminAccountSummary: ArchivedSellerSummary | undefined;
          const partyArchiveSellers: Seller[] = [
            {
              id: party.partyId,
              name: party.name,
              mobile: '',
              rate: party.rate,
              due: party.due,
              joma: party.joma,
            },
          ];

          if (party.role === 'master' && directSubParties.length > 0) {
            const own1 = collectOwnSessionRows('1PM');
            const own6 = collectOwnSessionRows('6PM');
            const own8 = collectOwnSessionRows('8PM');
            const ownCompsForPrizes: Record<SessionId, SessionComputation> = {
              '1PM': processSessionRows(own1, '1PM', closedConfig),
              '6PM': processSessionRows(own6, '6PM', closedConfig),
              '8PM': processSessionRows(own8, '8PM', closedConfig),
            };
            const ownPrizes = generatePrizeAndLimitData(
              ownCompsForPrizes,
              closedParsedWinning,
              closedConfig
            );
            collectedSubPrizes.push(...ownPrizes.prizeList);

            for (const sp of directSubParties) {
              partyArchiveSellers.push({
                id: sp.partyId,
                name: sp.name,
                mobile: '',
                rate: sp.rate,
                due: sp.due,
                joma: sp.joma,
              });
              const spComps: Record<SessionId, SessionComputation> = {
                '1PM': processSessionRows(
                  collectBranchEntriesForDirectSub(sp.partyId, '1PM'),
                  '1PM',
                  closedConfig
                ),
                '6PM': processSessionRows(
                  collectBranchEntriesForDirectSub(sp.partyId, '6PM'),
                  '6PM',
                  closedConfig
                ),
                '8PM': processSessionRows(
                  collectBranchEntriesForDirectSub(sp.partyId, '8PM'),
                  '8PM',
                  closedConfig
                ),
              };
              const spPrizeData = generatePrizeAndLimitData(
                spComps,
                closedParsedWinning,
                closedConfig
              );
              collectedSubPrizes.push(...spPrizeData.prizeList);
              const spSeller: Seller = {
                id: sp.partyId,
                name: sp.name,
                mobile: '',
                rate: sp.rate,
                due: sp.due,
                joma: sp.joma,
              };
              const [spBill] = computeSellerBills(
                [spSeller],
                spComps,
                spPrizeData.prizeList,
                closedDate
              );
              if (spBill) {
                partySummaries.push({
                  name: spBill.name,
                  mor: spBill.mor,
                  day: spBill.day,
                  eve: spBill.eve,
                  sold: spBill.sold,
                  bill: spBill.bill,
                  prizeTotal: spBill.prizeTotal,
                  fresh: spBill.fresh,
                  joma: spBill.joma,
                  due: spBill.due,
                  total: spBill.total,
                });
                // Queue carry-forward (+Total -> Due, -Total -> Joma) for this Sub-Seller on new date
                const netSub = round2(spBill.total);
                const nextSubDue = netSub > 0 ? netSub : 0;
                const nextSubJoma = netSub < 0 ? round2(Math.abs(netSub)) : 0;
                if (sp.due !== nextSubDue || sp.joma !== nextSubJoma) {
                  carriedSubBalances.set(sp.partyId, {
                    party: sp,
                    due: nextSubDue,
                    joma: nextSubJoma,
                  });
                }
              }
            }

            // Attach Master's exact account with Admin / Parent Master
            if (matchedTopBill) {
              adminAccountSummary = {
                name: matchedTopBill.name,
                mor: matchedTopBill.mor,
                day: matchedTopBill.day,
                eve: matchedTopBill.eve,
                sold: matchedTopBill.sold,
                bill: matchedTopBill.bill,
                prizeTotal: matchedTopBill.prizeTotal,
                fresh: matchedTopBill.fresh,
                joma: matchedTopBill.joma,
                due: matchedTopBill.due,
                total: matchedTopBill.total,
              };
            } else {
              // Sub-Master's own combined account with their Parent Master
              const combinedForSelf = (sid: SessionId): TicketEntryRow[] => [
                ...collectOwnSessionRows(sid).map((r) => ({ ...r, name: party.name })),
                ...directSubParties.flatMap((sp) =>
                  collectBranchEntriesForDirectSub(sp.partyId, sid).map((r) => ({
                    ...r,
                    name: party.name,
                  }))
                ),
              ];
              const selfBranchComps: Record<SessionId, SessionComputation> = {
                '1PM': processSessionRows(combinedForSelf('1PM'), '1PM', closedConfig),
                '6PM': processSessionRows(combinedForSelf('6PM'), '6PM', closedConfig),
                '8PM': processSessionRows(combinedForSelf('8PM'), '8PM', closedConfig),
              };
              const selfBranchPrizes = generatePrizeAndLimitData(
                selfBranchComps,
                closedParsedWinning,
                closedConfig
              );
              const [selfBranchBill] = computeSellerBills(
                [partyArchiveSellers[0]],
                selfBranchComps,
                selfBranchPrizes.prizeList,
                closedDate
              );
              if (selfBranchBill) {
                adminAccountSummary = {
                  name: selfBranchBill.name,
                  mor: selfBranchBill.mor,
                  day: selfBranchBill.day,
                  eve: selfBranchBill.eve,
                  sold: selfBranchBill.sold,
                  bill: selfBranchBill.bill,
                  prizeTotal: selfBranchBill.prizeTotal,
                  fresh: selfBranchBill.fresh,
                  joma: selfBranchBill.joma,
                  due: selfBranchBill.due,
                  total: selfBranchBill.total,
                };
              }
            }

            // If none of a Master's sub-sellers had activity on this date while Admin has a real bill for this Master,
            // mirror Admin's summary into partySummaries so the Master's Archive card shows their actual Sold/Bill/Total.
            const subsHaveActivity = partySummaries.some(
              (s) => s.sold > 0 || s.bill !== 0 || s.prizeTotal !== 0 || s.due !== 0 || s.joma !== 0
            );
            if (!subsHaveActivity && adminAccountSummary) {
              partySummaries.length = 0;
              partySummaries.push(adminAccountSummary);
            }

            // Add any deeper descendant sellers so restored sheet names resolve accurately
            for (const dp of descendantParties) {
              if (!partyArchiveSellers.some((s) => s.id === dp.partyId)) {
                partyArchiveSellers.push({
                  id: dp.partyId,
                  name: dp.name,
                  mobile: '',
                  rate: dp.rate,
                  due: dp.due,
                  joma: dp.joma,
                });
              }
            }
          } else if (matchedTopBill) {
            partySummaries.push({
              name: matchedTopBill.name,
              mor: matchedTopBill.mor,
              day: matchedTopBill.day,
              eve: matchedTopBill.eve,
              sold: matchedTopBill.sold,
              bill: matchedTopBill.bill,
              prizeTotal: matchedTopBill.prizeTotal,
              fresh: matchedTopBill.fresh,
              joma: matchedTopBill.joma,
              due: matchedTopBill.due,
              total: matchedTopBill.total,
            });
          } else {
            // Sub-Seller / Sub-Master / Direct Seller without sub-sellers: compute their own bill
            const ownComps: Record<SessionId, SessionComputation> = {
              '1PM': processSessionRows(collectOwnSessionRows('1PM'), '1PM', closedConfig),
              '6PM': processSessionRows(collectOwnSessionRows('6PM'), '6PM', closedConfig),
              '8PM': processSessionRows(collectOwnSessionRows('8PM'), '8PM', closedConfig),
            };
            const ownPrizeData = generatePrizeAndLimitData(
              ownComps,
              closedParsedWinning,
              closedConfig
            );
            collectedSubPrizes.push(...ownPrizeData.prizeList);
            const [ownBill] = computeSellerBills(
              [partyArchiveSellers[0]],
              ownComps,
              ownPrizeData.prizeList,
              closedDate
            );
            if (ownBill) {
              partySummaries.push({
                name: ownBill.name,
                mor: ownBill.mor,
                day: ownBill.day,
                eve: ownBill.eve,
                sold: ownBill.sold,
                bill: ownBill.bill,
                prizeTotal: ownBill.prizeTotal,
                fresh: ownBill.fresh,
                joma: ownBill.joma,
                due: ownBill.due,
                total: ownBill.total,
              });
            }
          }

          // Guarantee every active party has at least their own summary row so closedDate is ALWAYS archived
          if (partySummaries.length === 0) {
            const netBal = round2((party.due || 0) - (party.joma || 0));
            partySummaries.push({
              name: party.name,
              mor: 0,
              day: 0,
              eve: 0,
              sold: 0,
              bill: 0,
              prizeTotal: 0,
              fresh: 0,
              joma: party.joma || 0,
              due: party.due || 0,
              total: netBal,
            });
          }

          // Build full restorable entries (own rows + descendant sub-seller rows tagged with sub::partyId::)
          const partyArchiveEntries: Record<SessionId, TicketEntryRow[]> = {
            '1PM': [],
            '6PM': [],
            '8PM': [],
          };
          for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
            const ownRows = collectOwnSessionRows(sid).map((r) => ({
              ...r,
              name: party.name,
            }));
            const descRows: TicketEntryRow[] = [];
            for (const dp of descendantParties) {
              const sh = sheetByPartyId.get(dp.partyId);
              const list =
                sid === '1PM' ? sh?.entries1PM : sid === '6PM' ? sh?.entries6PM : sh?.entries8PM;
              const filled = (list || []).filter((r) => !isRowBlank(r));
              if (filled.length > 0) {
                for (const r of filled) {
                  descRows.push({
                    ...r,
                    id: `sub::${dp.partyId}::${r.id}`,
                    name: dp.name,
                  });
                }
              } else {
                const subPrefix = `sub::${dp.partyId}::`;
                for (const r of closedEntries[sid] || []) {
                  if (isRowBlank(r) || !r.id.startsWith(subPrefix)) continue;
                  descRows.push({
                    ...r,
                    id: r.id,
                    name: dp.name,
                  });
                }
              }
            }
            partyArchiveEntries[sid] = [...ownRows, ...descRows];
          }

          const pSold = round2(partySummaries.reduce((a, b) => a + b.sold, 0));
          const pBill = round2(partySummaries.reduce((a, b) => a + b.bill, 0));
          const pPrize = round2(partySummaries.reduce((a, b) => a + b.prizeTotal, 0));
          const pNet = round2(partySummaries.reduce((a, b) => a + b.total, 0));
          const summaryNameSet = new Set(partySummaries.map((s) => s.name.trim().toUpperCase()));
          const partyPrizes =
            collectedSubPrizes.length > 0
              ? collectedSubPrizes
              : closedPrizeList.filter((pr) => summaryNameSet.has(pr.name.trim().toUpperCase()));

          const partySnap: DaySnapshot = {
            id: makeUniquePartyArchiveId(party.partyId, closedDate),
            date: closedDate,
            savedAt: snapshot.savedAt,
            trigger,
            totalSold: pSold,
            totalBill: pBill,
            totalPrize: pPrize,
            totalNetPayable: pNet,
            limitGrandTotal: 0,
            overLimitTotals: { '1PM': 0, '6PM': 0, '8PM': 0 },
            sellerSummaries: partySummaries,
            ...(adminAccountSummary ? { adminAccountSummary } : {}),
            prizeList: partyPrizes,
            limitPrizeGroups: [],
            sellers: partyArchiveSellers,
            entries: partyArchiveEntries,
            winningRaw: closedWinningRaw,
          };

          partyArchiveJobs.push({ party, snap: partySnap });
        }

        // All closed sheet data is now snapshotted in memory inside `partyArchiveJobs` —
        // STEP 1: Save EVERY Master, Sub-Master, Direct Seller & Sub-Seller's Close Day archive FIRST
        // BEFORE pushing nextDate to /agencies/kk-main so their phones see the new Close Day archive
        // the instant their app rolls over to nextDate (zero race condition!).
        const CONCURRENCY = 8;
        let savedCount = 0;
        let failedCount = 0;

        for (let i = 0; i < partyArchiveJobs.length; i += CONCURRENCY) {
          const slice = partyArchiveJobs.slice(i, i + CONCURRENCY);
          await Promise.all(
            slice.map(async ({ party, snap }) => {
              try {
                await savePartyArchiveCloud(adminUid, party, snap, true);
                savedCount += 1;
              } catch (firstErr) {
                try {
                  await savePartyArchiveCloud(adminUid, party, snap, true);
                  savedCount += 1;
                } catch (retryErr) {
                  failedCount += 1;
                  console.error(
                    '[KK Agency] Failed to archive party on Day Close:',
                    party.name,
                    party.partyId,
                    retryErr || firstErr
                  );
                }
              }
            })
          );
        }

        // Self-healing automatic fallback if any party archive write failed transiently
        if (failedCount > 0 && allParties.length > 0) {
          try {
            const recoveredCount = await syncAdminRestoredArchiveToPartiesCloud(
              agencyId,
              ownerUid,
              closedDate,
              snapshot,
              allParties,
              closedConfig,
              adminUid
            );
            if (recoveredCount > 0) {
              savedCount = Math.min(partyArchiveJobs.length, savedCount + recoveredCount);
              failedCount = Math.max(0, failedCount - recoveredCount);
            }
          } catch (fallbackErr) {
            console.error('[KK Agency] Day Close fallback archive reconcile failed:', fallbackErr);
          }
        }

        // Clear ALL Master/Sub-Master/Seller sheets AND Share Admin sheets BEFORE rolling agency.date forward
        // so NO device or Admin reload ever sees nextDate with yesterday's rows (including echoed admin::agent:: rows) still sitting in Firestore!
        const partiesToClearSheets = allParties.filter(
          (p) =>
            p.role !== 'admin' &&
            (existingSheetIds.has(p.partyId) || (p.active !== false && Boolean(p.assignedUid)))
        );
        const clearedPartyIds = new Set<string>();
        const clearSheetsTask = (async () => {
          for (let i = 0; i < partiesToClearSheets.length; i += CONCURRENCY) {
            const slice = partiesToClearSheets.slice(i, i + CONCURRENCY);
            await Promise.all(
              slice.map(async (party) => {
                lastCloudSheetSigRef.current[party.partyId] = emptySig;
                lastAdminPushSigRef.current[party.partyId] = emptySig;
                if (party.parentMasterId) {
                  const rootMaster =
                    resolveTopLevelMasterParty(party.partyId, allParties) ||
                    allParties.find((p) => p.partyId === party.parentMasterId);
                  const effectiveSellerName = (rootMaster?.name || party.name).trim();
                  subSheetMergedSigRef.current[party.partyId] = `${effectiveSellerName.toUpperCase()}::${emptySig}`;
                }
                const hasExistingSheet = existingSheetIds.has(party.partyId);
                try {
                  await pushAdminSheetRowsForParty(
                    adminUid,
                    party,
                    nextDate,
                    [],
                    [],
                    [],
                    hasExistingSheet
                  );
                  clearedPartyIds.add(party.partyId);
                } catch (firstErr) {
                  try {
                    await pushAdminSheetRowsForParty(
                      adminUid,
                      party,
                      nextDate,
                      [],
                      [],
                      [],
                      hasExistingSheet
                    );
                    clearedPartyIds.add(party.partyId);
                  } catch (retryErr) {
                    console.error(
                      '[KK Agency] Could not clear party sheet on Day Close:',
                      party.name,
                      retryErr || firstErr
                    );
                  }
                }
              })
            );
          }
          // Immediately reflect cleared empty sheets in local cloudSheets state & ref so
          // Live Chain Panel & pushSinglePartyNow never see yesterday's rows while onSnapshot catches up.
          if (clearedPartyIds.size > 0) {
            const optimisticCleared = cloudSheetsRef.current.map((s) =>
              clearedPartyIds.has(s.partyId)
                ? {
                    ...s,
                    date: nextDate,
                    entries1PM: [],
                    entries6PM: [],
                    entries8PM: [],
                    updatedByUid: adminUid,
                  }
                : s
            );
            cloudSheetsRef.current = optimisticCleared;
            setCloudSheets(optimisticCleared);
          }
        })();

        // Guarantee BOTH Share Admin sheets AND all Seller/Master/Sub-Master sheets are ALREADY empty on nextDate
        // BEFORE /agencies/kk-main.date rolls forward!
        await Promise.all([clearAgentSheetsTask, clearSheetsTask]);

        // STEP 2: Now roll agency.date forward to nextDate + carry forward balances —
        // Share Admin, Master & Sub-Master phones wake up to nextDate with closedDate ALREADY archived & sheets ALREADY cleared!
        const nextAgencySig = JSON.stringify({
          date: nextDate,
          limitThreshold: closedConfig.limitThreshold,
          sellerLimitThreshold: closedConfig.sellerLimitThreshold ?? 20,
          excludedPrizeNames: closedConfig.excludedPrizeNames,
          itemOptions: closedConfig.itemOptions,
          winning1PM: '',
          winning6PM: '',
          winning8PM: '',
        });
        const agencyRolloverTask = (async () => {
          try {
            await syncAdminAgencyState(nextAgencyState);
            lastAgencySigRef.current = nextAgencySig;
          } catch (firstErr) {
            try {
              await syncAdminAgencyState(nextAgencyState);
              lastAgencySigRef.current = nextAgencySig;
            } catch (retryErr) {
              lastAgencySigRef.current = '';
              console.error('[KK Agency] Day Close agency rollover sync failed:', retryErr || firstErr);
            }
          }
        })();

        const carrySubBalancesTask = (async () => {
          const carryItems = Array.from(carriedSubBalances.values());
          for (let i = 0; i < carryItems.length; i += CONCURRENCY) {
            const slice = carryItems.slice(i, i + CONCURRENCY);
            await Promise.all(
              slice.map(async (item) => {
                try {
                  await updateSubSellerParty(item.party, undefined, {
                    due: item.due,
                    joma: item.joma,
                  });
                } catch (err) {
                  console.error('[KK Agency] Sub-seller balance carry-forward failed:', item.party.name, err);
                }
              })
            );
          }
        })();

        const carryDirectBalancesTask = (async () => {
          const directParties = allParties.filter((p) => !p.parentMasterId && p.role !== 'admin');
          const usedLoginIds = new Set<string>();
          for (const pr of cloudPrivatesRef.current) {
            const lid = (pr.loginId || '').trim().toUpperCase();
            if (lid) usedLoginIds.add(lid);
          }
          try {
            await syncAllSellerPartiesBatch(
              adminUid,
              ownerUid,
              adminUids,
              nextSellers,
              directParties,
              cloudPrivatesRef.current,
              nextDate,
              {},
              usedLoginIds
            );
            const nextByUpper = new Map<string, Seller>();
            for (const ns of nextSellers) {
              nextByUpper.set(ns.name.trim().toUpperCase(), ns);
            }
            const optimisticParties = cloudPartiesRef.current.map((p) => {
              if (p.parentMasterId || p.role === 'admin') return p;
              const matched = nextByUpper.get(p.name.trim().toUpperCase());
              if (!matched) return p;
              return { ...p, due: matched.due, joma: matched.joma };
            });
            cloudPartiesRef.current = optimisticParties;
            setCloudParties(optimisticParties);
          } catch (err) {
            console.error('[KK Agency] Direct seller balance carry-forward failed:', err);
          }
        })();

        await Promise.all([
          agencyRolloverTask,
          carryDirectBalancesTask,
          carrySubBalancesTask,
          adminLedgerClearPromise,
          adminArchiveSavePromise,
        ]);
        persistAdminVaultMetaLocal(agencyId, ownerUid);

        if (failedCount === 0) {
          // Record this closedDate as already synced to all active parties so background reconcile
          // does not immediately re-write identical docs.
          try {
            const partySig = allParties
              .filter((p) => p.active !== false && p.role !== 'admin')
              .map((p) => `${p.partyId}:${p.name}:${p.role}:${p.parentMasterId}`)
              .sort()
              .join(',');
            const snapSig = `${snapshot.date}:${snapshot.totalSold}:${snapshot.totalBill}:${snapshot.totalPrize}:${snapshot.totalNetPayable}:${(snapshot.prizeList || []).length}:${(snapshot.sellerSummaries || []).map((s) => `${s.name}=${s.mor}/${s.day}/${s.eve}/${s.sold}/${s.prizeTotal}/${s.due}/${s.joma}/${s.total}`).join(',')}##${partySig}`;
            const partyArchCacheKey = `kk-synced-party-archive-dates:v1:${agencyId}`;
            const existingRaw = window.localStorage.getItem(partyArchCacheKey);
            const map = existingRaw ? (JSON.parse(existingRaw) as Record<string, string>) : {};
            map[closedDate] = snapSig;
            window.localStorage.setItem(partyArchCacheKey, JSON.stringify(map));
          } catch {
            // Ignore storage errors
          }
          showToast(
            `Archived ${formatDateDDMM(closedDate)} (Admin + ${savedCount} Master/Sub-Master) · ${formatDateDDMM(nextDate)} ready`,
            5000
          );
        } else {
          reconciledHistorySigRef.current = '';
          showToast(
            `Archived ${formatDateDDMM(closedDate)} (Admin + ${savedCount} IDs, ${failedCount} auto-retry pending)`,
            5500
          );
        }
        } finally {
          dayCloseSyncingRef.current = false;
          setCloseDayDoneTick((n) => n + 1);
        }
      })();
      return;
    }

    showToast(
      `Archived ${formatDateDDMM(closedDate)} · ${formatDateDDMM(nextDate)} ready`
    );
  };

  // NOTE: Automatic daily clear / rollover is permanently disabled.
  // All filled entries, winning numbers, sellers, and archive history remain saved
  // until the user explicitly triggers manual Close Day / Archive & New Date or Clear.

  const handleRestoreSnapshot = (snap: DaySnapshot) => {
    AppSounds.success();

    // If Admin is already in Restored Archive view and restores the original Live date,
    // cleanly exit Restored Archive mode back to Live Today.
    if (adminRestoredMode && snap.date === adminRestoredMode.liveDate) {
      handleExitAdminRestoredMode();
      setActiveTab('Seller Bill');
      return;
    }

    const today = getTodayIsoDate();
    skipAutoRolloverDateRef.current = snap.date < today ? snap.date : null;

    // IMPORTANT: Restoring an archived date must NEVER add the active Live date into Archive history.
    // The active Live day is kept safely in adminRestoredMode.liveBackup and returned cleanly
    // on "Back to Live" without creating any archive entry — only "Close Day" adds a date to Archive.

    // Build baseline totals for the target archive date so edits cascade idempotently
    const buildTotalsMap = (targetSnap: DaySnapshot): Record<string, number> => {
      const map: Record<string, number> = {};
      for (const sum of targetSnap.sellerSummaries || []) {
        const k = (sum.name || '').trim().toUpperCase();
        if (k) map[k] = round2(sum.total);
      }
      return map;
    };

    // Compute baseline from the restored snapshot under current config so entry/winning diffs NEVER produce fake deltas
    const buildComputedBaselineTotals = (targetSnap: DaySnapshot, baseConfig: AgencyConfig): Record<string, number> => {
      const tempState: AppState = {
        ...latestStateRef.current,
        date: targetSnap.date,
        config: baseConfig,
        sellers: targetSnap.sellers || [],
        entries: {
          '1PM': targetSnap.entries?.['1PM'] || [],
          '6PM': targetSnap.entries?.['6PM'] || [],
          '8PM': targetSnap.entries?.['8PM'] || [],
        },
        winningRaw: targetSnap.winningRaw || { '1PM': '', '6PM': '', '8PM': '' },
      };
      const computed = buildExactSnapshotFromState(tempState, targetSnap.trigger, targetSnap.id, targetSnap.savedAt);
      return buildTotalsMap(computed);
    };

    // Enter (or switch within) Admin-only Restored Archive mode BEFORE mutating state so
    // NO live cloud sync effect overwrites Master or Sub-Master current-day sheets/date!
    let resolvedRestoredLimitBill: LimitBillState;
    if (!adminRestoredMode) {
      const liveCur = latestStateRef.current;
      const liveSnapshot = buildExactSnapshotFromState(liveCur, 'manual');
      const liveLimitBill: LimitBillState = liveSnapshot.limitBill ||
        liveCur.limitBill || { rate: 10.3, joma: 0, due: 0 };
      const liveBackupWithLB: DaySnapshot = {
        ...liveSnapshot,
        limitBill: liveLimitBill,
      };
      resolvedRestoredLimitBill = resolveSnapshotLimitBill(
        snap,
        liveBackupWithLB,
        liveCur.history,
        liveCur.config,
        liveLimitBill
      );
      const restoredOrigClosingNet = round2(
        computeLimitBillFreshForDate(
          snap.date,
          snap.winningRaw,
          liveCur.config,
          resolvedRestoredLimitBill.rate
        ).fresh -
          resolvedRestoredLimitBill.joma +
          resolvedRestoredLimitBill.due
      );
      const intermediates = liveCur.history.filter(
        (h) => h.date > snap.date && h.date < liveCur.date
      );
      updateAdminRestoredMode({
        restoredDate: snap.date,
        restoredSnapId: snap.id,
        restoredTrigger: snap.trigger,
        restoredOriginalTotals: buildTotalsMap(snap),
        restoredComputedBaselineTotals: buildComputedBaselineTotals(snap, liveCur.config),
        restoredOriginalSellers: (snap.sellers || []).map((s) => ({ ...s })),
        restoredOriginalEntriesWinSig: serializeEntriesAndWinningSig(
          snap.entries || { '1PM': [], '6PM': [], '8PM': [] },
          snap.winningRaw || { '1PM': '', '6PM': '', '8PM': '' }
        ),
        restoredChangedSellerNames: [],
        restoredOriginalLimitBill: resolvedRestoredLimitBill,
        restoredOriginalLimitClosingNet: restoredOrigClosingNet,
        restoredLimitBillChanged: false,
        liveDate: liveCur.date,
        liveBackup: liveBackupWithLB,
        liveOriginalSellers: (liveBackupWithLB.sellers || []).map((s) => ({ ...s })),
        liveOriginalLimitBill: liveLimitBill,
        intermediateOriginalHistory: intermediates,
      });
    } else {
      // Flush ONLY if Admin actually edited the previously viewed restored date before switching
      const cur = latestStateRef.current;
      const latestWorkingSig = serializeRestoredWorkingSig(cur);
      const hadPrevEdits =
        restoredCloudDirtyRef.current ||
        Boolean(lastRestoredEditSigRef.current && latestWorkingSig !== lastRestoredEditSigRef.current);
      restoredCloudDirtyRef.current = false;
      pendingRestoredCloudPayloadRef.current = null;

      let nextHistory = cur.history;
      let nextLiveSellers = adminRestoredMode.liveBackup.sellers;
      let nextLiveLimitBill: LimitBillState = adminRestoredMode.liveBackup.limitBill ||
        adminRestoredMode.liveOriginalLimitBill ||
        cur.limitBill || { rate: 10.3, joma: 0, due: 0 };
      if (hadPrevEdits) {
        const prevExisting = cur.history.find(
          (h) =>
            (adminRestoredMode.restoredSnapId && h.id === adminRestoredMode.restoredSnapId) ||
            h.date === adminRestoredMode.restoredDate
        );
        const { editedSnap, changedSellerNames, baselineTotalsForDelta, limitBillChanged } =
          buildSurgicalRestoredSnapshot(cur, adminRestoredMode, prevExisting);
        if (changedSellerNames.size > 0 || limitBillChanged) {
          const cascaded = cascadeRestoredEdit(
            editedSnap,
            adminRestoredMode,
            cur.history,
            changedSellerNames,
            baselineTotalsForDelta,
            limitBillChanged,
            cur.config
          );
          nextHistory = cascaded.nextHistory;
          nextLiveSellers = cascaded.updatedLiveSellers;
          if (cascaded.limitBillChanged && cascaded.updatedLiveLimitBill) {
            nextLiveLimitBill = cascaded.updatedLiveLimitBill;
          }
          void pushRestoredCascadeToCloud(
            cascaded.nextHistory,
            cur.recycleBin || [],
            cascaded.cascadedSnapshots,
            cascaded.updatedLiveSellers,
            cur.config,
            cascaded.changedSellerNames,
            cascaded.updatedLiveLimitBill,
            cascaded.limitBillChanged
          );
        }
      }

      const refreshedTarget =
        nextHistory.find((h) => h.id === snap.id || h.date === snap.date) || snap;
      const updatedLiveBackup: DaySnapshot = {
        ...adminRestoredMode.liveBackup,
        sellers: nextLiveSellers,
        limitBill: nextLiveLimitBill,
      };
      resolvedRestoredLimitBill = resolveSnapshotLimitBill(
        refreshedTarget,
        updatedLiveBackup,
        nextHistory,
        cur.config,
        nextLiveLimitBill
      );
      const restoredOrigClosingNet = round2(
        computeLimitBillFreshForDate(
          refreshedTarget.date,
          refreshedTarget.winningRaw,
          cur.config,
          resolvedRestoredLimitBill.rate
        ).fresh -
          resolvedRestoredLimitBill.joma +
          resolvedRestoredLimitBill.due
      );
      const intermediates = nextHistory.filter(
        (h) => h.date > refreshedTarget.date && h.date < adminRestoredMode.liveDate
      );
      updateAdminRestoredMode({
        ...adminRestoredMode,
        restoredDate: refreshedTarget.date,
        restoredSnapId: refreshedTarget.id,
        restoredTrigger: refreshedTarget.trigger,
        restoredOriginalTotals: buildTotalsMap(refreshedTarget),
        restoredComputedBaselineTotals: buildComputedBaselineTotals(refreshedTarget, cur.config),
        restoredOriginalSellers: (refreshedTarget.sellers || []).map((s) => ({ ...s })),
        restoredOriginalEntriesWinSig: serializeEntriesAndWinningSig(
          refreshedTarget.entries || { '1PM': [], '6PM': [], '8PM': [] },
          refreshedTarget.winningRaw || { '1PM': '', '6PM': '', '8PM': '' }
        ),
        restoredChangedSellerNames: [],
        restoredOriginalLimitBill: resolvedRestoredLimitBill,
        restoredOriginalLimitClosingNet: restoredOrigClosingNet,
        restoredLimitBillChanged: false,
        liveBackup: updatedLiveBackup,
        liveOriginalSellers: (nextLiveSellers || []).map((s) => ({ ...s })),
        liveOriginalLimitBill: nextLiveLimitBill,
        intermediateOriginalHistory: intermediates,
      });
    }

    // Reset edit sig AFTER flushing any previous restored date so initial load of the new date does not trigger a spurious sync
    lastRestoredEditSigRef.current = '';
    setRestoredSyncState('idle');

    setState((prev) => {
      // Keep all permanently created sellers even when restoring an older archive date
      const preservedCurrentSellers = prev.sellers.map((s) => ({
        ...s,
        due: 0,
        joma: 0,
      }));
      const mergedRestoredSellers = mergeWithPermanentSellers(
        snap.sellers,
        preservedCurrentSellers
      );

      return {
        ...prev,
        date: snap.date,
        config: {
          ...prev.config,
          pausedAutoArchiveDate: snap.date < today ? snap.date : undefined,
        },
        sellers: mergedRestoredSellers,
        limitBill: resolvedRestoredLimitBill,
        entries: {
          '1PM': normalizeRowsKeepOneTrailing(snap.entries['1PM'] || []),
          '6PM': normalizeRowsKeepOneTrailing(snap.entries['6PM'] || []),
          '8PM': normalizeRowsKeepOneTrailing(snap.entries['8PM'] || []),
        },
        winningRaw: snap.winningRaw,
        history: preserveSavedSnapshots(prev.history).slice(0, 180),
      };
    });

    setRecentlyPastedIds({ '1PM': [], '6PM': [], '8PM': [] });
    setSessionHistory({
      '1PM': { undo: [], redo: [] },
      '6PM': { undo: [], redo: [] },
      '8PM': { undo: [], redo: [] },
    });
    setActiveTab('Seller Bill');
    showToast(
      `Restored ${formatDateDDMM(snap.date)} · Admin edits auto-sync All Master/Sub-Master Archives & Live Due/Joma`,
      5200
    );
  };

  const handleChangeDate = (newDate: string) => {
    if (!newDate) return;
    const today = getTodayIsoDate();
    const paused = newDate < today ? newDate : undefined;
    skipAutoRolloverDateRef.current = paused || null;
    setState((prev) => ({
      ...prev,
      date: newDate,
      config: { ...prev.config, pausedAutoArchiveDate: paused },
    }));
  };

  // Seller CRUD Handlers
  const handleUpdateSeller = (sellerId: string, patch: Partial<Seller>) => {
    const prev = latestStateRef.current;
    const target = prev.sellers.find((s) => s.id === sellerId);
    const nextSeller = target ? { ...target, ...patch } : null;
    // Never taint Live Current Day pendingSellerSync while editing an Archived Restored date!
    if (!isAdminRestoredViewRef.current) {
      hasLocalSellerMutationRef.current = true;
      const nextName = (patch.name ?? target?.name ?? '').trim().toUpperCase();
      markPendingSellerSync([sellerId, target?.name?.trim().toUpperCase() || '', nextName]);
      // Instant <1s Live Relay for Joma / Due / Rate edits -> reaches Seller/Master & other Admin phones immediately
      if (
        cloudSession.kind === 'admin' &&
        nextSeller &&
        ('due' in patch || 'joma' in patch || 'rate' in patch)
      ) {
        const key = sellerId;
        if (balanceRelayTimersRef.current[key]) {
          window.clearTimeout(balanceRelayTimersRef.current[key]);
        }
        balanceRelayTimersRef.current[key] = window.setTimeout(() => {
          delete balanceRelayTimersRef.current[key];
          const liveSeller = latestStateRef.current.sellers.find((s) => s.id === sellerId);
          if (!liveSeller) return;
          const upper = liveSeller.name.trim().toUpperCase();
          const matchedParty = cloudPartiesRef.current.find(
            (p) =>
              p.partyId === sellerId ||
              (!p.parentMasterId && p.name.trim().toUpperCase() === upper)
          );
          void relayPushAdminPartyBalance({
            agencyId: AGENCY_ID,
            partyId: matchedParty?.partyId || makePartyIdFromSeller(liveSeller),
            name: upper,
            rate: liveSeller.rate,
            due: liveSeller.due,
            joma: liveSeller.joma,
          });
        }, 120);
      }
    }
    applyImmediateState(
      {
        ...prev,
        sellers: prev.sellers.map((s) => (s.id === sellerId ? { ...s, ...patch } : s)),
      },
      true
    );
  };

  const handleUpdateLimitBill = (patch: Partial<LimitBillState>) => {
    const prev = latestStateRef.current;
    const base: LimitBillState = prev.limitBill || { rate: 10.3, joma: 0, due: 0 };
    applyImmediateState(
      {
        ...prev,
        limitBill: {
          rate:
            typeof patch.rate === 'number' && Number.isFinite(patch.rate) && patch.rate >= 0
              ? round2(patch.rate)
              : base.rate,
          joma:
            typeof patch.joma === 'number' && Number.isFinite(patch.joma)
              ? round2(patch.joma)
              : base.joma,
          due:
            typeof patch.due === 'number' && Number.isFinite(patch.due)
              ? round2(patch.due)
              : base.due,
        },
      },
      true
    );
  };

  const handleAddSeller = (seller: Omit<Seller, 'id'>) => {
    const trimmedName = seller.name.trim().toUpperCase();
    if (!trimmedName) return;
    if (isMyChoiceName(trimmedName)) {
      try {
        window.localStorage.setItem('kk-mychoice-promoted-to-seller:v1', '1');
      } catch {
        // Ignore
      }
    }
    hasLocalSellerMutationRef.current = true;
    const id = `seller-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    markPendingSellerSync([id, trimmedName]);
    const prev = latestStateRef.current;
    const cleanedExtraNames = prev.extraNames.filter(
      (n) => n.trim().toUpperCase() !== trimmedName && !(isMyChoiceName(trimmedName) && isMyChoiceName(n))
    );
    applyImmediateState(
      {
        ...prev,
        sellers: [...prev.sellers, { ...seller, name: trimmedName, id }],
        extraNames: cleanedExtraNames,
      },
      true
    );
  };

  const handleDeleteSeller = (sellerId: string) => {
    hasLocalSellerMutationRef.current = true;
    const targetBefore = latestStateRef.current.sellers.find((s) => s.id === sellerId);
    const cloudParty = partiesBySellerId[sellerId];
    const delTs = Date.now();
    adminDeletedSellerKeysRef.current.set(sellerId, delTs);
    if (cloudParty?.partyId) adminDeletedSellerKeysRef.current.set(cloudParty.partyId, delTs);
    if (targetBefore?.name) {
      adminDeletedSellerKeysRef.current.set(targetBefore.name.trim().toUpperCase(), delTs);
    }
    if (cloudSession.kind === 'admin' && cloudParty) {
      void deleteSellerPartyCloud(cloudParty).catch(() => {});
    }
    setState((prev) => {
      const target = prev.sellers.find((s) => s.id === sellerId);
      if (target && isMyChoiceName(target.name)) {
        try {
          window.localStorage.setItem('kk-mychoice-promoted-to-seller:v1', '1');
        } catch {
          // Ignore
        }
      }
      const remaining = prev.sellers.filter((s) => s.id !== sellerId);
      const cleanedExtra =
        target && isMyChoiceName(target.name)
          ? prev.extraNames.filter((n) => !isMyChoiceName(n))
          : prev.extraNames;
      writePermanentSellers(remaining, Math.max(Date.now(), lastSavedAtRef.current + 1));
      return {
        ...prev,
        sellers: remaining,
        extraNames: cleanedExtra,
      };
    });
  };

  // Session Sheet Entry Handlers (Undo/Redo, Edit, Paste, Delete, Clear)
  const pushUndoSnapshot = (sessionId: SessionId, rowsSnapshot: TicketEntryRow[]) => {
    const maxDepth = rowsSnapshot.length > 5000 ? 7 : 24;
    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-maxDepth), rowsSnapshot],
        redo: [],
      },
    }));
  };

  const recordExplicitSellerRowDeletions = useCallback(
    (sessionId: SessionId, beforeRows: TicketEntryRow[], afterRows: TicketEntryRow[]) => {
      const beforeById = new Map<string, TicketEntryRow>();
      for (const r of beforeRows) {
        if (r && r.id && !isRowBlank(r)) beforeById.set(r.id, r);
      }
      const afterById = new Map<string, TicketEntryRow>();
      for (const r of afterRows) {
        if (r && r.id && !isRowBlank(r)) afterById.set(r.id, r);
      }

      // 1. Track explicit Admin deletions of Master/Seller (`seller::`), Sub-Seller (`sub::`), and Share Admin (`agent::`) rows
      const nowMutMs = Date.now();
      for (const [id, r] of beforeById.entries()) {
        if (afterById.has(id)) continue;
        if (r.id.startsWith('seller::')) {
          const rest = r.id.slice('seller::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const partyId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedSellerRowsRef.current.set(`${partyId}::${sessionId}::${rawId}`, nowMutMs);
              adminEditedRemoteRowsRef.current.delete(`seller::${partyId}::${sessionId}::${rawId}`);
              adminPendingRemoteMutationPartiesRef.current.add(partyId);
            }
          }
        } else if (r.id.startsWith('sub::')) {
          const rest = r.id.slice('sub::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const subPartyId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedSubRowsRef.current.set(`${subPartyId}::${sessionId}::${rawId}`, nowMutMs);
              adminEditedRemoteRowsRef.current.delete(`sub::${subPartyId}::${sessionId}::${rawId}`);
              adminPendingRemoteMutationPartiesRef.current.add(subPartyId);
            }
          }
        } else if (r.id.startsWith('agent::')) {
          const rest = r.id.slice('agent::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const agentId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedAgentRowsRef.current.set(
                `${agentId}::${sessionId}::${rawId}`,
                nowMutMs
              );
              adminEditedAgentRowsRef.current.delete(`${agentId}::${sessionId}::${rawId}`);
              adminPendingRemoteMutationAgentsRef.current.add(agentId);
            }
          }
        }
      }

      // 2. Track explicit Admin edits (or Undo restorations) of remote Master/Sub-Seller/Share Admin rows
      for (const [id, r] of afterById.entries()) {
        const prevRow = beforeById.get(id);
        const changed =
          !prevRow ||
          prevRow.name !== r.name ||
          prevRow.item !== r.item ||
          prevRow.start !== r.start ||
          prevRow.end !== r.end ||
          prevRow.qtyOverride !== r.qtyOverride ||
          prevRow.rangeOverride !== r.rangeOverride;
        if (r.id.startsWith('seller::')) {
          const rest = r.id.slice('seller::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const partyId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedSellerRowsRef.current.delete(`${partyId}::${sessionId}::${rawId}`);
              if (changed) {
                adminEditedRemoteRowsRef.current.set(`seller::${partyId}::${sessionId}::${rawId}`, {
                  row: { ...r },
                  ts: nowMutMs,
                });
                adminPendingRemoteMutationPartiesRef.current.add(partyId);
              }
            }
          }
        } else if (r.id.startsWith('sub::')) {
          const rest = r.id.slice('sub::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const subPartyId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedSubRowsRef.current.delete(`${subPartyId}::${sessionId}::${rawId}`);
              if (changed) {
                adminEditedRemoteRowsRef.current.set(`sub::${subPartyId}::${sessionId}::${rawId}`, {
                  row: { ...r },
                  ts: nowMutMs,
                });
                adminPendingRemoteMutationPartiesRef.current.add(subPartyId);
              }
            }
          }
        } else if (r.id.startsWith('agent::')) {
          const rest = r.id.slice('agent::'.length);
          const sepIdx = rest.indexOf('::');
          if (sepIdx > 0) {
            const agentId = rest.slice(0, sepIdx);
            const rawId = rest.slice(sepIdx + 2);
            if (rawId) {
              adminExplicitlyDeletedAgentRowsRef.current.delete(`${agentId}::${sessionId}::${rawId}`);
              if (changed) {
                adminEditedAgentRowsRef.current.set(`${agentId}::${sessionId}::${rawId}`, {
                  row: { ...r },
                  ts: nowMutMs,
                });
                adminPendingRemoteMutationAgentsRef.current.add(agentId);
              }
            }
          }
        }
      }
    },
    []
  );

  const handleUndoSession = (sessionId: SessionId) => {
    const hist = sessionHistory[sessionId];
    if (hist.undo.length === 0) return;
    const previousRows = hist.undo[hist.undo.length - 1];
    const currentRows = latestStateRef.current.entries[sessionId];
    const maxDepth = currentRows.length > 5000 ? 7 : 24;

    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: prev[sessionId].undo.slice(0, -1),
        redo: [...prev[sessionId].redo.slice(-maxDepth), currentRows],
      },
    }));
    recordExplicitSellerRowDeletions(sessionId, currentRows, previousRows);
    commitSessionRows(sessionId, previousRows, true);
  };

  const handleRedoSession = (sessionId: SessionId) => {
    const hist = sessionHistory[sessionId];
    if (hist.redo.length === 0) return;
    const nextRows = hist.redo[hist.redo.length - 1];
    const currentRows = latestStateRef.current.entries[sessionId];
    const maxDepth = currentRows.length > 5000 ? 7 : 24;

    setSessionHistory((prev) => ({
      ...prev,
      [sessionId]: {
        undo: [...prev[sessionId].undo.slice(-maxDepth), currentRows],
        redo: prev[sessionId].redo.slice(0, -1),
      },
    }));
    recordExplicitSellerRowDeletions(sessionId, currentRows, nextRows);
    commitSessionRows(sessionId, nextRows, true);
  };

  const handleUpdateSessionRow = (
    sessionId: SessionId,
    rowId: string,
    patch: Partial<TicketEntryRow>
  ) => {
    const now = Date.now();
    const last = lastRowEditUndoRef.current;
    const shouldPushUndo =
      !last || last.sessionId !== sessionId || last.rowId !== rowId || now - last.ts > 1500;
    lastRowEditUndoRef.current = { sessionId, rowId, ts: now };

    const currentRows = latestStateRef.current.entries[sessionId];
    if (shouldPushUndo) {
      pushUndoSnapshot(sessionId, currentRows);
    }

    const idx = currentRows.findIndex((r) => r.id === rowId);
    if (idx === -1) return;

    const target = currentRows[idx];
    let merged = { ...target, ...patch };
    // Mirror Apps Script onEdit: if Item, Start, and End are all cleared (and Name wasn't edited directly), clear Name too
    const editedCDE = 'item' in patch || 'start' in patch || 'end' in patch;
    if (editedCDE && !('name' in patch)) {
      const hasCDE =
        merged.item.trim() !== '' ||
        merged.start.trim() !== '' ||
        merged.end.trim() !== '';
      if (!hasCDE && merged.name.trim() !== '') {
        merged = { ...merged, name: '' };
      }
    }
    merged = sanitizeRowQtyOverride(merged);

    // If Main Admin reassigns a Master (`seller::`) or Sub-Seller (`sub::`) row to a DIFFERENT seller name,
    // detach its old remote ID so the old party's sheet deletes it cleanly and the new seller receives it!
    if ('name' in patch && (target.id.startsWith('seller::') || target.id.startsWith('sub::'))) {
      const prevUpper = target.name.trim().toUpperCase();
      const nextUpper = merged.name.trim().toUpperCase();
      if (nextUpper !== '' && nextUpper !== prevUpper) {
        merged = { ...merged, id: createEmptyRow().id };
      }
    }

    const nextRows = currentRows.slice();
    if (isRowBlank(merged)) {
      if (idx === nextRows.length - 1) {
        nextRows[idx] = merged;
      } else {
        nextRows.splice(idx, 1);
        if (nextRows.length === 0 || !isRowBlank(nextRows[nextRows.length - 1])) {
          nextRows.push(createEmptyRow());
        }
      }
    } else {
      nextRows[idx] = merged;
      if (idx === nextRows.length - 1) {
        nextRows.push(createEmptyRow());
      }
    }

    recordExplicitSellerRowDeletions(sessionId, currentRows, nextRows);
    const prev = latestStateRef.current;
    applyImmediateState(
      {
        ...prev,
        entries: {
          ...prev.entries,
          [sessionId]: nextRows,
        },
      },
      false
    );
  };

  const handleDeleteSessionRow = (sessionId: SessionId, rowId: string) => {
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const filtered = prevRows.filter((r) => r.id !== rowId);
    const compacted = preserveInheritedNamesAndCompact(prevRows, filtered);
    recordExplicitSellerRowDeletions(sessionId, prevRows, compacted);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleDeleteSessionRows = (sessionId: SessionId, rowIds: string[]) => {
    if (rowIds.length === 0) return;
    const idSet = new Set(rowIds);
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const filtered = prevRows.filter((r) => !idSet.has(r.id));
    const compacted = preserveInheritedNamesAndCompact(prevRows, filtered);
    recordExplicitSellerRowDeletions(sessionId, prevRows, compacted);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleClearSessionCells = (
    sessionId: SessionId,
    targets: Array<{
      rowId: string;
      fields: Array<'name' | 'item' | 'start' | 'end' | 'qtyOverride' | 'rangeOverride'>;
    }>
  ) => {
    if (targets.length === 0) return;
    const targetMap = new Map(targets.map((t) => [t.rowId, new Set(t.fields)]));
    const explicitlyClearedNameIds = new Set(
      targets.filter((t) => t.fields.includes('name')).map((t) => t.rowId)
    );
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const updated = prevRows.map((row) => {
      const fields = targetMap.get(row.id);
      if (!fields) return row;
      return {
        ...row,
        name: fields.has('name') ? '' : row.name,
        item: fields.has('item') ? '' : row.item,
        start: fields.has('start') ? '' : row.start,
        end: fields.has('end') ? '' : row.end,
        qtyOverride: fields.has('qtyOverride') ? '' : row.qtyOverride,
        rangeOverride: fields.has('rangeOverride') ? '' : row.rangeOverride,
      };
    });
    const compacted = preserveInheritedNamesAndCompact(prevRows, updated, explicitlyClearedNameIds);
    recordExplicitSellerRowDeletions(sessionId, prevRows, compacted);
    commitSessionRows(sessionId, compacted, true);
  };

  const handleBatchPatchSessionRows = (
    sessionId: SessionId,
    patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }>
  ) => {
    if (patches.length === 0) return;
    const patchMap = new Map(patches.map((p) => [p.rowId, p.patch]));
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const updated = prevRows.map((row) => {
      const p = patchMap.get(row.id);
      if (!p) return row;
      let merged = sanitizeRowQtyOverride({ ...row, ...p });
      if ('name' in p && (row.id.startsWith('seller::') || row.id.startsWith('sub::'))) {
        const prevUpper = row.name.trim().toUpperCase();
        const nextUpper = merged.name.trim().toUpperCase();
        if (nextUpper !== '' && nextUpper !== prevUpper) {
          merged = { ...merged, id: createEmptyRow().id };
        }
      }
      return merged;
    });
    recordExplicitSellerRowDeletions(sessionId, prevRows, updated);
    commitSessionRows(sessionId, updated, true);
  };

  const handleAddSessionRows = (sessionId: SessionId, count: number) => {
    pushUndoSnapshot(sessionId, latestStateRef.current.entries[sessionId]);
    setState((prev) => ({
      ...prev,
      entries: {
        ...prev.entries,
        [sessionId]: [...prev.entries[sessionId], ...createBlankRows(count)],
      },
    }));
  };

  const handleQuickAddEntry = (
    sessionId: SessionId,
    entry: Omit<TicketEntryRow, 'id'>
  ) => {
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const rows = [...prevRows];
    let lastPopulatedIdx = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (!isRowBlank(rows[i])) {
        lastPopulatedIdx = i;
        break;
      }
    }
    const newRow: TicketEntryRow = {
      ...entry,
      id: createEmptyRow().id,
    };
    const nextRows = [
      ...rows.slice(0, lastPopulatedIdx + 1),
      newRow,
      ...rows.slice(lastPopulatedIdx + 1),
    ];
    commitSessionRows(sessionId, nextRows, true);
  };

  const handleBulkAddEntries = (
    sessionId: SessionId,
    entries: Array<Omit<TicketEntryRow, 'id'>>,
    targetRowId?: string
  ) => {
    if (entries.length === 0) return;
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    const newRows: TicketEntryRow[] = entries.map((entry, i) => ({
      ...entry,
      id: `${createEmptyRow().id}-${i}`,
    }));
    setRecentlyPastedIds((prev) => ({
      ...prev,
      [sessionId]: newRows.map((r) => r.id),
    }));

    const currentRows = [...prevRows];
    if (targetRowId) {
      const idx = currentRows.findIndex((r) => r.id === targetRowId);
      if (idx !== -1) {
        const merged = isRowBlank(currentRows[idx])
          ? [...currentRows.slice(0, idx), ...newRows, ...currentRows.slice(idx + 1)]
          : [...currentRows.slice(0, idx + 1), ...newRows, ...currentRows.slice(idx + 1)];
        commitSessionRows(sessionId, merged, true);
        return;
      }
    }

    let lastPopulatedIdx = -1;
    for (let i = currentRows.length - 1; i >= 0; i--) {
      if (!isRowBlank(currentRows[i])) {
        lastPopulatedIdx = i;
        break;
      }
    }
    const populated = currentRows.slice(0, lastPopulatedIdx + 1);
    commitSessionRows(sessionId, [...populated, ...newRows], true);
  };

  const handleClearSession = (sessionId: SessionId) => {
    const prevRows = latestStateRef.current.entries[sessionId];
    pushUndoSnapshot(sessionId, prevRows);
    setRecentlyPastedIds((prev) => ({ ...prev, [sessionId]: [] }));
    recordExplicitSellerRowDeletions(sessionId, prevRows, []);
    commitSessionRows(sessionId, [], true);
  };

  // Winning Numbers Handlers
  const handleChangeWinningRaw = (sessionId: SessionId, value: string) => {
    setState((prev) => ({
      ...prev,
      winningRaw: { ...prev.winningRaw, [sessionId]: value },
    }));
  };

  const handleClearAllWinning = () => {
    setState((prev) => ({
      ...prev,
      winningRaw: { '1PM': '', '6PM': '', '8PM': '' },
    }));
  };

  // Config & Preview Handlers
  const handleUpdateConfig = (patch: Partial<AgencyConfig>) => {
    setState((prev) => ({
      ...prev,
      config: { ...prev.config, ...patch },
    }));
    if (patch.theme && cloudSession.kind === 'admin' && cloudAgencyRef.current) {
      const cleanTheme = resolveThemeOption(patch.theme).id;
      void syncAdminAgencyTheme(cleanTheme)
        .then(() => {
          setCloudAgency((prev) => (prev ? { ...prev, theme: cleanTheme } : prev));
        })
        .catch(() => {});
    }
  };

  const handleOpenPreview = (
    title: string,
    subtitle: string,
    message: string,
    waUrl: string,
    billData?: BillReceiptPayload
  ) => {
    setPreviewModal({
      isOpen: true,
      title,
      subtitle,
      message,
      waUrl,
      billData,
    });
  };

  const handleToggleSound = () => {
    const next = !state.config.soundEnabled;
    setSoundEnabled(next);
    if (next) {
      wakeSoundEngine();
      AppSounds.tap();
    }
    handleUpdateConfig({ soundEnabled: next });
  };

  const combinedQuotaAlertPct = useMemo(() => {
    if (cloudSession.kind !== 'admin') return 0;
    if (
      isFirestoreQuotaCooldownActive() ||
      Boolean(cloudError && isFirestoreQuotaExceededError(cloudError))
    ) {
      return 100;
    }
    return 0;
  }, [cloudSession.kind, cloudError]);

  // Route 1A: Admin Previewing a Seller or Sub-Seller's Mobile App (with instant Back to Admin & NO time lock)
  if (cloudSession.kind === 'admin' && authUser && adminPreviewParty) {
    return (
      <SellerPortalApp
        key={adminPreviewParty.partyId}
        uid={authUser.uid}
        agencyId={adminPreviewParty.agencyId}
        partyId={adminPreviewParty.partyId}
        soundEnabled={state.config.soundEnabled}
        onToggleSound={handleToggleSound}
        onSignOut={handleCloudSignOut}
        adminPreviewMode
        onExitAdminPreview={() => setAdminPreviewParty(null)}
        onPreviewSubParty={(sub) => setAdminPreviewParty(sub)}
        announcement={publicAnnouncement}
      />
    );
  }

  // Route 1A-2: Admin Previewing an Entry Agent Link (1PM / 6PM / 8PM Entry Only)
  if (cloudSession.kind === 'admin' && authUser && adminPreviewAgent) {
    return (
      <AgentEntryPortal
        key={adminPreviewAgent.agentId}
        uid={authUser.uid}
        agencyId={adminPreviewAgent.agencyId}
        agentId={adminPreviewAgent.agentId}
        soundEnabled={state.config.soundEnabled}
        onToggleSound={handleToggleSound}
        onSignOut={handleCloudSignOut}
        adminPreviewMode
        onExitAdminPreview={() => setAdminPreviewAgent(null)}
        announcement={publicAnnouncement}
      />
    );
  }

  // Route 2: Master / Sub-Master / Client / Agent Link Claim or Sign-In
  const isLockedToAgentPortal = Boolean(initialUrlLoginParams.agentKey) || devicePortalMode === 'agent';
  const isLockedToSellerPortal = hasUrlLoginTrigger || devicePortalMode === 'seller';
  if (autoClaimBusy && !cloudError) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center bg-[var(--kk-canvas)] p-6 text-center gap-3">
        <img
          src="/kk-logo.png"
          alt="KK Agency"
          referrerPolicy="no-referrer"
          className="w-16 h-16 rounded-2xl object-cover shadow-md"
        />
        <div className="flex items-center gap-2 text-sm font-bold text-slate-700">
          <RefreshCw className="w-4 h-4 animate-spin text-[var(--kk-brand)]" />
          <span>{isLockedToAgentPortal ? 'Opening Entry Sheet...' : 'Opening Seller App...'}</span>
        </div>
      </div>
    );
  }
  if (isLockedToAgentPortal && cloudSession.kind === 'none' && authReady && cloudError) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center bg-[var(--kk-canvas)] p-6 text-center">
        <div className="max-w-md w-full kk-surface-card rounded-3xl p-6 border border-rose-200 dark:border-rose-500/35 shadow-xl space-y-4">
          <img
            src="/kk-logo.png"
            alt="KK Agency"
            referrerPolicy="no-referrer"
            className="w-14 h-14 rounded-2xl object-cover shadow-md mx-auto"
          />
          <div className="space-y-1">
            <h2 className="text-base font-extrabold text-slate-950 dark:text-white">
              Staff Entry Link Unavailable
            </h2>
            <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
              {cloudError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              if (initialUrlLoginParams.agentKey) {
                void claimAgentInvite(initialUrlLoginParams.agentKey);
              } else {
                setCloudError('');
                clearLoginQueryParams();
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl kk-brand-gradient text-white text-xs font-extrabold cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }
  if (sellerLoginMode || (cloudSession.kind === 'none' && authReady)) {
    const canCancel = cloudSession.kind === 'admin';
    const showAdminSignIn =
      !isLockedToSellerPortal &&
      !isLockedToAgentPortal &&
      (initialUrlLoginParams.forceAdmin || devicePortalMode === 'admin');
    const allowLogoAdminUnlock = !isLockedToSellerPortal && !isLockedToAgentPortal;
    return (
      <SellerLoginView
        busy={cloudBusy}
        error={cloudError}
        onLoginWithIdPassword={handleLoginWithIdPassword}
        initialLoginId={initialUrlLoginParams.loginId}
        lastLoginId={readLastSellerLoginId()}
        autoClaimBusy={autoClaimBusy}
        activeSellerResume={
          activeSellerResume
            ? {
                label: activeSellerResume.label,
                onResume: () => {
                  setCloudError('');
                  clearLoginQueryParams();
                  setCloudSession({
                    kind: 'seller',
                    agencyId: activeSellerResume.agencyId,
                    partyId: activeSellerResume.partyId,
                  });
                  setActiveSellerResume(null);
                  setSellerLoginMode(false);
                },
              }
            : null
        }
        showAdminSignIn={showAdminSignIn}
        allowLogoAdminUnlock={allowLogoAdminUnlock}
        onAdminGoogleSignIn={allowLogoAdminUnlock ? handleAdminGoogleSignIn : undefined}
        announcement={publicAnnouncement}
        onCancelToAdmin={
          canCancel
            ? () => {
                setCloudError('');
                clearLoginQueryParams();
                setSellerLoginMode(false);
              }
            : undefined
        }
      />
    );
  }

  // Route 1B: Signed-in Seller / Sub-Seller -> dedicated Mobile Portal App (0ms cache-first boot!)
  if (cloudSession.kind === 'seller') {
    return (
      <SellerPortalApp
        key={cloudSession.partyId}
        uid={authUser?.uid || ''}
        agencyId={cloudSession.agencyId}
        partyId={cloudSession.partyId}
        soundEnabled={state.config.soundEnabled}
        onToggleSound={handleToggleSound}
        onSignOut={handleCloudSignOut}
        announcement={publicAnnouncement}
      />
    );
  }

  // Route 1C: Signed-in Entry Agent -> Strictly 1PM / 6PM / 8PM Entry-Only Portal
  if (cloudSession.kind === 'agent') {
    return (
      <AgentEntryPortal
        key={cloudSession.agentId}
        uid={authUser?.uid || ''}
        agencyId={cloudSession.agencyId}
        agentId={cloudSession.agentId}
        soundEnabled={state.config.soundEnabled}
        onToggleSound={handleToggleSound}
        onSignOut={handleCloudSignOut}
        announcement={publicAnnouncement}
      />
    );
  }

  // While Firebase Auth is still resolving on a fresh/unauthenticated launch (not cached admin),
  // show a clean splash instead of flashing the Admin Dashboard to Master/Sub-Master users.
  if (cloudSession.kind !== 'admin' && !authReady) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center bg-[var(--kk-canvas)] p-6 text-center gap-3">
        <img
          src="/kk-logo.png"
          alt="KK Agency"
          referrerPolicy="no-referrer"
          className="w-16 h-16 rounded-2xl object-cover shadow-md"
        />
        <p className="text-sm font-bold text-slate-700">Opening KK Agency...</p>
      </div>
    );
  }

  const isAnnouncementLive = Boolean(
    publicAnnouncement?.active &&
      (publicAnnouncement.title.trim() ||
        publicAnnouncement.message.trim() ||
        Boolean(publicAnnouncement.imageDataUrl) ||
        (publicAnnouncement.imageDataUrls?.length || 0) > 0)
  );

  return (
    <>
      <AppShell
        activeTab={activeTab}
      onSelectTab={setActiveTab}
      billingDate={state.date}
      onChangeBillingDate={handleChangeDate}
      onOpenSettings={handleOpenSettings}
      onOpenSellerIds={handleOpenSellerIds}
      onOpenAnnouncement={handleOpenAnnouncementModal}
      announcementActive={isAnnouncementLive}
      cloudConnected={cloudSession.kind === 'admin'}
      quotaAlertPct={combinedQuotaAlertPct}
      soundEnabled={state.config.soundEnabled}
      onToggleSound={handleToggleSound}
      counts={shellCounts}
    >
      {isAnnouncementLive && (
        <div className="mb-2 sm:mb-3 shrink-0">
          <AnnouncementBanner
            announcement={publicAnnouncement}
            variant="admin"
            onEdit={() => {
              setAnnouncementError('');
              setAnnouncementModalOpen(true);
            }}
          />
        </div>
      )}
      <AnimatePresence>
      </AnimatePresence>

      <AnimatePresence>
        {archiveNotice && (
          <motion.div
            key="archive-notice"
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            className="mb-3 shrink-0 bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-400/40 text-emerald-950 dark:text-emerald-100 rounded-2xl px-3.5 py-2.5 text-xs font-bold flex items-center justify-between gap-2 shadow-xs"
          >
            <span>{archiveNotice}</span>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setArchiveNotice('');
              }}
              className="text-emerald-800 dark:text-emerald-200 hover:text-emerald-950 dark:hover:text-white cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {adminRestoredMode && (
        <div className="mb-3 shrink-0 bg-indigo-50 dark:bg-[#0F1E38]/95 border border-indigo-200 dark:border-teal-400/35 text-indigo-950 dark:text-slate-100 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-xs">
          <div className="flex items-center gap-2 text-xs min-w-0">
            <Archive className="w-4 h-4 text-indigo-700 dark:text-teal-300 shrink-0" />
            <div className="leading-snug">
              <span className="font-extrabold dark:text-white">
                Restored Archive · {formatDateDDMM(state.date)}
              </span>
              <span className="text-indigo-800 dark:text-slate-300 font-medium">
                {' '}· Admin edits auto-sync All Master/Sub-Master Archives &amp; Live{' '}
                {formatDateDDMM(adminRestoredMode.liveDate)} Due/Joma
              </span>
              {restoredSyncState === 'syncing' && (
                <span className="ml-2 text-[11px] font-bold text-indigo-700 dark:text-teal-300">
                  Syncing...
                </span>
              )}
              {restoredSyncState === 'synced' && (
                <span className="ml-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  All Synced ✓
                </span>
              )}
              {restoredSyncState === 'error' && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    void flushRestoredArchiveEditNow();
                  }}
                  className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                >
                  Retry Sync
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleExitAdminRestoredMode}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-700 dark:bg-teal-600 hover:bg-indigo-800 dark:hover:bg-teal-500 text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Back to Live ({formatDateDDMM(adminRestoredMode.liveDate)})</span>
            </button>
          </div>
        </div>
      )}

      {activeTab === 'Seller Bill' && (
        <SellerBillView
          date={state.date}
          onChangeDate={handleChangeDate}
          bills={sellerBills}
          onUpdateSeller={handleUpdateSeller}
          onAddSeller={handleAddSeller}
          onDeleteSeller={handleDeleteSeller}
          onRolloverDay={() => performArchiveAndRollover('day-close')}
          onPreviewMessage={handleOpenPreview}
          sessionComputations={deferredSessionComputations}
          limitThreshold={state.config.limitThreshold}
          limitGrandTotal={limitGrandTotal}
          limitPrizeGroups={limitPrizeGroups}
          parsedWinning={parsedWinning}
          limitBill={state.limitBill || { rate: 10.3, joma: 0, due: 0 }}
          onUpdateLimitBill={handleUpdateLimitBill}
          agencyWhatsappNumber={state.config.whatsappNumber}
          onOpenSession={(sid) => {
            AppSounds.tap();
            setActiveTab(sid);
          }}
        />
      )}

      {(activeTab === '1PM' || activeTab === '6PM' || activeTab === '8PM') && (
        <div className="space-y-4">
          {!isAdminRestoredView && (
            <LiveChainEntriesPanel
              sessionId={activeTab}
              chainSheets={adminChainSheets}
              chainParties={cloudParties}
              config={state.config}
              mode="admin"
              defaultExpanded={false}
              onEditChainRow={(subPartyId, sid, rawRowId, patch) =>
                handleUpdateSessionRow(sid, `sub::${subPartyId}::${rawRowId}`, patch)
              }
              onDeleteChainRow={(subPartyId, sid, rawRowId) =>
                handleDeleteSessionRow(sid, `sub::${subPartyId}::${rawRowId}`)
              }
              onPreviewChainParty={(party) => setAdminPreviewParty(party)}
            />
          )}
          <SessionSheetView
            sessionId={activeTab}
            date={state.date}
            computation={sessionComputations[activeTab]}
            rawRows={state.entries[activeTab]}
            availableNames={availableNames}
            itemOptions={state.config.itemOptions}
            limitThreshold={state.config.limitThreshold}
            highlightedRowIds={recentlyPastedIds[activeTab]}
            onDismissPasteHighlight={() =>
              setRecentlyPastedIds((prev) => ({ ...prev, [activeTab]: [] }))
            }
            onUpdateRow={(rowId, patch) => handleUpdateSessionRow(activeTab, rowId, patch)}
            onDeleteRow={(rowId) => handleDeleteSessionRow(activeTab, rowId)}
            onDeleteRows={(rowIds) => handleDeleteSessionRows(activeTab, rowIds)}
            onClearCells={(targets) => handleClearSessionCells(activeTab, targets)}
            onBatchPatchRows={(patches) => handleBatchPatchSessionRows(activeTab, patches)}
            canUndo={sessionHistory[activeTab].undo.length > 0}
            onUndo={() => handleUndoSession(activeTab)}
            canRedo={sessionHistory[activeTab].redo.length > 0}
            onRedo={() => handleRedoSession(activeTab)}
            onAddRows={(count) => handleAddSessionRows(activeTab, count)}
            onQuickAddEntry={(entry) => handleQuickAddEntry(activeTab, entry)}
            onBulkAddEntries={(entries, targetRowId) =>
              handleBulkAddEntries(activeTab, entries, targetRowId)
            }
            onClearSession={() => handleClearSession(activeTab)}
            onPreviewMessage={handleOpenPreview}
            highlightMasterPortalRows={true}
            agencyWhatsappNumber={state.config.whatsappNumber}
            enableAiScanner={true}
            aiScannerAuth={{
              agencyId: cloudSession.kind === 'admin' ? cloudSession.agencyId : 'kk-main',
            }}
          />
        </div>
      )}

      {activeTab === 'Winning Number' && (
        <WinningNumberView
          winningRaw={state.winningRaw}
          parsedWinning={parsedWinning}
          prizeCount={prizeList.length}
          prizeTotal={prizeTotalAmount}
          prizeTotalBySession={prizeTotalBySession}
          onChangeWinningRaw={handleChangeWinningRaw}
          onClearAllWinning={handleClearAllWinning}
          onOpenPrizeList={() => setActiveTab('Prize List')}
          aiScannerAuth={{
            agencyId: cloudSession.kind === 'admin' ? cloudSession.agencyId : 'kk-main',
          }}
        />
      )}

      {(activeTab === 'Prize List' || activeTab === 'Limit Prize') && (
        <div className="space-y-5">
          <PrizeListView
            date={state.date}
            prizeList={prizeList}
            sellers={state.sellers}
            excludedNames={state.config.excludedPrizeNames}
            onPreviewMessage={handleOpenPreview}
          />
          <LimitPrizeView
            groups={limitPrizeGroups}
            grandTotal={limitGrandTotal}
            limitThreshold={state.config.limitThreshold}
            onPreviewMessage={handleOpenPreview}
          />
        </div>
      )}

      {activeTab === 'Archive' && (
        <ArchiveView
          billingDate={state.date}
          onChangeBillingDate={handleChangeDate}
          snapshots={visibleArchiveSnapshots}
          recycleBin={state.recycleBin || []}
          sellerMobileMap={(() => {
            const map: Record<string, string> = {};
            const privByPartyId = new Map(cloudPrivates.map((pr) => [pr.partyId, pr.mobile]));
            for (const p of cloudParties) {
              const up = p.name.trim().toUpperCase();
              const mob = privByPartyId.get(p.partyId) || '';
              if (up && mob.trim()) map[up] = mob.trim();
            }
            for (const s of state.sellers) {
              const up = s.name.trim().toUpperCase();
              if (up && s.mobile && s.mobile.trim()) map[up] = s.mobile.trim();
            }
            return map;
          })()}
          onRestoreSnapshot={handleRestoreSnapshot}
          onSyncSnapshotToParties={handleSyncSingleArchiveToParties}
          onRemoveSnapshotFromParties={handleRemoveSingleArchiveFromParties}
          onUpdateSnapshotDate={(snapshotId, newDate) => {
            setState((prev) => ({
              ...prev,
              history: prev.history.map((h) =>
                h.id === snapshotId ? { ...h, date: newDate } : h
              ),
            }));
          }}
          onDeleteSnapshot={(snapshotId) => {
            const cur = latestStateRef.current;
            const target = cur.history.find((h) => h.id === snapshotId);
            addBinnedArchiveId(snapshotId);
            const nextHistory = cur.history.filter((h) => h.id !== snapshotId);
            const existingBin = Array.isArray(cur.recycleBin) ? cur.recycleBin : [];
            const nextRecycleBin = target
              ? [
                  { ...target, deletedAt: new Date().toISOString() },
                  ...existingBin.filter((b) => b.id !== snapshotId),
                ].slice(0, 120)
              : existingBin;
            const nextState: AppState = {
              ...cur,
              history: nextHistory,
              recycleBin: nextRecycleBin,
            };
            const ts = Math.max(Date.now(), lastSavedAtRef.current + 1);
            latestStateRef.current = nextState;
            lastSavedAtRef.current = ts;
            setRawState(nextState);
            flushPersistNow();
            if (cloudSession.kind === 'admin' && cloudAgencyRef.current) {
              const agencyId = cloudSession.agencyId;
              const ownerUid = cloudSession.ownerUid;
              void syncAdminArchivesCloud(
                ownerUid,
                cloudAgencyRef.current.adminUids,
                nextHistory,
                nextRecycleBin,
                adminArchiveSigsRef.current,
                adminArchiveDocIdsRef.current,
                agencyId
              )
                .then(() => {
                  persistAdminVaultMetaLocal(agencyId, ownerUid);
                })
                .catch(() => {});
            }
            if (target) {
              showToast(`${formatDateDDMM(target.date)} Recycle Bin me move ho gaya`);
            }
          }}
          onRecoverFromBin={(snapshotId) => {
            const cur = latestStateRef.current;
            const existingBin = Array.isArray(cur.recycleBin) ? cur.recycleBin : [];
            const target = existingBin.find((b) => b.id === snapshotId);
            if (!target) return;
            removeBinnedArchiveIds([snapshotId]);
            removeDeletedArchiveIds([snapshotId]);
            const { deletedAt: _removed, ...withoutDeleted } = target;
            const cleanSnap: DaySnapshot = {
              ...withoutDeleted,
              recoveredAt: new Date().toISOString(),
            };
            const nextHistory = preserveSavedSnapshots([
              cleanSnap,
              ...cur.history.filter((h) => h.id !== cleanSnap.id),
            ]).slice(0, 180);
            const nextRecycleBin = existingBin.filter((b) => b.id !== snapshotId);
            const nextState: AppState = {
              ...cur,
              history: nextHistory,
              recycleBin: nextRecycleBin,
            };
            const ts = Math.max(Date.now(), lastSavedAtRef.current + 1);
            latestStateRef.current = nextState;
            lastSavedAtRef.current = ts;
            setRawState(nextState);
            flushPersistNow();
            if (cloudSession.kind === 'admin' && cloudAgencyRef.current) {
              const agencyId = cloudSession.agencyId;
              const ownerUid = cloudSession.ownerUid;
              void syncAdminArchivesCloud(
                ownerUid,
                cloudAgencyRef.current.adminUids,
                nextHistory,
                nextRecycleBin,
                adminArchiveSigsRef.current,
                adminArchiveDocIdsRef.current,
                agencyId
              )
                .then(() => {
                  persistAdminVaultMetaLocal(agencyId, ownerUid);
                })
                .catch(() => {});
            }
            showToast(`${formatDateDDMM(target.date)} Recycle Bin se Recover ho gaya!`);
          }}
          onPermanentDeleteFromBin={(snapshotId) => {
            recordDeletedArchiveIds([snapshotId]);
            removeBinnedArchiveIds([snapshotId]);
            const cur = latestStateRef.current;
            const nextHistory = cur.history.filter((h) => h.id !== snapshotId);
            const nextRecycleBin = (cur.recycleBin || []).filter((b) => b.id !== snapshotId);
            const nextState: AppState = {
              ...cur,
              history: nextHistory,
              recycleBin: nextRecycleBin,
            };
            const ts = Math.max(Date.now(), lastSavedAtRef.current + 1);
            latestStateRef.current = nextState;
            lastSavedAtRef.current = ts;
            setRawState(nextState);
            flushPersistNow();
            if (cloudSession.kind === 'admin') {
              const agencyId = cloudSession.agencyId;
              const ownerUid = cloudSession.ownerUid;
              void deleteAdminArchivesByIdCloud(
                [snapshotId],
                adminArchiveSigsRef.current,
                adminArchiveDocIdsRef.current,
                agencyId
              )
                .then(() => {
                  persistAdminVaultMetaLocal(agencyId, ownerUid);
                })
                .catch(() => {});
            }
            showToast('Archive Recycle Bin se permanently delete ho gaya');
          }}
          onEmptyRecycleBin={() => {
            const cur = latestStateRef.current;
            const binIds = (cur.recycleBin || [])
              .map((b) => b.id)
              .filter(Boolean);
            recordDeletedArchiveIds(binIds);
            removeBinnedArchiveIds(binIds);
            const binIdSet = new Set(binIds);
            const nextState: AppState = {
              ...cur,
              history: cur.history.filter((h) => !binIdSet.has(h.id)),
              recycleBin: [],
            };
            const ts = Math.max(Date.now(), lastSavedAtRef.current + 1);
            latestStateRef.current = nextState;
            lastSavedAtRef.current = ts;
            setRawState(nextState);
            flushPersistNow();
            if (cloudSession.kind === 'admin' && binIds.length > 0) {
              const agencyId = cloudSession.agencyId;
              const ownerUid = cloudSession.ownerUid;
              void deleteAdminArchivesByIdCloud(
                binIds,
                adminArchiveSigsRef.current,
                adminArchiveDocIdsRef.current,
                agencyId
              )
                .then(() => {
                  persistAdminVaultMetaLocal(agencyId, ownerUid);
                })
                .catch(() => {});
            }
            showToast('Recycle Bin khali ho gaya');
          }}
        />
      )}
      </AppShell>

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

      {settingsOpen && (
        <SettingsDrawer
          isOpen={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          state={state}
          onChangeBillingDate={handleChangeDate}
          onUpdateConfig={handleUpdateConfig}
          onRestoreSnapshot={handleRestoreSnapshot}
          onArchiveNow={() => performArchiveAndRollover('manual')}
          onOpenArchiveSheet={() => setActiveTab('Archive')}
          cloudQuotaReports={cloudQuotaReports}
          currentUid={authUser?.uid || ''}
          onRefreshQuotaSummary={() => {
            if (cloudSession.kind !== 'admin' || !authUser) return;
            const { quotaDatePst } = getFirestoreQuotaResetInfo();
            void relayFetchQuotaSummary(AGENCY_ID, quotaDatePst).then((reports) => {
              if (reports) setCloudQuotaReports(reports);
            });
          }}
        />
      )}

      {sellerIdsOpen && (
        <SellerIdManagerModal
          isOpen={sellerIdsOpen}
          onClose={() => setSellerIdsOpen(false)}
          isAdminSignedIn={cloudSession.kind === 'admin'}
          adminEmail={authUser?.email || null}
          cloudBusy={cloudBusy}
          cloudError={cloudError}
          sellers={state.sellers}
          allCloudParties={cloudParties}
          partiesBySellerId={partiesBySellerId}
          privatesByPartyId={privatesByPartyId}
          subSellersCountByMasterId={subSellersCountByMasterId}
          onAdminSignIn={handleAdminGoogleSignIn}
          onSignOut={handleCloudSignOut}
          onSyncAllSellersNow={() => syncAllSellersToCloud(true)}
          onEnableChainAll={handleEnableChainAll}
          onTogglePartyChainRole={handleTogglePartyChainRole}
          onTogglePartyActive={handleTogglePartyActive}
          onResetPartyKey={handleResetPartyKey}
          onUpdatePartyCredentials={handleUpdatePartyCredentials}
          onCreateSubSellerForMaster={handleCreateSubSellerForMaster}
          onDeleteSubParty={handleDeleteSubParty}
          onAddSeller={handleAddSeller}
          onPreviewSeller={(party) => {
            setSellerIdsOpen(false);
            if (!party.parentMasterId) {
              flushPartySheetSyncNowRef.current(party.partyId);
            }
            if (adminRestoredModeRef.current || pendingRestoredCloudPromiseRef.current) {
              void flushRestoredArchiveEditNow().finally(() => {
                setAdminPreviewParty({ agencyId: party.agencyId, partyId: party.partyId });
              });
            } else {
              setAdminPreviewParty({ agencyId: party.agencyId, partyId: party.partyId });
            }
          }}
          onOpenSellerLoginMode={() => {
            setCloudError('');
            setSellerLoginMode(true);
          }}
          cloudAgents={cloudAgents}
          cloudSheets={cloudSheets}
          cloudAgentSheets={cloudAgentSheets}
          onCreateAgent={handleCreateAgent}
          onToggleAgentActive={handleToggleAgentActive}
          onResetAgentKey={handleResetAgentKey}
          onDeleteAgent={handleDeleteAgent}
          onPreviewAgent={(agent) => {
            setSellerIdsOpen(false);
            flushAgentSheetSyncNowRef.current(agent.agentId);
            setAdminPreviewAgent({ agencyId: agent.agencyId, agentId: agent.agentId });
          }}
        />
      )}

      {announcementModalOpen && (
        <AdminAnnouncementModal
          isOpen={announcementModalOpen}
          onClose={() => setAnnouncementModalOpen(false)}
          isAdminSignedIn={cloudSession.kind === 'admin'}
          announcement={publicAnnouncement}
          busy={announcementBusy || cloudBusy}
          error={announcementError || cloudError}
          onAdminSignIn={handleAdminGoogleSignIn}
          onSaveAnnouncement={handleSavePublicAnnouncement}
        />
      )}
    </>
  );
}
