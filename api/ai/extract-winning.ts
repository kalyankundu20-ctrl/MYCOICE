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
const MAX_IMAGES_PER_BATCH = 4;
const MAX_IMAGE_BASE64_CHARS = 4_000_000;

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

function sanitizeId(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return clean || fallback;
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

async function isAuthorizedMainAdmin(params: {
  user: VerifiedFirebaseToken;
  token: string;
  agencyId: string;
}): Promise<boolean> {
  const { user, token, agencyId } = params;
  if (user.emailVerified && user.email === BOOTSTRAP_ADMIN_EMAIL) {
    return true;
  }
  const agencyFields = await fetchFirestoreDoc(`agencies/${encodeURIComponent(agencyId)}`, token);
  if (agencyFields) {
    const ownerUid = agencyFields.ownerUid?.stringValue || '';
    const adminUids = readFsStringArray(agencyFields, 'adminUids');
    if (user.emailVerified && (ownerUid === user.uid || adminUids.includes(user.uid))) {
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
  const authorized = await isAuthorizedMainAdmin({ user, token, agencyId });
  if (!authorized) {
    sendJson(res, 403, { error: 'ADMIN_ONLY' });
    return;
  }

  const rawImages = Array.isArray(body.images) ? body.images : [];
  if (rawImages.length === 0 || rawImages.length > MAX_IMAGES_PER_BATCH) {
    sendJson(res, 400, {
      error: `Provide 1 or ${MAX_IMAGES_PER_BATCH} result chart photos.`,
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

  const ai = getGenAiClient();
  if (!ai) {
    sendJson(res, 503, {
      error: 'Server par GEMINI_API_KEY set nahi hai. Vercel Environment Variables me GEMINI_API_KEY add karein.',
    });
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
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Cache-Control', 'no-cache, no-transform');
                res.setHeader('X-Accel-Buffering', 'no');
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
            sendJson(res, 200, { ok: true, text: completedFallbackText.trim() });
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
