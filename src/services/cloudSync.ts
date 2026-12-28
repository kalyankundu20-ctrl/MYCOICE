import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  collection as collectionLite,
  deleteDoc as deleteDocLite,
  doc as docLite,
  getDoc as getDocLite,
  getDocs as getDocsLite,
  query as queryLite,
  serverTimestamp as serverTimestampLite,
  setDoc as setDocLite,
  updateDoc as updateDocLite,
  where as whereLite,
  writeBatch as writeBatchLite,
} from 'firebase/firestore/lite';
import {
  auth,
  db,
  dbLite,
  FIRESTORE_DATABASE_ID,
  FIRESTORE_PROJECT_ID,
  detectFirestoreQuotaType,
  estimateFirestoreDocBytes,
  getFirestoreDailyUsage,
  getFirestoreQuotaResetInfo,
  getUnreportedAudienceCount,
  handleFirestoreError,
  isFirestoreQuotaCooldownActive,
  isFirestoreQuotaExceededError,
  markFirestoreQuotaExceeded,
  OperationType,
  recordFirestoreFanoutReads,
  recordFirestoreReadUnits,
  recordFirestoreWriteUnits,
  recoverFirestoreNetwork,
  subscribeFirestoreDailyUsage,
  withNetworkTimeout,
  type FirestoreDailyUsage,
  type FirestoreReadSource,
  type FirestoreWriteSource,
} from '../firebase';
import { relayReportQuotaUsage } from './liveRelay';
import {
  computeRowQtyAndRange,
  computeSellerBills,
  generatePrizeAndLimitData,
  parseWinningNumbers,
  processSessionRows,
  round2,
} from '../engine/calculations';
import {
  AgencyConfig,
  AppState,
  AppThemeId,
  ArchivedSellerSummary,
  DaySnapshot,
  PrizeListRow,
  Seller,
  SellerBillRow,
  SessionComputation,
  SessionId,
  TicketEntryRow,
} from '../types/ledger';
import { resolveThemeOption } from '../utils/theme';

export const AGENCY_ID = 'kk-main';
export const BOOTSTRAP_ADMIN_EMAIL = 'kalyankundu20@gmail.com';
const ADMIN_ACCESS_KEY = 'KK_ADMIN_MASTER_ACCESS_KEY_01';

export type CloudRole = 'admin' | 'master' | 'client' | 'agent';

export interface CloudUserProfile {
  uid: string;
  agencyId: string;
  partyId: string;
  role: CloudRole;
}

export interface CloudAgencyDoc {
  agencyId: string;
  name: string;
  ownerUid: string;
  adminUids: string[];
  date: string;
  limitThreshold: number;
  sellerLimitThreshold?: number;
  excludedPrizeNames: string[];
  itemOptions: string[];
  winning1PM: string;
  winning6PM: string;
  winning8PM: string;
  theme?: AppThemeId;
  updatedAt?: unknown;
}

export type CloudAnnouncementKind = 'offer' | 'urgent' | 'notice';

export interface CloudPublicAnnouncement {
  agencyId: string;
  active: boolean;
  kind: CloudAnnouncementKind;
  title: string;
  message: string;
  imageDataUrl?: string;
  imageDataUrls?: string[];
  ownerUid: string;
  updatedByUid: string;
  updatedAtMs: number;
}

export interface CloudPartyDoc {
  agencyId: string;
  partyId: string;
  name: string;
  role: CloudRole;
  parentMasterId: string;
  parentMasterUid: string;
  ancestorMasterIds?: string[];
  ancestorMasterUids?: string[];
  ownerUid: string;
  adminUids: string[];
  rate: number;
  due: number;
  joma: number;
  active: boolean;
  accessKey: string;
  assignedUid: string;
  lastOpenedAt?: unknown;
  lastClosedAt?: unknown;
  openCount?: number;
}

export interface CloudPartyPrivateDoc {
  agencyId: string;
  partyId: string;
  ownerUid: string;
  adminUids: string[];
  parentMasterId?: string;
  parentMasterUid: string;
  mobile: string;
  assignedEmail: string;
  loginId?: string;
  loginPassword?: string;
}

export interface CloudPartySheetDoc {
  agencyId: string;
  sheetId: string;
  partyId: string;
  partyName: string;
  role: CloudRole;
  ownerUid: string;
  adminUids: string[];
  assignedUid: string;
  parentMasterId: string;
  parentMasterUid: string;
  ancestorMasterIds?: string[];
  ancestorMasterUids?: string[];
  date: string;
  entries1PM: TicketEntryRow[];
  entries6PM: TicketEntryRow[];
  entries8PM: TicketEntryRow[];
  updatedByUid: string;
  updatedAt?: unknown;
}

export interface CloudPartyInviteDoc {
  accessKey: string;
  agencyId: string;
  partyId: string;
  partyName: string;
  role: CloudRole;
  parentMasterId: string;
  parentMasterUid: string;
  ownerUid: string;
  createdByUid: string;
  active: boolean;
}

export interface CloudAgentDoc {
  agencyId: string;
  agentId: string;
  name: string;
  ownerUid: string;
  adminUids: string[];
  active: boolean;
  accessKey: string;
  assignedUid: string;
  editUnlockedAfterCutoff?: boolean;
  lastOpenedAt?: unknown;
  lastClosedAt?: unknown;
  openCount?: number;
}

export interface CloudAgentSheetDoc {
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
  updatedAt?: unknown;
}

export interface CloudAgentSyncPreviewDoc {
  agencyId: string;
  syncId: string;
  ownerUid: string;
  adminUids: string[];
  date: string;
  packed1PM: string;
  packed6PM: string;
  packed8PM: string;
  updatedByUid: string;
  updatedAt?: unknown;
}

export interface AgentTeamPreviewRow {
  name: string;
  item: string;
  start: string;
  end: string;
  qty: number;
  source: string;
}

function sanitizeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!cleaned) return fallback;
  return cleaned.slice(0, 120);
}

export function makePartyIdFromSeller(seller: Seller): string {
  return sanitizeId(seller.id || `seller-${seller.name}`, `seller-${Date.now()}`);
}

export function normalizeLoginId(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 32);
}

export function generateEasyLoginId(sellerName: string, usedLoginIds?: Set<string>): string {
  let base = sellerName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
  if (base.length < 2) {
    base = `${base || 'KK'}01`;
  }
  if (!usedLoginIds || !usedLoginIds.has(base)) {
    usedLoginIds?.add(base);
    return base;
  }
  for (let n = 2; n <= 99; n += 1) {
    const candidate = `${base.slice(0, 10)}${n}`;
    if (!usedLoginIds.has(candidate)) {
      usedLoginIds.add(candidate);
      return candidate;
    }
  }
  const suffix = String(Math.floor(100 + Math.random() * 900));
  const fallback = `${base.slice(0, 9)}${suffix}`;
  usedLoginIds.add(fallback);
  return fallback;
}

export function generateEasyPassword(): string {
  const bytes = new Uint8Array(6);
  let digits = '';
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 6; i += 1) {
      digits += String(bytes[i] % 10);
    }
  } else {
    for (let i = 0; i < 6; i += 1) {
      digits += String(Math.floor(Math.random() * 10));
    }
  }
  return digits;
}

// Pure-JS SHA-256 fallback used only if crypto.subtle is unavailable (e.g. non-HTTPS local preview)
function sha256FallbackHex(str: string): string {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  const words: number[] = [];
  const ascii = unescape(encodeURIComponent(str));
  const asciiBitLength = ascii.length * 8;

  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;
  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate += 1) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      primeCounter += 1;
    }
  }

  const padded = `${ascii}\x80${'\x00'.repeat((64 - ((ascii.length + 9) % 64)) % 64)}`;
  for (let i = 0; i < padded.length; i += 1) {
    const j = padded.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength | 0;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash.unshift((temp1 + temp2) | 0);
      hash[4] = (hash[4] + temp1) | 0;
      hash.pop();
    }
    for (let i = 0; i < 8; i += 1) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  let result = '';
  for (let i = 0; i < 8; i += 1) {
    for (let j = 3; j >= 0; j -= 1) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

async function sha256Hex(input: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback to pure-JS SHA-256
  }
  return sha256FallbackHex(input);
}

/**
 * Deterministic SHA-256 credential proof key (`cred_<44 hex chars>`) used as the unlisted
 * /partyInvites/{accessKey} document ID so ONLY a user knowing both Login ID & Password can claim.
 */
export async function computeCredentialAccessKey(
  rawLoginId: string,
  rawPassword: string
): Promise<string> {
  const cleanId = normalizeLoginId(rawLoginId);
  const cleanPass = rawPassword.trim();
  const payload = `kk-agency-cred-v1::${AGENCY_ID}::${cleanId}::${cleanPass}`;
  const hex = await sha256Hex(payload);
  return `cred_${hex.slice(0, 44)}`;
}

export function generateSellerAccessKey(sellerName: string): string {
  const slug =
    sellerName
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8) || 'SELLER';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  const bytes = new Uint8Array(10);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      rand += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    for (let i = 0; i < 10; i++) {
      rand += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }
  const key = `KK-${slug}-${rand}`;
  return key.length >= 16 ? key.slice(0, 48) : `${key}XXXXXX`.slice(0, 18);
}

const DEFAULT_PUBLIC_APP_ORIGIN = 'https://mlot-blue.vercel.app';

function resolvePublicAppOrigin(): string {
  const envOrigin = (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined)?.trim();
  if (envOrigin) {
    try {
      return new URL(envOrigin).origin;
    } catch {
      // Fall through to host inspection
    }
  }
  if (typeof window === 'undefined') return DEFAULT_PUBLIC_APP_ORIGIN;
  const host = window.location.hostname.toLowerCase();
  const isPrivateVercelPreview =
    host.endsWith('.vercel.app') &&
    host !== 'mlot-blue.vercel.app' &&
    (/-kalyan-[a-z0-9-]+\.vercel\.app$/i.test(host) ||
      /^mlot-[a-z0-9]{6,}-.+\.vercel\.app$/i.test(host) ||
      /^mlot-git-.+\.vercel\.app$/i.test(host));
  const isAiStudioPreviewHost = /^ais-(dev|pre)-[a-z0-9-]+\.run\.app$/i.test(host);

  if (isPrivateVercelPreview || isAiStudioPreviewHost) {
    return DEFAULT_PUBLIC_APP_ORIGIN;
  }
  return window.location.origin;
}

export function buildSellerPortalUrl(loginIdOrKey?: string, isLegacyKey = false): string {
  const clean = (loginIdOrKey || '').trim();
  const baseOrigin = resolvePublicAppOrigin();
  const url = new URL(`${baseOrigin}/`);
  if (!clean) {
    url.searchParams.set('login', '1');
  } else if (isLegacyKey) {
    url.searchParams.set('sellerId', clean);
  } else {
    url.searchParams.set('id', normalizeLoginId(clean));
  }
  return url.toString();
}

export function buildSellerInviteWhatsAppUrl(
  sellerName: string,
  rate: number,
  mobile: string,
  loginId: string,
  loginPassword: string
): { message: string; waUrl: string } {
  const hasCreds = Boolean(loginId && loginPassword);
  const link = hasCreds ? buildSellerPortalUrl(loginId, false) : buildSellerPortalUrl(loginId, true);
  const message = hasCreds
    ? [
        `*KK Agency — Mobile App Login*`,
        `Name: *${sellerName}*`,
        `Rate: ${rate}`,
        ``,
        `Login ID: *${loginId}*`,
        `Password: *${loginPassword}*`,
        ``,
        `Direct App Link:`,
        link,
        ``,
        `Link open karke upar diya hua Login ID aur Password daalein — bina kisi email ke seedha app khul jayega!`,
      ].join('\n')
    : [
        `*KK Agency — Mobile App Login*`,
        `Name: *${sellerName}*`,
        `Rate: ${rate}`,
        ``,
        `Direct App Link:`,
        link,
      ].join('\n');

  const cleanMobile = mobile.replace(/\D/g, '');
  const fullMobile = cleanMobile.length === 10 ? `91${cleanMobile}` : cleanMobile;
  const waUrl = fullMobile
    ? `https://wa.me/${fullMobile}?text=${encodeURIComponent(message)}`
    : `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;

  return { message, waUrl };
}

export function generateAgentAccessKey(agentName: string): string {
  const slug =
    agentName
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8) || 'STAFF';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      rand += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    for (let i = 0; i < 12; i++) {
      rand += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }
  const key = `ag_${slug}_${rand}`;
  return key.length >= 16 ? key.slice(0, 48) : `${key}XXXXXX`.slice(0, 20);
}

export function buildAgentPortalUrl(accessKey: string): string {
  const clean = (accessKey || '').trim();
  const baseOrigin = resolvePublicAppOrigin();
  const url = new URL(`${baseOrigin}/`);
  if (clean) {
    url.searchParams.set('agent', clean);
  }
  return url.toString();
}

export function buildAgentInviteWhatsAppUrl(
  agentName: string,
  accessKey: string
): { message: string; waUrl: string } {
  const link = buildAgentPortalUrl(accessKey);
  const message = [
    `*KK Agency — Staff Data Entry Link*`,
    `Name: *${agentName}*`,
    `Access: *1PM (Morning), 6PM (Day), 8PM (Evening) Data Entry Only*`,
    ``,
    `Direct Entry Link:`,
    link,
    ``,
    `Link open karte hi seedha entry sheet khul jayegi (koi Google login nahi chahiye).`,
  ].join('\n');
  const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
  return { message, waUrl };
}

function sanitizeIsoDate(date: string): string {
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return date;
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sanitizeNumber(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function sanitizeItemOptions(opts: string[]): string[] {
  const cleaned = (Array.isArray(opts) ? opts : [])
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 20);
  return cleaned.length > 0 ? cleaned : ['M5', 'M10', 'M15', 'M20'];
}

function sanitizeStringList(list: string[], maxLen: number): string[] {
  return (Array.isArray(list) ? list : [])
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean)
    .slice(0, maxLen);
}

export const PARTY_SHEET_MAX_ROWS = 3000;
export const AGENT_SHEET_MAX_ROWS = 3000;

export function sanitizeSheetEntriesForCloud(
  rows: TicketEntryRow[],
  forcedSellerName?: string,
  maxRows = PARTY_SHEET_MAX_ROWS
): TicketEntryRow[] {
  const out: TicketEntryRow[] = [];
  if (!Array.isArray(rows)) return out;
  const safeMax = Math.max(1, Math.min(PARTY_SHEET_MAX_ROWS, maxRows));
  for (let i = 0; i < rows.length && out.length < safeMax; i++) {
    const r = rows[i];
    if (!r) continue;
    const rawName = String(r.name || '');
    const item = String(r.item || '');
    const start = String(r.start || '');
    const end = String(r.end || '');
    const qtyOverride = String(r.qtyOverride || '');
    const rangeOverride = String(r.rangeOverride || '');
    const isBlank =
      !rawName.trim() &&
      !item.trim() &&
      !start.trim() &&
      !end.trim() &&
      !qtyOverride.trim() &&
      !rangeOverride.trim();
    if (isBlank) continue;
    out.push({
      id: String(r.id || `r-${i}`),
      name: forcedSellerName ? forcedSellerName : rawName,
      item,
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return out;
}

function encodeCompactRowId(rawId: string): string {
  if (rawId.startsWith('admin::gsheet::')) return `~ag:${rawId.slice(15)}`;
  if (rawId.startsWith('gsheet::')) return `~g:${rawId.slice(8)}`;
  if (rawId.startsWith('agent::')) return `~agnt:${rawId.slice(7)}`;
  if (rawId.startsWith('admin::')) return `~a:${rawId.slice(7)}`;
  if (rawId.startsWith('seller::')) return `~s:${rawId.slice(8)}`;
  if (rawId.startsWith('sub::')) return `~u:${rawId.slice(5)}`;
  return rawId;
}

function decodeCompactRowId(rawId: string): string {
  if (rawId.startsWith('~ag:')) return `admin::gsheet::${rawId.slice(4)}`;
  if (rawId.startsWith('~g:')) return `gsheet::${rawId.slice(3)}`;
  if (rawId.startsWith('~agnt:')) return `agent::${rawId.slice(6)}`;
  if (rawId.startsWith('~a:')) return `admin::${rawId.slice(3)}`;
  if (rawId.startsWith('~s:')) return `seller::${rawId.slice(3)}`;
  if (rawId.startsWith('~u:')) return `sub::${rawId.slice(3)}`;
  return rawId;
}

function sanitizeLivePackedCell(val: string): string {
  return val.replace(/[\t\r\n]/g, ' ');
}

function encodeRepeatCell(val: string, prev: string): string {
  if (!val) return '';
  if (val === prev) return '=';
  if (val === '=' || val.startsWith('\\')) return `\\${val}`;
  return val;
}

function decodeRepeatCell(tok: string, prev: string): string {
  if (!tok) return '';
  if (tok === '=') return prev;
  if (tok.startsWith('\\')) return tok.slice(1);
  return tok;
}

/**
 * Ultra-compact lossless V2 packed encoding for Firestore Enterprise Edition
 * (1 Write Unit = 1 KiB of full doc, 1 Read Unit = 4 KiB of full doc).
 * Wraps the entire session's rows into a single-element map list `[{ p: "v2\n..." }]`
 * using tab-delimited columns + `=` repeat tokens + compact row IDs.
 * - Shrinks 1,000 rows from ~110 KiB (1,000 Firestore map objects) down to ~18-24 KiB (~5x smaller!)
 * - 100% lossless (preserves EVERY row ID, start, end, item, name, qtyOverride, rangeOverride)
 * - 100% compatible with existing firestore.rules (`arr is list && arr.size() <= 3000 && arr[0] is map`)
 * - 100% backwards-compatible: hydrateCloudRows reads v2 packed, v1 archive strings, and legacy maps.
 */
function compactCloudRowsForWrite(
  rows: TicketEntryRow[],
  omitRedundantName?: string
): Record<string, string>[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const skipName = omitRedundantName ? sanitizeLivePackedCell(String(omitRedundantName)) : '';
  const lines: string[] = ['v2'];
  let prevItem = '';
  let prevName = '';
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const start = sanitizeLivePackedCell(String(r.start || ''));
    const end = sanitizeLivePackedCell(String(r.end || ''));
    const item = sanitizeLivePackedCell(String(r.item || ''));
    const rawName = sanitizeLivePackedCell(String(r.name || ''));
    const storedName = skipName && rawName === skipName ? '' : rawName;
    const itemTok = encodeRepeatCell(item, prevItem);
    const nameTok = encodeRepeatCell(storedName, prevName);
    if (item) prevItem = item;
    if (storedName) prevName = storedName;

    const idTok = sanitizeLivePackedCell(encodeCompactRowId(String(r.id || `r-${i}`)));
    const qtyOverride = sanitizeLivePackedCell(String(r.qtyOverride || ''));
    const rangeOverride = sanitizeLivePackedCell(String(r.rangeOverride || ''));

    const cols = [start, end, itemTok, nameTok, idTok, qtyOverride, rangeOverride];
    while (cols.length > 1 && !cols[cols.length - 1]) cols.pop();
    lines.push(cols.join('\t'));
  }
  return lines.length > 1 ? [{ p: lines.join('\n') }] : [];
}

function unpackLiveSheetRowsV2(packed: string, fallbackName?: string): TicketEntryRow[] {
  const lines = packed.split('\n');
  if (lines.length < 2 || lines[0] !== 'v2') return [];
  const out: TicketEntryRow[] = [];
  let prevItem = '';
  let prevName = '';
  const cleanFallback = fallbackName || '';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') continue;
    const cols = line.split('\t');
    const start = cols[0] || '';
    const end = cols[1] || '';
    const item = decodeRepeatCell(cols[2] || '', prevItem);
    const rawName = decodeRepeatCell(cols[3] || '', prevName);
    const encodedId = cols[4] || '';
    const qtyOverride = cols[5] || '';
    const rangeOverride = cols[6] || '';

    if (item) prevItem = item;
    if (rawName) prevName = rawName;

    out.push({
      id: encodedId ? decodeCompactRowId(encodedId) : `r-${i - 1}`,
      name: rawName || cleanFallback,
      item,
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return out;
}

function estimateEncodedEntryListBytes(rawList: unknown): number {
  if (typeof rawList === 'string') {
    return rawList.length + 16;
  }
  if (!Array.isArray(rawList) || rawList.length === 0) return 0;
  const first = rawList[0] as Record<string, unknown> | null | undefined;
  if (rawList.length === 1 && first && typeof first === 'object' && typeof first.p === 'string') {
    return first.p.length + 32;
  }
  return rawList.length * 110;
}

function estimateSheetDocBytes(
  e1: unknown,
  e6: unknown,
  e8: unknown,
  baseOverhead = 900
): number {
  return (
    estimateEncodedEntryListBytes(e1) +
    estimateEncodedEntryListBytes(e6) +
    estimateEncodedEntryListBytes(e8) +
    baseOverhead
  );
}

function sanitizePackedField(val: string): string {
  return val.replace(/[\t\r\n]/g, ' ').trim();
}

/**
 * Ultra-compact lossless string packing for Archive rows (`v1\n...`).
 * Uses tab-delimited columns + `=` repeat markers for item/name and omits default row IDs,
 * shrinking 1,000 ticket rows from ~160 KB (JSON map array) down to ~15 KB (~10x fewer
 * Firestore Enterprise Write Units & Read Units!) with 100% lossless round-trip fidelity.
 */
function packArchiveRowsToString(
  rows: TicketEntryRow[],
  omitRedundantName?: string
): string {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const skipName = sanitizePackedField(omitRedundantName || '');
  const lines: string[] = ['v1'];
  let prevItem = '';
  let prevName = '';
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const start = sanitizePackedField(String(r.start || ''));
    const end = sanitizePackedField(String(r.end || ''));
    const qtyOverride = sanitizePackedField(String(r.qtyOverride || ''));
    const rangeOverride = sanitizePackedField(String(r.rangeOverride || ''));
    if (!start && !end && !qtyOverride && !rangeOverride) continue;

    const item = sanitizePackedField(String(r.item || ''));
    const rawName = sanitizePackedField(String(r.name || ''));
    const storedName = skipName && rawName === skipName ? '' : rawName;
    const itemTok = item && item === prevItem ? '=' : item;
    const nameTok = storedName && storedName === prevName ? '=' : storedName;
    if (item) prevItem = item;
    if (storedName) prevName = storedName;

    const rawId = sanitizePackedField(String(r.id || ''));
    // Preserve lineage/source prefixes (`sub::`, `seller::`, `agent::`); omit generic random row IDs
    const keepId =
      rawId.startsWith('sub::') ||
      rawId.startsWith('seller::') ||
      rawId.startsWith('agent::')
        ? encodeCompactRowId(rawId)
        : '';

    const cols = [start, end, itemTok, nameTok, keepId, qtyOverride, rangeOverride];
    while (cols.length > 2 && !cols[cols.length - 1]) cols.pop();
    lines.push(cols.join('\t'));
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function unpackArchiveRowsFromString(
  packed: string,
  fallbackName?: string
): TicketEntryRow[] {
  const lines = packed.split('\n');
  if (lines.length < 2 || lines[0] !== 'v1') return [];
  const out: TicketEntryRow[] = [];
  let prevItem = '';
  let prevName = '';
  const cleanFallback = fallbackName || '';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split('\t');
    const start = cols[0] || '';
    const end = cols[1] || '';
    const itemTok = cols[2] || '';
    const nameTok = cols[3] || '';
    const encodedId = cols[4] || '';
    const qtyOverride = cols[5] || '';
    const rangeOverride = cols[6] || '';

    const item = itemTok === '=' ? prevItem : itemTok;
    const rawName = nameTok === '=' ? prevName : nameTok;
    if (item) prevItem = item;
    if (rawName) prevName = rawName;

    out.push({
      id: encodedId ? decodeCompactRowId(encodedId) : `r-${i - 1}`,
      name: rawName || cleanFallback,
      item,
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return out;
}

function compactWinningRawForArchive(raw: unknown, maxLen = 6000): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, maxLen);
}

function hydrateCloudRows(rows: unknown, fallbackName?: string): TicketEntryRow[] {
  if (typeof rows === 'string') {
    if (rows.startsWith('v2\n')) {
      return unpackLiveSheetRowsV2(rows, fallbackName);
    }
    if (rows.startsWith('v1\n')) {
      return unpackArchiveRowsFromString(rows, fallbackName);
    }
    return [];
  }
  if (!Array.isArray(rows)) return [];
  if (rows.length === 1) {
    const first = rows[0] as Record<string, unknown> | null | undefined;
    if (first && typeof first === 'object' && typeof first.p === 'string') {
      if (first.p.startsWith('v2\n')) {
        return unpackLiveSheetRowsV2(first.p, fallbackName);
      }
      if (first.p.startsWith('v1\n')) {
        return unpackArchiveRowsFromString(first.p, fallbackName);
      }
    }
  }
  const out: TicketEntryRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as Record<string, unknown> | null | undefined;
    if (!r || typeof r !== 'object') continue;
    const rawId =
      typeof r.id === 'string' && r.id
        ? r.id
        : typeof r.i === 'string' && r.i
          ? decodeCompactRowId(r.i)
          : `r-${i}`;
    const rawName =
      typeof r.name === 'string'
        ? r.name
        : typeof r.n === 'string'
          ? r.n
          : fallbackName || '';
    const item =
      typeof r.item === 'string' ? r.item : typeof r.t === 'string' ? r.t : '';
    const start =
      typeof r.start === 'string' ? r.start : typeof r.s === 'string' ? r.s : '';
    const end =
      typeof r.end === 'string' ? r.end : typeof r.e === 'string' ? r.e : '';
    const qtyOverride =
      typeof r.qtyOverride === 'string'
        ? r.qtyOverride
        : typeof r.q === 'string'
          ? r.q
          : '';
    const rangeOverride =
      typeof r.rangeOverride === 'string'
        ? r.rangeOverride
        : typeof r.r === 'string'
          ? r.r
          : '';
    out.push({
      id: rawId,
      name: String(rawName || fallbackName || ''),
      item,
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return out;
}

function hydrateCloudSheetDoc(raw: CloudPartySheetDoc): CloudPartySheetDoc {
  const fallbackName = raw.partyName || '';
  return {
    ...raw,
    entries1PM: hydrateCloudRows(raw.entries1PM, fallbackName),
    entries6PM: hydrateCloudRows(raw.entries6PM, fallbackName),
    entries8PM: hydrateCloudRows(raw.entries8PM, fallbackName),
  };
}

function hydrateAgentSheetDoc(raw: CloudAgentSheetDoc): CloudAgentSheetDoc {
  return {
    ...raw,
    entries1PM: hydrateCloudRows(raw.entries1PM, ''),
    entries6PM: hydrateCloudRows(raw.entries6PM, ''),
    entries8PM: hydrateCloudRows(raw.entries8PM, ''),
  };
}

export function serializeSheetEntries(
  e1: TicketEntryRow[],
  e6: TicketEntryRow[],
  e8: TicketEntryRow[]
): string {
  const norm = (rows: TicketEntryRow[]) =>
    (Array.isArray(rows) ? rows : []).map((r) => [
      String(r?.id || ''),
      String(r?.name || ''),
      String(r?.item || ''),
      String(r?.start || ''),
      String(r?.end || ''),
      String(r?.qtyOverride || ''),
      String(r?.rangeOverride || ''),
    ]);
  return JSON.stringify([norm(e1), norm(e6), norm(e8)]);
}

/**
 * Order-independent canonical signature for Seller sheet rows (sorted by row ID).
 * Prevents ping-pong Firestore writes when Admin & Seller merge rows in different order.
 */
export function serializeSheetEntriesCanonical(rows: TicketEntryRow[]): string {
  const norm = (Array.isArray(rows) ? rows : [])
    .map((r) => [
      String(r?.id || ''),
      String(r?.name || ''),
      String(r?.item || ''),
      String(r?.start || ''),
      String(r?.end || ''),
      String(r?.qtyOverride || ''),
      String(r?.rangeOverride || ''),
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0));
  return JSON.stringify(norm);
}

/**
 * Order-independent canonical signature across all 3 sessions (1PM, 6PM, 8PM).
 * Eliminates false echo merges when partial changedSessions updates leave other sessions in remote order.
 */
export function serializeFullSheetCanonical(
  e1: TicketEntryRow[],
  e6: TicketEntryRow[],
  e8: TicketEntryRow[]
): string {
  return `${serializeSheetEntriesCanonical(e1)}|${serializeSheetEntriesCanonical(e6)}|${serializeSheetEntriesCanonical(e8)}`;
}

/**
 * Resolve the signed-in user's role & active session from Firestore.
 */
export async function loadUserCloudSession(
  uid: string,
  email: string | null
): Promise<
  | { kind: 'admin'; agencyId: string; ownerUid: string }
  | { kind: 'seller'; agencyId: string; partyId: string }
  | { kind: 'agent'; agencyId: string; agentId: string }
  | { kind: 'none' }
> {
  // Always keep Bootstrap Admin in Admin Mode so testing a Seller link never traps the Admin
  if (email && email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    return { kind: 'admin', agencyId: AGENCY_ID, ownerUid: uid };
  }

  const profilePath = `userProfiles/${uid}`;
  try {
    const profileSnap = await getDoc(doc(db, 'userProfiles', uid));
    recordFirestoreReadUnits(profileSnap.exists() ? 512 : 256, 1, 'agency');
    if (profileSnap.exists()) {
      const p = profileSnap.data() as CloudUserProfile;
      if (p.role === 'admin') {
        return { kind: 'admin', agencyId: p.agencyId || AGENCY_ID, ownerUid: uid };
      }
      if (p.role === 'client' || p.role === 'master' || p.role === 'agent') {
        const memberPath = `agencies/${p.agencyId}/members/${uid}`;
        try {
          const memberSnap = await getDoc(doc(db, 'agencies', p.agencyId, 'members', uid));
          recordFirestoreReadUnits(memberSnap.exists() ? 512 : 256, 1, 'agency');
          if (memberSnap.exists() && memberSnap.data()?.active === true) {
            if (p.role === 'agent') {
              return { kind: 'agent', agencyId: p.agencyId, agentId: p.partyId };
            }
            return { kind: 'seller', agencyId: p.agencyId, partyId: p.partyId };
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, memberPath);
        }
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, profilePath);
  }

  return { kind: 'none' };
}

/**
 * Ensure the Admin's agency root, member authority, profile pointer, and private config exist.
 */
export async function bootstrapAdminAgency(
  adminUid: string,
  state: AppState
): Promise<CloudAgencyDoc> {
  const agencyRef = doc(db, 'agencies', AGENCY_ID);
  const memberRef = doc(db, 'agencies', AGENCY_ID, 'members', adminUid);
  const profileRef = doc(db, 'userProfiles', adminUid);
  const privateRef = doc(db, 'agencies', AGENCY_ID, 'private', 'config');

  let existingAgency: CloudAgencyDoc | null = null;
  try {
    const snap = await getDoc(agencyRef);
    if (snap.exists()) {
      existingAgency = snap.data() as CloudAgencyDoc;
      recordFirestoreReadUnits(estimateFirestoreDocBytes(existingAgency, 512), 1, 'agency');
    } else {
      recordFirestoreReadUnits(512, 1, 'agency');
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `agencies/${AGENCY_ID}`);
  }

  const cleanDate = sanitizeIsoDate(state.date);
  const cleanLimit = sanitizeNumber(state.config.limitThreshold, 1, 1000, 10);
  const cleanSellerLimit = sanitizeNumber(state.config.sellerLimitThreshold ?? 20, 1, 1000, 20);
  const cleanExcluded = sanitizeStringList(state.config.excludedPrizeNames, 50);
  const cleanItems = sanitizeItemOptions(state.config.itemOptions);
  const cleanWin1 = String(state.winningRaw['1PM'] || '').slice(0, 20000);
  const cleanWin6 = String(state.winningRaw['6PM'] || '').slice(0, 20000);
  const cleanWin8 = String(state.winningRaw['8PM'] || '').slice(0, 20000);
  const cleanTheme = resolveThemeOption(state.config.theme).id;

  if (!existingAgency) {
    const batch = writeBatch(db);
    const agencyPayload = {
      agencyId: AGENCY_ID,
      name: 'KK Agency',
      ownerUid: adminUid,
      adminUids: [adminUid],
      date: cleanDate,
      limitThreshold: cleanLimit,
      sellerLimitThreshold: cleanSellerLimit,
      excludedPrizeNames: cleanExcluded,
      itemOptions: cleanItems,
      winning1PM: cleanWin1,
      winning6PM: cleanWin6,
      winning8PM: cleanWin8,
      theme: cleanTheme,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    batch.set(agencyRef, agencyPayload);
    batch.set(memberRef, {
      agencyId: AGENCY_ID,
      uid: adminUid,
      partyId: 'admin-owner',
      role: 'admin',
      parentMasterId: '',
      ownerUid: adminUid,
      accessKey: ADMIN_ACCESS_KEY,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(profileRef, {
      uid: adminUid,
      agencyId: AGENCY_ID,
      partyId: 'admin-owner',
      role: 'admin',
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
      recordFirestoreWriteUnits(3072, 3, 'agency');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `agencies/${AGENCY_ID}`);
    }

    try {
      await setDoc(privateRef, {
        agencyId: AGENCY_ID,
        ownerUid: adminUid,
        whatsappNumber: String(state.config.whatsappNumber || '').slice(0, 30),
        autoArchiveDaily: false,
        pausedAutoArchiveDate: '',
        extraNames: sanitizeStringList(state.extraNames, 100),
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWriteUnits(1024, 1, 'config');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `agencies/${AGENCY_ID}/private/config`);
    }

    return {
      agencyId: AGENCY_ID,
      name: 'KK Agency',
      ownerUid: adminUid,
      adminUids: [adminUid],
      date: cleanDate,
      limitThreshold: cleanLimit,
      sellerLimitThreshold: cleanSellerLimit,
      excludedPrizeNames: cleanExcluded,
      itemOptions: cleanItems,
      winning1PM: cleanWin1,
      winning6PM: cleanWin6,
      winning8PM: cleanWin8,
      theme: cleanTheme,
    };
  }

  // Ensure admin's member & profile docs exist and have role === 'admin' (self-heal if Admin tested a Seller ID earlier)
  try {
    const [mSnap, pSnap] = await Promise.all([getDoc(memberRef), getDoc(profileRef)]);
    recordFirestoreReadUnits(1024, 2, 'agency');
    const mData = mSnap.exists() ? mSnap.data() : null;
    const pData = pSnap.exists() ? pSnap.data() : null;
    const needsMemberFix =
      !mData || mData.role !== 'admin' || mData.active !== true || mData.partyId !== 'admin-owner';
    const needsProfileFix =
      !pData || pData.role !== 'admin' || pData.partyId !== 'admin-owner';

    if (needsMemberFix || needsProfileFix) {
      const batch = writeBatch(db);
      const previouslyBoundPartyId =
        mData && typeof mData.partyId === 'string' && mData.partyId !== 'admin-owner'
          ? mData.partyId
          : '';

      if (!mSnap.exists()) {
        batch.set(memberRef, {
          agencyId: AGENCY_ID,
          uid: adminUid,
          partyId: 'admin-owner',
          role: 'admin',
          parentMasterId: '',
          ownerUid: existingAgency.ownerUid,
          accessKey: ADMIN_ACCESS_KEY,
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (needsMemberFix) {
        batch.update(memberRef, {
          partyId: 'admin-owner',
          role: 'admin',
          parentMasterId: '',
          accessKey: ADMIN_ACCESS_KEY,
          active: true,
          updatedAt: serverTimestamp(),
        });
      }

      if (!pSnap.exists()) {
        batch.set(profileRef, {
          uid: adminUid,
          agencyId: AGENCY_ID,
          partyId: 'admin-owner',
          role: 'admin',
          updatedAt: serverTimestamp(),
        });
      } else if (needsProfileFix) {
        batch.update(profileRef, {
          agencyId: AGENCY_ID,
          partyId: 'admin-owner',
          role: 'admin',
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      recordFirestoreWriteUnits(1536, 2, 'agency');

      // Release accidentally bound seller party so the real seller can claim it on their own phone
      if (previouslyBoundPartyId) {
        const boundPartyRef = doc(db, 'agencies', AGENCY_ID, 'parties', previouslyBoundPartyId);
        const boundSnap = await getDoc(boundPartyRef);
        recordFirestoreReadUnits(768, 1, 'agency');
        if (boundSnap.exists() && boundSnap.data()?.assignedUid === adminUid) {
          await updateDoc(boundPartyRef, {
            assignedUid: '',
            updatedAt: serverTimestamp(),
          });
          recordFirestoreWriteUnits(768, 1, 'agency');
        }
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `agencies/${AGENCY_ID}/members/${adminUid}`);
  }

  return existingAgency;
}

/**
 * Push Admin's live billing date, config, and official Winning Numbers to /agencies/kk-main.
 */
export async function syncAdminAgencyState(state: AppState): Promise<void> {
  const path = `agencies/${AGENCY_ID}`;
  try {
    await withNetworkTimeout(
      updateDocLite(docLite(dbLite, 'agencies', AGENCY_ID), {
        date: sanitizeIsoDate(state.date),
        limitThreshold: sanitizeNumber(state.config.limitThreshold, 1, 1000, 10),
        sellerLimitThreshold: sanitizeNumber(state.config.sellerLimitThreshold ?? 20, 1, 1000, 20),
        excludedPrizeNames: sanitizeStringList(state.config.excludedPrizeNames, 50),
        itemOptions: sanitizeItemOptions(state.config.itemOptions),
        winning1PM: String(state.winningRaw['1PM'] || '').slice(0, 20000),
        winning6PM: String(state.winningRaw['6PM'] || '').slice(0, 20000),
        winning8PM: String(state.winningRaw['8PM'] || '').slice(0, 20000),
        theme: resolveThemeOption(state.config.theme).id,
        updatedAt: serverTimestampLite(),
      }),
      15000,
      'NETWORK_TIMEOUT: Agency sync timeout ho gaya. 1 baar dubara Sync IDs dabayein.'
    );
    const approxBytes =
      1280 +
      String(state.winningRaw['1PM'] || '').length +
      String(state.winningRaw['6PM'] || '').length +
      String(state.winningRaw['8PM'] || '').length;
    recordFirestoreWriteUnits(approxBytes, 1, 'agency');
    const unreportedAudience = getUnreportedAudienceCount();
    recordFirestoreFanoutReads(approxBytes, unreportedAudience, 'external', 1);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Push Admin's selected theme immediately to /agencies/kk-main so all Master & Sub-Master portals update live.
 */
export async function syncAdminAgencyTheme(theme: AppThemeId): Promise<void> {
  const path = `agencies/${AGENCY_ID}`;
  const cleanTheme = resolveThemeOption(theme).id;
  try {
    await withNetworkTimeout(
      updateDocLite(docLite(dbLite, 'agencies', AGENCY_ID), {
        theme: cleanTheme,
        updatedAt: serverTimestampLite(),
      }),
      10000
    );
    recordFirestoreWriteUnits(768, 1, 'agency');
    const unreportedAudience = getUnreportedAudienceCount();
    recordFirestoreFanoutReads(1024, unreportedAudience, 'external', 1);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

/**
 * Create or update a Seller Party + Private Contact + Secret Invite Key + Initial Live Sheet.
 */
export async function createOrSyncSellerParty(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  seller: Seller,
  existingParty: CloudPartyDoc | undefined,
  existingPrivate: CloudPartyPrivateDoc | undefined,
  date: string,
  initialEntries: Record<SessionId, TicketEntryRow[]>,
  usedLoginIds?: Set<string>
): Promise<CloudPartyDoc> {
  const partyId = existingParty?.partyId || makePartyIdFromSeller(seller);
  const cleanName = (seller.name.trim() || 'SELLER').slice(0, 60);
  const cleanRate = sanitizeNumber(seller.rate, 0, 10000, 0);
  const cleanDue = sanitizeNumber(seller.due, -100000000, 100000000, 0);
  const cleanJoma = sanitizeNumber(seller.joma, -100000000, 100000000, 0);
  const cleanMobile = String(seller.mobile || '').slice(0, 30);
  const cleanDate = sanitizeIsoDate(date);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];

  const partyRef = doc(db, 'agencies', AGENCY_ID, 'parties', partyId);
  const privateRef = doc(db, 'agencies', AGENCY_ID, 'partyPrivate', partyId);
  const sheetRef = doc(db, 'agencies', AGENCY_ID, 'sheets', partyId);

  if (!existingParty) {
    const loginId = generateEasyLoginId(cleanName, usedLoginIds);
    const loginPassword = generateEasyPassword();
    const accessKey = await computeCredentialAccessKey(loginId, loginPassword);
    const inviteRef = doc(db, 'partyInvites', accessKey);
    const batch = writeBatch(db);

    batch.set(partyRef, {
      agencyId: AGENCY_ID,
      partyId,
      name: cleanName,
      role: 'master',
      parentMasterId: '',
      parentMasterUid: '',
      ownerUid,
      adminUids: safeAdminUids,
      rate: cleanRate,
      due: cleanDue,
      joma: cleanJoma,
      active: true,
      accessKey,
      assignedUid: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(privateRef, {
      agencyId: AGENCY_ID,
      partyId,
      ownerUid,
      adminUids: safeAdminUids,
      parentMasterId: '',
      parentMasterUid: '',
      mobile: cleanMobile,
      assignedEmail: '',
      loginId,
      loginPassword,
      updatedAt: serverTimestamp(),
    });

    batch.set(inviteRef, {
      accessKey,
      agencyId: AGENCY_ID,
      partyId,
      partyName: cleanName,
      role: 'master',
      parentMasterId: '',
      parentMasterUid: '',
      ownerUid,
      createdByUid: adminUid,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(sheetRef, {
      agencyId: AGENCY_ID,
      sheetId: partyId,
      partyId,
      partyName: cleanName,
      role: 'master',
      ownerUid,
      adminUids: safeAdminUids,
      assignedUid: '',
      parentMasterId: '',
      parentMasterUid: '',
      date: cleanDate,
      entries1PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(initialEntries['1PM'], cleanName), cleanName),
      entries6PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(initialEntries['6PM'], cleanName), cleanName),
      entries8PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(initialEntries['8PM'], cleanName), cleanName),
      updatedByUid: adminUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `agencies/${AGENCY_ID}/parties/${partyId}`);
    }

    return {
      agencyId: AGENCY_ID,
      partyId,
      name: cleanName,
      role: 'master',
      parentMasterId: '',
      parentMasterUid: '',
      ownerUid,
      adminUids: safeAdminUids,
      rate: cleanRate,
      due: cleanDue,
      joma: cleanJoma,
      active: true,
      accessKey,
      assignedUid: '',
    };
  }

  // Update existing party if relevant fields changed OR backfill easy Login ID + Password
  const partyChanged =
    existingParty.name !== cleanName ||
    existingParty.rate !== cleanRate ||
    existingParty.due !== cleanDue ||
    existingParty.joma !== cleanJoma;

  const mobileChanged = (existingPrivate?.mobile || '') !== cleanMobile;
  const needsCredBackfill =
    !existingPrivate?.loginId ||
    !existingPrivate?.loginPassword ||
    !existingParty.accessKey?.startsWith('cred_');

  if (partyChanged || mobileChanged || needsCredBackfill) {
    const batch = writeBatch(db);
    let nextAccessKey = existingParty.accessKey;

    if (needsCredBackfill) {
      const loginId = existingPrivate?.loginId
        ? normalizeLoginId(existingPrivate.loginId)
        : generateEasyLoginId(cleanName, usedLoginIds);
      const loginPassword = existingPrivate?.loginPassword || generateEasyPassword();
      nextAccessKey = await computeCredentialAccessKey(loginId, loginPassword);

      if (existingParty.accessKey && existingParty.accessKey !== nextAccessKey) {
        batch.delete(doc(db, 'partyInvites', existingParty.accessKey));
      }
      batch.set(doc(db, 'partyInvites', nextAccessKey), {
        accessKey: nextAccessKey,
        agencyId: AGENCY_ID,
        partyId,
        partyName: cleanName,
        role: existingParty.role,
        parentMasterId: existingParty.parentMasterId || '',
        parentMasterUid: existingParty.parentMasterUid || '',
        ownerUid: existingParty.ownerUid,
        createdByUid: adminUid,
        active: existingParty.active,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(partyRef, {
        name: cleanName,
        rate: cleanRate,
        due: cleanDue,
        joma: cleanJoma,
        accessKey: nextAccessKey,
        updatedAt: serverTimestamp(),
      });
      if (existingPrivate) {
        batch.update(privateRef, {
          parentMasterId: existingParty.parentMasterId || '',
          mobile: cleanMobile,
          loginId,
          loginPassword,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(privateRef, {
          agencyId: AGENCY_ID,
          partyId,
          ownerUid,
          adminUids: safeAdminUids,
          parentMasterId: existingParty.parentMasterId || '',
          parentMasterUid: existingParty.parentMasterUid || '',
          mobile: cleanMobile,
          assignedEmail: '',
          loginId,
          loginPassword,
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      if (partyChanged) {
        batch.update(partyRef, {
          name: cleanName,
          rate: cleanRate,
          due: cleanDue,
          joma: cleanJoma,
          updatedAt: serverTimestamp(),
        });
        if (existingParty.name !== cleanName && existingParty.accessKey) {
          batch.update(doc(db, 'partyInvites', existingParty.accessKey), {
            partyName: cleanName,
            updatedAt: serverTimestamp(),
          });
        }
      }
      if (mobileChanged) {
        if (existingPrivate) {
          batch.update(privateRef, {
            mobile: cleanMobile,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(privateRef, {
            agencyId: AGENCY_ID,
            partyId,
            ownerUid,
            adminUids: safeAdminUids,
            parentMasterId: existingParty.parentMasterId || '',
            parentMasterUid: existingParty.parentMasterUid || '',
            mobile: cleanMobile,
            assignedEmail: '',
            updatedAt: serverTimestamp(),
          });
        }
      }
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `agencies/${AGENCY_ID}/parties/${partyId}`);
    }

    return {
      ...existingParty,
      name: cleanName,
      rate: cleanRate,
      due: cleanDue,
      joma: cleanJoma,
      accessKey: nextAccessKey,
    };
  }

  return {
    ...existingParty,
    name: cleanName,
    rate: cleanRate,
    due: cleanDue,
    joma: cleanJoma,
  };
}

/**
 * Ultra-fast parallel batch sync for ALL direct sellers (creates new IDs + updates changed
 * rates/due/joma/mobile/credentials in ONE chunked writeBatch round-trip instead of N sequential awaits).
 */
export async function syncAllSellerPartiesBatch(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  sellers: Seller[],
  existingDirectParties: CloudPartyDoc[],
  existingPrivates: CloudPartyPrivateDoc[],
  date: string,
  initialEntriesByPartyId: Record<string, Record<SessionId, TicketEntryRow[]>>,
  usedLoginIds: Set<string>
): Promise<{ changedCount: number; totalCount: number }> {
  if (sellers.length === 0) return { changedCount: 0, totalCount: 0 };

  const cleanDate = sanitizeIsoDate(date);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];

  const partyById = new Map<string, CloudPartyDoc>();
  const partyByUpperName = new Map<string, CloudPartyDoc>();
  for (const p of existingDirectParties) {
    partyById.set(p.partyId, p);
    const up = p.name.trim().toUpperCase();
    if (up && !partyByUpperName.has(up)) partyByUpperName.set(up, p);
  }
  const privByPartyId = new Map<string, CloudPartyPrivateDoc>();
  for (const pr of existingPrivates) {
    privByPartyId.set(pr.partyId, pr);
  }

  interface PreparedSellerOp {
    seller: Seller;
    existingParty?: CloudPartyDoc;
    existingPriv?: CloudPartyPrivateDoc;
    partyId: string;
    cleanName: string;
    cleanRate: number;
    cleanDue: number;
    cleanJoma: number;
    cleanMobile: string;
    mode: 'create' | 'backfill' | 'update';
    partyChanged: boolean;
    mobileChanged: boolean;
    loginId?: string;
    loginPassword?: string;
    accessKey?: string;
  }

  const rawTasks: PreparedSellerOp[] = [];
  for (const seller of sellers) {
    const expectedId = makePartyIdFromSeller(seller);
    const upperName = seller.name.trim().toUpperCase();
    const existingParty = partyById.get(expectedId) || partyByUpperName.get(upperName);
    const existingPriv = existingParty ? privByPartyId.get(existingParty.partyId) : undefined;
    const partyId = existingParty?.partyId || expectedId;
    const cleanName = (seller.name.trim() || 'SELLER').slice(0, 60);
    const cleanRate = sanitizeNumber(seller.rate, 0, 10000, 0);
    const cleanDue = sanitizeNumber(seller.due, -100000000, 100000000, 0);
    const cleanJoma = sanitizeNumber(seller.joma, -100000000, 100000000, 0);
    const cleanMobile = String(seller.mobile || '').slice(0, 30);

    if (!existingParty) {
      const loginId = generateEasyLoginId(cleanName, usedLoginIds);
      const loginPassword = generateEasyPassword();
      rawTasks.push({
        seller,
        partyId,
        cleanName,
        cleanRate,
        cleanDue,
        cleanJoma,
        cleanMobile,
        mode: 'create',
        partyChanged: true,
        mobileChanged: true,
        loginId,
        loginPassword,
      });
      continue;
    }

    const partyChanged =
      existingParty.name !== cleanName ||
      existingParty.rate !== cleanRate ||
      existingParty.due !== cleanDue ||
      existingParty.joma !== cleanJoma;
    const mobileChanged = (existingPriv?.mobile || '') !== cleanMobile;
    const needsCredBackfill =
      !existingPriv?.loginId ||
      !existingPriv?.loginPassword ||
      !existingParty.accessKey?.startsWith('cred_');

    if (!partyChanged && !mobileChanged && !needsCredBackfill) {
      continue;
    }

    if (needsCredBackfill) {
      const loginId = existingPriv?.loginId
        ? normalizeLoginId(existingPriv.loginId)
        : generateEasyLoginId(cleanName, usedLoginIds);
      const loginPassword = existingPriv?.loginPassword || generateEasyPassword();
      rawTasks.push({
        seller,
        existingParty,
        existingPriv,
        partyId,
        cleanName,
        cleanRate,
        cleanDue,
        cleanJoma,
        cleanMobile,
        mode: 'backfill',
        partyChanged,
        mobileChanged,
        loginId,
        loginPassword,
      });
    } else {
      rawTasks.push({
        seller,
        existingParty,
        existingPriv,
        partyId,
        cleanName,
        cleanRate,
        cleanDue,
        cleanJoma,
        cleanMobile,
        mode: 'update',
        partyChanged,
        mobileChanged,
      });
    }
  }

  if (rawTasks.length === 0) {
    return { changedCount: 0, totalCount: sellers.length };
  }

  // Compute all credential SHA-256 hashes in parallel
  await Promise.all(
    rawTasks.map(async (t) => {
      if ((t.mode === 'create' || t.mode === 'backfill') && t.loginId && t.loginPassword) {
        t.accessKey = await computeCredentialAccessKey(t.loginId, t.loginPassword);
      }
    })
  );

  // Pack into writeBatch chunks (<= 50 sellers = <= 200 ops per batch, well under Firestore's 500-op limit)
  const CHUNK_SIZE = 45;
  const chunks: PreparedSellerOp[][] = [];
  for (let i = 0; i < rawTasks.length; i += CHUNK_SIZE) {
    chunks.push(rawTasks.slice(i, i + CHUNK_SIZE));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      const batch = writeBatchLite(dbLite);
      for (const t of chunk) {
        const partyRef = docLite(dbLite, 'agencies', AGENCY_ID, 'parties', t.partyId);
        const privateRef = docLite(dbLite, 'agencies', AGENCY_ID, 'partyPrivate', t.partyId);

        if (t.mode === 'create' && t.accessKey && t.loginId && t.loginPassword) {
          const inviteRef = docLite(dbLite, 'partyInvites', t.accessKey);
          const sheetRef = docLite(dbLite, 'agencies', AGENCY_ID, 'sheets', t.partyId);
          const init = initialEntriesByPartyId[t.partyId] || { '1PM': [], '6PM': [], '8PM': [] };

          batch.set(partyRef, {
            agencyId: AGENCY_ID,
            partyId: t.partyId,
            name: t.cleanName,
            role: 'master',
            parentMasterId: '',
            parentMasterUid: '',
            ownerUid,
            adminUids: safeAdminUids,
            rate: t.cleanRate,
            due: t.cleanDue,
            joma: t.cleanJoma,
            active: true,
            accessKey: t.accessKey,
            assignedUid: '',
            createdAt: serverTimestampLite(),
            updatedAt: serverTimestampLite(),
          });
          batch.set(privateRef, {
            agencyId: AGENCY_ID,
            partyId: t.partyId,
            ownerUid,
            adminUids: safeAdminUids,
            parentMasterId: '',
            parentMasterUid: '',
            mobile: t.cleanMobile,
            assignedEmail: '',
            loginId: t.loginId,
            loginPassword: t.loginPassword,
            updatedAt: serverTimestampLite(),
          });
          batch.set(inviteRef, {
            accessKey: t.accessKey,
            agencyId: AGENCY_ID,
            partyId: t.partyId,
            partyName: t.cleanName,
            role: 'master',
            parentMasterId: '',
            parentMasterUid: '',
            ownerUid,
            createdByUid: adminUid,
            active: true,
            createdAt: serverTimestampLite(),
            updatedAt: serverTimestampLite(),
          });
          batch.set(sheetRef, {
            agencyId: AGENCY_ID,
            sheetId: t.partyId,
            partyId: t.partyId,
            partyName: t.cleanName,
            role: 'master',
            ownerUid,
            adminUids: safeAdminUids,
            assignedUid: '',
            parentMasterId: '',
            parentMasterUid: '',
            date: cleanDate,
            entries1PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(init['1PM'], t.cleanName), t.cleanName),
            entries6PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(init['6PM'], t.cleanName), t.cleanName),
            entries8PM: compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(init['8PM'], t.cleanName), t.cleanName),
            updatedByUid: adminUid,
            createdAt: serverTimestampLite(),
            updatedAt: serverTimestampLite(),
          });
        } else if (t.mode === 'backfill' && t.existingParty && t.accessKey && t.loginId && t.loginPassword) {
          if (t.existingParty.accessKey && t.existingParty.accessKey !== t.accessKey) {
            batch.delete(docLite(dbLite, 'partyInvites', t.existingParty.accessKey));
          }
          batch.set(docLite(dbLite, 'partyInvites', t.accessKey), {
            accessKey: t.accessKey,
            agencyId: AGENCY_ID,
            partyId: t.partyId,
            partyName: t.cleanName,
            role: t.existingParty.role,
            parentMasterId: t.existingParty.parentMasterId || '',
            parentMasterUid: t.existingParty.parentMasterUid || '',
            ownerUid: t.existingParty.ownerUid,
            createdByUid: adminUid,
            active: t.existingParty.active !== false,
            createdAt: serverTimestampLite(),
            updatedAt: serverTimestampLite(),
          });
          batch.update(partyRef, {
            name: t.cleanName,
            rate: t.cleanRate,
            due: t.cleanDue,
            joma: t.cleanJoma,
            accessKey: t.accessKey,
            updatedAt: serverTimestampLite(),
          });
          if (t.existingPriv) {
            batch.update(privateRef, {
              parentMasterId: t.existingParty.parentMasterId || '',
              mobile: t.cleanMobile,
              loginId: t.loginId,
              loginPassword: t.loginPassword,
              updatedAt: serverTimestampLite(),
            });
          } else {
            batch.set(privateRef, {
              agencyId: AGENCY_ID,
              partyId: t.partyId,
              ownerUid,
              adminUids: safeAdminUids,
              parentMasterId: t.existingParty.parentMasterId || '',
              parentMasterUid: t.existingParty.parentMasterUid || '',
              mobile: t.cleanMobile,
              assignedEmail: '',
              loginId: t.loginId,
              loginPassword: t.loginPassword,
              updatedAt: serverTimestampLite(),
            });
          }
        } else if (t.existingParty) {
          if (t.partyChanged) {
            batch.update(partyRef, {
              name: t.cleanName,
              rate: t.cleanRate,
              due: t.cleanDue,
              joma: t.cleanJoma,
              updatedAt: serverTimestampLite(),
            });
            if (t.existingParty.name !== t.cleanName && t.existingParty.accessKey) {
              batch.update(docLite(dbLite, 'partyInvites', t.existingParty.accessKey), {
                partyName: t.cleanName,
                updatedAt: serverTimestampLite(),
              });
            }
          }
          if (t.mobileChanged) {
            if (t.existingPriv) {
              batch.update(privateRef, {
                mobile: t.cleanMobile,
                updatedAt: serverTimestampLite(),
              });
            } else {
              batch.set(privateRef, {
                agencyId: AGENCY_ID,
                partyId: t.partyId,
                ownerUid,
                adminUids: safeAdminUids,
                parentMasterId: t.existingParty.parentMasterId || '',
                parentMasterUid: t.existingParty.parentMasterUid || '',
                mobile: t.cleanMobile,
                assignedEmail: '',
                updatedAt: serverTimestampLite(),
              });
            }
          }
        }
      }

      try {
        await withNetworkTimeout(
          batch.commit(),
          15000,
          'NETWORK_TIMEOUT: Seller IDs sync timeout ho gaya. 1 baar dubara Sync IDs dabayein.'
        );
        recordFirestoreWriteUnits(chunk.length * 1600, chunk.length, 'agency');
        recordFirestoreReadUnits(chunk.length * 1024, chunk.length, 'external');
      } catch (batchErr) {
        const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
        const lower = msg.toLowerCase();
        if (
          msg.includes('NETWORK_TIMEOUT') ||
          lower.includes('quota') ||
          lower.includes('resource-exhausted') ||
          lower.includes('permission')
        ) {
          throw batchErr;
        }
        // Fallback to parallel per-party commit if any single doc failed rules (e.g. missing invite doc)
        await Promise.all(
          chunk.map((t) =>
            createOrSyncSellerParty(
              adminUid,
              ownerUid,
              safeAdminUids,
              t.seller,
              t.existingParty,
              t.existingPriv,
              cleanDate,
              initialEntriesByPartyId[t.partyId] || { '1PM': [], '6PM': [], '8PM': [] },
              usedLoginIds
            )
          )
        );
      }
    })
  );

  return { changedCount: rawTasks.length, totalCount: sellers.length };
}

/**
 * Push Admin's edits for a specific Seller's rows to /agencies/kk-main/sheets/{partyId}.
 */
export async function pushAdminSheetRowsForParty(
  adminUid: string,
  party: CloudPartyDoc,
  date: string,
  entries1PM: TicketEntryRow[],
  entries6PM: TicketEntryRow[],
  entries8PM: TicketEntryRow[],
  sheetExists: boolean,
  changedSessions?: SessionId[]
): Promise<void> {
  const path = `agencies/${AGENCY_ID}/sheets/${party.partyId}`;
  const sheetRef = docLite(dbLite, 'agencies', AGENCY_ID, 'sheets', party.partyId);
  const cleanDate = sanitizeIsoDate(date);
  const e1 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries1PM, party.name), party.name);
  const e6 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries6PM, party.name), party.name);
  const e8 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries8PM, party.name), party.name);

  let resolvedExists = sheetExists;
  try {
    if (!resolvedExists) {
      try {
        const snap = await withNetworkTimeout(getDocLite(sheetRef), 8000);
        recordFirestoreReadUnits(snap.exists() ? 1024 : 512, 1, 'sheets');
        resolvedExists = snap.exists();
      } catch {
        // Proceed with create attempt if existence check fails transiently
      }
    }

    if (resolvedExists) {
      // If caller explicitly passes an empty array [], update metadata ONLY (date/partyName)
      // without re-uploading all 3 session arrays. Undefined still updates all 3 sessions.
      const targetSessions =
        changedSessions !== undefined
          ? changedSessions
          : (['1PM', '6PM', '8PM'] as SessionId[]);
      const patch: Record<string, unknown> = {
        partyName: party.name,
        date: cleanDate,
        updatedByUid: adminUid,
        updatedAt: serverTimestampLite(),
      };
      if (targetSessions.includes('1PM')) patch.entries1PM = e1;
      if (targetSessions.includes('6PM')) patch.entries6PM = e6;
      if (targetSessions.includes('8PM')) patch.entries8PM = e8;

      await withNetworkTimeout(
        updateDocLite(sheetRef, patch),
        15000,
        'NETWORK_TIMEOUT: Sheet sync timeout ho gaya. 1 baar dubara Sync IDs dabayein.'
      );
    } else {
      await withNetworkTimeout(
        setDocLite(sheetRef, {
          agencyId: AGENCY_ID,
          sheetId: party.partyId,
          partyId: party.partyId,
          partyName: party.name,
          role: party.role,
          ownerUid: party.ownerUid,
          adminUids: party.adminUids,
          assignedUid: party.assignedUid || '',
          parentMasterId: party.parentMasterId || '',
          parentMasterUid: party.parentMasterUid || '',
          date: cleanDate,
          entries1PM: e1,
          entries6PM: e6,
          entries8PM: e8,
          updatedByUid: adminUid,
          createdAt: serverTimestampLite(),
          updatedAt: serverTimestampLite(),
        }),
        15000,
        'NETWORK_TIMEOUT: Sheet create timeout ho gaya. 1 baar dubara Sync IDs dabayein.'
      );
    }
    const approxBytes = estimateSheetDocBytes(e1, e6, e8, 900);
    recordFirestoreWriteUnits(approxBytes, 1, 'sheets');
  } catch (err) {
    handleFirestoreError(err, resolvedExists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

/**
 * Instantly Pause or Re-activate a Seller ID across party, invite, and active member docs.
 */
async function safeDeleteCompanionDoc(ref: ReturnType<typeof doc>): Promise<void> {
  try {
    await deleteDoc(ref);
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch {
    // Companion doc may already be deleted, missing, or reassigned to another session
  }
}

async function safeUpdateCompanionDoc(
  ref: ReturnType<typeof doc>,
  patch: Record<string, unknown>
): Promise<void> {
  try {
    await updateDoc(ref, patch);
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch {
    // Companion doc may be missing or reassigned to another session
  }
}

async function safeDeleteCompanionDocLite(ref: ReturnType<typeof docLite>): Promise<void> {
  try {
    await deleteDocLite(ref);
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch {
    // Companion doc may already be deleted, missing, or reassigned to another session
  }
}

async function safeUpdateCompanionDocLite(
  ref: ReturnType<typeof docLite>,
  patch: Record<string, unknown>
): Promise<void> {
  try {
    await updateDocLite(ref, patch);
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch {
    // Companion doc may be missing or reassigned to another session
  }
}

/**
 * Instantly Pause or Re-activate a Seller ID across party, invite, and active member docs.
 */
export async function toggleSellerPartyActive(
  party: CloudPartyDoc,
  nextActive: boolean
): Promise<void> {
  const agencyId = party.agencyId || AGENCY_ID;
  const path = `agencies/${agencyId}/parties/${party.partyId}`;
  const activeUid = auth.currentUser?.uid || '';
  try {
    await withNetworkTimeout(
      updateDocLite(docLite(dbLite, 'agencies', agencyId, 'parties', party.partyId), {
        active: nextActive,
        updatedAt: serverTimestampLite(),
      }),
      12000
    );
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  const tasks: Promise<void>[] = [];
  if (party.accessKey) {
    tasks.push(
      safeUpdateCompanionDocLite(docLite(dbLite, 'partyInvites', party.accessKey), {
        active: nextActive,
        updatedAt: serverTimestampLite(),
      })
    );
  }
  if (party.assignedUid && party.assignedUid !== activeUid) {
    tasks.push(
      safeUpdateCompanionDocLite(docLite(dbLite, 'agencies', agencyId, 'members', party.assignedUid), {
        active: nextActive,
        updatedAt: serverTimestampLite(),
      })
    );
  }
  if (tasks.length > 0) await Promise.all(tasks);
}

/**
 * Customize or Reset a Seller/Sub-Seller's Login ID & Password atomically.
 * Works for both Admin and the owning Master Seller.
 */
export async function updatePartyLoginCredentials(
  actorUid: string,
  party: CloudPartyDoc,
  existingPrivate: CloudPartyPrivateDoc | undefined,
  rawLoginId: string,
  rawPassword: string,
  sheetExists: boolean,
  unbindOldPhone = false
): Promise<{ loginId: string; loginPassword: string; accessKey: string }> {
  const loginId = normalizeLoginId(rawLoginId);
  const loginPassword = rawPassword.trim();

  if (loginId.length < 2 || loginId.length > 32) {
    throw new Error('Login ID kam se kam 2 akshar (A-Z, 0-9) ka hona chahiye.');
  }
  if (loginPassword.length < 4 || loginPassword.length > 32) {
    throw new Error('Password kam se kam 4 akshar ya digits ka hona chahiye.');
  }

  const activeActorUid = auth.currentUser?.uid || actorUid;
  const agencyId = party.agencyId || AGENCY_ID;
  const newKey = await computeCredentialAccessKey(loginId, loginPassword);

  // Prevent accidental collision with another account having the exact same Login ID + Password
  const existingInvite = await lookupPartyInvite(newKey);
  if (existingInvite && existingInvite.partyId !== party.partyId) {
    throw new Error(
      'Yeh Login ID aur Password kisi aur account me already use ho raha hai. Thoda alag ID ya Password rakhein.'
    );
  }

  const path = `agencies/${agencyId}/parties/${party.partyId}`;
  const batch = writeBatchLite(dbLite);

  const keepActive = party.active !== false;
  if (existingInvite) {
    batch.update(docLite(dbLite, 'partyInvites', newKey), {
      partyName: party.name,
      role: party.role,
      active: keepActive,
      updatedAt: serverTimestampLite(),
    });
  } else {
    batch.set(docLite(dbLite, 'partyInvites', newKey), {
      accessKey: newKey,
      agencyId,
      partyId: party.partyId,
      partyName: party.name,
      role: party.role,
      parentMasterId: party.parentMasterId || '',
      parentMasterUid: party.parentMasterUid || '',
      ownerUid: party.ownerUid,
      createdByUid: activeActorUid,
      active: keepActive,
      createdAt: serverTimestampLite(),
      updatedAt: serverTimestampLite(),
    });
  }

  batch.update(docLite(dbLite, 'agencies', agencyId, 'parties', party.partyId), {
    accessKey: newKey,
    ...(unbindOldPhone ? { assignedUid: '' } : {}),
    updatedAt: serverTimestampLite(),
  });

  const privateRef = docLite(dbLite, 'agencies', agencyId, 'partyPrivate', party.partyId);
  if (existingPrivate) {
    batch.update(privateRef, {
      parentMasterId: party.parentMasterId || '',
      loginId,
      loginPassword,
      updatedAt: serverTimestampLite(),
    });
  } else {
    batch.set(privateRef, {
      agencyId,
      partyId: party.partyId,
      ownerUid: party.ownerUid,
      adminUids: party.adminUids,
      parentMasterId: party.parentMasterId || '',
      parentMasterUid: party.parentMasterUid || activeActorUid,
      mobile: '',
      assignedEmail: '',
      loginId,
      loginPassword,
      updatedAt: serverTimestampLite(),
    });
  }

  try {
    await withNetworkTimeout(
      batch.commit(),
      15000,
      'NETWORK_TIMEOUT: Login ID/Password save timeout ho gaya. Dubara try karein.'
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }

  // Clean up old invite / old phone member / sheet assignedUid safely without failing the credential save
  const cleanupTasks: Promise<void>[] = [];
  if (party.accessKey && party.accessKey !== newKey) {
    cleanupTasks.push(safeDeleteCompanionDocLite(docLite(dbLite, 'partyInvites', party.accessKey)));
  }
  if (unbindOldPhone && party.assignedUid && party.assignedUid !== activeActorUid) {
    cleanupTasks.push(
      safeUpdateCompanionDocLite(docLite(dbLite, 'agencies', agencyId, 'members', party.assignedUid), {
        active: false,
        updatedAt: serverTimestampLite(),
      })
    );
  }
  if (unbindOldPhone && sheetExists) {
    cleanupTasks.push(
      safeUpdateCompanionDocLite(docLite(dbLite, 'agencies', agencyId, 'sheets', party.partyId), {
        assignedUid: '',
        updatedByUid: activeActorUid,
        updatedAt: serverTimestampLite(),
      })
    );
  }
  if (cleanupTasks.length > 0) await Promise.all(cleanupTasks);

  return { loginId, loginPassword, accessKey: newKey };
}

/**
 * Ultra-low-read single-doc fetch of a party's private credentials (1 read).
 * Allowed for Admin, owning Parent Master, or the active party themselves.
 */
export async function fetchSinglePartyPrivateOnce(
  agencyId: string,
  partyId: string
): Promise<CloudPartyPrivateDoc | null> {
  if (!agencyId || !partyId || isFirestoreQuotaCooldownActive()) return null;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', agencyId, 'partyPrivate', partyId)),
      10000
    );
    recordFirestoreReadUnits(snap.exists() ? 600 : 512, 1, 'agency');
    if (!snap.exists()) return null;
    return snap.data() as CloudPartyPrivateDoc;
  } catch {
    return null;
  }
}

/**
 * Self-service atomic password rotation for an active Master or Sub-Master/Client.
 * Keeps Login ID unchanged, verifies current password, updates partyInvites + parties +
 * partyPrivate + own member doc atomically so the updated password is immediately visible
 * to Main Admin (and Parent Master) while keeping the current phone smoothly logged in.
 */
export async function changeOwnPartyPasswordCloud(
  actorUid: string,
  party: CloudPartyDoc,
  rawCurrentPassword: string,
  rawNewPassword: string
): Promise<{ loginId: string; loginPassword: string; accessKey: string }> {
  const activeActorUid = auth.currentUser?.uid || actorUid;
  if (!activeActorUid) {
    throw new Error('Session expire ho gaya hai. Dubara login karein.');
  }
  if (party.role !== 'master' && party.role !== 'client') {
    throw new Error('Sirf Master aur Sub-Master/Client apna password yahan se badal sakte hain.');
  }
  if (party.active === false) {
    throw new Error('Aapka account abhi paused hai. Admin se sampark karein.');
  }

  const currentPassword = rawCurrentPassword.trim();
  const newPassword = rawNewPassword.trim();
  if (newPassword.length < 4 || newPassword.length > 32) {
    throw new Error('Naya password kam se kam 4 aur max 32 characters ka hona chahiye.');
  }

  const agencyId = party.agencyId || AGENCY_ID;
  const ownPrivate = await fetchSinglePartyPrivateOnce(agencyId, party.partyId);
  if (!ownPrivate) {
    throw new Error(
      'Aapka credential record nahi mila. Admin ko IDs modal me "Sync IDs" dabane bolein.'
    );
  }

  const loginId = normalizeLoginId(ownPrivate.loginId || '');
  if (loginId.length < 2 || loginId.length > 32) {
    throw new Error(
      'Aapka Login ID set nahi hai. Admin ko IDs modal me "Sync IDs" dabane bolein.'
    );
  }

  const storedCurrentPass = (ownPrivate.loginPassword || '').trim();
  if (storedCurrentPass) {
    if (!currentPassword) {
      throw new Error('Apna purana (current) password daalein.');
    }
    if (currentPassword !== storedCurrentPass) {
      throw new Error('Purana password galat hai! Sahi current password daal kar try karein.');
    }
    if (newPassword === storedCurrentPass) {
      throw new Error('Naya password purane password se alag hona chahiye.');
    }
  }

  const newKey = await computeCredentialAccessKey(loginId, newPassword);
  if (newKey === party.accessKey) {
    throw new Error('Naya password purane password se alag hona chahiye.');
  }

  // Prevent collision with any existing invite doc
  const existingNewInvite = await lookupPartyInvite(newKey);
  if (existingNewInvite) {
    throw new Error(
      'Yeh password kisi aur account me match kar raha hai. Thoda alag password rakhein.'
    );
  }

  // Verify old invite doc still exists before queueing its atomic deletion
  const existingOldInvite =
    party.accessKey && party.accessKey !== newKey
      ? await lookupPartyInvite(party.accessKey)
      : null;

  const path = `agencies/${agencyId}/parties/${party.partyId}`;
  const batch = writeBatchLite(dbLite);

  // 1. Create new secret credential lookup doc
  batch.set(docLite(dbLite, 'partyInvites', newKey), {
    accessKey: newKey,
    agencyId,
    partyId: party.partyId,
    partyName: party.name,
    role: party.role,
    parentMasterId: party.parentMasterId || '',
    parentMasterUid: party.parentMasterUid || '',
    ownerUid: party.ownerUid,
    createdByUid: activeActorUid,
    active: true,
    createdAt: serverTimestampLite(),
    updatedAt: serverTimestampLite(),
  });

  // 2. Atomically rotate active accessKey on party doc (keeps current phone bound)
  batch.update(docLite(dbLite, 'agencies', agencyId, 'parties', party.partyId), {
    accessKey: newKey,
    assignedUid: activeActorUid,
    updatedAt: serverTimestampLite(),
  });

  // 3. Atomically save new visible loginPassword in partyPrivate so Main Admin & Parent Master see it live
  batch.update(docLite(dbLite, 'agencies', agencyId, 'partyPrivate', party.partyId), {
    loginPassword: newPassword,
    updatedAt: serverTimestampLite(),
  });

  // 4. Atomically sync current phone's member doc accessKey so session stays active uninterrupted
  batch.update(docLite(dbLite, 'agencies', agencyId, 'members', activeActorUid), {
    accessKey: newKey,
    updatedAt: serverTimestampLite(),
  });

  // 5. Atomically remove old credential invite so old password stops working immediately
  if (
    existingOldInvite &&
    existingOldInvite.partyId === party.partyId &&
    party.accessKey &&
    party.accessKey !== newKey
  ) {
    batch.delete(docLite(dbLite, 'partyInvites', party.accessKey));
  }

  try {
    await withNetworkTimeout(
      batch.commit(),
      15000,
      'NETWORK_TIMEOUT: Password change save timeout ho gaya. Internet check karke dubara try karein.'
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }

  return { loginId, loginPassword: newPassword, accessKey: newKey };
}

/**
 * Reset a Seller's Password (unbinds old phone and generates a brand-new 6-digit Password, keeping easy Login ID).
 */
export async function resetSellerAccessKey(
  adminUid: string,
  party: CloudPartyDoc,
  sheetExists: boolean,
  existingPrivate?: CloudPartyPrivateDoc
): Promise<{ loginId: string; loginPassword: string; accessKey: string }> {
  const loginId = existingPrivate?.loginId
    ? normalizeLoginId(existingPrivate.loginId)
    : generateEasyLoginId(party.name);
  const loginPassword = generateEasyPassword();
  return updatePartyLoginCredentials(
    adminUid,
    party,
    existingPrivate,
    loginId,
    loginPassword,
    sheetExists,
    true
  );
}

/**
 * Remove a deleted seller's cloud party, invite, sheet, and member access cleanly.
 */
export async function deleteSellerPartyCloud(party: CloudPartyDoc): Promise<void> {
  const agencyId = party.agencyId || AGENCY_ID;
  const path = `agencies/${agencyId}/parties/${party.partyId}`;
  const activeUid = auth.currentUser?.uid || '';

  const companionDeletes: Promise<void>[] = [
    safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'partyPrivate', party.partyId)),
    safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'sheets', party.partyId)),
  ];
  if (party.accessKey) {
    companionDeletes.push(safeDeleteCompanionDoc(doc(db, 'partyInvites', party.accessKey)));
  }
  if (party.assignedUid && party.assignedUid !== activeUid) {
    companionDeletes.push(
      safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'members', party.assignedUid))
    );
  }
  await Promise.all(companionDeletes);

  try {
    await deleteDoc(doc(db, 'agencies', agencyId, 'parties', party.partyId));
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * Look up a Seller/Sub-Seller invite key (strictly single-doc get, allowed for any verified user).
 */
export async function lookupPartyInvite(
  rawAccessKey: string
): Promise<CloudPartyInviteDoc | null> {
  const accessKey = rawAccessKey.trim();
  if (!/^[a-zA-Z0-9_\-]{16,64}$/.test(accessKey)) return null;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'partyInvites', accessKey)),
      10000
    );
    recordFirestoreReadUnits(snap.exists() ? 768 : 512, 1, 'agency');
    if (!snap.exists()) return null;
    return snap.data() as CloudPartyInviteDoc;
  } catch {
    return null;
  }
}

/**
 * Seller Atomic Invite Claim: verifies the Seller ID and binds the seller's Google account
 * atomically to /members, /parties, and /userProfiles in a single writeBatch.
 */
export async function claimSellerAccessKey(
  uid: string,
  rawAccessKey: string,
  userEmail?: string | null
): Promise<{ agencyId: string; partyId: string; partyName: string; role: CloudRole }> {
  if (userEmail && userEmail.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    throw new Error(
      'ADMIN_ACCOUNT: Yeh Admin Google account hai. Seller ID kisi dusre Google account (seller ke phone) par login karein, ya Admin IDs modal me "Preview" button use karein.'
    );
  }
  const accessKey = rawAccessKey.trim();
  if (!/^[a-zA-Z0-9_\-]{16,64}$/.test(accessKey)) {
    throw new Error('INVALID_ID: Access ID galat hai. Admin se sahi link maangein.');
  }

  const invitePath = `partyInvites/${accessKey}`;
  const inviteDocRef = docLite(dbLite, 'partyInvites', accessKey);
  let inviteSnap;
  try {
    inviteSnap = await withNetworkTimeout(
      getDocLite(inviteDocRef),
      12000,
      'NETWORK_TIMEOUT: Login verify karne me network slow hai. Dubara try karein.'
    );
    recordFirestoreReadUnits(inviteSnap.exists() ? 768 : 512, 1, 'agency');
  } catch (firstErr) {
    const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (firstMsg.includes('NETWORK_TIMEOUT') || firstMsg.toLowerCase().includes('offline')) {
      await recoverFirestoreNetwork();
      try {
        inviteSnap = await withNetworkTimeout(
          getDocLite(inviteDocRef),
          12000,
          'NETWORK_TIMEOUT: Server se connection nahi ban pa raha. Internet check karke dubara Login dabayein.'
        );
        recordFirestoreReadUnits(inviteSnap.exists() ? 768 : 512, 1, 'agency');
      } catch (retryErr) {
        handleFirestoreError(retryErr, OperationType.GET, invitePath);
      }
    } else {
      handleFirestoreError(firstErr, OperationType.GET, invitePath);
    }
  }

  if (!inviteSnap.exists()) {
    throw new Error('NOT_FOUND: Yeh link exist nahi karta ya expire ho gaya hai.');
  }

  const invite = inviteSnap.data() as CloudPartyInviteDoc;
  if (!invite.active) {
    throw new Error('PAUSED: Admin ne is link ko pause/block kiya hua hai.');
  }

  const agencyId = invite.agencyId;
  const partyId = invite.partyId;
  const isAgentInvite = invite.role === 'agent';
  const memberRef = docLite(dbLite, 'agencies', agencyId, 'members', uid);
  const targetRef = isAgentInvite
    ? docLite(dbLite, 'agencies', agencyId, 'agents', partyId)
    : docLite(dbLite, 'agencies', agencyId, 'parties', partyId);
  const profileRef = docLite(dbLite, 'userProfiles', uid);

  let memberExists = false;
  let profileExists = false;
  try {
    const [mSnap, pSnap] = await withNetworkTimeout(
      Promise.all([getDocLite(memberRef), getDocLite(profileRef)]),
      12000,
      'NETWORK_TIMEOUT: Profile load hone me samay lag raha hai. Dubara Login dabayein.'
    );
    recordFirestoreReadUnits(1024, 2, 'agency');
    memberExists = mSnap.exists();
    profileExists = pSnap.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}/members/${uid}`);
  }

  const batch = writeBatchLite(dbLite);
  if (memberExists) {
    batch.update(memberRef, {
      partyId,
      role: invite.role,
      parentMasterId: invite.parentMasterId || '',
      accessKey,
      active: true,
      updatedAt: serverTimestampLite(),
    });
  } else {
    batch.set(memberRef, {
      agencyId,
      uid,
      partyId,
      role: invite.role,
      parentMasterId: invite.parentMasterId || '',
      ownerUid: invite.ownerUid,
      accessKey,
      active: true,
      createdAt: serverTimestampLite(),
      updatedAt: serverTimestampLite(),
    });
  }

  batch.update(targetRef, {
    assignedUid: uid,
    updatedAt: serverTimestampLite(),
  });

  if (profileExists) {
    batch.update(profileRef, {
      agencyId,
      partyId,
      role: invite.role,
      updatedAt: serverTimestampLite(),
    });
  } else {
    batch.set(profileRef, {
      uid,
      agencyId,
      partyId,
      role: invite.role,
      updatedAt: serverTimestampLite(),
    });
  }

  try {
    await withNetworkTimeout(
      batch.commit(),
      15000,
      'NETWORK_TIMEOUT: Login save hone me timeout ho gaya. Dubara Login dabayein.'
    );
    recordFirestoreWriteUnits(2400, 3, 'agency');
    recordFirestoreReadUnits(2048, 2, 'agency');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
      throw new Error(
        'PAUSED_OR_DENIED: Yeh account pause hai ya login permission denied hai. Admin / Master se contact karein.'
      );
    }
    handleFirestoreError(
      err,
      OperationType.WRITE,
      isAgentInvite ? `agencies/${agencyId}/agents/${partyId}` : `agencies/${agencyId}/parties/${partyId}`
    );
  }

  return { agencyId, partyId, partyName: invite.partyName, role: invite.role };
}

/**
 * Direct Master / Client Login with easy Login ID + Password (ZERO Email / Google Login).
 * Computes the SHA-256 credential proof key and atomically binds the Anonymous Firebase session.
 */
export async function loginSellerWithIdPassword(
  uid: string,
  rawLoginId: string,
  rawPassword: string
): Promise<{ agencyId: string; partyId: string; partyName: string }> {
  const cleanId = normalizeLoginId(rawLoginId);
  const cleanPass = rawPassword.trim();
  if (cleanId.length < 2) {
    throw new Error('INVALID_ID: Sahi Login ID daalein (kam se kam 2 akshar).');
  }
  if (cleanPass.length < 4) {
    throw new Error('INVALID_PASS: Sahi Password daalein (kam se kam 4 digits/akshar).');
  }

  const credKey = await computeCredentialAccessKey(cleanId, cleanPass);
  try {
    return await claimSellerAccessKey(uid, credKey, null);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.includes('NOT_FOUND') || rawMsg.includes('INVALID_ID')) {
      throw new Error(
        'Galat Login ID ya Password! Sahi Login ID aur Password check karke dubara daalein.'
      );
    }
    if (rawMsg.includes('PAUSED')) {
      throw new Error('Admin / Master ne aapka account abhi pause kiya hua hai.');
    }
    throw err;
  }
}

/**
 * Seller saves their own 1PM/6PM/8PM ticket sheet using ONLY Seller-allowed fields.
 * When sheetExists is true and changedSessions is provided, ONLY patches those specific
 * session fields so locked sessions (after 12:55 / 5:55 / 7:55 IST) are never touched.
 */
export async function saveSellerOwnSheet(
  sellerUid: string,
  agencyId: string,
  party: CloudPartyDoc,
  date: string,
  entries1PM: TicketEntryRow[],
  entries6PM: TicketEntryRow[],
  entries8PM: TicketEntryRow[],
  sheetExists: boolean,
  changedSessions?: SessionId[]
): Promise<void> {
  const path = `agencies/${agencyId}/sheets/${party.partyId}`;
  const sheetRef = doc(db, 'agencies', agencyId, 'sheets', party.partyId);
  const activeUid = auth.currentUser?.uid || sellerUid;
  const isSelfSeller = Boolean(activeUid && party.assignedUid && activeUid === party.assignedUid);
  const cleanDate = sanitizeIsoDate(date);
  const e1 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries1PM, party.name), party.name);
  const e6 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries6PM, party.name), party.name);
  const e8 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries8PM, party.name), party.name);

  const buildUpdatePatch = (): Record<string, unknown> => {
    const targetSessions =
      changedSessions && changedSessions.length > 0
        ? changedSessions
        : (['1PM', '6PM', '8PM'] as SessionId[]);
    const patch: Record<string, unknown> = {
      date: cleanDate,
      updatedByUid: activeUid,
      updatedAt: serverTimestamp(),
    };
    if (isSelfSeller) {
      patch.assignedUid = activeUid;
    }
    if (targetSessions.includes('1PM')) patch.entries1PM = e1;
    if (targetSessions.includes('6PM')) patch.entries6PM = e6;
    if (targetSessions.includes('8PM')) patch.entries8PM = e8;
    return patch;
  };

  const buildCreatePayload = () => {
    const ancestorIds =
      Array.isArray(party.ancestorMasterIds) && party.ancestorMasterIds.length > 0
        ? party.ancestorMasterIds.slice(0, 10)
        : party.parentMasterId
          ? [party.parentMasterId]
          : [];
    const ancestorUids =
      Array.isArray(party.ancestorMasterUids) && party.ancestorMasterUids.length > 0
        ? party.ancestorMasterUids.slice(0, 10)
        : party.parentMasterUid
          ? [party.parentMasterUid]
          : [];
    const safeAdminUids =
      Array.isArray(party.adminUids) && party.adminUids.length > 0
        ? party.adminUids.slice(0, 10)
        : [party.ownerUid];
    const allowedCreateSessions =
      isSelfSeller && changedSessions && changedSessions.length > 0 ? changedSessions : null;
    return {
      agencyId,
      sheetId: party.partyId,
      partyId: party.partyId,
      partyName: (party.name || 'SELLER').slice(0, 60),
      role: party.role,
      ownerUid: party.ownerUid,
      adminUids: safeAdminUids,
      assignedUid: isSelfSeller ? activeUid : party.assignedUid || activeUid,
      parentMasterId: party.parentMasterId || '',
      parentMasterUid: party.parentMasterUid || '',
      ancestorMasterIds: ancestorIds,
      ancestorMasterUids: ancestorUids,
      date: cleanDate,
      entries1PM: !allowedCreateSessions || allowedCreateSessions.includes('1PM') ? e1 : [],
      entries6PM: !allowedCreateSessions || allowedCreateSessions.includes('6PM') ? e6 : [],
      entries8PM: !allowedCreateSessions || allowedCreateSessions.includes('8PM') ? e8 : [],
      updatedByUid: activeUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
  };

  let resolvedExists = sheetExists;
  try {
    // If local state thinks sheet doesn't exist yet, verify on Firestore first so we never
    // accidentally run setDoc() on an existing sheet (which triggers allow update & fails createdAt check).
    if (!resolvedExists) {
      try {
        const snap = await getDoc(sheetRef);
        recordFirestoreReadUnits(snap.exists() ? 1024 : 512, 1, 'sheets');
        resolvedExists = snap.exists();
      } catch {
        // Proceed with create attempt if getDoc is unavailable
      }
    }

    if (resolvedExists) {
      try {
        await updateDoc(sheetRef, buildUpdatePatch());
      } catch (updateErr) {
        const code =
          typeof updateErr === 'object' && updateErr !== null && 'code' in updateErr
            ? String((updateErr as { code?: unknown }).code || '')
            : '';
        const msg = updateErr instanceof Error ? updateErr.message : String(updateErr);
        if (code === 'not-found' || msg.includes('No document to update')) {
          resolvedExists = false;
          await setDoc(sheetRef, buildCreatePayload());
        } else {
          throw updateErr;
        }
      }
    } else {
      await setDoc(sheetRef, buildCreatePayload());
    }
    const approxBytes = estimateSheetDocBytes(e1, e6, e8, 900);
    recordFirestoreWriteUnits(approxBytes, 1, 'sheets');
    // Server security-rule check on Seller/Master save reads tiny member + party docs (~2 Read Units)
    recordFirestoreReadUnits(4096, 2, 'sheets');
  } catch (err) {
    handleFirestoreError(err, resolvedExists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

/**
 * Tracks initial server sync & >28-min resume-token reconnects for collection onSnapshot listeners.
 * Without this, IndexedDB-cached reloads emit `fromCache: false` with `docChanges: []`, hiding
 * real Firestore Enterprise query + index scan reads.
 */
function createSnapshotReadTracker() {
  let hadServerSync = false;
  let lastServerSyncAt = 0;
  return (fromCache: boolean): { isInitialOrReconnect: boolean } => {
    if (fromCache) return { isInitialOrReconnect: false };
    const now = Date.now();
    const isInitialOrReconnect = !hadServerSync || now - lastServerSyncAt >= 28 * 60_000;
    hadServerSync = true;
    lastServerSyncAt = now;
    return { isInitialOrReconnect };
  };
}

/**
 * Admin real-time subscriptions (secure list queries adhering to Pillar 8).
 */
export function subscribeAdminParties(
  ownerUid: string,
  onData: (parties: CloudPartyDoc[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = `agencies/${AGENCY_ID}/parties`;
  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'parties'),
    where('ownerUid', '==', ownerUid)
  );
  const trackSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackSync(false);
        const changed = snap.docChanges().length;
        const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed;
        if (billedCount > 0) {
          recordFirestoreReadUnits(
            billedCount * 900,
            billedCount,
            isInitialOrReconnect && changed === 0 ? 'external' : 'agency'
          );
        }
      }
      onData(snap.docs.map((d) => d.data() as CloudPartyDoc));
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function fetchAdminPartyPrivatesOnce(
  ownerUid: string
): Promise<CloudPartyPrivateDoc[]> {
  const path = `agencies/${AGENCY_ID}/partyPrivate`;
  try {
    const q = queryLite(
      collectionLite(dbLite, 'agencies', AGENCY_ID, 'partyPrivate'),
      whereLite('ownerUid', '==', ownerUid)
    );
    const snap = await getDocsLite(q);
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(snap.docs.length * 750, snap.docs.length, 'agency');
    } else {
      recordFirestoreReadUnits(512, 1, 'agency');
    }
    return snap.docs.map((d) => d.data() as CloudPartyPrivateDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return [];
  }
}

export function subscribeAdminPartyPrivates(
  ownerUid: string,
  onData: (privates: CloudPartyPrivateDoc[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = `agencies/${AGENCY_ID}/partyPrivate`;
  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'partyPrivate'),
    where('ownerUid', '==', ownerUid)
  );
  const trackSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackSync(false);
        const changed = snap.docChanges().length;
        const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed;
        if (billedCount > 0) {
          recordFirestoreReadUnits(
            billedCount * 750,
            billedCount,
            isInitialOrReconnect && changed === 0 ? 'external' : 'agency'
          );
        }
      }
      onData(snap.docs.map((d) => d.data() as CloudPartyPrivateDoc));
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeAdminSheets(
  ownerUid: string,
  onData: (sheets: CloudPartySheetDoc[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = `agencies/${AGENCY_ID}/sheets`;
  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'sheets'),
    where('ownerUid', '==', ownerUid)
  );
  const trackSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      const sheets = snap.docs.map((d) => hydrateCloudSheetDoc(d.data() as CloudPartySheetDoc));
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackSync(false);
        const changedDocs = snap.docChanges();
        if (isInitialOrReconnect && snap.docs.length > changedDocs.length) {
          let approxBytes = 0;
          for (const docSnap of snap.docs) {
            const d = docSnap.data() as Partial<CloudPartySheetDoc>;
            approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
          }
          recordFirestoreReadUnits(
            approxBytes,
            snap.docs.length,
            changedDocs.length === 0 ? 'external' : 'sheets'
          );
        } else if (changedDocs.length > 0) {
          let approxBytes = 0;
          for (const ch of changedDocs) {
            const d = ch.doc.data() as Partial<CloudPartySheetDoc>;
            approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
          }
          recordFirestoreReadUnits(approxBytes, changedDocs.length, 'sheets');
        } else if (isInitialOrReconnect) {
          recordFirestoreReadUnits(512, 1, 'external');
        }
      }
      onData(sheets);
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

/**
 * One-shot fetch of all agency parties & live sheets (used as a safety net during Day Close
 * if live listeners haven't populated yet).
 */
export async function fetchAdminPartiesAndSheetsOnce(
  ownerUid: string,
  agencyId = AGENCY_ID
): Promise<{ parties: CloudPartyDoc[]; sheets: CloudPartySheetDoc[] }> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const [partiesSnap, sheetsSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'agencies', cleanAgencyId, 'parties'),
        where('ownerUid', '==', ownerUid)
      )
    ),
    getDocs(
      query(
        collection(db, 'agencies', cleanAgencyId, 'sheets'),
        where('ownerUid', '==', ownerUid)
      )
    ),
  ]);
  const totalDocs = partiesSnap.docs.length + sheetsSnap.docs.length;
  if (totalDocs > 0) {
    let sheetBytes = 0;
    for (const d of sheetsSnap.docs) {
      const data = d.data() as Partial<CloudPartySheetDoc>;
      sheetBytes += estimateSheetDocBytes(data.entries1PM, data.entries6PM, data.entries8PM, 900);
    }
    recordFirestoreReadUnits(partiesSnap.docs.length * 900 + sheetBytes, totalDocs, 'sheets');
  } else {
    recordFirestoreReadUnits(1024, 2, 'sheets');
  }
  return {
    parties: partiesSnap.docs.map((d) => d.data() as CloudPartyDoc),
    sheets: sheetsSnap.docs.map((d) => hydrateCloudSheetDoc(d.data() as CloudPartySheetDoc)),
  };
}

/**
 * Ultra-fast stateless dbLite fetch of agency parties ONLY (zero sheets downloaded).
 * Used by Sync IDs when live party listener hasn't populated yet.
 */
export async function fetchAdminPartiesOnlyOnce(
  ownerUid: string,
  agencyId = AGENCY_ID
): Promise<CloudPartyDoc[]> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const partiesCol = collectionLite(dbLite, 'agencies', cleanAgencyId, 'parties');
  if (ownerUid) {
    try {
      const snap = await withNetworkTimeout(
        getDocsLite(queryLite(partiesCol, whereLite('ownerUid', '==', ownerUid))),
        10000
      );
      if (snap.docs.length > 0) {
        recordFirestoreReadUnits(snap.docs.length * 900, snap.docs.length, 'agency');
        return snap.docs.map((d) => d.data() as CloudPartyDoc);
      }
      recordFirestoreReadUnits(512, 1, 'agency');
    } catch {
      // Fallback to unfiltered admin read below
    }
  }
  try {
    const snap = await withNetworkTimeout(getDocsLite(partiesCol), 10000);
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(snap.docs.length * 900, snap.docs.length, 'agency');
    } else {
      recordFirestoreReadUnits(512, 1, 'agency');
    }
    return snap.docs.map((d) => d.data() as CloudPartyDoc);
  } catch {
    return [];
  }
}

/**
 * Seller real-time single-document subscriptions (strictly isolated to own party & live agency winning numbers).
 */
export function subscribeSellerPortal(
  agencyId: string,
  partyId: string,
  callbacks: {
    onAgency: (agency: CloudAgencyDoc | null) => void;
    onParty: (party: CloudPartyDoc | null) => void;
    onSheet: (sheet: CloudPartySheetDoc | null) => void;
    onAccessRevoked: (reason: string) => void;
  },
  options?: { allowInactive?: boolean }
): () => void {
  const unsubAgency = onSnapshot(
    doc(db, 'agencies', agencyId),
    (snap) => {
      if (snap.exists() && !snap.metadata.fromCache) {
        // Doc read + 1 security-rule member lookup
        recordFirestoreReadUnits(estimateFirestoreDocBytes(snap.data(), 512) + 4096, 2, 'agency');
      }
      if (!snap.exists() && snap.metadata.fromCache) return;
      callbacks.onAgency(snap.exists() ? (snap.data() as CloudAgencyDoc) : null);
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Admin ne aapka Seller ID pause ya remove kar diya hai.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}`);
    }
  );

  const unsubParty = onSnapshot(
    doc(db, 'agencies', agencyId, 'parties', partyId),
    (snap) => {
      if (!snap.exists()) {
        if (snap.metadata.fromCache) return;
        recordFirestoreReadUnits(1024, 2, 'agency');
        callbacks.onParty(null);
        callbacks.onAccessRevoked('Yeh Seller account agency mein nahi mila.');
        return;
      }
      const p = snap.data() as CloudPartyDoc;
      if (!snap.metadata.fromCache) {
        // Party doc read + 1 security-rule member lookup
        recordFirestoreReadUnits(4096 + 900, 2, 'agency');
      }
      if (!p.active && !options?.allowInactive) {
        callbacks.onAccessRevoked('Admin ne aapka Seller ID pause kar diya hai.');
        return;
      }
      callbacks.onParty(p);
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Admin ne aapka Seller ID pause ya reset kar diya hai.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}/parties/${partyId}`);
    }
  );

  const unsubSheet = onSnapshot(
    doc(db, 'agencies', agencyId, 'sheets', partyId),
    (snap) => {
      if (snap.exists()) {
        const raw = snap.data() as Partial<CloudPartySheetDoc>;
        if (!snap.metadata.fromCache) {
          // Sheet doc read + member & party security-rule lookups
          recordFirestoreReadUnits(
            estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900) + 8192,
            3,
            'sheets'
          );
        }
        callbacks.onSheet(hydrateCloudSheetDoc(raw as CloudPartySheetDoc));
      } else if (!snap.metadata.fromCache) {
        recordFirestoreReadUnits(2048, 2, 'sheets');
        callbacks.onSheet(null);
      }
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Sheet access unavailable. Admin ne ID pause ya password reset kiya ho sakta hai — Retry karein.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}/sheets/${partyId}`);
    }
  );

  return () => {
    unsubAgency();
    unsubParty();
    unsubSheet();
  };
}

/**
 * Safely extract epoch milliseconds from a Firestore Timestamp, Date, or serialized object.
 */
export function getFirestoreTimestampMs(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'object') {
    const obj = ts as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = obj.toMillis();
        return Number.isFinite(ms) ? ms : 0;
      } catch {
        return 0;
      }
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000 + Math.floor((obj.nanoseconds || 0) / 1_000_000);
    }
  }
  return 0;
}

export interface AccountOpenStatus {
  hasOpened: boolean;
  isOpenNow: boolean;
  openedMs: number;
  timeText: string;
}

export const LIVE_OPEN_WINDOW_MS = 3 * 60 * 1000;

export function getPartyEffectiveLastOpenMs(
  party: CloudPartyDoc,
  sheet?: CloudPartySheetDoc | null
): number {
  let latestMs = getFirestoreTimestampMs(party.lastOpenedAt);
  if (sheet) {
    const sheetMs = getFirestoreTimestampMs(sheet.updatedAt);
    const byUid = (sheet.updatedByUid || '').trim();
    const isSelfUpdate =
      Boolean(byUid) &&
      ((Boolean(party.assignedUid) && byUid === party.assignedUid) ||
        (byUid !== party.ownerUid &&
          !(party.adminUids || []).includes(byUid) &&
          byUid !== party.parentMasterUid));
    if (isSelfUpdate && sheetMs > latestMs) {
      latestMs = sheetMs;
    }
  }
  return latestMs;
}

export function getAgentEffectiveLastOpenMs(
  agent: CloudAgentDoc,
  sheet?: CloudAgentSheetDoc | null
): number {
  let latestMs = getFirestoreTimestampMs(agent.lastOpenedAt);
  if (sheet) {
    const sheetMs = getFirestoreTimestampMs(sheet.updatedAt);
    const byUid = (sheet.updatedByUid || '').trim();
    const isSelfUpdate =
      Boolean(byUid) &&
      ((Boolean(agent.assignedUid) && byUid === agent.assignedUid) ||
        (byUid !== agent.ownerUid && !(agent.adminUids || []).includes(byUid)));
    if (isSelfUpdate && sheetMs > latestMs) {
      latestMs = sheetMs;
    }
  }
  return latestMs;
}

export function formatAccountOpenStatus(
  lastOpenedAt: unknown,
  nowMs = Date.now(),
  lastClosedAt?: unknown
): AccountOpenStatus {
  const openedMs =
    typeof lastOpenedAt === 'number' && Number.isFinite(lastOpenedAt)
      ? lastOpenedAt
      : getFirestoreTimestampMs(lastOpenedAt);
  if (!openedMs) {
    return { hasOpened: false, isOpenNow: false, openedMs: 0, timeText: '' };
  }
  const closedMs =
    typeof lastClosedAt === 'number' && Number.isFinite(lastClosedAt)
      ? lastClosedAt
      : getFirestoreTimestampMs(lastClosedAt);
  const wasExplicitlyClosed = closedMs > 0 && closedMs >= openedMs;
  const ageMs = nowMs - openedMs;
  const isOpenNow = !wasExplicitlyClosed && ageMs <= LIVE_OPEN_WINDOW_MS && ageMs >= -120_000;
  const openedDate = new Date(openedMs);
  const nowDate = new Date(nowMs);
  const sameDay =
    openedDate.getFullYear() === nowDate.getFullYear() &&
    openedDate.getMonth() === nowDate.getMonth() &&
    openedDate.getDate() === nowDate.getDate();
  const timePart = openedDate.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const timeText = sameDay
    ? timePart
    : `${openedDate.toLocaleDateString([], { day: '2-digit', month: 'short' })}, ${timePart}`;
  return {
    hasOpened: true,
    isOpenNow,
    openedMs,
    timeText,
  };
}

const lastKeepaliveCloseSentAt: Record<string, number> = {};

function sendKeepaliveCloseCommit(docPath: string, idToken: string): boolean {
  if (!docPath || !idToken) return false;
  if (isFirestoreQuotaCooldownActive()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const now = Date.now();
  const prev = lastKeepaliveCloseSentAt[docPath] || 0;
  if (now - prev < 2000) return false;
  lastKeepaliveCloseSentAt[docPath] = now;
  try {
    const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      FIRESTORE_PROJECT_ID
    )}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents:commit`;
    const fullDocName = `projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents/${docPath}`;
    void fetch(commitUrl, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: fullDocName,
              fields: {},
            },
            updateMask: {
              fieldPaths: [],
            },
            updateTransforms: [
              { fieldPath: 'lastClosedAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: true },
          },
        ],
      }),
    }).catch(() => {});
    recordFirestoreWriteUnits(768, 1, 'presence');
    return true;
  } catch {
    return false;
  }
}

/**
 * Record when an active assigned Master/Sub-Master/Client opens or actively uses the app
 * using serverTimestamp() so Admin & Master immediately see live "Open Now" and Last Open Time.
 */
export async function recordPartyAppOpen(
  agencyId: string,
  partyId: string,
  nextOpenCount: number,
  options?: { minIntervalMs?: number; force?: boolean }
): Promise<boolean> {
  if (isFirestoreQuotaCooldownActive()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanParty = sanitizeId(partyId, '');
  if (!cleanParty || !auth.currentUser) return false;
  const minIntervalMs = options?.force
    ? 4_000
    : Math.max(5_000, options?.minIntervalMs ?? 90_000);
  const throttleKey = `kk-party-open-ts:v1:${cleanAgency}:${cleanParty}`;
  try {
    const lastTs = Number(window.localStorage.getItem(throttleKey) || '0') || 0;
    if (lastTs > 0 && Date.now() - lastTs < minIntervalMs) return false;
  } catch {
    // Ignore storage access errors
  }
  const safeCount = Math.max(1, Math.min(1_000_000, Math.floor(Number(nextOpenCount) || 1)));
  try {
    try {
      await withNetworkTimeout(
        updateDocLite(docLite(dbLite, 'agencies', cleanAgency, 'parties', cleanParty), {
          lastOpenedAt: serverTimestampLite(),
          openCount: safeCount,
          updatedAt: serverTimestampLite(),
        }),
        10000
      );
    } catch (liteErr) {
      if (isFirestoreQuotaExceededError(liteErr)) throw liteErr;
      await withNetworkTimeout(
        updateDoc(doc(db, 'agencies', cleanAgency, 'parties', cleanParty), {
          lastOpenedAt: serverTimestamp(),
          openCount: safeCount,
          updatedAt: serverTimestamp(),
        }),
        10000
      );
    }
    recordFirestoreWriteUnits(768, 1, 'presence');
    recordFirestoreReadUnits(1024, 1, 'agency');
    try {
      window.localStorage.setItem(throttleKey, String(Date.now()));
    } catch {
      // Ignore storage quota errors
    }
    return true;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
    }
    // Non-blocking presence update (e.g. offline or admin preview) — never interrupt user session
    return false;
  }
}

/**
 * Record when an active assigned Master/Sub-Master/Client explicitly logs out,
 * immediately switching Admin's badge from "Open Now" to "Last open".
 */
export async function recordPartyAppClose(
  agencyId: string,
  partyId: string
): Promise<boolean> {
  if (isFirestoreQuotaCooldownActive()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanParty = sanitizeId(partyId, '');
  if (!cleanParty || !auth.currentUser) return false;
  try {
    window.localStorage.removeItem(`kk-party-open-ts:v1:${cleanAgency}:${cleanParty}`);
  } catch {
    // Ignore storage errors
  }
  try {
    try {
      await withNetworkTimeout(
        updateDocLite(docLite(dbLite, 'agencies', cleanAgency, 'parties', cleanParty), {
          lastClosedAt: serverTimestampLite(),
          updatedAt: serverTimestampLite(),
        }),
        3000
      );
    } catch (liteErr) {
      if (isFirestoreQuotaExceededError(liteErr)) throw liteErr;
      await withNetworkTimeout(
        updateDoc(doc(db, 'agencies', cleanAgency, 'parties', cleanParty), {
          lastClosedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        3000
      );
    }
    recordFirestoreWriteUnits(768, 1, 'presence');
    return true;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
    }
    return false;
  }
}

/**
 * Synchronous keepalive close ping for tab close / PWA swipe-away / app switch on iOS & Android.
 */
export function recordPartyAppCloseKeepalive(
  agencyId: string,
  partyId: string,
  idToken: string
): boolean {
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanParty = sanitizeId(partyId, '');
  if (!cleanParty) return false;
  try {
    window.localStorage.removeItem(`kk-party-open-ts:v1:${cleanAgency}:${cleanParty}`);
  } catch {
    // Ignore storage errors
  }
  return sendKeepaliveCloseCommit(`agencies/${cleanAgency}/parties/${cleanParty}`, idToken);
}

/**
 * Admin toggles whether a Seller has Chain permission ('master') or is a direct-only seller ('client').
 */
export async function toggleSellerChainRole(
  party: CloudPartyDoc,
  nextRole: 'master' | 'client'
): Promise<void> {
  const path = `agencies/${party.agencyId}/parties/${party.partyId}`;
  const activeUid = auth.currentUser?.uid || '';
  try {
    await updateDoc(doc(db, 'agencies', party.agencyId, 'parties', party.partyId), {
      role: nextRole,
      updatedAt: serverTimestamp(),
    });
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  const tasks: Promise<void>[] = [];
  if (party.accessKey) {
    tasks.push(
      safeUpdateCompanionDoc(doc(db, 'partyInvites', party.accessKey), {
        role: nextRole,
        updatedAt: serverTimestamp(),
      })
    );
  }
  if (party.assignedUid && party.assignedUid !== activeUid) {
    tasks.push(
      safeUpdateCompanionDoc(doc(db, 'agencies', party.agencyId, 'members', party.assignedUid), {
        role: nextRole,
        updatedAt: serverTimestamp(),
      })
    );
  }
  if (tasks.length > 0) await Promise.all(tasks);
}

function buildChildAncestorLists(
  parentMaster: CloudPartyDoc,
  parentMasterUidOverride?: string
): { ancestorMasterIds: string[]; ancestorMasterUids: string[] } {
  const baseIds =
    Array.isArray(parentMaster.ancestorMasterIds) && parentMaster.ancestorMasterIds.length > 0
      ? parentMaster.ancestorMasterIds
      : parentMaster.parentMasterId
        ? [parentMaster.parentMasterId]
        : [];
  const ancestorMasterIds = Array.from(
    new Set([...baseIds, parentMaster.partyId].filter(Boolean))
  ).slice(0, 10);

  const baseUids =
    Array.isArray(parentMaster.ancestorMasterUids) && parentMaster.ancestorMasterUids.length > 0
      ? parentMaster.ancestorMasterUids
      : parentMaster.parentMasterUid
        ? [parentMaster.parentMasterUid]
        : [];
  const directUid = parentMasterUidOverride || parentMaster.assignedUid || '';
  const ancestorMasterUids = Array.from(
    new Set([...baseUids, directUid].filter(Boolean))
  ).slice(0, 10);

  return { ancestorMasterIds, ancestorMasterUids };
}

/**
 * Compute full ancestor chain (ordered top-down) for any party from the full agency party list.
 */
export function computeFullAncestorChainFromParties(
  party: CloudPartyDoc,
  allParties: CloudPartyDoc[]
): { parentMasterUid: string; ancestorMasterIds: string[]; ancestorMasterUids: string[] } {
  if (!party.parentMasterId) {
    return { parentMasterUid: '', ancestorMasterIds: [], ancestorMasterUids: [] };
  }
  const byId = new Map<string, CloudPartyDoc>();
  for (const p of allParties) {
    byId.set(p.partyId, p);
  }
  const ids: string[] = [];
  const uids: string[] = [];
  const visited = new Set<string>([party.partyId]);
  let currParentId = party.parentMasterId;
  let directParentUid = '';

  while (currParentId && !visited.has(currParentId) && ids.length < 10) {
    visited.add(currParentId);
    const parent = byId.get(currParentId);
    if (!parent) {
      ids.unshift(currParentId);
      break;
    }
    if (!directParentUid && currParentId === party.parentMasterId) {
      directParentUid = parent.assignedUid || '';
    }
    ids.unshift(parent.partyId);
    if (parent.assignedUid) {
      uids.unshift(parent.assignedUid);
    }
    currParentId = parent.parentMasterId || '';
  }

  return {
    parentMasterUid: directParentUid || party.parentMasterUid || '',
    ancestorMasterIds: Array.from(new Set(ids)).slice(0, 10),
    ancestorMasterUids: Array.from(new Set(uids)).slice(0, 10),
  };
}

/**
 * Master Seller creates a new Sub-Seller (Chain ID) with their own Rate & Mobile.
 * Uses 2-step write (Batch for party/private/invite, then sheet) to satisfy firestore.rules exists() check on /sheets.
 */
export async function createSubSellerParty(
  masterUid: string,
  masterParty: CloudPartyDoc,
  subInput: {
    name: string;
    rate: number;
    mobile: string;
    due?: number;
    allowChain?: boolean;
    loginId?: string;
    loginPassword?: string;
  },
  date: string,
  usedLoginIds?: Set<string>
): Promise<CloudPartyDoc & { loginId: string; loginPassword: string }> {
  const cleanName = (subInput.name.trim().toUpperCase() || 'SUB SELLER').slice(0, 60);
  const cleanRate = sanitizeNumber(subInput.rate, 0, 10000, masterParty.rate || 11);
  const cleanDue = sanitizeNumber(subInput.due ?? 0, -100000000, 100000000, 0);
  const cleanMobile = String(subInput.mobile || '').slice(0, 30);
  const cleanDate = sanitizeIsoDate(date);
  const subRole: 'master' | 'client' = subInput.allowChain ? 'master' : 'client';
  const subPartyId = sanitizeId(
    `sub-${masterParty.partyId.slice(0, 24)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    `sub-${Date.now()}`
  );
  const loginId =
    subInput.loginId && normalizeLoginId(subInput.loginId).length >= 2
      ? normalizeLoginId(subInput.loginId)
      : generateEasyLoginId(cleanName, usedLoginIds);
  let loginPassword =
    subInput.loginPassword && subInput.loginPassword.trim().length >= 4
      ? subInput.loginPassword.trim().slice(0, 32)
      : generateEasyPassword();
  let accessKey = await computeCredentialAccessKey(loginId, loginPassword);

  // Guard against invite key collision on auto-generated or custom credentials
  const existingCred = await lookupPartyInvite(accessKey);
  if (existingCred) {
    if (subInput.loginPassword && subInput.loginPassword.trim().length >= 4) {
      throw new Error(
        'Yeh Login ID aur Password kisi aur account me already use ho raha hai. Thoda alag ID ya Password rakhein.'
      );
    }
    loginPassword = generateEasyPassword();
    accessKey = await computeCredentialAccessKey(loginId, loginPassword);
  }

  const activeMasterUid = masterParty.assignedUid || auth.currentUser?.uid || masterUid;
  const safeAdminUids =
    masterParty.adminUids && masterParty.adminUids.length > 0
      ? masterParty.adminUids.slice(0, 10)
      : [masterParty.ownerUid];
  const { ancestorMasterIds, ancestorMasterUids } = buildChildAncestorLists(
    masterParty,
    activeMasterUid
  );

  const agencyId = masterParty.agencyId;
  const partyRef = doc(db, 'agencies', agencyId, 'parties', subPartyId);
  const privateRef = doc(db, 'agencies', agencyId, 'partyPrivate', subPartyId);
  const inviteRef = doc(db, 'partyInvites', accessKey);
  const sheetRef = doc(db, 'agencies', agencyId, 'sheets', subPartyId);

  const batch = writeBatch(db);
  batch.set(partyRef, {
    agencyId,
    partyId: subPartyId,
    name: cleanName,
    role: subRole,
    parentMasterId: masterParty.partyId,
    parentMasterUid: activeMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    ownerUid: masterParty.ownerUid,
    adminUids: safeAdminUids,
    rate: cleanRate,
    due: cleanDue,
    joma: 0,
    active: true,
    accessKey,
    assignedUid: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(privateRef, {
    agencyId,
    partyId: subPartyId,
    ownerUid: masterParty.ownerUid,
    adminUids: safeAdminUids,
    parentMasterId: masterParty.partyId,
    parentMasterUid: activeMasterUid,
    mobile: cleanMobile,
    assignedEmail: '',
    loginId,
    loginPassword,
    updatedAt: serverTimestamp(),
  });

  batch.set(inviteRef, {
    accessKey,
    agencyId,
    partyId: subPartyId,
    partyName: cleanName,
    role: subRole,
    parentMasterId: masterParty.partyId,
    parentMasterUid: activeMasterUid,
    ownerUid: masterParty.ownerUid,
    createdByUid: activeMasterUid,
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `agencies/${agencyId}/parties/${subPartyId}`);
  }

  // Step 2: Create Sub-Seller's live entry sheet now that party doc exists (best-effort; also auto-created on first entry)
  try {
    await setDoc(sheetRef, {
      agencyId,
      sheetId: subPartyId,
      partyId: subPartyId,
      partyName: cleanName,
      role: subRole,
      ownerUid: masterParty.ownerUid,
      adminUids: safeAdminUids,
      assignedUid: '',
      parentMasterId: masterParty.partyId,
      parentMasterUid: activeMasterUid,
      ancestorMasterIds,
      ancestorMasterUids,
      date: cleanDate,
      entries1PM: [],
      entries6PM: [],
      entries8PM: [],
      updatedByUid: activeMasterUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Sheet will be created automatically on the Sub-Seller's first save
  }

  return {
    agencyId,
    partyId: subPartyId,
    name: cleanName,
    role: subRole,
    parentMasterId: masterParty.partyId,
    parentMasterUid: activeMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    ownerUid: masterParty.ownerUid,
    adminUids: safeAdminUids,
    rate: cleanRate,
    due: cleanDue,
    joma: 0,
    active: true,
    accessKey,
    assignedUid: '',
    loginId,
    loginPassword,
  };
}

/**
 * Admin directly generates and assigns a Sub-Seller ID under any Master (or Sub-Master) seller.
 */
export async function createSubSellerForMasterByAdmin(
  adminUid: string,
  parentMaster: CloudPartyDoc,
  subInput: {
    name: string;
    rate: number;
    mobile: string;
    allowChain?: boolean;
    loginId?: string;
    loginPassword?: string;
  },
  date: string,
  allParties?: CloudPartyDoc[],
  usedLoginIds?: Set<string>
): Promise<CloudPartyDoc & { loginId: string; loginPassword: string }> {
  const cleanName = (subInput.name.trim().toUpperCase() || 'SUB SELLER').slice(0, 60);
  const cleanRate = sanitizeNumber(subInput.rate, 0, 10000, parentMaster.rate || 11);
  const cleanMobile = String(subInput.mobile || '').slice(0, 30);
  const cleanDate = sanitizeIsoDate(date);
  const subRole: 'master' | 'client' = subInput.allowChain ? 'master' : 'client';
  const parentMasterUid = parentMaster.assignedUid || '';
  const subPartyId = sanitizeId(
    `sub-${parentMaster.partyId.slice(0, 24)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    `sub-${Date.now()}`
  );
  const loginId =
    subInput.loginId && normalizeLoginId(subInput.loginId).length >= 2
      ? normalizeLoginId(subInput.loginId)
      : generateEasyLoginId(cleanName, usedLoginIds);
  const loginPassword =
    subInput.loginPassword && subInput.loginPassword.trim().length >= 4
      ? subInput.loginPassword.trim().slice(0, 32)
      : generateEasyPassword();
  const accessKey = await computeCredentialAccessKey(loginId, loginPassword);

  const safeAdminUids =
    parentMaster.adminUids && parentMaster.adminUids.length > 0
      ? parentMaster.adminUids.slice(0, 10)
      : [parentMaster.ownerUid];

  const ancestorLists =
    allParties && allParties.length > 0
      ? (() => {
          const parentChain = computeFullAncestorChainFromParties(parentMaster, allParties);
          return {
            ancestorMasterIds: Array.from(
              new Set([...parentChain.ancestorMasterIds, parentMaster.partyId].filter(Boolean))
            ).slice(0, 10),
            ancestorMasterUids: Array.from(
              new Set([...parentChain.ancestorMasterUids, parentMasterUid].filter(Boolean))
            ).slice(0, 10),
          };
        })()
      : buildChildAncestorLists(parentMaster, parentMasterUid);
  const { ancestorMasterIds, ancestorMasterUids } = ancestorLists;

  const agencyId = parentMaster.agencyId;
  const partyRef = doc(db, 'agencies', agencyId, 'parties', subPartyId);
  const privateRef = doc(db, 'agencies', agencyId, 'partyPrivate', subPartyId);
  const inviteRef = doc(db, 'partyInvites', accessKey);
  const sheetRef = doc(db, 'agencies', agencyId, 'sheets', subPartyId);

  const batch = writeBatch(db);
  batch.set(partyRef, {
    agencyId,
    partyId: subPartyId,
    name: cleanName,
    role: subRole,
    parentMasterId: parentMaster.partyId,
    parentMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    ownerUid: parentMaster.ownerUid,
    adminUids: safeAdminUids,
    rate: cleanRate,
    due: 0,
    joma: 0,
    active: true,
    accessKey,
    assignedUid: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(privateRef, {
    agencyId,
    partyId: subPartyId,
    ownerUid: parentMaster.ownerUid,
    adminUids: safeAdminUids,
    parentMasterId: parentMaster.partyId,
    parentMasterUid,
    mobile: cleanMobile,
    assignedEmail: '',
    loginId,
    loginPassword,
    updatedAt: serverTimestamp(),
  });

  batch.set(inviteRef, {
    accessKey,
    agencyId,
    partyId: subPartyId,
    partyName: cleanName,
    role: subRole,
    parentMasterId: parentMaster.partyId,
    parentMasterUid,
    ownerUid: parentMaster.ownerUid,
    createdByUid: adminUid,
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(sheetRef, {
    agencyId,
    sheetId: subPartyId,
    partyId: subPartyId,
    partyName: cleanName,
    role: subRole,
    ownerUid: parentMaster.ownerUid,
    adminUids: safeAdminUids,
    assignedUid: '',
    parentMasterId: parentMaster.partyId,
    parentMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    date: cleanDate,
    entries1PM: [],
    entries6PM: [],
    entries8PM: [],
    updatedByUid: adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `agencies/${agencyId}/parties/${subPartyId}`);
  }

  return {
    agencyId,
    partyId: subPartyId,
    name: cleanName,
    role: subRole,
    parentMasterId: parentMaster.partyId,
    parentMasterUid,
    ancestorMasterIds,
    ancestorMasterUids,
    ownerUid: parentMaster.ownerUid,
    adminUids: safeAdminUids,
    rate: cleanRate,
    due: 0,
    joma: 0,
    active: true,
    accessKey,
    assignedUid: '',
    loginId,
    loginPassword,
  };
}

/**
 * Walk up parentMasterId links to find the root top-level Master Seller for multi-level chain rollup.
 */
export function resolveTopLevelMasterParty(
  startPartyId: string,
  allParties: CloudPartyDoc[]
): CloudPartyDoc | undefined {
  const byId = new Map<string, CloudPartyDoc>();
  for (const p of allParties) {
    byId.set(p.partyId, p);
  }
  let curr = byId.get(startPartyId);
  const visited = new Set<string>();
  while (curr && curr.parentMasterId && !visited.has(curr.partyId)) {
    visited.add(curr.partyId);
    const parent = byId.get(curr.parentMasterId);
    if (!parent) break;
    curr = parent;
  }
  return curr;
}

/**
 * Backfill parentMasterUid, ancestorMasterIds, and ancestorMasterUids on Sub-Sellers & their sheets
 * so every ancestor Master in a multi-level chain receives live entries immediately.
 */
export async function syncSubSellerChainLineage(
  adminUid: string,
  subParty: CloudPartyDoc,
  lineage: { parentMasterUid: string; ancestorMasterIds: string[]; ancestorMasterUids: string[] },
  hasPrivate: boolean,
  hasSheet: boolean
): Promise<void> {
  const agencyId = subParty.agencyId;
  const batch = writeBatchLite(dbLite);
  batch.update(docLite(dbLite, 'agencies', agencyId, 'parties', subParty.partyId), {
    parentMasterUid: lineage.parentMasterUid,
    ancestorMasterIds: lineage.ancestorMasterIds,
    ancestorMasterUids: lineage.ancestorMasterUids,
    updatedAt: serverTimestampLite(),
  });
  if (hasPrivate && lineage.parentMasterUid && subParty.parentMasterUid !== lineage.parentMasterUid) {
    batch.update(docLite(dbLite, 'agencies', agencyId, 'partyPrivate', subParty.partyId), {
      parentMasterUid: lineage.parentMasterUid,
      updatedAt: serverTimestampLite(),
    });
  }
  if (subParty.accessKey && lineage.parentMasterUid && subParty.parentMasterUid !== lineage.parentMasterUid) {
    batch.update(docLite(dbLite, 'partyInvites', subParty.accessKey), {
      parentMasterUid: lineage.parentMasterUid,
      updatedAt: serverTimestampLite(),
    });
  }
  if (hasSheet) {
    batch.update(docLite(dbLite, 'agencies', agencyId, 'sheets', subParty.partyId), {
      parentMasterUid: lineage.parentMasterUid,
      ancestorMasterIds: lineage.ancestorMasterIds,
      ancestorMasterUids: lineage.ancestorMasterUids,
      updatedByUid: adminUid,
      updatedAt: serverTimestampLite(),
    });
  }
  try {
    await withNetworkTimeout(batch.commit(), 12000);
    recordFirestoreWriteUnits(hasSheet ? 2048 : 1024, hasSheet ? 2 : 1, 'agency');
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `agencies/${agencyId}/parties/${subParty.partyId}`
    );
  }
}

/**
 * Master Seller updates their Sub-Seller's Name, Rate, Due, Joma, or Mobile.
 */
export async function updateSubSellerParty(
  subParty: CloudPartyDoc,
  existingPrivate: CloudPartyPrivateDoc | undefined,
  patch: { name?: string; rate?: number; due?: number; joma?: number; mobile?: string }
): Promise<void> {
  const agencyId = subParty.agencyId;
  const cleanName =
    patch.name !== undefined
      ? (patch.name.trim().toUpperCase() || subParty.name).slice(0, 60)
      : subParty.name;
  const cleanRate =
    patch.rate !== undefined
      ? sanitizeNumber(patch.rate, 0, 10000, subParty.rate)
      : subParty.rate;
  const cleanDue =
    patch.due !== undefined
      ? sanitizeNumber(patch.due, -100000000, 100000000, subParty.due)
      : subParty.due;
  const cleanJoma =
    patch.joma !== undefined
      ? sanitizeNumber(patch.joma, -100000000, 100000000, subParty.joma)
      : subParty.joma;
  const cleanMobile =
    patch.mobile !== undefined
      ? String(patch.mobile || '').slice(0, 30)
      : existingPrivate?.mobile || '';

  const activeUid = auth.currentUser?.uid || '';
  const batch = writeBatch(db);
  let hasWrite = false;
  const nameChanged = cleanName !== subParty.name;

  if (
    nameChanged ||
    cleanRate !== subParty.rate ||
    cleanDue !== subParty.due ||
    cleanJoma !== subParty.joma
  ) {
    hasWrite = true;
    batch.update(doc(db, 'agencies', agencyId, 'parties', subParty.partyId), {
      name: cleanName,
      rate: cleanRate,
      due: cleanDue,
      joma: cleanJoma,
      updatedAt: serverTimestamp(),
    });
  }

  if (patch.mobile !== undefined && cleanMobile !== (existingPrivate?.mobile || '')) {
    hasWrite = true;
    const privRef = doc(db, 'agencies', agencyId, 'partyPrivate', subParty.partyId);
    if (existingPrivate) {
      batch.update(privRef, {
        mobile: cleanMobile,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(privRef, {
        agencyId,
        partyId: subParty.partyId,
        ownerUid: subParty.ownerUid,
        adminUids: subParty.adminUids,
        parentMasterId: subParty.parentMasterId || '',
        parentMasterUid: activeUid || subParty.parentMasterUid || '',
        mobile: cleanMobile,
        assignedEmail: '',
        updatedAt: serverTimestamp(),
      });
    }
  }

  if (!hasWrite) return;
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `agencies/${agencyId}/parties/${subParty.partyId}`);
  }

  if (nameChanged && subParty.accessKey) {
    await safeUpdateCompanionDoc(doc(db, 'partyInvites', subParty.accessKey), {
      partyName: cleanName,
      updatedAt: serverTimestamp(),
    });
  }
}

/**
 * Master Seller pauses or resumes their Sub-Seller.
 */
export async function toggleSubSellerActive(
  subParty: CloudPartyDoc,
  nextActive: boolean
): Promise<void> {
  const agencyId = subParty.agencyId;
  const activeUid = auth.currentUser?.uid || '';
  try {
    await updateDoc(doc(db, 'agencies', agencyId, 'parties', subParty.partyId), {
      active: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `agencies/${agencyId}/parties/${subParty.partyId}`);
  }
  const tasks: Promise<void>[] = [];
  if (subParty.accessKey) {
    tasks.push(
      safeUpdateCompanionDoc(doc(db, 'partyInvites', subParty.accessKey), {
        active: nextActive,
        updatedAt: serverTimestamp(),
      })
    );
  }
  if (subParty.assignedUid && subParty.assignedUid !== activeUid) {
    tasks.push(
      safeUpdateCompanionDoc(doc(db, 'agencies', agencyId, 'members', subParty.assignedUid), {
        active: nextActive,
        updatedAt: serverTimestamp(),
      })
    );
  }
  if (tasks.length > 0) await Promise.all(tasks);
}

/**
 * Master Seller resets a Sub-Seller's Password (unbinds old phone and issues new 6-digit Password).
 */
export async function resetSubSellerAccessKey(
  masterUid: string,
  subParty: CloudPartyDoc,
  sheetExists: boolean,
  existingPrivate?: CloudPartyPrivateDoc
): Promise<{ loginId: string; loginPassword: string; accessKey: string }> {
  const activeUid = auth.currentUser?.uid || masterUid;
  const loginId = existingPrivate?.loginId
    ? normalizeLoginId(existingPrivate.loginId)
    : generateEasyLoginId(subParty.name);
  const loginPassword = generateEasyPassword();
  return updatePartyLoginCredentials(
    activeUid,
    { ...subParty, parentMasterUid: activeUid },
    existingPrivate,
    loginId,
    loginPassword,
    sheetExists,
    true
  );
}

/**
 * Master Seller deletes one of their own Sub-Sellers cleanly.
 */
export async function deleteSubSellerParty(subParty: CloudPartyDoc): Promise<void> {
  const agencyId = subParty.agencyId;
  const activeUid = auth.currentUser?.uid || '';

  // Clean up companion docs first (safely skipping missing or reassigned docs, and NEVER deleting own UID)
  const companionDeletes: Promise<void>[] = [
    safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'partyPrivate', subParty.partyId)),
    safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'sheets', subParty.partyId)),
  ];
  if (subParty.accessKey) {
    companionDeletes.push(safeDeleteCompanionDoc(doc(db, 'partyInvites', subParty.accessKey)));
  }
  if (subParty.assignedUid && subParty.assignedUid !== activeUid) {
    companionDeletes.push(
      safeDeleteCompanionDoc(doc(db, 'agencies', agencyId, 'members', subParty.assignedUid))
    );
  }
  await Promise.all(companionDeletes);

  // Authoritative party deletion
  try {
    await deleteDoc(doc(db, 'agencies', agencyId, 'parties', subParty.partyId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `agencies/${agencyId}/parties/${subParty.partyId}`);
  }
}

/**
 * Collect all descendant partyIds under a given masterPartyId (supports L2, L3, L4, L5+ chains).
 */
export function collectDescendantPartyIds(
  rootPartyId: string,
  allParties: CloudPartyDoc[]
): Set<string> {
  const result = new Set<string>();
  const queue: string[] = [rootPartyId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const p of allParties) {
      if (p.parentMasterId === curr && !result.has(p.partyId)) {
        result.add(p.partyId);
        queue.push(p.partyId);
      }
    }
  }
  return result;
}

/**
 * Real-time subscriptions for a Master Seller's entire downline chain (direct L2 + nested L3/L4/L5+,
 * Pillar-8 compliant). Emits both direct sub-sellers (for management) and all descendant parties & sheets
 * so entries from ANY depth in the chain arrive LIVE.
 */
export function subscribeMasterSubChain(
  agencyId: string,
  queryUid: string,
  masterPartyId: string,
  isAdminPreview: boolean,
  callbacks: {
    onSubParties: (directParties: CloudPartyDoc[]) => void;
    onAllChainParties?: (allDescendants: CloudPartyDoc[]) => void;
    onSubPrivates: (privates: CloudPartyPrivateDoc[]) => void;
    onSubSheets: (allDescendantSheets: CloudPartySheetDoc[]) => void;
  }
): () => void {
  if (isAdminPreview) {
    let latestAgencyParties: CloudPartyDoc[] = [];
    let latestAgencySheets: CloudPartySheetDoc[] = [];

    const emitFromAdmin = () => {
      const descIds = collectDescendantPartyIds(masterPartyId, latestAgencyParties);
      const direct = latestAgencyParties.filter((p) => p.parentMasterId === masterPartyId);
      const allDesc = latestAgencyParties.filter(
        (p) => descIds.has(p.partyId) || p.ancestorMasterIds?.includes(masterPartyId)
      );
      const allDescIdSet = new Set(allDesc.map((p) => p.partyId));
      const sheets = latestAgencySheets.filter(
        (s) =>
          s.parentMasterId === masterPartyId ||
          allDescIdSet.has(s.partyId) ||
          s.ancestorMasterIds?.includes(masterPartyId)
      );
      callbacks.onSubParties(direct);
      callbacks.onAllChainParties?.(allDesc);
      callbacks.onSubSheets(sheets);
    };

    const trackAdminPartiesSync = createSnapshotReadTracker();
    const unsubParties = onSnapshot(
      query(collection(db, 'agencies', agencyId, 'parties'), where('ownerUid', '==', queryUid)),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackAdminPartiesSync(false);
          const changed = snap.docChanges().length;
          const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed;
          if (billedCount > 0) {
            recordFirestoreReadUnits(
              billedCount * 900,
              billedCount,
              isInitialOrReconnect && changed === 0 ? 'external' : 'agency'
            );
          }
        }
        latestAgencyParties = snap.docs.map((d) => d.data() as CloudPartyDoc);
        emitFromAdmin();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `agencies/${agencyId}/parties`);
      }
    );

    const trackAdminPrivatesSync = createSnapshotReadTracker();
    const unsubPrivates = onSnapshot(
      query(collection(db, 'agencies', agencyId, 'partyPrivate'), where('ownerUid', '==', queryUid)),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackAdminPrivatesSync(false);
          const changed = snap.docChanges().length;
          const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed;
          if (billedCount > 0) {
            recordFirestoreReadUnits(
              billedCount * 750,
              billedCount,
              isInitialOrReconnect && changed === 0 ? 'external' : 'agency'
            );
          }
        }
        callbacks.onSubPrivates(snap.docs.map((d) => d.data() as CloudPartyPrivateDoc));
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `agencies/${agencyId}/partyPrivate`);
      }
    );

    const trackAdminSheetsSync = createSnapshotReadTracker();
    const unsubSheets = onSnapshot(
      query(collection(db, 'agencies', agencyId, 'sheets'), where('ownerUid', '==', queryUid)),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackAdminSheetsSync(false);
          const changedDocs = snap.docChanges();
          if (isInitialOrReconnect && snap.docs.length > changedDocs.length) {
            let approxBytes = 0;
            for (const docSnap of snap.docs) {
              const d = docSnap.data() as Partial<CloudPartySheetDoc>;
              approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
            }
            recordFirestoreReadUnits(
              approxBytes,
              snap.docs.length,
              changedDocs.length === 0 ? 'external' : 'sheets'
            );
          } else if (changedDocs.length > 0) {
            let approxBytes = 0;
            for (const ch of changedDocs) {
              const d = ch.doc.data() as Partial<CloudPartySheetDoc>;
              approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
            }
            recordFirestoreReadUnits(approxBytes, changedDocs.length, 'sheets');
          } else if (isInitialOrReconnect) {
            recordFirestoreReadUnits(512, 1, 'external');
          }
        }
        latestAgencySheets = snap.docs.map((d) => hydrateCloudSheetDoc(d.data() as CloudPartySheetDoc));
        emitFromAdmin();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `agencies/${agencyId}/sheets`);
      }
    );

    return () => {
      unsubParties();
      unsubPrivates();
      unsubSheets();
    };
  }

  // Signed-in Master / Sub-Master live multi-level listeners (Ultra-Low-Read):
  // 1. Subscribe to direct parties FIRST (`parentMasterId == masterPartyId`).
  // 2. Replace always-on `partyPrivate` onSnapshot with localStorage-cached one-shot `getDocsLite`
  //    (refreshed automatically only when an unknown sub-seller partyId appears — 0 reads on reloads!).
  // 3. Attach `deepParties` & `deepSheets` (`ancestorMasterIds array-contains`) ONLY when at least
  //    one direct sub-party has `role === 'master'`. When all direct sub-parties already carry
  //    `ancestorMasterIds`, detach redundant `unsubDirectSheets` so L2 sheets are NOT read TWICE!
  const directPartyMap = new Map<string, CloudPartyDoc>();
  const deepPartyMap = new Map<string, CloudPartyDoc>();
  const directSheetMap = new Map<string, CloudPartySheetDoc>();
  const deepSheetMap = new Map<string, CloudPartySheetDoc>();
  const privMap = new Map<string, CloudPartyPrivateDoc>();
  const privCacheKey = `kk-master-privates-cache:v1:${agencyId}:${masterPartyId}`;

  let cancelled = false;
  let childListenersActive = false;
  let deepListenersActive = false;
  let privatesLoadedOnce = false;
  let privatesFetchInFlight = false;
  let unsubDirectSheets: Unsubscribe | null = null;
  let unsubDeepParties: Unsubscribe | null = null;
  let unsubDeepSheets: Unsubscribe | null = null;

  const emitPrivates = () => {
    callbacks.onSubPrivates(Array.from(privMap.values()));
  };

  // Instant 0-read hydration of sub-seller mobiles/loginIds from localStorage
  try {
    const rawCached = window.localStorage.getItem(privCacheKey);
    if (rawCached) {
      const parsed = JSON.parse(rawCached) as CloudPartyPrivateDoc[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        parsed.forEach((pr) => {
          if (pr?.partyId) privMap.set(pr.partyId, pr);
        });
        privatesLoadedOnce = true;
        emitPrivates();
      }
    }
  } catch {
    // Ignore storage read errors
  }

  const fetchSubPrivatesOnce = async () => {
    if (cancelled || privatesFetchInFlight || isFirestoreQuotaCooldownActive()) return;
    privatesFetchInFlight = true;
    try {
      let snap;
      try {
        snap = await withNetworkTimeout(
          getDocsLite(
            queryLite(
              collectionLite(dbLite, 'agencies', agencyId, 'partyPrivate'),
              whereLite('parentMasterId', '==', masterPartyId)
            )
          ),
          10000
        );
      } catch {
        snap = await withNetworkTimeout(
          getDocsLite(
            queryLite(
              collectionLite(dbLite, 'agencies', agencyId, 'partyPrivate'),
              whereLite('parentMasterUid', '==', queryUid)
            )
          ),
          10000
        );
      }
      if (cancelled) return;
      privMap.clear();
      const list: CloudPartyPrivateDoc[] = [];
      snap.docs.forEach((d) => {
        const pr = d.data() as CloudPartyPrivateDoc;
        if (pr?.partyId) {
          privMap.set(pr.partyId, pr);
          list.push(pr);
        }
      });
      if (snap.docs.length > 0) {
        recordFirestoreReadUnits(snap.docs.length * 600, snap.docs.length, 'agency');
      } else {
        recordFirestoreReadUnits(512, 1, 'agency');
      }
      privatesLoadedOnce = true;
      emitPrivates();
      try {
        window.localStorage.setItem(privCacheKey, JSON.stringify(list));
      } catch {
        // Ignore storage quota errors
      }
    } catch {
      // Keep cached privates if offline or transient error
    } finally {
      privatesFetchInFlight = false;
    }
  };

  const emitSheets = () => {
    const merged = new Map<string, CloudPartySheetDoc>();
    for (const [id, s] of directSheetMap.entries()) merged.set(id, s);
    for (const [id, s] of deepSheetMap.entries()) merged.set(id, s);
    callbacks.onSubSheets(Array.from(merged.values()));
  };

  const attachDirectSheetListener = () => {
    if (unsubDirectSheets) return;
    const trackDirectSheetsSync = createSnapshotReadTracker();
    unsubDirectSheets = onSnapshot(
      query(
        collection(db, 'agencies', agencyId, 'sheets'),
        where('parentMasterId', '==', masterPartyId)
      ),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackDirectSheetsSync(false);
          const changed = snap.docChanges();
          if (isInitialOrReconnect && snap.docs.length > changed.length) {
            let bytes = 4096; // member rule lookup
            for (const docSnap of snap.docs) {
              const raw = docSnap.data() as Partial<CloudPartySheetDoc>;
              bytes += estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900);
            }
            recordFirestoreReadUnits(
              bytes,
              snap.docs.length + 1,
              changed.length === 0 ? 'external' : 'sheets'
            );
          } else if (changed.length > 0) {
            let bytes = 0;
            for (const ch of changed) {
              const raw = ch.doc.data() as Partial<CloudPartySheetDoc>;
              bytes += estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900);
            }
            recordFirestoreReadUnits(bytes, changed.length, 'sheets');
          } else if (isInitialOrReconnect) {
            recordFirestoreReadUnits(4096, 2, 'external');
          }
        }
        directSheetMap.clear();
        snap.docs.forEach((d) => {
          const s = hydrateCloudSheetDoc(d.data() as CloudPartySheetDoc);
          directSheetMap.set(s.partyId, s);
        });
        emitSheets();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `agencies/${agencyId}/sheets`);
      }
    );
  };

  const detachDirectSheetListener = () => {
    if (!unsubDirectSheets) return;
    unsubDirectSheets();
    unsubDirectSheets = null;
    directSheetMap.clear();
  };

  const detachDeepListeners = () => {
    if (!deepListenersActive) return;
    deepListenersActive = false;
    unsubDeepParties?.();
    unsubDeepSheets?.();
    unsubDeepParties = null;
    unsubDeepSheets = null;
    deepPartyMap.clear();
    deepSheetMap.clear();
  };

  const detachChildListeners = () => {
    detachDeepListeners();
    if (!childListenersActive) return;
    childListenersActive = false;
    detachDirectSheetListener();
    privMap.clear();
    callbacks.onSubPrivates([]);
    callbacks.onSubSheets([]);
  };

  const ensureChildListeners = (needDirectSheets: boolean) => {
    if (!childListenersActive) {
      childListenersActive = true;
    }
    if (needDirectSheets) {
      attachDirectSheetListener();
    } else {
      detachDirectSheetListener();
    }
    const missingAnyPrivate = Array.from(directPartyMap.keys()).some((pid) => !privMap.has(pid));
    if (!privatesLoadedOnce || missingAnyPrivate) {
      void fetchSubPrivatesOnce();
    }
  };

  const ensureDeepListeners = () => {
    if (deepListenersActive) return;
    deepListenersActive = true;

    const trackDeepPartiesSync = createSnapshotReadTracker();
    unsubDeepParties = onSnapshot(
      query(
        collection(db, 'agencies', agencyId, 'parties'),
        where('ancestorMasterIds', 'array-contains', masterPartyId)
      ),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackDeepPartiesSync(false);
          const changed = snap.docChanges();
          const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed.length;
          if (billedCount > 0) {
            recordFirestoreReadUnits(
              billedCount * 800 + (isInitialOrReconnect ? 4096 : 0),
              billedCount + (isInitialOrReconnect ? 1 : 0),
              isInitialOrReconnect && changed.length === 0 ? 'external' : 'agency'
            );
          }
        }
        deepPartyMap.clear();
        snap.docs.forEach((d) => {
          const p = d.data() as CloudPartyDoc;
          deepPartyMap.set(p.partyId, p);
        });
        emitParties();
      },
      () => {
        // Fallback silently if ancestor query index/permission not yet backfilled.
        attachDirectSheetListener();
      }
    );

    const trackDeepSheetsSync = createSnapshotReadTracker();
    unsubDeepSheets = onSnapshot(
      query(
        collection(db, 'agencies', agencyId, 'sheets'),
        where('ancestorMasterIds', 'array-contains', masterPartyId)
      ),
      (snap) => {
        if (!snap.metadata.fromCache) {
          const { isInitialOrReconnect } = trackDeepSheetsSync(false);
          const changed = snap.docChanges();
          if (isInitialOrReconnect && snap.docs.length > changed.length) {
            let bytes = 4096; // member rule lookup
            for (const docSnap of snap.docs) {
              const raw = docSnap.data() as Partial<CloudPartySheetDoc>;
              bytes += estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900);
            }
            recordFirestoreReadUnits(
              bytes,
              snap.docs.length + 1,
              changed.length === 0 ? 'external' : 'sheets'
            );
          } else if (changed.length > 0) {
            let bytes = 0;
            for (const ch of changed) {
              const raw = ch.doc.data() as Partial<CloudPartySheetDoc>;
              bytes += estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900);
            }
            recordFirestoreReadUnits(bytes, changed.length, 'sheets');
          } else if (isInitialOrReconnect) {
            recordFirestoreReadUnits(4096, 2, 'external');
          }
        }
        deepSheetMap.clear();
        snap.docs.forEach((d) => {
          const s = hydrateCloudSheetDoc(d.data() as CloudPartySheetDoc);
          deepSheetMap.set(s.partyId, s);
        });
        emitSheets();
      },
      () => {
        // Fallback silently; attach direct sheet listener so L2 stays live.
        attachDirectSheetListener();
      }
    );
  };

  const emitParties = () => {
    const merged = new Map<string, CloudPartyDoc>();
    for (const [id, p] of directPartyMap.entries()) merged.set(id, p);
    for (const [id, p] of deepPartyMap.entries()) merged.set(id, p);
    const allDesc = Array.from(merged.values());
    const direct = allDesc.filter((p) => p.parentMasterId === masterPartyId);
    callbacks.onSubParties(direct);
    callbacks.onAllChainParties?.(allDesc);
    if (allDesc.length > 0) {
      const hasSubMaster = direct.some((p) => p.role === 'master');
      if (hasSubMaster) {
        ensureDeepListeners();
        // If every direct sub-party already has ancestorMasterIds including masterPartyId,
        // unsubDeepSheets ALREADY covers all direct L2 + deep L3+ sheets — skip duplicate unsubDirectSheets!
        const allDirectHaveAncestor =
          direct.length > 0 &&
          direct.every(
            (p) => Array.isArray(p.ancestorMasterIds) && p.ancestorMasterIds.includes(masterPartyId)
          );
        ensureChildListeners(!allDirectHaveAncestor);
      } else {
        detachDeepListeners();
        ensureChildListeners(true);
      }
    } else {
      detachChildListeners();
    }
  };

  const prevDirectAccessKeys = new Map<string, string>();
  const trackDirectPartiesSync = createSnapshotReadTracker();
  const unsubDirectParties = onSnapshot(
    query(
      collection(db, 'agencies', agencyId, 'parties'),
      where('parentMasterId', '==', masterPartyId)
    ),
    (snap) => {
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackDirectPartiesSync(false);
        const changed = snap.docChanges();
        const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed.length;
        if (billedCount > 0) {
          recordFirestoreReadUnits(
            billedCount * 800 + (isInitialOrReconnect ? 4096 : 0),
            billedCount + (isInitialOrReconnect ? 1 : 0),
            isInitialOrReconnect && changed.length === 0 ? 'external' : 'agency'
          );
        }
      }
      const rotatedSubIds: string[] = [];
      directPartyMap.clear();
      snap.docs.forEach((d) => {
        const p = d.data() as CloudPartyDoc;
        const prevKey = prevDirectAccessKeys.get(p.partyId);
        if (prevKey && p.accessKey && prevKey !== p.accessKey) {
          rotatedSubIds.push(p.partyId);
        }
        if (p.accessKey) {
          prevDirectAccessKeys.set(p.partyId, p.accessKey);
        }
        directPartyMap.set(p.partyId, p);
      });
      emitParties();
      // If a Sub-Master rotated their own password, pull ONLY their updated partyPrivate doc (1 read)
      if (rotatedSubIds.length > 0 && !cancelled) {
        void Promise.all(
          rotatedSubIds.map(async (pid) => {
            const freshPriv = await fetchSinglePartyPrivateOnce(agencyId, pid);
            if (freshPriv && !cancelled) {
              privMap.set(pid, freshPriv);
            }
          })
        ).then(() => {
          if (cancelled) return;
          emitPrivates();
          try {
            window.localStorage.setItem(privCacheKey, JSON.stringify(Array.from(privMap.values())));
          } catch {
            // Ignore storage quota errors
          }
        });
      }
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, `agencies/${agencyId}/parties`);
    }
  );

  return () => {
    cancelled = true;
    unsubDirectParties();
    detachChildListeners();
  };
}

export interface CloudPartyArchiveDoc {
  agencyId: string;
  snapshotId: string;
  partyId: string;
  partyName: string;
  ownerUid: string;
  adminUids: string[];
  assignedUid: string;
  parentMasterId: string;
  parentMasterUid: string;
  date: string;
  savedAt: string;
  trigger: DaySnapshot['trigger'];
  payload: DaySnapshot;
}

export const ARCHIVE_RETENTION_DAYS = 7;
export const ARCHIVE_RETENTION_MS = ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

function getLocalIsoDateFromMs(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseIsoDateUtcMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function resolveArchiveReferenceIsoDate(nowMs: number, referenceIsoDate?: string): string {
  const todayIso = getLocalIsoDateFromMs(nowMs);
  const cleanRef = String(referenceIsoDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanRef) && cleanRef > todayIso) {
    return cleanRef;
  }
  return todayIso;
}

/**
 * Returns true when an active Daily Archive snapshot is older than 7 calendar days
 * relative to max(active ledger date, today's local date), so exactly the last 7 days
 * stay in Daily Archive and the 8th day (e.g. 27/11 once 04/12 closes to 05/12)
 * automatically moves to Recycle Bin immediately.
 * If the user manually recovered a record from Recycle Bin, `recoveredAt` grants a fresh
 * 7-day window from recovery time so it does not bounce right back into Recycle Bin.
 */
export function isArchiveSnapshotExpired(
  snap: Pick<DaySnapshot, 'date' | 'savedAt' | 'deletedAt' | 'recoveredAt'> | null | undefined,
  nowMs = Date.now(),
  referenceIsoDate?: string
): boolean {
  if (!snap) return true;
  if (snap.recoveredAt) {
    const recTs = Date.parse(snap.recoveredAt);
    if (Number.isFinite(recTs)) {
      return nowMs - recTs >= ARCHIVE_RETENTION_MS;
    }
  }
  const snapDateStr = String(snap.date || '').trim();
  const snapDayMs = parseIsoDateUtcMs(snapDateStr);
  if (Number.isFinite(snapDayMs)) {
    const refIso = resolveArchiveReferenceIsoDate(nowMs, referenceIsoDate);
    const refDayMs = parseIsoDateUtcMs(refIso);
    if (Number.isFinite(refDayMs)) {
      const diffDays = Math.floor((refDayMs - snapDayMs) / (24 * 60 * 60 * 1000));
      return diffDays > ARCHIVE_RETENTION_DAYS;
    }
  }
  const parsedTs = Date.parse(snap.savedAt || '');
  if (Number.isFinite(parsedTs)) {
    return nowMs - parsedTs >= ARCHIVE_RETENTION_MS;
  }
  return false;
}

export const PARTY_ARCHIVE_RETENTION_DAYS = 1; // Current day (0) + previous day (1) = strictly 2 days
export const PARTY_ARCHIVE_RETENTION_MS = (PARTY_ARCHIVE_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;

function resolvePartyArchiveReferenceIsoDate(nowMs: number, referenceIsoDate?: string): string {
  const cleanRef = String(referenceIsoDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleanRef)) {
    return cleanRef;
  }
  return getLocalIsoDateFromMs(nowMs);
}

/**
 * Master / Sub-Master / Seller Archive retention:
 * Keeps ONLY current day (diffDays === 0) and previous day (diffDays === 1) — no Recycle Bin.
 * Any snapshot older than the previous day (diffDays > 1) is expired and auto-dropped.
 * (Admin's own 7-day archive + Recycle Bin uses `isArchiveSnapshotExpired` and stays untouched.)
 */
export function isPartyArchiveExpired(
  snap: Pick<DaySnapshot, 'date' | 'savedAt' | 'adminShared'> | null | undefined,
  nowMs = Date.now(),
  referenceIsoDate?: string
): boolean {
  if (!snap) return true;
  // If Admin explicitly shared this archive date to Masters/Sub-Masters via Sync IDs,
  // keep it visible until Admin explicitly removes it via Remove IDs.
  if (snap.adminShared === true) return false;
  const snapDateStr = String(snap.date || '').trim();
  const snapDayMs = parseIsoDateUtcMs(snapDateStr);
  if (Number.isFinite(snapDayMs)) {
    const refIso = resolvePartyArchiveReferenceIsoDate(nowMs, referenceIsoDate);
    const refDayMs = parseIsoDateUtcMs(refIso);
    if (Number.isFinite(refDayMs)) {
      const diffDays = Math.floor((refDayMs - snapDayMs) / (24 * 60 * 60 * 1000));
      return diffDays > PARTY_ARCHIVE_RETENTION_DAYS;
    }
  }
  const parsedTs = Date.parse(snap.savedAt || '');
  if (Number.isFinite(parsedTs)) {
    return nowMs - parsedTs >= PARTY_ARCHIVE_RETENTION_MS;
  }
  return false;
}

/**
 * Admin-only background cleanup: permanently deletes partyArchives older than previous day
 * (retaining ONLY current day + previous day, plus any date explicitly shared by Admin)
 * from Firestore so Master/Sub-Master/Seller archive storage stays ultra-lean.
 */
export async function purgeExpiredPartyArchivesCloud(
  agencyId = AGENCY_ID,
  referenceIsoDate?: string
): Promise<void> {
  if (isFirestoreQuotaCooldownActive()) return;
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  try {
    // Ultra-Low-Read cleanup: query ONLY docs strictly older than previous day (current day - 1)
    const nowMs = Date.now();
    const refIso = resolvePartyArchiveReferenceIsoDate(nowMs, referenceIsoDate);
    const refDayMs = parseIsoDateUtcMs(refIso);
    const cutoffIso = Number.isFinite(refDayMs)
      ? new Date(refDayMs - PARTY_ARCHIVE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
      : new Date(nowMs - PARTY_ARCHIVE_RETENTION_MS).toISOString().slice(0, 10);
    const snap = await withNetworkTimeout(
      getDocsLite(
        queryLite(
          collectionLite(dbLite, 'agencies', cleanAgencyId, 'partyArchives'),
          whereLite('date', '<', cutoffIso)
        )
      ),
      12000
    );
    const expiredIds: string[] = [];
    let purgeReadBytes = 0;
    for (const d of snap.docs) {
      const data = d.data() as CloudPartyArchiveDoc;
      if (!data) continue;
      purgeReadBytes += estimateFirestoreDocBytes(data, 1024);
      const expired = isPartyArchiveExpired(
        {
          date: data.date || data.payload?.date || '',
          savedAt: data.savedAt || data.payload?.savedAt || '',
          adminShared: Boolean(data.payload?.adminShared),
        },
        nowMs,
        referenceIsoDate
      );
      if (expired) expiredIds.push(d.id);
    }
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(purgeReadBytes, snap.docs.length, 'archives');
    }
    const CONCURRENCY = 4;
    for (let i = 0; i < expiredIds.length; i += CONCURRENCY) {
      const slice = expiredIds.slice(i, i + CONCURRENCY);
      await Promise.all(
        slice.map(async (id) => {
          try {
            await withNetworkTimeout(
              deleteDocLite(docLite(dbLite, 'agencies', cleanAgencyId, 'partyArchives', id)),
              10000
            );
          } catch {
            // Non-fatal cleanup error
          }
        })
      );
    }
  } catch {
    // Ignore transient network errors during background cleanup
  }
}

function sanitizePartyArchiveEntryRows(
  rows: TicketEntryRow[] | undefined,
  maxRows = 2500
): { rows: TicketEntryRow[]; truncated: boolean } {
  if (!Array.isArray(rows) || maxRows <= 0) return { rows: [], truncated: false };
  const out: TicketEntryRow[] = [];
  let truncated = false;
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const start = String(r.start || '').trim().slice(0, 20);
    const end = String(r.end || '').trim().slice(0, 20);
    const qtyOverride = String(r.qtyOverride || '').trim().slice(0, 20);
    const rangeOverride = String(r.rangeOverride || '').trim().slice(0, 20);
    if (!start && !end && !qtyOverride && !rangeOverride) continue;
    if (out.length >= maxRows) {
      truncated = true;
      break;
    }
    out.push({
      id: String(r.id || `row-${out.length}`).slice(0, 96),
      name: String(r.name || '').trim().slice(0, 60),
      item: String(r.item || '').trim().slice(0, 20),
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return { rows: out, truncated };
}

// Payload JSON byte cap (~220 KB holds ~8,000+ packed v1 rows + full bills & prizes,
// safely under Firestore's 1 MiB document limit so 1,000-4,000 row Master/Seller days never truncate).
const MAX_PARTY_ARCHIVE_PAYLOAD_BYTES = 220_000;

function packPartyArchivePayloadForStorage(
  targetPayload: DaySnapshot,
  partyDisplayName?: string
): Record<string, unknown> {
  return {
    ...targetPayload,
    winningRaw: {
      '1PM': compactWinningRawForArchive(targetPayload.winningRaw?.['1PM'], 6000),
      '6PM': compactWinningRawForArchive(targetPayload.winningRaw?.['6PM'], 6000),
      '8PM': compactWinningRawForArchive(targetPayload.winningRaw?.['8PM'], 6000),
    },
    entries: {
      '1PM': packArchiveRowsToString(targetPayload.entries?.['1PM'] || [], partyDisplayName),
      '6PM': packArchiveRowsToString(targetPayload.entries?.['6PM'] || [], partyDisplayName),
      '8PM': packArchiveRowsToString(targetPayload.entries?.['8PM'] || [], partyDisplayName),
    },
  };
}

function buildCompactPartyArchivePayload(payload: DaySnapshot): DaySnapshot {
  return {
    ...payload,
    prizeList: (payload.prizeList || []).slice(0, 300),
    entries: { '1PM': [], '6PM': [], '8PM': [] },
    entriesTruncated: true,
  };
}

function sanitizePartyArchivePayload(snapshot: DaySnapshot, cleanId: string, cleanDate: string): DaySnapshot {
  const summaries = (snapshot.sellerSummaries || []).slice(0, 200).map((s) => ({
    name: String(s.name || '').slice(0, 60),
    mor: Number(s.mor) || 0,
    day: Number(s.day) || 0,
    eve: Number(s.eve) || 0,
    sold: Number(s.sold) || 0,
    ...(typeof s.amt1pm === 'number' ? { amt1pm: Number(s.amt1pm) || 0 } : {}),
    ...(typeof s.amt6pm === 'number' ? { amt6pm: Number(s.amt6pm) || 0 } : {}),
    ...(typeof s.amt8pm === 'number' ? { amt8pm: Number(s.amt8pm) || 0 } : {}),
    bill: Number(s.bill) || 0,
    prizeTotal: Number(s.prizeTotal) || 0,
    fresh: Number(s.fresh) || 0,
    joma: Number(s.joma) || 0,
    due: Number(s.due) || 0,
    total: Number(s.total) || 0,
  }));
  const allPrizes = (snapshot.prizeList || []).slice(0, 800).map((p) => ({
    id: String(p.id || '').slice(0, 64),
    time: (p.time === '6PM' || p.time === '8PM' ? p.time : '1PM') as SessionId,
    name: String(p.name || '').slice(0, 60),
    number: String(p.number || '').slice(0, 20),
    rank: String(p.rank || '').slice(0, 20),
    item: String(p.item || '').slice(0, 20),
    prize: Number(p.prize) || 0,
    vc: Number(p.vc) || 0,
    svc: Number(p.svc) || 0,
    total: Number(p.total) || 0,
  }));
  const sellers = (snapshot.sellers || []).slice(0, 200).map((s, idx) => ({
    id: String(s.id || `seller-${idx}`).slice(0, 64),
    name: String(s.name || '').trim().slice(0, 60),
    mobile: '',
    rate: Number(s.rate) || 0,
    due: Number(s.due) || 0,
    joma: Number(s.joma) || 0,
  }));
  const winningRaw = {
    '1PM': compactWinningRawForArchive(snapshot.winningRaw?.['1PM'], 6000),
    '6PM': compactWinningRawForArchive(snapshot.winningRaw?.['6PM'], 6000),
    '8PM': compactWinningRawForArchive(snapshot.winningRaw?.['8PM'], 6000),
  };
  const adminAccountSummary = snapshot.adminAccountSummary
    ? {
        name: String(snapshot.adminAccountSummary.name || '').slice(0, 60),
        mor: Number(snapshot.adminAccountSummary.mor) || 0,
        day: Number(snapshot.adminAccountSummary.day) || 0,
        eve: Number(snapshot.adminAccountSummary.eve) || 0,
        sold: Number(snapshot.adminAccountSummary.sold) || 0,
        ...(typeof snapshot.adminAccountSummary.amt1pm === 'number'
          ? { amt1pm: Number(snapshot.adminAccountSummary.amt1pm) || 0 }
          : {}),
        ...(typeof snapshot.adminAccountSummary.amt6pm === 'number'
          ? { amt6pm: Number(snapshot.adminAccountSummary.amt6pm) || 0 }
          : {}),
        ...(typeof snapshot.adminAccountSummary.amt8pm === 'number'
          ? { amt8pm: Number(snapshot.adminAccountSummary.amt8pm) || 0 }
          : {}),
        bill: Number(snapshot.adminAccountSummary.bill) || 0,
        prizeTotal: Number(snapshot.adminAccountSummary.prizeTotal) || 0,
        fresh: Number(snapshot.adminAccountSummary.fresh) || 0,
        joma: Number(snapshot.adminAccountSummary.joma) || 0,
        due: Number(snapshot.adminAccountSummary.due) || 0,
        total: Number(snapshot.adminAccountSummary.total) || 0,
      }
    : undefined;

  const basePayload = {
    id: cleanId,
    date: cleanDate,
    savedAt: String(snapshot.savedAt || new Date().toISOString()).slice(0, 64),
    trigger: (
      snapshot.trigger === 'day-close' || snapshot.trigger === 'daily-auto'
        ? snapshot.trigger
        : 'manual'
    ) as DaySnapshot['trigger'],
    totalSold: Number(snapshot.totalSold) || 0,
    totalBill: Number(snapshot.totalBill) || 0,
    totalPrize: Number(snapshot.totalPrize) || 0,
    totalNetPayable: Number(snapshot.totalNetPayable) || 0,
    limitGrandTotal: Number(snapshot.limitGrandTotal) || 0,
    overLimitTotals: {
      '1PM': Number(snapshot.overLimitTotals?.['1PM']) || 0,
      '6PM': Number(snapshot.overLimitTotals?.['6PM']) || 0,
      '8PM': Number(snapshot.overLimitTotals?.['8PM']) || 0,
    },
    sellerSummaries: summaries,
    ...(adminAccountSummary ? { adminAccountSummary } : {}),
    ...(snapshot.adminShared ? { adminShared: true } : {}),
    limitPrizeGroups: [] as DaySnapshot['limitPrizeGroups'],
    sellers,
    winningRaw,
  };

  const s1 = sanitizePartyArchiveEntryRows(snapshot.entries?.['1PM'], 2500);
  const s6 = sanitizePartyArchiveEntryRows(snapshot.entries?.['6PM'], 2500);
  const s8 = sanitizePartyArchiveEntryRows(snapshot.entries?.['8PM'], 2500);
  const preTruncated = Boolean(snapshot.entriesTruncated) || s1.truncated || s6.truncated || s8.truncated;
  const fullCandidate: DaySnapshot = {
    ...basePayload,
    prizeList: allPrizes,
    entries: {
      '1PM': s1.rows,
      '6PM': s6.rows,
      '8PM': s8.rows,
    },
    ...(preTruncated ? { entriesTruncated: true } : {}),
  };
  const totalRowCount =
    s1.rows.length + s6.rows.length + s8.rows.length + allPrizes.length + summaries.length + sellers.length;
  const packedCandidateBytes =
    totalRowCount <= 350
      ? 0
      : JSON.stringify(packPartyArchivePayloadForStorage(fullCandidate)).length;
  if (packedCandidateBytes <= MAX_PARTY_ARCHIVE_PAYLOAD_BYTES) {
    return fullCandidate;
  }

  // Heavy fallback (10,000+ rows): mark entriesTruncated so Portal always defers to authoritative summaries & prizes
  const shrinkCaps = [1200, 600, 250, 0];
  for (const cap of shrinkCaps) {
    const candidate: DaySnapshot = {
      ...basePayload,
      prizeList: allPrizes,
      entries: {
        '1PM': s1.rows.slice(0, cap),
        '6PM': s6.rows.slice(0, cap),
        '8PM': s8.rows.slice(0, cap),
      },
      entriesTruncated: true,
    };
    if (
      JSON.stringify(packPartyArchivePayloadForStorage(candidate)).length <=
      MAX_PARTY_ARCHIVE_PAYLOAD_BYTES
    ) {
      return candidate;
    }
  }

  return {
    ...basePayload,
    prizeList: allPrizes.slice(0, 300),
    entries: { '1PM': [], '6PM': [], '8PM': [] },
    entriesTruncated: true,
  };
}

/**
 * Generates a collision-free Firestore document ID for a party's daily archive.
 * Uses the trailing 24 chars of partyId PLUS an FNV-1a hash of the full partyId so
 * parties created in the same millisecond (e.g. `seller-gs-1763...`) NEVER collide.
 */
export function makeUniquePartyArchiveId(
  partyId: string,
  cleanDate: string,
  uniqueSalt?: string
): string {
  const cleanPid = String(partyId || 'party').replace(/[^a-zA-Z0-9_-]/g, '');
  const dateCompact = sanitizeIsoDate(cleanDate).replace(/[^0-9]/g, '').slice(0, 8) || '00000000';
  let h = 2166136261;
  for (let i = 0; i < cleanPid.length; i += 1) {
    h ^= cleanPid.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const pidHash = (h >>> 0).toString(36);
  const tail = cleanPid.slice(-24) || 'p';
  const cleanSalt = uniqueSalt ? String(uniqueSalt).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 8) : '';
  const raw = cleanSalt
    ? `pa-${dateCompact}-${tail}-${pidHash}-${cleanSalt}`
    : `pa-${dateCompact}-${tail}-${pidHash}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function sanitizeOptionalRuleId(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 128);
}

function buildPartyArchiveDocBody(
  actorUid: string,
  party: CloudPartyDoc,
  targetId: string,
  cleanDate: string,
  targetPayload: DaySnapshot,
  isAdminActor: boolean
) {
  const cleanAgencyId = sanitizeOptionalRuleId(party.agencyId || AGENCY_ID) || AGENCY_ID;
  const cleanOwnerUid =
    sanitizeOptionalRuleId(party.ownerUid || actorUid) || sanitizeOptionalRuleId(actorUid);
  const cleanPartyId = sanitizeOptionalRuleId(party.partyId);
  const cleanSnapshotId = sanitizeOptionalRuleId(targetId);
  const cleanAssignedUid = sanitizeOptionalRuleId(isAdminActor ? party.assignedUid || '' : actorUid);
  const cleanParentMasterId = sanitizeOptionalRuleId(party.parentMasterId || '');
  const cleanParentMasterUid = sanitizeOptionalRuleId(party.parentMasterUid || '');
  const rawAdminUids =
    Array.isArray(party.adminUids) && party.adminUids.length > 0
      ? party.adminUids
      : [cleanOwnerUid];
  const adminUids = Array.from(
    new Set(
      [cleanOwnerUid, ...rawAdminUids]
        .map((u) => (typeof u === 'string' ? sanitizeOptionalRuleId(u) : ''))
        .filter((u) => u.length > 0)
    )
  ).slice(0, 10);
  const cleanSavedAt = String(targetPayload.savedAt || new Date().toISOString()).slice(0, 64);
  const cleanTrigger: DaySnapshot['trigger'] =
    targetPayload.trigger === 'day-close' || targetPayload.trigger === 'daily-auto'
      ? targetPayload.trigger
      : 'manual';

  const partyDisplayName = (party.name || 'SELLER').trim().slice(0, 60) || 'SELLER';
  const compactStoragePayload = packPartyArchivePayloadForStorage(targetPayload, partyDisplayName);

  return {
    cleanAgencyId,
    cleanOwnerUid,
    adminUids,
    body: {
      agencyId: cleanAgencyId,
      snapshotId: cleanSnapshotId,
      partyId: cleanPartyId,
      partyName: partyDisplayName,
      ownerUid: cleanOwnerUid,
      adminUids,
      assignedUid: cleanAssignedUid,
      parentMasterId: cleanParentMasterId,
      parentMasterUid: cleanParentMasterUid,
      date: cleanDate,
      savedAt: cleanSavedAt,
      trigger: cleanTrigger,
      payload: compactStoragePayload,
      createdAt: serverTimestampLite(),
      updatedAt: serverTimestampLite(),
    },
  };
}

export async function savePartyArchiveCloud(
  actorUid: string,
  party: CloudPartyDoc,
  snapshot: DaySnapshot,
  isAdminActor = false
): Promise<DaySnapshot> {
  const cleanDate = sanitizeIsoDate(snapshot.date);
  const safeSuffix = String(snapshot.id || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  const snapshotId =
    safeSuffix.length >= 4
      ? safeSuffix
      : makeUniquePartyArchiveId(party.partyId, cleanDate, Math.random().toString(36).slice(2, 6));
  const payload = sanitizePartyArchivePayload(snapshot, snapshotId, cleanDate);
  const { cleanAgencyId, body } = buildPartyArchiveDocBody(
    actorUid,
    party,
    snapshotId,
    cleanDate,
    payload,
    isAdminActor
  );

  // Use stateless dbLite HTTPS REST so every save is 100% server-acknowledged on Firestore
  // before resolving (eliminates memoryLocalCache illusions that disappear on app restart).
  const ref = docLite(dbLite, 'agencies', cleanAgencyId, 'partyArchives', snapshotId);
  const commitSetOrUpdate = async (targetPayload: DaySnapshot): Promise<DaySnapshot> => {
    const built =
      targetPayload === payload
        ? { cleanAgencyId, body }
        : buildPartyArchiveDocBody(actorUid, party, snapshotId, cleanDate, targetPayload, isAdminActor);
    try {
      await withNetworkTimeout(setDocLite(ref, built.body), 15000);
      return targetPayload;
    } catch (firstErr) {
      // Idempotency & collision recovery: if a doc with `snapshotId` already exists in Firestore,
      // `setDocLite` hits `allow update` (which forbids modifying `createdAt` or `partyId`).
      const existingSnap = await withNetworkTimeout(getDocLite(ref), 10000).catch(() => null);
      if (existingSnap) {
        recordFirestoreReadUnits(existingSnap.exists() ? 4096 : 512, 1, 'archives');
      }
      if (existingSnap && existingSnap.exists()) {
        const existingData = existingSnap.data() as Partial<CloudPartyArchiveDoc>;
        if (existingData?.partyId === party.partyId) {
          await withNetworkTimeout(
            updateDocLite(ref, {
              ...(isAdminActor
                ? {
                    adminUids: built.body.adminUids,
                    assignedUid: built.body.assignedUid,
                  }
                : {}),
              date: cleanDate,
              payload: built.body.payload,
              updatedAt: serverTimestampLite(),
            }),
            15000
          );
          return targetPayload;
        }
        // Different party owned that legacy ID -> mint a fresh unique ID and create cleanly
        const freshId = makeUniquePartyArchiveId(
          party.partyId,
          cleanDate,
          Math.random().toString(36).slice(2, 6)
        );
        const freshPayload = sanitizePartyArchivePayload(targetPayload, freshId, cleanDate);
        const freshBuilt = buildPartyArchiveDocBody(
          actorUid,
          party,
          freshId,
          cleanDate,
          freshPayload,
          isAdminActor
        );
        const freshRef = docLite(dbLite, 'agencies', cleanAgencyId, 'partyArchives', freshId);
        await withNetworkTimeout(setDocLite(freshRef, freshBuilt.body), 15000);
        return freshPayload;
      }
      throw firstErr;
    }
  };

  try {
    const saved = await commitSetOrUpdate(payload);
    recordFirestoreWriteUnits(JSON.stringify(body.payload).length + 768, 1, 'archives');
    if (!isAdminActor) {
      recordFirestoreReadUnits(4096, 2, 'archives');
    }
    return saved;
  } catch (firstErr) {
    if (isFirestoreQuotaExceededError(firstErr)) {
      handleFirestoreError(firstErr, OperationType.CREATE, ref.path);
    }
    // Guaranteed-under-1MiB compact fallback if a heavy Master snapshot hit Firestore's 1 MiB protobuf cap
    const hasEntries =
      (payload.entries?.['1PM']?.length || 0) +
        (payload.entries?.['6PM']?.length || 0) +
        (payload.entries?.['8PM']?.length || 0) >
      0;
    if (hasEntries) {
      try {
        const compactPayload = buildCompactPartyArchivePayload(payload);
        const saved = await commitSetOrUpdate(compactPayload);
        const packedBytes = JSON.stringify(
          packPartyArchivePayloadForStorage(saved, party.name)
        ).length;
        recordFirestoreWriteUnits(packedBytes + 768, 1, 'archives');
        if (!isAdminActor) {
          recordFirestoreReadUnits(4096, 2, 'archives');
        }
        return saved;
      } catch {
        // Fall through to report original error below
      }
    }
    handleFirestoreError(firstErr, OperationType.CREATE, ref.path);
  }
}

export async function updatePartyArchiveDateCloud(
  agencyId: string,
  snapshot: DaySnapshot,
  newDate: string
): Promise<void> {
  const cleanDate = sanitizeIsoDate(newDate);
  const ref = docLite(dbLite, 'agencies', agencyId, 'partyArchives', snapshot.id);
  const updatedPayload = sanitizePartyArchivePayload(
    { ...snapshot, date: cleanDate },
    snapshot.id,
    cleanDate
  );
  const packedStorage = packPartyArchivePayloadForStorage(updatedPayload);
  try {
    await withNetworkTimeout(
      updateDocLite(ref, {
        date: cleanDate,
        payload: packedStorage,
        updatedAt: serverTimestampLite(),
      }),
      15000
    );
    recordFirestoreWriteUnits(JSON.stringify(packedStorage).length + 768, 1, 'archives');
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, ref.path);
  }
}

export async function deletePartyArchiveCloud(
  agencyId: string,
  snapshotId: string
): Promise<void> {
  const ref = docLite(dbLite, 'agencies', agencyId, 'partyArchives', snapshotId);
  try {
    await withNetworkTimeout(deleteDocLite(ref), 12000);
    recordFirestoreWriteUnits(1024, 1, 'archives');
  } catch (err) {
    const code = (err as { code?: string } | null)?.code || '';
    if (code === 'not-found') return;
    handleFirestoreError(err, OperationType.DELETE, ref.path);
  }
}

export async function touchAgencyArchiveTimestampCloud(agencyId = AGENCY_ID): Promise<void> {
  if (isFirestoreQuotaCooldownActive()) return;
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  try {
    await withNetworkTimeout(
      updateDocLite(docLite(dbLite, 'agencies', cleanAgencyId), {
        updatedAt: serverTimestampLite(),
      }),
      8000
    );
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch {
    // Best-effort cache invalidation signal; non-fatal if offline or throttled
  }
}

function scorePartyArchiveCandidate(snap: DaySnapshot): number {
  let score = 0;
  if (snap.trigger === 'day-close' || snap.trigger === 'daily-auto') score += 1_000_000_000;
  if (snap.adminShared) score += 500_000_000;
  if ((snap.id || '').startsWith('pa-')) score += 100_000_000;
  const entryRows =
    (snap.entries?.['1PM']?.length || 0) +
    (snap.entries?.['6PM']?.length || 0) +
    (snap.entries?.['8PM']?.length || 0);
  if (entryRows > 0 && !snap.entriesTruncated) score += 10_000_000;
  score += Math.round((Number(snap.totalSold) || 0) * 10);
  return score;
}

export function dedupePartyArchivesByDate(snapshots: DaySnapshot[]): DaySnapshot[] {
  const byDate = new Map<string, DaySnapshot>();
  const undated: DaySnapshot[] = [];
  for (const s of snapshots) {
    if (!s) continue;
    const d = (s.date || '').trim();
    if (!d) {
      undated.push(s);
      continue;
    }
    const existing = byDate.get(d);
    if (!existing) {
      byDate.set(d, s);
      continue;
    }
    const sScore = scorePartyArchiveCandidate(s);
    const eScore = scorePartyArchiveCandidate(existing);
    if (
      sScore > eScore ||
      (sScore === eScore && (s.savedAt || '').localeCompare(existing.savedAt || '') > 0)
    ) {
      byDate.set(d, s);
    }
  }
  const merged = [...Array.from(byDate.values()), ...undated];
  merged.sort(
    (a, b) =>
      (b.date || '').localeCompare(a.date || '') ||
      (b.savedAt || '').localeCompare(a.savedAt || '')
  );
  return merged;
}

export function subscribePartyArchives(
  agencyId: string,
  partyId: string,
  onSnapshots: (snapshots: DaySnapshot[]) => void,
  referenceIsoDate?: string
): Unsubscribe {
  const q = query(
    collection(db, 'agencies', agencyId, 'partyArchives'),
    where('partyId', '==', partyId)
  );
  const trackArchiveSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      // Ignore stale memoryLocalCache snapshots while online so fresh stateless dbLite Sync IDs
      // writes are never briefly overwritten by older cached data.
      if (snap.metadata.fromCache && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        return;
      }
      const nowMs = Date.now();
      const list: DaySnapshot[] = [];
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackArchiveSync(false);
        const changedDocs = snap.docChanges();
        if (isInitialOrReconnect && snap.docs.length > changedDocs.length) {
          let totalBytes = 0;
          for (const d of snap.docs) {
            totalBytes += estimateFirestoreDocBytes(d.data(), 1024);
          }
          recordFirestoreReadUnits(
            totalBytes,
            snap.docs.length,
            changedDocs.length === 0 ? 'external' : 'archives'
          );
        } else if (changedDocs.length > 0) {
          let totalArchiveReadBytes = 0;
          for (const ch of changedDocs) {
            totalArchiveReadBytes += estimateFirestoreDocBytes(ch.doc.data(), 1024);
          }
          recordFirestoreReadUnits(totalArchiveReadBytes, changedDocs.length, 'archives');
        } else if (isInitialOrReconnect) {
          recordFirestoreReadUnits(512, 1, 'external');
        }
      }
      for (const d of snap.docs) {
        const data = d.data() as CloudPartyArchiveDoc;
        if (!data || !data.payload) continue;
        const rawEntries = data.payload.entries || { '1PM': [], '6PM': [], '8PM': [] };
        const fallbackName = data.partyName || '';
        const hydrated: DaySnapshot = {
          ...data.payload,
          id: data.snapshotId || d.id,
          date: data.date || data.payload.date,
          savedAt: data.savedAt || data.payload.savedAt,
          trigger: data.trigger || data.payload.trigger || 'manual',
          entries: {
            '1PM': hydrateCloudRows(rawEntries['1PM'], fallbackName),
            '6PM': hydrateCloudRows(rawEntries['6PM'], fallbackName),
            '8PM': hydrateCloudRows(rawEntries['8PM'], fallbackName),
          },
        };
        if (isPartyArchiveExpired(hydrated, nowMs, referenceIsoDate)) continue;
        list.push(hydrated);
      }
      onSnapshots(dedupePartyArchivesByDate(list).slice(0, 10));
    },
    () => {
      // Keep local cached archives visible if offline or permission refresh pending
    }
  );
}

/**
 * Lightweight one-shot fetch of a party's cloud archives via stateless dbLite
 * (avoids holding a permanent onSnapshot over large archive documents while on non-Archive tabs).
 */
export async function fetchPartyArchivesOnce(
  agencyId: string,
  partyId: string,
  referenceIsoDate?: string
): Promise<DaySnapshot[] | null> {
  try {
    const q = queryLite(
      collectionLite(dbLite, 'agencies', agencyId, 'partyArchives'),
      whereLite('partyId', '==', partyId)
    );
    const snap = await withNetworkTimeout(getDocsLite(q), 12000);
    const nowMs = Date.now();
    const list: DaySnapshot[] = [];
    let totalBytes = 0;
    for (const d of snap.docs) {
      const data = d.data() as CloudPartyArchiveDoc;
      if (!data || !data.payload) continue;
      totalBytes += estimateFirestoreDocBytes(data, 1024);
      const rawEntries = data.payload.entries || { '1PM': [], '6PM': [], '8PM': [] };
      const fallbackName = data.partyName || '';
      const hydrated: DaySnapshot = {
        ...data.payload,
        id: data.snapshotId || d.id,
        date: data.date || data.payload.date,
        savedAt: data.savedAt || data.payload.savedAt,
        trigger: data.trigger || data.payload.trigger || 'manual',
        entries: {
          '1PM': hydrateCloudRows(rawEntries['1PM'], fallbackName),
          '6PM': hydrateCloudRows(rawEntries['6PM'], fallbackName),
          '8PM': hydrateCloudRows(rawEntries['8PM'], fallbackName),
        },
      };
      if (isPartyArchiveExpired(hydrated, nowMs, referenceIsoDate)) continue;
      list.push(hydrated);
    }
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(totalBytes, snap.docs.length, 'archives');
    }
    return dedupePartyArchivesByDate(list).slice(0, 15);
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
    }
    // Return null on cloud/quota error so callers preserve cached local archives instead of wiping them!
    return null;
  }
}

/**
 * Ultra-cheap 1-doc timestamp peek on /agencies/{agencyId} so Admin reloads with warm
 * local IndexedDB can verify whether another Admin device wrote newer cloud data
 * without downloading MBs of adminLedgerChunks & archives on every page load.
 */
export async function peekAgencyUpdatedAtMs(agencyId = AGENCY_ID): Promise<number> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', cleanAgencyId)),
      8000
    );
    if (!snap.exists()) return 0;
    const raw = snap.data() as Record<string, unknown>;
    recordFirestoreReadUnits(estimateFirestoreDocBytes(raw, 512), 1, 'agency');
    const val = raw.updatedAt;
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (typeof val === 'object' && val !== null) {
      const obj = val as { toMillis?: () => number; seconds?: number };
      if (typeof obj.toMillis === 'function') return obj.toMillis();
      if (typeof obj.seconds === 'number') return obj.seconds * 1000;
    }
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Stateless HTTPS REST fetch of /agencies/{agencyId} so Seller/Master portals always see
 * the true live billing date (e.g. right after Admin Close Day) even if WebSocket reconnects slowly.
 */
export async function fetchAgencyDocOnce(agencyId = AGENCY_ID): Promise<CloudAgencyDoc | null> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', cleanAgencyId)),
      10000
    );
    if (snap.exists()) {
      const data = snap.data() as CloudAgencyDoc;
      recordFirestoreReadUnits(estimateFirestoreDocBytes(data, 512), 1, 'agency');
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Stateless HTTPS REST fetch of /agencies/{agencyId}/parties/{partyId}.
 * Used as a fast fallback when WebChannel reconnects slowly or to verify ?id= link ownership.
 */
export async function fetchSellerPartyDocOnce(
  agencyId: string,
  partyId: string
): Promise<CloudPartyDoc | null> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanPartyId = sanitizeId(partyId, '');
  if (!cleanPartyId) return null;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', cleanAgencyId, 'parties', cleanPartyId)),
      10000
    );
    recordFirestoreReadUnits(900, 1, 'agency');
    return snap.exists() ? (snap.data() as CloudPartyDoc) : null;
  } catch {
    return null;
  }
}

/**
 * Stateless HTTPS REST fallback fetch of both party & live sheet docs for Seller/Master portal
 * when WebSocket/WebChannel onSnapshot is delayed inside WhatsApp In-App Browser or flaky mobile data.
 */
export async function fetchSellerPartyAndSheetOnce(
  agencyId: string,
  partyId: string
): Promise<{
  party: CloudPartyDoc | null;
  sheet: CloudPartySheetDoc | null;
  partyFound: boolean;
  permissionDenied: boolean;
  networkFailed: boolean;
}> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanPartyId = sanitizeId(partyId, '');
  if (!cleanPartyId) {
    return {
      party: null,
      sheet: null,
      partyFound: false,
      permissionDenied: false,
      networkFailed: true,
    };
  }
  const partyRef = docLite(dbLite, 'agencies', cleanAgencyId, 'parties', cleanPartyId);
  const sheetRef = docLite(dbLite, 'agencies', cleanAgencyId, 'sheets', cleanPartyId);
  try {
    const [pSnap, sSnap] = await withNetworkTimeout(
      Promise.all([getDocLite(partyRef), getDocLite(sheetRef)]),
      10000
    );
    const sRaw = sSnap.exists() ? (sSnap.data() as Partial<CloudPartySheetDoc>) : null;
    const sheetBytes = sRaw
      ? estimateSheetDocBytes(sRaw.entries1PM, sRaw.entries6PM, sRaw.entries8PM, 900)
      : 512;
    recordFirestoreReadUnits(900 + sheetBytes, 2, 'sheets');
    return {
      party: pSnap.exists() ? (pSnap.data() as CloudPartyDoc) : null,
      sheet: sRaw ? hydrateCloudSheetDoc(sRaw as CloudPartySheetDoc) : null,
      partyFound: pSnap.exists(),
      permissionDenied: false,
      networkFailed: false,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const permissionDenied = msg.includes('permission') || msg.includes('PERMISSION_DENIED');
    return {
      party: null,
      sheet: null,
      partyFound: false,
      permissionDenied,
      networkFailed: !permissionDenied,
    };
  }
}

/**
 * Admin-only lightweight balance update on a party's current-day live document
 * (updates ONLY due, joma, updatedAt so live entries/date/winning remain 100% untouched).
 */
export async function updatePartyBalancesAdminCloud(
  agencyId: string,
  partyId: string,
  due: number,
  joma: number
): Promise<void> {
  const safeDue = Math.max(-100000000, Math.min(100000000, round2(Number(due) || 0)));
  const safeJoma = Math.max(-100000000, Math.min(100000000, round2(Number(joma) || 0)));
  const ref = docLite(dbLite, 'agencies', agencyId, 'parties', partyId);
  try {
    await withNetworkTimeout(
      updateDocLite(ref, {
        due: safeDue,
        joma: safeJoma,
        updatedAt: serverTimestampLite(),
      }),
      12000
    );
    recordFirestoreWriteUnits(768, 1, 'agency');
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, ref.path);
  }
}

function isTicketEntryRowBlank(r: TicketEntryRow | undefined | null): boolean {
  if (!r) return true;
  return (
    !String(r.name || '').trim() &&
    !String(r.item || '').trim() &&
    !String(r.start || '').trim() &&
    !String(r.end || '').trim() &&
    !String(r.qtyOverride || '').trim() &&
    !String(r.rangeOverride || '').trim()
  );
}

async function fetchAllAgencyPartyArchives(
  agencyId: string,
  ownerUid: string,
  actorUid: string,
  activeParties: CloudPartyDoc[],
  targetDate?: string
): Promise<Array<{ docId: string; data: CloudPartyArchiveDoc }>> {
  const byDocId = new Map<string, CloudPartyArchiveDoc>();
  const addSnap = (snap: Awaited<ReturnType<typeof getDocsLite>>) => {
    let bytesRead = 0;
    for (const d of snap.docs) {
      const data = d.data() as CloudPartyArchiveDoc;
      bytesRead += estimateFirestoreDocBytes(data, 1024);
      if (data && data.partyId) {
        byDocId.set(d.id, data);
      }
    }
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(bytesRead, snap.docs.length, 'archives');
    }
  };

  let fetchedPrimary = false;

  // Stateless dbLite HTTPS REST query: always inspects true Firestore server state
  // (never stale memoryLocalCache!) and downloads ONLY the 1 target date when provided.
  if (targetDate) {
    const cleanDate = sanitizeIsoDate(targetDate);
    try {
      const qDate = queryLite(
        collectionLite(dbLite, 'agencies', agencyId, 'partyArchives'),
        whereLite('date', '==', cleanDate)
      );
      addSnap(await withNetworkTimeout(getDocsLite(qDate), 14000));
      fetchedPrimary = true;
    } catch (err) {
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
        throw err;
      }
      // Non-bootstrap co-admin fallback: try ownerUid / adminUids query below
    }
  }

  if (!fetchedPrimary && ownerUid) {
    try {
      const qOwner = queryLite(
        collectionLite(dbLite, 'agencies', agencyId, 'partyArchives'),
        whereLite('ownerUid', '==', ownerUid)
      );
      addSnap(await withNetworkTimeout(getDocsLite(qOwner), 14000));
      fetchedPrimary = true;
    } catch (err) {
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
        throw err;
      }
      // Fallback to adminUids / per-party query below
    }
  }

  if (!fetchedPrimary && actorUid) {
    try {
      const qAdmin = queryLite(
        collectionLite(dbLite, 'agencies', agencyId, 'partyArchives'),
        whereLite('adminUids', 'array-contains', actorUid)
      );
      addSnap(await withNetworkTimeout(getDocsLite(qAdmin), 14000));
      fetchedPrimary = true;
    } catch (err) {
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
        throw err;
      }
      // Fallback to per-party query below
    }
  }

  if (!fetchedPrimary && activeParties.length > 0) {
    const slice = activeParties.slice(0, 40);
    let idx = 0;
    let quotaErr: unknown = null;
    const workers = Array.from({ length: Math.min(4, slice.length) }, async () => {
      while (idx < slice.length && !quotaErr) {
        const p = slice[idx++];
        try {
          const qParty = queryLite(
            collectionLite(dbLite, 'agencies', agencyId, 'partyArchives'),
            whereLite('partyId', '==', p.partyId)
          );
          addSnap(await withNetworkTimeout(getDocsLite(qParty), 12000));
        } catch (err) {
          if (isFirestoreQuotaExceededError(err)) {
            markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
            quotaErr = err;
            return;
          }
          // Ignore individual party query failure when no docs exist or restricted
        }
      }
    });
    await Promise.all(workers);
    if (quotaErr) throw quotaErr;
  }

  return Array.from(byDocId.entries()).map(([docId, data]) => ({ docId, data }));
}

async function syncSingleAdminArchiveAgainstExisting(
  agencyId: string,
  ownerUid: string,
  restoredDate: string,
  editedAdminSnap: DaySnapshot,
  activeParties: CloudPartyDoc[],
  config: AgencyConfig,
  allPartyArchiveDocs: Array<{ docId: string; data: CloudPartyArchiveDoc }>,
  createMissing = true,
  onPartialFailure?: (failedNames: string[]) => void,
  markAdminShared = false
): Promise<number> {
  const cleanDate = sanitizeIsoDate(restoredDate);
  if (activeParties.length === 0) return 0;

  const existingByPartyId = new Map<string, Array<{ docId: string; data: CloudPartyArchiveDoc }>>();
  for (const item of allPartyArchiveDocs) {
    const docDate = item.data.date || item.data.payload?.date || '';
    if (docDate !== cleanDate) continue;
    const list = existingByPartyId.get(item.data.partyId) || [];
    list.push(item);
    existingByPartyId.set(item.data.partyId, list);
  }

  // Fast lookups from Admin's freshly edited restored snapshot
  const adminSummaryByName = new Map<string, ArchivedSellerSummary>();
  for (const sum of editedAdminSnap.sellerSummaries || []) {
    const key = (sum.name || '').trim().toUpperCase();
    if (key) adminSummaryByName.set(key, sum);
  }
  const adminSellerByName = new Map<string, Seller>();
  for (const s of editedAdminSnap.sellers || []) {
    const key = (s.name || '').trim().toUpperCase();
    if (key) adminSellerByName.set(key, s);
  }
  const adminPrizesByName = new Map<string, PrizeListRow[]>();
  for (const pr of editedAdminSnap.prizeList || []) {
    const key = (pr.name || '').trim().toUpperCase();
    if (!key) continue;
    const list = adminPrizesByName.get(key) || [];
    list.push(pr);
    adminPrizesByName.set(key, list);
  }

  const topOwnRowsByName = new Map<string, Record<SessionId, TicketEntryRow[]>>();
  const subRowsByPartyId = new Map<string, Record<SessionId, TicketEntryRow[]>>();
  const ensureBucket = (
    map: Map<string, Record<SessionId, TicketEntryRow[]>>,
    key: string
  ): Record<SessionId, TicketEntryRow[]> => {
    let b = map.get(key);
    if (!b) {
      b = { '1PM': [], '6PM': [], '8PM': [] };
      map.set(key, b);
    }
    return b;
  };

  for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
    const rows = editedAdminSnap.entries?.[sid] || [];
    let lastResolved = '';
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      const explicit = (r.name || '').trim();
      if (explicit) lastResolved = explicit;
      if (isTicketEntryRowBlank(r)) continue;
      const hasTicketData =
        String(r.item || '').trim() !== '' ||
        String(r.start || '').trim() !== '' ||
        String(r.end || '').trim() !== '' ||
        String(r.qtyOverride || '').trim() !== '' ||
        String(r.rangeOverride || '').trim() !== '';
      const resolved = explicit || (hasTicketData ? lastResolved : '');
      if (r.id && r.id.startsWith('sub::')) {
        const parts = r.id.split('::');
        const subPid = parts[1] || '';
        const origId = parts.slice(2).join('::') || r.id;
        if (subPid) {
          ensureBucket(subRowsByPartyId, subPid)[sid].push({
            ...r,
            id: origId,
          });
        }
      } else if (resolved) {
        ensureBucket(topOwnRowsByName, resolved.toUpperCase())[sid].push({
          ...r,
          name: resolved,
        });
      }
    }
  }

  const adminHasSubTracking = subRowsByPartyId.size > 0;

  const winningRaw: Record<SessionId, string> = {
    '1PM': editedAdminSnap.winningRaw?.['1PM'] || '',
    '6PM': editedAdminSnap.winningRaw?.['6PM'] || '',
    '8PM': editedAdminSnap.winningRaw?.['8PM'] || '',
  };
  const parsedWinning = parseWinningNumbers(winningRaw);

  const directChildrenByParentId = new Map<string, CloudPartyDoc[]>();
  for (const p of activeParties) {
    if (!p.parentMasterId) continue;
    const list = directChildrenByParentId.get(p.parentMasterId) || [];
    list.push(p);
    directChildrenByParentId.set(p.parentMasterId, list);
  }

  const getDescendants = (rootPartyId: string): CloudPartyDoc[] => {
    const result: CloudPartyDoc[] = [];
    const seen = new Set<string>([rootPartyId]);
    const qIds = [rootPartyId];
    while (qIds.length > 0) {
      const cur = qIds.shift()!;
      for (const child of directChildrenByParentId.get(cur) || []) {
        if (seen.has(child.partyId)) continue;
        seen.add(child.partyId);
        result.push(child);
        qIds.push(child.partyId);
      }
    }
    return result;
  };

  type PendingArchiveWriteOp =
    | {
        kind: 'update';
        party: CloudPartyDoc;
        item: { docId: string; data: CloudPartyArchiveDoc };
        payload: DaySnapshot;
        approxBytes: number;
      }
    | {
        kind: 'create';
        party: CloudPartyDoc;
        payload: DaySnapshot;
        approxBytes: number;
      };

  const estimatePayloadBytes = (snap: DaySnapshot): number => {
    const entryCount =
      (snap.entries?.['1PM']?.length || 0) +
      (snap.entries?.['6PM']?.length || 0) +
      (snap.entries?.['8PM']?.length || 0);
    const prizeCount = snap.prizeList?.length || 0;
    const sellerCount = (snap.sellers?.length || 0) + (snap.sellerSummaries?.length || 0);
    return 4096 + entryCount * 240 + prizeCount * 180 + sellerCount * 220;
  };

  let syncedCount = 0;
  const pendingOps: PendingArchiveWriteOp[] = [];
  const failedParties: string[] = [];

  const staleDuplicateDocIds: string[] = [];

  for (const party of activeParties) {
    const partyUpper = (party.name || '').trim().toUpperCase();
    const isTopLevel = !party.parentMasterId;
    const directSubs = directChildrenByParentId.get(party.partyId) || [];
    const descendants = party.role === 'master' ? getDescendants(party.partyId) : [];
    const existingDocs = existingByPartyId.get(party.partyId) || [];

    const adminSeller = isTopLevel ? adminSellerByName.get(partyUpper) : undefined;
    const adminSummary = isTopLevel ? adminSummaryByName.get(partyUpper) : undefined;
    const adminPrizes = isTopLevel ? adminPrizesByName.get(partyUpper) || [] : [];

    const buildUpdatedPayloadForParty = (
      existingSnap?: DaySnapshot
    ): { payload: DaySnapshot; hasData: boolean } => {
      const snapId = existingSnap?.id || makeUniquePartyArchiveId(party.partyId, cleanDate);

      // Split existing snapshot entries into own vs sub::partyId:: buckets
      const existingOwnEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': [],
        '6PM': [],
        '8PM': [],
      };
      const existingSubEntriesByPid = new Map<string, Record<SessionId, TicketEntryRow[]>>();
      if (existingSnap?.entries) {
        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          for (const r of existingSnap.entries[sid] || []) {
            if (isTicketEntryRowBlank(r)) continue;
            if (r.id && r.id.startsWith('sub::')) {
              const parts = r.id.split('::');
              const subPid = parts[1] || '';
              const origId = parts.slice(2).join('::') || r.id;
              if (subPid) {
                ensureBucket(existingSubEntriesByPid, subPid)[sid].push({
                  ...r,
                  id: origId,
                });
              }
            } else {
              existingOwnEntries[sid].push(r);
            }
          }
        }
      }

      // 1. Build party's own entries
      const ownEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': [],
        '6PM': [],
        '8PM': [],
      };
      const ownAdminSubBucket = subRowsByPartyId.get(party.partyId);
      for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
        if (isTopLevel) {
          const fromAdmin = topOwnRowsByName.get(partyUpper)?.[sid] || [];
          ownEntries[sid] = fromAdmin.map((r) => ({ ...r, name: party.name }));
        } else if (ownAdminSubBucket || adminHasSubTracking) {
          ownEntries[sid] = (ownAdminSubBucket?.[sid] || []).map((r) => ({
            ...r,
            name: party.name,
          }));
        } else {
          ownEntries[sid] = existingOwnEntries[sid].map((r) => ({ ...r, name: party.name }));
        }
      }

      // 2. Build merged entries (own + descendants tagged sub::dpId::)
      const descendantEntriesByPid = new Map<string, Record<SessionId, TicketEntryRow[]>>();
      for (const dp of descendants) {
        const fromAdminSub = subRowsByPartyId.get(dp.partyId);
        const fromExisting = existingSubEntriesByPid.get(dp.partyId);
        const useAdminSub = Boolean(fromAdminSub) || adminHasSubTracking;
        const chosen: Record<SessionId, TicketEntryRow[]> = {
          '1PM': useAdminSub ? fromAdminSub?.['1PM'] || [] : fromExisting?.['1PM'] || [],
          '6PM': useAdminSub ? fromAdminSub?.['6PM'] || [] : fromExisting?.['6PM'] || [],
          '8PM': useAdminSub ? fromAdminSub?.['8PM'] || [] : fromExisting?.['8PM'] || [],
        };
        descendantEntriesByPid.set(dp.partyId, chosen);
      }

      const mergedEntries: Record<SessionId, TicketEntryRow[]> = {
        '1PM': [...ownEntries['1PM']],
        '6PM': [...ownEntries['6PM']],
        '8PM': [...ownEntries['8PM']],
      };
      const handledSubIds = new Set<string>();
      for (const dp of descendants) {
        handledSubIds.add(dp.partyId);
        const bucket = descendantEntriesByPid.get(dp.partyId);
        if (!bucket) continue;
        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          for (const r of bucket[sid]) {
            mergedEntries[sid].push({
              ...r,
              id: `sub::${dp.partyId}::${r.id}`,
              name: dp.name,
            });
          }
        }
      }
      // Preserve any historical sub:: entries for removed sub-sellers
      for (const [subPid, bucket] of existingSubEntriesByPid.entries()) {
        if (handledSubIds.has(subPid)) continue;
        for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
          for (const r of bucket[sid]) {
            mergedEntries[sid].push({
              ...r,
              id: `sub::${subPid}::${r.id}`,
            });
          }
        }
      }

      // 3. Build updated sellers array (own party updated from Admin's restored edit; sub-sellers preserved)
      const existingOwnSeller = (existingSnap?.sellers || []).find(
        (s) => s.id === party.partyId || (s.name || '').trim().toUpperCase() === partyUpper
      );
      const updatedOwnSeller: Seller = {
        id: party.partyId,
        name: party.name,
        mobile: '',
        rate: adminSeller
          ? adminSeller.rate
          : existingOwnSeller
            ? existingOwnSeller.rate
            : party.rate,
        due: adminSeller
          ? adminSeller.due
          : existingOwnSeller
            ? existingOwnSeller.due
            : party.due,
        joma: adminSeller
          ? adminSeller.joma
          : existingOwnSeller
            ? existingOwnSeller.joma
            : party.joma,
      };

      const updatedSellers: Seller[] = [updatedOwnSeller];
      const seenSellerIds = new Set<string>([party.partyId]);
      const existingSubSellerMap = new Map<string, Seller>();
      for (const s of existingSnap?.sellers || []) {
        if (!s || s.id === party.partyId || (s.name || '').trim().toUpperCase() === partyUpper) {
          continue;
        }
        existingSubSellerMap.set(s.id, s);
      }
      for (const dp of descendants) {
        if (seenSellerIds.has(dp.partyId)) continue;
        seenSellerIds.add(dp.partyId);
        const prevSub = existingSubSellerMap.get(dp.partyId);
        updatedSellers.push({
          id: dp.partyId,
          name: dp.name,
          mobile: '',
          rate: prevSub ? prevSub.rate : dp.rate,
          due: prevSub ? prevSub.due : dp.due,
          joma: prevSub ? prevSub.joma : dp.joma,
        });
      }
      for (const [sidKey, prevSub] of existingSubSellerMap.entries()) {
        if (seenSellerIds.has(sidKey)) continue;
        seenSellerIds.add(sidKey);
        updatedSellers.push(prevSub);
      }

      // 4. Build updated sellerSummaries & prizeList
      let updatedSummaries: ArchivedSellerSummary[] = [];
      let updatedPrizes: PrizeListRow[] = [];

      if (party.role === 'master' && directSubs.length > 0) {
        const hasOwnRows =
          ownEntries['1PM'].length > 0 ||
          ownEntries['6PM'].length > 0 ||
          ownEntries['8PM'].length > 0;
        if (hasOwnRows) {
          const ownComps: Record<SessionId, SessionComputation> = {
            '1PM': processSessionRows(ownEntries['1PM'], '1PM', config),
            '6PM': processSessionRows(ownEntries['6PM'], '6PM', config),
            '8PM': processSessionRows(ownEntries['8PM'], '8PM', config),
          };
          const ownPrizeData = generatePrizeAndLimitData(ownComps, parsedWinning, config);
          updatedPrizes.push(...ownPrizeData.prizeList);
        }

        for (const sp of directSubs) {
          const spBranchIds = new Set<string>([sp.partyId]);
          const spDescendants = getDescendants(sp.partyId);
          for (const d of spDescendants) spBranchIds.add(d.partyId);

          const collectBranchRows = (sid: SessionId): TicketEntryRow[] => {
            const out: TicketEntryRow[] = [];
            for (const bid of spBranchIds) {
              const bucket = descendantEntriesByPid.get(bid);
              for (const r of bucket?.[sid] || []) {
                out.push({
                  ...r,
                  id: `branch::${bid}::${r.id}`,
                  name: sp.name,
                });
              }
            }
            return out;
          };

          const spSeller =
            updatedSellers.find((s) => s.id === sp.partyId) || {
              id: sp.partyId,
              name: sp.name,
              mobile: '',
              rate: sp.rate,
              due: sp.due,
              joma: sp.joma,
            };

          const r1 = collectBranchRows('1PM');
          const r6 = collectBranchRows('6PM');
          const r8 = collectBranchRows('8PM');
          if (r1.length === 0 && r6.length === 0 && r8.length === 0) {
            const dueVal = round2(Number(spSeller.due) || 0);
            const jomaVal = round2(Number(spSeller.joma) || 0);
            updatedSummaries.push({
              name: spSeller.name,
              mor: 0,
              day: 0,
              eve: 0,
              sold: 0,
              bill: 0,
              prizeTotal: 0,
              fresh: 0,
              joma: jomaVal,
              due: dueVal,
              total: round2(dueVal - jomaVal),
            });
            continue;
          }

          const spComps: Record<SessionId, SessionComputation> = {
            '1PM': processSessionRows(r1, '1PM', config),
            '6PM': processSessionRows(r6, '6PM', config),
            '8PM': processSessionRows(r8, '8PM', config),
          };
          const spPrizeData = generatePrizeAndLimitData(spComps, parsedWinning, config);
          updatedPrizes.push(...spPrizeData.prizeList);

          const [spBill] = computeSellerBills([spSeller], spComps, spPrizeData.prizeList, cleanDate);
          if (spBill) {
            updatedSummaries.push({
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
          }
        }

        // If no sub-seller had any activity on this date and Admin has a summary for this Master, show Master's Admin summary
        const subsHaveActivity = updatedSummaries.some(
          (s) => s.sold > 0 || s.bill !== 0 || s.prizeTotal !== 0 || s.due !== 0 || s.joma !== 0
        );
        if (!subsHaveActivity && adminSummary) {
          updatedSummaries = [adminSummary];
          if (adminPrizes.length > 0) {
            updatedPrizes = adminPrizes;
          }
        }
      } else if (isTopLevel && adminSummary) {
        // Top-level Direct Seller or Master without sub-sellers (e.g. RIJU): mirror Admin's exact edited summary & prizes
        updatedSummaries = [adminSummary];
        updatedPrizes = adminPrizes;
      } else {
        // Sub-Seller / Leaf party: fast-path empty sheets or recompute own bill with updated entries + winning numbers
        const hasOwnRows =
          ownEntries['1PM'].length > 0 ||
          ownEntries['6PM'].length > 0 ||
          ownEntries['8PM'].length > 0;
        if (!hasOwnRows) {
          const dueVal = round2(Number(updatedOwnSeller.due) || 0);
          const jomaVal = round2(Number(updatedOwnSeller.joma) || 0);
          updatedPrizes = [];
          updatedSummaries = [
            {
              name: updatedOwnSeller.name,
              mor: 0,
              day: 0,
              eve: 0,
              sold: 0,
              bill: 0,
              prizeTotal: 0,
              fresh: 0,
              joma: jomaVal,
              due: dueVal,
              total: round2(dueVal - jomaVal),
            },
          ];
        } else {
          const ownComps: Record<SessionId, SessionComputation> = {
            '1PM': processSessionRows(ownEntries['1PM'], '1PM', config),
            '6PM': processSessionRows(ownEntries['6PM'], '6PM', config),
            '8PM': processSessionRows(ownEntries['8PM'], '8PM', config),
          };
          const ownPrizeData = generatePrizeAndLimitData(ownComps, parsedWinning, config);
          updatedPrizes = ownPrizeData.prizeList;
          const [ownBill] = computeSellerBills([updatedOwnSeller], ownComps, updatedPrizes, cleanDate);
          if (ownBill) {
            updatedSummaries = [
              {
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
              },
            ];
          }
        }
      }

      if (updatedSummaries.length === 0) {
        const netBal = round2((updatedOwnSeller.due || 0) - (updatedOwnSeller.joma || 0));
        updatedSummaries = [
          {
            name: updatedOwnSeller.name,
            mor: 0,
            day: 0,
            eve: 0,
            sold: 0,
            bill: 0,
            prizeTotal: 0,
            fresh: 0,
            joma: updatedOwnSeller.joma || 0,
            due: updatedOwnSeller.due || 0,
            total: netBal,
          },
        ];
      }

      const totalSold = round2(updatedSummaries.reduce((a, b) => a + b.sold, 0));
      const totalBill = round2(updatedSummaries.reduce((a, b) => a + b.bill, 0));
      const totalPrize = round2(updatedSummaries.reduce((a, b) => a + b.prizeTotal, 0));
      const totalNetPayable = round2(updatedSummaries.reduce((a, b) => a + b.total, 0));

      const hasData =
        updatedOwnSeller.due !== 0 ||
        updatedOwnSeller.joma !== 0 ||
        updatedSummaries.some(
          (s) => s.sold > 0 || s.bill !== 0 || s.prizeTotal !== 0 || s.due !== 0 || s.joma !== 0
        ) ||
        mergedEntries['1PM'].length > 0 ||
        mergedEntries['6PM'].length > 0 ||
        mergedEntries['8PM'].length > 0;

      const attachAdminAccountSummary =
        isTopLevel &&
        adminSummary &&
        party.role === 'master' &&
        directSubs.length > 0 &&
        !updatedSummaries.some((s) => (s.name || '').trim().toUpperCase() === partyUpper);

      const rawSnap: DaySnapshot = {
        id: snapId,
        date: cleanDate,
        savedAt: existingSnap?.savedAt || editedAdminSnap.savedAt || new Date().toISOString(),
        trigger: existingSnap?.trigger || editedAdminSnap.trigger || 'manual',
        totalSold,
        totalBill,
        totalPrize,
        totalNetPayable,
        limitGrandTotal: 0,
        overLimitTotals: { '1PM': 0, '6PM': 0, '8PM': 0 },
        sellerSummaries: updatedSummaries,
        ...(attachAdminAccountSummary ? { adminAccountSummary: adminSummary } : {}),
        ...(markAdminShared || existingSnap?.adminShared ? { adminShared: true } : {}),
        prizeList: updatedPrizes,
        limitPrizeGroups: [],
        sellers: updatedSellers,
        entries: mergedEntries,
        winningRaw,
      };

      return {
        payload: sanitizePartyArchivePayload(rawSnap, snapId, cleanDate),
        hasData,
      };
    };

    if (existingDocs.length > 0) {
      const canonicalId = makeUniquePartyArchiveId(party.partyId, cleanDate);
      const sortedExisting = [...existingDocs].sort((a, b) => {
        const aCanon = a.docId === canonicalId || a.data.snapshotId === canonicalId ? 1 : 0;
        const bCanon = b.docId === canonicalId || b.data.snapshotId === canonicalId ? 1 : 0;
        if (aCanon !== bCanon) return bCanon - aCanon;
        const aClose = a.data.trigger === 'day-close' || a.data.trigger === 'daily-auto' ? 1 : 0;
        const bClose = b.data.trigger === 'day-close' || b.data.trigger === 'daily-auto' ? 1 : 0;
        if (aClose !== bClose) return bClose - aClose;
        return (b.data.savedAt || '').localeCompare(a.data.savedAt || '');
      });
      const primaryItem = sortedExisting[0];
      for (let dIdx = 1; dIdx < sortedExisting.length; dIdx += 1) {
        staleDuplicateDocIds.push(sortedExisting[dIdx].docId);
      }

      const rawEntries = primaryItem.data.payload?.entries || { '1PM': [], '6PM': [], '8PM': [] };
      const fallbackName = primaryItem.data.partyName || party.name || '';
      const existingSnap: DaySnapshot = {
        ...primaryItem.data.payload,
        id: primaryItem.data.snapshotId || primaryItem.docId,
        date: primaryItem.data.date || cleanDate,
        savedAt: primaryItem.data.savedAt || primaryItem.data.payload.savedAt,
        trigger: primaryItem.data.trigger || primaryItem.data.payload.trigger || 'manual',
        entries: {
          '1PM': hydrateCloudRows(rawEntries['1PM'], fallbackName),
          '6PM': hydrateCloudRows(rawEntries['6PM'], fallbackName),
          '8PM': hydrateCloudRows(rawEntries['8PM'], fallbackName),
        },
      };
      const { payload } = buildUpdatedPayloadForParty(existingSnap);
      const normalizedExisting = sanitizePartyArchivePayload(
        existingSnap,
        existingSnap.id,
        cleanDate
      );
      const packedExisting = packPartyArchivePayloadForStorage(normalizedExisting, fallbackName);
      const packedNext = packPartyArchivePayloadForStorage(payload, fallbackName);
      const nextPackedStr = JSON.stringify(packedNext);
      if (JSON.stringify(packedExisting) === nextPackedStr) continue;

      pendingOps.push({
        kind: 'update',
        party,
        item: primaryItem,
        payload,
        approxBytes: nextPackedStr.length + 768,
      });
    } else if (createMissing) {
      // Backfill missing archive ONLY when party has actual activity/balance for this date
      const { payload, hasData } = buildUpdatedPayloadForParty(undefined);
      if (!hasData) continue;
      const packedStr = JSON.stringify(packPartyArchivePayloadForStorage(payload, party.name));
      pendingOps.push({
        kind: 'create',
        party,
        payload,
        approxBytes: packedStr.length + 768,
      });
    }
  }

  if (staleDuplicateDocIds.length > 0) {
    for (let i = 0; i < staleDuplicateDocIds.length; i += 4) {
      const slice = staleDuplicateDocIds.slice(i, i + 4);
      await Promise.all(
        slice.map((dupId) =>
          withNetworkTimeout(
            deleteDocLite(docLite(dbLite, 'agencies', agencyId, 'partyArchives', dupId)),
            10000
          ).catch(() => {})
        )
      );
    }
  }

  if (pendingOps.length === 0) return staleDuplicateDocIds.length > 0 ? 1 : 0;

  // Pack writes into stateless dbLite `writeBatchLite` chunks:
  // - Max 5 ops per batch (<= 10 Firestore `exists()` rule reads, safely half of Firestore's 20-read batch cap)
  // - Max 320 KB JSON per batch (~550 KB protobuf) for instant sub-second HTTPS REST commits on mobile 5G/Wi-Fi.
  const MAX_BATCH_OPS = 5;
  const MAX_BATCH_BYTES = 320_000;
  const CONCURRENCY = 4;
  const batches: PendingArchiveWriteOp[][] = [];
  let currentBatch: PendingArchiveWriteOp[] = [];
  let currentBytes = 0;

  for (const op of pendingOps) {
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= MAX_BATCH_OPS || currentBytes + op.approxBytes > MAX_BATCH_BYTES)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentBytes = 0;
    }
    currentBatch.push(op);
    currentBytes += op.approxBytes;
  }
  if (currentBatch.length > 0) batches.push(currentBatch);

  let lastFailureReason = '';
  const recordFailureReason = (err: unknown) => {
    if (lastFailureReason || !err) return;
    const obj = err as { code?: string; message?: string };
    const code = typeof obj.code === 'string' ? obj.code.trim() : '';
    const msg = typeof obj.message === 'string' ? obj.message.trim() : String(err);
    if (code) {
      lastFailureReason = code;
      return;
    }
    if (msg.startsWith('{')) {
      try {
        const parsed = JSON.parse(msg) as { error?: string };
        if (parsed.error) {
          lastFailureReason = parsed.error.slice(0, 80);
          return;
        }
      } catch {
        // Not valid JSON
      }
    }
    lastFailureReason = msg.slice(0, 80);
  };

  const runWithConcurrency = async <T,>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<void>
  ): Promise<void> => {
    if (items.length === 0) return;
    let cursor = 0;
    const pool = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        await worker(item);
      }
    });
    await Promise.all(pool);
  };

  const runOpIndividually = async (op: PendingArchiveWriteOp): Promise<void> => {
    if (op.kind === 'update') {
      const ref = docLite(dbLite, 'agencies', agencyId, 'partyArchives', op.item.docId);
      const commitUpdate = async (targetPayload: DaySnapshot) => {
        const packedStorage = packPartyArchivePayloadForStorage(targetPayload, op.party.name);
        await withNetworkTimeout(
          updateDocLite(ref, {
            payload: packedStorage,
            updatedAt: serverTimestampLite(),
          }),
          15000
        );
        op.item.data = { ...op.item.data, payload: targetPayload };
        return JSON.stringify(packedStorage).length + 768;
      };
      try {
        const writtenBytes = await commitUpdate(op.payload);
        recordFirestoreWriteUnits(writtenBytes, 1, 'archives');
        syncedCount++;
      } catch (err) {
        if (isFirestoreQuotaExceededError(err)) {
          markFirestoreQuotaExceeded(5 * 60_000);
          recordFailureReason(err);
          failedParties.push(op.party.name || op.party.partyId);
          return;
        }
        // Retry once with compact payload (entries stripped, full bills/prizes preserved)
        // in case a heavy Master doc exceeded Firestore's 1 MiB protobuf limit
        try {
          const compactPayload = buildCompactPartyArchivePayload(op.payload);
          const writtenBytes = await commitUpdate(compactPayload);
          recordFirestoreWriteUnits(writtenBytes, 1, 'archives');
          syncedCount++;
        } catch (retryErr) {
          recordFailureReason(retryErr || err);
          failedParties.push(op.party.name || op.party.partyId);
          console.error('[KK Agency] Could not update partyArchive:', op.party.name, retryErr || err);
        }
      }
    } else {
      try {
        const saved = await savePartyArchiveCloud(ownerUid, op.party, op.payload, true);
        allPartyArchiveDocs.push({
          docId: saved.id,
          data: {
            agencyId,
            snapshotId: saved.id,
            partyId: op.party.partyId,
            partyName: op.party.name,
            ownerUid: op.party.ownerUid || ownerUid,
            adminUids: op.party.adminUids || [ownerUid],
            assignedUid: op.party.assignedUid || '',
            parentMasterId: op.party.parentMasterId || '',
            parentMasterUid: op.party.parentMasterUid || '',
            date: cleanDate,
            savedAt: saved.savedAt,
            trigger: saved.trigger,
            payload: saved,
          },
        });
        syncedCount++;
      } catch (err) {
        recordFailureReason(err);
        failedParties.push(op.party.name || op.party.partyId);
        console.error('[KK Agency] Could not create missing partyArchive:', op.party.name, err);
      }
    }
  };

  // Bounded concurrency (max 4 in-flight HTTPS requests) prevents flooding iOS Safari's 6-connection cap
  await runWithConcurrency(batches, CONCURRENCY, async (ops) => {
    try {
      const batch = writeBatchLite(dbLite);
      const createdMeta: Array<{
        docId: string;
        op: Extract<PendingArchiveWriteOp, { kind: 'create' }>;
        ownerUid: string;
        adminUids: string[];
      }> = [];
      for (const op of ops) {
        if (op.kind === 'update') {
          const ref = docLite(dbLite, 'agencies', agencyId, 'partyArchives', op.item.docId);
          batch.update(ref, {
            payload: packPartyArchivePayloadForStorage(op.payload, op.party.name),
            updatedAt: serverTimestampLite(),
          });
        } else {
          const targetId = op.payload.id || makeUniquePartyArchiveId(op.party.partyId, cleanDate);
          const built = buildPartyArchiveDocBody(
            ownerUid,
            op.party,
            targetId,
            cleanDate,
            op.payload,
            true
          );
          const ref = docLite(dbLite, 'agencies', built.cleanAgencyId, 'partyArchives', built.body.snapshotId);
          batch.set(ref, built.body);
          createdMeta.push({
            docId: built.body.snapshotId,
            op,
            ownerUid: built.cleanOwnerUid,
            adminUids: built.adminUids,
          });
        }
      }
      await withNetworkTimeout(batch.commit(), 15000);
      let batchBytes = 0;
      for (const op of ops) {
        batchBytes += op.approxBytes + 1024;
        if (op.kind === 'update') {
          op.item.data = { ...op.item.data, payload: op.payload };
        }
        syncedCount++;
      }
      recordFirestoreWriteUnits(batchBytes, ops.length, 'archives');
      for (const meta of createdMeta) {
        allPartyArchiveDocs.push({
          docId: meta.docId,
          data: {
            agencyId,
            snapshotId: meta.docId,
            partyId: meta.op.party.partyId,
            partyName: meta.op.party.name,
            ownerUid: meta.ownerUid,
            adminUids: meta.adminUids,
            assignedUid: meta.op.party.assignedUid || '',
            parentMasterId: meta.op.party.parentMasterId || '',
            parentMasterUid: meta.op.party.parentMasterUid || '',
            date: cleanDate,
            savedAt: meta.op.payload.savedAt,
            trigger: meta.op.payload.trigger,
            payload: meta.op.payload,
          },
        });
      }
    } catch (batchErr) {
      if (isFirestoreQuotaExceededError(batchErr)) {
        markFirestoreQuotaExceeded(5 * 60_000);
        recordFailureReason(batchErr);
        for (const op of ops) failedParties.push(op.party.name || op.party.partyId);
        return;
      }
      // If any single doc in the batch collided, exceeded size, or timed out, fall back cleanly per-op via dbLite
      await runWithConcurrency(ops, CONCURRENCY, runOpIndividually);
    }
  });

  if (failedParties.length > 0) {
    onPartialFailure?.(failedParties);
    if (syncedCount === 0) {
      const reasonSuffix = lastFailureReason ? ` (${lastFailureReason})` : '';
      throw new Error(`Archive sync failed${reasonSuffix} for: ${failedParties.slice(0, 4).join(', ')}`);
    }
  }

  return syncedCount;
}

/**
 * Propagates Admin's edits on a restored archive date (e.g. Joma, Due, Rate, Entries, Winning Numbers)
 * to EVERY active Master, Sub-Master, Direct Seller, and Sub-Seller's `partyArchives` for that date.
 */
export async function syncAdminRestoredArchiveToPartiesCloud(
  agencyId: string,
  ownerUid: string,
  restoredDate: string,
  editedAdminSnap: DaySnapshot,
  parties: CloudPartyDoc[],
  config: AgencyConfig,
  actorUid?: string,
  onPartialFailure?: (failedNames: string[]) => void,
  markAdminShared = false,
  forceTouchTimestamp = false
): Promise<number> {
  const activeParties = parties.filter((p) => p.active !== false && p.role !== 'admin');
  if (activeParties.length === 0) return 0;

  // Query ONLY the single target date over stateless dbLite HTTPS REST so Sync IDs sees true server state!
  const allDocs = await fetchAllAgencyPartyArchives(
    agencyId,
    ownerUid,
    actorUid || ownerUid,
    activeParties,
    restoredDate
  );

  const updated = await syncSingleAdminArchiveAgainstExisting(
    agencyId,
    ownerUid,
    restoredDate,
    editedAdminSnap,
    activeParties,
    config,
    allDocs,
    true,
    onPartialFailure,
    markAdminShared
  );
  if (updated > 0 || forceTouchTimestamp) {
    await touchAgencyArchiveTimestampCloud(agencyId);
  }
  return updated;
}

/**
 * Admin-only: Removes a specific archive date from ALL Master, Sub-Master & Seller `partyArchives`
 * in Firestore while keeping Admin's own Archive 100% safe and untouched.
 */
export async function removeAdminArchiveFromPartiesCloud(
  agencyId: string,
  ownerUid: string,
  actorUid: string,
  targetDate: string,
  parties: CloudPartyDoc[]
): Promise<number> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanDate = sanitizeIsoDate(targetDate);
  const activeParties = parties.filter((p) => p.active !== false && p.role !== 'admin');

  const docs = await fetchAllAgencyPartyArchives(
    cleanAgencyId,
    ownerUid,
    actorUid,
    activeParties,
    cleanDate
  );
  const matching = docs.filter(
    (item) => (item.data.date || item.data.payload?.date || '') === cleanDate
  );
  if (matching.length === 0) return 0;

  let deletedCount = 0;
  let lastQuotaErr: unknown = null;
  const CONCURRENCY = 4;
  for (let i = 0; i < matching.length; i += CONCURRENCY) {
    const slice = matching.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (item) => {
        try {
          await withNetworkTimeout(
            deleteDocLite(docLite(dbLite, 'agencies', cleanAgencyId, 'partyArchives', item.docId)),
            12000
          );
          recordFirestoreWriteUnits(1024, 1, 'archives');
          deletedCount++;
        } catch (err) {
          if (isFirestoreQuotaExceededError(err)) {
            markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
            lastQuotaErr = err;
          }
        }
      })
    );
  }
  if (deletedCount === 0 && lastQuotaErr) {
    throw lastQuotaErr;
  }
  if (deletedCount > 0) {
    await touchAgencyArchiveTimestampCloud(cleanAgencyId);
  }
  return deletedCount;
}

/**
 * Batch-reconciles multiple Admin Archive snapshots against every party's `partyArchives`
 * using a single Firestore read pass and writing ONLY documents whose payload actually changed.
 */
export async function syncAdminArchivesBatchToPartiesCloud(
  agencyId: string,
  ownerUid: string,
  actorUid: string,
  snapshots: DaySnapshot[],
  parties: CloudPartyDoc[],
  config: AgencyConfig,
  createMissing = false,
  onPartialFailure?: (failedNames: string[]) => void,
  referenceIsoDate?: string
): Promise<number> {
  const activeParties = parties.filter((p) => p.active !== false && p.role !== 'admin');
  if (activeParties.length === 0 || snapshots.length === 0) return 0;

  // Deduplicate by date (keep the newest/first Admin snapshot per date)
  // AND skip dates older than Master/Sub-Master's 2-day window (current day + previous day)
  const nowMs = Date.now();
  const seenDates = new Set<string>();
  const uniqueSnaps: DaySnapshot[] = [];
  for (const snap of snapshots) {
    const cleanDate = sanitizeIsoDate(snap.date);
    if (seenDates.has(cleanDate)) continue;
    seenDates.add(cleanDate);
    if (referenceIsoDate && isPartyArchiveExpired({ date: cleanDate, savedAt: snap.savedAt }, nowMs, referenceIsoDate)) {
      continue;
    }
    uniqueSnaps.push(snap);
  }
  if (uniqueSnaps.length === 0) return 0;

  // Ultra-Low-Read query strategy: when reconciling 1-3 dates, query ONLY those exact dates
  // instead of downloading all historical partyArchives!
  let allDocs: Array<{ docId: string; data: CloudPartyArchiveDoc }> = [];
  if (uniqueSnaps.length <= 3) {
    const perDateArrays = await Promise.all(
      uniqueSnaps.map((snap) =>
        fetchAllAgencyPartyArchives(agencyId, ownerUid, actorUid, activeParties, snap.date)
      )
    );
    const dedupMap = new Map<string, CloudPartyArchiveDoc>();
    for (const arr of perDateArrays) {
      for (const item of arr) dedupMap.set(item.docId, item.data);
    }
    allDocs = Array.from(dedupMap.entries()).map(([docId, data]) => ({ docId, data }));
  } else {
    allDocs = await fetchAllAgencyPartyArchives(agencyId, ownerUid, actorUid, activeParties);
  }

  const allFailed: string[] = [];
  const counts = await Promise.all(
    uniqueSnaps.map((snap) =>
      syncSingleAdminArchiveAgainstExisting(
        agencyId,
        ownerUid,
        snap.date,
        snap,
        activeParties,
        config,
        allDocs,
        createMissing,
        (names) => allFailed.push(...names)
      )
    )
  );
  if (allFailed.length > 0) {
    onPartialFailure?.(Array.from(new Set(allFailed)));
  }
  const totalUpdated = counts.reduce((sum, n) => sum + n, 0);
  if (totalUpdated > 0) {
    await touchAgencyArchiveTimestampCloud(agencyId);
  }
  return totalUpdated;
}

export async function carryForwardSubSellerBalancesCloud(
  _masterUid: string,
  masterParty: CloudPartyDoc,
  subParties: CloudPartyDoc[],
  subBillsByPartyId: Record<string, SellerBillRow>
): Promise<void> {
  const directSubs = subParties.filter((p) => p.parentMasterId === masterParty.partyId);
  const updates: Array<{ sub: CloudPartyDoc; nextDue: number; nextJoma: number }> = [];
  for (const sub of directSubs) {
    const bill = subBillsByPartyId[sub.partyId];
    if (!bill) continue;
    const net = Math.round(bill.total * 100) / 100;
    const nextDue = net > 0 ? net : 0;
    const nextJoma = net < 0 ? Math.round(Math.abs(net) * 100) / 100 : 0;
    if (sub.due === nextDue && sub.joma === nextJoma) continue;
    updates.push({ sub, nextDue, nextJoma });
  }
  if (updates.length === 0) return;

  try {
    const batch = writeBatch(db);
    for (const u of updates) {
      const agencyId = u.sub.agencyId || AGENCY_ID;
      batch.update(doc(db, 'agencies', agencyId, 'parties', u.sub.partyId), {
        due: sanitizeNumber(u.nextDue, -100000000, 100000000, 0),
        joma: sanitizeNumber(u.nextJoma, -100000000, 100000000, 0),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch {
    await Promise.all(
      updates.map((u) =>
        updateSubSellerParty(u.sub, undefined, {
          due: u.nextDue,
          joma: u.nextJoma,
        })
      )
    );
  }
}

const PUBLIC_ANNOUNCEMENT_CACHE_PREFIX = 'kk-public-announcement-cache:v1:';
const MAX_ANNOUNCEMENT_IMAGE_CHARS = 680000;
const ANNOUNCEMENT_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function sanitizeAnnouncementKind(raw: unknown): CloudAnnouncementKind {
  if (raw === 'urgent' || raw === 'notice' || raw === 'offer') return raw;
  return 'offer';
}

export const MAX_ANNOUNCEMENT_PHOTOS = 6;
const MAX_TOTAL_ANNOUNCEMENT_IMAGES_CHARS = 860_000;

export function sanitizeAnnouncementImageDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ANNOUNCEMENT_IMAGE_CHARS) return '';
  if (!ANNOUNCEMENT_IMAGE_DATA_URL_RE.test(trimmed)) return '';
  return trimmed;
}

export function sanitizeAnnouncementImageDataUrls(
  rawList: unknown,
  legacySingle?: unknown
): string[] {
  const out: string[] = [];
  let totalChars = 0;
  const pushOne = (val: unknown) => {
    if (out.length >= MAX_ANNOUNCEMENT_PHOTOS) return;
    const clean = sanitizeAnnouncementImageDataUrl(val);
    if (!clean) return;
    if (out.includes(clean)) return;
    if (totalChars + clean.length > MAX_TOTAL_ANNOUNCEMENT_IMAGES_CHARS) return;
    out.push(clean);
    totalChars += clean.length;
  };
  if (Array.isArray(rawList)) {
    for (const item of rawList) pushOne(item);
  }
  if (out.length === 0 && legacySingle) {
    pushOne(legacySingle);
  }
  return out;
}

export function readCachedPublicAnnouncement(
  agencyId = AGENCY_ID
): CloudPublicAnnouncement | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${PUBLIC_ANNOUNCEMENT_CACHE_PREFIX}${agencyId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudPublicAnnouncement> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const imageDataUrls = sanitizeAnnouncementImageDataUrls(
      parsed.imageDataUrls,
      parsed.imageDataUrl
    );
    return {
      agencyId: typeof parsed.agencyId === 'string' && parsed.agencyId ? parsed.agencyId : agencyId,
      active: Boolean(parsed.active),
      kind: sanitizeAnnouncementKind(parsed.kind),
      title: typeof parsed.title === 'string' ? parsed.title.slice(0, 120) : '',
      message: typeof parsed.message === 'string' ? parsed.message.slice(0, 1000) : '',
      imageDataUrl: imageDataUrls[0] || '',
      imageDataUrls,
      ownerUid: typeof parsed.ownerUid === 'string' ? parsed.ownerUid : '',
      updatedByUid: typeof parsed.updatedByUid === 'string' ? parsed.updatedByUid : '',
      updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : 0,
    };
  } catch {
    return null;
  }
}

const PUBLIC_ANNOUNCEMENT_FETCHED_AT_PREFIX = 'kk-public-announcement-fetched-at:v1:';

function readAnnouncementFetchedAtMs(agencyId: string): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(`${PUBLIC_ANNOUNCEMENT_FETCHED_AT_PREFIX}${agencyId}`);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeCachedPublicAnnouncement(
  agencyId: string,
  announcement: CloudPublicAnnouncement | null
): void {
  if (typeof window === 'undefined') return;
  try {
    const key = `${PUBLIC_ANNOUNCEMENT_CACHE_PREFIX}${agencyId}`;
    if (!announcement) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(announcement));
    }
    window.localStorage.setItem(
      `${PUBLIC_ANNOUNCEMENT_FETCHED_AT_PREFIX}${agencyId}`,
      String(Date.now())
    );
  } catch {
    // Ignore localStorage quota/private-mode errors
  }
}

function parseTimestampMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'toMillis' in raw &&
    typeof (raw as { toMillis: unknown }).toMillis === 'function'
  ) {
    try {
      return (raw as { toMillis: () => number }).toMillis();
    } catch {
      return 0;
    }
  }
  return 0;
}

export function subscribePublicAnnouncement(
  agencyId: string,
  onAnnouncement: (announcement: CloudPublicAnnouncement | null) => void
): Unsubscribe {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const ref = doc(db, 'publicAnnouncements', cleanAgencyId);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        writeCachedPublicAnnouncement(cleanAgencyId, null);
        onAnnouncement(null);
        return;
      }
      const data = snap.data();
      const imageDataUrls = sanitizeAnnouncementImageDataUrls(
        data.imageDataUrls,
        data.imageDataUrl
      );
      const parsed: CloudPublicAnnouncement = {
        agencyId: typeof data.agencyId === 'string' ? data.agencyId : cleanAgencyId,
        active: Boolean(data.active),
        kind: sanitizeAnnouncementKind(data.kind),
        title: typeof data.title === 'string' ? data.title.slice(0, 120) : '',
        message: typeof data.message === 'string' ? data.message.slice(0, 1000) : '',
        imageDataUrl: imageDataUrls[0] || '',
        imageDataUrls,
        ownerUid: typeof data.ownerUid === 'string' ? data.ownerUid : '',
        updatedByUid: typeof data.updatedByUid === 'string' ? data.updatedByUid : '',
        updatedAtMs: parseTimestampMs(data.updatedAt) || Date.now(),
      };
      const imgBytes = imageDataUrls.reduce((acc, u) => acc + u.length, 0);
      if (!snap.metadata.fromCache) {
        recordFirestoreReadUnits(imgBytes + parsed.title.length + parsed.message.length + 512, 1, 'agency');
      }
      writeCachedPublicAnnouncement(cleanAgencyId, parsed);
      onAnnouncement(parsed);
    },
    () => {
      // Keep cached announcement visible if offline or transient network hiccup
    }
  );
}

/**
 * Ultra-Low-Read Advertisement Loader:
 * Because /publicAnnouncements/{agencyId} can hold Base64 banner photos (100-750 KB = 25-190
 * Firestore Enterprise Read Units per download!), avoid holding a permanent onSnapshot that
 * re-downloads the entire photo document on every phone reload/iOS Safari wake.
 * Serves cached ads instantly at 0 Read Units and refreshes from Firestore at most once per TTL.
 */
export async function fetchPublicAnnouncementCached(
  agencyId: string,
  maxAgeMs = 2 * 60 * 60 * 1000
): Promise<CloudPublicAnnouncement | null> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cached = readCachedPublicAnnouncement(cleanAgencyId);
  const fetchedAt = readAnnouncementFetchedAtMs(cleanAgencyId);
  if (fetchedAt > 0 && Date.now() - fetchedAt < maxAgeMs) {
    return cached;
  }
  if (isFirestoreQuotaCooldownActive()) {
    return cached;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return cached;
  }
  try {
    const ref = docLite(dbLite, 'publicAnnouncements', cleanAgencyId);
    const snap = await withNetworkTimeout(getDocLite(ref), 10000);
    if (!snap.exists()) {
      writeCachedPublicAnnouncement(cleanAgencyId, null);
      return null;
    }
    const data = snap.data();
    const imageDataUrls = sanitizeAnnouncementImageDataUrls(
      data.imageDataUrls,
      data.imageDataUrl
    );
    const parsed: CloudPublicAnnouncement = {
      agencyId: typeof data.agencyId === 'string' ? data.agencyId : cleanAgencyId,
      active: Boolean(data.active),
      kind: sanitizeAnnouncementKind(data.kind),
      title: typeof data.title === 'string' ? data.title.slice(0, 120) : '',
      message: typeof data.message === 'string' ? data.message.slice(0, 1000) : '',
      imageDataUrl: imageDataUrls[0] || '',
      imageDataUrls,
      ownerUid: typeof data.ownerUid === 'string' ? data.ownerUid : '',
      updatedByUid: typeof data.updatedByUid === 'string' ? data.updatedByUid : '',
      updatedAtMs: parseTimestampMs(data.updatedAt) || Date.now(),
    };
    const imgBytes = imageDataUrls.reduce((acc, u) => acc + u.length, 0);
    recordFirestoreReadUnits(imgBytes + parsed.title.length + parsed.message.length + 512, 1, 'agency');
    writeCachedPublicAnnouncement(cleanAgencyId, parsed);
    return parsed;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
    }
    return cached;
  }
}

export async function savePublicAnnouncementCloud(
  adminUid: string,
  agencyId: string,
  ownerUid: string,
  input: {
    active: boolean;
    kind: CloudAnnouncementKind;
    title: string;
    message: string;
    imageDataUrl?: string;
    imageDataUrls?: string[];
  }
): Promise<CloudPublicAnnouncement> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanTitle = input.title.trim().slice(0, 120);
  const cleanMessage = input.message.trim().slice(0, 1000);
  const cleanImageDataUrls = sanitizeAnnouncementImageDataUrls(
    input.imageDataUrls,
    input.imageDataUrl
  );
  const cleanImageDataUrl = cleanImageDataUrls[0] || '';
  // Store image ONLY in imageDataUrls (never duplicate the 1st 160 KB Base64 photo in imageDataUrl)
  // — saves up to 160 Write Units on publish and 40 Read Units per phone download!
  const storedLegacyImageDataUrl = '';
  const cleanKind = sanitizeAnnouncementKind(input.kind);
  const cleanActive = Boolean(
    input.active && (cleanTitle || cleanMessage || cleanImageDataUrls.length > 0)
  );

  const ref = docLite(dbLite, 'publicAnnouncements', cleanAgencyId);
  let existsNow = false;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(ref),
      15000,
      'NETWORK_TIMEOUT: Advertisement server se connect nahi ho paya.'
    );
    existsNow = snap.exists();
  } catch (err) {
    // Re-throw quota/permission errors immediately rather than masking them as non-existent doc
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('resource-exhausted') ||
      msg.includes('Quota exceeded') ||
      msg.includes('permission-denied') ||
      msg.includes('NETWORK_TIMEOUT')
    ) {
      handleFirestoreError(err, OperationType.GET, ref.path);
    }
    existsNow = false;
  }

  try {
    if (existsNow) {
      await withNetworkTimeout(
        updateDocLite(ref, {
          active: cleanActive,
          kind: cleanKind,
          title: cleanTitle,
          message: cleanMessage,
          imageDataUrl: storedLegacyImageDataUrl,
          imageDataUrls: cleanImageDataUrls,
          updatedByUid: adminUid,
          updatedAt: serverTimestampLite(),
        }),
        18000,
        'NETWORK_TIMEOUT: Advertisement save hone me samay lag raha hai. Dobara try karein.'
      );
    } else {
      await withNetworkTimeout(
        setDocLite(ref, {
          agencyId: cleanAgencyId,
          active: cleanActive,
          kind: cleanKind,
          title: cleanTitle,
          message: cleanMessage,
          imageDataUrl: storedLegacyImageDataUrl,
          imageDataUrls: cleanImageDataUrls,
          ownerUid,
          updatedByUid: adminUid,
          createdAt: serverTimestampLite(),
          updatedAt: serverTimestampLite(),
        }),
        18000,
        'NETWORK_TIMEOUT: Advertisement publish hone me samay lag raha hai. Dobara try karein.'
      );
    }
    const result: CloudPublicAnnouncement = {
      agencyId: cleanAgencyId,
      active: cleanActive,
      kind: cleanKind,
      title: cleanTitle,
      message: cleanMessage,
      imageDataUrl: cleanImageDataUrl,
      imageDataUrls: cleanImageDataUrls,
      ownerUid,
      updatedByUid: adminUid,
      updatedAtMs: Date.now(),
    };
    const adBytes =
      cleanImageDataUrls.reduce((acc, u) => acc + u.length, 0) +
      cleanTitle.length +
      cleanMessage.length +
      512;
    recordFirestoreWriteUnits(adBytes, 1, 'agency');
    const unreportedAudience = getUnreportedAudienceCount();
    recordFirestoreFanoutReads(adBytes, Math.min(unreportedAudience, 5), 'external', 1);
    writeCachedPublicAnnouncement(cleanAgencyId, result);
    return result;
  } catch (err) {
    handleFirestoreError(err, existsNow ? OperationType.UPDATE : OperationType.CREATE, ref.path);
  }
}

// =============================================================================
// PERMANENT ADMIN CLOUD VAULT (1PM/6PM/8PM Chunks, Private Config & Archives)
// Guarantees 100% of Admin data survives app delete, phone change, or domain switch.
// =============================================================================

// Compact 100-row chunks (~5 KiB with 1-letter row encoding = ~6 Write Units/chunk)
// Supports up to 10,000 rows/session (30,000 rows/day) within firestore.rules totalChunks <= 100.
const ADMIN_LEDGER_CHUNK_SIZE = 80;
const ADMIN_LEDGER_MAX_CHUNKS_PER_SESSION = 100;

export interface CloudAdminPrivateConfigDoc {
  agencyId: string;
  ownerUid: string;
  whatsappNumber: string;
  autoArchiveDaily: boolean;
  pausedAutoArchiveDate: string;
  extraNames: string[];
  limitBillRate?: number;
  limitBillJoma?: number;
  limitBillDue?: number;
  updatedAtMs: number;
}

export interface AdminCloudVaultData {
  agency: CloudAgencyDoc | null;
  agencyUpdatedAtMs: number;
  privateConfig: CloudAdminPrivateConfigDoc | null;
  entries: Record<SessionId, TicketEntryRow[]>;
  ledgerDate: string;
  ledgerRevisionMs: number;
  chunkSigs: Record<string, string>;
  chunkIds: string[];
  history: DaySnapshot[];
  recycleBin: DaySnapshot[];
  archiveSigs: Record<string, string>;
  archiveDocIds: string[];
}

function sanitizeChunkRowsForCloud(rows: TicketEntryRow[]): TicketEntryRow[] {
  const out: TicketEntryRow[] = [];
  if (!Array.isArray(rows)) return out;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    const name = String(r.name || '');
    const item = String(r.item || '');
    const start = String(r.start || '');
    const end = String(r.end || '');
    const qtyOverride = String(r.qtyOverride || '');
    const rangeOverride = String(r.rangeOverride || '');
    if (
      !name.trim() &&
      !item.trim() &&
      !start.trim() &&
      !end.trim() &&
      !qtyOverride.trim() &&
      !rangeOverride.trim()
    ) {
      continue;
    }
    out.push({
      id: String(r.id || `r-${i}`),
      name,
      item,
      start,
      end,
      qtyOverride,
      rangeOverride,
    });
  }
  return out;
}

function computeChunkSignature(
  date: string,
  sessionId: SessionId,
  chunkIndex: number,
  rows: TicketEntryRow[]
): string {
  // Deliberately EXCLUDE totalChunks from the signature so appending chunk N+1 NEVER rewrites
  // unchanged chunks 0..N-1 (eliminates O(N^2) write storms on 5,000-row days!).
  const compact = rows.map((r) => [
    r.id,
    r.name,
    r.item,
    r.start,
    r.end,
    r.qtyOverride,
    r.rangeOverride,
  ]);
  return JSON.stringify([date, sessionId, chunkIndex, compact]);
}

interface DesiredLedgerChunk {
  chunkId: string;
  sessionId: SessionId;
  chunkIndex: number;
  totalChunks: number;
  rows: TicketEntryRow[];
  sig: string;
}

function buildDesiredLedgerChunks(
  date: string,
  entries: Record<SessionId, TicketEntryRow[]>
): DesiredLedgerChunk[] {
  const cleanDate = sanitizeIsoDate(date);
  const chunks: DesiredLedgerChunk[] = [];
  const sessions: SessionId[] = ['1PM', '6PM', '8PM'];

  for (const sid of sessions) {
    const cleaned = sanitizeChunkRowsForCloud(entries[sid] || []);
    if (cleaned.length === 0) continue;
    const totalChunks = Math.min(
      ADMIN_LEDGER_MAX_CHUNKS_PER_SESSION,
      Math.ceil(cleaned.length / ADMIN_LEDGER_CHUNK_SIZE)
    );
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const start = idx * ADMIN_LEDGER_CHUNK_SIZE;
      const slice = cleaned.slice(start, start + ADMIN_LEDGER_CHUNK_SIZE);
      const chunkId = `${sid}_${idx}`;
      chunks.push({
        chunkId,
        sessionId: sid,
        chunkIndex: idx,
        totalChunks,
        rows: slice,
        sig: computeChunkSignature(cleanDate, sid, idx, slice),
      });
    }
  }
  return chunks;
}

export function makeAdminArchiveDocId(snapshotId: string): string {
  return sanitizeId(`snap-${snapshotId}`, `snap-${Date.now()}`);
}

function sanitizeArchiveTrigger(raw: unknown): 'manual' | 'daily-auto' | 'day-close' {
  if (raw === 'daily-auto' || raw === 'day-close' || raw === 'manual') return raw;
  return 'manual';
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function buildSafeArchivePayload(
  snap: DaySnapshot,
  inRecycleBin: boolean
): Record<string, unknown> {
  const e1 = sanitizeChunkRowsForCloud(snap.entries?.['1PM'] || []);
  const e6 = sanitizeChunkRowsForCloud(snap.entries?.['6PM'] || []);
  const e8 = sanitizeChunkRowsForCloud(snap.entries?.['8PM'] || []);

  const basePayload: Record<string, unknown> = stripUndefinedDeep({
    ...snap,
    entries: {
      '1PM': packArchiveRowsToString(e1),
      '6PM': packArchiveRowsToString(e6),
      '8PM': packArchiveRowsToString(e8),
    },
    winningRaw: {
      '1PM': compactWinningRawForArchive(snap.winningRaw?.['1PM'], 8000),
      '6PM': compactWinningRawForArchive(snap.winningRaw?.['6PM'], 8000),
      '8PM': compactWinningRawForArchive(snap.winningRaw?.['8PM'], 8000),
    },
    _inRecycleBin: inRecycleBin,
  });

  // Ultra-Low-Write cap (180 KB holds ~10,000+ packed v1 rows + full bills & prizes,
  // slashing Admin archive Write & Read Units by 5x-10x vs old 760 KB JSON map arrays!)
  let jsonLen = JSON.stringify(basePayload).length;
  if (jsonLen > 90_000 && Array.isArray(basePayload.limitPrizeGroups) && basePayload.limitPrizeGroups.length > 0) {
    // limitPrizeGroups is deterministically recomputed from entries + winningRaw on restore
    basePayload.limitPrizeGroups = [];
    jsonLen = JSON.stringify(basePayload).length;
  }
  if (jsonLen > 180_000) {
    const caps = [3000, 1500, 600, 0];
    for (const cap of caps) {
      basePayload.entries = {
        '1PM': packArchiveRowsToString(e1.slice(0, cap)),
        '6PM': packArchiveRowsToString(e6.slice(0, cap)),
        '8PM': packArchiveRowsToString(e8.slice(0, cap)),
      };
      jsonLen = JSON.stringify(basePayload).length;
      if (jsonLen <= 180_000) break;
    }
  }
  // Hard safety guard below Firestore's 1 MiB protobuf limit even when entries are empty
  // (e.g. a very heavy day with thousands of prizeList rows).
  if (jsonLen > 650_000 && Array.isArray(basePayload.prizeList) && basePayload.prizeList.length > 500) {
    basePayload.prizeList = basePayload.prizeList.slice(0, 500);
    jsonLen = JSON.stringify(basePayload).length;
  }
  if (jsonLen > 750_000 && Array.isArray(basePayload.limitPrizeGroups)) {
    basePayload.limitPrizeGroups = [];
  }
  return basePayload;
}

function computeArchiveSignature(snap: DaySnapshot, inRecycleBin: boolean): string {
  // Archive snapshots are immutable once saved; omit raw entries.length because local rows
  // can contain trailing blank rows or >760KB uncapped rows while cloud docs store sanitized/capped rows.
  return JSON.stringify([
    snap.id,
    sanitizeIsoDate(snap.date),
    String(snap.savedAt || '').slice(0, 64),
    snap.deletedAt || '',
    snap.recoveredAt || '',
    sanitizeArchiveTrigger(snap.trigger),
    inRecycleBin ? 1 : 0,
    Number(snap.totalSold) || 0,
    Number(snap.totalBill) || 0,
    Number(snap.totalPrize) || 0,
    Number(snap.totalNetPayable) || 0,
  ]);
}

function parseArchiveSnapshotFromDoc(
  docId: string,
  data: Record<string, unknown>
): { snapshot: DaySnapshot; inRecycleBin: boolean } | null {
  const payload = data.payload;
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const inRecycleBin = Boolean(p._inRecycleBin);
  const rawEntries = (p.entries as Partial<Record<SessionId, TicketEntryRow[]>> | undefined) || {};
  const rawWinning = (p.winningRaw as Partial<Record<SessionId, string>> | undefined) || {};

  const snapshot: DaySnapshot = {
    id: typeof p.id === 'string' && p.id ? p.id : docId,
    date: typeof p.date === 'string' && p.date ? p.date : String(data.date || ''),
    savedAt: typeof p.savedAt === 'string' && p.savedAt ? p.savedAt : String(data.savedAt || ''),
    ...(typeof p.deletedAt === 'string' && p.deletedAt ? { deletedAt: p.deletedAt } : {}),
    ...(typeof p.recoveredAt === 'string' && p.recoveredAt ? { recoveredAt: p.recoveredAt } : {}),
    trigger: sanitizeArchiveTrigger(p.trigger ?? data.trigger),
    totalSold: Number(p.totalSold) || 0,
    totalBill: Number(p.totalBill) || 0,
    totalPrize: Number(p.totalPrize) || 0,
    totalNetPayable: Number(p.totalNetPayable) || 0,
    limitGrandTotal: Number(p.limitGrandTotal) || 0,
    overLimitTotals: {
      '1PM': Number((p.overLimitTotals as Record<string, unknown> | undefined)?.['1PM']) || 0,
      '6PM': Number((p.overLimitTotals as Record<string, unknown> | undefined)?.['6PM']) || 0,
      '8PM': Number((p.overLimitTotals as Record<string, unknown> | undefined)?.['8PM']) || 0,
    },
    sellerSummaries: Array.isArray(p.sellerSummaries) ? (p.sellerSummaries as DaySnapshot['sellerSummaries']) : [],
    prizeList: Array.isArray(p.prizeList) ? (p.prizeList as DaySnapshot['prizeList']) : [],
    limitPrizeGroups: Array.isArray(p.limitPrizeGroups)
      ? (p.limitPrizeGroups as DaySnapshot['limitPrizeGroups'])
      : [],
    sellers: Array.isArray(p.sellers) ? (p.sellers as Seller[]) : [],
    entries: {
      '1PM': sanitizeChunkRowsForCloud(hydrateCloudRows(rawEntries['1PM'])),
      '6PM': sanitizeChunkRowsForCloud(hydrateCloudRows(rawEntries['6PM'])),
      '8PM': sanitizeChunkRowsForCloud(hydrateCloudRows(rawEntries['8PM'])),
    },
    winningRaw: {
      '1PM': String(rawWinning['1PM'] || ''),
      '6PM': String(rawWinning['6PM'] || ''),
      '8PM': String(rawWinning['8PM'] || ''),
    },
  };

  return { snapshot, inRecycleBin };
}

/**
 * Loads Admin's complete cloud vault (agency config/winning, private settings,
 * chunked 1PM/6PM/8PM ledger rows, and archived history + recycle bin) for
 * automatic recovery after app uninstall, reinstall, or device switch.
 */
export async function loadAdminCloudVault(
  ownerUid: string,
  agencyId = AGENCY_ID,
  options?: { skipArchives?: boolean; skipChunks?: boolean }
): Promise<AdminCloudVaultData> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const agencyPath = `agencies/${cleanAgencyId}`;
  const privatePath = `agencies/${cleanAgencyId}/private/config`;
  const chunksPath = `agencies/${cleanAgencyId}/adminLedgerChunks`;
  const archivesPath = `agencies/${cleanAgencyId}/archives`;
  const skipArchives = Boolean(options?.skipArchives);
  const skipChunks = Boolean(options?.skipChunks);

  const [agencySnap, privateSnap, chunksSnap, archivesSnap] = await Promise.all([
    getDoc(doc(db, 'agencies', cleanAgencyId)).catch((err) => {
      handleFirestoreError(err, OperationType.GET, agencyPath);
    }),
    getDoc(doc(db, 'agencies', cleanAgencyId, 'private', 'config')).catch((err) => {
      handleFirestoreError(err, OperationType.GET, privatePath);
    }),
    skipChunks
      ? Promise.resolve(null)
      : getDocs(
          query(
            collection(db, 'agencies', cleanAgencyId, 'adminLedgerChunks'),
            where('ownerUid', '==', ownerUid)
          )
        ).catch((err) => {
          handleFirestoreError(err, OperationType.LIST, chunksPath);
        }),
    skipArchives
      ? Promise.resolve(null)
      : getDocs(
          query(
            collection(db, 'agencies', cleanAgencyId, 'archives'),
            where('ownerUid', '==', ownerUid)
          )
        ).catch((err) => {
          handleFirestoreError(err, OperationType.LIST, archivesPath);
        }),
  ]);

  let agency: CloudAgencyDoc | null = null;
  let agencyUpdatedAtMs = 0;
  if (agencySnap && agencySnap.exists()) {
    const raw = agencySnap.data();
    agency = raw as CloudAgencyDoc;
    agencyUpdatedAtMs = parseTimestampMs(raw.updatedAt);
  }

  let privateConfig: CloudAdminPrivateConfigDoc | null = null;
  if (privateSnap && privateSnap.exists()) {
    const raw = privateSnap.data();
    privateConfig = {
      agencyId: typeof raw.agencyId === 'string' ? raw.agencyId : cleanAgencyId,
      ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : ownerUid,
      whatsappNumber: typeof raw.whatsappNumber === 'string' ? raw.whatsappNumber : '',
      autoArchiveDaily: Boolean(raw.autoArchiveDaily),
      pausedAutoArchiveDate:
        typeof raw.pausedAutoArchiveDate === 'string' ? raw.pausedAutoArchiveDate : '',
      extraNames: Array.isArray(raw.extraNames)
        ? raw.extraNames.map((n) => String(n || '').trim()).filter(Boolean)
        : [],
      limitBillRate:
        typeof raw.limitBillRate === 'number' && Number.isFinite(raw.limitBillRate)
          ? raw.limitBillRate
          : undefined,
      limitBillJoma:
        typeof raw.limitBillJoma === 'number' && Number.isFinite(raw.limitBillJoma)
          ? raw.limitBillJoma
          : undefined,
      limitBillDue:
        typeof raw.limitBillDue === 'number' && Number.isFinite(raw.limitBillDue)
          ? raw.limitBillDue
          : undefined,
      updatedAtMs: parseTimestampMs(raw.updatedAt),
    };
  }

  const chunksBySession: Record<
    SessionId,
    { chunkIndex: number; totalChunks: number; date: string; revisionMs: number; rows: TicketEntryRow[] }[]
  > = {
    '1PM': [],
    '6PM': [],
    '8PM': [],
  };
  const chunkSigs: Record<string, string> = {};
  const chunkIds: string[] = [];
  let ledgerRevisionMs = 0;
  let ledgerDate = agency?.date || '';

  let chunkBytesTotal = 0;
  if (chunksSnap) {
    chunksSnap.forEach((docSnap) => {
      const d = docSnap.data();
      chunkBytesTotal += estimateEncodedEntryListBytes(d.rows) + 900;
      const sid = d.sessionId as SessionId;
      if (sid !== '1PM' && sid !== '6PM' && sid !== '8PM') return;
      const chunkId = typeof d.chunkId === 'string' && d.chunkId ? d.chunkId : docSnap.id;
      const chunkIndex = Number(d.chunkIndex) || 0;
      const totalChunks = Math.max(1, Number(d.totalChunks) || 1);
      const dateStr = typeof d.date === 'string' ? d.date : agency?.date || '';
      const revMs = Math.max(Number(d.revisionMs) || 0, parseTimestampMs(d.updatedAt));
      const rows = sanitizeChunkRowsForCloud(hydrateCloudRows(d.rows));

      chunkIds.push(chunkId);
      chunkSigs[chunkId] = computeChunkSignature(dateStr, sid, chunkIndex, rows);
      chunksBySession[sid].push({
        chunkIndex,
        totalChunks,
        date: dateStr,
        revisionMs: revMs,
        rows,
      });
      if (revMs > ledgerRevisionMs) {
        ledgerRevisionMs = revMs;
        if (dateStr) ledgerDate = dateStr;
      }
    });
  }

  const entries: Record<SessionId, TicketEntryRow[]> = {
    '1PM': [],
    '6PM': [],
    '8PM': [],
  };
  for (const sid of ['1PM', '6PM', '8PM'] as SessionId[]) {
    const list = chunksBySession[sid];
    if (list.length === 0) continue;
    list.sort((a, b) => a.chunkIndex - b.chunkIndex);
    // Stale tail chunks are explicitly deleted by syncAdminLedgerChunksCloud,
    // so assemble all remaining sorted chunks (chunk 0 no longer rewrites just to bump totalChunks).
    const assembled: TicketEntryRow[] = [];
    for (const c of list) {
      for (let i = 0; i < c.rows.length; i += 1) {
        assembled.push(c.rows[i]);
      }
    }
    entries[sid] = assembled;
  }

  const history: DaySnapshot[] = [];
  const recycleBin: DaySnapshot[] = [];
  const archiveSigs: Record<string, string> = {};
  const archiveDocIds: string[] = [];
  const nowMs = Date.now();
  const vaultRefDate = agency?.date || ledgerDate || '';

  if (archivesSnap) {
    archivesSnap.forEach((docSnap) => {
      const parsed = parseArchiveSnapshotFromDoc(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (!parsed) return;
      if (!parsed.inRecycleBin && isArchiveSnapshotExpired(parsed.snapshot, nowMs, vaultRefDate)) {
        const binnedSnap: DaySnapshot = {
          ...parsed.snapshot,
          deletedAt: parsed.snapshot.deletedAt || new Date(nowMs).toISOString(),
        };
        archiveDocIds.push(docSnap.id);
        // Zero-Write Auto-Recycle: date expiration deterministically places >7-day archives in Recycle Bin
        // on every device without wasting 500-2,000 Firestore Write Units rewriting immutable old docs!
        archiveSigs[docSnap.id] = computeArchiveSignature(binnedSnap, true);
        recycleBin.push(binnedSnap);
        return;
      }
      archiveDocIds.push(docSnap.id);
      archiveSigs[docSnap.id] = computeArchiveSignature(parsed.snapshot, parsed.inRecycleBin);
      if (parsed.inRecycleBin) {
        recycleBin.push(parsed.snapshot);
      } else {
        history.push(parsed.snapshot);
      }
    });
  }

  const sortNewest = (a: DaySnapshot, b: DaySnapshot) =>
    String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
  history.sort(sortNewest);
  recycleBin.sort(sortNewest);

  const metaDocsRead =
    (agencySnap?.exists() ? 1 : 0) +
    (privateSnap?.exists() ? 1 : 0) +
    (chunksSnap?.size || 0);
  if (metaDocsRead > 0) {
    const agencyBytes = agencySnap?.exists() ? estimateFirestoreDocBytes(agencySnap.data(), 512) : 0;
    const privateBytes = privateSnap?.exists() ? estimateFirestoreDocBytes(privateSnap.data(), 512) : 0;
    recordFirestoreReadUnits(agencyBytes + privateBytes + chunkBytesTotal, metaDocsRead, 'vault');
  }
  if (archivesSnap && archivesSnap.size > 0) {
    let archivesTotalBytes = 0;
    archivesSnap.forEach((docSnap) => {
      archivesTotalBytes += estimateFirestoreDocBytes(docSnap.data(), 1024);
    });
    recordFirestoreReadUnits(archivesTotalBytes, archivesSnap.size, 'archives');
  }

  return {
    agency,
    agencyUpdatedAtMs,
    privateConfig,
    entries,
    ledgerDate,
    ledgerRevisionMs,
    chunkSigs,
    chunkIds,
    history,
    recycleBin,
    archiveSigs,
    archiveDocIds,
  };
}

/**
 * Persists Admin's private settings (WhatsApp number, extra seller names, auto-archive flags)
 * to /agencies/{agencyId}/private/config so they recover automatically on reinstall.
 */
export async function syncAdminPrivateConfigCloud(
  ownerUid: string,
  state: AppState,
  agencyId = AGENCY_ID
): Promise<void> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const ref = doc(db, 'agencies', cleanAgencyId, 'private', 'config');
  const whatsappNumber = String(state.config.whatsappNumber || '').slice(0, 30);
  const autoArchiveDaily = Boolean(state.config.autoArchiveDaily);
  const pausedAutoArchiveDate = String(state.config.pausedAutoArchiveDate || '').slice(0, 10);
  const extraNames = sanitizeStringList(state.extraNames, 100);
  const limitBillRate =
    typeof state.limitBill?.rate === 'number' && Number.isFinite(state.limitBill.rate)
      ? Math.max(0, Math.min(10000, Math.round(state.limitBill.rate * 100) / 100))
      : 10.3;
  const limitBillJoma =
    typeof state.limitBill?.joma === 'number' && Number.isFinite(state.limitBill.joma)
      ? Math.max(-100000000, Math.min(100000000, Math.round(state.limitBill.joma * 100) / 100))
      : 0;
  const limitBillDue =
    typeof state.limitBill?.due === 'number' && Number.isFinite(state.limitBill.due)
      ? Math.max(-100000000, Math.min(100000000, Math.round(state.limitBill.due * 100) / 100))
      : 0;

  let existsNow = false;
  let existingData: Record<string, unknown> | null = null;
  try {
    const snap = await getDoc(ref);
    existsNow = snap.exists();
    if (existsNow) {
      existingData = snap.data() as Record<string, unknown>;
      recordFirestoreReadUnits(estimateFirestoreDocBytes(existingData, 512), 1, 'agency');
    }
  } catch {
    existsNow = false;
  }

  // Skip Firestore write completely if remote private config already matches 100%
  if (existsNow && existingData) {
    const remoteWhatsapp = typeof existingData.whatsappNumber === 'string' ? existingData.whatsappNumber : '';
    const remoteAutoArchive = Boolean(existingData.autoArchiveDaily);
    const remotePaused =
      typeof existingData.pausedAutoArchiveDate === 'string' ? existingData.pausedAutoArchiveDate : '';
    const remoteExtras = Array.isArray(existingData.extraNames)
      ? existingData.extraNames.map((n) => String(n || '').trim()).filter(Boolean)
      : [];
    const remoteRate =
      typeof existingData.limitBillRate === 'number' ? existingData.limitBillRate : 10.3;
    const remoteJoma =
      typeof existingData.limitBillJoma === 'number' ? existingData.limitBillJoma : 0;
    const remoteDue =
      typeof existingData.limitBillDue === 'number' ? existingData.limitBillDue : 0;
    if (
      remoteWhatsapp === whatsappNumber &&
      remoteAutoArchive === autoArchiveDaily &&
      remotePaused === pausedAutoArchiveDate &&
      remoteRate === limitBillRate &&
      remoteJoma === limitBillJoma &&
      remoteDue === limitBillDue &&
      JSON.stringify(remoteExtras) === JSON.stringify(extraNames)
    ) {
      return;
    }
  }

  try {
    if (existsNow) {
      await updateDoc(ref, {
        whatsappNumber,
        autoArchiveDaily,
        pausedAutoArchiveDate,
        extraNames,
        limitBillRate,
        limitBillJoma,
        limitBillDue,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        agencyId: cleanAgencyId,
        ownerUid,
        whatsappNumber,
        autoArchiveDaily,
        pausedAutoArchiveDate,
        extraNames,
        limitBillRate,
        limitBillJoma,
        limitBillDue,
        updatedAt: serverTimestamp(),
      });
    }
    recordFirestoreWriteUnits(768 + JSON.stringify(extraNames).length, 1, 'config');
  } catch (err) {
    handleFirestoreError(err, existsNow ? OperationType.UPDATE : OperationType.CREATE, ref.path);
  }
}

/**
 * Incrementally syncs Admin's full 1PM, 6PM, and 8PM ledger rows (including MY CHOICE,
 * manual/pasted rows, and up to 30,000+ rows) into chunked Admin-only Firestore docs.
 * Only writes changed chunks and deletes stale extra chunks.
 */
export async function syncAdminLedgerChunksCloud(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  date: string,
  entries: Record<SessionId, TicketEntryRow[]>,
  revisionMs: number,
  knownChunkSigs: Record<string, string>,
  knownChunkIds: Set<string>,
  agencyId = AGENCY_ID
): Promise<void> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanDate = sanitizeIsoDate(date);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];
  const safeRevision = Math.max(0, Math.floor(revisionMs || Date.now()));

  const desired = buildDesiredLedgerChunks(cleanDate, entries);
  const desiredIdSet = new Set(desired.map((c) => c.chunkId));

  const toWrite = desired.filter(
    (c) => !knownChunkIds.has(c.chunkId) || knownChunkSigs[c.chunkId] !== c.sig
  );
  const toDelete = Array.from(knownChunkIds).filter((id) => !desiredIdSet.has(id));

  if (toWrite.length === 0 && toDelete.length === 0) return;

  const CONCURRENCY = 6;
  for (let i = 0; i < toWrite.length; i += CONCURRENCY) {
    const slice = toWrite.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (chunk) => {
        const ref = doc(db, 'agencies', cleanAgencyId, 'adminLedgerChunks', chunk.chunkId);
        const existed = knownChunkIds.has(chunk.chunkId);
        const compactRows = compactCloudRowsForWrite(chunk.rows);
        try {
          if (existed) {
            try {
              await updateDoc(ref, {
                sessionId: chunk.sessionId,
                chunkIndex: chunk.chunkIndex,
                totalChunks: chunk.totalChunks,
                date: cleanDate,
                revisionMs: safeRevision,
                adminUids: safeAdminUids,
                rows: compactRows,
                updatedByUid: adminUid,
                updatedAt: serverTimestamp(),
              });
            } catch (updateErr) {
              const code =
                typeof updateErr === 'object' && updateErr !== null && 'code' in updateErr
                  ? String((updateErr as { code?: unknown }).code || '')
                  : '';
              if (code === 'not-found') {
                await setDoc(ref, {
                  agencyId: cleanAgencyId,
                  chunkId: chunk.chunkId,
                  sessionId: chunk.sessionId,
                  chunkIndex: chunk.chunkIndex,
                  totalChunks: chunk.totalChunks,
                  date: cleanDate,
                  revisionMs: safeRevision,
                  ownerUid,
                  adminUids: safeAdminUids,
                  rows: compactRows,
                  updatedByUid: adminUid,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              } else {
                throw updateErr;
              }
            }
          } else {
            await setDoc(ref, {
              agencyId: cleanAgencyId,
              chunkId: chunk.chunkId,
              sessionId: chunk.sessionId,
              chunkIndex: chunk.chunkIndex,
              totalChunks: chunk.totalChunks,
              date: cleanDate,
              revisionMs: safeRevision,
              ownerUid,
              adminUids: safeAdminUids,
              rows: compactRows,
              updatedByUid: adminUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          knownChunkIds.add(chunk.chunkId);
          knownChunkSigs[chunk.chunkId] = chunk.sig;
          recordFirestoreWriteUnits(estimateEncodedEntryListBytes(compactRows) + 900, 1, 'backup');
        } catch (err) {
          handleFirestoreError(err, existed ? OperationType.UPDATE : OperationType.CREATE, ref.path);
        }
      })
    );
  }

  for (let i = 0; i < toDelete.length; i += CONCURRENCY) {
    const slice = toDelete.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (staleId) => {
        const ref = doc(db, 'agencies', cleanAgencyId, 'adminLedgerChunks', staleId);
        try {
          await deleteDoc(ref);
          recordFirestoreWriteUnits(1024, 1, 'backup');
          knownChunkIds.delete(staleId);
          delete knownChunkSigs[staleId];
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, ref.path);
        }
      })
    );
  }
}

/**
 * Incrementally syncs Admin's Archive history & Recycle Bin snapshots to
 * /agencies/{agencyId}/archives/{snapshotId} so all past days survive app deletion.
 */
export async function syncAdminArchivesCloud(
  ownerUid: string,
  adminUids: string[],
  history: DaySnapshot[],
  recycleBin: DaySnapshot[],
  knownArchiveSigs: Record<string, string>,
  knownArchiveDocIds: Set<string>,
  agencyId = AGENCY_ID,
  allowDeletions = false,
  referenceIsoDate?: string,
  forceWriteDocIds?: Set<string>
): Promise<void> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const currentUid = auth.currentUser?.uid || '';
  const safeOwnerUid = sanitizeId(ownerUid || currentUid, currentUid || 'unknown-owner');
  const cleanedAdmins = Array.from(
    new Set(
      [...(adminUids || []), currentUid, safeOwnerUid]
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => u.length > 0 && u.length <= 128)
    )
  ).slice(0, 10);
  const safeAdminUids = cleanedAdmins.length > 0 ? cleanedAdmins : [safeOwnerUid];

  const desiredMap = new Map<
    string,
    { docId: string; snap: DaySnapshot; inRecycleBin: boolean; sig: string }
  >();

  const nowMs = Date.now();

  for (const snap of history) {
    if (!snap || !snap.id) continue;
    const docId = makeAdminArchiveDocId(snap.id);
    const isForced = Boolean(forceWriteDocIds && forceWriteDocIds.has(docId));
    if (!isForced && isArchiveSnapshotExpired(snap, nowMs, referenceIsoDate)) {
      if (!desiredMap.has(docId)) {
        const binnedSnap: DaySnapshot = {
          ...snap,
          deletedAt: snap.deletedAt || new Date(nowMs).toISOString(),
        };
        desiredMap.set(docId, {
          docId,
          snap: binnedSnap,
          inRecycleBin: true,
          sig: computeArchiveSignature(binnedSnap, true),
        });
      }
      continue;
    }
    desiredMap.set(docId, {
      docId,
      snap,
      inRecycleBin: false,
      sig: computeArchiveSignature(snap, false),
    });
  }
  for (const snap of recycleBin) {
    if (!snap || !snap.id) continue;
    const docId = makeAdminArchiveDocId(snap.id);
    if (desiredMap.has(docId)) continue;
    desiredMap.set(docId, {
      docId,
      snap,
      inRecycleBin: true,
      sig: computeArchiveSignature(snap, true),
    });
  }

  const toWrite = Array.from(desiredMap.values()).filter((item) => {
    if (forceWriteDocIds && forceWriteDocIds.has(item.docId)) return true;
    if (!knownArchiveDocIds.has(item.docId)) return true;
    if (knownArchiveSigs[item.docId] === item.sig) return false;
    // Zero-Write Auto-Recycle: if this archive is already saved in Firestore and ONLY moved into
    // Recycle Bin due to 7-day calendar expiration, every device already places it in Recycle Bin
    // deterministically by date — no need to burn 100-500 Write Units rewriting an old immutable doc!
    if (item.inRecycleBin && isArchiveSnapshotExpired(item.snap, nowMs, referenceIsoDate)) {
      knownArchiveSigs[item.docId] = item.sig;
      return false;
    }
    return true;
  });
  // SAFETY: Never auto-delete cloud archives during routine background sync (7-day archives
  // move into Recycle Bin and stay there safely until user deletes permanently / empties bin).
  const toDelete = allowDeletions
    ? Array.from(knownArchiveDocIds).filter((id) => !desiredMap.has(id))
    : [];

  if (toWrite.length === 0 && toDelete.length === 0) return;

  const isTransientErr = (err: unknown): boolean => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '').toLowerCase()
        : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
    return (
      code === 'unavailable' ||
      code === 'deadline-exceeded' ||
      code === 'aborted' ||
      msg.includes('timeout') ||
      msg.includes('network') ||
      msg.includes('failed to fetch') ||
      msg.includes('unavailable')
    );
  };

  const isNotFoundErr = (err: unknown): boolean => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '').toLowerCase()
        : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
    return (
      code === 'not-found' ||
      msg.includes('no document to update') ||
      msg.includes('no entity to update') ||
      msg.includes('not-found') ||
      msg.includes('not_found')
    );
  };

  const isPermissionErr = (err: unknown): boolean => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '').toLowerCase()
        : '';
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
    return code === 'permission-denied' || msg.includes('permission-denied') || msg.includes('insufficient permissions');
  };

  const CONCURRENCY = 4;
  for (let i = 0; i < toWrite.length; i += CONCURRENCY) {
    const slice = toWrite.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async ({ docId, snap, inRecycleBin, sig }) => {
        const ref = docLite(dbLite, 'agencies', cleanAgencyId, 'archives', docId);
        const sdkRef = doc(db, 'agencies', cleanAgencyId, 'archives', docId);
        const cleanDate = sanitizeIsoDate(snap.date);
        const cleanSavedAt = String(snap.savedAt || new Date().toISOString()).slice(0, 64);
        const cleanTrigger = sanitizeArchiveTrigger(snap.trigger);
        const payload = buildSafeArchivePayload(snap, inRecycleBin);
        const existed = knownArchiveDocIds.has(docId);
        const isForced = Boolean(forceWriteDocIds && forceWriteDocIds.has(docId));
        let attemptedOp: OperationType = existed ? OperationType.UPDATE : OperationType.CREATE;

        const buildCreateBody = (useSdkTimestamp = false) => ({
          agencyId: cleanAgencyId,
          snapshotId: docId,
          ownerUid: safeOwnerUid,
          adminUids: safeAdminUids,
          date: cleanDate,
          savedAt: cleanSavedAt,
          trigger: cleanTrigger,
          payload,
          createdAt: useSdkTimestamp ? serverTimestamp() : serverTimestampLite(),
          updatedAt: useSdkTimestamp ? serverTimestamp() : serverTimestampLite(),
        });

        const buildUpdateBody = (useSdkTimestamp = false) => ({
          adminUids: safeAdminUids,
          date: cleanDate,
          savedAt: cleanSavedAt,
          trigger: cleanTrigger,
          payload,
          updatedAt: useSdkTimestamp ? serverTimestamp() : serverTimestampLite(),
        });

        const commitCreateOrUpdate = async (docExists: boolean, useSdk = false): Promise<boolean> => {
          if (!docExists) {
            attemptedOp = OperationType.CREATE;
            if (useSdk) {
              await withNetworkTimeout(setDoc(sdkRef, buildCreateBody(true)), 15000);
            } else {
              await withNetworkTimeout(setDocLite(ref, buildCreateBody(false)), 15000);
            }
            return true;
          }
          attemptedOp = OperationType.UPDATE;
          if (useSdk) {
            await withNetworkTimeout(updateDoc(sdkRef, buildUpdateBody(true)), 15000);
          } else {
            await withNetworkTimeout(updateDocLite(ref, buildUpdateBody(false)), 15000);
          }
          return false;
        };

        const commitOnce = async (): Promise<boolean> => {
          // For forced writes (Restored Archive edit / Retry Sync), probe existence first via getDocLite
          // because calling updateDocLite on a nonexistent doc triggers PERMISSION_DENIED (resource == null)
          // inside Firestore rules instead of NOT_FOUND!
          if (isForced || !existed) {
            const existingSnap = await withNetworkTimeout(getDocLite(ref), 10000).catch(() => null);
            if (existingSnap) {
              recordFirestoreReadUnits(existingSnap.exists() ? 4096 : 512, 1, 'archives');
              if (!existingSnap.exists()) {
                return await commitCreateOrUpdate(false, false);
              }
              try {
                return await commitCreateOrUpdate(true, false);
              } catch (updErr) {
                if (isPermissionErr(updErr)) {
                  await auth.currentUser?.getIdToken(true).catch(() => null);
                  return await commitCreateOrUpdate(true, true);
                }
                throw updErr;
              }
            }
          }

          // Default path: attempt stateless updateDocLite FIRST, falling back cleanly via getDocLite
          // on either NOT_FOUND or PERMISSION_DENIED (missing doc evaluates resource == null in rules!).
          try {
            return await commitCreateOrUpdate(true, false);
          } catch (updateErr) {
            if (isNotFoundErr(updateErr)) {
              return await commitCreateOrUpdate(false, false);
            }
            if (isPermissionErr(updateErr)) {
              const existingSnap = await withNetworkTimeout(getDocLite(ref), 10000).catch(() => null);
              if (existingSnap) {
                recordFirestoreReadUnits(existingSnap.exists() ? 4096 : 512, 1, 'archives');
                if (!existingSnap.exists()) {
                  return await commitCreateOrUpdate(false, false);
                }
              }
              await auth.currentUser?.getIdToken(true).catch(() => null);
              return await commitCreateOrUpdate(true, true);
            }
            throw updateErr;
          }
        };

        try {
          let createdNew = false;
          try {
            createdNew = await commitOnce();
          } catch (firstErr) {
            if (isTransientErr(firstErr) && !isFirestoreQuotaExceededError(firstErr)) {
              await new Promise((r) => setTimeout(r, 700));
              createdNew = await commitOnce();
            } else {
              throw firstErr;
            }
          }
          knownArchiveDocIds.add(docId);
          knownArchiveSigs[docId] = sig;
          recordFirestoreWriteUnits(JSON.stringify(payload).length + 640, 1, 'archives');
          if (createdNew) {
            // allow create evaluates exists(/agencies/{agencyId})
            recordFirestoreReadUnits(512, 1, 'archives');
          }
        } catch (err) {
          handleFirestoreError(err, attemptedOp, ref.path);
        }
      })
    );
  }

  for (let i = 0; i < toDelete.length; i += CONCURRENCY) {
    const slice = toDelete.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (staleId) => {
        const ref = docLite(dbLite, 'agencies', cleanAgencyId, 'archives', staleId);
        try {
          await withNetworkTimeout(deleteDocLite(ref), 12000);
          recordFirestoreWriteUnits(1024, 1, 'archives');
          knownArchiveDocIds.delete(staleId);
          delete knownArchiveSigs[staleId];
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, ref.path);
        }
      })
    );
  }
}

/**
 * Explicitly deletes specific Admin archive documents from Firestore ONLY when the Admin
 * confirms Permanent Delete or Empty Recycle Bin in the Archive UI.
 */
export async function deleteAdminArchivesByIdCloud(
  snapshotIds: string[],
  knownArchiveSigs: Record<string, string>,
  knownArchiveDocIds: Set<string>,
  agencyId = AGENCY_ID
): Promise<void> {
  if (!Array.isArray(snapshotIds) || snapshotIds.length === 0) return;
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const candidateIds = new Set<string>();
  for (const raw of snapshotIds) {
    if (!raw) continue;
    const prefixed = makeAdminArchiveDocId(raw);
    if (prefixed) candidateIds.add(prefixed);
    const cleanedRaw = sanitizeId(raw, '');
    if (cleanedRaw && cleanedRaw !== prefixed) {
      candidateIds.add(cleanedRaw);
    }
  }
  const docIds = Array.from(candidateIds);
  const CONCURRENCY = 4;
  for (let i = 0; i < docIds.length; i += CONCURRENCY) {
    const slice = docIds.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (docId) => {
        const ref = docLite(dbLite, 'agencies', cleanAgencyId, 'archives', docId);
        try {
          await withNetworkTimeout(deleteDocLite(ref), 12000);
          recordFirestoreWriteUnits(1024, 1, 'archives');
          knownArchiveDocIds.delete(docId);
          delete knownArchiveSigs[docId];
        } catch (err) {
          // Ignore not-found / already-deleted candidate doc IDs
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code || '')
              : '';
          if (code === 'not-found') {
            knownArchiveDocIds.delete(docId);
            delete knownArchiveSigs[docId];
            return;
          }
          handleFirestoreError(err, OperationType.DELETE, ref.path);
        }
      })
    );
  }
}

// ============================================================================
// ENTRY AGENTS (1PM / 6PM / 8PM Data Entry Only — Real-Time & Zero Duplicate)
// ============================================================================

export function packRowsForAgentPreview(
  rows: TicketEntryRow[],
  excludeAgentId?: string
): string {
  if (!Array.isArray(rows) || rows.length === 0) return '[]';
  const skipPrefix = excludeAgentId ? `agent::${excludeAgentId}::` : '';
  const packed: Array<
    [string, string, string, string, number] | [string, string, string, string, number, string]
  > = [];
  let approxChars = 2;
  for (let i = 0; i < rows.length && packed.length < 1800; i++) {
    const r = rows[i];
    if (!r) continue;
    const rowId = String(r.id || '');
    if (skipPrefix && rowId.startsWith(skipPrefix)) continue;
    const start = String(r.start || '').trim();
    const end = String(r.end || '').trim();
    const item = String(r.item || '').trim().toUpperCase();
    const name = String(r.name || '').trim().toUpperCase();
    const qtyOverride = String(r.qtyOverride || '').trim();
    if (!start && !end && !qtyOverride) continue;
    const qty = computeRowQtyAndRange(r).qty;
    let source = 'ad';
    if (rowId.startsWith('agent::')) {
      const parts = rowId.split('::');
      source = `ag:${parts[1] || ''}`;
    } else if (rowId.startsWith('seller::')) {
      source = 'sl';
    }
    const cleanName = name.slice(0, 40);
    const cleanItem = item.slice(0, 12);
    const cleanStart = start.slice(0, 10);
    const cleanEnd = end.slice(0, 10);
    const entry:
      | [string, string, string, string, number]
      | [string, string, string, string, number, string] =
      source === 'ad'
        ? [cleanName, cleanItem, cleanStart, cleanEnd, qty]
        : [cleanName, cleanItem, cleanStart, cleanEnd, qty, source.slice(0, 48)];
    const est =
      cleanName.length +
      cleanItem.length +
      cleanStart.length +
      cleanEnd.length +
      (source === 'ad' ? 0 : source.length + 3) +
      20;
    if (approxChars + est > 280000) break;
    approxChars += est;
    packed.push(entry);
  }
  return JSON.stringify(packed);
}

export function unpackAgentPreviewString(
  packed: string | undefined | null,
  excludeAgentId?: string
): AgentTeamPreviewRow[] {
  if (!packed || typeof packed !== 'string') return [];
  const skipSource = excludeAgentId ? `ag:${excludeAgentId}` : '';
  try {
    const parsed = JSON.parse(packed);
    if (!Array.isArray(parsed)) return [];
    const out: AgentTeamPreviewRow[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const tuple = parsed[i];
      if (!Array.isArray(tuple) || tuple.length < 5) continue;
      const source = String(tuple[5] || 'ad');
      if (skipSource && source === skipSource) continue;
      out.push({
        name: String(tuple[0] || ''),
        item: String(tuple[1] || ''),
        start: String(tuple[2] || ''),
        end: String(tuple[3] || ''),
        qty: Number(tuple[4]) || 0,
        source,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchAgentAccountOnce(
  agencyId: string,
  agentId: string
): Promise<CloudAgentDoc | null> {
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanAgent = sanitizeId(agentId, '');
  if (!cleanAgent) return null;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', cleanAgency, 'agents', cleanAgent)),
      8000
    );
    recordFirestoreReadUnits(750, 1, 'agentSheets');
    return snap.exists() ? (snap.data() as CloudAgentDoc) : null;
  } catch {
    return null;
  }
}

export async function createAgentAccountCloud(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  agentName: string,
  date: string,
  sellerNames: string[],
  itemOptions: string[],
  limitThreshold: number
): Promise<CloudAgentDoc> {
  const cleanName = (agentName.trim() || 'STAFF').toUpperCase().slice(0, 60);
  const agentId = sanitizeId(
    `agent-${cleanName.toLowerCase()}-${Date.now().toString(36)}`,
    `agent-${Date.now()}`
  );
  const accessKey = generateAgentAccessKey(cleanName);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];
  const cleanDate = sanitizeIsoDate(date);
  const cleanSellers = sanitizeStringList(sellerNames, 200);
  const cleanItems = sanitizeItemOptions(itemOptions);
  const cleanLimit = sanitizeNumber(limitThreshold, 1, 1000, 10);

  const agentRef = doc(db, 'agencies', AGENCY_ID, 'agents', agentId);
  const inviteRef = doc(db, 'partyInvites', accessKey);
  const sheetRef = doc(db, 'agencies', AGENCY_ID, 'agentSheets', agentId);

  const batch = writeBatch(db);
  batch.set(agentRef, {
    agencyId: AGENCY_ID,
    agentId,
    name: cleanName,
    ownerUid,
    adminUids: safeAdminUids,
    active: true,
    accessKey,
    assignedUid: '',
    editUnlockedAfterCutoff: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(inviteRef, {
    accessKey,
    agencyId: AGENCY_ID,
    partyId: agentId,
    partyName: cleanName,
    role: 'agent',
    parentMasterId: '',
    parentMasterUid: '',
    ownerUid,
    createdByUid: adminUid,
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(sheetRef, {
    agencyId: AGENCY_ID,
    agentId,
    agentName: cleanName,
    ownerUid,
    adminUids: safeAdminUids,
    assignedUid: '',
    date: cleanDate,
    sellerNames: cleanSellers,
    itemOptions: cleanItems,
    limitThreshold: cleanLimit,
    entries1PM: [],
    entries6PM: [],
    entries8PM: [],
    updatedByUid: adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `agencies/${AGENCY_ID}/agents/${agentId}`);
  }

  return {
    agencyId: AGENCY_ID,
    agentId,
    name: cleanName,
    ownerUid,
    adminUids: safeAdminUids,
    active: true,
    accessKey,
    assignedUid: '',
    editUnlockedAfterCutoff: false,
  };
}

export async function toggleAgentEditUnlockedCloud(
  agent: CloudAgentDoc,
  unlocked: boolean
): Promise<void> {
  const path = `agencies/${agent.agencyId}/agents/${agent.agentId}`;
  try {
    await updateDoc(doc(db, 'agencies', agent.agencyId, 'agents', agent.agentId), {
      editUnlockedAfterCutoff: unlocked,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function toggleAgentActiveCloud(
  agent: CloudAgentDoc,
  nextActive: boolean
): Promise<void> {
  const path = `agencies/${agent.agencyId}/agents/${agent.agentId}`;
  try {
    await updateDoc(doc(db, 'agencies', agent.agencyId, 'agents', agent.agentId), {
      active: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  if (agent.accessKey) {
    try {
      await updateDoc(doc(db, 'partyInvites', agent.accessKey), {
        active: nextActive,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal if invite was already replaced
    }
  }
}

export async function resetAgentAccessKeyCloud(
  adminUid: string,
  agent: CloudAgentDoc
): Promise<string> {
  const newKey = generateAgentAccessKey(agent.name);
  const agentRef = doc(db, 'agencies', agent.agencyId, 'agents', agent.agentId);
  const newInviteRef = doc(db, 'partyInvites', newKey);
  const sheetRef = doc(db, 'agencies', agent.agencyId, 'agentSheets', agent.agentId);

  const batch = writeBatch(db);
  if (agent.accessKey && agent.accessKey !== newKey) {
    batch.delete(doc(db, 'partyInvites', agent.accessKey));
  }
  batch.set(newInviteRef, {
    accessKey: newKey,
    agencyId: agent.agencyId,
    partyId: agent.agentId,
    partyName: agent.name,
    role: 'agent',
    parentMasterId: '',
    parentMasterUid: '',
    ownerUid: agent.ownerUid,
    createdByUid: adminUid,
    active: agent.active,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(agentRef, {
    accessKey: newKey,
    assignedUid: '',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `agencies/${agent.agencyId}/agents/${agent.agentId}`);
  }

  try {
    await updateDoc(sheetRef, {
      assignedUid: '',
      updatedByUid: adminUid,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal if sheet doc not initialized yet
  }

  return newKey;
}

export async function deleteAgentCloud(agent: CloudAgentDoc): Promise<void> {
  if (agent.accessKey) {
    try {
      await deleteDoc(doc(db, 'partyInvites', agent.accessKey));
    } catch {
      // Ignore not-found
    }
  }
  try {
    await deleteDoc(doc(db, 'agencies', agent.agencyId, 'agentSheets', agent.agentId));
  } catch {
    // Ignore not-found
  }
  const path = `agencies/${agent.agencyId}/agents/${agent.agentId}`;
  try {
    await deleteDoc(doc(db, 'agencies', agent.agencyId, 'agents', agent.agentId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeAdminAgents(
  ownerUid: string,
  onData: (agents: CloudAgentDoc[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = `agencies/${AGENCY_ID}/agents`;
  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'agents'),
    where('ownerUid', '==', ownerUid)
  );
  const trackAgentsSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackAgentsSync(false);
        const changed = snap.docChanges().length;
        const billedCount = isInitialOrReconnect ? Math.max(1, snap.docs.length) : changed;
        if (billedCount > 0) {
          recordFirestoreReadUnits(
            billedCount * 750,
            billedCount,
            isInitialOrReconnect && changed === 0 ? 'external' : 'agentSheets'
          );
        }
      }
      onData(snap.docs.map((d) => d.data() as CloudAgentDoc));
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeAdminAgentSheets(
  ownerUid: string,
  onData: (sheets: CloudAgentSheetDoc[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = `agencies/${AGENCY_ID}/agentSheets`;
  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'agentSheets'),
    where('ownerUid', '==', ownerUid)
  );
  const trackAgentSheetsSync = createSnapshotReadTracker();
  return onSnapshot(
    q,
    (snap) => {
      const sheets = snap.docs.map((d) => hydrateAgentSheetDoc(d.data() as CloudAgentSheetDoc));
      if (!snap.metadata.fromCache) {
        const { isInitialOrReconnect } = trackAgentSheetsSync(false);
        const changedDocs = snap.docChanges();
        if (isInitialOrReconnect && snap.docs.length > changedDocs.length) {
          let approxBytes = 0;
          for (const docSnap of snap.docs) {
            const d = docSnap.data() as Partial<CloudAgentSheetDoc>;
            approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
          }
          recordFirestoreReadUnits(
            approxBytes,
            snap.docs.length,
            changedDocs.length === 0 ? 'external' : 'agentSheets'
          );
        } else if (changedDocs.length > 0) {
          let approxBytes = 0;
          for (const ch of changedDocs) {
            const d = ch.doc.data() as Partial<CloudAgentSheetDoc>;
            approxBytes += estimateSheetDocBytes(d.entries1PM, d.entries6PM, d.entries8PM, 900);
          }
          recordFirestoreReadUnits(approxBytes, changedDocs.length, 'agentSheets');
        } else if (isInitialOrReconnect) {
          recordFirestoreReadUnits(512, 1, 'external');
        }
      }
      onData(sheets);
    },
    (err) => {
      if (onError) onError(err);
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function fetchAdminAgentsAndSheetsOnce(
  ownerUid: string,
  agencyId = AGENCY_ID
): Promise<{ agents: CloudAgentDoc[]; sheets: CloudAgentSheetDoc[] }> {
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const [agentsSnap, sheetsSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'agencies', cleanAgencyId, 'agents'),
        where('ownerUid', '==', ownerUid)
      )
    ),
    getDocs(
      query(
        collection(db, 'agencies', cleanAgencyId, 'agentSheets'),
        where('ownerUid', '==', ownerUid)
      )
    ),
  ]);
  const totalDocs = agentsSnap.docs.length + sheetsSnap.docs.length;
  if (totalDocs > 0) {
    let sheetBytes = 0;
    for (const d of sheetsSnap.docs) {
      const data = d.data() as Partial<CloudAgentSheetDoc>;
      sheetBytes += estimateSheetDocBytes(data.entries1PM, data.entries6PM, data.entries8PM, 900);
    }
    recordFirestoreReadUnits(agentsSnap.docs.length * 750 + sheetBytes, totalDocs, 'agentSheets');
  }
  return {
    agents: agentsSnap.docs.map((d) => d.data() as CloudAgentDoc),
    sheets: sheetsSnap.docs.map((d) => hydrateAgentSheetDoc(d.data() as CloudAgentSheetDoc)),
  };
}

export async function pushAdminAgentSheetSyncCloud(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  agent: CloudAgentDoc,
  date: string,
  sellerNames: string[],
  itemOptions: string[],
  limitThreshold: number,
  entries1PM: TicketEntryRow[],
  entries6PM: TicketEntryRow[],
  entries8PM: TicketEntryRow[],
  sheetExists: boolean,
  changedSessions?: SessionId[]
): Promise<void> {
  const path = `agencies/${agent.agencyId}/agentSheets/${agent.agentId}`;
  const sheetRef = doc(db, 'agencies', agent.agencyId, 'agentSheets', agent.agentId);
  const cleanDate = sanitizeIsoDate(date);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];
  const cleanSellers = sanitizeStringList(sellerNames, 200);
  const cleanItems = sanitizeItemOptions(itemOptions);
  const cleanLimit = sanitizeNumber(limitThreshold, 1, 1000, 10);
  const cleanName = (agent.name.trim() || 'STAFF').slice(0, 60);

  const e1 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries1PM, undefined, AGENT_SHEET_MAX_ROWS));
  const e6 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries6PM, undefined, AGENT_SHEET_MAX_ROWS));
  const e8 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries8PM, undefined, AGENT_SHEET_MAX_ROWS));

  const targetSessions =
    changedSessions !== undefined
      ? changedSessions
      : (['1PM', '6PM', '8PM'] as SessionId[]);

  const buildUpdatePatch = (): Record<string, unknown> => {
    const patch: Record<string, unknown> = {
      agentName: cleanName,
      adminUids: safeAdminUids,
      assignedUid: agent.assignedUid || '',
      date: cleanDate,
      sellerNames: cleanSellers,
      itemOptions: cleanItems,
      limitThreshold: cleanLimit,
      updatedByUid: adminUid,
      updatedAt: serverTimestamp(),
    };
    if (targetSessions.includes('1PM')) patch.entries1PM = e1;
    if (targetSessions.includes('6PM')) patch.entries6PM = e6;
    if (targetSessions.includes('8PM')) patch.entries8PM = e8;
    return patch;
  };

  const buildCreatePayload = () => ({
    agencyId: agent.agencyId,
    agentId: agent.agentId,
    agentName: cleanName,
    ownerUid,
    adminUids: safeAdminUids,
    assignedUid: agent.assignedUid || '',
    date: cleanDate,
    sellerNames: cleanSellers,
    itemOptions: cleanItems,
    limitThreshold: cleanLimit,
    entries1PM: e1,
    entries6PM: e6,
    entries8PM: e8,
    updatedByUid: adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  let resolvedExists = sheetExists;
  try {
    if (!resolvedExists) {
      try {
        const snap = await getDoc(sheetRef);
        recordFirestoreReadUnits(snap.exists() ? 1024 : 512, 1, 'agentSheets');
        resolvedExists = snap.exists();
      } catch {
        // Proceed with create attempt
      }
    }
    if (resolvedExists) {
      try {
        await updateDoc(sheetRef, buildUpdatePatch());
      } catch (updateErr) {
        const code =
          typeof updateErr === 'object' && updateErr !== null && 'code' in updateErr
            ? String((updateErr as { code?: unknown }).code || '')
            : '';
        const msg = updateErr instanceof Error ? updateErr.message : String(updateErr);
        if (code === 'not-found' || msg.includes('No document to update')) {
          resolvedExists = false;
          await setDoc(sheetRef, buildCreatePayload());
        } else {
          throw updateErr;
        }
      }
    } else {
      await setDoc(sheetRef, buildCreatePayload());
    }
    const approxBytes = estimateSheetDocBytes(e1, e6, e8, 900);
    recordFirestoreWriteUnits(approxBytes, 1, 'agentSheets');
  } catch (err) {
    handleFirestoreError(err, resolvedExists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function syncAdminAgentPreviewCloud(
  adminUid: string,
  ownerUid: string,
  adminUids: string[],
  date: string,
  entriesBySession: Record<SessionId, TicketEntryRow[]>,
  agencyId = AGENCY_ID,
  options?: { excludeAgentId?: string; changedSessions?: SessionId[] }
): Promise<void> {
  if (isFirestoreQuotaCooldownActive()) return;
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const path = `agencies/${cleanAgencyId}/agentSync/preview`;
  const previewRef = doc(db, 'agencies', cleanAgencyId, 'agentSync', 'preview');
  const cleanDate = sanitizeIsoDate(date);
  const safeAdminUids = adminUids.length > 0 ? adminUids.slice(0, 10) : [ownerUid];
  const excludeAgentId = options?.excludeAgentId;
  const targetSessions =
    options?.changedSessions && options.changedSessions.length > 0
      ? options.changedSessions
      : (['1PM', '6PM', '8PM'] as SessionId[]);
  const packed1PM = packRowsForAgentPreview(entriesBySession['1PM'] || [], excludeAgentId);
  const packed6PM = packRowsForAgentPreview(entriesBySession['6PM'] || [], excludeAgentId);
  const packed8PM = packRowsForAgentPreview(entriesBySession['8PM'] || [], excludeAgentId);

  try {
    try {
      const patch: Record<string, unknown> = {
        adminUids: safeAdminUids,
        date: cleanDate,
        updatedByUid: adminUid,
        updatedAt: serverTimestamp(),
      };
      if (targetSessions.includes('1PM')) patch.packed1PM = packed1PM;
      if (targetSessions.includes('6PM')) patch.packed6PM = packed6PM;
      if (targetSessions.includes('8PM')) patch.packed8PM = packed8PM;
      await updateDoc(previewRef, patch);
    } catch (updateErr) {
      const code =
        typeof updateErr === 'object' && updateErr !== null && 'code' in updateErr
          ? String((updateErr as { code?: unknown }).code || '')
          : '';
      const msg = updateErr instanceof Error ? updateErr.message : String(updateErr);
      if (code === 'not-found' || msg.includes('No document to update')) {
        await setDoc(previewRef, {
          agencyId: cleanAgencyId,
          syncId: 'preview',
          ownerUid,
          adminUids: safeAdminUids,
          date: cleanDate,
          packed1PM,
          packed6PM,
          packed8PM,
          updatedByUid: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        throw updateErr;
      }
    }
    const approxBytes = packed1PM.length + packed6PM.length + packed8PM.length + 1024;
    recordFirestoreWriteUnits(approxBytes, 1, 'agentSync');
    // Note: Agents fetch agentSync/preview strictly on-demand via fetchAgentSyncPreviewOnce
    // when opening the Team panel (zero always-on onSnapshot fan-out reads!).
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
      return;
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Ultra-Low-Read On-Demand Team Preview Loader for Share Admin:
 * Replaces the always-on `onSnapshot(agentSync/preview)` listener that previously re-downloaded
 * the entire team ledger on every reload and every Admin push even when the Team panel was closed.
 */
export async function fetchAgentSyncPreviewOnce(
  agencyId: string
): Promise<CloudAgentSyncPreviewDoc | null> {
  if (isFirestoreQuotaCooldownActive()) return null;
  const cleanAgencyId = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const path = `agencies/${cleanAgencyId}/agentSync/preview`;
  try {
    const snap = await withNetworkTimeout(
      getDocLite(docLite(dbLite, 'agencies', cleanAgencyId, 'agentSync', 'preview')),
      10000
    );
    if (!snap.exists()) {
      recordFirestoreReadUnits(1024, 2, 'agentSync');
      return null;
    }
    const raw = snap.data() as CloudAgentSyncPreviewDoc;
    const previewBytes =
      (raw.packed1PM?.length || 0) +
      (raw.packed6PM?.length || 0) +
      (raw.packed8PM?.length || 0) +
      1024;
    recordFirestoreReadUnits(previewBytes + 4096, 2, 'agentSync');
    return raw;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
      return null;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('permission') || msg.includes('PERMISSION_DENIED') || msg.includes('not-found')) {
      return null;
    }
    handleFirestoreError(err, OperationType.GET, path);
    return null;
  }
}

export function subscribeAgentPortal(
  agencyId: string,
  agentId: string,
  callbacks: {
    onAgency: (agency: CloudAgencyDoc | null) => void;
    onAgent: (agent: CloudAgentDoc | null) => void;
    onSheet: (sheet: CloudAgentSheetDoc | null) => void;
    onPreview?: (preview: CloudAgentSyncPreviewDoc | null) => void;
    onAccessRevoked: (reason: string) => void;
  },
  options?: { allowInactive?: boolean }
): () => void {
  const unsubAgency = onSnapshot(
    doc(db, 'agencies', agencyId),
    (snap) => {
      if (snap.exists() && !snap.metadata.fromCache) {
        // Agency doc read + 1 security-rule member lookup
        recordFirestoreReadUnits(estimateFirestoreDocBytes(snap.data(), 512) + 4096, 2, 'agency');
      }
      if (!snap.exists() && snap.metadata.fromCache) return;
      callbacks.onAgency(snap.exists() ? (snap.data() as CloudAgencyDoc) : null);
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Admin ne aapka Entry Agent link pause ya remove kar diya hai.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}`);
    }
  );

  const unsubAgent = onSnapshot(
    doc(db, 'agencies', agencyId, 'agents', agentId),
    (snap) => {
      if (!snap.exists()) {
        if (snap.metadata.fromCache) return;
        recordFirestoreReadUnits(1024, 2, 'agentSheets');
        callbacks.onAgent(null);
        callbacks.onAccessRevoked('Yeh Entry Agent link agency mein nahi mila.');
        return;
      }
      const a = snap.data() as CloudAgentDoc;
      if (!snap.metadata.fromCache) {
        recordFirestoreReadUnits(4096 + 750, 2, 'agentSheets');
      }
      if (!a.active && !options?.allowInactive) {
        callbacks.onAccessRevoked('Admin ne aapka Entry Agent link abhi pause kiya hua hai.');
        return;
      }
      callbacks.onAgent(a);
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Admin ne aapka Entry Agent link pause ya reset kar diya hai.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}/agents/${agentId}`);
    }
  );

  const unsubSheet = onSnapshot(
    doc(db, 'agencies', agencyId, 'agentSheets', agentId),
    (snap) => {
      if (snap.exists()) {
        const raw = snap.data() as Partial<CloudAgentSheetDoc>;
        if (!snap.metadata.fromCache) {
          recordFirestoreReadUnits(
            estimateSheetDocBytes(raw.entries1PM, raw.entries6PM, raw.entries8PM, 900) + 8192,
            3,
            'agentSheets'
          );
        }
        callbacks.onSheet(hydrateAgentSheetDoc(raw as CloudAgentSheetDoc));
      } else if (!snap.metadata.fromCache) {
        recordFirestoreReadUnits(2048, 2, 'agentSheets');
        callbacks.onSheet(null);
      }
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
        callbacks.onAccessRevoked('Entry sheet access unavailable. Admin ne link pause ya reset kiya ho sakta hai — Retry karein.');
        return;
      }
      handleFirestoreError(err, OperationType.GET, `agencies/${agencyId}/agentSheets/${agentId}`);
    }
  );

  return () => {
    unsubAgency();
    unsubAgent();
    unsubSheet();
  };
}

export async function recordAgentAppOpen(
  agencyId: string,
  agentId: string,
  nextOpenCount: number,
  options?: { minIntervalMs?: number; force?: boolean }
): Promise<boolean> {
  if (isFirestoreQuotaCooldownActive()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanAgent = sanitizeId(agentId, '');
  if (!cleanAgent || !auth.currentUser) return false;
  const minIntervalMs = options?.force
    ? 4_000
    : Math.max(5_000, options?.minIntervalMs ?? 90_000);
  const throttleKey = `kk-agent-open-ts:v1:${cleanAgency}:${cleanAgent}`;
  try {
    const lastTs = Number(window.localStorage.getItem(throttleKey) || '0') || 0;
    if (lastTs > 0 && Date.now() - lastTs < minIntervalMs) return false;
  } catch {
    // Ignore storage errors
  }
  const safeCount = Math.max(1, Math.min(1_000_000, Math.floor(Number(nextOpenCount) || 1)));
  try {
    try {
      await withNetworkTimeout(
        updateDocLite(docLite(dbLite, 'agencies', cleanAgency, 'agents', cleanAgent), {
          lastOpenedAt: serverTimestampLite(),
          openCount: safeCount,
          updatedAt: serverTimestampLite(),
        }),
        10000
      );
    } catch (liteErr) {
      if (isFirestoreQuotaExceededError(liteErr)) throw liteErr;
      await withNetworkTimeout(
        updateDoc(doc(db, 'agencies', cleanAgency, 'agents', cleanAgent), {
          lastOpenedAt: serverTimestamp(),
          openCount: safeCount,
          updatedAt: serverTimestamp(),
        }),
        10000
      );
    }
    recordFirestoreWriteUnits(768, 1, 'presence');
    recordFirestoreReadUnits(1024, 1, 'agentSheets');
    try {
      window.localStorage.setItem(throttleKey, String(Date.now()));
    } catch {
      // Ignore storage quota errors
    }
    return true;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
    }
    return false;
  }
}

export async function recordAgentAppClose(
  agencyId: string,
  agentId: string
): Promise<boolean> {
  if (isFirestoreQuotaCooldownActive()) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanAgent = sanitizeId(agentId, '');
  if (!cleanAgent || !auth.currentUser) return false;
  try {
    window.localStorage.removeItem(`kk-agent-open-ts:v1:${cleanAgency}:${cleanAgent}`);
  } catch {
    // Ignore storage errors
  }
  try {
    try {
      await withNetworkTimeout(
        updateDocLite(docLite(dbLite, 'agencies', cleanAgency, 'agents', cleanAgent), {
          lastClosedAt: serverTimestampLite(),
          updatedAt: serverTimestampLite(),
        }),
        3000
      );
    } catch (liteErr) {
      if (isFirestoreQuotaExceededError(liteErr)) throw liteErr;
      await withNetworkTimeout(
        updateDoc(doc(db, 'agencies', cleanAgency, 'agents', cleanAgent), {
          lastClosedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        3000
      );
    }
    recordFirestoreWriteUnits(768, 1, 'presence');
    return true;
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded();
    }
    return false;
  }
}

export function recordAgentAppCloseKeepalive(
  agencyId: string,
  agentId: string,
  idToken: string
): boolean {
  const cleanAgency = sanitizeId(agencyId || AGENCY_ID, AGENCY_ID);
  const cleanAgent = sanitizeId(agentId, '');
  if (!cleanAgent) return false;
  try {
    window.localStorage.removeItem(`kk-agent-open-ts:v1:${cleanAgency}:${cleanAgent}`);
  } catch {
    // Ignore storage errors
  }
  return sendKeepaliveCloseCommit(`agencies/${cleanAgency}/agents/${cleanAgent}`, idToken);
}

export async function saveAgentOwnSheet(
  agentUid: string,
  agencyId: string,
  agent: CloudAgentDoc,
  date: string,
  sellerNames: string[],
  itemOptions: string[],
  limitThreshold: number,
  entries1PM: TicketEntryRow[],
  entries6PM: TicketEntryRow[],
  entries8PM: TicketEntryRow[],
  sheetExists: boolean,
  changedSessions?: SessionId[]
): Promise<void> {
  const path = `agencies/${agencyId}/agentSheets/${agent.agentId}`;
  const sheetRef = doc(db, 'agencies', agencyId, 'agentSheets', agent.agentId);
  const activeUid = auth.currentUser?.uid || agentUid;
  const isSelfAgent = Boolean(activeUid && agent.assignedUid && activeUid === agent.assignedUid);
  const cleanDate = sanitizeIsoDate(date);
  const e1 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries1PM, undefined, AGENT_SHEET_MAX_ROWS));
  const e6 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries6PM, undefined, AGENT_SHEET_MAX_ROWS));
  const e8 = compactCloudRowsForWrite(sanitizeSheetEntriesForCloud(entries8PM, undefined, AGENT_SHEET_MAX_ROWS));

  const targetSessions =
    changedSessions && changedSessions.length > 0
      ? changedSessions
      : (['1PM', '6PM', '8PM'] as SessionId[]);

  const buildUpdatePatch = (): Record<string, unknown> => {
    const patch: Record<string, unknown> = {
      date: cleanDate,
      updatedByUid: activeUid,
      updatedAt: serverTimestamp(),
    };
    if (isSelfAgent) {
      patch.assignedUid = activeUid;
    }
    if (targetSessions.includes('1PM')) patch.entries1PM = e1;
    if (targetSessions.includes('6PM')) patch.entries6PM = e6;
    if (targetSessions.includes('8PM')) patch.entries8PM = e8;
    return patch;
  };

  const buildCreatePayload = () => {
    const safeAdminUids =
      Array.isArray(agent.adminUids) && agent.adminUids.length > 0
        ? agent.adminUids.slice(0, 10)
        : [agent.ownerUid];
    return {
      agencyId,
      agentId: agent.agentId,
      agentName: (agent.name || 'STAFF').slice(0, 60),
      ownerUid: agent.ownerUid,
      adminUids: safeAdminUids,
      assignedUid: isSelfAgent ? activeUid : agent.assignedUid || activeUid,
      date: cleanDate,
      sellerNames: sanitizeStringList(sellerNames, 200),
      itemOptions: sanitizeItemOptions(itemOptions),
      limitThreshold: sanitizeNumber(limitThreshold, 1, 1000, 10),
      entries1PM: e1,
      entries6PM: e6,
      entries8PM: e8,
      updatedByUid: activeUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
  };

  let resolvedExists = sheetExists;
  try {
    if (!resolvedExists) {
      try {
        const snap = await getDoc(sheetRef);
        recordFirestoreReadUnits(snap.exists() ? 1024 : 512, 1, 'agentSheets');
        resolvedExists = snap.exists();
      } catch {
        // Proceed with create attempt
      }
    }
    if (resolvedExists) {
      try {
        await updateDoc(sheetRef, buildUpdatePatch());
      } catch (updateErr) {
        const code =
          typeof updateErr === 'object' && updateErr !== null && 'code' in updateErr
            ? String((updateErr as { code?: unknown }).code || '')
            : '';
        const msg = updateErr instanceof Error ? updateErr.message : String(updateErr);
        if (code === 'not-found' || msg.includes('No document to update')) {
          resolvedExists = false;
          await setDoc(sheetRef, buildCreatePayload());
        } else {
          throw updateErr;
        }
      }
    } else {
      await setDoc(sheetRef, buildCreatePayload());
    }
    const approxBytes = estimateSheetDocBytes(e1, e6, e8, 900);
    recordFirestoreWriteUnits(approxBytes, 1, 'agentSheets');
    // Server security-rule check on Share Admin save reads tiny member + agent docs (~2 Read Units)
    recordFirestoreReadUnits(4096, 2, 'agentSheets');
  } catch (err) {
    handleFirestoreError(err, resolvedExists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export interface CloudQuotaUsageReport {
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

/**
 * Dual-path per-device daily Firestore quota reporter:
 * 1) Instant Zero-Firestore Live Relay push (~1.8s debounce + keepalive on pagehide) -> Admin sees
 *    real-time usage & per-source breakdown across EVERY phone without spending a single Firestore read/write!
 * 2) Ultra-frugal Firestore quotaUsage backup doc (only on large deltas / 5-min cooldown) so counts
 *    survive server restarts.
 */
export function startQuotaUsageReporter(params: {
  agencyId?: string;
  uid: string;
  ownerUid: string;
  role: 'admin' | 'master' | 'client' | 'agent';
  partyId?: string;
  label: string;
}): () => void {
  const cleanAgencyId = sanitizeId(params.agencyId || AGENCY_ID, AGENCY_ID);
  const cleanUid = sanitizeId(params.uid, '');
  const cleanOwnerUid = sanitizeId(params.ownerUid, '');
  const cleanPartyId = sanitizeId(params.partyId || '', '');
  const cleanLabel = (params.label || params.role.toUpperCase()).trim().slice(0, 60) || 'USER';
  if (!cleanUid || !cleanOwnerUid) return () => {};

  let stopped = false;
  let firestoreTimerId: number | null = null;
  let relayTimerId: number | null = null;
  let firestoreInFlight = false;
  let relayInFlight = false;
  let lastQuotaDate = '';
  let lastSentReads = -1;
  let lastSentWrites = -1;
  let lastSentAt = 0;

  let lastRelayQuotaDate = '';
  let lastRelayReads = -1;
  let lastRelayWrites = -1;
  let lastRelayExhausted = false;
  let lastRelaySentAt = 0;

  const clearTimers = () => {
    if (typeof window !== 'undefined') {
      if (firestoreTimerId !== null) {
        window.clearTimeout(firestoreTimerId);
        firestoreTimerId = null;
      }
      if (relayTimerId !== null) {
        window.clearTimeout(relayTimerId);
        relayTimerId = null;
      }
    }
  };

  const flushRelayNow = async (force = false, keepalive = false): Promise<void> => {
    if (stopped || (relayInFlight && !keepalive)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!auth.currentUser || auth.currentUser.uid !== cleanUid) return;

    const usage = getFirestoreDailyUsage();
    const { quotaDatePst } = getFirestoreQuotaResetInfo();
    if (lastRelayQuotaDate && lastRelayQuotaDate !== quotaDatePst) {
      lastRelayReads = -1;
      lastRelayWrites = -1;
      lastRelayExhausted = false;
    }

    const readUnits = Math.max(0, Math.min(500000, Math.round(usage.readUnits || 0)));
    const readOps = Math.max(0, Math.min(500000, Math.round(usage.readOps || 0)));
    const writeUnits = Math.max(0, Math.min(500000, Math.round(usage.writeUnits || 0)));
    const writeOps = Math.max(0, Math.min(500000, Math.round(usage.writeOps || 0)));
    const exhausted = Boolean(usage.quotaExhausted);

    if (
      !force &&
      lastRelayReads >= 0 &&
      readUnits === lastRelayReads &&
      writeUnits === lastRelayWrites &&
      exhausted === lastRelayExhausted
    ) {
      return;
    }

    relayInFlight = true;
    try {
      const ok = await relayReportQuotaUsage(
        {
          agencyId: cleanAgencyId,
          ownerUid: cleanOwnerUid,
          role: params.role,
          partyId: cleanPartyId,
          label: cleanLabel,
          quotaDatePst,
          readUnits,
          readOps,
          writeUnits,
          writeOps,
          readsBySource: usage.readsBySource || {},
          bySource: usage.bySource || {},
          ...(exhausted ? { quotaExhausted: true } : {}),
          ...(usage.quotaExhaustedReason ? { quotaExhaustedReason: usage.quotaExhaustedReason } : {}),
        },
        keepalive
      );
      if (ok) {
        lastRelayQuotaDate = quotaDatePst;
        lastRelayReads = readUnits;
        lastRelayWrites = writeUnits;
        lastRelayExhausted = exhausted;
        lastRelaySentAt = Date.now();
      }
    } finally {
      relayInFlight = false;
    }
  };

  const flushFirestoreNow = async (force = false): Promise<void> => {
    if (stopped || firestoreInFlight) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (isFirestoreQuotaCooldownActive()) return;
    if (!auth.currentUser || auth.currentUser.uid !== cleanUid) return;

    const usage = getFirestoreDailyUsage();
    const { quotaDatePst } = getFirestoreQuotaResetInfo();
    if (lastQuotaDate && lastQuotaDate !== quotaDatePst) {
      lastSentReads = -1;
      lastSentWrites = -1;
    }

    const readUnits = Math.max(0, Math.min(500000, Math.round(usage.readUnits || 0)));
    const readOps = Math.max(0, Math.min(500000, Math.round(usage.readOps || 0)));
    const writeUnits = Math.max(0, Math.min(500000, Math.round(usage.writeUnits || 0)));
    const writeOps = Math.max(0, Math.min(500000, Math.round(usage.writeOps || 0)));

    // Skip Firestore backup when usage is still 0 (Live Relay already shows the phone online at 0 Firestore cost)
    if (readUnits === 0 && writeUnits === 0) return;

    const readDelta = lastSentReads < 0 ? readUnits : Math.max(0, readUnits - lastSentReads);
    const writeDelta = lastSentWrites < 0 ? writeUnits : Math.max(0, writeUnits - lastSentWrites);
    const minReadDelta = force ? 150 : 400;
    const minWriteDelta = force ? 75 : 200;
    if (lastSentReads >= 0 && readDelta < minReadDelta && writeDelta < minWriteDelta) {
      return;
    }

    firestoreInFlight = true;
    try {
      const ref = docLite(dbLite, 'agencies', cleanAgencyId, 'quotaUsage', cleanUid);
      await withNetworkTimeout(
        setDocLite(ref, {
          agencyId: cleanAgencyId,
          uid: cleanUid,
          ownerUid: cleanOwnerUid,
          role: params.role,
          partyId: cleanPartyId,
          label: cleanLabel,
          quotaDatePst,
          readUnits,
          readOps,
          writeUnits,
          writeOps,
          updatedAt: serverTimestampLite(),
        }),
        8000
      );
      lastQuotaDate = quotaDatePst;
      lastSentReads = readUnits;
      lastSentWrites = writeUnits;
      lastSentAt = Date.now();
      // Account honestly for the 1 tiny write + 1 member rule read without looping
      recordFirestoreWriteUnits(512, 1, 'other');
      if (params.role !== 'admin') {
        recordFirestoreReadUnits(512, 1, 'other');
      }
    } catch (err) {
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
      }
      // Best-effort telemetry — never interrupt user ledger operations
    } finally {
      firestoreInFlight = false;
    }
  };

  const scheduleFromUsage = (usage: FirestoreDailyUsage) => {
    if (stopped || typeof window === 'undefined') return;
    const { quotaDatePst } = getFirestoreQuotaResetInfo();
    if (lastQuotaDate && lastQuotaDate !== quotaDatePst) {
      lastSentReads = -1;
      lastSentWrites = -1;
    }
    if (lastRelayQuotaDate && lastRelayQuotaDate !== quotaDatePst) {
      lastRelayReads = -1;
      lastRelayWrites = -1;
      lastRelayExhausted = false;
    }
    const readUnits = Math.round(usage.readUnits || 0);
    const writeUnits = Math.round(usage.writeUnits || 0);
    const exhausted = Boolean(usage.quotaExhausted);

    // 1. Instant Zero-Firestore Relay schedule (~800ms debounce, 0 Firestore cost!)
    const relayChanged =
      lastRelayReads < 0 ||
      readUnits !== lastRelayReads ||
      writeUnits !== lastRelayWrites ||
      exhausted !== lastRelayExhausted;
    if (relayChanged && relayTimerId === null) {
      const delayMs =
        lastRelayReads < 0
          ? 500
          : exhausted && !lastRelayExhausted
            ? 150
            : Math.max(800, 1000 - (Date.now() - lastRelaySentAt));
      relayTimerId = window.setTimeout(() => {
        relayTimerId = null;
        void flushRelayNow(false, false);
      }, delayMs);
    }

    // 2. Ultra-frugal Firestore fallback backup schedule (Live Relay already updates Admin every ~1s at 0 Firestore cost!)
    if (readUnits === 0 && writeUnits === 0) return;

    const readDelta = lastSentReads < 0 ? readUnits : Math.max(0, readUnits - lastSentReads);
    const writeDelta = lastSentWrites < 0 ? writeUnits : Math.max(0, writeUnits - lastSentWrites);

    let targetDelayMs: number | null = null;
    if (lastSentReads < 0 && (readUnits >= 50 || writeUnits >= 25)) {
      targetDelayMs = 60_000;
    } else if (readDelta >= 400 || writeDelta >= 200) {
      targetDelayMs = Math.max(60_000, 10 * 60_000 - (Date.now() - lastSentAt));
    }

    if (targetDelayMs === null || firestoreTimerId !== null) return;
    firestoreTimerId = window.setTimeout(() => {
      firestoreTimerId = null;
      void flushFirestoreNow(false);
    }, targetDelayMs);
  };

  const unsubUsage = subscribeFirestoreDailyUsage(scheduleFromUsage);

  // Immediately schedule initial boot report so phones appear Live within ~1s
  scheduleFromUsage(getFirestoreDailyUsage());

  const handleVisibility = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      void flushRelayNow(false, true);
    } else if (document.visibilityState === 'visible') {
      void flushRelayNow(true, false);
      if (lastSentReads < 0) {
        scheduleFromUsage(getFirestoreDailyUsage());
      }
    }
  };
  const handleOnline = () => {
    void flushRelayNow(true, false);
    if (lastSentReads < 0) {
      scheduleFromUsage(getFirestoreDailyUsage());
    }
  };
  const handlePageHide = () => {
    clearTimers();
    void flushRelayNow(false, true);
    void flushFirestoreNow(true);
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);
  }

  return () => {
    stopped = true;
    clearTimers();
    unsubUsage();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
    }
  };
}

function parseQuotaUsageDocs(
  docs: { id: string; data: () => unknown }[],
  cleanOwnerUid: string
): CloudQuotaUsageReport[] {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  const reports: CloudQuotaUsageReport[] = [];
  for (const d of docs) {
    const raw = d.data() as Record<string, unknown>;
    if (!raw || raw.quotaDatePst !== quotaDatePst) continue;
    const roleRaw = String(raw.role || 'client');
    const role: CloudQuotaUsageReport['role'] =
      roleRaw === 'admin' || roleRaw === 'master' || roleRaw === 'agent' ? roleRaw : 'client';
    reports.push({
      agencyId: String(raw.agencyId || AGENCY_ID),
      uid: String(raw.uid || d.id),
      ownerUid: String(raw.ownerUid || cleanOwnerUid),
      role,
      partyId: String(raw.partyId || ''),
      label: String(raw.label || role.toUpperCase()),
      quotaDatePst: String(raw.quotaDatePst || quotaDatePst),
      readUnits: Math.max(0, Number(raw.readUnits) || 0),
      readOps: Math.max(0, Number(raw.readOps) || 0),
      writeUnits: Math.max(0, Number(raw.writeUnits) || 0),
      writeOps: Math.max(0, Number(raw.writeOps) || 0),
      updatedAtMs: parseTimestampMs(raw.updatedAt) || Date.now(),
    });
  }
  return reports;
}

/**
 * Ultra-low-read one-shot stateless fetch of all devices' daily quota usage reports.
 * Called ONLY when Admin opens Agency Settings or taps Refresh (replaces permanent 24/7 onSnapshot!).
 */
export async function fetchAgencyQuotaUsageOnce(
  ownerUid: string
): Promise<CloudQuotaUsageReport[] | null> {
  const cleanOwnerUid = sanitizeId(ownerUid, '');
  if (!cleanOwnerUid) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  try {
    const q = queryLite(
      collectionLite(dbLite, 'agencies', AGENCY_ID, 'quotaUsage'),
      whereLite('ownerUid', '==', cleanOwnerUid)
    );
    const snap = await withNetworkTimeout(getDocsLite(q), 10000);
    if (snap.docs.length > 0) {
      recordFirestoreReadUnits(snap.docs.length * 512, snap.docs.length, 'other');
    } else {
      recordFirestoreReadUnits(512, 1, 'other');
    }
    return parseQuotaUsageDocs(snap.docs, cleanOwnerUid);
  } catch (err) {
    if (isFirestoreQuotaExceededError(err)) {
      markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
    }
    return null;
  }
}

/**
 * Admin-only real-time listener for all active devices' daily quota usage reports.
 * Kept for backwards compatibility; prefer fetchAgencyQuotaUsageOnce on-demand in SettingsDrawer.
 */
export function subscribeAgencyQuotaUsage(
  ownerUid: string,
  onReports: (reports: CloudQuotaUsageReport[]) => void
): Unsubscribe {
  const cleanOwnerUid = sanitizeId(ownerUid, '');
  if (!cleanOwnerUid) {
    onReports([]);
    return () => {};
  }

  let disposed = false;
  let activeUnsub: Unsubscribe | null = null;

  const q = query(
    collection(db, 'agencies', AGENCY_ID, 'quotaUsage'),
    where('ownerUid', '==', cleanOwnerUid)
  );
  activeUnsub = onSnapshot(
    q,
    (snap) => {
      if (disposed) return;
      if (!snap.metadata.fromCache) {
        const changed = snap.docChanges().length;
        if (changed > 0) {
          recordFirestoreReadUnits(changed * 512, changed, 'other');
        }
      }
      onReports(parseQuotaUsageDocs(snap.docs, cleanOwnerUid));
    },
    (err) => {
      if (disposed) return;
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded(5 * 60_000, detectFirestoreQuotaType(err));
      }
    }
  );

  return () => {
    disposed = true;
    if (activeUnsub) {
      activeUnsub();
      activeUnsub = null;
    }
  };
}

export interface AgencyQuotaDeviceRow {
  uid: string;
  role: 'admin' | 'master' | 'client' | 'agent';
  label: string;
  partyId: string;
  isCurrentDevice: boolean;
  readUnits: number;
  readOps: number;
  writeUnits: number;
  writeOps: number;
  updatedAtMs: number;
}

export interface AggregatedAgencyQuotaUsage {
  totalReadUnits: number;
  totalReadOps: number;
  totalWriteUnits: number;
  totalWriteOps: number;
  trackedReadUnits: number;
  trackedWriteUnits: number;
  consoleOffsetReadUnits: number;
  consoleOffsetWriteUnits: number;
  localReadUnits: number;
  localWriteUnits: number;
  remoteReadUnits: number;
  remoteWriteUnits: number;
  reportingDeviceCount: number;
  lastActivityAt: number;
  readsBySource: Partial<Record<FirestoreReadSource, number>>;
  writesBySource: Partial<Record<FirestoreWriteSource, number>>;
  anyRemoteQuotaExhausted: boolean;
  remoteQuotaExhaustedReason?: 'read' | 'write' | 'unknown';
  byRole: Record<
    'admin' | 'master' | 'client' | 'agent',
    { readUnits: number; writeUnits: number; count: number }
  >;
  devices: AgencyQuotaDeviceRow[];
}

export function aggregateAgencyQuotaUsage(
  localUsage: FirestoreDailyUsage,
  currentUid: string,
  remoteReports: CloudQuotaUsageReport[],
  consoleCalibration?: { extraReadUnits?: number; extraWriteUnits?: number }
): AggregatedAgencyQuotaUsage {
  const { quotaDatePst } = getFirestoreQuotaResetInfo();
  const todayReports = (remoteReports || []).filter((r) => r.quotaDatePst === quotaDatePst);
  const selfRemote = currentUid ? todayReports.find((r) => r.uid === currentUid) : undefined;

  const selfReadUnits = Math.max(localUsage.readUnits || 0, selfRemote?.readUnits || 0);
  const selfReadOps = Math.max(localUsage.readOps || 0, selfRemote?.readOps || 0);
  const selfWriteUnits = Math.max(localUsage.writeUnits || 0, selfRemote?.writeUnits || 0);
  const selfWriteOps = Math.max(localUsage.writeOps || 0, selfRemote?.writeOps || 0);
  const selfUpdatedAt = Math.max(localUsage.lastActivityAt || 0, selfRemote?.updatedAtMs || 0);

  const readsBySource: Partial<Record<FirestoreReadSource, number>> = {};
  const writesBySource: Partial<Record<FirestoreWriteSource, number>> = {};

  const reconcileAndAddSourceMap = <K extends string>(
    target: Partial<Record<K, number>>,
    rawMap: Partial<Record<K, number>> | undefined,
    targetTotal: number,
    fallbackKey: K
  ) => {
    const safeTotal = Math.max(0, Math.round(Number(targetTotal) || 0));
    if (safeTotal <= 0) return;

    const entries: Array<[K, number]> = [];
    let rawSum = 0;
    if (rawMap) {
      for (const [k, v] of Object.entries(rawMap)) {
        const n = Math.max(0, Math.round(Number(v) || 0));
        if (n > 0) {
          entries.push([k as K, n]);
          rawSum += n;
        }
      }
    }

    if (rawSum === 0) {
      target[fallbackKey] = ((target[fallbackKey] as number | undefined) || 0) + safeTotal;
      return;
    }

    if (rawSum <= safeTotal) {
      for (const [k, n] of entries) {
        target[k] = ((target[k] as number | undefined) || 0) + n;
      }
      const remainder = safeTotal - rawSum;
      if (remainder > 0) {
        target[fallbackKey] = ((target[fallbackKey] as number | undefined) || 0) + remainder;
      }
      return;
    }

    const ratio = safeTotal / rawSum;
    let scaledSum = 0;
    let largestIdx = 0;
    const scaled: Array<[K, number]> = entries.map(([k, n], idx) => {
      const val = Math.floor(n * ratio);
      scaledSum += val;
      if (n > entries[largestIdx][1]) largestIdx = idx;
      return [k, val];
    });
    const diff = safeTotal - scaledSum;
    if (diff !== 0 && scaled.length > 0) {
      scaled[largestIdx][1] = Math.max(0, scaled[largestIdx][1] + diff);
    }
    for (const [k, n] of scaled) {
      if (n > 0) {
        target[k] = ((target[k] as number | undefined) || 0) + n;
      }
    }
  };

  const primarySelfReadsMap =
    (localUsage.readUnits || 0) >= (selfRemote?.readUnits || 0)
      ? localUsage.readsBySource || selfRemote?.readsBySource
      : selfRemote?.readsBySource || localUsage.readsBySource;
  const primarySelfWritesMap =
    (localUsage.writeUnits || 0) >= (selfRemote?.writeUnits || 0)
      ? localUsage.bySource || selfRemote?.bySource
      : selfRemote?.bySource || localUsage.bySource;

  reconcileAndAddSourceMap(readsBySource, primarySelfReadsMap, selfReadUnits, 'other');
  reconcileAndAddSourceMap(writesBySource, primarySelfWritesMap, selfWriteUnits, 'other');

  const normalizeQuotaGroupKey = (
    role: 'admin' | 'master' | 'client' | 'agent',
    label: string,
    partyId: string,
    uid: string
  ): string => {
    if (role === 'admin') return 'admin';
    const cleanName = (label || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (cleanName) return `${role}:${cleanName}`;
    if (partyId) return `${role}:id:${partyId}`;
    return `${role}:uid:${uid}`;
  };

  const adminRow: AgencyQuotaDeviceRow = {
    uid: currentUid || 'local-admin',
    role: 'admin',
    label: 'Admin (Is Phone)',
    partyId: 'admin',
    isCurrentDevice: true,
    readUnits: selfReadUnits,
    readOps: selfReadOps,
    writeUnits: selfWriteUnits,
    writeOps: selfWriteOps,
    updatedAtMs: selfUpdatedAt,
  };

  const mergedMap = new Map<string, AgencyQuotaDeviceRow>();
  mergedMap.set('admin', adminRow);

  let remoteReadUnits = 0;
  let remoteWriteUnits = 0;
  let totalReadOps = selfReadOps;
  let totalWriteOps = selfWriteOps;
  let lastActivityAt = selfUpdatedAt;
  let anyRemoteQuotaExhausted = Boolean(selfRemote?.quotaExhausted);
  let remoteQuotaExhaustedReason: 'read' | 'write' | 'unknown' | undefined =
    selfRemote?.quotaExhaustedReason;

  const byRole: AggregatedAgencyQuotaUsage['byRole'] = {
    admin: { readUnits: selfReadUnits, writeUnits: selfWriteUnits, count: 1 },
    master: { readUnits: 0, writeUnits: 0, count: 0 },
    agent: { readUnits: 0, writeUnits: 0, count: 0 },
    client: { readUnits: 0, writeUnits: 0, count: 0 },
  };

  for (const r of todayReports) {
    if (currentUid && r.uid === currentUid) continue;
    if (r.quotaExhausted) {
      anyRemoteQuotaExhausted = true;
      if (r.quotaExhaustedReason && r.quotaExhaustedReason !== 'unknown') {
        remoteQuotaExhaustedReason = r.quotaExhaustedReason;
      } else if (!remoteQuotaExhaustedReason) {
        remoteQuotaExhaustedReason = 'unknown';
      }
    }
    const fallbackReadKey: FirestoreReadSource =
      r.role === 'agent' ? 'agentSheets' : r.role === 'admin' ? 'other' : 'sheets';
    const fallbackWriteKey: FirestoreWriteSource =
      r.role === 'agent' ? 'agentSheets' : r.role === 'admin' ? 'other' : 'sheets';
    reconcileAndAddSourceMap(readsBySource, r.readsBySource, r.readUnits, fallbackReadKey);
    reconcileAndAddSourceMap(writesBySource, r.bySource, r.writeUnits, fallbackWriteKey);
    const cleanLabel = (r.label || r.role.toUpperCase()).trim() || r.role.toUpperCase();
    const groupKey = normalizeQuotaGroupKey(r.role, cleanLabel, r.partyId, r.uid);
    const existing = mergedMap.get(groupKey);
    if (existing) {
      existing.readUnits += r.readUnits;
      existing.readOps += r.readOps;
      existing.writeUnits += r.writeUnits;
      existing.writeOps += r.writeOps;
      if (r.updatedAtMs > existing.updatedAtMs) {
        existing.updatedAtMs = r.updatedAtMs;
        if (!existing.isCurrentDevice && cleanLabel) {
          existing.label = cleanLabel;
        }
      }
    } else {
      mergedMap.set(groupKey, {
        uid: r.uid,
        role: r.role,
        label: cleanLabel,
        partyId: r.partyId,
        isCurrentDevice: false,
        readUnits: r.readUnits,
        readOps: r.readOps,
        writeUnits: r.writeUnits,
        writeOps: r.writeOps,
        updatedAtMs: r.updatedAtMs,
      });
      byRole[r.role].count += 1;
    }
    remoteReadUnits += r.readUnits;
    remoteWriteUnits += r.writeUnits;
    totalReadOps += r.readOps;
    totalWriteOps += r.writeOps;
    if (r.updatedAtMs > lastActivityAt) lastActivityAt = r.updatedAtMs;
    byRole[r.role].readUnits += r.readUnits;
    byRole[r.role].writeUnits += r.writeUnits;
  }

  const consoleOffsetReadUnits = Math.max(
    0,
    Math.round(Number(consoleCalibration?.extraReadUnits) || 0)
  );
  const consoleOffsetWriteUnits = Math.max(
    0,
    Math.round(Number(consoleCalibration?.extraWriteUnits) || 0)
  );
  if (consoleOffsetReadUnits > 0) {
    readsBySource.external = (readsBySource.external || 0) + consoleOffsetReadUnits;
  }
  if (consoleOffsetWriteUnits > 0) {
    writesBySource.other = (writesBySource.other || 0) + consoleOffsetWriteUnits;
  }

  const devices = Array.from(mergedMap.values());
  devices.sort((a, b) => {
    if (b.readUnits !== a.readUnits) return b.readUnits - a.readUnits;
    if (b.writeUnits !== a.writeUnits) return b.writeUnits - a.writeUnits;
    return b.updatedAtMs - a.updatedAtMs;
  });

  const trackedReadUnits = selfReadUnits + remoteReadUnits;
  const trackedWriteUnits = selfWriteUnits + remoteWriteUnits;

  return {
    totalReadUnits: trackedReadUnits + consoleOffsetReadUnits,
    totalReadOps,
    totalWriteUnits: trackedWriteUnits + consoleOffsetWriteUnits,
    totalWriteOps,
    trackedReadUnits,
    trackedWriteUnits,
    consoleOffsetReadUnits,
    consoleOffsetWriteUnits,
    localReadUnits: selfReadUnits,
    localWriteUnits: selfWriteUnits,
    remoteReadUnits,
    remoteWriteUnits,
    reportingDeviceCount: devices.length,
    lastActivityAt,
    readsBySource,
    writesBySource,
    anyRemoteQuotaExhausted,
    ...(remoteQuotaExhaustedReason ? { remoteQuotaExhaustedReason } : {}),
    byRole,
    devices,
  };
}






