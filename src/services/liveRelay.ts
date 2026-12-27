import { auth, type FirestoreReadSource, type FirestoreWriteSource } from '../firebase';
import { SessionId, TicketEntryRow } from '../types/ledger';
import type {
  CloudAgencyDoc,
  CloudAgentDoc,
  CloudAgentSheetDoc,
  CloudPartySheetDoc,
  CloudQuotaUsageReport,
} from './cloudSync';

export interface RelayAgencyMetaPayload {
  agencyId: string;
  name?: string;
  ownerUid: string;
  adminUids: string[];
  date: string;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  sellerLimitThreshold?: number;
  excludedPrizeNames?: string[];
  theme?: string;
  agents?: Array<{
    agentId: string;
    name: string;
    active: boolean;
    accessKey: string;
    assignedUid: string;
    editUnlockedAfterCutoff?: boolean;
  }>;
  parties?: Array<{
    partyId: string;
    name: string;
    role: 'master' | 'client';
    parentMasterId: string;
    parentMasterUid: string;
    ancestorMasterIds: string[];
    ancestorMasterUids: string[];
    active: boolean;
    accessKey: string;
    assignedUid: string;
    rate?: number;
    due?: number;
    joma?: number;
    balanceUpdatedAtMs?: number;
  }>;
}

export interface RelayPartyBalanceWire {
  agencyId: string;
  partyId: string;
  name: string;
  rate?: number;
  due?: number;
  joma?: number;
  updatedAtMs: number;
}

export interface RelayAgentSheetWire {
  agencyId: string;
  agentId: string;
  agentName: string;
  ownerUid: string;
  adminUids: string[];
  assignedUid: string;
  date: string;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  entries1PM: TicketEntryRow[];
  entries6PM: TicketEntryRow[];
  entries8PM: TicketEntryRow[];
  updatedByUid: string;
  updatedAtMs: number;
}

export interface RelayAgencyWire {
  agencyId: string;
  name: string;
  ownerUid: string;
  adminUids: string[];
  date: string;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  sellerLimitThreshold?: number;
  excludedPrizeNames?: string[];
  theme?: string;
  updatedAtMs: number;
}

export interface RelayQuotaReportWire {
  agencyId: string;
  uid: string;
  ownerUid: string;
  role: 'admin' | 'master' | 'client' | 'agent';
  partyId: string;
  label: string;
  quotaDatePst: string;
  readUnits: number;
  readOps: number;
  writeUnits: number;
  writeOps: number;
  readsBySource?: Partial<Record<FirestoreReadSource, number>>;
  bySource?: Partial<Record<FirestoreWriteSource, number>>;
  quotaExhausted?: boolean;
  quotaExhaustedReason?: 'read' | 'write' | 'unknown';
  updatedAtMs: number;
}

export function relayQuotaToCloudQuota(raw: RelayQuotaReportWire): CloudQuotaUsageReport {
  const role: CloudQuotaUsageReport['role'] =
    raw.role === 'admin' || raw.role === 'master' || raw.role === 'agent' ? raw.role : 'client';
  return {
    agencyId: raw.agencyId || 'kk-main',
    uid: raw.uid || '',
    ownerUid: raw.ownerUid || '',
    role,
    partyId: raw.partyId || '',
    label: raw.label || role.toUpperCase(),
    quotaDatePst: raw.quotaDatePst || '',
    readUnits: Math.max(0, Number(raw.readUnits) || 0),
    readOps: Math.max(0, Number(raw.readOps) || 0),
    writeUnits: Math.max(0, Number(raw.writeUnits) || 0),
    writeOps: Math.max(0, Number(raw.writeOps) || 0),
    ...(raw.readsBySource ? { readsBySource: raw.readsBySource } : {}),
    ...(raw.bySource ? { bySource: raw.bySource } : {}),
    ...(raw.quotaExhausted ? { quotaExhausted: true } : {}),
    ...(raw.quotaExhaustedReason ? { quotaExhaustedReason: raw.quotaExhaustedReason } : {}),
    updatedAtMs: Number(raw.updatedAtMs) || Date.now(),
  };
}

export interface RelayPartySheetWire {
  agencyId: string;
  sheetId: string;
  partyId: string;
  partyName: string;
  role: 'master' | 'client';
  ownerUid: string;
  adminUids: string[];
  assignedUid: string;
  parentMasterId: string;
  parentMasterUid: string;
  ancestorMasterIds: string[];
  ancestorMasterUids: string[];
  date: string;
  entries1PM: TicketEntryRow[];
  entries6PM: TicketEntryRow[];
  entries8PM: TicketEntryRow[];
  updatedByUid: string;
  updatedAtMs: number;
}

export function relayPartySheetToCloudPartySheet(sheet: RelayPartySheetWire): CloudPartySheetDoc {
  return {
    agencyId: sheet.agencyId,
    sheetId: sheet.sheetId || sheet.partyId,
    partyId: sheet.partyId,
    partyName: sheet.partyName || 'SELLER',
    role: sheet.role === 'master' ? 'master' : 'client',
    ownerUid: sheet.ownerUid || '',
    adminUids: Array.isArray(sheet.adminUids) ? sheet.adminUids : [],
    assignedUid: sheet.assignedUid || '',
    parentMasterId: sheet.parentMasterId || '',
    parentMasterUid: sheet.parentMasterUid || '',
    ancestorMasterIds: Array.isArray(sheet.ancestorMasterIds) ? sheet.ancestorMasterIds : [],
    ancestorMasterUids: Array.isArray(sheet.ancestorMasterUids) ? sheet.ancestorMasterUids : [],
    date: sheet.date || '',
    entries1PM: Array.isArray(sheet.entries1PM) ? sheet.entries1PM : [],
    entries6PM: Array.isArray(sheet.entries6PM) ? sheet.entries6PM : [],
    entries8PM: Array.isArray(sheet.entries8PM) ? sheet.entries8PM : [],
    updatedByUid: sheet.updatedByUid || '',
    updatedAt: sheet.updatedAtMs || Date.now(),
  };
}

export function relaySheetToCloudAgentSheet(sheet: RelayAgentSheetWire): CloudAgentSheetDoc {
  return {
    agencyId: sheet.agencyId,
    agentId: sheet.agentId,
    agentName: sheet.agentName,
    ownerUid: sheet.ownerUid,
    adminUids: Array.isArray(sheet.adminUids) ? sheet.adminUids : [],
    assignedUid: sheet.assignedUid || '',
    date: sheet.date || '',
    sellerNames: Array.isArray(sheet.sellerNames) ? sheet.sellerNames : [],
    itemOptions: Array.isArray(sheet.itemOptions) ? sheet.itemOptions : [],
    limitThreshold: typeof sheet.limitThreshold === 'number' ? sheet.limitThreshold : 10,
    entries1PM: Array.isArray(sheet.entries1PM) ? sheet.entries1PM : [],
    entries6PM: Array.isArray(sheet.entries6PM) ? sheet.entries6PM : [],
    entries8PM: Array.isArray(sheet.entries8PM) ? sheet.entries8PM : [],
    updatedByUid: sheet.updatedByUid || '',
    updatedAt: sheet.updatedAtMs || Date.now(),
  };
}

export function relayAgencyToCloudAgency(agency: RelayAgencyWire): CloudAgencyDoc {
  return {
    agencyId: agency.agencyId,
    name: agency.name || 'KK Agency',
    ownerUid: agency.ownerUid || '',
    adminUids: Array.isArray(agency.adminUids) ? agency.adminUids : [],
    date: agency.date || '',
    limitThreshold: typeof agency.limitThreshold === 'number' ? agency.limitThreshold : 10,
    sellerLimitThreshold:
      typeof agency.sellerLimitThreshold === 'number' ? agency.sellerLimitThreshold : 20,
    excludedPrizeNames: Array.isArray(agency.excludedPrizeNames) ? agency.excludedPrizeNames : [],
    itemOptions:
      Array.isArray(agency.itemOptions) && agency.itemOptions.length > 0
        ? agency.itemOptions
        : ['M5', 'M10', 'M15', 'M20', 'D5', 'D10', 'D15', 'D20', 'E5', 'E10', 'E15', 'E20'],
    winning1PM: '',
    winning6PM: '',
    winning8PM: '',
    theme: (agency.theme || 'ocean') as CloudAgencyDoc['theme'],
    updatedAt: agency.updatedAtMs || Date.now(),
  };
}

async function getFreshIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) return '';
  try {
    return await user.getIdToken(false);
  } catch {
    return '';
  }
}

async function fetchRelayJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    keepalive?: boolean;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<T> {
  const token = await getFreshIdToken();
  if (!token) {
    throw new Error('UNAUTHENTICATED');
  }
  const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const useKeepalive = Boolean(options.keepalive && (!bodyStr || bodyStr.length < 60_000));
  const controller = useKeepalive ? null : new AbortController();
  const timer = controller
    ? window.setTimeout(() => controller.abort(), options.timeoutMs ?? 8000)
    : null;
  try {
    const resp = await fetch(url, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(bodyStr !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.extraHeaders || {}),
      },
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
      ...(useKeepalive ? { keepalive: true } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const text = await resp.text();
    let data: unknown = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!resp.ok) {
      const errCode =
        data && typeof data === 'object' && 'error' in data
          ? String((data as { error?: unknown }).error || `HTTP_${resp.status}`)
          : `HTTP_${resp.status}`;
      const err = new Error(errCode) as Error & { status?: number; payload?: unknown };
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data as T;
  } finally {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  }
}

export async function relaySyncAdminRegistry(
  payload: RelayAgencyMetaPayload
): Promise<{ ok: boolean; sheets: CloudAgentSheetDoc[]; partySheets: CloudPartySheetDoc[] } | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const res = await fetchRelayJson<{
      ok: boolean;
      sheets?: RelayAgentSheetWire[];
      partySheets?: RelayPartySheetWire[];
    }>('/api/relay/admin/sync-registry', { method: 'POST', body: payload, timeoutMs: 8000 });
    return {
      ok: Boolean(res.ok),
      sheets: Array.isArray(res.sheets) ? res.sheets.map(relaySheetToCloudAgentSheet) : [],
      partySheets: Array.isArray(res.partySheets)
        ? res.partySheets.map(relayPartySheetToCloudPartySheet)
        : [],
    };
  } catch {
    return null;
  }
}

export async function relayPushPartySheet(
  params: {
    agencyId: string;
    partyId: string;
    accessKey?: string;
    date: string;
    entries1PM: TicketEntryRow[];
    entries6PM: TicketEntryRow[];
    entries8PM: TicketEntryRow[];
    changedSessions?: SessionId[];
  },
  keepalive = false
): Promise<{
  ok: boolean;
  staleDate?: boolean;
  paused?: boolean;
  agencyDate?: string;
  sheet?: CloudPartySheetDoc | null;
}> {
  if (typeof window === 'undefined' || navigator.onLine === false) {
    return { ok: false };
  }
  try {
    const res = await fetchRelayJson<{ ok: boolean; agencyDate?: string }>(
      '/api/relay/party/sheet',
      { method: 'POST', body: params, timeoutMs: 6000, keepalive }
    );
    return { ok: Boolean(res.ok), agencyDate: res.agencyDate };
  } catch (err) {
    const e = err as Error & { status?: number; payload?: Record<string, unknown> };
    if (e.message === 'STALE_DATE' || e.status === 409) {
      const payload = e.payload || {};
      return {
        ok: false,
        staleDate: true,
        agencyDate: typeof payload.agencyDate === 'string' ? payload.agencyDate : undefined,
        sheet: payload.sheet
          ? relayPartySheetToCloudPartySheet(payload.sheet as RelayPartySheetWire)
          : null,
      };
    }
    if (e.message === 'PARTY_PAUSED') {
      return { ok: false, paused: true };
    }
    return { ok: false };
  }
}

export async function relayPushAdminPartySheet(params: {
  agencyId: string;
  partyId: string;
  partyName: string;
  role: 'master' | 'client';
  parentMasterId?: string;
  parentMasterUid?: string;
  ancestorMasterIds?: string[];
  ancestorMasterUids?: string[];
  date: string;
  entries1PM: TicketEntryRow[];
  entries6PM: TicketEntryRow[];
  entries8PM: TicketEntryRow[];
  changedSessions?: SessionId[];
}): Promise<boolean> {
  if (typeof window === 'undefined' || navigator.onLine === false) return false;
  try {
    const res = await fetchRelayJson<{ ok: boolean }>('/api/relay/admin/party-sheet', {
      method: 'POST',
      body: params,
      timeoutMs: 6000,
    });
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

export async function relayPushAdminPartyBalance(
  params: {
    agencyId: string;
    partyId?: string;
    name: string;
    rate?: number;
    due?: number;
    joma?: number;
  },
  keepalive = false
): Promise<RelayPartyBalanceWire | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const res = await fetchRelayJson<{ ok: boolean; balance?: RelayPartyBalanceWire }>(
      '/api/relay/admin/party-balance',
      {
        method: 'POST',
        body: params,
        timeoutMs: 5000,
        keepalive,
      }
    );
    return res.ok && res.balance ? res.balance : null;
  } catch {
    return null;
  }
}

export async function relayFetchAdminState(
  agencyId: string
): Promise<CloudAgentSheetDoc[] | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const res = await fetchRelayJson<{ ok: boolean; sheets?: RelayAgentSheetWire[] }>(
      `/api/relay/admin/state?agencyId=${encodeURIComponent(agencyId)}`,
      { method: 'GET', timeoutMs: 8000 }
    );
    return Array.isArray(res.sheets) ? res.sheets.map(relaySheetToCloudAgentSheet) : [];
  } catch {
    return null;
  }
}

export async function relayPushAdminAgentSheet(params: {
  agencyId: string;
  agentId: string;
  agentName: string;
  date: string;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  entries1PM: TicketEntryRow[];
  entries6PM: TicketEntryRow[];
  entries8PM: TicketEntryRow[];
  changedSessions?: SessionId[];
}): Promise<boolean> {
  if (typeof window === 'undefined' || navigator.onLine === false) return false;
  try {
    await fetchRelayJson('/api/relay/admin/agent-sheet', {
      method: 'POST',
      body: params,
      timeoutMs: 8000,
    });
    return true;
  } catch {
    return false;
  }
}

export async function relayToggleAgentEditUnlocked(params: {
  agencyId: string;
  agentId: string;
  unlocked: boolean;
}): Promise<CloudAgentDoc | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const res = await fetchRelayJson<{ ok: boolean; agent?: CloudAgentDoc }>(
      '/api/relay/admin/agent-unlock',
      {
        method: 'POST',
        body: params,
        timeoutMs: 6000,
      }
    );
    return res.ok && res.agent ? res.agent : null;
  } catch {
    return null;
  }
}

export async function relayBootstrapAgent(params: {
  agencyId: string;
  agentId?: string;
  accessKey?: string;
}): Promise<{
  agency: CloudAgencyDoc;
  agent: CloudAgentDoc;
  sheet: CloudAgentSheetDoc | null;
} | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const res = await fetchRelayJson<{
      ok: boolean;
      agency: RelayAgencyWire;
      agent: CloudAgentDoc;
      sheet: RelayAgentSheetWire | null;
    }>('/api/relay/agent/bootstrap', {
      method: 'POST',
      body: params,
      timeoutMs: 9000,
    });
    if (!res.ok || !res.agent) return null;
    return {
      agency: relayAgencyToCloudAgency(res.agency),
      agent: res.agent,
      sheet: res.sheet ? relaySheetToCloudAgentSheet(res.sheet) : null,
    };
  } catch {
    return null;
  }
}

export async function relayPushAgentSheet(
  params: {
    agencyId: string;
    agentId: string;
    accessKey?: string;
    date: string;
    entries1PM: TicketEntryRow[];
    entries6PM: TicketEntryRow[];
    entries8PM: TicketEntryRow[];
    changedSessions?: SessionId[];
  },
  keepalive = false
): Promise<{
  ok: boolean;
  updatedAtMs?: number;
  staleDate?: string;
  paused?: boolean;
  slotClosed?: boolean;
}> {
  if (typeof window === 'undefined' || navigator.onLine === false) {
    return { ok: false };
  }
  try {
    const res = await fetchRelayJson<{ ok: boolean; updatedAtMs?: number }>(
      '/api/relay/agent/sheet',
      {
        method: 'POST',
        body: params,
        timeoutMs: 8000,
        keepalive,
      }
    );
    return { ok: Boolean(res.ok), updatedAtMs: res.updatedAtMs };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const payload =
      err && typeof err === 'object' && 'payload' in err
        ? ((err as { payload?: Record<string, unknown> }).payload || {})
        : {};
    if (msg === 'AGENT_PAUSED') {
      return { ok: false, paused: true };
    }
    if (msg === 'SLOT_CLOSED') {
      return { ok: false, slotClosed: true };
    }
    if (msg === 'STALE_DATE' && typeof payload.agencyDate === 'string') {
      return { ok: false, staleDate: payload.agencyDate };
    }
    return { ok: false };
  }
}

export async function relayReportQuotaUsage(
  report: {
    agencyId: string;
    ownerUid: string;
    role: 'admin' | 'master' | 'client' | 'agent';
    partyId: string;
    label: string;
    quotaDatePst: string;
    readUnits: number;
    readOps: number;
    writeUnits: number;
    writeOps: number;
    readsBySource: Partial<Record<FirestoreReadSource, number>>;
    bySource: Partial<Record<FirestoreWriteSource, number>>;
    quotaExhausted?: boolean;
    quotaExhaustedReason?: 'read' | 'write' | 'unknown';
  },
  keepalive = false
): Promise<boolean> {
  if (typeof window === 'undefined' || navigator.onLine === false) return false;
  const token = await getFreshIdToken();
  if (!token) return false;
  try {
    const controller = keepalive ? null : new AbortController();
    const timer = controller ? window.setTimeout(() => controller.abort(), 6000) : null;
    try {
      const resp = await fetch('/api/relay/quota/report', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(report),
        keepalive,
        ...(controller ? { signal: controller.signal } : {}),
      });
      return resp.ok;
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function relayFetchQuotaSummary(
  agencyId: string,
  quotaDatePst?: string
): Promise<CloudQuotaUsageReport[] | null> {
  if (typeof window === 'undefined' || navigator.onLine === false) return null;
  try {
    const qs = new URLSearchParams({ agencyId });
    if (quotaDatePst) qs.set('quotaDatePst', quotaDatePst);
    const res = await fetchRelayJson<{ ok: boolean; reports?: RelayQuotaReportWire[] }>(
      `/api/relay/quota/summary?${qs.toString()}`,
      { method: 'GET', timeoutMs: 8000 }
    );
    return Array.isArray(res.reports) ? res.reports.map(relayQuotaToCloudQuota) : [];
  } catch {
    return null;
  }
}

function getRelayWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/relay/ws`;
}

/**
 * Header-authenticated SSE fallback via fetch() ReadableStream (zero tokens in URLs).
 */
function startFetchSseStream(params: {
  url: string;
  extraHeaders?: Record<string, string>;
  onMessage: (msg: Record<string, unknown>) => void;
  onOpen?: () => void;
  onClose?: () => void;
}): () => void {
  let disposed = false;
  let activeController: AbortController | null = null;

  const run = async () => {
    const token = await getFreshIdToken();
    if (disposed || !token) {
      params.onClose?.();
      return;
    }
    const controller = new AbortController();
    activeController = controller;
    try {
      const resp = await fetch(params.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
          ...(params.extraHeaders || {}),
        },
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        params.onClose?.();
        return;
      }
      params.onOpen?.();
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!disposed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const line = frame
            .split('\n')
            .find((l) => l.startsWith('data:'));
          if (!line) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
            params.onMessage(parsed);
          } catch {
            // Ignore malformed SSE frame
          }
        }
      }
    } catch {
      // Stream ended or aborted
    } finally {
      if (!disposed) {
        params.onClose?.();
      }
    }
  };

  void run();

  return () => {
    disposed = true;
    activeController?.abort();
  };
}

/**
 * Real-time WebSocket (+ automatic SSE fallback) stream for Main Admin to receive
 * Share Admin 1PM/6PM/8PM entries instantaneously — even when Firestore quota is 0!
 */
export function connectAdminLiveRelay(params: {
  agencyId: string;
  onSheets: (sheets: CloudAgentSheetDoc[]) => void;
  onSheetUpdate: (sheet: CloudAgentSheetDoc) => void;
  onPartySheets?: (sheets: CloudPartySheetDoc[]) => void;
  onPartySheetUpdate?: (sheet: CloudPartySheetDoc) => void;
  onPartyBalances?: (balances: RelayPartyBalanceWire[]) => void;
  onPartyBalanceUpdate?: (balance: RelayPartyBalanceWire) => void;
  onQuotaReports?: (reports: CloudQuotaUsageReport[]) => void;
  onQuotaUpdate?: (report: CloudQuotaUsageReport) => void;
  onConnectedChange?: (connected: boolean) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};
  let disposed = false;
  let ws: WebSocket | null = null;
  let stopSse: (() => void) | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let wsFailures = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const handleMessage = (msg: Record<string, unknown>) => {
    if (disposed) return;
    if (msg.type === 'relay:init') {
      if (Array.isArray(msg.sheets)) {
        const sheets = (msg.sheets as RelayAgentSheetWire[]).map(relaySheetToCloudAgentSheet);
        params.onSheets(sheets);
      }
      if (Array.isArray(msg.partySheets)) {
        const pSheets = (msg.partySheets as RelayPartySheetWire[]).map(
          relayPartySheetToCloudPartySheet
        );
        params.onPartySheets?.(pSheets);
      }
      if (Array.isArray(msg.partyBalances)) {
        params.onPartyBalances?.(msg.partyBalances as RelayPartyBalanceWire[]);
      }
      if (Array.isArray(msg.quotaReports)) {
        const reports = (msg.quotaReports as RelayQuotaReportWire[]).map(relayQuotaToCloudQuota);
        params.onQuotaReports?.(reports);
      }
    } else if (msg.type === 'relay:agent-sheet' && msg.sheet && typeof msg.sheet === 'object') {
      params.onSheetUpdate(relaySheetToCloudAgentSheet(msg.sheet as RelayAgentSheetWire));
    } else if (msg.type === 'relay:party-sheet' && msg.sheet && typeof msg.sheet === 'object') {
      params.onPartySheetUpdate?.(relayPartySheetToCloudPartySheet(msg.sheet as RelayPartySheetWire));
    } else if (msg.type === 'relay:party-balance' && msg.balance && typeof msg.balance === 'object') {
      params.onPartyBalanceUpdate?.(msg.balance as RelayPartyBalanceWire);
    } else if (msg.type === 'relay:quota-update' && msg.report && typeof msg.report === 'object') {
      params.onQuotaUpdate?.(relayQuotaToCloudQuota(msg.report as RelayQuotaReportWire));
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    params.onConnectedChange?.(false);
    clearTimers();
    const delayMs = Math.min(12000, 1500 + wsFailures * 1500);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  };

  const connectViaSse = () => {
    if (disposed) return;
    stopSse?.();
    stopSse = startFetchSseStream({
      url: `/api/relay/admin/stream?agencyId=${encodeURIComponent(params.agencyId)}`,
      onOpen: () => {
        wsFailures = 0;
        params.onConnectedChange?.(true);
      },
      onMessage: handleMessage,
      onClose: () => {
        stopSse = null;
        scheduleReconnect();
      },
    });
  };

  const connect = async () => {
    if (disposed) return;
    if (navigator.onLine === false) {
      scheduleReconnect();
      return;
    }
    const token = await getFreshIdToken();
    if (disposed || !token) {
      scheduleReconnect();
      return;
    }

    // Prefer WebSocket; if WS repeatedly fails behind a mobile proxy, switch cleanly to SSE
    if (wsFailures >= 2 || typeof WebSocket === 'undefined') {
      connectViaSse();
      return;
    }

    try {
      const socket = new WebSocket(getRelayWsUrl());
      ws = socket;
      let opened = false;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        opened = true;
        wsFailures = 0;
        socket.send(
          JSON.stringify({
            type: 'auth',
            role: 'admin',
            agencyId: params.agencyId,
            idToken: token,
          })
        );
        params.onConnectedChange?.(true);
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      socket.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
          handleMessage(parsed);
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onerror = () => {
        if (!opened) wsFailures += 1;
      };

      socket.onclose = () => {
        if (!opened) wsFailures += 1;
        if (ws === socket) ws = null;
        clearTimers();
        scheduleReconnect();
      };
    } catch {
      wsFailures += 1;
      connectViaSse();
    }
  };

  const handleOnline = () => {
    if (!ws && !stopSse) {
      wsFailures = 0;
      clearTimers();
      void connect();
    }
  };
  window.addEventListener('online', handleOnline);
  void connect();

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    clearTimers();
    stopSse?.();
    stopSse = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      ws = null;
    }
  };
}

/**
 * Real-time WebSocket (+ automatic SSE fallback) stream for Share Admin to stay synced
 * with Main Admin edits, deletes, and billing date changes — even when Firestore quota is 0!
 */
export function connectAgentLiveRelay(params: {
  agencyId: string;
  agentId: string;
  accessKey?: string;
  onAgency: (agency: CloudAgencyDoc) => void;
  onAgent: (agent: CloudAgentDoc) => void;
  onSheet: (sheet: CloudAgentSheetDoc | null) => void;
  onPaused?: (reason: string) => void;
  onConnectedChange?: (connected: boolean) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};
  let disposed = false;
  let ws: WebSocket | null = null;
  let stopSse: (() => void) | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let wsFailures = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const handleMessage = (msg: Record<string, unknown>) => {
    if (disposed) return;
    if (msg.type === 'relay:init') {
      if (msg.agency && typeof msg.agency === 'object') {
        params.onAgency(relayAgencyToCloudAgency(msg.agency as RelayAgencyWire));
      }
      if (msg.agent && typeof msg.agent === 'object') {
        params.onAgent(msg.agent as CloudAgentDoc);
      }
      if (msg.sheet && typeof msg.sheet === 'object') {
        params.onSheet(relaySheetToCloudAgentSheet(msg.sheet as RelayAgentSheetWire));
      }
    } else if (msg.type === 'relay:agency-meta' && msg.agency && typeof msg.agency === 'object') {
      params.onAgency(relayAgencyToCloudAgency(msg.agency as RelayAgencyWire));
    } else if (msg.type === 'relay:agent-meta' && msg.agent && typeof msg.agent === 'object') {
      params.onAgent(msg.agent as CloudAgentDoc);
    } else if (msg.type === 'relay:agent-sheet' && msg.sheet && typeof msg.sheet === 'object') {
      params.onSheet(relaySheetToCloudAgentSheet(msg.sheet as RelayAgentSheetWire));
    } else if (msg.type === 'relay:agent-paused') {
      params.onPaused?.(
        typeof msg.reason === 'string' && msg.reason
          ? msg.reason
          : 'Admin ne aapka Share Admin link pause kar diya hai.'
      );
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    params.onConnectedChange?.(false);
    clearTimers();
    const delayMs = Math.min(12000, 1500 + wsFailures * 1500);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  };

  const connectViaSse = () => {
    if (disposed) return;
    stopSse?.();
    stopSse = startFetchSseStream({
      url: `/api/relay/agent/stream?agencyId=${encodeURIComponent(params.agencyId)}`,
      extraHeaders: {
        'X-Relay-Agent-Id': params.agentId,
        ...(params.accessKey ? { 'X-Relay-Access-Key': params.accessKey } : {}),
      },
      onOpen: () => {
        wsFailures = 0;
        params.onConnectedChange?.(true);
      },
      onMessage: handleMessage,
      onClose: () => {
        stopSse = null;
        scheduleReconnect();
      },
    });
  };

  const connect = async () => {
    if (disposed) return;
    if (navigator.onLine === false) {
      scheduleReconnect();
      return;
    }
    const token = await getFreshIdToken();
    if (disposed || !token) {
      scheduleReconnect();
      return;
    }

    if (wsFailures >= 2 || typeof WebSocket === 'undefined') {
      connectViaSse();
      return;
    }

    try {
      const socket = new WebSocket(getRelayWsUrl());
      ws = socket;
      let opened = false;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        opened = true;
        wsFailures = 0;
        socket.send(
          JSON.stringify({
            type: 'auth',
            role: 'agent',
            agencyId: params.agencyId,
            agentId: params.agentId,
            accessKey: params.accessKey || '',
            idToken: token,
          })
        );
        params.onConnectedChange?.(true);
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      socket.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
          handleMessage(parsed);
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onerror = () => {
        if (!opened) wsFailures += 1;
      };

      socket.onclose = () => {
        if (!opened) wsFailures += 1;
        if (ws === socket) ws = null;
        clearTimers();
        scheduleReconnect();
      };
    } catch {
      wsFailures += 1;
      connectViaSse();
    }
  };

  const handleOnline = () => {
    if (!ws && !stopSse) {
      wsFailures = 0;
      clearTimers();
      void connect();
    }
  };
  window.addEventListener('online', handleOnline);
  void connect();

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    clearTimers();
    stopSse?.();
    stopSse = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      ws = null;
    }
  };
}

/**
 * Real-time WebSocket (+ automatic SSE fallback) stream for Seller / Master to stay synced
 * with Main Admin edits & Sub-Seller live chain entries in < 1 second at 0 Firestore Reads/Writes!
 */
export function connectPartyLiveRelay(params: {
  agencyId: string;
  partyId: string;
  accessKey?: string;
  onSheet: (sheet: CloudPartySheetDoc | null) => void;
  onSubSheetUpdate?: (sheet: CloudPartySheetDoc) => void;
  onSubSheetsInit?: (sheets: CloudPartySheetDoc[]) => void;
  onPartyBalance?: (balance: RelayPartyBalanceWire) => void;
  onPaused?: (reason: string) => void;
  onConnectedChange?: (connected: boolean) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};
  let disposed = false;
  let ws: WebSocket | null = null;
  let stopSse: (() => void) | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let wsFailures = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const handleMessage = (msg: Record<string, unknown>) => {
    if (disposed) return;
    if (msg.type === 'relay:init') {
      if (msg.sheet && typeof msg.sheet === 'object') {
        params.onSheet(relayPartySheetToCloudPartySheet(msg.sheet as RelayPartySheetWire));
      }
      if (Array.isArray(msg.subSheets) && msg.subSheets.length > 0) {
        params.onSubSheetsInit?.(
          (msg.subSheets as RelayPartySheetWire[]).map(relayPartySheetToCloudPartySheet)
        );
      }
      if (msg.partyBalance && typeof msg.partyBalance === 'object') {
        params.onPartyBalance?.(msg.partyBalance as RelayPartyBalanceWire);
      }
    } else if (msg.type === 'relay:party-sheet' && msg.sheet && typeof msg.sheet === 'object') {
      params.onSheet(relayPartySheetToCloudPartySheet(msg.sheet as RelayPartySheetWire));
    } else if (msg.type === 'relay:sub-party-sheet' && msg.sheet && typeof msg.sheet === 'object') {
      params.onSubSheetUpdate?.(relayPartySheetToCloudPartySheet(msg.sheet as RelayPartySheetWire));
    } else if (msg.type === 'relay:party-balance' && msg.balance && typeof msg.balance === 'object') {
      params.onPartyBalance?.(msg.balance as RelayPartyBalanceWire);
    } else if (msg.type === 'relay:party-paused') {
      params.onPaused?.(
        typeof msg.reason === 'string' && msg.reason
          ? msg.reason
          : 'Admin ne aapka Seller ID pause kar diya hai.'
      );
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    params.onConnectedChange?.(false);
    clearTimers();
    const delayMs = Math.min(12000, 1500 + wsFailures * 1500);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  };

  const connectViaSse = () => {
    if (disposed) return;
    stopSse?.();
    stopSse = startFetchSseStream({
      url: `/api/relay/party/stream?agencyId=${encodeURIComponent(params.agencyId)}`,
      extraHeaders: {
        'X-Relay-Party-Id': params.partyId,
        ...(params.accessKey ? { 'X-Relay-Access-Key': params.accessKey } : {}),
      },
      onOpen: () => {
        wsFailures = 0;
        params.onConnectedChange?.(true);
      },
      onMessage: handleMessage,
      onClose: () => {
        stopSse = null;
        scheduleReconnect();
      },
    });
  };

  const connect = async () => {
    if (disposed) return;
    if (navigator.onLine === false) {
      scheduleReconnect();
      return;
    }
    const token = await getFreshIdToken();
    if (disposed || !token) {
      scheduleReconnect();
      return;
    }

    if (wsFailures >= 2 || typeof WebSocket === 'undefined') {
      connectViaSse();
      return;
    }

    try {
      const socket = new WebSocket(getRelayWsUrl());
      ws = socket;
      let opened = false;

      socket.onopen = () => {
        if (disposed) {
          socket.close();
          return;
        }
        opened = true;
        wsFailures = 0;
        socket.send(
          JSON.stringify({
            type: 'auth',
            role: 'party',
            agencyId: params.agencyId,
            partyId: params.partyId,
            accessKey: params.accessKey || '',
            idToken: token,
          })
        );
        params.onConnectedChange?.(true);
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      socket.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
          handleMessage(parsed);
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onerror = () => {
        if (!opened) wsFailures += 1;
      };

      socket.onclose = () => {
        if (!opened) wsFailures += 1;
        if (ws === socket) ws = null;
        clearTimers();
        scheduleReconnect();
      };
    } catch {
      wsFailures += 1;
      connectViaSse();
    }
  };

  const handleOnline = () => {
    if (!ws && !stopSse) {
      wsFailures = 0;
      clearTimers();
      void connect();
    }
  };
  window.addEventListener('online', handleOnline);
  void connect();

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    clearTimers();
    stopSse?.();
    stopSse = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
      ws = null;
    }
  };
}
