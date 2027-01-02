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
  const highAccuracy = body.highAccuracy === true;
  const verifyHint =
    typeof body.verifyHint === 'string' ? body.verifyHint.trim().slice(0, 400) : '';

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
  const auditSuffix = verifyHint ? `\nVERIFY AUDIT: ${verifyHint}` : '';
  inputBlocks.push({
    type: 'text',
    text: isMulti
      ? `Extract EVERY valid row (one row per line!) from the VERY TOP edge to bottom of EVERY image (Photo 1 through Photo ${validatedImages.length}) in exact order — NEVER skip Photo 1, line 1, repeating-digit tickets (11111 — 5!), or the row right above a horizontal total divider line ("${prefixLetter}⑤ 23391 / ${prefixLetter}⑤ 20133 / —— / 10" -> BOTH rows!). Mentally rotate sideways slips upright and read EVERY row's left prefix fresh ("-10-73389-89-10" -> ${prefixLetter}10\t73389\t; left bracket "5| 61917-18-10" -> ${prefixLetter}5\t61917\t18 and autofill "77887-88-10" -> ${prefixLetter}5\t77887\t88!). CRITICAL: ALWAYS SKIP any 5-digit number crossed out with horizontal/diagonal/X pen lines through the middle of its digits (output ~~06657~~ + clean 06657 as ONLY ONE row!). Verify row totals sum to any bottom total (Tb=45, To=60, —— / 45, —— / 10, BOOK —— / 415 even if cursive "4" looks like "H"!) and NEVER turn trailing range total-qty (=20, =10, -10, -20 on "61917-18-10" / "⑤ 48575-578=20") into the prefix! ALWAYS keep ALL 3 digits of 3-digit range suffixes followed by a dash/equals total qty ("${prefixLetter}⑤ 31100 - 120 - 105" -> "${prefixLetter}5\t31100\t120" since 21×5=105 — NEVER drop 120 or shorten 120 to 20!; "10000 - 020 - 105" -> "020", "50730 - 740 - 55" -> "740"). Watch cursive "=" between range suffix and total qty ("${prefixLetter}5-31940-49=50" / "49250" -> "${prefixLetter}5\t31940\t49"). Keep separate lines separate, IGNORE standalone draw-time digits (1, 6, 8) and the word BOOK itself (NOT its rows or total!). Under each ===PHOTO 1=== ... ===PHOTO ${validatedImages.length}=== section, if that photo shows one clear written bottom total sum (including plain underlined bottom-right "45" / "415"), end with ONE line "TOTAL=<N>". Output raw 3-col TSV (${prefixLetter}5\t42770\t74), strictly 3 columns only.`
      : `Extract EVERY valid row (one row per line!) from the VERY TOP edge to bottom as raw 3-col TSV (${prefixLetter}5\t42770\t74) — NEVER skip line 1, repeating-digit tickets (11111 — 5!), shadowed clean numbers, or the row directly above a horizontal divider line ("${prefixLetter}⑤ 23391 / ${prefixLetter}⑤ 20133 / —— / 10" -> BOTH rows!). Mentally rotate sideways slips upright and read EVERY row's left prefix fresh ("-10-73389-89-10" -> ${prefixLetter}10\t73389\t; left bracket "5| 61917-18-10" -> ${prefixLetter}5\t61917\t18 and autofill "77887-88-10" -> ${prefixLetter}5\t77887\t88!). CRITICAL: ALWAYS SKIP any 5-digit number crossed out with horizontal/diagonal/X pen lines through the middle of its digits (output ~~06657~~ + clean 06657 as ONLY ONE row!). Verify sum(ticket_count×prefix) matches any bottom total (Tb=45, To=60, —— / 45, —— / 10, BOOK —— / 415 even if cursive "4" looks like "H"!) in BOTH directions (missing row or dropped range if sum < total, wrong prefix/range-qty if sum ≠ total!). NEVER turn trailing range total-qty (=20, =10, -10, -20 on "61917-18-10" / "⑤ 48575-578=20") into the prefix! ALWAYS keep ALL 3 digits of 3-digit range suffixes followed by a dash/equals total qty ("${prefixLetter}⑤ 31100 - 120 - 105" -> "${prefixLetter}5\t31100\t120" since 21×5=105 — NEVER drop 120 or shorten 120 to 20!; "10000 - 020 - 105" -> "020", "50730 - 740 - 55" -> "740"). Watch cursive "=" between range suffix and total qty ("${prefixLetter}5-31940-49=50" / "49250" -> "${prefixLetter}5\t31940\t49"). Keep separate lines separate, IGNORE standalone draw-time digits (1, 6, 8). Strictly 3 columns only. Exclude =50ps, /5, /10, the words BOX/BOOK (NEVER skip the ticket rows or total beside BOOK!), and totals. If one clear written bottom sum total is shown (including plain underlined bottom-right "45" / "415", NOT draw-time 1/6/8), add one final line "TOTAL=<N>".${auditSuffix}`,
  });

  const systemInstruction = buildTicketOcrSystemInstruction(prefixLetter, initialPrefix);
  const hydrogenSystemInstruction = buildFastHydrogenOcrInstruction(prefixLetter, initialPrefix);

  // Prioritized Free Tier Gemini models:
  // - gemini-helium (Gemini 4 Flash) ALWAYS primary for highest handwriting accuracy + 1-2s streaming speed!
  // - gemini-4-hydrogen (Gemini 4 Hydrogen, low thinking) second as high-accuracy hedge/overflow.
  // - gemini-3.5-flash-lite strictly last emergency fallback (never races against gemini-helium so sloppy lite output never aborts accurate OCR).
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
        freeModelCooldowns.set(`${plan.keyIdx}:${m.name}`, {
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
        freeModelCooldowns.set(plan.cooldownKey, {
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
        freeModelCooldowns.set(plan.cooldownKey, {
          until: Date.now() + rpmCooldownMs,
          reason: 'rpm',
          retryIn,
        });
      }
      return;
    }

    if (lastStatus === 402 || lastStatus === 403 || lastStatus === 404) {
      freeModelCooldowns.set(plan.cooldownKey, {
        until: Date.now() + 15 * 60_000,
        reason: 'unavailable',
      });
      return;
    }

    sawNonQuotaActiveModelError = true;
    if (lastStatus === 503) {
      freeModelCooldowns.set(plan.cooldownKey, {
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
      freeModelCooldowns.delete(plan.cooldownKey);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Ai-Model', plan.name);
      res.setHeader('X-Ai-Ms', String(Date.now() - startedAt));
      if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
        (res as unknown as { flushHeaders: () => void }).flushHeaders();
      }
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

  // Phase 1: Hedged streaming race ONLY across Gemini 4 models (gemini-helium primary, gemini-4-hydrogen hedge).
  // gemini-3.5-flash-lite stays strictly in Phase 2 fallback so it never cancels an accurate gemini-helium read.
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

    // Primary errored or returned empty before secondary started -> kick off secondary immediately!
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

    // If BOTH fast models succeeded cleanly with empty text, the photo has no ticket numbers — return immediately!
    if (fastEmptyCount >= 2) {
      sendJson(res, 200, { ok: true, text: '', model: primaryPlan.name });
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
        sendJson(res, 200, { ok: true, text: '', model: plan.name });
        return;
      }
    }
  }

  // Phase 2: Sequential streaming failover for any extra API keys or bounded gemini-4-hydrogen fallback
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
      sendJson(res, 200, { ok: true, text: '', model: plan.name });
      return;
    }
  }

  if (fastEmptyCount > 0 && !lastError) {
    sendJson(res, 200, { ok: true, text: '' });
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
