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
let cachedGenAiClient: GoogleGenAI | null = null;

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

function getGenAiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!cachedGenAiClient) {
    cachedGenAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedGenAiClient;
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
    `Col1: ALWAYS ${prefixLetter}5/${prefixLetter}10/${prefixLetter}15/${prefixLetter}20 from explicit prefix before - / = * _to space (5*65871->${prefixLetter}5, 5=51510->${prefixLetter}5, 10-87986->${prefixLetter}10, (5)->${prefixLetter}5, 10.Sm=->${prefixLetter}10) or trailing 53680=10->${prefixLetter}10 / "12000 M5". Carry down above row when omitted (start ${initialPrefix}).`,
    `Col2: Full 5-digit number (separate lines = separate rows; never merge stacked numbers).`,
    `Col3: ONLY same-line dash/to range suffix (53680-89->89, 12340-3->3, 13400 to 13409->09, 19600-04=50->04). Empty otherwise.`,
    `Exclude =50ps, /5, /10, BOX, BOOK, headers, draw digits (1/6/8), & block totals (e.g. 15/10). Never alter Col1/Col2/Col3 from written Qty.`,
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

let flashLiteCooldownUntil = 0;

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
        return msg.trim().slice(0, 180);
      }
    } catch {
      // Fall through to raw message
    }
  }
  return typeof e.message === 'string' ? e.message.trim().slice(0, 180) : '';
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method === 'GET') {
    // Lightweight warm-up ping to pre-warm Vercel lambda, Google JWKS certs & Gemini SDK client
    getGenAiClient();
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
    getGenAiClient();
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

  const ai = getGenAiClient();
  if (!ai) {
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
  const skipFlashLite = Date.now() < flashLiteCooldownUntil;
  const modelPlan: Array<{
    name: 'gemini-3.5-flash-lite' | 'gemini-helium';
    timeoutMs: number;
    thinkingLevel?: 'minimal';
  }> = skipFlashLite
    ? [
        {
          name: 'gemini-helium',
          timeoutMs: isMulti ? 11_000 : 7_500,
          thinkingLevel: 'minimal',
        },
        {
          name: 'gemini-3.5-flash-lite',
          timeoutMs: isMulti ? 8_000 : 5_500,
        },
      ]
    : [
        {
          // Omit thinking_level & max_output_tokens on gemini-3.5-flash-lite (minimal thinking is default)
          name: 'gemini-3.5-flash-lite',
          timeoutMs: isMulti ? 8_000 : 5_500,
        },
        {
          name: 'gemini-helium',
          timeoutMs: isMulti ? 10_500 : 7_500,
          thinkingLevel: 'minimal',
        },
      ];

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
  const attemptNotes: string[] = [];
  const startedAt = Date.now();

  for (const plan of modelPlan) {
    const ac = new AbortController();
    const abortTimer = setTimeout(() => ac.abort(), plan.timeoutMs);
    try {
      // CRITICAL: disable @google/genai's hidden 30s 4-retry backoff so failures switch models in <200ms!
      const interaction = await withTimeout(
        ai.interactions.create(
          {
            model: plan.name,
            store: false,
            system_instruction: systemInstruction,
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
      if (text || plan === modelPlan[modelPlan.length - 1]) {
        if (plan.name === 'gemini-3.5-flash-lite') {
          flashLiteCooldownUntil = 0;
        }
        res.setHeader('X-Ai-Model', plan.name);
        res.setHeader('X-Ai-Ms', String(Date.now() - startedAt));
        sendJson(res, 200, { ok: true, text, model: plan.name });
        return;
      }
      attemptNotes.push(`${plan.name}:empty`);
      continue;
    } catch (err: unknown) {
      lastError = err;
      const errMsg = err instanceof Error ? err.message : '';
      const isAbortOrTimeout =
        ac.signal.aborted || /MODEL_TIMEOUT|AbortError|aborted|timeout/i.test(errMsg);
      lastStatus = isAbortOrTimeout ? 504 : getHttpStatusFromGenAiError(err);
      attemptNotes.push(`${plan.name}:${lastStatus}`);
      if (
        plan.name === 'gemini-3.5-flash-lite' &&
        (lastStatus === 404 || lastStatus === 429 || lastStatus === 503 || lastStatus === 504)
      ) {
        flashLiteCooldownUntil = Date.now() + 60_000;
      }
      // Auth/billing/permission failures won't be fixed by switching models — fail fast
      if (lastStatus === 401 || lastStatus === 402 || lastStatus === 403) {
        break;
      }
      // On timeout, 429 (separate model quota bucket), 404, 500 -> immediately try fallback model
      continue;
    } finally {
      clearTimeout(abortTimer);
    }
  }

  const errObj = lastError as { body?: unknown; message?: unknown } | null;
  const bodyStr = typeof errObj?.body === 'string' ? errObj.body : '';
  const detail = extractGoogleErrorDetail(lastError);
  let message = detail || 'AI photo extraction failed.';
  if (lastStatus === 402 || /prepayment credits|billing/i.test(bodyStr + message)) {
    message =
      'Vercel GEMINI_API_KEY wale project par prepaid credits khatam hain (402). aistudio.google.com/apikey se bina billing wala Free Tier API key lagakar Redeploy karein.';
  } else if (
    lastStatus === 401 ||
    /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(bodyStr + message)
  ) {
    message =
      'Vercel GEMINI_API_KEY invalid ya disabled hai (401). aistudio.google.com/apikey se nayi Free Tier API key lagakar Redeploy karein.';
  } else if (attemptNotes.length > 0) {
    message = `${message} [${attemptNotes.join(' -> ')}]`;
  }
  sendJson(res, lastStatus, { error: message });
}
