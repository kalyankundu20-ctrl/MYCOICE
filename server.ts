import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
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

interface RelayAgencyBucket {
  agency: RelayAgencyMeta;
  agents: Record<string, RelayAgentRecord>;
  sheets: Record<string, RelayAgentSheet>;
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
  }, 400);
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
    };
    store.agencies[agencyId] = bucket;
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
      if (candidate.assignedUid && candidate.assignedUid === user.uid) {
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

  const uidMatches = Boolean(matched.assignedUid && matched.assignedUid === user.uid);
  const keyMatches = Boolean(accessKeyInput && matched.accessKey && safeEqualStrings(matched.accessKey, accessKeyInput));
  const adminMatches = isAuthorizedAdmin(user, bucket);

  if (!uidMatches && !keyMatches && !adminMatches) {
    return { ok: false, status: 403, error: 'UNAUTHORIZED_AGENT' };
  }

  // Bind verified Firebase uid when authenticated with a valid accessKey
  if (keyMatches && !adminMatches && matched.assignedUid !== user.uid) {
    matched.assignedUid = user.uid;
    matched.updatedAtMs = Date.now();
    schedulePersist();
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
  };
}

// ---------------------------------------------------------------------------
// Real-Time Subscribers (WebSocket + SSE Broadcast Hub)
// ---------------------------------------------------------------------------
interface RelaySubscriber {
  role: 'admin' | 'agent';
  agencyId: string;
  agentId?: string;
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

// ---------------------------------------------------------------------------
// Express App + API Routes
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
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
      const nextAssignedUid = sanitizeId(a.assignedUid, '') || prev?.assignedUid || '';
      const nextName = sanitizeString(a.name, 60, prev?.name || 'SHARE ADMIN');
      bucket.agents[agentId] = {
        agencyId,
        agentId,
        name: nextName,
        ownerUid: nextOwnerUid,
        adminUids: bucket.agency.adminUids,
        active: nextActive,
        accessKey: nextAccessKey,
        assignedUid: nextAssignedUid,
        updatedAtMs: now,
      };
      if (prev && prev.active && !nextActive) {
        broadcastToAgent(agencyId, agentId, {
          type: 'relay:agent-paused',
          reason: 'Admin ne aapka Share Admin link pause kar diya hai.',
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
          broadcastToAgent(agencyId, existingId, {
            type: 'relay:agent-paused',
            reason: 'Admin ne aapka Share Admin link remove kar diya hai.',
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
  }

  res.json({
    ok: true,
    sheets: Object.values(bucket.sheets),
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
  const nextSheet: RelayAgentSheet = {
    agencyId,
    agentId: agent.agentId,
    agentName: agent.name,
    ownerUid: agent.ownerUid || bucket.agency.ownerUid,
    adminUids: bucket.agency.adminUids,
    assignedUid: agent.assignedUid || user.uid,
    date: incomingDate || bucket.agency.date,
    sellerNames: prev?.sellerNames?.length ? prev.sellerNames : bucket.agency.sellerNames,
    itemOptions: prev?.itemOptions?.length ? prev.itemOptions : bucket.agency.itemOptions,
    limitThreshold: prev?.limitThreshold || bucket.agency.limitThreshold || 10,
    entries1PM: !prev || changedSessions.includes('1PM') ? sanitizeRows(body.entries1PM) : prev.entries1PM,
    entries6PM: !prev || changedSessions.includes('6PM') ? sanitizeRows(body.entries6PM) : prev.entries6PM,
    entries8PM: !prev || changedSessions.includes('8PM') ? sanitizeRows(body.entries8PM) : prev.entries8PM,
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
    app.use(express.static(distDir, { index: false }));
    app.get(/^(?!\/api\/).*/, (_req: Request, res: Response) => {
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
        const role = msg.role === 'admin' ? 'admin' : 'agent';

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
  });
}

void startServer();
