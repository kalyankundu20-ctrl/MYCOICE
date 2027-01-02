import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const BOOTSTRAP_ADMIN_EMAIL = 'kalyankundu20@gmail.com';
const DEFAULT_AGENCY_ID = 'kk-main';
const MAX_ROWS_PER_SESSION = 3000;
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface FirebaseConfigFile {
  projectId?: string;
}

function loadFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseConfigFile;
    if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return parsed.projectId.trim();
    }
  } catch {
    // Fallback below
  }
  return process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0690575028';
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();

// ---------------------------------------------------------------------------
// Verified Firebase ID Token Authentication (Zero IAM / Zero Firestore Reads)
// ---------------------------------------------------------------------------
interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
}

let cachedCerts: Record<string, string> = {};
let cachedCertsExpiresAt = 0;

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCertsExpiresAt > now && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public certificates (${resp.status})`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
  cachedCerts = certs;
  cachedCertsExpiresAt = now + maxAgeSec * 1000;
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseToken | null> {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 8192) return null;
  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return null;
    }

    let certs = await fetchGooglePublicCerts(false);
    let cert = certs[header.kid];
    if (!cert) {
      certs = await fetchGooglePublicCerts(true);
      cert = certs[header.kid];
    }
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const signature = decodeBase64Url(parts[2]);
    if (!verifier.verify(cert, signature)) {
      return null;
    }

    const payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const expectedIss = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
    if (payload.aud !== FIREBASE_PROJECT_ID) return null;
    if (payload.iss !== expectedIss) return null;
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function safeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ---------------------------------------------------------------------------
// Strict Input Sanitizers
// ---------------------------------------------------------------------------
type SessionId = '1PM' | '6PM' | '8PM';

interface RelayTicketRow {
  id: string;
  name: string;
  item: string;
  start: string;
  end: string;
  qtyOverride: string;
  rangeOverride: string;
}

interface RelayAgencyMeta {
  agencyId: string;
  name: string;
  ownerUid: string;
  adminUids: string[];
  date: string;
  sellerNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  sellerLimitThreshold: number;
  excludedPrizeNames: string[];
  theme: string;
  updatedAtMs: number;
}

interface RelayAgentRecord {
  agencyId: string;
  agentId: string;
  name: string;
  ownerUid: string;
  adminUids: string[];
  active: boolean;
  accessKey: string;
  assignedUid: string;
  assignedUids?: string[];
  editUnlockedAfterCutoff?: boolean;
  updatedAtMs: number;
}

interface RelayAgentSheet {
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
  entries1PM: RelayTicketRow[];
  entries6PM: RelayTicketRow[];
  entries8PM: RelayTicketRow[];
  updatedByUid: string;
  updatedAtMs: number;
}

interface RelayQuotaReport {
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
  readsBySource: Record<string, number>;
  bySource: Record<string, number>;
  quotaExhausted?: boolean;
  quotaExhaustedReason?: 'read' | 'write' | 'unknown';
  updatedAtMs: number;
}

interface RelayPartyRecord {
  agencyId: string;
  partyId: string;
  name: string;
  role: 'master' | 'client';
  ownerUid: string;
  adminUids: string[];
  parentMasterId: string;
  parentMasterUid: string;
  ancestorMasterIds: string[];
  ancestorMasterUids: string[];
  active: boolean;
  accessKey: string;
  assignedUid: string;
  assignedUids?: string[];
  rate?: number;
  due?: number;
  joma?: number;
  balanceUpdatedAtMs?: number;
  updatedAtMs: number;
}

interface RelayPartySheet {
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
  entries1PM: RelayTicketRow[];
  entries6PM: RelayTicketRow[];
  entries8PM: RelayTicketRow[];
  updatedByUid: string;
  updatedAtMs: number;
}

interface RelayAgencyBucket {
  agency: RelayAgencyMeta;
  agents: Record<string, RelayAgentRecord>;
  sheets: Record<string, RelayAgentSheet>;
  parties: Record<string, RelayPartyRecord>;
  partySheets: Record<string, RelayPartySheet>;
  quotaReports: Record<string, RelayQuotaReport>;
}

interface RelayPersistedStore {
  version: number;
  agencies: Record<string, RelayAgencyBucket>;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeId(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return VALID_ID_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeDate(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return VALID_ISO_DATE_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeString(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.trim().slice(0, maxLen);
}

function sanitizeMoney(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(-1e9, Math.min(1e9, n));
  return Math.round(clamped * 100) / 100;
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen = 60): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, maxLen);
    if (cleaned) out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeRows(raw: unknown): RelayTicketRow[] {
  if (!Array.isArray(raw)) return [];
  const out: RelayTicketRow[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_ROWS_PER_SESSION; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const name = sanitizeString(r.name, 60);
    const itemCode = sanitizeString(r.item, 24);
    const start = sanitizeString(r.start, 24);
    const end = sanitizeString(r.end, 24);
    const qtyOverride = sanitizeString(r.qtyOverride, 24);
    const rangeOverride = sanitizeString(r.rangeOverride, 24);
    if (!name && !itemCode && !start && !end && !qtyOverride && !rangeOverride) continue;
    const id = sanitizeString(r.id, 96) || `r-${i}-${Date.now().toString(36)}`;
    out.push({ id, name, item: itemCode, start, end, qtyOverride, rangeOverride });
  }
  return out;
}

function sanitizeChangedSessions(raw: unknown): SessionId[] {
  if (!Array.isArray(raw) || raw.length === 0) return ['1PM', '6PM', '8PM'];
  const valid = raw.filter((s): s is SessionId => s === '1PM' || s === '6PM' || s === '8PM');
  return valid.length > 0 ? valid : ['1PM', '6PM', '8PM'];
}

const RELAY_CUTOFF_MINUTES: Record<'party' | 'agent', Record<SessionId, number>> = {
  party: {
    '1PM': 12 * 60 + 55, // 12:55 PM IST (775)
    '6PM': 17 * 60 + 55, // 5:55 PM IST  (1075)
    '8PM': 19 * 60 + 55, // 7:55 PM IST  (1195)
  },
  agent: {
    '1PM': 13 * 60, // 1:00 PM IST (780)
    '6PM': 18 * 60, // 6:00 PM IST (1080)
    '8PM': 20 * 60, // 8:00 PM IST (1200)
  },
};

function isRelaySessionOpenIST(
  billingDate: string,
  sessionId: SessionId,
  role: 'party' | 'agent',
  nowMs = Date.now()
): boolean {
  const ist = new Date(nowMs + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const todayIst = `${y}-${m}-${d}`;
  if (billingDate && /^\d{4}-\d{2}-\d{2}$/.test(billingDate)) {
    if (billingDate > todayIst) return true;
    if (billingDate < todayIst) return false;
  }
  const istMinutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return istMinutes < RELAY_CUTOFF_MINUTES[role][sessionId];
}

export function isSellerRenameOnlyRows(
  prevRows: RelayTicketRow[],
  nextRows: RelayTicketRow[]
): boolean {
  if (prevRows.length === 0 || nextRows.length !== prevRows.length) return false;
  for (let i = 0; i < prevRows.length; i++) {
    const p = prevRows[i];
    const n = nextRows[i];
    if (
      n.id !== p.id ||
      n.item !== p.item ||
      n.start !== p.start ||
      n.end !== p.end ||
      n.qtyOverride !== p.qtyOverride ||
      n.rangeOverride !== p.rangeOverride
    ) {
      return false;
    }
  }
  return true;
}

const ALLOWED_READ_SOURCES = new Set([
  'sheets',
  'agentSheets',
  'agentSync',
  'archives',
  'vault',
  'agency',
  'other',
]);

const ALLOWED_WRITE_SOURCES = new Set([
  'sheets',
  'agentSheets',
  'agentSync',
  'archives',
  'backup',
  'agency',
  'config',
  'presence',
  'other',
]);

function clampQuotaCounter(raw: unknown): number {
  const n = Math.round(Number(raw) || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(500000, n);
}

function sanitizeSourceCounterMap(
  raw: unknown,
  allowedKeys: Set<string>
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowedKeys.has(k)) continue;
    const val = clampQuotaCounter(v);
    if (val > 0) out[k] = val;
  }
  return out;
}

function mergeMonotonicSourceMap(
  prev: Record<string, number> | undefined,
  next: Record<string, number>
): Record<string, number> {
  const merged: Record<string, number> = {};
  if (prev) {
    for (const [k, v] of Object.entries(prev)) {
      if (v > 0) merged[k] = v;
    }
  }
  for (const [k, v] of Object.entries(next)) {
    if (v > 0) merged[k] = Math.max(merged[k] || 0, v);
  }
  return merged;
}

function getLatestQuotaReportsForBucket(
  bucket: RelayAgencyBucket,
  quotaDatePstFilter = ''
): RelayQuotaReport[] {
  const all = Object.values(bucket.quotaReports || {});
  if (all.length === 0) return [];
  if (quotaDatePstFilter) {
    return all.filter((r) => r.quotaDatePst === quotaDatePstFilter);
  }
  let latestDate = '';
  for (const r of all) {
    if (r.quotaDatePst && r.quotaDatePst > latestDate) {
      latestDate = r.quotaDatePst;
    }
  }
  return latestDate ? all.filter((r) => r.quotaDatePst === latestDate) : all;
}

// ---------------------------------------------------------------------------
// File-Backed Authoritative Relay Store (strict path confinement)
// ---------------------------------------------------------------------------
const RELAY_DATA_DIR = path.resolve(process.cwd(), '.relay-data');
const RELAY_DATA_FILE = path.resolve(RELAY_DATA_DIR, 'kk-live-relay.json');

function loadRelayStore(): RelayPersistedStore {
  try {
    if (!RELAY_DATA_FILE.startsWith(RELAY_DATA_DIR + path.sep)) {
      return { version: 1, agencies: {} };
    }
    if (!fs.existsSync(RELAY_DATA_FILE)) {
      return { version: 1, agencies: {} };
    }
    const raw = fs.readFileSync(RELAY_DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RelayPersistedStore>;
    if (parsed && typeof parsed.agencies === 'object' && parsed.agencies !== null) {
      return { version: 1, agencies: parsed.agencies };
    }
  } catch {
    // Start fresh if corrupted
  }
  return { version: 1, agencies: {} };
}

const store: RelayPersistedStore = loadRelayStore();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function flushRelayStoreToDisk(): void {
  try {
    if (!RELAY_DATA_FILE.startsWith(RELAY_DATA_DIR + path.sep)) return;
    fs.mkdirSync(RELAY_DATA_DIR, { recursive: true });
    const tmpFile = path.resolve(RELAY_DATA_DIR, `kk-live-relay.${process.pid}.tmp`);
    if (!tmpFile.startsWith(RELAY_DATA_DIR + path.sep)) return;
    fs.writeFileSync(tmpFile, JSON.stringify(store), 'utf8');
    fs.renameSync(tmpFile, RELAY_DATA_FILE);
  } catch (err) {
    console.error('[KK Relay] Failed to persist relay store:', err);
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushRelayStoreToDisk();
  }, 150);
}

function getOrCreateBucket(agencyId: string): RelayAgencyBucket {
  let bucket = store.agencies[agencyId];
  if (!bucket) {
    bucket = {
      agency: {
        agencyId,
        name: 'KK Agency',
        ownerUid: '',
        adminUids: [],
        date: '',
        sellerNames: [],
        itemOptions: ['M5', 'M10', 'M15', 'M20', 'D5', 'D10', 'D15', 'D20', 'E5', 'E10', 'E15', 'E20'],
        limitThreshold: 10,
        sellerLimitThreshold: 20,
        excludedPrizeNames: [],
        theme: 'ocean',
        updatedAtMs: 0,
      },
      agents: {},
      sheets: {},
      parties: {},
      partySheets: {},
      quotaReports: {},
    };
    store.agencies[agencyId] = bucket;
  } else {
    if (!bucket.parties || typeof bucket.parties !== 'object') {
      bucket.parties = {};
    }
    if (!bucket.partySheets || typeof bucket.partySheets !== 'object') {
      bucket.partySheets = {};
    }
    if (!bucket.quotaReports || typeof bucket.quotaReports !== 'object') {
      bucket.quotaReports = {};
    }
  }
  return bucket;
}

function isAuthorizedAdmin(user: VerifiedFirebaseToken, bucket: RelayAgencyBucket): boolean {
  if (user.emailVerified && user.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL) {
    return true;
  }
  if (user.emailVerified && bucket.agency.ownerUid && user.uid === bucket.agency.ownerUid) {
    return true;
  }
  if (user.emailVerified && bucket.agency.adminUids.includes(user.uid)) {
    return true;
  }
  return false;
}

function authorizeShareAdmin(
  user: VerifiedFirebaseToken,
  bucket: RelayAgencyBucket,
  agentIdInput: string,
  accessKeyInput: string
): { ok: true; agent: RelayAgentRecord } | { ok: false; status: number; error: string } {
  let matched: RelayAgentRecord | null = null;
  if (agentIdInput && bucket.agents[agentIdInput]) {
    matched = bucket.agents[agentIdInput];
  } else if (accessKeyInput) {
    for (const candidate of Object.values(bucket.agents)) {
      if (candidate.accessKey && safeEqualStrings(candidate.accessKey, accessKeyInput)) {
        matched = candidate;
        break;
      }
    }
  } else {
    for (const candidate of Object.values(bucket.agents)) {
      if (
        (candidate.assignedUid && candidate.assignedUid === user.uid) ||
        (Array.isArray(candidate.assignedUids) && candidate.assignedUids.includes(user.uid))
      ) {
        matched = candidate;
        break;
      }
    }
  }

  if (!matched) {
    return { ok: false, status: 404, error: 'AGENT_NOT_REGISTERED' };
  }
  if (!matched.active) {
    return { ok: false, status: 403, error: 'AGENT_PAUSED' };
  }

  const existingUids = Array.isArray(matched.assignedUids) ? matched.assignedUids : [];
  const uidMatches = Boolean(
    (matched.assignedUid && matched.assignedUid === user.uid) ||
    existingUids.includes(user.uid)
  );
  const keyMatches = Boolean(accessKeyInput && matched.accessKey && safeEqualStrings(matched.accessKey, accessKeyInput));
  const adminMatches = isAuthorizedAdmin(user, bucket);

  if (!uidMatches && !keyMatches && !adminMatches) {
    return { ok: false, status: 403, error: 'UNAUTHORIZED_AGENT' };
  }

  // Bind verified Firebase uid when authenticated with a valid accessKey without evicting other active phones
  if (keyMatches && !adminMatches) {
    let changed = false;
    if (matched.assignedUid !== user.uid) {
      matched.assignedUid = user.uid;
      changed = true;
    }
    if (!existingUids.includes(user.uid)) {
      matched.assignedUids = [...existingUids.slice(-19), user.uid];
      changed = true;
    }
    if (changed) {
      matched.updatedAtMs = Date.now();
      schedulePersist();
    }
  }

  return { ok: true, agent: matched };
}

function buildPublicAgentDoc(agent: RelayAgentRecord) {
  return {
    agencyId: agent.agencyId,
    agentId: agent.agentId,
    name: agent.name,
    ownerUid: agent.ownerUid,
    adminUids: agent.adminUids,
    active: agent.active,
    accessKey: agent.accessKey,
    assignedUid: agent.assignedUid,
    editUnlockedAfterCutoff: Boolean(agent.editUnlockedAfterCutoff),
  };
}

function authorizeParty(
  user: VerifiedFirebaseToken,
  bucket: RelayAgencyBucket,
  partyIdInput: string,
  accessKeyInput: string
): { ok: true; party: RelayPartyRecord } | { ok: false; status: number; error: string } {
  let matched: RelayPartyRecord | null = null;
  if (partyIdInput && bucket.parties[partyIdInput]) {
    matched = bucket.parties[partyIdInput];
  } else if (accessKeyInput) {
    for (const candidate of Object.values(bucket.parties)) {
      if (candidate.accessKey && safeEqualStrings(candidate.accessKey, accessKeyInput)) {
        matched = candidate;
        break;
      }
    }
  } else {
    for (const candidate of Object.values(bucket.parties)) {
      if (
        (candidate.assignedUid && candidate.assignedUid === user.uid) ||
        (Array.isArray(candidate.assignedUids) && candidate.assignedUids.includes(user.uid))
      ) {
        matched = candidate;
        break;
      }
    }
  }

  if (!matched) {
    return { ok: false, status: 404, error: 'PARTY_NOT_REGISTERED' };
  }
  if (!matched.active) {
    return { ok: false, status: 403, error: 'PARTY_PAUSED' };
  }

  const existingUids = Array.isArray(matched.assignedUids) ? matched.assignedUids : [];
  const uidMatches = Boolean(
    (matched.assignedUid && matched.assignedUid === user.uid) ||
    existingUids.includes(user.uid)
  );
  const keyMatches = Boolean(accessKeyInput && matched.accessKey && safeEqualStrings(matched.accessKey, accessKeyInput));
  const adminMatches = isAuthorizedAdmin(user, bucket);

  if (!uidMatches && !keyMatches && !adminMatches) {
    return { ok: false, status: 403, error: 'UNAUTHORIZED_PARTY' };
  }

  if (keyMatches && !adminMatches) {
    let changed = false;
    if (matched.assignedUid !== user.uid) {
      matched.assignedUid = user.uid;
      changed = true;
    }
    if (!existingUids.includes(user.uid)) {
      matched.assignedUids = [...existingUids.slice(-19), user.uid];
      changed = true;
    }
    if (changed) {
      matched.updatedAtMs = Date.now();
      schedulePersist();
    }
  }

  return { ok: true, party: matched };
}

function getSubPartySheetsForMaster(bucket: RelayAgencyBucket, masterPartyId: string): RelayPartySheet[] {
  if (!masterPartyId) return [];
  return Object.values(bucket.partySheets).filter(
    (s) =>
      s.partyId !== masterPartyId &&
      (s.parentMasterId === masterPartyId ||
        (Array.isArray(s.ancestorMasterIds) && s.ancestorMasterIds.includes(masterPartyId)))
  );
}

interface RelayPartyBalancePayload {
  agencyId: string;
  partyId: string;
  name: string;
  rate?: number;
  due?: number;
  joma?: number;
  updatedAtMs: number;
}

function buildPartyBalancePayload(p: RelayPartyRecord): RelayPartyBalancePayload | null {
  if (
    typeof p.rate !== 'number' &&
    typeof p.due !== 'number' &&
    typeof p.joma !== 'number'
  ) {
    return null;
  }
  return {
    agencyId: p.agencyId,
    partyId: p.partyId,
    name: p.name,
    ...(typeof p.rate === 'number' ? { rate: p.rate } : {}),
    ...(typeof p.due === 'number' ? { due: p.due } : {}),
    ...(typeof p.joma === 'number' ? { joma: p.joma } : {}),
    updatedAtMs: p.balanceUpdatedAtMs || p.updatedAtMs || 0,
  };
}

function getPartyBalancesForBucket(bucket: RelayAgencyBucket): RelayPartyBalancePayload[] {
  const out: RelayPartyBalancePayload[] = [];
  for (const p of Object.values(bucket.parties || {})) {
    if (!p || p.balanceUpdatedAtMs === undefined) continue;
    const payload = buildPartyBalancePayload(p);
    if (payload) out.push(payload);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Real-Time Subscribers (WebSocket + SSE Broadcast Hub)
// ---------------------------------------------------------------------------
interface RelaySubscriber {
  role: 'admin' | 'agent' | 'party';
  agencyId: string;
  agentId?: string;
  partyId?: string;
  uid: string;
  send: (event: Record<string, unknown>) => void;
  close: () => void;
}

const subscribers = new Set<RelaySubscriber>();

function broadcastToAdmins(agencyId: string, event: Record<string, unknown>, excludeUid?: string): void {
  for (const sub of subscribers) {
    if (sub.role === 'admin' && sub.agencyId === agencyId) {
      if (excludeUid && sub.uid === excludeUid) continue;
      sub.send(event);
    }
  }
}

function broadcastToAgent(agencyId: string, agentId: string, event: Record<string, unknown>): void {
  for (const sub of subscribers) {
    if (sub.role === 'agent' && sub.agencyId === agencyId && sub.agentId === agentId) {
      sub.send(event);
    }
  }
}

function broadcastToAllAgents(agencyId: string, event: Record<string, unknown>): void {
  for (const sub of subscribers) {
    if (sub.role === 'agent' && sub.agencyId === agencyId) {
      sub.send(event);
    }
  }
}

function broadcastToParty(agencyId: string, partyId: string, event: Record<string, unknown>, excludeUid?: string): void {
  for (const sub of subscribers) {
    if (sub.role === 'party' && sub.agencyId === agencyId && sub.partyId === partyId) {
      if (excludeUid && sub.uid === excludeUid) continue;
      sub.send(event);
    }
  }
}

function broadcastToMasterAncestors(
  agencyId: string,
  party: { partyId: string; parentMasterId: string; ancestorMasterIds: string[] },
  event: Record<string, unknown>,
  excludeUid?: string
): void {
  const targetMasterIds = new Set<string>();
  if (party.parentMasterId) targetMasterIds.add(party.parentMasterId);
  if (Array.isArray(party.ancestorMasterIds)) {
    for (const id of party.ancestorMasterIds) {
      if (id) targetMasterIds.add(id);
    }
  }
  targetMasterIds.delete(party.partyId);
  if (targetMasterIds.size === 0) return;
  for (const sub of subscribers) {
    if (sub.role === 'party' && sub.agencyId === agencyId && sub.partyId && targetMasterIds.has(sub.partyId)) {
      if (excludeUid && sub.uid === excludeUid) continue;
      sub.send(event);
    }
  }
}

// ---------------------------------------------------------------------------
// Express App + API Routes
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use('/api/relay', express.json({ limit: '2mb' }));
app.use(
  '/api/relay',
  (err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (err) {
      res.status(400).json({ error: 'INVALID_REQUEST_BODY' });
      return;
    }
    next();
  }
);

app.get('/api/relay/health', (_req: Request, res: Response) => {
  res.json({ ok: true, ts: Date.now() });
});

// 1. Main Admin registers/syncs agency metadata + Share Admin roster to server relay
app.post('/api/relay/admin/sync-registry', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const now = Date.now();
  const nextDate = sanitizeDate(body.date, bucket.agency.date);
  const nextOwnerUid = sanitizeId(body.ownerUid, bucket.agency.ownerUid || user.uid);
  const nextAdminUids = sanitizeStringList(body.adminUids, 10, 128);
  if (nextOwnerUid && !nextAdminUids.includes(nextOwnerUid)) {
    nextAdminUids.unshift(nextOwnerUid);
  }
  const nextSellerNames = sanitizeStringList(body.sellerNames, 200, 60);
  const nextItemOptions = sanitizeStringList(body.itemOptions, 60, 24);
  const nextExcluded = sanitizeStringList(body.excludedPrizeNames, 50, 60);
  const nextLimit = Math.max(1, Math.min(1000, Math.floor(Number(body.limitThreshold) || bucket.agency.limitThreshold || 10)));
  const nextSellerLimit = Math.max(
    1,
    Math.min(1000, Math.floor(Number(body.sellerLimitThreshold) || bucket.agency.sellerLimitThreshold || 20))
  );
  const nextTheme = sanitizeString(body.theme, 32, bucket.agency.theme || 'ocean');
  const prevDate = bucket.agency.date;

  bucket.agency = {
    agencyId,
    name: sanitizeString(body.name, 60, bucket.agency.name || 'KK Agency'),
    ownerUid: nextOwnerUid,
    adminUids: nextAdminUids.length > 0 ? nextAdminUids : [user.uid],
    date: nextDate,
    sellerNames: nextSellerNames.length > 0 ? nextSellerNames : bucket.agency.sellerNames,
    itemOptions: nextItemOptions.length > 0 ? nextItemOptions : bucket.agency.itemOptions,
    limitThreshold: nextLimit,
    sellerLimitThreshold: nextSellerLimit,
    excludedPrizeNames: nextExcluded,
    theme: nextTheme,
    updatedAtMs: now,
  };

  // Sync Share Admin roster (only when provided as array)
  if (Array.isArray(body.agents)) {
    const incomingIds = new Set<string>();
    for (const rawAg of body.agents) {
      if (!rawAg || typeof rawAg !== 'object') continue;
      const a = rawAg as Record<string, unknown>;
      const agentId = sanitizeId(a.agentId, '');
      if (!agentId) continue;
      incomingIds.add(agentId);
      const prev = bucket.agents[agentId];
      const nextActive = a.active !== false;
      const nextAccessKey = sanitizeString(a.accessKey, 64, prev?.accessKey || '');
      const accessKeyChanged = Boolean(prev?.accessKey && nextAccessKey && prev.accessKey !== nextAccessKey);
      const incomingAssignedUid = sanitizeId(a.assignedUid, '');
      const nextAssignedUid = accessKeyChanged
        ? incomingAssignedUid
        : incomingAssignedUid || prev?.assignedUid || '';
      const prevUids = !accessKeyChanged && Array.isArray(prev?.assignedUids) ? prev.assignedUids : [];
      const nextAssignedUids = nextAssignedUid && !prevUids.includes(nextAssignedUid)
        ? [...prevUids.slice(-19), nextAssignedUid]
        : prevUids;
      const nextName = sanitizeString(a.name, 60, prev?.name || 'SHARE ADMIN');
      const nextEditUnlocked =
        typeof a.editUnlockedAfterCutoff === 'boolean'
          ? a.editUnlockedAfterCutoff
          : Boolean(prev?.editUnlockedAfterCutoff);
      bucket.agents[agentId] = {
        agencyId,
        agentId,
        name: nextName,
        ownerUid: nextOwnerUid,
        adminUids: bucket.agency.adminUids,
        active: nextActive,
        accessKey: nextAccessKey,
        assignedUid: nextAssignedUid,
        assignedUids: nextAssignedUids,
        editUnlockedAfterCutoff: nextEditUnlocked,
        updatedAtMs: now,
      };
      if (prev && prev.active && !nextActive) {
        broadcastToAgent(agencyId, agentId, {
          type: 'relay:agent-paused',
          reason: 'Admin ne aapka Share Admin link pause kar diya hai.',
        });
      } else if (accessKeyChanged) {
        broadcastToAgent(agencyId, agentId, {
          type: 'relay:agent-paused',
          reason: 'Admin ne naya Share Admin link banaya hai. Naye link se login karein.',
        });
      }
      // Keep sheet metadata aligned with agency metadata
      const existingSheet = bucket.sheets[agentId];
      if (existingSheet) {
        existingSheet.agentName = nextName;
        existingSheet.sellerNames = bucket.agency.sellerNames;
        existingSheet.itemOptions = bucket.agency.itemOptions;
        existingSheet.limitThreshold = bucket.agency.limitThreshold;
        if (nextDate && existingSheet.date && nextDate > existingSheet.date) {
          existingSheet.date = nextDate;
          existingSheet.entries1PM = [];
          existingSheet.entries6PM = [];
          existingSheet.entries8PM = [];
          existingSheet.updatedByUid = user.uid;
          existingSheet.updatedAtMs = now;
        }
      }
    }
    // Mark removed agents inactive if caller sent a non-empty roster
    if (incomingIds.size > 0) {
      for (const existingId of Object.keys(bucket.agents)) {
        if (!incomingIds.has(existingId)) {
          bucket.agents[existingId].active = false;
          bucket.agents[existingId].assignedUid = '';
          bucket.agents[existingId].assignedUids = [];
          broadcastToAgent(agencyId, existingId, {
            type: 'relay:agent-paused',
            reason: 'Admin ne aapka Share Admin link remove kar diya hai.',
          });
        }
      }
    }
  }

  // Sync Seller / Master party roster (only when provided as array)
  if (Array.isArray(body.parties)) {
    const incomingPartyIds = new Set<string>();
    for (const rawP of body.parties) {
      if (!rawP || typeof rawP !== 'object') continue;
      const p = rawP as Record<string, unknown>;
      const partyId = sanitizeId(p.partyId, '');
      if (!partyId) continue;
      incomingPartyIds.add(partyId);
      const prev = bucket.parties[partyId];
      const nextActive = p.active !== false;
      const nextRole: 'master' | 'client' = p.role === 'master' ? 'master' : 'client';
      const nextAccessKey = sanitizeString(p.accessKey, 64, prev?.accessKey || '');
      const accessKeyChanged = Boolean(prev?.accessKey && nextAccessKey && prev.accessKey !== nextAccessKey);
      const incomingAssignedUid = sanitizeId(p.assignedUid, '');
      const nextAssignedUid = accessKeyChanged
        ? incomingAssignedUid
        : incomingAssignedUid || prev?.assignedUid || '';
      const prevUids = !accessKeyChanged && Array.isArray(prev?.assignedUids) ? prev.assignedUids : [];
      const nextAssignedUids = nextAssignedUid && !prevUids.includes(nextAssignedUid)
        ? [...prevUids.slice(-19), nextAssignedUid]
        : prevUids;
      const nextName = sanitizeString(p.name, 60, prev?.name || 'SELLER');
      const nextParentMasterId = sanitizeId(p.parentMasterId, '');
      const nextParentMasterUid = sanitizeId(p.parentMasterUid, '');
      const nextAncestorMasterIds = sanitizeStringList(p.ancestorMasterIds, 10, 128);
      const nextAncestorMasterUids = sanitizeStringList(p.ancestorMasterUids, 10, 128);
      const nextRate =
        typeof p.rate === 'number' && Number.isFinite(p.rate)
          ? Math.max(0, sanitizeMoney(p.rate, prev?.rate ?? 0))
          : prev?.rate;
      const nextDue =
        typeof p.due === 'number' && Number.isFinite(p.due)
          ? sanitizeMoney(p.due, prev?.due ?? 0)
          : prev?.due;
      const nextJoma =
        typeof p.joma === 'number' && Number.isFinite(p.joma)
          ? sanitizeMoney(p.joma, prev?.joma ?? 0)
          : prev?.joma;
      const incomingBalTs = Number(p.balanceUpdatedAtMs) || 0;
      const prevBalTs = prev?.balanceUpdatedAtMs || 0;
      const keepPrevBalance = prevBalTs > 0 && incomingBalTs > 0 && prevBalTs > incomingBalTs;
      bucket.parties[partyId] = {
        agencyId,
        partyId,
        name: nextName,
        role: nextRole,
        ownerUid: nextOwnerUid,
        adminUids: bucket.agency.adminUids,
        parentMasterId: nextParentMasterId,
        parentMasterUid: nextParentMasterUid,
        ancestorMasterIds: nextAncestorMasterIds,
        ancestorMasterUids: nextAncestorMasterUids,
        active: nextActive,
        accessKey: nextAccessKey,
        assignedUid: nextAssignedUid,
        assignedUids: nextAssignedUids,
        ...(keepPrevBalance
          ? {
              ...(typeof prev?.rate === 'number' ? { rate: prev.rate } : {}),
              ...(typeof prev?.due === 'number' ? { due: prev.due } : {}),
              ...(typeof prev?.joma === 'number' ? { joma: prev.joma } : {}),
              balanceUpdatedAtMs: prevBalTs,
            }
          : {
              ...(typeof nextRate === 'number' ? { rate: nextRate } : {}),
              ...(typeof nextDue === 'number' ? { due: nextDue } : {}),
              ...(typeof nextJoma === 'number' ? { joma: nextJoma } : {}),
              ...(prevBalTs || incomingBalTs ? { balanceUpdatedAtMs: Math.max(prevBalTs, incomingBalTs) } : {}),
            }),
        updatedAtMs: now,
      };
      if (prev && prev.active && !nextActive) {
        broadcastToParty(agencyId, partyId, {
          type: 'relay:party-paused',
          reason: 'Admin ne aapka Seller ID pause kar diya hai.',
        });
      } else if (accessKeyChanged) {
        broadcastToParty(agencyId, partyId, {
          type: 'relay:party-paused',
          reason: 'Admin ne aapka ID/Password ya Link reset kar diya hai. Naye ID/Link se login karein.',
        });
      }
      const existingPartySheet = bucket.partySheets[partyId];
      if (existingPartySheet) {
        existingPartySheet.partyName = nextName;
        existingPartySheet.role = nextRole;
        existingPartySheet.parentMasterId = nextParentMasterId;
        existingPartySheet.parentMasterUid = nextParentMasterUid;
        existingPartySheet.ancestorMasterIds = nextAncestorMasterIds;
        existingPartySheet.ancestorMasterUids = nextAncestorMasterUids;
        if (nextDate && existingPartySheet.date && nextDate > existingPartySheet.date) {
          existingPartySheet.date = nextDate;
          existingPartySheet.entries1PM = [];
          existingPartySheet.entries6PM = [];
          existingPartySheet.entries8PM = [];
          existingPartySheet.updatedByUid = user.uid;
          existingPartySheet.updatedAtMs = now;
        }
      }
    }
    if (incomingPartyIds.size > 0) {
      for (const existingId of Object.keys(bucket.parties)) {
        if (!incomingPartyIds.has(existingId)) {
          bucket.parties[existingId].active = false;
          bucket.parties[existingId].assignedUid = '';
          bucket.parties[existingId].assignedUids = [];
          broadcastToParty(agencyId, existingId, {
            type: 'relay:party-paused',
            reason: 'Admin ne aapka Seller ID remove kar diya hai.',
          });
        }
      }
    }
  }

  schedulePersist();

  // Notify connected Share Admins of updated agency date / sellers / items / limit
  broadcastToAllAgents(agencyId, {
    type: 'relay:agency-meta',
    agency: bucket.agency,
  });

  if (nextDate && prevDate && nextDate > prevDate) {
    for (const sheet of Object.values(bucket.sheets)) {
      broadcastToAgent(agencyId, sheet.agentId, {
        type: 'relay:agent-sheet',
        sheet,
      });
    }
    for (const pSheet of Object.values(bucket.partySheets)) {
      broadcastToParty(agencyId, pSheet.partyId, {
        type: 'relay:party-sheet',
        sheet: pSheet,
      });
    }
  }

  res.json({
    ok: true,
    sheets: Object.values(bucket.sheets),
    partySheets: Object.values(bucket.partySheets),
    agentCount: Object.values(bucket.agents).filter((a) => a.active).length,
  });
});

// 2. Main Admin fetches current relay agent sheets
app.get('/api/relay/admin/state', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const agencyId = sanitizeId(req.query.agencyId, DEFAULT_AGENCY_ID);
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }
  res.json({
    ok: true,
    agency: bucket.agency,
    sheets: Object.values(bucket.sheets),
  });
});

// 3. Main Admin pushes an edit/delete/clear for a Share Admin sheet -> instant broadcast to Share Admin
app.post('/api/relay/admin/agent-sheet', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  if (!agentId) {
    res.status(400).json({ error: 'INVALID_AGENT_ID' });
    return;
  }
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const now = Date.now();
  const prev = bucket.sheets[agentId];
  const agentRec = bucket.agents[agentId];
  const changedSessions = sanitizeChangedSessions(body.changedSessions);
  const cleanDate = sanitizeDate(body.date, prev?.date || bucket.agency.date);
  const nextSellerNames = sanitizeStringList(body.sellerNames, 200, 60);
  const nextItemOptions = sanitizeStringList(body.itemOptions, 60, 24);
  const nextLimit = Math.max(
    1,
    Math.min(1000, Math.floor(Number(body.limitThreshold) || prev?.limitThreshold || bucket.agency.limitThreshold || 10))
  );

  const nextSheet: RelayAgentSheet = {
    agencyId,
    agentId,
    agentName: sanitizeString(body.agentName, 60, agentRec?.name || prev?.agentName || 'SHARE ADMIN'),
    ownerUid: bucket.agency.ownerUid || user.uid,
    adminUids: bucket.agency.adminUids.length > 0 ? bucket.agency.adminUids : [user.uid],
    assignedUid: agentRec?.assignedUid || prev?.assignedUid || '',
    date: cleanDate,
    sellerNames: nextSellerNames.length > 0 ? nextSellerNames : prev?.sellerNames || bucket.agency.sellerNames,
    itemOptions: nextItemOptions.length > 0 ? nextItemOptions : prev?.itemOptions || bucket.agency.itemOptions,
    limitThreshold: nextLimit,
    entries1PM: !prev || changedSessions.includes('1PM') ? sanitizeRows(body.entries1PM) : prev.entries1PM,
    entries6PM: !prev || changedSessions.includes('6PM') ? sanitizeRows(body.entries6PM) : prev.entries6PM,
    entries8PM: !prev || changedSessions.includes('8PM') ? sanitizeRows(body.entries8PM) : prev.entries8PM,
    updatedByUid: user.uid,
    updatedAtMs: now,
  };

  bucket.sheets[agentId] = nextSheet;
  schedulePersist();

  broadcastToAgent(agencyId, agentId, {
    type: 'relay:agent-sheet',
    sheet: nextSheet,
  });
  broadcastToAdmins(
    agencyId,
    {
      type: 'relay:agent-sheet',
      sheet: nextSheet,
    },
    user.uid
  );

  res.json({ ok: true, updatedAtMs: now });
});

// 3a. Main Admin locks or unlocks Share Admin post-cutoff edit/delete permission -> instant broadcast
app.post('/api/relay/admin/agent-unlock', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  if (!agentId) {
    res.status(400).json({ error: 'INVALID_AGENT_ID' });
    return;
  }
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }
  const agent = bucket.agents[agentId];
  if (!agent) {
    res.status(404).json({ error: 'AGENT_NOT_REGISTERED' });
    return;
  }
  agent.editUnlockedAfterCutoff = Boolean(body.unlocked);
  agent.updatedAtMs = Date.now();
  schedulePersist();

  const publicAgent = buildPublicAgentDoc(agent);
  broadcastToAgent(agencyId, agentId, {
    type: 'relay:agent-meta',
    agent: publicAgent,
  });
  broadcastToAdmins(
    agencyId,
    {
      type: 'relay:agent-meta',
      agent: publicAgent,
    },
    user.uid
  );

  res.json({ ok: true, agent: publicAgent });
});

// 4. Share Admin bootstrap (works even when Firestore Read Limit = 0!)
app.post('/api/relay/agent/bootstrap', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  const accessKey = sanitizeString(body.accessKey, 64, '');
  const bucket = getOrCreateBucket(agencyId);

  const authz = authorizeShareAdmin(user, bucket, agentId, accessKey);
  if (!authz.ok) {
    res.status(authz.status).json({ error: authz.error });
    return;
  }

  const sheet = bucket.sheets[authz.agent.agentId] || null;
  res.json({
    ok: true,
    agency: bucket.agency,
    agent: buildPublicAgentDoc(authz.agent),
    sheet,
  });
});

// 5. Share Admin pushes 1PM / 6PM / 8PM entries -> INSTANT delivery to Main Admin (0 Firestore Reads/Writes!)
app.post('/api/relay/agent/sheet', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  const accessKey = sanitizeString(body.accessKey, 64, '');
  const bucket = getOrCreateBucket(agencyId);

  const authz = authorizeShareAdmin(user, bucket, agentId, accessKey);
  if (!authz.ok) {
    res.status(authz.status).json({ error: authz.error });
    return;
  }

  const agent = authz.agent;
  const now = Date.now();
  const prev = bucket.sheets[agent.agentId];
  const incomingDate = sanitizeDate(body.date, bucket.agency.date || prev?.date || '');

  // Hard date rollover guard: never let yesterday's sheet overwrite today's date
  if (bucket.agency.date && incomingDate && incomingDate < bucket.agency.date) {
    res.status(409).json({
      error: 'STALE_DATE',
      agencyDate: bucket.agency.date,
      sheet: prev || null,
    });
    return;
  }

  const changedSessions = sanitizeChangedSessions(body.changedSessions);
  const callerIsAdmin = isAuthorizedAdmin(user, bucket);
  const isAgentUnlocked = Boolean(agent.editUnlockedAfterCutoff);
  const effectiveDate = incomingDate || bucket.agency.date;

  const incoming1PM = sanitizeRows(body.entries1PM);
  const incoming6PM = sanitizeRows(body.entries6PM);
  const incoming8PM = sanitizeRows(body.entries8PM);

  const prev1PM = prev?.entries1PM || [];
  const prev6PM = prev?.entries6PM || [];
  const prev8PM = prev?.entries8PM || [];

  const allowFull1PM = callerIsAdmin || isAgentUnlocked || isRelaySessionOpenIST(effectiveDate, '1PM', 'agent', now);
  const allowFull6PM = callerIsAdmin || isAgentUnlocked || isRelaySessionOpenIST(effectiveDate, '6PM', 'agent', now);
  const allowFull8PM = callerIsAdmin || isAgentUnlocked || isRelaySessionOpenIST(effectiveDate, '8PM', 'agent', now);

  const canAcceptSession = (sid: SessionId): boolean => {
    if (sid === '1PM') return allowFull1PM || isSellerRenameOnlyRows(prev1PM, incoming1PM);
    if (sid === '6PM') return allowFull6PM || isSellerRenameOnlyRows(prev6PM, incoming6PM);
    return allowFull8PM || isSellerRenameOnlyRows(prev8PM, incoming8PM);
  };

  const allowedSessions: SessionId[] = changedSessions.filter(canAcceptSession);

  if (allowedSessions.length === 0) {
    res.status(403).json({
      error: 'SLOT_CLOSED',
      lockedSessions: changedSessions,
      agencyDate: bucket.agency.date,
      sheet: prev || null,
    });
    return;
  }

  const nextSheet: RelayAgentSheet = {
    agencyId,
    agentId: agent.agentId,
    agentName: agent.name,
    ownerUid: agent.ownerUid || bucket.agency.ownerUid,
    adminUids: bucket.agency.adminUids,
    assignedUid: agent.assignedUid || user.uid,
    date: effectiveDate,
    sellerNames: prev?.sellerNames?.length ? prev.sellerNames : bucket.agency.sellerNames,
    itemOptions: prev?.itemOptions?.length ? prev.itemOptions : bucket.agency.itemOptions,
    limitThreshold: prev?.limitThreshold || bucket.agency.limitThreshold || 10,
    entries1PM: allowedSessions.includes('1PM') ? incoming1PM : prev1PM,
    entries6PM: allowedSessions.includes('6PM') ? incoming6PM : prev6PM,
    entries8PM: allowedSessions.includes('8PM') ? incoming8PM : prev8PM,
    updatedByUid: user.uid,
    updatedAtMs: now,
  };

  bucket.sheets[agent.agentId] = nextSheet;
  schedulePersist();

  // INSTANT real-time broadcast to Main Admin!
  broadcastToAdmins(agencyId, {
    type: 'relay:agent-sheet',
    sheet: nextSheet,
  });

  res.json({
    ok: true,
    updatedAtMs: now,
    agencyDate: bucket.agency.date,
  });
});

// 5a. Seller / Master pushes 1PM / 6PM / 8PM entries -> INSTANT 1s delivery to Admin & Parent Master (0 Firestore cost!)
app.post('/api/relay/party/sheet', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const partyId = sanitizeId(body.partyId, '');
  const accessKey = sanitizeString(body.accessKey, 64, '');
  const bucket = getOrCreateBucket(agencyId);

  const authz = authorizeParty(user, bucket, partyId, accessKey);
  if (!authz.ok) {
    res.status(authz.status).json({ error: authz.error });
    return;
  }

  const party = authz.party;
  const now = Date.now();
  const prev = bucket.partySheets[party.partyId];
  const incomingDate = sanitizeDate(body.date, bucket.agency.date || prev?.date || '');

  if (bucket.agency.date && incomingDate && incomingDate < bucket.agency.date) {
    res.status(409).json({
      error: 'STALE_DATE',
      agencyDate: bucket.agency.date,
      sheet: prev || null,
    });
    return;
  }

  const changedSessions = sanitizeChangedSessions(body.changedSessions);
  const callerIsAdmin = isAuthorizedAdmin(user, bucket);
  const effectiveDate = incomingDate || bucket.agency.date;
  const allowedSessions: SessionId[] = callerIsAdmin
    ? changedSessions
    : changedSessions.filter((sid) => isRelaySessionOpenIST(effectiveDate, sid, 'party', now));

  if (allowedSessions.length === 0) {
    res.status(403).json({
      error: 'SLOT_CLOSED',
      lockedSessions: changedSessions,
      agencyDate: bucket.agency.date,
      sheet: prev || null,
    });
    return;
  }

  const nextSheet: RelayPartySheet = {
    agencyId,
    sheetId: party.partyId,
    partyId: party.partyId,
    partyName: party.name,
    role: party.role,
    ownerUid: party.ownerUid || bucket.agency.ownerUid,
    adminUids: bucket.agency.adminUids,
    assignedUid: party.assignedUid || user.uid,
    parentMasterId: party.parentMasterId || '',
    parentMasterUid: party.parentMasterUid || '',
    ancestorMasterIds: Array.isArray(party.ancestorMasterIds) ? party.ancestorMasterIds : [],
    ancestorMasterUids: Array.isArray(party.ancestorMasterUids) ? party.ancestorMasterUids : [],
    date: effectiveDate,
    entries1PM: allowedSessions.includes('1PM') ? sanitizeRows(body.entries1PM) : prev?.entries1PM || [],
    entries6PM: allowedSessions.includes('6PM') ? sanitizeRows(body.entries6PM) : prev?.entries6PM || [],
    entries8PM: allowedSessions.includes('8PM') ? sanitizeRows(body.entries8PM) : prev?.entries8PM || [],
    updatedByUid: user.uid,
    updatedAtMs: now,
  };

  bucket.partySheets[party.partyId] = nextSheet;
  schedulePersist();

  // INSTANT real-time broadcast to Main Admin + any Parent/Ancestor Master!
  broadcastToAdmins(agencyId, {
    type: 'relay:party-sheet',
    sheet: nextSheet,
  });
  broadcastToMasterAncestors(
    agencyId,
    party,
    {
      type: 'relay:sub-party-sheet',
      sheet: nextSheet,
    },
    user.uid
  );

  res.json({
    ok: true,
    updatedAtMs: now,
    agencyDate: bucket.agency.date,
  });
});

// 5a-2. Main Admin pushes edit/delete/clear for a Seller/Master/Sub-Seller sheet -> INSTANT delivery (0 Firestore cost!)
app.post('/api/relay/admin/party-sheet', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const partyId = sanitizeId(body.partyId, '');
  if (!partyId) {
    res.status(400).json({ error: 'INVALID_PARTY_ID' });
    return;
  }
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const now = Date.now();
  const prev = bucket.partySheets[partyId];
  const partyRec = bucket.parties[partyId];
  const changedSessions = sanitizeChangedSessions(body.changedSessions);
  const cleanDate = sanitizeDate(body.date, prev?.date || bucket.agency.date);
  const role: 'master' | 'client' =
    body.role === 'master' || partyRec?.role === 'master' || prev?.role === 'master' ? 'master' : 'client';
  const parentMasterId = sanitizeId(body.parentMasterId, partyRec?.parentMasterId || prev?.parentMasterId || '');
  const parentMasterUid = sanitizeId(body.parentMasterUid, partyRec?.parentMasterUid || prev?.parentMasterUid || '');
  const ancestorMasterIds = Array.isArray(body.ancestorMasterIds)
    ? sanitizeStringList(body.ancestorMasterIds, 10, 128)
    : partyRec?.ancestorMasterIds || prev?.ancestorMasterIds || [];
  const ancestorMasterUids = Array.isArray(body.ancestorMasterUids)
    ? sanitizeStringList(body.ancestorMasterUids, 10, 128)
    : partyRec?.ancestorMasterUids || prev?.ancestorMasterUids || [];

  const nextSheet: RelayPartySheet = {
    agencyId,
    sheetId: partyId,
    partyId,
    partyName: sanitizeString(body.partyName, 60, partyRec?.name || prev?.partyName || 'SELLER'),
    role,
    ownerUid: bucket.agency.ownerUid || user.uid,
    adminUids: bucket.agency.adminUids.length > 0 ? bucket.agency.adminUids : [user.uid],
    assignedUid: partyRec?.assignedUid || prev?.assignedUid || '',
    parentMasterId,
    parentMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    date: cleanDate,
    entries1PM: !prev || changedSessions.includes('1PM') ? sanitizeRows(body.entries1PM) : prev.entries1PM,
    entries6PM: !prev || changedSessions.includes('6PM') ? sanitizeRows(body.entries6PM) : prev.entries6PM,
    entries8PM: !prev || changedSessions.includes('8PM') ? sanitizeRows(body.entries8PM) : prev.entries8PM,
    updatedByUid: user.uid,
    updatedAtMs: now,
  };

  bucket.partySheets[partyId] = nextSheet;
  schedulePersist();

  broadcastToParty(agencyId, partyId, {
    type: 'relay:party-sheet',
    sheet: nextSheet,
  });
  broadcastToMasterAncestors(agencyId, nextSheet, {
    type: 'relay:sub-party-sheet',
    sheet: nextSheet,
  });
  broadcastToAdmins(
    agencyId,
    {
      type: 'relay:party-sheet',
      sheet: nextSheet,
    },
    user.uid
  );

  res.json({ ok: true, updatedAtMs: now });
});

// 5a-3. Main Admin pushes instant Joma / Due / Rate edit -> <1s delivery to Party & ALL Admin devices!
app.post('/api/relay/admin/party-balance', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const rawPartyId = sanitizeId(body.partyId, '');
  const rawName = sanitizeString(body.name, 60, '').toUpperCase();
  let matched: RelayPartyRecord | undefined = rawPartyId ? bucket.parties[rawPartyId] : undefined;
  if (!matched && rawName) {
    matched =
      Object.values(bucket.parties).find(
        (p) => !p.parentMasterId && p.name.trim().toUpperCase() === rawName
      ) ||
      Object.values(bucket.parties).find((p) => p.name.trim().toUpperCase() === rawName);
  }

  const now = Date.now();
  const hasRate = typeof body.rate === 'number' && Number.isFinite(body.rate);
  const hasDue = typeof body.due === 'number' && Number.isFinite(body.due);
  const hasJoma = typeof body.joma === 'number' && Number.isFinite(body.joma);
  if (!hasRate && !hasDue && !hasJoma) {
    res.status(400).json({ error: 'NO_BALANCE_FIELDS' });
    return;
  }

  const resolvedPartyId = matched?.partyId || rawPartyId;
  const resolvedName = rawName || matched?.name || 'SELLER';
  const nextRate = hasRate ? Math.max(0, sanitizeMoney(body.rate, matched?.rate ?? 0)) : matched?.rate;
  const nextDue = hasDue ? sanitizeMoney(body.due, matched?.due ?? 0) : matched?.due;
  const nextJoma = hasJoma ? sanitizeMoney(body.joma, matched?.joma ?? 0) : matched?.joma;

  if (matched) {
    if (hasRate) matched.rate = nextRate;
    if (hasDue) matched.due = nextDue;
    if (hasJoma) matched.joma = nextJoma;
    if (rawName) matched.name = rawName;
    matched.balanceUpdatedAtMs = now;
    matched.updatedAtMs = now;
    schedulePersist();
  }

  const balancePayload: RelayPartyBalancePayload = {
    agencyId,
    partyId: resolvedPartyId,
    name: resolvedName,
    ...(typeof nextRate === 'number' ? { rate: nextRate } : {}),
    ...(typeof nextDue === 'number' ? { due: nextDue } : {}),
    ...(typeof nextJoma === 'number' ? { joma: nextJoma } : {}),
    updatedAtMs: now,
  };

  // Broadcast to target party AND to ALL Admin devices (do NOT exclude same UID — Admin may have 2 phones)
  if (matched) {
    broadcastToParty(agencyId, matched.partyId, {
      type: 'relay:party-balance',
      balance: balancePayload,
    });
  }
  broadcastToAdmins(agencyId, {
    type: 'relay:party-balance',
    balance: balancePayload,
  });

  res.json({ ok: true, balance: balancePayload });
});

// 5b. Zero-Firestore Live Quota Telemetry: EVERY phone (Admin / Share Admin / Master / Seller)
// pushes live Firestore usage here within seconds at ZERO Firestore cost -> instant Admin broadcast!
app.post('/api/relay/quota/report', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const quotaDatePst = sanitizeDate(body.quotaDatePst, '');
  if (!quotaDatePst) {
    res.status(400).json({ error: 'INVALID_QUOTA_DATE' });
    return;
  }

  const bucket = getOrCreateBucket(agencyId);
  const callerIsAdmin = isAuthorizedAdmin(user, bucket);
  const incomingOwnerUid = sanitizeId(body.ownerUid, '');
  if (!callerIsAdmin && bucket.agency.ownerUid && incomingOwnerUid !== bucket.agency.ownerUid) {
    res.status(403).json({ error: 'AGENCY_MISMATCH' });
    return;
  }
  const requestedRole = String(body.role || 'client');
  let safeRole: RelayQuotaReport['role'] =
    requestedRole === 'master' || requestedRole === 'agent' || requestedRole === 'client'
      ? requestedRole
      : requestedRole === 'admin' && callerIsAdmin
        ? 'admin'
        : 'client';
  if (callerIsAdmin && requestedRole === 'admin') {
    safeRole = 'admin';
  }

  const incomingReadUnits = clampQuotaCounter(body.readUnits);
  const incomingReadOps = clampQuotaCounter(body.readOps);
  const incomingWriteUnits = clampQuotaCounter(body.writeUnits);
  const incomingWriteOps = clampQuotaCounter(body.writeOps);
  const incomingReadsBySource = sanitizeSourceCounterMap(body.readsBySource, ALLOWED_READ_SOURCES);
  const incomingBySource = sanitizeSourceCounterMap(body.bySource, ALLOWED_WRITE_SOURCES);
  const rawReason = String(body.quotaExhaustedReason || '');
  const quotaExhaustedReason: 'read' | 'write' | 'unknown' | undefined =
    rawReason === 'read' || rawReason === 'write' || rawReason === 'unknown'
      ? rawReason
      : undefined;
  const quotaExhausted = body.quotaExhausted === true;

  const prev = bucket.quotaReports[user.uid];
  const sameDay = Boolean(prev && prev.quotaDatePst === quotaDatePst);
  const now = Date.now();
  const nextReport: RelayQuotaReport = {
    agencyId,
    uid: user.uid,
    ownerUid: bucket.agency.ownerUid || sanitizeId(body.ownerUid, ''),
    role: safeRole,
    partyId: sanitizeId(body.partyId, prev?.partyId || ''),
    label: sanitizeString(body.label, 60, prev?.label || safeRole.toUpperCase()) || safeRole.toUpperCase(),
    quotaDatePst,
    readUnits: sameDay ? Math.max(prev.readUnits, incomingReadUnits) : incomingReadUnits,
    readOps: sameDay ? Math.max(prev.readOps, incomingReadOps) : incomingReadOps,
    writeUnits: sameDay ? Math.max(prev.writeUnits, incomingWriteUnits) : incomingWriteUnits,
    writeOps: sameDay ? Math.max(prev.writeOps, incomingWriteOps) : incomingWriteOps,
    readsBySource: sameDay
      ? mergeMonotonicSourceMap(prev.readsBySource, incomingReadsBySource)
      : incomingReadsBySource,
    bySource: sameDay
      ? mergeMonotonicSourceMap(prev.bySource, incomingBySource)
      : incomingBySource,
    quotaExhausted: quotaExhausted || (sameDay ? Boolean(prev.quotaExhausted) : false),
    ...(quotaExhaustedReason
      ? { quotaExhaustedReason }
      : sameDay && prev.quotaExhaustedReason
        ? { quotaExhaustedReason: prev.quotaExhaustedReason }
        : {}),
    updatedAtMs: now,
  };

  // Prune stale dates and enforce hard cap on stored device entries per agency
  const existingKeys = Object.keys(bucket.quotaReports);
  if (existingKeys.length >= 250) {
    for (const k of existingKeys) {
      if (bucket.quotaReports[k].quotaDatePst < quotaDatePst) {
        delete bucket.quotaReports[k];
      }
    }
    const remaining = Object.values(bucket.quotaReports);
    if (remaining.length >= 250) {
      remaining.sort((a, b) => a.updatedAtMs - b.updatedAtMs);
      for (let i = 0; i < remaining.length - 200; i++) {
        delete bucket.quotaReports[remaining[i].uid];
      }
    }
  }

  bucket.quotaReports[user.uid] = nextReport;
  schedulePersist();

  // Instant real-time broadcast to Main Admin (0 Firestore reads/writes!)
  broadcastToAdmins(agencyId, {
    type: 'relay:quota-update',
    report: nextReport,
  });

  res.json({ ok: true, updatedAtMs: now });
});

app.get('/api/relay/quota/summary', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const agencyId = sanitizeId(req.query.agencyId, DEFAULT_AGENCY_ID);
  const quotaDatePst = sanitizeDate(req.query.quotaDatePst, '');
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }
  res.json({
    ok: true,
    reports: getLatestQuotaReportsForBucket(bucket, quotaDatePst),
  });
});

// 6. SSE Fallback Streams (Header-Authenticated — Zero Tokens in URLs!)
function attachSseResponse(res: Response): {
  send: (event: Record<string, unknown>) => void;
  close: () => void;
  heartbeat: ReturnType<typeof setInterval>;
} {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event: Record<string, unknown>) => {
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      // Ignore closed stream errors
    }
  };
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      // Ignore
    }
  }, 25000);
  const close = () => {
    clearInterval(heartbeat);
    try {
      res.end();
    } catch {
      // Ignore
    }
  };
  return { send, close, heartbeat };
}

app.get('/api/relay/admin/stream', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const agencyId = sanitizeId(req.query.agencyId, DEFAULT_AGENCY_ID);
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const sse = attachSseResponse(res);
  const sub: RelaySubscriber = {
    role: 'admin',
    agencyId,
    uid: user.uid,
    send: sse.send,
    close: sse.close,
  };
  subscribers.add(sub);
  sse.send({
    type: 'relay:init',
    agency: bucket.agency,
    sheets: Object.values(bucket.sheets),
    partySheets: Object.values(bucket.partySheets),
    partyBalances: getPartyBalancesForBucket(bucket),
    quotaReports: getLatestQuotaReportsForBucket(bucket),
  });

  req.on('close', () => {
    subscribers.delete(sub);
    clearInterval(sse.heartbeat);
  });
});

app.get('/api/relay/agent/stream', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const agencyId = sanitizeId(req.query.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(req.headers['x-relay-agent-id'], '');
  const accessKey = sanitizeString(req.headers['x-relay-access-key'], 64, '');
  const bucket = getOrCreateBucket(agencyId);

  const authz = authorizeShareAdmin(user, bucket, agentId, accessKey);
  if (!authz.ok) {
    res.status(authz.status).json({ error: authz.error });
    return;
  }

  const sse = attachSseResponse(res);
  const sub: RelaySubscriber = {
    role: 'agent',
    agencyId,
    agentId: authz.agent.agentId,
    uid: user.uid,
    send: sse.send,
    close: sse.close,
  };
  subscribers.add(sub);
  sse.send({
    type: 'relay:init',
    agency: bucket.agency,
    agent: buildPublicAgentDoc(authz.agent),
    sheet: bucket.sheets[authz.agent.agentId] || null,
  });

  req.on('close', () => {
    subscribers.delete(sub);
    clearInterval(sse.heartbeat);
  });
});

app.get('/api/relay/party/stream', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }
  const agencyId = sanitizeId(req.query.agencyId, DEFAULT_AGENCY_ID);
  const partyId = sanitizeId(req.headers['x-relay-party-id'], '');
  const accessKey = sanitizeString(req.headers['x-relay-access-key'], 64, '');
  const bucket = getOrCreateBucket(agencyId);

  const authz = authorizeParty(user, bucket, partyId, accessKey);
  if (!authz.ok) {
    res.status(authz.status).json({ error: authz.error });
    return;
  }

  const sse = attachSseResponse(res);
  const sub: RelaySubscriber = {
    role: 'party',
    agencyId,
    partyId: authz.party.partyId,
    uid: user.uid,
    send: sse.send,
    close: sse.close,
  };
  subscribers.add(sub);
  sse.send({
    type: 'relay:init',
    agency: bucket.agency,
    sheet: bucket.partySheets[authz.party.partyId] || null,
    subSheets: authz.party.role === 'master' ? getSubPartySheetsForMaster(bucket, authz.party.partyId) : [],
    partyBalance: buildPartyBalancePayload(authz.party),
  });

  req.on('close', () => {
    subscribers.delete(sub);
    clearInterval(sse.heartbeat);
  });
});

// ---------------------------------------------------------------------------
// Fast Server-Side AI Ticket Photo Extractor (Main Admin & Share Admin ONLY)
// ---------------------------------------------------------------------------
const ALLOWED_AI_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGES_PER_BATCH = 12;
const MAX_IMAGE_BASE64_CHARS = 3_500_000; // ~2.6MB decoded per compressed image

type FreeTierGeminiModel = 'gemini-3.5-flash-lite' | 'gemini-helium' | 'gemini-4-hydrogen';

interface GenAiKeyPoolEntry {
  keyIdx: number;
  client: GoogleGenAI;
}

interface FreeModelCooldownEntry {
  until: number;
  reason: 'daily' | 'rpm' | 'unavailable' | 'auth';
  retryIn?: string;
}

let cachedKeySignature = '';
let cachedGenAiPool: GenAiKeyPoolEntry[] = [];
const ticketFreeModelCooldowns = new Map<string, FreeModelCooldownEntry>();

function getConfiguredApiKeys(): string[] {
  const rawSources = [
    process.env.GEMINI_API_KEY || '',
    process.env.GEMINI_API_KEY_2 || '',
    process.env.GEMINI_API_KEY_3 || '',
    process.env.GEMINI_API_KEY_4 || '',
  ];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const src of rawSources) {
    for (const part of src.split(/[,\n;]/)) {
      const k = part.trim();
      if (!k || k === 'MY_GEMINI_API_KEY' || seen.has(k)) continue;
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

function getGenAiPool(): GenAiKeyPoolEntry[] {
  const keys = getConfiguredApiKeys();
  const sig = keys.join('|');
  if (!sig) return [];
  if (sig !== cachedKeySignature || cachedGenAiPool.length === 0) {
    cachedKeySignature = sig;
    cachedGenAiPool = keys.map((apiKey, keyIdx) => ({
      keyIdx,
      client: new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
    }));
  }
  return cachedGenAiPool;
}

function getGenAiClient(): GoogleGenAI | null {
  const pool = getGenAiPool();
  return pool.length > 0 ? pool[0].client : null;
}

function buildTicketOcrSystemInstruction(prefixLetter: 'M' | 'D' | 'E', initialPrefix: string): string {
  return [
    `You are an exact, zero-error lottery slip OCR engine. Read EVERY photo carefully from the VERY TOP edge to the VERY BOTTOM edge (left column then right column) in exact sequence so NO line is ever skipped. If a photo has MULTIPLE paper slips or sections separated by a horizontal line, read EVERY slip and EVERY line above AND below every divider. If a photo is rotated sideways (90°/180°/270°), mentally rotate it upright first and read every row's left prefix fresh top-to-bottom. CRITICAL CROSSED-OUT / STRIKE-THROUGH RULE: Inspect EVERY 5-digit number closely for ANY pen strike-through line (single/double/thick horizontal line, blue/black/red ink line, diagonal slash, or X drawn directly across the middle of multiple digits — even if the digits underneath remain readable!). ALWAYS SKIP any 5-digit number that has a line drawn across multiple digits (e.g. if line 7 is crossed-out "~~06657~~" and line 8 below it is clean "06657", SKIP the crossed-out line and output ONLY ONE clean row: "${prefixLetter}5\\t06657\\t" — NEVER output both!). Do NOT confuse a normal handwritten crossbar on a single digit "7" (like in 06647 or 76659) with a strike-through, NEVER confuse a horizontal underline/total-divider line BELOW a row (like "${prefixLetter}⑤ 23391" / "${prefixLetter}⑤ 20133" / "————" / "10" — even if the line touches the bottom of "${prefixLetter}⑤"!) with a strike-through, and if only a small scribble beside a clean 5-digit number is crossed out (e.g. "5=36495 ~~xx~~"), STILL extract that clean 5-digit row (${prefixLetter}5\\t36495\\t). Ignore bleed-through.`,
    `1. Column Structure (3 Columns + Tab Separation): Data MUST ALWAYS have 3 columns separated strictly by TAB (\\t, never spaces) for direct Excel/Google Sheets paste:`,
    `- Column 1 (Prefix): ONLY ${prefixLetter}5, ${prefixLetter}10, ${prefixLetter}15, ${prefixLetter}20. Read EVERY row's OWN leading prefix fresh — NEVER blindly copy "-5-" onto a row starting with "-10-", "-15-", "-20-", or "⑩" (especially near the bottom of a rotated/sideways slip like "${prefixLetter}5 13090-90-5 / -5-13099-99-5 / ... / -10-73389-89-10 / Tb=45" -> 73389 MUST be "${prefixLetter}10\\t73389\\t", NEVER ${prefixLetter}5!). Also watch LEFT MARGIN BRACKET/VERTICAL PREFIXES like "5|" or "5/" or "10|" drawn next to row 1 spanning downward (e.g. "5| 61917-18-10 / 11111 — 5 / 77887-88-10 / 45677 — 5 / —— / 45" -> sets Col1 to ${prefixLetter}5 for row 1 AND autofills below!). Read letter=multiplier prefixes like "N=10=65665" -> "${prefixLetter}10\\t65665\\t", "M=10=65665" -> "${prefixLetter}10\\t65665\\t", "D=5=12345" -> "${prefixLetter}5\\t12345\\t" (NEVER default to ${prefixLetter}5!). Read CIRCLED handwritten prefixes on the left like ⑤, ⑩, ⑮, ⑳ and letter+circle combos like ${prefixLetter}⑤ / ${prefixLetter}⑩ / N5 (even if the 5 inside the circle is tightly looped/looks like 6, 8, or S -> ALWAYS ${prefixLetter}5!), and ditto dashes ("-5-70184-85-10" -> ${prefixLetter}5, "-10-64376-77-20" -> ${prefixLetter}10, "-10-73389-89-10" -> ${prefixLetter}10, "(10)42770" -> ${prefixLetter}10). BIDIRECTIONAL SUM-TOTAL CHECK: Whenever a slip has a bottom sum total (e.g. "Tb = 45", "To = 60", "Total 100", OR just a plain underlined number at bottom/bottom-right with no label like "—— / 45" or "—— / 10"), that bottom number is ALWAYS the SUM TOTAL of ticket_count × prefix (NOT a prefix of the row above!). Verify BOTH ways: (a) if your sum is LESS than the bottom total (e.g. 5 < 10 or 40 < 45), re-scan top-to-bottom for a MISSED row (like 20133 right above the line, or repeating-digit tickets like 11111 — 5!); (b) if your sum is OFF by ±5/±10/±15 (e.g. 60 ≠ 45, 40 ≠ 45), re-check EVERY row's left prefix (-5- vs -10- vs 5| vs ⑤) and trailing range total-qty! CRITICAL RANGE TOTAL-QTY RULE: On ANY range row — whether "=" OR "-" separated, AND even when written BELOW a subtotal line with NO left prefix (e.g. "5| 61917-18-10", "77887-88-10", "63344-45-10" below "—— / 125", "⑤ 48575 - 578 = 20", "⑤ 48404 - 405 = 10", "48575-578=20") — the trailing "=20"/"=10"/"-10"/"-20" is ALWAYS total quantity (ticket_count × prefix: 2 tickets × 5 = 10, 4 tickets × 5 = 20), NEVER the prefix! So "63344-45-10" MUST be "${prefixLetter}5\\t63344\\t45" (NEVER ${prefixLetter}10!), "5| 61917-18-10" MUST be "${prefixLetter}5\\t61917\\t18" (NEVER ${prefixLetter}10!), "77887-88-10" (under ${prefixLetter}5) MUST be "${prefixLetter}5\\t77887\\t88" (NEVER ${prefixLetter}10!), and "⑤ 48575 - 578 = 20" MUST be "${prefixLetter}5\\t48575\\t78" (NEVER ${prefixLetter}20!). Trailing "=5/=10/=15/=20" OR trailing "sem"/"sam"/"same"/"sm" shorthand after a dot/dash/equals/space (e.g. "37091.5sem" -> ${prefixLetter}5\\t37091\\t, "56780..to..89=5sam=50pis" -> ${prefixLetter}5\\t56780\\t89, "37092.5sem" -> ${prefixLetter}5\\t37092\\t, "37091.10sem" -> ${prefixLetter}10\\t37091\\t, "37091 5 same" -> ${prefixLetter}5\\t37091\\t, "53680=10" -> ${prefixLetter}10\\t53680\\t) ALWAYS sets Col1 on that row — NEVER inherit the previous row's ${prefixLetter}10! Also support trailing/below letter prefix ("12000 m5", "12000/09 m5", 12000 then ${prefixLetter}5 below -> ${prefixLetter}5; "5 12000 5" -> ${prefixLetter}5\\t12000\\t).`,
    `- Column 2 (5-Digit Number): Full 5-digit number after any symbol (-, /, =, |, _to, to, or space). Keep ALL 5 digits together even if there is a small handwritten gap inside the 5 digits (e.g. "8 5387" -> 85387, "8 5388" -> 85388, "25 630" -> 25630). NEVER skip clean repeating-digit 5-digit tickets like "11111", "00000", "22222", "33333", "44444", "77777" — five straight "1" strokes ("11111 — 5") IS a valid ticket number, NOT tally marks! NEVER skip consecutive clean rows that share the same prefix and nearly identical digits (e.g. "m⑤ 67767 / m⑤ 67768 / m⑤ 87769 / —— / 15" -> ALL 3 are DIFFERENT clean numbers, output ALL 3 rows + TOTAL=15!).`,
    `- Column 3 (Valid Range / Empty): ONLY fill Col3 when an EXPLICIT range separator (-, +, /, "to", or handwritten "=") appears ON THE SAME LINE (53680-89 -> 89, 79520-40 -> 40, 90927+29 -> 29, 12000/09 -> 09, 12000 to 09 -> 09, 42770=74 -> 74, 25630-34=25 -> 34, 48575-578=20 -> 78, 61917-18-10 -> 18, 77887-88-10 -> 88, 64376-77-20 -> 77). CRITICAL 3-DIGIT RANGE SUFFIX RULE: When a 3-digit range suffix is followed by a dash/equals total qty (e.g. "${prefixLetter}⑤ 31100 - 120 - 105", "10000 - 020 - 105", "50730 - 740 - 55"), ALWAYS keep ALL 3 digits in Col3 ("${prefixLetter}5\\t31100\\t120" since 21 × 5 = 105, "${prefixLetter}5\\t10000\\t020", "${prefixLetter}5\\t50730\\t740") — NEVER drop 120, NEVER output Col3 empty, and NEVER shorten 120 to 20! CRITICAL CURSIVE "=" RANGE-TOTAL RULE: Handwritten "=" between a 2-3 digit range suffix and total qty often loops like a "2" or "z" glued together — e.g. "${prefixLetter}5-31940-49=50" can look like "${prefixLetter}5-31940-49250" (10 tickets × 5 = 50 -> MUST output "${prefixLetter}5\\t31940\\t49", NEVER drop 49!) and "${prefixLetter}10-19600-04=50" can look like "04250" (5 tickets × 10 = 50 -> "${prefixLetter}10\\t19600\\t04"). ALWAYS double-check any 4-6 digit token after a dash against ticket_count × prefix = total_qty before discarding it! NEVER merge consecutive 5-digit numbers written on SEPARATE lines into a range (e.g. "⑤ 32576" on line 1 and "32577" on line 2 MUST be TWO separate single rows: "${prefixLetter}5\\t32576\\t" and "${prefixLetter}5\\t32577\\t"). If only quantity (-5, -10, =10, =50, =100, .5sem) or single number with no range (or same last digits like "73389-89"), leave Col3 completely EMPTY (NEVER output a 4th column).`,
    `2. Autofill & Line Logic: If a line explicitly writes a new prefix (⑤, ⑩, -10-, 5|, 5/, 10=, (10), .5sem, .10sem, etc.), switch to that prefix immediately. If no prefix is written on a line, autofill the exact prefix from the row directly above. Default starting prefix: ${initialPrefix}.`,
    `3. Exclusions: Strictly EXCLUDE total quantities like =50ps, total lines like /5, /10, the standalone words BOX / BOOK (ONLY exclude the word BOOK itself — NEVER exclude the ticket rows or underlined bottom-right sum total next to it like "BOOK  —— / 415", where cursive "4" can look like "H" -> still report TOTAL=415!), circled/bottom slip totals (To=60, =65, (100), Tb=45, underlined bottom-right 45, 415), dates, headers, AND a draw-time digit ("1", "6", "8" for 1PM/6PM/8PM) ONLY when it stands COMPLETELY ALONE with no 4 digits beside it on the same line (e.g. bottom alone "8" in "⑤ 32576 / 32577 / 8" -> ignore "8", NEVER output 32576\\t78; but "8 5387" has 4 digits right beside "8" so it IS the 5-digit ticket 85387!).`,
    `4. Sequence & Audit Line: Process images strictly from first to last in exact top-to-bottom order and put ONE row per line (NEVER combine two 5-digit numbers on one line). When a photo shows ONE clear written bottom sum total (e.g. Tb=45, Total=100, To=60, OR plain underlined bottom/bottom-right "45" / "10" / "415" even beside "BOOK" or when cursive "4" looks like "H" — NOT a draw-time 1/6/8 and NOT a single row's =20), add one final line "TOTAL=<N>" (e.g. "TOTAL=45", "TOTAL=415") immediately after that photo's rows (inside the same ===PHOTO N=== section if multi-photo). Omit TOTAL= if no single written bottom total exists.`,
    `5. Clean Code Block Format: Output ONLY a single \`\`\`text code block containing raw 3-column TAB-separated rows (Col1\\tCol2\\tCol3), plus optional "TOTAL=<N>" audit line only as instructed above. ZERO extra text, explanations, metadata tags ([span], [cite]), brackets, or 4th column.`,
  ].join('\n');
}

function buildFastHydrogenOcrInstruction(prefixLetter: 'M' | 'D' | 'E', initialPrefix: string): string {
  return [
    `High-accuracy lottery slip OCR: mentally rotate sideways photos upright; read EVERY paper slip and EVERY line above & below horizontal dividers top-to-bottom (one row per line!). CRITICAL CROSSED-OUT RULE: check EVERY 5-digit number for blue/black/red horizontal, diagonal, or X strike-through lines across the MIDDLE of multiple digits (even when still readable underneath!). ALWAYS SKIP a crossed-out 5-digit row — especially if rewritten cleanly below (crossed-out "~~06657~~" then clean "06657" -> output "06657" ONLY ONCE, NEVER twice!). Do NOT confuse a normal crossbar on digit "7" (06647, 76659) OR a horizontal underline/total-divider line BELOW a row ("${prefixLetter}⑤ 23391" / "${prefixLetter}⑤ 20133" / "————" / "10") with a strike-through — ALWAYS keep the row right above the divider! NEVER skip consecutive clean rows with repeated prefixes and similar digits ("m⑤ 67767 / m⑤ 67768 / m⑤ 87769 / —— / 15" -> ALL 3 rows + TOTAL=15!). Keep clean repeating-digit tickets ("11111 — 5", "00000", "22222" are valid tickets, NOT tally marks!) and keep clean rows with only a side scribble crossed out ("5=36495 ~~xx~~"). Output ONLY 3-col TAB-separated rows (Col1\\tCol2\\tCol3) inside a single \`\`\`text block, plus optional "TOTAL=<N>" audit line if one clear bottom sum total is written. Zero extra text, [span], [cite], brackets, or 4th col.`,
    `Col1: ONLY ${prefixLetter}5/${prefixLetter}10/${prefixLetter}15/${prefixLetter}20 — read EVERY row's OWN left prefix fresh (NEVER copy "-5-" onto "-10-"/"-15-"/"-20-"/"⑩", especially on sideways slips: "-10-73389-89-10"->${prefixLetter}10\\t73389\\t, NEVER ${prefixLetter}5!). Watch LEFT MARGIN BRACKET PREFIXES ("5|"/"5/"/"10|"): "5| 61917-18-10" sets ${prefixLetter}5 and autofills below ("77887-88-10"->${prefixLetter}5\\t77887\\t88, NEVER ${prefixLetter}10!). Read letter=multiplier prefixes ("N=10=65665"->${prefixLetter}10\\t65665\\t, "M=10=65665"->${prefixLetter}10\\t65665\\t, NEVER ${prefixLetter}5!). Read circled left prefixes (⑤/${prefixLetter}⑤->${prefixLetter}5 even if tightly looped like 6/8/S, ⑩->${prefixLetter}10, ⑮->${prefixLetter}15, ⑳->${prefixLetter}20) & ditto dashes ("-5-70184-85-10"->${prefixLetter}5, "-10-64376-77-20"->${prefixLetter}10, "(10)42770"->${prefixLetter}10). BIDIRECTIONAL SUM CHECK: compare sum(ticket_count×prefix) to ANY bottom sum total ("Tb=45", "To=60", OR unlabeled underlined bottom-right "—— / 45", "—— / 10", "BOOK —— / 415" even if cursive "4" looks like "H"): if sum < total (5<10, 5<15, 315<415), re-scan for a MISSED row or DROPPED 3-digit range (like 67768, 87769, 31100-120-105, 20133, or 11111!); if sum ≠ total (40≠45, 60≠45, 145≠135), re-check EVERY row's left prefix (-5- vs -10- vs 5| vs ⑤), 3-digit range suffix, and trailing range qty! Put "TOTAL=<N>" on its own line after the photo's rows ONLY when one clear written bottom total exists (not draw-time 1/6/8). CRITICAL: on ANY range row — even below a subtotal line like "—— / 125" with no left prefix ("63344-45-10", "5| 61917-18-10", "77887-88-10", "⑤ 48575-578=20", "⑤ 48404-405=10") — trailing "=20"/"=10"/"-10"/"-20" is TOTAL QTY (tickets × prefix), NEVER the prefix! Always output ${prefixLetter}5 for "63344-45-10" (2×5=10), "5| 61917-18-10", and "⑤ 48575-578=20" (NEVER ${prefixLetter}10/${prefixLetter}20!). Trailing "=10" sets Col1 on a bare single number with no range/leading prefix ("53680=10"->${prefixLetter}10), and trailing ".5sem"/"=5sam"/"-5sem"/" 5sem"/".10sem"/"5same" ALWAYS sets Col1 ("37091.5sem"->${prefixLetter}5\\t37091\\t, "56780..to..89=5sam=50pis"->${prefixLetter}5\\t56780\\t89, NEVER inherit ${prefixLetter}10 from above!). Also "12000 m5"->${prefixLetter}5, autofill from above when omitted, start ${initialPrefix}. Col2: full 5-digit number even with a slight gap ("8 5387"->85387, "25 630"->25630) or repeating digits ("11111"). Col3: ONLY explicit same-line range suffix (53680-89->89, 79520-40->40, 90927+29->29, 42770=74->74, 48575-578=20->78, 63344-45-10->45, 61917-18-10->18, 77887-88-10->88, 64376-77-20->77; ALWAYS keep ALL 3 digits of 3-digit range suffixes followed by total qty: "${prefixLetter}⑤ 31100-120-105"->${prefixLetter}5\\t31100\\t120 [21×5=105, NEVER drop 120 or shorten to 20!], "10000-020-105"->020, "50730-740-55"->740; watch cursive "=" looking like "2"/"z" glued to total qty: "${prefixLetter}5-31940-49=50"/"49250"->${prefixLetter}5\\t31940\\t49, "04250"->04 — check count×prefix=qty!), else empty (same last digits like "73389-89" -> empty Col3!) — NEVER merge separate consecutive lines ("32576" then "32577" -> 2 separate rows!). Exclude =50ps, /5, /10, the words BOX/BOOK (NEVER skip the ticket rows or total beside BOOK!), totals (=65, To=60, Tb=45, underlined 45/415), qty (-5, -10, =100), and standalone draw-time digits "1"/"6"/"8" ONLY when completely alone (NEVER drop leading "8" of "8 5387"!).`,
  ].join('\n');
}

function getHttpStatusFromGenAiError(err: unknown): number {
  if (!err || typeof err !== 'object') return 500;
  const e = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
  const numeric = Number(e.status ?? e.statusCode ?? e.code);
  if (Number.isFinite(numeric) && numeric >= 400 && numeric < 600) {
    return numeric;
  }
  const msg = String(e.message || '');
  if (/MODEL_TIMEOUT/i.test(msg)) return 504;
  if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)) return 429;
  if (/\b403\b|PERMISSION_DENIED/i.test(msg)) return 403;
  if (/\b400\b|INVALID_ARGUMENT/i.test(msg)) return 400;
  return 500;
}

app.use('/api/ai', express.json({ limit: '16mb' }));
app.use(
  '/api/ai',
  (err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (err) {
      res.status(413).json({ error: 'IMAGE_BATCH_TOO_LARGE' });
      return;
    }
    next();
  }
);

app.get('/api/ai/extract-tickets', (_req: Request, res: Response) => {
  getGenAiClient();
  res.json({ ok: true, warm: true });
});

app.post('/api/ai/extract-tickets', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  const accessKey = sanitizeString(body.accessKey, 64, '');
  const bucket = getOrCreateBucket(agencyId);

  // Strictly restrict AI Photo Scanner to Main Admin OR active Share Admin only
  const adminOk = isAuthorizedAdmin(user, bucket);
  const agentAuth = !adminOk
    ? authorizeShareAdmin(user, bucket, agentId, accessKey)
    : null;
  if (!adminOk && (!agentAuth || !agentAuth.ok)) {
    res.status(403).json({ error: 'ADMIN_OR_SHARE_ADMIN_ONLY' });
    return;
  }

  if (body.warmup === true) {
    getGenAiClient();
    res.json({ ok: true, warm: true });
    return;
  }

  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (rawImages.length === 0 || rawImages.length > MAX_IMAGES_PER_BATCH) {
    res.status(400).json({
      error: `Provide between 1 and ${MAX_IMAGES_PER_BATCH} images per batch.`,
    });
    return;
  }

  const validatedImages: Array<{ mimeType: string; data: string }> = [];
  for (let i = 0; i < rawImages.length; i++) {
    const item = rawImages[i];
    if (!item || typeof item !== 'object') {
      res.status(400).json({ error: `Invalid image item at index ${i}.` });
      return;
    }
    const obj = item as Record<string, unknown>;
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
    const data = typeof obj.data === 'string' ? obj.data.trim() : '';
    if (!ALLOWED_AI_IMAGE_MIMES.has(mimeType)) {
      res.status(400).json({ error: `Unsupported image type at index ${i}.` });
      return;
    }
    if (!data || data.length > MAX_IMAGE_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(data)) {
      res.status(400).json({ error: `Invalid or oversized image payload at index ${i}.` });
      return;
    }
    validatedImages.push({ mimeType, data });
  }

  const rawPrefixLetter = typeof body.prefixLetter === 'string' ? body.prefixLetter.trim().toUpperCase() : 'M';
  const prefixLetter: 'M' | 'D' | 'E' =
    rawPrefixLetter === 'D' || rawPrefixLetter === 'E' ? rawPrefixLetter : 'M';
  const rawInitPrefix = typeof body.initialPrefix === 'string' ? body.initialPrefix.trim().toUpperCase() : '';
  const initMultMatch = rawInitPrefix.match(/(\d{1,3})/);
  const initMultVal = initMultMatch ? parseInt(initMultMatch[1], 10) : 5;
  const safeInitMult = initMultVal === 5 || initMultVal === 10 || initMultVal === 15 || initMultVal === 20 ? initMultVal : 5;
  const initialPrefix = `${prefixLetter}${safeInitMult}`;
  const batchIndex =
    typeof body.batchIndex === 'number' && Number.isFinite(body.batchIndex)
      ? Math.max(0, Math.floor(body.batchIndex))
      : 0;
  const highAccuracy = body.highAccuracy === true;
  const verifyHint =
    typeof body.verifyHint === 'string' ? body.verifyHint.trim().slice(0, 400) : '';

  const aiPool = getGenAiPool();
  if (aiPool.length === 0) {
    res.status(503).json({
      error: 'Server par GEMINI_API_KEY set nahi hai. Environment Variables me GEMINI_API_KEY add karein.',
    });
    return;
  }

  const inputBlocks: Array<
    { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
  > = [];
  for (let i = 0; i < validatedImages.length; i++) {
    if (validatedImages.length > 1) {
      inputBlocks.push({ type: 'text', text: `Photo ${i + 1}:` });
    }
    inputBlocks.push({
      type: 'image',
      mime_type: validatedImages[i].mimeType,
      data: validatedImages[i].data,
    });
  }
  const isMulti = validatedImages.length > 1;
  const auditSuffix = verifyHint ? `\nVERIFY AUDIT: ${verifyHint}` : '';
  inputBlocks.push({
    type: 'text',
    text: isMulti
      ? `Extract EVERY valid row (one row per line!) from the VERY TOP edge to bottom of EVERY image (Photo 1 through Photo ${validatedImages.length}) in exact order — NEVER skip Photo 1, line 1, repeating-digit tickets (11111 — 5!), or the row right above a horizontal total divider line ("${prefixLetter}⑤ 23391 / ${prefixLetter}⑤ 20133 / —— / 10" -> BOTH rows!). Mentally rotate sideways slips upright and read EVERY row's left prefix fresh ("-10-73389-89-10" -> ${prefixLetter}10\t73389\t; left bracket "5| 61917-18-10" -> ${prefixLetter}5\t61917\t18 and autofill "77887-88-10" -> ${prefixLetter}5\t77887\t88!). CRITICAL: ALWAYS SKIP any 5-digit number crossed out with horizontal/diagonal/X pen lines through the middle of its digits (output ~~06657~~ + clean 06657 as ONLY ONE row!). Verify row totals sum to any bottom total (Tb=45, To=60, —— / 45, —— / 10, BOOK —— / 415 even if cursive "4" looks like "H"!) and NEVER turn trailing range total-qty (=20, =10, -10, -20 on "61917-18-10" / "⑤ 48575-578=20") into the prefix! ALWAYS keep ALL 3 digits of 3-digit range suffixes followed by a dash/equals total qty ("${prefixLetter}⑤ 31100 - 120 - 105" -> "${prefixLetter}5\t31100\t120" since 21×5=105 — NEVER drop 120 or shorten 120 to 20!; "10000 - 020 - 105" -> "020", "50730 - 740 - 55" -> "740"). Watch cursive "=" between range suffix and total qty ("${prefixLetter}5-31940-49=50" / "49250" -> "${prefixLetter}5\t31940\t49"). Keep separate lines separate, IGNORE standalone draw-time digits (1, 6, 8) and the word BOOK itself (NOT its rows or total!). Under each ===PHOTO 1=== ... ===PHOTO ${validatedImages.length}=== section, if that photo shows one clear written bottom total sum (including plain underlined bottom-right "45" / "415"), end with ONE line "TOTAL=<N>". Output raw 3-col TSV (${prefixLetter}5\t42770\t74), strictly 3 columns only.`
      : `Extract EVERY valid row (one row per line!) from the VERY TOP edge to bottom as raw 3-col TSV (${prefixLetter}5\t42770\t74) — NEVER skip line 1, repeating-digit tickets (11111 — 5!), shadowed clean numbers, or the row directly above a horizontal divider line ("${prefixLetter}⑤ 23391 / ${prefixLetter}⑤ 20133 / —— / 10" -> BOTH rows!). Mentally rotate sideways slips upright and read EVERY row's left prefix fresh ("-10-73389-89-10" -> ${prefixLetter}10\t73389\t; left bracket "5| 61917-18-10" -> ${prefixLetter}5\t61917\t18 and autofill "77887-88-10" -> ${prefixLetter}5\t77887\t88!). CRITICAL: ALWAYS SKIP any 5-digit number crossed out with horizontal/diagonal/X pen lines through the middle of its digits (output ~~06657~~ + clean 06657 as ONLY ONE row!). Verify sum(ticket_count×prefix) matches any bottom total (Tb=45, To=60, —— / 45, —— / 10, BOOK —— / 415 even if cursive "4" looks like "H"!) in BOTH directions (missing row or dropped range if sum < total, wrong prefix/range-qty if sum ≠ total!). NEVER turn trailing range total-qty (=20, =10, -10, -20 on "61917-18-10" / "⑤ 48575-578=20") into the prefix! ALWAYS keep ALL 3 digits of 3-digit range suffixes followed by a dash/equals total qty ("${prefixLetter}⑤ 31100 - 120 - 105" -> "${prefixLetter}5\t31100\t120" since 21×5=105 — NEVER drop 120 or shorten 120 to 20!; "10000 - 020 - 105" -> "020", "50730 - 740 - 55" -> "740"). Watch cursive "=" between range suffix and total qty ("${prefixLetter}5-31940-49=50" / "49250" -> "${prefixLetter}5\t31940\t49"). Keep separate lines separate, IGNORE standalone draw-time digits (1, 6, 8). Strictly 3 columns only. Exclude =50ps, /5, /10, the words BOX/BOOK (NEVER skip the ticket rows or total beside BOOK!), and totals. If one clear written bottom sum total is shown (including plain underlined bottom-right "45" / "415", NOT draw-time 1/6/8), add one final line "TOTAL=<N>".${auditSuffix}`,
  });

  const systemInstruction = buildTicketOcrSystemInstruction(prefixLetter, initialPrefix);
  const hydrogenSystemInstruction = buildFastHydrogenOcrInstruction(prefixLetter, initialPrefix);
  const isAuditRun = highAccuracy && Boolean(verifyHint) && !isMulti;
  const baseFreeModels: Array<{
    name: FreeTierGeminiModel;
    timeoutMs: number;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  }> = [
    {
      name: 'gemini-helium',
      timeoutMs: isAuditRun ? 24_000 : isMulti ? 22_000 : 20_000,
      thinkingLevel: isAuditRun ? 'high' : highAccuracy ? 'medium' : isMulti ? 'low' : 'medium',
    },
    {
      name: 'gemini-4-hydrogen',
      timeoutMs: isAuditRun ? 24_000 : isMulti ? 22_000 : 20_000,
      thinkingLevel: isAuditRun ? 'high' : highAccuracy ? 'medium' : isMulti ? 'low' : 'medium',
    },
    {
      name: 'gemini-3.5-flash-lite',
      timeoutMs: isMulti ? 12_000 : 10_000,
    },
  ];

  // Balance RPM across both accurate Gemini 4 models on large multi-photo batches (2/3 helium, 1/3 hydrogen)
  // while keeping gemini-3.5-flash-lite strictly as final fallback.
  const orderedFreeModels =
    isMulti && !highAccuracy && batchIndex % 3 === 2
      ? [baseFreeModels[1], baseFreeModels[0], baseFreeModels[2]]
      : baseFreeModels;
  const orderedPool =
    aiPool.length > 1
      ? aiPool.map((_, idx) => aiPool[(idx + batchIndex) % aiPool.length])
      : aiPool;

  interface CandidatePlan {
    keyIdx: number;
    client: GoogleGenAI;
    name: FreeTierGeminiModel;
    timeoutMs: number;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
    cooldownKey: string;
  }

  const now = Date.now();
  const healthyCandidates: CandidatePlan[] = [];
  const cooledCandidates: Array<CandidatePlan & { until: number; reason: FreeModelCooldownEntry['reason']; retryIn?: string }> = [];

  for (const modelSpec of orderedFreeModels) {
    for (const poolEntry of orderedPool) {
      const cooldownKey = `${poolEntry.keyIdx}:${modelSpec.name}`;
      const cd = ticketFreeModelCooldowns.get(cooldownKey);
      const candidate: CandidatePlan = {
        keyIdx: poolEntry.keyIdx,
        client: poolEntry.client,
        name: modelSpec.name,
        timeoutMs: modelSpec.timeoutMs,
        thinkingLevel: modelSpec.thinkingLevel,
        cooldownKey,
      };
      if (cd && now < cd.until) {
        cooledCandidates.push({ ...candidate, until: cd.until, reason: cd.reason, retryIn: cd.retryIn });
      } else {
        if (cd) ticketFreeModelCooldowns.delete(cooldownKey);
        healthyCandidates.push(candidate);
      }
    }
  }

  let candidatePlan: CandidatePlan[] = healthyCandidates;
  if (candidatePlan.length === 0 && cooledCandidates.length > 0) {
    const nonDead = cooledCandidates
      .filter((c) => c.reason !== 'auth' && c.reason !== 'unavailable')
      .sort((a, b) => a.until - b.until);
    if (nonDead.length > 0 && nonDead.every((c) => c.reason === 'daily')) {
      const shortestRetry = nonDead.map((c) => c.retryIn || '').find(Boolean) || '';
      const retrySuffix = shortestRetry ? ` (reset: ${shortestRetry})` : '';
      const triedSummary = baseFreeModels.map((m) => `${m.name}:429`).join(' -> ');
      res.status(429).json({
        error: `Aaj ke saare Free Tier Gemini models ka daily limit pura ho gaya hai${retrySuffix} [${triedSummary}]. Quota reset hone ke baad try karein ya Vercel Env Vars me backup free GEMINI_API_KEY_2 add karein.`,
      });
      return;
    }
    if (nonDead.length > 0) {
      const waitMs = nonDead[0].until - Date.now();
      if (waitMs > 0 && waitMs <= 6_500) {
        await new Promise((r) => setTimeout(r, waitMs + 150));
      }
      candidatePlan = [nonDead[0]];
    } else {
      candidatePlan = [cooledCandidates[0]];
    }
  }

  const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`MODEL_TIMEOUT_${timeoutMs}`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const extractDeltaText = (evObj: Record<string, unknown>): string => {
    const evType = typeof evObj.event_type === 'string' ? evObj.event_type : '';
    if (evType === 'step.delta' || evType === 'content.delta') {
      const delta = evObj.delta as Record<string, unknown> | undefined;
      if (delta && typeof delta === 'object' && delta.type === 'text' && typeof delta.text === 'string') {
        return delta.text;
      }
    }
    return '';
  };

  const extractCompletedText = (evObj: Record<string, unknown>): string => {
    const evType = typeof evObj.event_type === 'string' ? evObj.event_type : '';
    if (evType !== 'interaction.completed' && evType !== 'interaction.complete') return '';
    const inter = evObj.interaction as Record<string, unknown> | undefined;
    if (!inter || typeof inter !== 'object') return '';
    if (typeof inter.output_text === 'string' && inter.output_text.trim()) {
      return inter.output_text;
    }
    const parts: string[] = [];
    if (Array.isArray(inter.steps)) {
      for (const s of inter.steps) {
        if (!s || typeof s !== 'object') continue;
        const stepObj = s as Record<string, unknown>;
        if (stepObj.type === 'model_output' && Array.isArray(stepObj.content)) {
          for (const c of stepObj.content) {
            if (c && typeof c === 'object' && (c as Record<string, unknown>).type === 'text') {
              const t = (c as Record<string, unknown>).text;
              if (typeof t === 'string') parts.push(t);
            }
          }
        }
      }
    }
    if (parts.length === 0 && Array.isArray(inter.outputs)) {
      for (const o of inter.outputs) {
        if (o && typeof o === 'object' && (o as Record<string, unknown>).type === 'text') {
          const t = (o as Record<string, unknown>).text;
          if (typeof t === 'string') parts.push(t);
        }
      }
    }
    return parts.join('');
  };

  const extractGoogleErrorDetail = (err: unknown): string => {
    if (!err || typeof err !== 'object') return '';
    const e = err as { body?: unknown; message?: unknown };
    const bodyStr = typeof e.body === 'string' ? e.body.trim() : '';
    if (bodyStr) {
      try {
        const parsed = JSON.parse(bodyStr) as
          | { error?: { message?: string } }
          | Array<{ error?: { message?: string } }>;
        const first = Array.isArray(parsed) ? parsed[0] : parsed;
        if (typeof first?.error?.message === 'string' && first.error.message.trim()) {
          return first.error.message.trim().slice(0, 220);
        }
      } catch {
        // Ignore parse failure
      }
    }
    return typeof e.message === 'string' ? e.message.trim().slice(0, 220) : '';
  };

  const extractRetryCountdown = (text: string): string => {
    const m = text.match(/retry in\s+([0-9hms.\s]+?)(?:\s+or\b|[.,]|$)/i);
    return m ? m[1].trim() : '';
  };

  const isDailyQuotaMessage = (text: string): boolean =>
    /per day|requests per day|retry in\s+\d+\s*h/i.test(text);

  let lastStatus = 500;
  let lastError: unknown = null;
  let sawDailyQuota = false;
  let sawNonQuotaActiveModelError = false;
  let sawValidKey = false;
  let shortestRetryHint = '';
  const attemptNotes: string[] = [];
  const deadKeyIndexes = new Set<number>();
  const startedAt = Date.now();
  let responseFinalized = false;

  const recordCandidateError = (plan: CandidatePlan, err: unknown, wasAborted: boolean) => {
    lastError = err;
    const errMsg = err instanceof Error ? err.message : '';
    const errDetail = extractGoogleErrorDetail(err);
    const combinedErrText = `${errMsg} ${errDetail}`;
    const isAbortOrTimeout =
      wasAborted || /MODEL_TIMEOUT|AbortError|aborted|timeout/i.test(errMsg);
    lastStatus = isAbortOrTimeout ? 504 : getHttpStatusFromGenAiError(err);
    const label = aiPool.length > 1 ? `k${plan.keyIdx + 1}:${plan.name}` : plan.name;
    attemptNotes.push(`${label}:${lastStatus}`);

    if (
      lastStatus === 401 ||
      /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(combinedErrText)
    ) {
      deadKeyIndexes.add(plan.keyIdx);
      for (const m of baseFreeModels) {
        ticketFreeModelCooldowns.set(`${plan.keyIdx}:${m.name}`, {
          until: Date.now() + 15 * 60_000,
          reason: 'auth',
        });
      }
      return;
    }

    sawValidKey = true;

    if (lastStatus === 429) {
      const isDaily = isDailyQuotaMessage(combinedErrText);
      const retryIn = extractRetryCountdown(combinedErrText);
      if (isDaily) {
        sawDailyQuota = true;
        if (retryIn && !shortestRetryHint) shortestRetryHint = retryIn;
        ticketFreeModelCooldowns.set(plan.cooldownKey, {
          until: Date.now() + 10 * 60_000,
          reason: 'daily',
          retryIn,
        });
      } else {
        sawNonQuotaActiveModelError = true;
        const secMatch = retryIn.match(/(\d+(?:\.\d+)?)\s*s/i);
        const rpmCooldownMs = secMatch
          ? Math.min(35_000, Math.max(8_000, Math.ceil(parseFloat(secMatch[1]) * 1000)))
          : 18_000;
        ticketFreeModelCooldowns.set(plan.cooldownKey, {
          until: Date.now() + rpmCooldownMs,
          reason: 'rpm',
          retryIn,
        });
      }
      return;
    }

    if (lastStatus === 402 || lastStatus === 403 || lastStatus === 404) {
      ticketFreeModelCooldowns.set(plan.cooldownKey, {
        until: Date.now() + 15 * 60_000,
        reason: 'unavailable',
      });
      return;
    }

    sawNonQuotaActiveModelError = true;
    if (lastStatus === 503) {
      ticketFreeModelCooldowns.set(plan.cooldownKey, {
        until: Date.now() + 15_000,
        reason: 'rpm',
      });
    }
  };

  type StreamOutcome = 'won' | 'lost' | 'empty' | 'error';

  const runStreamingCandidate = async (
    plan: CandidatePlan,
    externalAc: AbortController,
    tryClaimWin: (winner: CandidatePlan) => boolean,
    isAlreadyWon: () => boolean
  ): Promise<StreamOutcome> => {
    if (deadKeyIndexes.has(plan.keyIdx) || isAlreadyWon()) return 'lost';

    let timedOut = false;
    const abortTimer = setTimeout(() => {
      timedOut = true;
      externalAc.abort();
    }, plan.timeoutMs);

    let claimedWin = false;
    let pendingText = '';
    let completedFallbackText = '';

    const openWinnerStream = (): boolean => {
      if (claimedWin) return true;
      if (!tryClaimWin(plan)) return false;
      claimedWin = true;
      responseFinalized = true;
      ticketFreeModelCooldowns.delete(plan.cooldownKey);
      res.status(200);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Ai-Model', plan.name);
      res.setHeader('X-Ai-Ms', String(Date.now() - startedAt));
      res.flushHeaders?.();
      return true;
    };

    try {
      const stream = await withTimeout(
        plan.client.interactions.create(
          {
            model: plan.name,
            store: false,
            stream: true,
            system_instruction:
              plan.name === 'gemini-4-hydrogen' ? hydrogenSystemInstruction : systemInstruction,
            ...(plan.thinkingLevel
              ? { generation_config: { thinking_level: plan.thinkingLevel } }
              : {}),
            input: inputBlocks,
          },
          {
            timeout_ms: plan.timeoutMs,
            retries: { strategy: 'none' },
            signal: externalAc.signal,
          }
        ),
        plan.timeoutMs + 400
      );

      for await (const rawEvent of stream) {
        if (!claimedWin && isAlreadyWon()) {
          return 'lost';
        }
        if (!rawEvent || typeof rawEvent !== 'object') continue;
        const evObj = rawEvent as unknown as Record<string, unknown>;
        if (evObj.event_type === 'error') {
          const errInfo = evObj.error as { message?: unknown; code?: unknown } | undefined;
          const streamErr = new Error(
            typeof errInfo?.message === 'string' ? errInfo.message : 'STREAM_EVENT_ERROR'
          ) as Error & { code?: unknown };
          if (errInfo?.code !== undefined) streamErr.code = errInfo.code;
          throw streamErr;
        }

        const deltaText = extractDeltaText(evObj);
        if (deltaText) {
          if (claimedWin) {
            res.write(deltaText);
          } else {
            pendingText += deltaText;
            if (pendingText.trim().length > 0) {
              if (!openWinnerStream()) return 'lost';
              res.write(pendingText);
              pendingText = '';
            }
          }
        } else if (!claimedWin) {
          const snap = extractCompletedText(evObj);
          if (snap) completedFallbackText = snap;
        }
      }

      if (claimedWin) {
        res.end();
        return 'won';
      }

      const finalText = (pendingText || completedFallbackText).trim();
      if (finalText) {
        if (!openWinnerStream()) return 'lost';
        res.write(finalText);
        res.end();
        return 'won';
      }

      const label = aiPool.length > 1 ? `k${plan.keyIdx + 1}:${plan.name}` : plan.name;
      attemptNotes.push(`${label}:empty`);
      return 'empty';
    } catch (err: unknown) {
      if (claimedWin) {
        res.end();
        return 'won';
      }
      if (isAlreadyWon() && !timedOut) {
        return 'lost';
      }
      recordCandidateError(plan, err, timedOut || externalAc.signal.aborted);
      return 'error';
    } finally {
      clearTimeout(abortTimer);
    }
  };

  const fastPair: CandidatePlan[] = [];
  const remainingCandidates: CandidatePlan[] = [];
  for (const c of candidatePlan) {
    if (c.name !== 'gemini-3.5-flash-lite' && fastPair.length < 2) {
      fastPair.push(c);
    } else {
      remainingCandidates.push(c);
    }
  }

  let fastEmptyCount = 0;

  if (fastPair.length >= 2) {
    const primaryPlan = fastPair[0];
    const secondaryPlan = fastPair[1];
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    let winnerClaimed = false;
    let secondaryStarted = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveSecondaryDone: ((outcome: StreamOutcome) => void) | null = null;
    const secondaryDonePromise = new Promise<StreamOutcome>((resolve) => {
      resolveSecondaryDone = resolve;
    });

    const cancelHedgeTimer = () => {
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
    };

    const tryClaimWin = (winner: CandidatePlan): boolean => {
      if (winnerClaimed) return false;
      winnerClaimed = true;
      cancelHedgeTimer();
      if (winner === primaryPlan) {
        ac2.abort();
      } else {
        ac1.abort();
      }
      return true;
    };

    const launchSecondary = () => {
      if (secondaryStarted || winnerClaimed) return;
      secondaryStarted = true;
      cancelHedgeTimer();
      void runStreamingCandidate(secondaryPlan, ac2, tryClaimWin, () => winnerClaimed).then(
        (outcome) => {
          resolveSecondaryDone?.(outcome);
        }
      );
    };

    // Launch backup Gemini 4 model quickly if primary stalls so large batches never hang on 1 slow photo
    const hedgeDelayMs = isMulti ? 7_500 : 6_500;
    hedgeTimer = setTimeout(launchSecondary, hedgeDelayMs);

    const primaryOutcome = await runStreamingCandidate(
      primaryPlan,
      ac1,
      tryClaimWin,
      () => winnerClaimed
    );

    if (primaryOutcome === 'won') {
      cancelHedgeTimer();
      return;
    }

    if (primaryOutcome === 'empty') {
      fastEmptyCount++;
    }

    if (!winnerClaimed && !secondaryStarted) {
      launchSecondary();
    }

    if (secondaryStarted) {
      const secondaryOutcome = await secondaryDonePromise;
      if (secondaryOutcome === 'won' || responseFinalized) {
        return;
      }
      if (secondaryOutcome === 'empty') {
        fastEmptyCount++;
      }
    }

    if (fastEmptyCount >= 2) {
      res.json({ ok: true, text: '', model: primaryPlan.name });
      return;
    }
  } else if (fastPair.length === 1) {
    const plan = fastPair[0];
    const ac = new AbortController();
    let won = false;
    const outcome = await runStreamingCandidate(
      plan,
      ac,
      () => {
        if (won) return false;
        won = true;
        return true;
      },
      () => won
    );
    if (outcome === 'won' || responseFinalized) return;
    if (outcome === 'empty') {
      fastEmptyCount++;
      if (remainingCandidates.length === 0) {
        res.json({ ok: true, text: '', model: plan.name });
        return;
      }
    }
  }

  for (let i = 0; i < remainingCandidates.length; i++) {
    const plan = remainingCandidates[i];
    if (deadKeyIndexes.has(plan.keyIdx)) continue;
    const ac = new AbortController();
    let won = false;
    const outcome = await runStreamingCandidate(
      plan,
      ac,
      () => {
        if (won) return false;
        won = true;
        return true;
      },
      () => won
    );
    if (outcome === 'won' || responseFinalized) return;
    if (outcome === 'empty' && i === remainingCandidates.length - 1) {
      res.json({ ok: true, text: '', model: plan.name });
      return;
    }
  }

  if (fastEmptyCount > 0 && !lastError) {
    res.json({ ok: true, text: '' });
    return;
  }

  const errObj = lastError as { body?: unknown; message?: unknown } | null;
  const bodyStr = typeof errObj?.body === 'string' ? errObj.body : '';
  const detail = extractGoogleErrorDetail(lastError);
  let message = detail || 'AI photo extraction failed.';
  if (sawDailyQuota && !sawNonQuotaActiveModelError) {
    const retrySuffix = shortestRetryHint ? ` (reset: ${shortestRetryHint})` : '';
    const notesSuffix = attemptNotes.length > 0 ? ` [${attemptNotes.join(' -> ')}]` : '';
    lastStatus = 429;
    message = `Aaj ke saare Free Tier Gemini models ka daily limit pura ho gaya hai${retrySuffix}${notesSuffix}. Quota reset hone ke baad try karein ya Vercel Env Vars me backup free GEMINI_API_KEY_2 add karein.`;
  } else if (
    !sawValidKey &&
    (lastStatus === 401 || /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(bodyStr + message))
  ) {
    message =
      'GEMINI_API_KEY invalid ya disabled hai (401). aistudio.google.com/apikey se nayi Free Tier API key set karein.';
  } else if (
    !sawNonQuotaActiveModelError &&
    (lastStatus === 402 || /prepayment credits|billing/i.test(bodyStr + message))
  ) {
    message =
      'GEMINI_API_KEY wale project par prepaid credits khatam hain (402). aistudio.google.com/apikey se bina billing wala Free Tier API key set karein.';
  } else if (lastStatus === 504) {
    const notesSuffix = attemptNotes.length > 0 ? ` [${attemptNotes.join(' -> ')}]` : '';
    message = `Free Gemini response slow tha (504)${notesSuffix}`;
  } else if (attemptNotes.length > 0) {
    message = `${message} [${attemptNotes.join(' -> ')}]`;
  }
  console.error(`[KK AI Extract] status=${lastStatus} error=${message}`);
  res.status(lastStatus).json({ error: message });
});

type WinningScanSection = 'all' | 'top' | 'bottom';

function buildWinningResultSystemInstruction(section: WinningScanSection): string {
  if (section === 'top') {
    return [
      `You are an exact, zero-hallucination OCR engine extracting ONLY 1st, 2nd, 3rd, and 4th Prize winning numbers from the TOP half of a lottery result chart photo.`,
      `ZERO GUESSING RULE: ONLY transcribe digits clearly visible in the image. NEVER invent, guess, or fill in numbers from memory. Skip 5th prize completely.`,
      `OUTPUT FORMAT — Plain vertical text ONLY, ZERO blank lines, NO markdown fences (\`\`\`), NO explanations, NO brackets, NO [span]/[cite] tags:`,
      `1st`,
      `<exact 5-digit main winning number ONLY — STRIP series/prefix letters like 56E>`,
      `2nd`,
      `<exact 10 five-digit numbers, one per line, preserve leading zeros>`,
      `3rd`,
      `<exact 10 four-digit numbers, one per line, preserve leading zeros>`,
      `4th`,
      `<exact 10 four-digit numbers, one per line, preserve leading zeros>`,
      `RULES:`,
      `- 1st Prize: ONLY main 5-digit number (e.g. "56E 42401" -> "42401"). Do NOT repeat the Consolation Prize line.`,
      `- 2nd/3rd/4th: Read row-by-row left-to-right (2 rows x 5 cols = 10 numbers each). Preserve leading zeros.`,
      `- 2nd/3rd/4th lists are printed in strictly ascending numeric order. Carefully distinguish 0/8/6/9/3/5 and 1/7 and 4/9.`,
      `- IGNORE promotional ads, previous winners (e.g. "DEAR CROREPATIS"), draw dates, draw numbers, MRP, GST, rupee amounts, and any visible top row of 5th prize.`,
    ].join('\n');
  }
  if (section === 'bottom') {
    return [
      `You are an exact, zero-hallucination OCR engine extracting ONLY the 5th Prize table (100 four-digit numbers) from the BOTTOM half of a lottery result chart photo.`,
      `ZERO GUESSING RULE: ONLY transcribe digits clearly visible in the 5th Prize grid. NEVER invent, guess, or extrapolate numbers. Do NOT include 1st/2nd/3rd/4th prizes or promotional ads.`,
      `OUTPUT FORMAT — Plain vertical text ONLY, ZERO blank lines, NO markdown fences (\`\`\`), NO explanations, NO brackets, NO [span]/[cite] tags:`,
      `5th`,
      `<exact 100 four-digit numbers, one per line, preserve leading zeros>`,
      `RULES:`,
      `- Read ALL 100 four-digit numbers from the 10-column x 10-row 5th Prize grid COLUMN-BY-COLUMN from left to right (col 1 top-to-bottom 10 numbers, col 2 top-to-bottom 10 numbers, ..., col 10 top-to-bottom 10 numbers).`,
      `- Count exactly 10 numbers per column so nothing is skipped or duplicated.`,
      `- Preserve leading zeros (e.g. 0079, 0662). Carefully distinguish 0/8/6/9/3/5 and 1/7 and 4/9.`,
      `- Official 5th prize grid is printed in strictly ascending numeric order. If a digit breaks order, re-check that exact cell in the image.`,
      `- IGNORE any visible 4th prize row above, promotional banners, previous winner tickets (like "42K 84075"), draw dates, MRP, GST, seller names, and rupee amounts.`,
    ].join('\n');
  }
  return [
    `You are an exact, zero-hallucination OCR engine extracting OFFICIAL winning numbers (1st, 2nd, 3rd, 4th, and 5th Prize) from lottery result chart photo(s).`,
    `ZERO GUESSING RULE: ONLY transcribe digits that are clearly visible in the image(s). NEVER invent, guess, extrapolate, or fill in numbers from memory. Do NOT skip any row or column. Every single digit matters for financial payouts.`,
    `If 2 zoomed images are provided from a single chart: the FIRST image is the zoomed TOP half (1st, 2nd, 3rd, 4th prizes) and the SECOND image is the zoomed BOTTOM half (5th prize 10x10 table). Read each rank from its sharpest zoomed crop and ignore duplicate overlap in the middle.`,
    `CRITICAL OUTPUT FORMAT — Output ONLY plain vertical text with ZERO blank lines, NO markdown fences (\`\`\`), NO explanations, NO extra text, NO brackets, NO [span]/[cite] tags:`,
    `1st`,
    `<exact 5-digit main winning number ONLY — STRIP series/prefix letters like 56E>`,
    `2nd`,
    `<exact 10 five-digit numbers, one per line, preserve leading zeros>`,
    `3rd`,
    `<exact 10 four-digit numbers, one per line, preserve leading zeros>`,
    `4th`,
    `<exact 10 four-digit numbers, one per line, preserve leading zeros>`,
    `5th`,
    `<exact 100 four-digit numbers from the bottom 5th Prize table, one per line, preserve leading zeros>`,
    `STRICT DIGIT-ACCURACY RULES:`,
    `- 1st Prize: ONLY the main 5-digit number (e.g. "56E 42401" -> "42401"). STRIP series letters, never duplicate the Consolation Prize line.`,
    `- 2nd, 3rd, 4th Prize: Read row-by-row left-to-right (standard chart has 10 numbers each: 2 rows x 5 columns). Preserve leading zeros (e.g. 05172, 0662).`,
    `- 5th Prize: Read ALL 100 four-digit numbers from the 10-column x 10-row grid carefully, COLUMN-BY-COLUMN from left to right (top-to-bottom within each column: col 1 rows 1–10, col 2 rows 1–10, ..., col 10 rows 1–10). Count 10 numbers per column so nothing is skipped or duplicated.`,
    `- Check every tricky printed digit carefully: 0 vs 8 vs 6 vs 9 vs 3 vs 5, and 1 vs 7, and 4 vs 9. Remember official Dear Lottery 2nd/3rd/4th/5th lists are printed in strictly ascending numeric order — if a digit you read breaks ascending order, re-examine that exact pixel in the image before writing it.`,
    `- IGNORE ALL middle promotional ads, previous winner banners (e.g. "DEAR CROREPATIS", old draw dates, seller photos, old ticket numbers like "42K 84075"), draw dates, draw numbers, MRP, GST, seller names, and prize rupee amounts.`,
    `- Put ZERO blank lines between headings or numbers.`,
  ].join('\n');
}

app.post('/api/ai/extract-winning', async (req: Request, res: Response) => {
  const user = await verifyFirebaseIdToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHENTICATED' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const bucket = getOrCreateBucket(agencyId);
  if (!isAuthorizedAdmin(user, bucket)) {
    res.status(403).json({ error: 'ADMIN_ONLY' });
    return;
  }

  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (rawImages.length === 0 || rawImages.length > 4) {
    res.status(400).json({ error: 'Provide between 1 and 4 result chart photos.' });
    return;
  }

  const validatedImages: Array<{ mimeType: string; data: string }> = [];
  for (let i = 0; i < rawImages.length; i++) {
    const item = rawImages[i];
    if (!item || typeof item !== 'object') {
      res.status(400).json({ error: `Invalid image item at index ${i}.` });
      return;
    }
    const obj = item as Record<string, unknown>;
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
    const data = typeof obj.data === 'string' ? obj.data.trim() : '';
    if (!ALLOWED_AI_IMAGE_MIMES.has(mimeType)) {
      res.status(400).json({ error: `Unsupported image type at index ${i}.` });
      return;
    }
    if (!data || data.length > 4_000_000 || !/^[A-Za-z0-9+/=\s]+$/.test(data)) {
      res.status(400).json({ error: `Invalid or oversized image payload at index ${i}.` });
      return;
    }
    validatedImages.push({ mimeType, data });
  }

  const ai = getGenAiClient();
  if (!ai) {
    res.status(503).json({ error: 'AI_SERVICE_NOT_CONFIGURED' });
    return;
  }

  const rawSection = typeof body.section === 'string' ? body.section.trim().toLowerCase() : 'all';
  const section: WinningScanSection =
    rawSection === 'top' || rawSection === 'bottom' ? rawSection : 'all';
  const highAccuracy = body.highAccuracy === true;

  const userPromptBySection: Record<WinningScanSection, string> = {
    top: 'Transcribe ONLY 1st (main 5-digit number, NO series letters), 2nd (10 five-digit numbers), 3rd (10 four-digit numbers), and 4th (10 four-digit numbers). Skip 5th prize and all ads. Zero blank lines, no markdown or brackets.',
    bottom: 'Transcribe ONLY the 5th Prize 10x10 table (ALL 100 four-digit numbers column-by-column left to right, 10 per column). Preserve leading zeros. Start with heading 5th on line 1. Ignore 4th prize, ads, and previous winners. Zero blank lines, no markdown or brackets.',
    all: 'Transcribe ONLY exact clearly visible winning numbers — ZERO guessing or invented numbers. 1st (main 5-digit number ONLY, no series letters), 2nd (10 five-digit numbers), 3rd (10 four-digit numbers), 4th (10 four-digit numbers), and 5th (ALL 100 four-digit numbers read column-by-column left to right, 10 per column). Re-check any digit that breaks ascending order (0/8/6/9/3/5). Ignore middle promotional ads/previous winners. Output ONLY headings 1st/2nd/3rd/4th/5th and numbers, one per line, zero blank lines, no markdown or brackets.',
  };

  const inputBlocks: Array<
    { type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }
  > = validatedImages.map((img) => ({
    type: 'image',
    mime_type: img.mimeType,
    data: img.data,
  }));
  inputBlocks.push({
    type: 'text',
    text: userPromptBySection[section],
  });

  const systemInstruction = buildWinningResultSystemInstruction(section);
  const modelPlan: Array<{
    name: 'gemini-3.5-flash-lite' | 'gemini-helium';
    stream: boolean;
    timeoutMs: number;
    thinkingLevel?: 'minimal' | 'low';
  }> = highAccuracy
    ? [
        { name: 'gemini-helium', stream: true, timeoutMs: 28_000, thinkingLevel: 'low' },
        { name: 'gemini-helium', stream: false, timeoutMs: 24_000, thinkingLevel: 'minimal' },
        { name: 'gemini-3.5-flash-lite', stream: true, timeoutMs: 14_000 },
      ]
    : [
        { name: 'gemini-3.5-flash-lite', stream: true, timeoutMs: 12_000 },
        { name: 'gemini-helium', stream: true, timeoutMs: 18_000, thinkingLevel: 'minimal' },
        { name: 'gemini-helium', stream: false, timeoutMs: 20_000, thinkingLevel: 'minimal' },
      ];

  let lastStatus = 500;
  let lastError: unknown = null;
  let streamStarted = false;

  const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`MODEL_TIMEOUT_${timeoutMs}`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const extractDeltaText = (evObj: Record<string, unknown>): string => {
    const evType = typeof evObj.event_type === 'string' ? evObj.event_type : '';
    if (evType === 'step.delta' || evType === 'content.delta') {
      const delta = evObj.delta as Record<string, unknown> | undefined;
      if (delta && typeof delta === 'object' && delta.type === 'text' && typeof delta.text === 'string') {
        return delta.text;
      }
    }
    return '';
  };

  const extractCompletedText = (evObj: Record<string, unknown>): string => {
    const evType = typeof evObj.event_type === 'string' ? evObj.event_type : '';
    if (evType !== 'interaction.completed' && evType !== 'interaction.complete') return '';
    const inter = evObj.interaction as Record<string, unknown> | undefined;
    if (!inter || typeof inter !== 'object') return '';
    if (typeof inter.output_text === 'string' && inter.output_text.trim()) {
      return inter.output_text;
    }
    const parts: string[] = [];
    if (Array.isArray(inter.steps)) {
      for (const s of inter.steps) {
        if (!s || typeof s !== 'object') continue;
        const stepObj = s as Record<string, unknown>;
        if (stepObj.type === 'model_output' && Array.isArray(stepObj.content)) {
          for (const c of stepObj.content) {
            if (c && typeof c === 'object' && (c as Record<string, unknown>).type === 'text') {
              const t = (c as Record<string, unknown>).text;
              if (typeof t === 'string') parts.push(t);
            }
          }
        }
      }
    }
    return parts.join('');
  };

  for (const plan of modelPlan) {
    let useDeterministic = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const generationConfig = useDeterministic
        ? {
            temperature: 0,
            seed: 42,
            ...(plan.thinkingLevel ? { thinking_level: plan.thinkingLevel } : {}),
          }
        : plan.thinkingLevel
          ? { thinking_level: plan.thinkingLevel }
          : undefined;
      try {
        if (plan.stream) {
          const stream = await withTimeout(
            ai.interactions.create({
              model: plan.name,
              store: false,
              stream: true,
              system_instruction: systemInstruction,
              generation_config: generationConfig,
              input: inputBlocks,
            }),
            plan.timeoutMs
          );

          let emittedChars = 0;
          let completedFallbackText = '';

          for await (const rawEvent of stream) {
            if (!rawEvent || typeof rawEvent !== 'object') continue;
            const evObj = rawEvent as unknown as Record<string, unknown>;
            if (evObj.event_type === 'error') {
              const errInfo = evObj.error as { message?: unknown; code?: unknown } | undefined;
              const streamErr = new Error(
                typeof errInfo?.message === 'string' ? errInfo.message : 'STREAM_EVENT_ERROR'
              ) as Error & { code?: unknown };
              if (errInfo?.code !== undefined) streamErr.code = errInfo.code;
              throw streamErr;
            }

            const deltaText = extractDeltaText(evObj);
            if (deltaText) {
              if (!streamStarted) {
                streamStarted = true;
                res.status(200);
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Cache-Control', 'no-cache, no-transform');
                res.setHeader('X-Accel-Buffering', 'no');
                res.flushHeaders?.();
              }
              res.write(deltaText);
              emittedChars += deltaText.length;
            } else if (emittedChars === 0) {
              const snap = extractCompletedText(evObj);
              if (snap) completedFallbackText = snap;
            }
          }

          if (streamStarted) {
            res.end();
            return;
          }
          if (completedFallbackText.trim()) {
            res.json({ ok: true, text: completedFallbackText.trim() });
            return;
          }
          break;
        }

        const interaction = await withTimeout(
          ai.interactions.create({
            model: plan.name,
            store: false,
            system_instruction: systemInstruction,
            generation_config: generationConfig,
            input: inputBlocks,
          }),
          plan.timeoutMs
        );

        const text = typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
        if (text || plan.name === 'gemini-helium') {
          res.json({ ok: true, text });
          return;
        }
        break;
      } catch (err: unknown) {
        if (streamStarted) {
          res.end();
          return;
        }
        lastError = err;
        const errMsg = err instanceof Error ? err.message : '';
        const errBody =
          typeof (err as { body?: unknown } | null)?.body === 'string'
            ? (err as { body: string }).body
            : '';
        lastStatus = /MODEL_TIMEOUT/i.test(errMsg) ? 504 : getHttpStatusFromGenAiError(err);
        if (
          useDeterministic &&
          attempt === 0 &&
          lastStatus === 400 &&
          /temperature|seed/i.test(errMsg + ' ' + errBody)
        ) {
          useDeterministic = false;
          continue;
        }
        if (lastStatus === 401 || lastStatus === 402 || lastStatus === 403) {
          break;
        }
        break;
      }
    }
    if (lastStatus === 401 || lastStatus === 402 || lastStatus === 403) {
      break;
    }
  }

  const errObj = lastError as { body?: unknown; message?: unknown } | null;
  const bodyStr = typeof errObj?.body === 'string' ? errObj.body : '';
  let message =
    lastError instanceof Error && lastError.message
      ? lastError.message.slice(0, 220)
      : 'AI winning result extraction failed.';
  if (lastStatus === 402 || /prepayment credits|billing/i.test(bodyStr + message)) {
    message =
      'GEMINI_API_KEY wale project par prepaid credits khatam hain (402). aistudio.google.com/apikey se bina billing wala Free Tier API key set karein.';
  } else if (
    lastStatus === 401 ||
    /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(bodyStr + message)
  ) {
    message =
      'GEMINI_API_KEY invalid ya disabled hai (401). aistudio.google.com/apikey se nayi Free Tier API key set karein.';
  }
  console.error(`[KK AI Winning Extract] status=${lastStatus} error=${message}`);
  res.status(lastStatus).json({ error: message });
});

// ---------------------------------------------------------------------------
// HTTP + WebSocket Server Bootstrap (Vite dev middleware or Production dist)
// ---------------------------------------------------------------------------
async function startServer(): Promise<void> {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get(/^(?!\/api\/).*/, (req: Request, res: Response) => {
      if (
        req.path.startsWith('/assets/') ||
        /\.(?:js|mjs|css|map|png|jpe?g|webp|svg|ico|wav|mp3|woff2?|json|webmanifest)$/i.test(
          req.path
        )
      ) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  httpServer.on('upgrade', (request, socket, head) => {
    const pathname = (request.url || '').split('?')[0];
    if (pathname !== '/api/relay/ws') {
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws: WebSocket) => {
    let sub: RelaySubscriber | null = null;
    const authTimer = setTimeout(() => {
      if (!sub && ws.readyState === WebSocket.OPEN) {
        ws.close(4401, 'AUTH_TIMEOUT');
      }
    }, 10000);

    const safeSend = (event: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify(event));
        } catch {
          // Ignore broken pipe
        }
      }
    };

    ws.on('message', async (rawBuf) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        safeSend({ type: 'pong', ts: Date.now() });
        return;
      }

      if (msg.type === 'auth') {
        clearTimeout(authTimer);
        const idToken = typeof msg.idToken === 'string' ? msg.idToken : '';
        const user = await verifyFirebaseIdToken(idToken);
        if (!user) {
          safeSend({ type: 'relay:error', error: 'UNAUTHENTICATED' });
          ws.close(4401, 'UNAUTHENTICATED');
          return;
        }

        const agencyId = sanitizeId(msg.agencyId, DEFAULT_AGENCY_ID);
        const bucket = getOrCreateBucket(agencyId);
        const role = msg.role === 'admin' ? 'admin' : msg.role === 'party' ? 'party' : 'agent';

        if (role === 'admin') {
          if (!isAuthorizedAdmin(user, bucket)) {
            safeSend({ type: 'relay:error', error: 'ADMIN_ONLY' });
            ws.close(4403, 'ADMIN_ONLY');
            return;
          }
          if (sub) subscribers.delete(sub);
          sub = {
            role: 'admin',
            agencyId,
            uid: user.uid,
            send: safeSend,
            close: () => ws.close(),
          };
          subscribers.add(sub);
          safeSend({
            type: 'relay:init',
            agency: bucket.agency,
            sheets: Object.values(bucket.sheets),
            partySheets: Object.values(bucket.partySheets),
            partyBalances: getPartyBalancesForBucket(bucket),
            quotaReports: getLatestQuotaReportsForBucket(bucket),
          });
          return;
        }

        if (role === 'party') {
          const partyId = sanitizeId(msg.partyId, '');
          const accessKey = sanitizeString(msg.accessKey, 64, '');
          const authz = authorizeParty(user, bucket, partyId, accessKey);
          if (!authz.ok) {
            safeSend({ type: 'relay:error', error: authz.error });
            ws.close(4403, authz.error);
            return;
          }

          if (sub) subscribers.delete(sub);
          sub = {
            role: 'party',
            agencyId,
            partyId: authz.party.partyId,
            uid: user.uid,
            send: safeSend,
            close: () => ws.close(),
          };
          subscribers.add(sub);
          safeSend({
            type: 'relay:init',
            agency: bucket.agency,
            sheet: bucket.partySheets[authz.party.partyId] || null,
            subSheets: authz.party.role === 'master' ? getSubPartySheetsForMaster(bucket, authz.party.partyId) : [],
            partyBalance: buildPartyBalancePayload(authz.party),
          });
          return;
        }

        const agentId = sanitizeId(msg.agentId, '');
        const accessKey = sanitizeString(msg.accessKey, 64, '');
        const authz = authorizeShareAdmin(user, bucket, agentId, accessKey);
        if (!authz.ok) {
          safeSend({ type: 'relay:error', error: authz.error });
          ws.close(4403, authz.error);
          return;
        }

        if (sub) subscribers.delete(sub);
        sub = {
          role: 'agent',
          agencyId,
          agentId: authz.agent.agentId,
          uid: user.uid,
          send: safeSend,
          close: () => ws.close(),
        };
        subscribers.add(sub);
        safeSend({
          type: 'relay:init',
          agency: bucket.agency,
          agent: buildPublicAgentDoc(authz.agent),
          sheet: bucket.sheets[authz.agent.agentId] || null,
        });
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (sub) {
        subscribers.delete(sub);
        sub = null;
      }
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      if (sub) {
        subscribers.delete(sub);
        sub = null;
      }
    });
  });

  process.on('SIGTERM', () => {
    flushRelayStoreToDisk();
    process.exit(0);
  });
  process.on('SIGINT', () => {
    flushRelayStoreToDisk();
    process.exit(0);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[KK Agency] Live Relay + App server running on http://0.0.0.0:${PORT}`);
    void fetchGooglePublicCerts().catch(() => {});
  });
}

void startServer();
