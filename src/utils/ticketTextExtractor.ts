/**
 * Instant deterministic ticket text extractor & AI-output sanitizer.
 *
 * Strictly enforces the 3-column tab-separated format (Excel / Google Sheets ready):
 *   Col 1 (Prefix):  M5 / M10 / M15 / M20 ... (configurable prefix letter, default 'M')
 *   Col 2 (Number):  5-digit ticket number
 *   Col 3 (Range):   Trailing range suffix (e.g. 89, 09, 455) OR completely empty
 *
 * Zero network calls — runs in < 5ms for instant text extraction and guarantees
 * clean post-processed output for Gemini Vision photo batches.
 */

export type TicketPrefixLetter = 'M' | 'D' | 'E';

export interface ExtractedTicketRow {
  prefix: string; // e.g. 'M5', 'M10'
  number: string; // 5-digit string e.g. '53680'
  range: string; // e.g. '89', '09', '455', or ''
  sellerName?: string; // Optional detected seller name (uppercase)
}

export interface TicketExtractionResult {
  rows: ExtractedTicketRow[];
  tsv: string;
  lastPrefix: string;
  skippedLines: number;
  detectedSellers: string[];
  lastSellerName: string;
}

const VALID_MULTIPLIERS = new Set([5, 10, 15, 20]);

const STANDARD_QTY_TOKENS = new Set([5, 10, 15, 20, 25, 30, 40, 50, 100]);

/**
 * Compute shortest clean range suffix (at least 2 digits) when given a 5-digit start & full 5-digit end.
 * Example:
 *   ('13400', '13409') -> '09'
 *   ('86705', '86709') -> '09'
 *   ('55454', '55455') -> '55'
 *   ('13490', '13505') -> '505'
 * If rawEnd is already a short suffix (2-4 digits like '89', '09', '455'), preserve it as-is.
 */
export function normalizeRangeSuffix(
  start5: string,
  rawEnd: string,
  allowLargeMultipleOf5 = false
): string {
  const cleanEnd = rawEnd.replace(/\D/g, '');
  if (!cleanEnd || !/^\d{5}$/.test(start5)) return '';

  const startInt = parseInt(start5, 10);

  // Full 5-digit end number: e.g. 13400 to 13409 -> '09'
  if (cleanEnd.length === 5) {
    const endInt = parseInt(cleanEnd, 10);
    if (endInt <= startInt || endInt - startInt > 999) return '';
    // Find first differing digit index
    let diffIdx = 0;
    while (diffIdx < 5 && start5[diffIdx] === cleanEnd[diffIdx]) {
      diffIdx++;
    }
    // Keep at least last 2 digits (e.g. '09' instead of '9')
    const sliceStart = Math.min(diffIdx, 3);
    return cleanEnd.slice(sliceStart);
  }

  // 1-digit suffix (e.g. 12340-3 -> '3', 12345-9 -> '9', 12345-3 -> '3' wrapping to 12353)
  if (cleanEnd.length === 1) {
    if (cleanEnd === start5[4]) return '';
    return cleanEnd;
  }

  // 2-4 digit suffix
  if (cleanEnd.length >= 2 && cleanEnd.length <= 4) {
    const prefixPart = start5.slice(0, 5 - cleanEnd.length);
    const candidateStr = prefixPart + cleanEnd;
    const endInt = parseInt(candidateStr, 10);
    if (endInt > startInt && endInt - startInt <= 999) {
      // Reject slip grand totals accidentally read into Col3 (e.g. "5=22010 = 135" -> delta 125, %5===0)
      if (
        !allowLargeMultipleOf5 &&
        cleanEnd.length === 3 &&
        !cleanEnd.startsWith('0') &&
        parseInt(cleanEnd, 10) % 5 === 0 &&
        endInt - startInt > 29
      ) {
        return '';
      }
      return cleanEnd;
    }
    // Handle genuine boundary wrap like 13495-05 -> 13505 or 13490-09 -> 13509 (small delta <= 19, leading '0')
    if (cleanEnd.length === 2 && cleanEnd.startsWith('0')) {
      const wrapped = endInt + 100;
      if (wrapped > startInt && wrapped - startInt <= 19) {
        return cleanEnd;
      }
    }
    return '';
  }

  return '';
}

/**
 * Exact ticket count for a normalized 5-digit start & 1-5 digit range suffix (inclusive).
 * Example: ('58870', '8879') -> 10, ('12340', '3') -> 4, ('12345', '3') -> 9, ('13495', '05') -> 11.
 */
export function getRangeTicketCount(start5: string, normRange: string): number {
  const cleanEnd = normRange.replace(/\D/g, '');
  if (!/^\d{5}$/.test(start5) || cleanEnd.length < 1 || cleanEnd.length > 5) return 1;
  const startInt = parseInt(start5, 10);
  if (cleanEnd.length === 5) {
    const endInt = parseInt(cleanEnd, 10);
    return endInt > startInt && endInt - startInt <= 999 ? endInt - startInt + 1 : 1;
  }
  if (cleanEnd.length === 1) {
    const startLast = parseInt(start5[4], 10);
    const endLast = parseInt(cleanEnd, 10);
    if (endLast === startLast) return 1;
    const diff = endLast > startLast ? endLast - startLast : endLast + 10 - startLast;
    return diff + 1;
  }
  const prefixPart = start5.slice(0, 5 - cleanEnd.length);
  const candidateInt = parseInt(prefixPart + cleanEnd, 10);
  if (candidateInt > startInt && candidateInt - startInt <= 999) {
    return candidateInt - startInt + 1;
  }
  if (cleanEnd.length === 2 && cleanEnd.startsWith('0')) {
    const wrapped = candidateInt + 100;
    if (wrapped > startInt && wrapped - startInt <= 19) {
      return wrapped - startInt + 1;
    }
  }
  return 1;
}

/**
 * Total quantity (ticket_count × multiplier) for a single extracted 3-column row.
 */
export function getTicketRowQty(row: ExtractedTicketRow): number {
  const mult = parseInt((row.prefix || '').replace(/\D/g, ''), 10) || 5;
  const tickets = row.range ? getRangeTicketCount(row.number, row.range) : 1;
  return tickets * mult;
}

/**
 * Recover a genuine range suffix ONLY when handwritten "=" between a range suffix and total qty
 * gets glued into a single 4-7 digit token (e.g. "m10 - 19600 - 04 = 50" -> "04250" or "0450")
 * that normalizeRangeSuffix() already rejected. Never alters the row's Item/prefix.
 */
function recoverGluedRangeToken(
  start5: string,
  rawEnd: string,
  currentPrefix: string
): string {
  const clean = rawEnd.replace(/\D/g, '');
  if (!/^\d{5}$/.test(start5) || clean.length < 4 || clean.length > 7) return '';
  const currentMult = parseInt(currentPrefix.replace(/\D/g, ''), 10) || 5;

  // Prefer cursive "=" misread as "2" (e.g. "04" + "2" + "50" = "04250"), then direct glue ("04" + "50" = "0450")
  const sepModes: Array<'2' | ''> = ['2', ''];
  for (const sep of sepModes) {
    for (const suffixLen of [2, 3]) {
      const sepStart = suffixLen;
      const qtyStart = sep ? sepStart + 1 : sepStart;
      if (qtyStart >= clean.length) continue;
      if (sep && clean[sepStart] !== sep) continue;

      const suffix = clean.slice(0, suffixLen);
      const qtyStr = clean.slice(qtyStart);
      if (qtyStr.length < 2 || qtyStr.length > 4 || qtyStr.startsWith('0')) continue;
      const totalQty = parseInt(qtyStr, 10);
      if (!Number.isFinite(totalQty) || totalQty < 10 || totalQty % 5 !== 0) continue;

      const normRange = normalizeRangeSuffix(start5, suffix);
      if (!normRange) continue;
      const count = getRangeTicketCount(start5, normRange);
      if (count < 2 || count > 50) continue;

      if (count * currentMult === totalQty) {
        return normRange;
      }
    }
  }
  return '';
}

function isLikelyQuantityNotRange(
  start5: string,
  token: string,
  lineMult: number,
  separator: string
): boolean {
  const clean = token.replace(/\D/g, '');
  if (!clean) return true;

  // Explicit leading zero like '05' or '09' is always a range suffix (e.g. 18706-09)
  if (clean.length >= 2 && clean.startsWith('0')) {
    return false;
  }

  // '=' or '/' after a 5-digit number is quantity, never a range
  if (separator === '=' || separator === '/') {
    return true;
  }

  const val = parseInt(clean, 10);
  if (!Number.isFinite(val) || val < 0) return true;

  // Single-digit '-5' after dash is always quantity 5, or val === lastDigit, or space-separated draw time (1/6/8)
  if (clean.length === 1) {
    const lastDigit = parseInt(start5[4], 10);
    if (val === lastDigit) return true;
    if (separator === ' ' && (val === 1 || val === 6 || val === 8)) {
      return true;
    }
    if (val === 5 && (separator === '-' || separator === ' ' || lineMult === 5 || val < lastDigit)) {
      return true;
    }
    return false;
  }

  // Standard quantity suffix like '-5', '-10', '-15', '-20', '-25', '-50', '-100'
  if ((clean.length === 2 || clean.length === 3) && STANDARD_QTY_TOKENS.has(val)) {
    const startLast2 = parseInt(start5.slice(3), 10);
    // If suffix <= start's last 2 digits (e.g. 53680-10 where 10 <= 80), it's a quantity!
    if (clean.length === 2 && val <= startLast2) return true;
    // Dash/TSV 2-digit ranges ending in 30/40 (e.g. "5-79520-40", "M5\t79520\t40", "79510-30") are genuine ticket ranges
    if (
      separator === '-' &&
      clean.length === 2 &&
      (val === 30 || val === 40) &&
      val !== lineMult &&
      val > startLast2 &&
      val - startLast2 <= 29
    ) {
      return false;
    }
    // Space-separated standard qty after 5-digit number (e.g. "10 12000 10", "5 12000 50") is qty, never range
    if (separator === ' ' && (val === lineMult || val >= 20 || val - startLast2 > 9)) {
      return true;
    }
    // Standard qty token with gap > 9 (e.g. 53600-10, 53602-10, 53600-50, 53600-100) is qty, never range
    if (val >= 10 && (val === lineMult || val - startLast2 > 9)) {
      return true;
    }
  }

  return false;
}

function shouldSkipWholeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;

  // Markdown fences, code block tags, metadata tags
  if (
    trimmed.startsWith('```') ||
    /^(text|tsv|csv|plain|plaintext)$/i.test(trimmed) ||
    /^\[(?:span|cite)[^\]]*\]$/i.test(trimmed)
  ) {
    return true;
  }

  // Pure WhatsApp timestamp/header line with NO 5-digit number
  if (/^\[?\d{1,2}[/.\-*]\d{1,2}[/.\-*]\d{2,4}/.test(trimmed) && !/\b\d{5}\b/.test(trimmed)) {
    return true;
  }

  // Pure time / session headers (e.g., "8-Pm", "1 PM", "6pm", "Booking: 25/12/2026. 8 pm")
  if (
    !/\b\d{5}\b/.test(trimmed) &&
    (/^[\d\s:=*-]*(?:am|pm)\b/i.test(trimmed) ||
      /\b(?:booking|total|grand|sum|box|book|pcs|ps|page|img|photo|slip|date|morning|day|evening)\b/i.test(
        trimmed
      ))
  ) {
    return true;
  }

  // Standalone total lines like "185", "105", "=50ps", "/5", "/10", "TOTAL 250", "BOX 5"
  if (!/\d{5}/.test(trimmed)) {
    return true;
  }

  // Whole-line total markers like "BOX 12345", "12345 BOX", "BOOK 12345", "TOTAL 12345", or "/5", "/10" total lines
  if (
    /\b(?:box|book)\b/i.test(trimmed) ||
    /^\s*(?:grand\s*)?total\b/i.test(trimmed) ||
    /^\s*sum\b/i.test(trimmed)
  ) {
    return true;
  }

  return false;
}

function isBlockBoundaryHeader(rawLine: string): boolean {
  const s = rawLine
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[—–−―]/g, '-')
    .trim();
  if (!s) return false;
  if (/^\[?\d{1,2}[/.\-*]\d{1,2}[/.\-*]\d{2,4},?\s+\d{1,2}:\d{2}/.test(s)) return true;
  if (/^\d{1,2}[/.\-*]\d{1,2}[/.\-*]\d{2,4}(?:\s*=|\s*-|\s+(?:am|pm)|\s|$)/i.test(s) && !/\b\d{5}\b/.test(s)) {
    return true;
  }
  if (/^(?:booking|ticket|date|morning|day|evening)\b/i.test(s) && !/\b\d{5}\b/.test(s)) {
    return true;
  }
  if (/^\d{1,2}\s*(?:am|pm)\b/i.test(s) && !/\b\d{5}\b/.test(s)) {
    return true;
  }
  if (/^[-_*=]{3,}$/.test(s)) return true;
  return false;
}

/**
 * Strip leading WhatsApp timestamps, "Booking:", bullet markers, and trailing total/BOX/BOOK annotations.
 */
function cleanLineForParsing(rawLine: string): string {
  let s = rawLine
    // Strip zero-width & weird unicode spaces
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    // Normalize em-dash / en-dash / unicode minus to ASCII hyphen
    .replace(/[—–−―]/g, '-')
    // Normalize circled lottery prefixes (⑤/⑩/⑮/⑳ and filled variants) to plain leading numbers
    .replace(/[⑤❺]/g, '5 ')
    .replace(/[⑩❿]/g, '10 ')
    .replace(/[⑮⓯]/g, '15 ')
    .replace(/[⑳⓴]/g, '20 ')
    // Remove metadata tags like [span], [cite:1]
    .replace(/\[(?:span|cite)[^\]]*\]/gi, '')
    .trim();

  // Strip leading WhatsApp timestamp + sender prefix: "[25/12/26, 7:54:32 PM] Sudeb:" or "25/12/26, 7:54 pm - Sudeb:"
  s = s.replace(
    /^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\]?\s*(?:-\s*)?[^:\n]{0,40}:\s*/i,
    ''
  );

  // Strip leading "Booking:" / "Book:" / "Ticket:" / "Item:" labels (keep item code & numbers after it)
  s = s.replace(/^(?:booking|ticket|no\.?|sl\.?)\s*[:.-]?\s*/i, '');
  s = s.replace(/^item\s*[:=\-.\s]*/i, '');

  // Strip date prefixes like "25/12/2026. 8 pm " or "27*12-2026=8pm " if on same line as numbers
  s = s.replace(/^\d{1,2}[/.\-*]\d{1,2}[/.\-*]\d{2,4}[.,=*\-\s]*(?:\d{1,2}\s*(?:am|pm))?[.,:\s]*/i, '');

  // Remove metadata tags like [span], [cite] and stray bracketed annotations
  s = s.replace(/\[[^\]]*\]/g, '').trim();

  // Preserve BOX / BOOK / leading TOTAL / SUM lines so shouldSkipWholeLine excludes them cleanly
  if (/\b(?:box|book)\b/i.test(s) || /^\s*(?:grand\s*)?total\b/i.test(s) || /^\s*sum\b/i.test(s)) {
    return s;
  }

  // Remove explicit total/exclusion tokens anywhere on line:
  //   =50ps, =50piss, =50pich, =70 pis, =50pcs
  s = s.replace(/=\s*\d+\s*(?:pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc|p|tk|rs)\b\.?/gi, '');
  s = s.replace(/\b\d+\s*(?:pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc)\b\.?/gi, '');
  s = s.replace(/\b(?:total|pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc)\b/gi, '');

  // Repair a single space accidentally splitting a 5-digit ticket number (e.g. "m5 - 25 630 - 34 = 25", "8 5387", "8538 7")
  if (!/\d{5}/.test(s)) {
    // Pattern A: 3 digits + space + 2 digits (e.g. "256 30-34")
    s = s.replace(/(^|[\s=\-/:*×])(\d{3})[ ]+(\d{2})(?=$|[\s=\-/:*×]|\bto\b)/i, '$1$2$3');
  }
  if (!/\d{5}/.test(s)) {
    // Pattern B: 2 digits + space + 3 digits (e.g. "m5 - 25 630 - 34"); avoid merging leading valid multiplier "10 630"
    s = s.replace(/(^|[\s=\-/:*×])(\d{2})[ ]+(\d{3})(?=$|[\s=\-/:*×]|\bto\b)/i, (full, lead: string, d2: string, d3: string, offset: number) => {
      const val2 = parseInt(d2, 10);
      if (offset === 0 && VALID_MULTIPLIERS.has(val2)) return full;
      return `${lead}${d2}${d3}`;
    });
  }
  if (!/\d{5}/.test(s)) {
    // Pattern C: 1 digit + space + 4 digits (e.g. "8 5387" or "E5\t8 5387"); never merge leading multiplier "5" or calendar years "202x"
    s = s.replace(/(^|[\s=\-/:*×])(\d)[ ]+(\d{4})(?=$|[\s=\-/:*×]|\bto\b)/i, (full, lead: string, d1: string, d4: string, offset: number) => {
      if (offset === 0 && (d1 === '5' || /^20[23]\d$/.test(d4))) return full;
      return `${lead}${d1}${d4}`;
    });
  }
  if (!/\d{5}/.test(s)) {
    // Pattern D: 4 digits + space + 1 digit (e.g. "8538 7")
    s = s.replace(/(^|[\s=\-/:*×])(\d{4})[ ]+(\d)(?=$|[\s=\-/:*×]|\bto\b)/i, (full, lead: string, d4: string, d1: string, offset: number) => {
      if (offset === 0 && /^20[23]\d$/.test(d4)) return full;
      return `${lead}${d4}${d1}`;
    });
  }

  return s.trim();
}

const NON_SELLER_WORDS = new Set([
  'AM',
  'PM',
  'TO',
  'NO',
  'SL',
  'OK',
  'ERR',
  'RS',
  'TK',
  'M',
  'D',
  'E',
  'S',
  'P',
  'SAME',
  'SEM',
  'SM',
  'PIS',
  'PCS',
  'PS',
  'PC',
  'PICH',
  'PIC',
  'PISH',
  'PICE',
  'PIECE',
  'PIECES',
  'PISS',
  'BOX',
  'BOOK',
  'BOOKING',
  'TICKET',
  'TICKETS',
  'ITEM',
  'ITEMS',
  'TOTAL',
  'GRAND',
  'SUM',
  'QTY',
  'COUNT',
  'LIMIT',
  'STATUS',
  'PRIZE',
  'WIN',
  'MORNING',
  'DAY',
  'EVENING',
  'NIGHT',
  'DATE',
  'PAGE',
  'IMG',
  'IMAGE',
  'PHOTO',
  'PHOTOS',
  'SLIP',
  'SLIPS',
  'TEXT',
  'TSV',
  'CSV',
  'PLAIN',
  'PLAINTEXT',
  'START',
  'END',
  'NAME',
  'SELLER',
  'SELLERS',
  'NUMBER',
  'NUMBERS',
  'RANGE',
  'SHEET',
  'DATA',
  'OUTPUT',
  'COL',
  'COLUMN',
  'ALL',
  'DEAR',
  'NAGALAND',
  'LOTTERY',
  'DRAW',
  'RESULT',
  'RESULTS',
  'MOR',
  'EVE',
  'NEW',
  'OLD',
  'ADD',
  'COPY',
  'FROM',
  'SEND',
  'SENT',
  'FOR',
  'AND',
  'THE',
  'IN',
  'ON',
  'AT',
  'BY',
  'OF',
  'OR',
  'YOU',
  'ME',
  'MY',
]);

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildKnownNamesLookup(knownNames?: string[]): string[] {
  if (!knownNames || knownNames.length === 0) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of knownNames) {
    const clean = (raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!clean || seen.has(clean)) continue;
    if (/^(?:[A-Z]{1,2}\d{1,3}|\d{1,2}\s*(?:AM|PM))$/.test(clean)) continue;
    seen.add(clean);
    list.push(clean);
  }
  // Match longest multi-word names first
  list.sort((a, b) => b.length - a.length);
  return list;
}

function isValidSellerCandidateText(candidate: string, knownSet: Set<string>): boolean {
  const clean = candidate.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!clean || clean.length < 2 || clean.length > 30) return false;
  if (knownSet.has(clean)) return true;
  if (/\d/.test(clean)) return false;
  if (/^[A-Z]{1,2}\d{1,3}$/.test(clean)) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 3) return false;
  let totalLetters = 0;
  for (const w of words) {
    const alphaOnly = w.replace(/[^A-Z]/g, '');
    if (alphaOnly.length < 2 && words.length === 1) return false;
    totalLetters += alphaOnly.length;
    if (NON_SELLER_WORDS.has(w) || NON_SELLER_WORDS.has(alphaOnly)) return false;
  }
  return totalLetters >= 2 && /^[A-Z][A-Z.\s]*[A-Z.]$/.test(clean);
}

function extractWhatsAppSenderKey(rawLine: string): string {
  const m = rawLine
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .match(
      /^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\]?\s*(?:-\s*)?([^:\n]{1,40}):\s*/i
    );
  return m ? m[1].trim().replace(/\s+/g, ' ').toUpperCase() : '';
}

function extractWhatsAppSenderIfKnown(rawLine: string, knownList: string[]): string {
  if (knownList.length === 0) return '';
  const senderUpper = extractWhatsAppSenderKey(rawLine);
  if (!senderUpper) return '';
  for (const k of knownList) {
    if (senderUpper === k || senderUpper.includes(k)) {
      return k;
    }
  }
  return '';
}

function tryParseStandaloneSellerHeader(
  rawLine: string,
  knownList: string[],
  knownSet: Set<string>
): string {
  if (!rawLine || /\d{5}/.test(rawLine)) return '';
  // Ignore raw WhatsApp timestamp header-only line with timestamp; let cleanLineForParsing expose body if any
  let s = rawLine
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[—–−―]/g, '-')
    .replace(/\[(?:span|cite)[^\]]*\]/gi, '')
    .trim();

  // Strip WhatsApp timestamp prefix if followed by actual header text (not empty)
  s = s.replace(
    /^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\]?\s*(?:-\s*)?[^:\n]{0,40}:\s*/i,
    ''
  );
  // Strip optional explicit labels like "Seller:" / "Name:" / "Party:"
  s = s.replace(/^(?:seller\s*name|party\s*name|seller|party|name)\s*[:=\-]\s*/i, '');
  // Strip optional trailing session/time tag like "SUJOY - 1PM" or "SUJOY (6PM)" or trailing colon/dash
  s = s.replace(/\s*(?:[-–—|/]|[(])\s*(?:1|6|8)\s*pm\)?\s*$/i, '');
  s = s.replace(/[:.\-\s]+$/, '').trim();
  if (!s) return '';

  const upper = s.replace(/\s+/g, ' ').toUpperCase();
  if (knownSet.has(upper)) return upper;

  // Check if line matches "<KNOWN NAME> <session/noise>"
  for (const k of knownList) {
    const re = new RegExp(`^${escapeRegexLiteral(k)}(?:\\s*[:\\-]\\s*|\\s+(?:1|6|8)\\s*pm\\s*$|$)`, 'i');
    if (re.test(upper)) return k;
  }

  return isValidSellerCandidateText(upper, knownSet) ? upper : '';
}

function stripLeadingInlineSeller(
  rawLine: string,
  knownList: string[],
  knownSet: Set<string>
): { sellerName: string; strippedLine: string } {
  const s = rawLine
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[—–−―]/g, '-')
    .trim();

  if (!s) return { sellerName: '', strippedLine: rawLine };

  // 1. Exact match against known seller names at the start of line
  for (const k of knownList) {
    const re = new RegExp(
      `^${escapeRegexLiteral(k)}(?:\\s*[:=\\-/]+\\s*|\\s+)(?=(?:[A-Za-z(]{0,4}\\s*[-:(/*]?\\s*)?\\d)`,
      'i'
    );
    const m = s.match(re);
    if (m) {
      return {
        sellerName: k,
        strippedLine: s.slice(m[0].length).trim(),
      };
    }
  }

  // 2. Generic 1-or-2 alphabetic word leading seller name followed by ticket item/number
  //    Examples: "SUJOY M10 96281", "SUJOY 10=96281", "SUJOY - 5=96281", "SUJOY: 96281", "RAJ KUMAR M5 12345"
  const genericLead = s.match(
    /^\s*([A-Za-z]{2,20}(?:\s+[A-Za-z]{2,20})?)(?:\s*[:=\-/]+\s*|\s+)(?=(?:[A-Za-z]{1,2}\s*[-:(/*]?\s*\d{1,3}|\d{1,3}\s*(?:[=)\]:/\\|_*×-]|\s*(?:same|sem|sam|sm|m|d|e)\b)|\d{5})\b)/i
  );
  if (genericLead) {
    const candidate = genericLead[1].trim().replace(/\s+/g, ' ').toUpperCase();
    // Avoid misclassifying "E5" or "M10" (already prevented by [A-Za-z]{2,20}), or shorthand keywords like "same 12345"
    if (isValidSellerCandidateText(candidate, knownSet)) {
      return {
        sellerName: candidate,
        strippedLine: s.slice(genericLead[0].length).trim(),
      };
    }
  }

  // If 2-word check didn't pass (e.g. "SUJOY NO 96281" or first word only), try single leading word
  const singleLead = s.match(
    /^\s*([A-Za-z]{2,20})(?:\s*[:=\-/]+\s*|\s+)(?=(?:[A-Za-z]{1,2}\s*[-:(/*]?\s*\d{1,3}|\d{1,3}\s*(?:[=)\]:/\\|_*×-]|\s*(?:same|sem|sam|sm|m|d|e)\b)|\d{5})\b)/i
  );
  if (singleLead) {
    const candidate = singleLead[1].trim().toUpperCase();
    if (isValidSellerCandidateText(candidate, knownSet)) {
      return {
        sellerName: candidate,
        strippedLine: s.slice(singleLead[0].length).trim(),
      };
    }
  }

  return { sellerName: '', strippedLine: rawLine };
}

/**
 * Parse a single cleaned line into 0 or more ExtractedTicketRows.
 * Supports:
 * - Already tab-separated rows: "M5\t53680\t89" or "E5\t41484\t" or "SUJOY\tM10\t96281\t"
 * - Inline leading seller name: "SUJOY M10 96281", "SUJOY 10=96281"
 * - Prefix=Number: "E5=41484", "5=23456", "10=13400", "M15-53680"
 * - Prefix) Number: "5) 95200 - 19 - 50", "5) 95141 - 5", "10) 18706 - 09 - 20"
 * - Word range: "5=13400 to 13409. =50", "5=86705. To. 86709. =25", "53680_to_89"
 * - Dash range + total: "E5=55454-455=10", "E5=89696-699=20", "53680-89"
 * - Trailing multiplier when no prefix: "53680=10" -> M10, 53680, ""
 * - Multiple comma/space-separated 5-digit numbers on one line: "5= 12345, 23456, 34567"
 */
function parseTicketLine(
  rawLine: string,
  prefixLetter: TicketPrefixLetter,
  currentPrefix: string,
  hasFrontPrefixInBlock: boolean,
  knownList: string[] = [],
  knownSet: Set<string> = new Set(),
  currentSeller = ''
): {
  rows: ExtractedTicketRow[];
  nextPrefix: string;
  hadExplicitPrefix: boolean;
  hadFrontPrefix: boolean;
  detectedSeller: string;
} {
  const attachSeller = (
    list: ExtractedTicketRow[],
    seller: string
  ): ExtractedTicketRow[] =>
    seller ? list.map((r) => ({ ...r, sellerName: seller })) : list;

  // Fast path: already strict 2-, 3-, or 4-column TSV (e.g. from AI, Excel, or KK Sheet Copy)
  if (rawLine.includes('\t')) {
    let cols = rawLine.split('\t').map((c) => c.trim());
    // Drop optional leading session label column like "1PM\tSUJOY\tM10\t96281"
    if (cols.length >= 4 && /^(1PM|6PM|8PM)$/i.test(cols[0])) {
      cols = cols.slice(1);
    }
    // 4-column tab-merged double ticket rows: "D5\t23391\tD5\t20133"
    if (cols.length >= 4) {
      const a0 = cols[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const a1 = cols[1].replace(/\D/g, '');
      const a2 = cols[2].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const a3 = cols[3].replace(/\D/g, '');
      const m0 = a0.match(/^[A-Z]*(\d{1,3})$/);
      const m2 = a2.match(/^[A-Z]*(\d{1,3})$/);
      if (m0 && /^\d{5}$/.test(a1) && m2 && /^\d{5}$/.test(a3)) {
        const mult0 = parseInt(m0[1], 10);
        const mult2 = parseInt(m2[1], 10);
        if (VALID_MULTIPLIERS.has(mult0) && VALID_MULTIPLIERS.has(mult2)) {
          const p0 = `${prefixLetter}${mult0}`;
          const p2 = `${prefixLetter}${mult2}`;
          return {
            rows: attachSeller(
              [
                { prefix: p0, number: a1, range: '' },
                { prefix: p2, number: a3, range: '' },
              ],
              currentSeller
            ),
            nextPrefix: p2,
            hadExplicitPrefix: true,
            hadFrontPrefix: true,
            detectedSeller: '',
          };
        }
      }
    }
    // 4-column copied sheet row or 3-col seller row: "SONU\tM5\t39960\t65" or "SUJOY\t10\t96281" or "\tM5\t39960\t"
    if (cols.length >= 3) {
      const col0Upper = cols[0].replace(/^↳\s*/, '').trim().toUpperCase();
      const sItem = cols[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const sNum = cols[2].replace(/\D/g, '');
      const sRange = (cols[3] || '').replace(/\D/g, '');
      const sMatch = sItem.match(/^[A-Z]*(\d{1,3})$/);
      const col0IsItemOrDigits = /^[A-Z]{1,2}\d{1,3}$/.test(col0Upper) || /^\d+$/.test(col0Upper);
      if (!col0IsItemOrDigits && sMatch && /^\d{5}$/.test(sNum)) {
        const mult = parseInt(sMatch[1], 10);
        const normPrefix = VALID_MULTIPLIERS.has(mult) ? `${prefixLetter}${mult}` : currentPrefix;
        const effectiveMult = parseInt(normPrefix.replace(/\D/g, ''), 10) || 5;
        const normRange =
          sRange && !isLikelyQuantityNotRange(sNum, sRange, effectiveMult, '-')
            ? normalizeRangeSuffix(sNum, sRange)
            : '';
        const tsvSeller = isValidSellerCandidateText(col0Upper, knownSet) ? col0Upper : currentSeller;
        return {
          rows: attachSeller([{ prefix: normPrefix, number: sNum, range: normRange }], tsvSeller),
          nextPrefix: normPrefix,
          hadExplicitPrefix: VALID_MULTIPLIERS.has(mult),
          hadFrontPrefix: VALID_MULTIPLIERS.has(mult),
          detectedSeller: isValidSellerCandidateText(col0Upper, knownSet) ? col0Upper : '',
        };
      }
    }
    if (cols.length >= 2) {
      const rawCol0 = cols[0].replace(/^↳\s*/, '').trim();
      const col0SellerUpper = rawCol0.toUpperCase();
      const c0 = cols[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      let c1 = cols[1].replace(/\D/g, '');
      const c2 = (cols[2] || '').replace(/\D/g, '');

      // Handle 2-column "SUJOY\t96281" or "SUJOY\t96281\t85"
      if (
        isValidSellerCandidateText(col0SellerUpper, knownSet) &&
        !/^[A-Z]{1,2}\d{1,3}$/.test(c0) &&
        /^\d{5}$/.test(c1)
      ) {
        const effectiveMult = parseInt(currentPrefix.replace(/\D/g, ''), 10) || 5;
        const normRange =
          c2 && !isLikelyQuantityNotRange(c1, c2, effectiveMult, '-')
            ? normalizeRangeSuffix(c1, c2)
            : '';
        return {
          rows: attachSeller([{ prefix: currentPrefix, number: c1, range: normRange }], col0SellerUpper),
          nextPrefix: currentPrefix,
          hadExplicitPrefix: false,
          hadFrontPrefix: false,
          detectedSeller: col0SellerUpper,
        };
      }

      const pMatch = c0.match(/^[A-Z]*(\d{1,3})$/);
      if (pMatch) {
        const mult = parseInt(pMatch[1], 10);
        const multStr = String(mult);
        // Recover glued multiplier + cursive "=" misread as "2" (e.g. "5=51510" -> "D5\t5251510\t")
        if (VALID_MULTIPLIERS.has(mult) && c1.length === multStr.length + 6 && c1.startsWith(`${multStr}2`)) {
          c1 = c1.slice(multStr.length + 1);
        } else if (VALID_MULTIPLIERS.has(mult) && c1.length === multStr.length + 5 && c1.startsWith(multStr)) {
          // Recover glued multiplier directly onto 5-digit number (e.g. "m5-25630" -> "M5\t525630\t34")
          c1 = c1.slice(multStr.length);
        }
      }
      const c3 = cols.length >= 4 ? (cols[3] || '').replace(/\D/g, '') : '';
      const rescueRangeWithCol4Qty = (start5: string, rawRange: string, effectiveMult: number): string => {
        if (!rawRange || !c3) return '';
        const qty4 = parseInt(c3, 10);
        if (!Number.isFinite(qty4) || qty4 <= 0 || qty4 % 5 !== 0) return '';
        const candLarge = normalizeRangeSuffix(start5, rawRange, true);
        if (!candLarge) return '';
        const cnt = getRangeTicketCount(start5, candLarge);
        if (cnt >= 2 && cnt * effectiveMult === qty4) return candLarge;
        return '';
      };

      const verifyMultWithCol4Qty = (
        start5: string,
        normRange: string,
        effectiveMult: number
      ): number => {
        if (!normRange || !c3) return effectiveMult;
        const qty4 = parseInt(c3, 10);
        if (!Number.isFinite(qty4) || qty4 <= 0 || qty4 % 5 !== 0) return effectiveMult;
        const cnt = getRangeTicketCount(start5, normRange);
        if (cnt >= 2 && qty4 % cnt === 0) {
          const derived = qty4 / cnt;
          if (derived !== effectiveMult && VALID_MULTIPLIERS.has(derived)) {
            return derived;
          }
        }
        return effectiveMult;
      };

      if (pMatch && /^\d{5}$/.test(c1)) {
        const mult = parseInt(pMatch[1], 10);
        let normPrefix = VALID_MULTIPLIERS.has(mult) ? `${prefixLetter}${mult}` : currentPrefix;
        const effectiveMult = parseInt(normPrefix.replace(/\D/g, ''), 10) || 5;
        let normRange =
          c2 && !isLikelyQuantityNotRange(c1, c2, effectiveMult, '-')
            ? normalizeRangeSuffix(c1, c2)
            : '';
        if (!normRange && c2 && c3) {
          normRange = rescueRangeWithCol4Qty(c1, c2, effectiveMult);
        }
        if (!normRange && c2.length >= 4) {
          normRange = recoverGluedRangeToken(c1, c2, normPrefix);
        }
        if (normRange && c3) {
          const verifiedMult = verifyMultWithCol4Qty(c1, normRange, effectiveMult);
          if (verifiedMult !== effectiveMult) {
            normPrefix = `${prefixLetter}${verifiedMult}`;
          }
        }
        return {
          rows: attachSeller([{ prefix: normPrefix, number: c1, range: normRange }], currentSeller),
          nextPrefix: normPrefix,
          hadExplicitPrefix: VALID_MULTIPLIERS.has(mult),
          hadFrontPrefix: VALID_MULTIPLIERS.has(mult),
          detectedSeller: '',
        };
      }
      // Also handle blank Col1 with autofill: "\t53680\t89"
      if (!c0 && /^\d{5}$/.test(c1)) {
        let normPrefix = currentPrefix;
        const effectiveMult = parseInt(currentPrefix.replace(/\D/g, ''), 10) || 5;
        let normRange =
          c2 && !isLikelyQuantityNotRange(c1, c2, effectiveMult, '-')
            ? normalizeRangeSuffix(c1, c2)
            : '';
        if (!normRange && c2 && c3) {
          normRange = rescueRangeWithCol4Qty(c1, c2, effectiveMult);
        }
        if (!normRange && c2.length >= 4) {
          normRange = recoverGluedRangeToken(c1, c2, currentPrefix);
        }
        if (normRange && c3) {
          const verifiedMult = verifyMultWithCol4Qty(c1, normRange, effectiveMult);
          if (verifiedMult !== effectiveMult) {
            normPrefix = `${prefixLetter}${verifiedMult}`;
          }
        }
        return {
          rows: attachSeller([{ prefix: normPrefix, number: c1, range: normRange }], currentSeller),
          nextPrefix: normPrefix,
          hadExplicitPrefix: false,
          hadFrontPrefix: false,
          detectedSeller: '',
        };
      }
    }
  }

  const waKnownSender = extractWhatsAppSenderIfKnown(rawLine, knownList);
  const cleanedRaw = cleanLineForParsing(rawLine);
  const { sellerName: inlineSeller, strippedLine } = stripLeadingInlineSeller(
    cleanedRaw,
    knownList,
    knownSet
  );
  const line = strippedLine.trim();
  const effectiveSeller = inlineSeller || waKnownSender || currentSeller;

  if (!line || shouldSkipWholeLine(line)) {
    return {
      rows: [],
      nextPrefix: currentPrefix,
      hadExplicitPrefix: false,
      hadFrontPrefix: false,
      detectedSeller: inlineSeller || waKnownSender || '',
    };
  }

  let activePrefix = currentPrefix;
  let hasExplicitLeadingPrefix = false;
  let rest = line;

  // Strip leading ditto/bullet markers before prefix or 5-digit number (e.g. "-10-64376-77-20", "-5-70184-85-10", "• 10=50005")
  rest = rest.replace(/^[-•·:=*]+\s*(?=(?:[A-Za-z(]{0,3}\s*\d{1,3}|\d{5}\b))/, '');

  // Normalize "(E) (10)", "(10)", "M 5", "M/5", "E-10", "N=10=65665", "D(10)", "M:15", "M5*98486", "5|50058" at line start
  rest = rest.replace(/^\(([A-Za-z]{1,2})\)\s*\((\d{1,3})\)(?=\s|[=\-/_|*×]|\d|$)/, '$1$2 ');
  rest = rest.replace(/^\(([A-Za-z]{1,2})\)\s*(\d{1,3})\)?(?=\s|[=\-/_)|*×]|\d|$)/, '$1$2 ');
  rest = rest.replace(/^\((\d{1,3})\)(?=\s|[=\-/_|*×]|\d|$)/, '$1 ');
  rest = rest.replace(/^([A-Za-z]{1,2})\s*[-:(/|*×=]?\s*(\d{1,3})\)?(?=\s|[=\-/_)|*×]|$)/, '$1$2');

  // Normalize number-first Indian lottery shorthand: "10.Sm=15953", "10 sem=15953", "10 same 15953", "10m=15953", "10.5m=15953"
  rest = rest.replace(
    /^(\d{1,3})\s*(?:[.,-]?\s*(?:same|sem|sam|sm|5m|pis|pcs|ps|m|d|e|s|p))\s*(?=[=)\]:/\\|_*×-]|\s+\d{5}\b)/i,
    (full, mult: string) => {
      const mv = parseInt(mult, 10);
      return VALID_MULTIPLIERS.has(mv) ? `${mult} ` : full;
    }
  );

  // Split compact glued codes like "E1062213" -> "E10 62213" or "M2060054-59" -> "M20 60054-59"
  rest = rest.replace(/^([A-Za-z]{1,2})(\d{1,3})(\d{5})(?=$|\s|[-=/|_*×])/, (full, l: string, mult: string, num: string) => {
    const mv = parseInt(mult, 10);
    return VALID_MULTIPLIERS.has(mv) ? `${l}${mult} ${num}` : full;
  });

  // Detect explicit leading prefix before any separator (-, /, |, =, *, ×, _to, space) + 5-digit number:
  // Examples: "E5=41484", "M10 53680", "5=23456", "5*65871", "10=13400", "5) 95200", "M5-53680", "5/53680", "5|50058"
  const leadingPrefixMatch = rest.match(
    /^(?:([A-Za-z]{1,2})(\d{1,3})|(\d{1,3}))\s*(?:(?:[=)\]:/\\|_*×-]+|_?to(?=\s|\d{5}\b))+\s*|\s+)(?=\d{5}\b)/i
  );
  if (leadingPrefixMatch) {
    const multStr = leadingPrefixMatch[2] || leadingPrefixMatch[3];
    const mult = parseInt(multStr, 10);
    if (VALID_MULTIPLIERS.has(mult)) {
      activePrefix = `${prefixLetter}${mult}`;
      hasExplicitLeadingPrefix = true;
    }
    // Always strip the leading prefix/list token so invalid prefixes like M2/M3/M25 are never emitted
    rest = rest.slice(leadingPrefixMatch[0].length).trim();
  }

  const activeMult = parseInt(activePrefix.replace(/\D/g, ''), 10) || 5;

  // Check if rest has multiple independent 5-digit numbers separated by commas/semicolons/plus
  // (NOT connected by "to", "_", "-", etc.)
  const commaParts = rest.split(/[,;|+]+/).map((p) => p.trim()).filter(Boolean);
  if (commaParts.length > 1 && commaParts.every((p) => /\d{5}/.test(p))) {
    const multiRows: ExtractedTicketRow[] = [];
    let anyFrontOnLine = hasExplicitLeadingPrefix;
    for (const part of commaParts) {
      const sub = parseSingleSegment(
        part,
        prefixLetter,
        activePrefix,
        activeMult,
        hasExplicitLeadingPrefix,
        hasFrontPrefixInBlock || anyFrontOnLine
      );
      if (sub) {
        activePrefix = sub.row.prefix;
        if (sub.hadFrontPrefix) anyFrontOnLine = true;
        multiRows.push(sub.row);
      }
    }
    return {
      rows: attachSeller(multiRows, effectiveSeller),
      nextPrefix: activePrefix,
      hadExplicitPrefix: anyFrontOnLine || multiRows.some((r) => r.prefix !== currentPrefix),
      hadFrontPrefix: anyFrontOnLine,
      detectedSeller: inlineSeller || waKnownSender || '',
    };
  }

  // Split whitespace-merged independent 5-digit rows on a single line (e.g. "D⑤ 23391 D⑤ 20133" or "23391 20133")
  // without breaking genuine 5-digit ranges ("13400 to 13409", "13400-13409", "13400 13409").
  const wsPrefixedParts = rest
    .split(/\s+(?=(?:[MDEmdeNn]\s*[-:(/*=]?\s*\d{1,3}|\(\d{1,3}\)|\d{1,3}\s*[=):/*])\s*[=:/|\\\-*×]?\s*\d{5}\b)/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (wsPrefixedParts.length > 1 && wsPrefixedParts.every((p) => /\d{5}/.test(p))) {
    const multiRows: ExtractedTicketRow[] = [];
    let anyFrontOnLine = hasExplicitLeadingPrefix;
    for (const part of wsPrefixedParts) {
      const sub = parseSingleSegment(
        part,
        prefixLetter,
        activePrefix,
        activeMult,
        hasExplicitLeadingPrefix,
        hasFrontPrefixInBlock || anyFrontOnLine
      );
      if (sub) {
        activePrefix = sub.row.prefix;
        if (sub.hadFrontPrefix) anyFrontOnLine = true;
        multiRows.push(sub.row);
      }
    }
    if (multiRows.length > 1) {
      return {
        rows: attachSeller(multiRows, effectiveSeller),
        nextPrefix: activePrefix,
        hadExplicitPrefix: anyFrontOnLine || multiRows.some((r) => r.prefix !== currentPrefix),
        hadFrontPrefix: anyFrontOnLine,
        detectedSeller: inlineSeller || waKnownSender || '',
      };
    }
  }
  const bareFivePair = rest.match(/^(\d{5})\s+(\d{5})$/);
  if (bareFivePair && !normalizeRangeSuffix(bareFivePair[1], bareFivePair[2])) {
    return {
      rows: attachSeller(
        [
          { prefix: activePrefix, number: bareFivePair[1], range: '' },
          { prefix: activePrefix, number: bareFivePair[2], range: '' },
        ],
        effectiveSeller
      ),
      nextPrefix: activePrefix,
      hadExplicitPrefix: hasExplicitLeadingPrefix,
      hadFrontPrefix: hasExplicitLeadingPrefix,
      detectedSeller: inlineSeller || waKnownSender || '',
    };
  }

  // Handle shorthand "+" range like "45896+97" (-> 45896\t97) or "90927+29" (-> 90927\t29) or "90927+29=15" (-> M5\t90927\t29)
  // If "+" joins two unrelated numbers (normalizeRangeSuffix === ''), emit two separate rows.
  const plusPairMatch = rest.match(/^(\d{5})\s*\+\s*(\d{2,5})(?:\s*[=/*×]\s*(\d{1,4})\b)?\s*$/);
  if (plusPairMatch) {
    const pStart = plusPairMatch[1];
    const pRawEnd = plusPairMatch[2];
    const pTotalRaw = plusPairMatch[3];
    const normEnd = normalizeRangeSuffix(pStart, pRawEnd);
    const count = normEnd ? getRangeTicketCount(pStart, normEnd) : 0;
    if (normEnd && count >= 2) {
      let rowPrefix = activePrefix;
      let inferredTrailing = false;
      if (pTotalRaw && !hasExplicitLeadingPrefix && !hasFrontPrefixInBlock) {
        const totalQty = parseInt(pTotalRaw, 10);
        if (Number.isFinite(totalQty) && totalQty > 0 && totalQty % count === 0) {
          const inferredMult = totalQty / count;
          if (VALID_MULTIPLIERS.has(inferredMult)) {
            rowPrefix = `${prefixLetter}${inferredMult}`;
            inferredTrailing = true;
          }
        }
      }
      return {
        rows: attachSeller([{ prefix: rowPrefix, number: pStart, range: normEnd }], effectiveSeller),
        nextPrefix: rowPrefix,
        hadExplicitPrefix: hasExplicitLeadingPrefix || inferredTrailing,
        hadFrontPrefix: hasExplicitLeadingPrefix,
        detectedSeller: inlineSeller || waKnownSender || '',
      };
    }
    const second5 =
      pRawEnd.length === 5
        ? pRawEnd
        : pStart.slice(0, 5 - pRawEnd.length) + pRawEnd;
    if (/^\d{5}$/.test(second5) && second5 !== pStart) {
      return {
        rows: attachSeller(
          [
            { prefix: activePrefix, number: pStart, range: '' },
            { prefix: activePrefix, number: second5, range: '' },
          ],
          effectiveSeller
        ),
        nextPrefix: activePrefix,
        hadExplicitPrefix: hasExplicitLeadingPrefix,
        hadFrontPrefix: hasExplicitLeadingPrefix,
        detectedSeller: inlineSeller || waKnownSender || '',
      };
    }
  }

  const single = parseSingleSegment(
    rest,
    prefixLetter,
    activePrefix,
    activeMult,
    hasExplicitLeadingPrefix,
    hasFrontPrefixInBlock
  );
  if (!single) {
    return {
      rows: [],
      nextPrefix: currentPrefix,
      hadExplicitPrefix: false,
      hadFrontPrefix: false,
      detectedSeller: inlineSeller || waKnownSender || '',
    };
  }

  const hadFrontPrefix = hasExplicitLeadingPrefix || single.hadFrontPrefix;
  const explicitOnLine =
    hadFrontPrefix ||
    single.hadTrailingItem ||
    single.row.prefix !== currentPrefix;

  return {
    rows: attachSeller([single.row], effectiveSeller),
    nextPrefix: single.row.prefix,
    hadExplicitPrefix: explicitOnLine,
    hadFrontPrefix,
    detectedSeller: inlineSeller || waKnownSender || '',
  };
}

function parseSingleSegment(
  segment: string,
  prefixLetter: TicketPrefixLetter,
  activePrefix: string,
  activeMult: number,
  hasExplicitLeadingPrefix: boolean,
  hasFrontPrefixInBlock: boolean
): { row: ExtractedTicketRow; hadFrontPrefix: boolean; hadTrailingItem: boolean } | null {
  let s = segment.trim();
  if (!s) return null;

  // Re-check inline prefix on sub-segment (e.g. after comma: "10=54321")
  let segPrefix = activePrefix;
  let segMult = activeMult;
  let segHasLeadingPrefix = hasExplicitLeadingPrefix;
  let segHadTrailingItem = false;

  s = s.replace(/^[-•·:=*]+\s*(?=(?:[A-Za-z(]{0,3}\s*\d{1,3}|\d{5}\b))/, '');
  s = s.replace(/^([A-Za-z]{1,2})\s*[-:(/|*×=]?\s*(\d{1,3})\)?(?=\s|[=\-/_)|*×]|$)/, '$1$2');

  const inlinePrefix = s.match(
    /^(?:([A-Za-z]{1,2})(\d{1,3})|(\d{1,3}))\s*(?:(?:[=)\]:/\\|_*×-]+|_?to(?=\s|\d{5}\b))+\s*|\s+)(?=\d{5}\b)/i
  );
  if (inlinePrefix) {
    const mVal = parseInt(inlinePrefix[2] || inlinePrefix[3], 10);
    if (VALID_MULTIPLIERS.has(mVal)) {
      segPrefix = `${prefixLetter}${mVal}`;
      segMult = mVal;
      segHasLeadingPrefix = true;
    }
    s = s.slice(inlinePrefix[0].length).trim();
  }

  const allowTrailingBareItem = !segHasLeadingPrefix && !hasFrontPrefixInBlock;

  // Find the primary 5-digit number
  const startMatch = s.match(/(\d{5})/);
  if (!startMatch || startMatch.index === undefined) return null;

  const start5 = startMatch[1];
  let afterStart = s.slice(startMatch.index + 5).trimEnd();

  // Trailing letter-prefixed or sem/same multiplier:
  // "12000 M5", "12000/09 m5", "12000-M10", "12000=E15", "12000 5m", "12000/09 m5=50",
  // "37091.5sem", "37091.10 same", "37091-5sm", "37091 5 sem", "37091.5s", "37091-95.5sem"
  const trailingLetterMult = afterStart.match(
    /(?:^|[\s.=\-/,:*_])(?:([MDEmde])\s*[-:(/*]?\s*(\d{1,3})|(\d{1,3})\s*(?:same|sem|sam|sm|s\b|[MDEmde]\b))(?:\s*[=/*×]\s*\d{1,4})?\s*[.!?,;]*\s*$/i
  );
  if (trailingLetterMult) {
    const rawMult = trailingLetterMult[2] || trailingLetterMult[3];
    const tVal = parseInt(rawMult, 10);
    if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(tVal)) {
      segPrefix = `${prefixLetter}${tVal}`;
      segMult = tVal;
      segHadTrailingItem = true;
    }
    afterStart = afterStart.slice(0, trailingLetterMult.index).trimEnd();
  }

  if (!afterStart.trim()) {
    return {
      row: { prefix: segPrefix, number: start5, range: '' },
      hadFrontPrefix: segHasLeadingPrefix,
      hadTrailingItem: segHadTrailingItem,
    };
  }

  // Case 1: Explicit "to" / "_to" / ". To." range (e.g. "to 13409. =50", ". To. 86709. =25", "12000 to 09")
  // Any trailing =N / -N / qty after a range is total Qty — NEVER treated as Item or Col4.
  const toMatch = afterStart.match(
    /^[.\s_-]*to[.\s_-]*(\d{1,5})\b(?:[.\s]*(?:[=\-/*×]|\s)\s*(\d{1,4})\b)?/i
  );
  if (toMatch) {
    const normRange = normalizeRangeSuffix(start5, toMatch[1]);
    return {
      row: { prefix: segPrefix, number: start5, range: normRange },
      hadFrontPrefix: segHasLeadingPrefix,
      hadTrailingItem: segHadTrailingItem,
    };
  }

  // Case 2: Two trailing numbers: "- 19 - 50", "-455=10", "=89=25", "/83=20", "- 93 - 10", "- 809 5", "- 884 10", "-49Z50"
  // First is exact range suffix; second is written total Qty (ticket_count × prefix) — NEVER raw Item prefix!
  const twoTrailing = afterStart.match(/^[-/_+=*\s]+(\d{1,5})(?:\s*([=\-/*×Zz~])\s*|\s+)(\d{1,5})\b/);
  if (twoTrailing) {
    const rawRange = twoTrailing[1];
    const midSep = twoTrailing[2] || '';
    const totalQty = parseInt(twoTrailing[3], 10);
    let normRange = normalizeRangeSuffix(start5, rawRange);
    let ticketCount = normRange ? getRangeTicketCount(start5, normRange) : 0;
    if (!normRange && Number.isFinite(totalQty) && totalQty > 0) {
      const candLarge = normalizeRangeSuffix(start5, rawRange, true);
      if (candLarge) {
        const candCount = getRangeTicketCount(start5, candLarge);
        if (
          candCount >= 2 &&
          (totalQty === candCount * segMult ||
            (totalQty % candCount === 0 && VALID_MULTIPLIERS.has(totalQty / candCount)))
        ) {
          normRange = candLarge;
          ticketCount = candCount;
        }
      }
    }
    const isFuzzyEqSep = midSep === 'z' || midSep === 'Z' || midSep === '~';
    const fuzzyEqQtyValid =
      !isFuzzyEqSep ||
      (ticketCount >= 2 &&
        Number.isFinite(totalQty) &&
        totalQty > 0 &&
        (totalQty % ticketCount === 0 && VALID_MULTIPLIERS.has(totalQty / ticketCount)));
    if (normRange && fuzzyEqQtyValid) {
      if (!segHasLeadingPrefix) {
        if (ticketCount >= 2 && Number.isFinite(totalQty) && totalQty > 0 && totalQty % ticketCount === 0) {
          const inferredMult = totalQty / ticketCount;
          if (VALID_MULTIPLIERS.has(inferredMult)) {
            segPrefix = `${prefixLetter}${inferredMult}`;
            segMult = inferredMult;
          }
        }
      }
      return {
        row: { prefix: segPrefix, number: start5, range: normRange },
        hadFrontPrefix: segHasLeadingPrefix,
        hadTrailingItem: segHadTrailingItem,
      };
    }
    if (!isFuzzyEqSep) {
      return {
        row: { prefix: segPrefix, number: start5, range: normRange },
        hadFrontPrefix: segHasLeadingPrefix,
        hadTrailingItem: segHadTrailingItem,
      };
    }
  }

  // Case 3: Trailing "=N" or "*N" on a single ticket (no range):
  // - If NO front item exists in block: 5/10/15/20 is Item (never >20 qty).
  // - If front item exists in block: keep autofilled front item and ignore trailing qty.
  const eqMatch = afterStart.match(/^\s*[=*×]\s*(\d{1,5})\b/);
  if (eqMatch) {
    const rawEq = eqMatch[1];
    const eqVal = parseInt(rawEq, 10);
    if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(eqVal) && !rawEq.startsWith('0')) {
      segPrefix = `${prefixLetter}${eqVal}`;
      segHadTrailingItem = true;
      return {
        row: { prefix: segPrefix, number: start5, range: '' },
        hadFrontPrefix: segHasLeadingPrefix,
        hadTrailingItem: segHadTrailingItem,
      };
    }
    const startLast2 = parseInt(start5.slice(3), 10);
    const isLikelyRangeAfterLeadingPrefix =
      segHasLeadingPrefix &&
      rawEq.length === 2 &&
      !rawEq.startsWith('0') &&
      eqVal !== segMult &&
      eqVal > startLast2 &&
      eqVal - startLast2 <= 29 &&
      (eqVal === 15 || eqVal % segMult !== 0);
    const isLikelyQty =
      !rawEq.startsWith('0') &&
      !isLikelyRangeAfterLeadingPrefix &&
      (eqVal === segMult || STANDARD_QTY_TOKENS.has(eqVal));
    if (!isLikelyQty) {
      const normRange = normalizeRangeSuffix(start5, rawEq);
      if (normRange) {
        return {
          row: { prefix: segPrefix, number: start5, range: normRange },
          hadFrontPrefix: segHasLeadingPrefix,
          hadTrailingItem: segHadTrailingItem,
        };
      }
    }
    return {
      row: { prefix: segPrefix, number: start5, range: '' },
      hadFrontPrefix: segHasLeadingPrefix,
      hadTrailingItem: segHadTrailingItem,
    };
  }

  // Case 4: Trailing "/N" on a single ticket (e.g. "53680/10"):
  // - If NO front item exists in block: 5/10/15/20 is Item (never >20 qty).
  // - Always exclude /5, /10, etc. from Col 3.
  const slashMatch = afterStart.match(/^\s*\/\s*(\d{1,5})\b/);
  if (slashMatch) {
    const rawSl = slashMatch[1];
    const slVal = parseInt(rawSl, 10);
    if (STANDARD_QTY_TOKENS.has(slVal) && !rawSl.startsWith('0')) {
      if (allowTrailingBareItem && VALID_MULTIPLIERS.has(slVal)) {
        segPrefix = `${prefixLetter}${slVal}`;
        segHadTrailingItem = true;
      }
      return {
        row: { prefix: segPrefix, number: start5, range: '' },
        hadFrontPrefix: segHasLeadingPrefix,
        hadTrailingItem: segHadTrailingItem,
      };
    }
    const normRange = normalizeRangeSuffix(start5, rawSl);
    return {
      row: { prefix: segPrefix, number: start5, range: normRange },
      hadFrontPrefix: segHasLeadingPrefix,
      hadTrailingItem: segHadTrailingItem,
    };
  }

  // Case 5: Single trailing "-N", "_N", "+N", ".N", or " N" (up to 7 digits to catch glued "04=50" -> "04250"):
  // - If it's NOT a range (isLikelyQuantityNotRange) AND no front item exists in block (or explicit dot separator ".5"/".10"):
  //   5/10/15/20 is Item (never >20 qty).
  // - If front item exists in block (without dot): keep autofilled front item.
  const dashOrSpaceMatch = afterStart.match(/^([-_+.\s]+)(\d{1,7})\b/);
  if (dashOrSpaceMatch) {
    const rawSep = dashOrSpaceMatch[1];
    const isDotSep = rawSep.includes('.') && !rawSep.includes('-');
    const sep = rawSep.includes('-') || isDotSep ? '-' : ' ';
    const candidate = dashOrSpaceMatch[2];
    const candVal = parseInt(candidate, 10);
    if (isLikelyQuantityNotRange(start5, candidate, segMult, sep)) {
      if (
        (allowTrailingBareItem || (isDotSep && !segHasLeadingPrefix)) &&
        VALID_MULTIPLIERS.has(candVal) &&
        !candidate.startsWith('0')
      ) {
        segPrefix = `${prefixLetter}${candVal}`;
        segHadTrailingItem = true;
      }
      return {
        row: { prefix: segPrefix, number: start5, range: '' },
        hadFrontPrefix: segHasLeadingPrefix,
        hadTrailingItem: segHadTrailingItem,
      };
    }
    let normRange = normalizeRangeSuffix(start5, candidate);
    if (!normRange && candidate.length >= 4) {
      normRange = recoverGluedRangeToken(start5, candidate, segPrefix);
    }
    return {
      row: { prefix: segPrefix, number: start5, range: normRange },
      hadFrontPrefix: segHasLeadingPrefix,
      hadTrailingItem: segHadTrailingItem,
    };
  }

  return {
    row: { prefix: segPrefix, number: start5, range: '' },
    hadFrontPrefix: segHasLeadingPrefix,
    hadTrailingItem: segHadTrailingItem,
  };
}

/**
 * Extract clean 3-column tab-separated ticket rows from raw text or raw AI OCR output.
 * Guarantees:
 * - Strict 3 columns separated by `\t` (`Prefix\t5Digit\tRangeOrEmpty`)
 * - Prefix autofill from previous row when omitted
 * - Excludes totals (=50ps, /5, /10, BOX, BOOK), timestamps, headers, metadata tags
 */
export function extractTicketsToTsv(
  rawText: string,
  options?: {
    prefixLetter?: TicketPrefixLetter;
    initialPrefix?: string;
    knownNames?: string[];
  }
): TicketExtractionResult {
  const prefixLetter: TicketPrefixLetter = options?.prefixLetter || 'M';
  const initMultMatch = (options?.initialPrefix || '').match(/(\d{1,3})/);
  const initMultVal = initMultMatch ? parseInt(initMultMatch[1], 10) : 5;
  let currentPrefix = `${prefixLetter}${VALID_MULTIPLIERS.has(initMultVal) ? initMultVal : 5}`;

  const knownList = buildKnownNamesLookup(options?.knownNames);
  const knownSet = new Set(knownList);
  let currentSeller = '';
  const detectedSellers: string[] = [];
  const seenSellers = new Set<string>();
  const recordDetectedSeller = (name: string) => {
    const clean = (name || '').trim().toUpperCase();
    if (!clean) return;
    if (!seenSellers.has(clean)) {
      seenSellers.add(clean);
      detectedSellers.push(clean);
    }
  };

  const rows: ExtractedTicketRow[] = [];
  let skippedLines = 0;
  let pendingBareRowIndices: number[] = [];
  let trailingBareRowIndices: number[] = [];
  let hasActiveTopHeader = false;
  let hasFrontPrefixInBlock = false;
  let blockRowCount = 0;
  let blockQtySum = 0;
  let lastWaSenderKey = '';

  // Strip fenced markdown wrappers & [span...]/[cite...] metadata tags before line iteration
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/```[a-zA-Z]*\n?/g, '\n')
    .replace(/```/g, '\n')
    .replace(/\[(?:span|cite)[^\]]*\](?:\([^)]*\))?/gi, '');

  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i];

    // New WhatsApp message / date header starts a new block so trailing sum lines from
    // previous block never leak into the next block, while keeping pending bare rows when
    // the SAME WhatsApp sender sends consecutive unprefixed numbers followed by a trailing item ("5").
    if (isBlockBoundaryHeader(trimmed)) {
      const waSenderKey = extractWhatsAppSenderKey(trimmed);
      const keepPendingBareRun =
        Boolean(waSenderKey) &&
        waSenderKey === lastWaSenderKey &&
        pendingBareRowIndices.length > 0 &&
        !hasActiveTopHeader &&
        !hasFrontPrefixInBlock;
      if (!keepPendingBareRun) {
        pendingBareRowIndices = [];
        trailingBareRowIndices = [];
        hasActiveTopHeader = false;
        hasFrontPrefixInBlock = false;
        blockRowCount = 0;
        blockQtySum = 0;
      }
      lastWaSenderKey = waSenderKey;
    }

    // Check standalone seller header line (e.g. "SUJOY", "MY CHOICE", "SUJOY - 1PM")
    if (!/\d{5}/.test(trimmed) && !trimmed.includes('\t')) {
      const headerSeller = tryParseStandaloneSellerHeader(trimmed, knownList, knownSet);
      if (headerSeller) {
        currentSeller = headerSeller;
        recordDetectedSeller(headerSeller);
        pendingBareRowIndices = [];
        trailingBareRowIndices = [];
        hasActiveTopHeader = false;
        hasFrontPrefixInBlock = false;
        blockRowCount = 0;
        blockQtySum = 0;
        continue;
      }
    }

    // Strip WhatsApp timestamps/labels before checking standalone multiplier line ("10", "M10", "10=", "5)", "10 sem")
    const cleanedCandidate = cleanLineForParsing(trimmed);
    const standaloneSource = cleanedCandidate || trimmed;

    const standalonePrefix = standaloneSource.match(
      /^[-•·=*]*\s*(?:([A-Za-z]{1,2})\s*[-:(/*|=]?\s*(\d{1,3})\)?|(\d{1,3})\s*(?:[=):/|. -]|\s*(?:same|sem|sam|sm|m|d|e))?)\s*$/i
    );
    if (standalonePrefix && !/\d{5}/.test(standaloneSource)) {
      const mVal = parseInt(standalonePrefix[2] || standalonePrefix[3], 10);
      if (VALID_MULTIPLIERS.has(mVal)) {
        const nextPref = `${prefixLetter}${mVal}`;
        const hasLetterOrToken = Boolean(
          standalonePrefix[1] || /(?:same|sem|sam|sm|m|d|e|[=):/])/i.test(standaloneSource)
        );
        const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
        const nextIsTicketLine = Boolean(nextLine && /\d{5}/.test(nextLine) && !isBlockBoundaryHeader(nextLine));
        const nextIsBoundaryOrEof = !nextLine || isBlockBoundaryHeader(nextLine);

        if (pendingBareRowIndices.length > 0 && !hasActiveTopHeader && !hasFrontPrefixInBlock) {
          // Guard: if 2+ tickets are pending and a bare number matches their total qty (e.g. 2 tickets -> "10"),
          // it's a total Qty, NOT an Item!
          let pendingTicketCount = 0;
          for (const idx of pendingBareRowIndices) {
            const r = rows[idx];
            pendingTicketCount += r.range ? getRangeTicketCount(r.number, r.range) : 1;
          }
          const curMult = parseInt(currentPrefix.replace(/\D/g, ''), 10) || 5;
          const looksLikePendingQtyTotal =
            !hasLetterOrToken &&
            pendingTicketCount >= 2 &&
            (mVal === pendingTicketCount * curMult || mVal === pendingTicketCount * 5);

          if (looksLikePendingQtyTotal) {
            skippedLines++;
          } else {
            // Pattern: "12000" on line above (with NO front item yet), standalone "M5"/"10" directly below -> attach to row(s) above
            for (const idx of pendingBareRowIndices) {
              const oldRow = rows[idx];
              const oldMult = parseInt(oldRow.prefix.replace(/\D/g, ''), 10) || 5;
              const tickets = oldRow.range ? getRangeTicketCount(oldRow.number, oldRow.range) : 1;
              blockQtySum = blockQtySum - tickets * oldMult + tickets * mVal;
              rows[idx] = { ...oldRow, prefix: nextPref };
            }
            pendingBareRowIndices = [];
            trailingBareRowIndices = [];
            currentPrefix = nextPref;
            hasActiveTopHeader = false;
          }
        } else if (
          hasLetterOrToken &&
          trailingBareRowIndices.length > 0 &&
          !nextIsTicketLine &&
          !(blockRowCount >= 2 && blockQtySum === mVal && !standalonePrefix[1])
        ) {
          // Pattern: earlier prefixed block, then bare "12000", then trailing explicit "M5" with no ticket rows below it
          for (const idx of trailingBareRowIndices) {
            const oldRow = rows[idx];
            const oldMult = parseInt(oldRow.prefix.replace(/\D/g, ''), 10) || 5;
            const tickets = oldRow.range ? getRangeTicketCount(oldRow.number, oldRow.range) : 1;
            blockQtySum = blockQtySum - tickets * oldMult + tickets * mVal;
            rows[idx] = { ...oldRow, prefix: nextPref };
          }
          trailingBareRowIndices = [];
          currentPrefix = nextPref;
          hasActiveTopHeader = false;
        } else {
          // Exclude trailing block-sum totals like:
          //   "10-87986" + "5*65871" + "15"  OR  "5-20585" + "5-68392" + "10"
          const isTrailingBlockTotal =
            !hasLetterOrToken &&
            ((blockRowCount >= 2 && blockQtySum === mVal) ||
              (blockRowCount >= 1 && nextIsBoundaryOrEof));

          if (!isTrailingBlockTotal) {
            // Standalone header "M5" / "M10" / "10" above ticket rows -> autofill following rows
            currentPrefix = nextPref;
            pendingBareRowIndices = [];
            trailingBareRowIndices = [];
            hasActiveTopHeader = true;
            hasFrontPrefixInBlock = true;
            blockRowCount = 0;
            blockQtySum = 0;
          } else {
            skippedLines++;
          }
        }
        continue;
      }
    }

    const parsed = parseTicketLine(
      trimmed,
      prefixLetter,
      currentPrefix,
      hasFrontPrefixInBlock,
      knownList,
      knownSet,
      currentSeller
    );
    if (parsed.detectedSeller) {
      currentSeller = parsed.detectedSeller;
      recordDetectedSeller(parsed.detectedSeller);
    }
    if (parsed.rows.length > 0) {
      const startIdx = rows.length;
      for (const r of parsed.rows) {
        if (r.sellerName) recordDetectedSeller(r.sellerName);
      }
      rows.push(...parsed.rows);
      currentPrefix = parsed.nextPrefix;
      for (const r of parsed.rows) {
        const mult = parseInt(r.prefix.replace(/\D/g, ''), 10) || 5;
        const tickets = r.range ? getRangeTicketCount(r.number, r.range) : 1;
        blockRowCount += 1;
        blockQtySum += tickets * mult;
      }
      if (parsed.hadFrontPrefix) {
        pendingBareRowIndices = [];
        trailingBareRowIndices = [];
        hasActiveTopHeader = false;
        hasFrontPrefixInBlock = true;
      } else if (parsed.hadExplicitPrefix) {
        pendingBareRowIndices = [];
        trailingBareRowIndices = [];
        hasActiveTopHeader = false;
      } else {
        if (!hasActiveTopHeader) {
          for (let k = 0; k < parsed.rows.length; k++) {
            trailingBareRowIndices.push(startIdx + k);
          }
        }
        if (!hasActiveTopHeader && !hasFrontPrefixInBlock) {
          for (let k = 0; k < parsed.rows.length; k++) {
            pendingBareRowIndices.push(startIdx + k);
          }
        }
      }
    } else {
      skippedLines++;
    }
  }

  const tsv = rows.map((r) => `${r.prefix}\t${r.number}\t${r.range}`).join('\n');

  return {
    rows,
    tsv,
    lastPrefix: currentPrefix,
    skippedLines,
    detectedSellers,
    lastSellerName: currentSeller,
  };
}

/**
 * Repair common OCR character glitches strictly inside numeric ticket tokens
 * without corrupting words like "Booking", "to", or prefix letters (M/D/E).
 */
export function fixOcrDigitGlitches(rawOcrText: string): string {
  return rawOcrText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      // Fix OCR misreading '=' as '==' or '~' or ':' after short prefix like "E5: 41484" / "5~23456"
      let s = line
        .replace(/([A-Za-z]?\d{1,2})\s*[=~]\s*(?=[0-9OlI|SB]{5}\b)/g, '$1=')
        .replace(/[—–−―~]+/g, '-');

      // Repair 5-char tokens that look like 5-digit ticket numbers with 1-2 OCR letter glitches
      // (e.g. "4148O" -> "41480", "l3400" -> "13400", "554S4" -> "55454", "86B45" -> "86845")
      s = s.replace(/(^|[\s=\-/):])([0-9OlI|SB]{5})(?=$|[\s=\-/.,;)])/g, (_m, lead: string, tok: string) => {
        const digitCount = (tok.match(/\d/g) || []).length;
        // Only repair if at least 3 of the 5 characters are already genuine digits
        if (digitCount < 3) return `${lead}${tok}`;
        const repaired = tok
          .replace(/[Oo]/g, '0')
          .replace(/[Il|]/g, '1')
          .replace(/S/g, '5')
          .replace(/B/g, '8');
        return `${lead}${repaired}`;
      });

      // Repair 2-3 char range suffixes after dash/to when mostly digits (e.g. "-O9" -> "-09", "-8S" -> "-85")
      s = s.replace(/([-–—]\s*|\bto[.\s]+)([0-9OlI|]{2,3})(?=$|[\s=\-/.,;)])/gi, (_m, sep: string, tok: string) => {
        const digitCount = (tok.match(/\d/g) || []).length;
        if (digitCount < 1) return `${sep}${tok}`;
        const repaired = tok.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
        return `${sep}${repaired}`;
      });

      return s;
    })
    .join('\n');
}

