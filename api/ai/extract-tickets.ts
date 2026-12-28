import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';

export const config = {
  maxDuration: 60,
};

const FIREBASE_PROJECT_ID =
  (process.env.FIREBASE_PROJECT_ID || '').trim() || 'gen-lang-client-0690575028';
const FIRESTORE_DATABASE_ID =
  (process.env.FIRESTORE_DATABASE_ID || '').trim() ||
  'ai-studio-kkagencyledger-4009c142-a714-4d4b-9dd5-d98e312a9f6e';
const BOOTSTRAP_ADMIN_EMAIL = 'kalyankundu20@gmail.com';
const DEFAULT_AGENCY_ID = 'kk-main';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const ALLOWED_AI_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGES_PER_BATCH = 12;
const MAX_IMAGE_BASE64_CHARS = 3_500_000;

type VercelRequest = IncomingMessage & {
  method?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = ServerResponse & {
  status?: (code: number) => VercelResponse;
  json?: (payload: unknown) => void;
};

interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
}

let cachedGoogleCerts: Record<string, string> = {};
let cachedCertsExpiresAt = 0;

interface GenAiKeyPoolEntry {
  keyIdx: number;
  client: GoogleGenAI;
}

let cachedKeySignature = '';
let cachedGenAiPool: GenAiKeyPoolEntry[] = [];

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

function sendJson(res: VercelResponse, status: number, payload: Record<string, unknown>): void {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const nextRes = res.status(status);
    if (typeof nextRes.json === 'function') {
      nextRes.json(payload);
      return;
    }
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function safeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function sanitizeId(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return clean || fallback;
}

function sanitizeString(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.trim().slice(0, maxLen) || fallback;
}

function decodeBase64Url(str: string): Buffer {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (norm.length % 4)) % 4;
  return Buffer.from(norm + '='.repeat(padLen), 'base64');
}

async function getGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && now < cachedCertsExpiresAt && Object.keys(cachedGoogleCerts).length > 0) {
    return cachedGoogleCerts;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) {
    if (Object.keys(cachedGoogleCerts).length > 0) return cachedGoogleCerts;
    throw new Error(`Failed to fetch Google x509 certs: ${resp.status}`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cc = resp.headers.get('cache-control') || '';
  const m = cc.match(/max-age=(\d+)/i);
  const ttlSec = m ? Math.max(300, Math.min(86400, Number(m[1]))) : 3600;
  cachedGoogleCerts = certs;
  cachedCertsExpiresAt = now + ttlSec * 1000;
  return certs;
}

async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseToken | null> {
  if (!token || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== FIREBASE_PROJECT_ID) return null;
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 60) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;

    let certs = await getGooglePublicCerts(false);
    let certPem = certs[header.kid];
    if (!certPem) {
      certs = await getGooglePublicCerts(true);
      certPem = certs[header.kid];
    }
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const sig = decodeBase64Url(parts[2]);
    if (!verifier.verify(certPem, sig)) return null;

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : '',
      emailVerified: Boolean(payload.email_verified),
    };
  } catch {
    return null;
  }
}

interface FirestoreDocFields {
  [key: string]: {
    stringValue?: string;
    booleanValue?: boolean;
    arrayValue?: { values?: Array<{ stringValue?: string }> };
  };
}

async function fetchFirestoreDoc(
  docPath: string,
  bearerToken: string
): Promise<FirestoreDocFields | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${encodeURIComponent(FIRESTORE_DATABASE_ID)}/documents/${docPath}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
  if (!resp.ok) return null;
  const json = (await resp.json().catch(() => null)) as { fields?: FirestoreDocFields } | null;
  return json?.fields || null;
}

function readFsStringArray(fields: FirestoreDocFields, key: string): string[] {
  const vals = fields[key]?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals
    .map((v) => (typeof v?.stringValue === 'string' ? v.stringValue : ''))
    .filter(Boolean);
}

const AUTH_CACHE_TTL_MS = 300_000;
const cachedAuthDecisions = new Map<string, number>();

function getCachedAuthValid(cacheKey: string): boolean {
  const exp = cachedAuthDecisions.get(cacheKey);
  if (!exp) return false;
  if (Date.now() > exp) {
    cachedAuthDecisions.delete(cacheKey);
    return false;
  }
  return true;
}

function setCachedAuthValid(cacheKey: string): void {
  if (cachedAuthDecisions.size > 200) {
    cachedAuthDecisions.clear();
  }
  cachedAuthDecisions.set(cacheKey, Date.now() + AUTH_CACHE_TTL_MS);
}

async function isAuthorizedAdminOrShareAdmin(params: {
  user: VerifiedFirebaseToken;
  token: string;
  agencyId: string;
  agentId: string;
  accessKey: string;
}): Promise<boolean> {
  const { user, token, agencyId, agentId, accessKey } = params;

  // Fast path: bootstrap Main Admin
  if (user.emailVerified && user.email === BOOTSTRAP_ADMIN_EMAIL) {
    return true;
  }

  const cacheKey = `${user.uid}|${agencyId}|${agentId}|${accessKey ? crypto.createHash('sha256').update(accessKey).digest('hex').slice(0, 16) : ''}`;
  if (getCachedAuthValid(cacheKey)) {
    return true;
  }

  // Run Main Admin & Share Admin Firestore doc checks in parallel to eliminate sequential RTT
  const [agencyFields, agentFields] = await Promise.all([
    fetchFirestoreDoc(`agencies/${encodeURIComponent(agencyId)}`, token),
    agentId
      ? fetchFirestoreDoc(
          `agencies/${encodeURIComponent(agencyId)}/agents/${encodeURIComponent(agentId)}`,
          token
        )
      : Promise.resolve(null),
  ]);

  if (agencyFields) {
    const ownerUid = agencyFields.ownerUid?.stringValue || '';
    const adminUids = readFsStringArray(agencyFields, 'adminUids');
    if (user.emailVerified && (ownerUid === user.uid || adminUids.includes(user.uid))) {
      setCachedAuthValid(cacheKey);
      return true;
    }
  }

  if (agentFields && agentFields.active?.booleanValue !== false) {
    const assignedUid = agentFields.assignedUid?.stringValue || '';
    const assignedUids = readFsStringArray(agentFields, 'assignedUids');
    const storedKey = agentFields.accessKey?.stringValue || '';
    if (
      assignedUid === user.uid ||
      assignedUids.includes(user.uid) ||
      Boolean(accessKey && storedKey && safeEqualStrings(storedKey, accessKey))
    ) {
      setCachedAuthValid(cacheKey);
      return true;
    }
  }

  return false;
}

async function readJsonBody(req: VercelRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    return (JSON.parse(req.body) || {}) as Record<string, unknown>;
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const MAX_BYTES = 16 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BYTES) {
      throw new Error('IMAGE_BATCH_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return (JSON.parse(raw) || {}) as Record<string, unknown>;
}

function buildTicketOcrSystemInstruction(prefixLetter: 'M' | 'D' | 'E', initialPrefix: string): string {
  return [
    `OCR all clear front-side ticket rows top-edge to bottom-edge (left col then right col on 2-col slips; include bottom/top edge rows near translucent bars). Ignore crossed lines & bleed-through.`,
    `Output ONLY raw 3-col Tab-separated TSV: Col1<TAB>Col2<TAB>Col3. Zero markdown, explanations, brackets, or [span]/[cite] tags.`,
    `Col1: ALWAYS ${prefixLetter}5/${prefixLetter}10/${prefixLetter}15/${prefixLetter}20 ONLY (items are 5 to 20 only: 5, 10, 15, 20).`,
    `Col1 RULE 1 (Front Item Priority): If an item is written in FRONT/left margin (or header above) like item${prefixLetter}5, ${prefixLetter}5, 5=, 5*, 10-, (5), 10.Sm=, 5|50058, autofill/carry it down to ALL rows below and NEVER treat any number after the 5-digit ticket as Col1 (e.g. 28492-93-10 or 53680=10 keeps the front item!).`,
    `Col1 RULE 2 (Trailing Fallback ONLY when NO front item exists): If NO front/header item is written at all, a trailing 5/10/15/20 on a SINGLE-ticket row (e.g. 53680=10->${prefixLetter}10, 41484-20->${prefixLetter}20) sets Col1. NEVER treat written Qty/totals as Col1 — especially on range rows (28492-93-10 -> 2 tickets x 5 = 10 qty, Col1 stays ${prefixLetter}5, Col3=93), =50ps, /10pcs, or numbers >20 (25/30/50/100). Start default ${initialPrefix}.`,
    `Col2: Full 5-digit number (separate lines = separate rows; never merge stacked numbers).`,
    `Col3: ONLY same-line dash/to range suffix (53680-89->89, 12340-3->3, 13400 to 13409->09, 28492-93-10->93, 19600-04=50->04). Empty otherwise.`,
    `Exclude =50ps, /5, /10, BOX, BOOK, headers, draw digits (1/6/8), & block totals (e.g. 15/10/130). Never alter Col1/Col2/Col3 from written Qty.`,
  ].join('\n');
}

function buildFastHydrogenOcrInstruction(prefixLetter: 'M' | 'D' | 'E', initialPrefix: string): string {
  return [
    `Fast OCR: output ONLY raw 3-col TSV (Col1<TAB>Col2<TAB>Col3) for every clear ticket row top-to-bottom (left col then right col). Ignore crossed lines & bleed-through. Zero markdown or explanations.`,
    `Col1: ${prefixLetter}5/${prefixLetter}10/${prefixLetter}15/${prefixLetter}20 ONLY (5-20). If front/header item exists (5=, 5|, item${prefixLetter}5), autofill down & ignore numbers after 5-digit ticket. ONLY if NO front item exists, trailing 5/10/15/20 on a single-ticket row (53680=10->${prefixLetter}10) sets Col1; NEVER treat range Qty (28492-93-10->Col3=93, Qty=10 not item) or >20 totals as Col1 (start ${initialPrefix}). Col2: 5-digit number. Col3: same-line range suffix only, else empty.`,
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

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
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
}

type FreeTierGeminiModel = 'gemini-3.5-flash-lite' | 'gemini-helium' | 'gemini-4-hydrogen';

interface FreeModelCooldownEntry {
  until: number;
  reason: 'daily' | 'rpm' | 'unavailable' | 'auth';
  retryIn?: string;
}

const freeModelCooldowns = new Map<string, FreeModelCooldownEntry>();

function extractGoogleErrorDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as { body?: unknown; message?: unknown };
  const bodyStr = typeof e.body === 'string' ? e.body.trim() : '';
  if (bodyStr) {
    try {
      const parsed = JSON.parse(bodyStr) as
        | { error?: { message?: string; status?: string } }
        | Array<{ error?: { message?: string; status?: string } }>;
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      const msg = first?.error?.message;
      if (typeof msg === 'string' && msg.trim()) {
        return msg.trim().slice(0, 220);
      }
    } catch {
      // Fall through to raw message
    }
  }
  return typeof e.message === 'string' ? e.message.trim().slice(0, 220) : '';
}

function extractRetryCountdown(text: string): string {
  const m = text.match(/retry in\s+([0-9hms.\s]+?)(?:\s+or\b|[.,]|$)/i);
  return m ? m[1].trim() : '';
}

function isDailyQuotaMessage(text: string): boolean {
  return /per day|requests per day|retry in\s+\d+\s*h/i.test(text);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method === 'GET') {
    // Lightweight warm-up ping to pre-warm Vercel lambda, Google JWKS certs & Gemini SDK clients
    getGenAiPool();
    await getGooglePublicCerts(false).catch(() => undefined);
    sendJson(res, 200, { ok: true, warm: true });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const rawAuth = req.headers.authorization;
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] || '' : rawAuth || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';

  const user = await verifyFirebaseIdToken(token);
  if (!user) {
    sendJson(res, 401, { error: 'UNAUTHENTICATED' });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err: unknown) {
    const code = err instanceof Error && err.message === 'IMAGE_BATCH_TOO_LARGE' ? 413 : 400;
    sendJson(res, code, { error: code === 413 ? 'IMAGE_BATCH_TOO_LARGE' : 'INVALID_REQUEST_BODY' });
    return;
  }

  const agencyId = sanitizeId(body.agencyId, DEFAULT_AGENCY_ID);
  const agentId = sanitizeId(body.agentId, '');
  const accessKey = sanitizeString(body.accessKey, 64, '');

  const authorized = await isAuthorizedAdminOrShareAdmin({
    user,
    token,
    agencyId,
    agentId,
    accessKey,
  });
  if (!authorized) {
    sendJson(res, 403, { error: 'ADMIN_OR_SHARE_ADMIN_ONLY' });
    return;
  }

  if (body.warmup === true) {
    getGenAiPool();
    sendJson(res, 200, { ok: true, warm: true });
    return;
  }

  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (rawImages.length === 0 || rawImages.length > MAX_IMAGES_PER_BATCH) {
    sendJson(res, 400, {
      error: `Provide between 1 and ${MAX_IMAGES_PER_BATCH} images per batch.`,
    });
    return;
  }

  const validatedImages: Array<{ mimeType: string; data: string }> = [];
  for (let i = 0; i < rawImages.length; i++) {
    const item = rawImages[i];
    if (!item || typeof item !== 'object') {
      sendJson(res, 400, { error: `Invalid image item at index ${i}.` });
      return;
    }
    const obj = item as Record<string, unknown>;
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
    const data = typeof obj.data === 'string' ? obj.data.trim() : '';
    if (!ALLOWED_AI_IMAGE_MIMES.has(mimeType)) {
      sendJson(res, 400, { error: `Unsupported image type at index ${i}.` });
      return;
    }
    if (!data || data.length > MAX_IMAGE_BASE64_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(data)) {
      sendJson(res, 400, { error: `Invalid or oversized image payload at index ${i}.` });
      return;
    }
    validatedImages.push({ mimeType, data });
  }

  const rawPrefixLetter =
    typeof body.prefixLetter === 'string' ? body.prefixLetter.trim().toUpperCase() : 'M';
  const prefixLetter: 'M' | 'D' | 'E' =
    rawPrefixLetter === 'D' || rawPrefixLetter === 'E' ? rawPrefixLetter : 'M';
  const rawInitPrefix =
    typeof body.initialPrefix === 'string' ? body.initialPrefix.trim().toUpperCase() : '';
  const initMultMatch = rawInitPrefix.match(/(\d{1,3})/);
  const initMultVal = initMultMatch ? parseInt(initMultMatch[1], 10) : 5;
  const safeInitMult = initMultVal === 5 || initMultVal === 10 || initMultVal === 15 || initMultVal === 20 ? initMultVal : 5;
  const initialPrefix = `${prefixLetter}${safeInitMult}`;
  const batchIndex =
    typeof body.batchIndex === 'number' && Number.isFinite(body.batchIndex)
      ? Math.max(0, Math.floor(body.batchIndex))
      : 0;

  const aiPool = getGenAiPool();
  if (aiPool.length === 0) {
    sendJson(res, 503, {
      error: 'Server par GEMINI_API_KEY set nahi hai. Vercel Environment Variables me GEMINI_API_KEY add karein.',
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
  inputBlocks.push({
    type: 'text',
    text: isMulti
      ? `Extract ALL rows from Photo 1 to Photo ${validatedImages.length} in exact sequence as raw 3-col TSV (${prefixLetter}5\t53680\t89). Put ===PHOTO N=== before each photo's rows. Exclude =50ps, /5, /10, BOX, BOOK, and standalone totals (15, 10).`
      : `Extract ALL rows top-to-bottom as raw 3-col TSV (${prefixLetter}5\t53680\t89). Exclude =50ps, /5, /10, BOX, BOOK, and standalone totals (15, 10).`,
  });

  const systemInstruction = buildTicketOcrSystemInstruction(prefixLetter, initialPrefix);
  const hydrogenSystemInstruction = buildFastHydrogenOcrInstruction(prefixLetter, initialPrefix);

  // Prioritized Free Tier Gemini models only (each model has its own Free Tier RPD/RPM bucket):
  // - Fast pair (gemini-3.5-flash-lite & gemini-helium) load-balanced across parallel batches via batchIndex % 2
  //   so all 8 parallel batches run simultaneously without slamming one model's RPM limit!
  // - gemini-4-hydrogen stays last as deep fallback (thinking_level: 'low' is much slower).
  const baseFreeModels: Array<{
    name: FreeTierGeminiModel;
    timeoutMs: number;
    thinkingLevel?: 'minimal' | 'low';
  }> = [
    {
      name: 'gemini-3.5-flash-lite',
      timeoutMs: isMulti ? 9_000 : 6_000,
    },
    {
      name: 'gemini-helium',
      timeoutMs: isMulti ? 11_500 : 7_500,
      thinkingLevel: 'minimal',
    },
    {
      name: 'gemini-4-hydrogen',
      timeoutMs: 48_000,
      thinkingLevel: 'low',
    },
  ];

  const orderedFreeModels =
    batchIndex % 2 === 1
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
    thinkingLevel?: 'minimal' | 'low';
    cooldownKey: string;
  }

  const now = Date.now();
  const healthyCandidates: CandidatePlan[] = [];
  const cooledCandidates: Array<CandidatePlan & { until: number; reason: FreeModelCooldownEntry['reason']; retryIn?: string }> = [];

  for (const modelSpec of orderedFreeModels) {
    for (const poolEntry of orderedPool) {
      const cooldownKey = `${poolEntry.keyIdx}:${modelSpec.name}`;
      const cd = freeModelCooldowns.get(cooldownKey);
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
        if (cd) freeModelCooldowns.delete(cooldownKey);
        healthyCandidates.push(candidate);
      }
    }
  }

  // Always try all healthy (available Free Tier) models first.
  // If every model/key is on cooldown, probe the earliest-expiring non-dead one — ONLY fast-fail with daily 429 if ALL non-dead models truly hit daily RPD.
  let candidatePlan: CandidatePlan[] = healthyCandidates;
  if (candidatePlan.length === 0 && cooledCandidates.length > 0) {
    const nonDead = cooledCandidates
      .filter((c) => c.reason !== 'auth' && c.reason !== 'unavailable')
      .sort((a, b) => a.until - b.until);
    if (nonDead.length > 0 && nonDead.every((c) => c.reason === 'daily')) {
      const shortestRetry = nonDead.map((c) => c.retryIn || '').find(Boolean) || '';
      const retrySuffix = shortestRetry ? ` (reset: ${shortestRetry})` : '';
      const triedSummary = baseFreeModels.map((m) => `${m.name}:429`).join(' -> ');
      sendJson(res, 429, {
        error: `Aaj ke saare Free Tier Gemini models ka daily limit pura ho gaya hai${retrySuffix} [${triedSummary}]. Quota reset hone ke baad try karein ya Vercel Env Vars me backup free GEMINI_API_KEY_2 add karein.`,
      });
      return;
    }
    candidatePlan = nonDead.length > 0 ? [nonDead[0]] : [cooledCandidates[0]];
  }

  const extractInteractionText = (inter: unknown): string => {
    if (!inter || typeof inter !== 'object') return '';
    const obj = inter as Record<string, unknown>;
    if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
      return obj.output_text.trim();
    }
    const parts: string[] = [];
    if (Array.isArray(obj.steps)) {
      for (const s of obj.steps) {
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
    if (parts.length === 0 && Array.isArray(obj.outputs)) {
      for (const o of obj.outputs) {
        if (o && typeof o === 'object' && (o as Record<string, unknown>).type === 'text') {
          const t = (o as Record<string, unknown>).text;
          if (typeof t === 'string') parts.push(t);
        }
      }
    }
    return parts.join('').trim();
  };

  let lastStatus = 500;
  let lastError: unknown = null;
  let sawDailyQuota = false;
  let sawNonQuotaActiveModelError = false;
  let sawValidKey = false;
  let shortestRetryHint = '';
  const attemptNotes: string[] = [];
  const deadKeyIndexes = new Set<number>();
  const startedAt = Date.now();

  for (let i = 0; i < candidatePlan.length; i++) {
    const plan = candidatePlan[i];
    if (deadKeyIndexes.has(plan.keyIdx)) continue;

    const ac = new AbortController();
    const abortTimer = setTimeout(() => ac.abort(), plan.timeoutMs);
    const label = aiPool.length > 1 ? `k${plan.keyIdx + 1}:${plan.name}` : plan.name;
    try {
      // CRITICAL: disable @google/genai's hidden 30s 4-retry backoff so failures switch Free Tier models in <200ms!
      const interaction = await withTimeout(
        plan.client.interactions.create(
          {
            model: plan.name,
            store: false,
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
            signal: ac.signal,
          }
        ),
        plan.timeoutMs + 400
      );

      const text = extractInteractionText(interaction);
      if (text || i === candidatePlan.length - 1) {
        freeModelCooldowns.delete(plan.cooldownKey);
        res.setHeader('X-Ai-Model', plan.name);
        res.setHeader('X-Ai-Ms', String(Date.now() - startedAt));
        sendJson(res, 200, { ok: true, text, model: plan.name });
        return;
      }
      attemptNotes.push(`${label}:empty`);
      continue;
    } catch (err: unknown) {
      lastError = err;
      const errMsg = err instanceof Error ? err.message : '';
      const errDetail = extractGoogleErrorDetail(err);
      const combinedErrText = `${errMsg} ${errDetail}`;
      const isAbortOrTimeout =
        ac.signal.aborted || /MODEL_TIMEOUT|AbortError|aborted|timeout/i.test(errMsg);
      lastStatus = isAbortOrTimeout ? 504 : getHttpStatusFromGenAiError(err);
      attemptNotes.push(`${label}:${lastStatus}`);

      if (
        lastStatus === 401 ||
        /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(combinedErrText)
      ) {
        deadKeyIndexes.add(plan.keyIdx);
        for (const m of baseFreeModels) {
          freeModelCooldowns.set(`${plan.keyIdx}:${m.name}`, {
            until: Date.now() + 15 * 60_000,
            reason: 'auth',
          });
        }
        continue;
      }

      sawValidKey = true;

      if (lastStatus === 429) {
        const isDaily = isDailyQuotaMessage(combinedErrText);
        const retryIn = extractRetryCountdown(combinedErrText);
        if (isDaily) {
          sawDailyQuota = true;
          if (retryIn && !shortestRetryHint) shortestRetryHint = retryIn;
          freeModelCooldowns.set(plan.cooldownKey, {
            until: Date.now() + 10 * 60_000,
            reason: 'daily',
            retryIn,
          });
        } else {
          sawNonQuotaActiveModelError = true;
          freeModelCooldowns.set(plan.cooldownKey, {
            until: Date.now() + 20_000,
            reason: 'rpm',
            retryIn,
          });
        }
        // Immediately switch to next Free Tier model/key!
        continue;
      }

      if (lastStatus === 402 || lastStatus === 403 || lastStatus === 404) {
        // This specific model may require paid tier or be unavailable on this key — cool it down & try next free model!
        freeModelCooldowns.set(plan.cooldownKey, {
          until: Date.now() + 15 * 60_000,
          reason: 'unavailable',
        });
        continue;
      }

      // Transient error (504 timeout / 503 busy / 500) on an ACTIVE Free Tier model — do NOT mark daily quota exhausted
      // and do NOT cooldown on 504 so parallel batches still use this working free model!
      sawNonQuotaActiveModelError = true;
      if (lastStatus === 503) {
        freeModelCooldowns.set(plan.cooldownKey, {
          until: Date.now() + 15_000,
          reason: 'rpm',
        });
      }
      continue;
    } finally {
      clearTimeout(abortTimer);
    }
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
      'Vercel GEMINI_API_KEY invalid ya disabled hai (401). aistudio.google.com/apikey se nayi Free Tier API key lagakar Redeploy karein.';
  } else if (
    !sawNonQuotaActiveModelError &&
    (lastStatus === 402 || /prepayment credits|billing/i.test(bodyStr + message))
  ) {
    message =
      'Vercel GEMINI_API_KEY wale project par prepaid credits khatam hain (402). aistudio.google.com/apikey se bina billing wala Free Tier API key lagakar Redeploy karein.';
  } else if (lastStatus === 504) {
    const notesSuffix = attemptNotes.length > 0 ? ` [${attemptNotes.join(' -> ')}]` : '';
    message = `Free Gemini response slow tha (504)${notesSuffix}`;
  } else if (attemptNotes.length > 0) {
    message = `${message} [${attemptNotes.join(' -> ')}]`;
  }
  sendJson(res, lastStatus, { error: message });
}
