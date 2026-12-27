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
const MAX_IMAGES_PER_BATCH = 6;
const MAX_IMAGE_BASE64_CHARS = 3_000_000;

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

const AUTH_CACHE_TTL_MS = 60_000;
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
    `Extract ALL dark, sharp, left-to-right front-side 5-digit lottery ticket rows (handwritten slips, cards, chat). STRICTLY IGNORE faint/gray/mirror-reversed bleed-through ink from paper back and crossed-out rows (use rewritten fix). For 2-column slips read full LEFT column top-to-bottom then RIGHT column.`,
    `Output ONLY raw TSV: Col1<TAB>Col2<TAB>Col3 (no markdown/headers). On ANY row showing a written total/qty (-5,-10,-15,=50pich,=30piss,=20,=50, or space qty like "68809-809 5"), ALWAYS append <TAB>TotalQty as Col4 (e.g. E/5=58870=8879=50pich->${prefixLetter}5\t58870\t8879\t50; m10-19600-04=50->${prefixLetter}10\t19600\t04\t50; M-5 58876-876-5->${prefixLetter}5\t58876\t\t5; M-5 71876-878-15->${prefixLetter}5\t71876\t878\t15).`,
    `Col1 ONLY ${prefixLetter}5/${prefixLetter}10/${prefixLetter}15/${prefixLetter}20 (never 1/2/3/4/25/30/50/100). Explicit leading/circled prefix ALWAYS wins (E/5=,M/10=,D/20=,S/5=,10.Sm=,10sem=,10m=,5),20-). Never carry previous mult when a new prefix is written. If NO leading prefix on a single ticket, check after number (12000 M5, 53680=10/-10/10) or standalone mult directly below bare number -> Col3 EMPTY. Autofill missing Col1 from previous row (default ${initialPrefix}).`,
    `Col2: exact 5-digit number — watch Indian handwriting carefully: crossed-bar 7 is 7 (NOT 2!), closed loop without downward tail is 0 (NOT 9!). CRITICAL MATH CHECK on every "START - END - QTY" line: verify (end-start+1)*mult=QTY! If QTY===mult (e.g. "58876-876-5", "68809-809 5"), it is a SINGLE ticket where Start's last 3 digits MUST EQUAL End — if they disagree (e.g. "58826" vs "876"), re-read the crossed 7/digit so Start matches End ("58876") and leave Col3 EMPTY!`,
    `Col3: 2–4 digit range suffix on SAME line ONLY when end>start (53680-89->89, 45896+97->97, 58870=8879=50pich->8879, 55454-455=10->455, 13400 to 13409->09, 95200-19-50->19, 19600-04=50->04). Cursive "=" often looks like "2"/"z": on RANGE lines ("19600-04=50" looks like "04250") NEVER fuse or drop Col3 — split suffix (Col3) + TotalQty (Col4) matching (end-start+1)*mult=TotalQty; on SINGLE lines ("5=43509=5" looks like "25") leave Col3 EMPTY. Leave Col3 EMPTY for single tickets (including same-end like 58876-876-5), right-hand qty tallies (-5,-10,-15,-20,=10,=20), and last-line grand totals (5=22010 = 135).`,
    `Exclude draw times (1,6,8), standalone totals (=135,=240,=50ps,140 Book,Total=110pis,/5,/10,BOX,BOOK), dates, times, names, headers.`,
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
  inputBlocks.push({
    type: 'text',
    text: `Extract ONLY dark front-side ticket rows as raw TSV (${prefixLetter}5\t53680\t89). Ignore bleed-through & crossed-out lines. Watch crossed 7 vs 2. Always append <TAB>TotalQty as Col4 on lines showing qty (-5,-10,-15,=50) and verify (end-start+1)*mult=TotalQty.`,
  });

  const systemInstruction = buildTicketOcrSystemInstruction(prefixLetter, initialPrefix);
  const modelPlan: Array<{
    name: 'gemini-3.5-flash-lite' | 'gemini-helium';
    stream: boolean;
    timeoutMs: number;
    firstTokenTimeoutMs?: number;
    thinkingLevel?: 'minimal' | 'low';
  }> = [
    { name: 'gemini-3.5-flash-lite', stream: true, timeoutMs: 4_500, firstTokenTimeoutMs: 2_400 },
    { name: 'gemini-helium', stream: true, timeoutMs: 5_500, firstTokenTimeoutMs: 4_000, thinkingLevel: 'minimal' },
    { name: 'gemini-3.5-flash-lite', stream: false, timeoutMs: 6_500 },
  ];
  let lastStatus = 500;
  let lastError: unknown = null;
  let streamStarted = false;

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

  for (const plan of modelPlan) {
    let useDeterministic = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const isHelium = plan.name === 'gemini-helium';
      const generationConfig = useDeterministic
        ? {
            ...(isHelium ? {} : { temperature: 0 }),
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
          const firstTokenDeadline =
            Date.now() + (plan.firstTokenTimeoutMs ?? plan.timeoutMs);
          const iterator = stream[Symbol.asyncIterator]();

          try {
            while (true) {
              const msLeft = firstTokenDeadline - Date.now();
              if (!streamStarted && msLeft <= 0) {
                throw new Error('MODEL_TIMEOUT');
              }
              const remainingMs = streamStarted ? 8_000 : msLeft;
              const step = await withTimeout(iterator.next(), remainingMs);
              if (step.done) break;
              const rawEvent = step.value;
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
                  res.statusCode = 200;
                  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                  res.setHeader('Cache-Control', 'no-cache, no-transform');
                  res.setHeader('X-Accel-Buffering', 'no');
                  (res as ServerResponse & { flushHeaders?: () => void }).flushHeaders?.();
                }
                res.write(deltaText);
                emittedChars += deltaText.length;
              } else if (emittedChars === 0) {
                const snap = extractCompletedText(evObj);
                if (snap) completedFallbackText = snap;
              }
            }
          } catch (streamLoopErr) {
            void iterator.return?.().catch(() => undefined);
            throw streamLoopErr;
          }

          if (streamStarted) {
            res.end();
            return;
          }
          if (completedFallbackText.trim()) {
            sendJson(res, 200, { ok: true, text: completedFallbackText.trim() });
            return;
          }
          // Stream yielded 0 chars — fall through to next fast model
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
        if (text || plan === modelPlan[modelPlan.length - 1]) {
          sendJson(res, 200, { ok: true, text });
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
        // Auth/billing failures won't be fixed by switching models — fail fast
        if (lastStatus === 401 || lastStatus === 402 || lastStatus === 403) {
          break;
        }
        // Otherwise (timeout, 404, 429, 500, stream issue) immediately try next step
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
      : 'AI photo extraction failed.';
  if (lastStatus === 402 || /prepayment credits|billing/i.test(bodyStr + message)) {
    message =
      'Vercel GEMINI_API_KEY wale project par prepaid credits khatam hain (402). aistudio.google.com/apikey se bina billing wala Free Tier API key lagakar Redeploy karein.';
  } else if (
    lastStatus === 401 ||
    /ACCOUNT_STATE_INVALID|API_KEY_INVALID|UNAUTHENTICATED/i.test(bodyStr + message)
  ) {
    message =
      'Vercel GEMINI_API_KEY invalid ya disabled hai (401). aistudio.google.com/apikey se nayi Free Tier API key lagakar Redeploy karein.';
  }
  sendJson(res, lastStatus, { error: message });
}
