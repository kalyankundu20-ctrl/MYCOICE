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
}

export interface TicketExtractionResult {
  rows: ExtractedTicketRow[];
  tsv: string;
  lastPrefix: string;
  skippedLines: number;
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
export function normalizeRangeSuffix(start5: string, rawEnd: string): string {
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

  // 2-4 digit suffix only — single-digit tokens (1, 5, 6, 8) are draw times (1PM/6PM/8PM) or quantities, never ranges
  if (cleanEnd.length >= 2 && cleanEnd.length <= 4) {
    const prefixPart = start5.slice(0, 5 - cleanEnd.length);
    const candidateStr = prefixPart + cleanEnd;
    const endInt = parseInt(candidateStr, 10);
    if (endInt > startInt && endInt - startInt <= 999) {
      // Reject slip grand totals accidentally read into Col3 (e.g. "5=22010 = 135" -> delta 125, %5===0)
      if (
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
 * Exact ticket count for a normalized 5-digit start & 2-5 digit range suffix (inclusive).
 * Example: ('58870', '8879') -> 10, ('94184', '4186') -> 3, ('21198', '1199') -> 2, ('13495', '05') -> 11.
 */
function getRangeTicketCount(start5: string, normRange: string): number {
  const cleanEnd = normRange.replace(/\D/g, '');
  if (!/^\d{5}$/.test(start5) || cleanEnd.length < 2 || cleanEnd.length > 5) return 1;
  const startInt = parseInt(start5, 10);
  if (cleanEnd.length === 5) {
    const endInt = parseInt(cleanEnd, 10);
    return endInt > startInt && endInt - startInt <= 999 ? endInt - startInt + 1 : 1;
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
 * Cross-check a range row's Col1 multiplier against an explicit written total quantity (e.g. =50pich, =30piss, Col4).
 * When totalQty / ticketCount is an exact integer in {5, 10, 15, 20}, reconcile Col1 to match totalQty.
 */
function reconcilePrefixWithRangeTotal(
  prefixLetter: TicketPrefixLetter,
  currentRowPrefix: string,
  start5: string,
  normRange: string,
  rawTotal: number
): string {
  if (!normRange || !Number.isFinite(rawTotal) || rawTotal <= 0) return currentRowPrefix;
  const count = getRangeTicketCount(start5, normRange);
  if (count < 2) return currentRowPrefix;
  if (rawTotal % count !== 0) return currentRowPrefix;
  const derivedMult = rawTotal / count;
  if (!VALID_MULTIPLIERS.has(derivedMult)) return currentRowPrefix;
  return `${prefixLetter}${derivedMult}`;
}

function resolveEnd5FromSuffix(start5: string, normRange: string): string {
  const cleanEnd = normRange.replace(/\D/g, '');
  if (!/^\d{5}$/.test(start5) || cleanEnd.length < 2 || cleanEnd.length > 5) return '';
  if (cleanEnd.length === 5) return cleanEnd;
  const startInt = parseInt(start5, 10);
  const candidateInt = parseInt(start5.slice(0, 5 - cleanEnd.length) + cleanEnd, 10);
  if (candidateInt > startInt && candidateInt - startInt <= 999) {
    return String(candidateInt).padStart(5, '0');
  }
  if (cleanEnd.length === 2 && cleanEnd.startsWith('0')) {
    const wrapped = candidateInt + 100;
    if (wrapped > startInt && wrapped - startInt <= 19) {
      return String(wrapped).padStart(5, '0');
    }
  }
  return '';
}

function getDigitDiffInfo(a: string, b: string): { dist: number; fromChar: string; toChar: string } {
  if (a.length !== b.length) return { dist: 99, fromChar: '', toChar: '' };
  let dist = 0;
  let fromChar = '';
  let toChar = '';
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      dist++;
      fromChar = a[i];
      toChar = b[i];
    }
  }
  return { dist, fromChar, toChar };
}

/**
 * Higher score = more common handwritten OCR misread direction (fromChar misread instead of true toChar).
 * E.g. Indian crossed "7" is very frequently misread as "2" inside crowded 5-digit start numbers ("58876" -> "58826").
 */
function ocrRepairDirectionScore(misreadChar: string, trueChar: string): number {
  const pair = `${misreadChar}->${trueChar}`;
  if (pair === '2->7' || pair === '9->0' || pair === '1->7') return 4;
  if (pair === '7->1' || pair === '0->9' || pair === '5->6' || pair === '6->5' || pair === '3->8' || pair === '8->3') {
    return 2;
  }
  if (pair === '7->2') return 1;
  return 1;
}

/**
 * Mathematically reconcile a parsed row (prefix, start5, normRange) against an explicit written total qty
 * (e.g. Col4 from AI or "- 5" / "- 10" / "= 50" on the line).
 *
 * 1. If actualCount * validMult === rawTotal, reconcile Col1 multiplier (e.g. E10 58870-8879=50 -> E5).
 * 2. Otherwise, when actualCount contradicts rawTotal (e.g. "58826 - 876 - 5" gives 51 tickets = 255 qty
 *    even though written qty is 5 -> expectedCount = 1!), deterministically repair the 1-digit OCR slip
 *    using the exact equation (end - start + 1) * mult === rawTotal:
 *    - "58826", "876", total 5 -> "58876", "" (single ticket, qty 5!)
 *    - "68822", "873", total 10 -> "68872", "873" (2 tickets, qty 10!)
 */
function reconcileRowWithTotal(
  prefixLetter: TicketPrefixLetter,
  currentRowPrefix: string,
  start5: string,
  normRange: string,
  rawTotal: number
): { prefix: string; number: string; range: string } {
  if (!normRange || !Number.isFinite(rawTotal) || rawTotal <= 0) {
    return { prefix: currentRowPrefix, number: start5, range: normRange };
  }

  const currentMult = parseInt(currentRowPrefix.replace(/\D/g, ''), 10) || 5;
  const actualCount = getRangeTicketCount(start5, normRange);

  // Already mathematically exact
  if (actualCount * currentMult === rawTotal) {
    return { prefix: currentRowPrefix, number: start5, range: normRange };
  }

  // Case A: Only the multiplier carried over wrongly (e.g. E10 58870-8879=50 -> E5)
  const reconciledPrefix = reconcilePrefixWithRangeTotal(
    prefixLetter,
    currentRowPrefix,
    start5,
    normRange,
    rawTotal
  );
  if (reconciledPrefix !== currentRowPrefix) {
    return { prefix: reconciledPrefix, number: start5, range: normRange };
  }

  // Case B: Mathematical contradiction between range span and written total qty!
  if (rawTotal % currentMult !== 0) {
    return { prefix: currentRowPrefix, number: start5, range: normRange };
  }

  const expectedCount = rawTotal / currentMult;
  if (expectedCount < 1 || expectedCount > 50 || expectedCount === actualCount) {
    return { prefix: currentRowPrefix, number: start5, range: normRange };
  }

  const end5 = resolveEnd5FromSuffix(start5, normRange);
  if (!end5) {
    return { prefix: currentRowPrefix, number: start5, range: expectedCount === 1 ? '' : normRange };
  }

  const startInt = parseInt(start5, 10);
  const endInt = parseInt(end5, 10);

  // Single ticket written in "START - END - MULT" format (e.g. "58876 - 876 - 5" misread as "58826 - 876 - 5")
  if (expectedCount === 1) {
    const diff = getDigitDiffInfo(start5, end5);
    if (diff.dist === 1) {
      const fixStartScore =
        ocrRepairDirectionScore(diff.fromChar, diff.toChar) + (normRange.length >= 3 ? 1 : 0);
      const keepStartScore = ocrRepairDirectionScore(diff.toChar, diff.fromChar);
      if (fixStartScore >= keepStartScore) {
        return { prefix: currentRowPrefix, number: end5, range: '' };
      }
    }
    // Never emit a multi-ticket range when written total qty proves it is a single ticket
    return { prefix: currentRowPrefix, number: start5, range: '' };
  }

  // Multi-ticket range (expectedCount >= 2): check 1-digit repair on Start vs 1-digit repair on End
  const candStartInt = endInt - (expectedCount - 1);
  const candEndInt = startInt + (expectedCount - 1);
  const candStart5 =
    candStartInt >= 0 && candStartInt <= 99999 ? String(candStartInt).padStart(5, '0') : '';
  const candEnd5 =
    candEndInt >= 0 && candEndInt <= 99999 ? String(candEndInt).padStart(5, '0') : '';

  const startDiff = candStart5
    ? getDigitDiffInfo(start5, candStart5)
    : { dist: 99, fromChar: '', toChar: '' };
  const endDiff = candEnd5
    ? getDigitDiffInfo(end5, candEnd5)
    : { dist: 99, fromChar: '', toChar: '' };

  if (startDiff.dist === 1 && endDiff.dist > 1 && candStart5) {
    const repairedRange = normalizeRangeSuffix(candStart5, end5);
    if (repairedRange && getRangeTicketCount(candStart5, repairedRange) === expectedCount) {
      return { prefix: currentRowPrefix, number: candStart5, range: repairedRange };
    }
  }

  if (endDiff.dist === 1 && startDiff.dist > 1 && candEnd5) {
    const repairedRange = normalizeRangeSuffix(start5, candEnd5);
    if (repairedRange && getRangeTicketCount(start5, repairedRange) === expectedCount) {
      return { prefix: currentRowPrefix, number: start5, range: repairedRange };
    }
  }

  if (startDiff.dist === 1 && endDiff.dist === 1 && candStart5 && candEnd5) {
    const fixStartScore =
      ocrRepairDirectionScore(startDiff.fromChar, startDiff.toChar) + (normRange.length >= 3 ? 1 : 0);
    const fixEndScore = ocrRepairDirectionScore(endDiff.fromChar, endDiff.toChar);
    if (fixStartScore >= fixEndScore) {
      const repairedRange = normalizeRangeSuffix(candStart5, end5);
      if (repairedRange && getRangeTicketCount(candStart5, repairedRange) === expectedCount) {
        return { prefix: currentRowPrefix, number: candStart5, range: repairedRange };
      }
    } else {
      const repairedRange = normalizeRangeSuffix(start5, candEnd5);
      if (repairedRange && getRangeTicketCount(start5, repairedRange) === expectedCount) {
        return { prefix: currentRowPrefix, number: start5, range: repairedRange };
      }
    }
  }

  return { prefix: currentRowPrefix, number: start5, range: normRange };
}

/**
 * Recover a genuine range suffix when handwritten "=" between the range suffix and total qty
 * gets misread as "2" or omitted (e.g. "m10 - 19600 - 04 = 50" -> "04250" or "0450";
 * "m5 53680-89=50" -> "89250"). Only triggers when direct normalizeRangeSuffix() rejected rawEnd,
 * and requires an exact mathematical match: (end - start + 1) * mult === totalQty.
 */
function recoverGluedRangeWithTotal(
  start5: string,
  rawEnd: string,
  currentPrefix: string,
  prefixLetter: TicketPrefixLetter,
  hasExplicitLeadingPrefix: boolean
): { range: string; prefix: string } | null {
  const clean = rawEnd.replace(/\D/g, '');
  if (!/^\d{5}$/.test(start5) || clean.length < 4 || clean.length > 7) return null;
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
        return { range: normRange, prefix: currentPrefix };
      }
      if (
        !hasExplicitLeadingPrefix &&
        totalQty % count === 0 &&
        VALID_MULTIPLIERS.has(totalQty / count)
      ) {
        return { range: normRange, prefix: `${prefixLetter}${totalQty / count}` };
      }
    }
  }
  return null;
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
  if (!Number.isFinite(val) || val <= 0) return true;

  // Single-digit '-5' (e.g. "5) 18654 — 5", "53680-5") is quantity, not range
  if (clean.length === 1) {
    if (val === lineMult || val === 5) return true;
    // Any single digit <= last digit of start cannot be a range anyway
    const lastDigit = parseInt(start5[4], 10);
    if (val <= lastDigit) return true;
  }

  // Standard quantity suffix like '-5', '-10', '-15', '-20', '-25', '-50'
  if (clean.length === 2 && STANDARD_QTY_TOKENS.has(val)) {
    const startLast2 = parseInt(start5.slice(3), 10);
    // If suffix <= start's last 2 digits (e.g. 53680-10 where 10 <= 80), it's a quantity!
    if (val <= startLast2) return true;
    // If suffix exactly equals the line's multiplier (e.g. M10 53602-10 -> wait: could be 10 qty if large gap? Check if M10 & val===10 when startLast2===0)
    if (val === lineMult && val <= 25 && startLast2 > 0 && val - startLast2 > 9) {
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
  if (/^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(trimmed) && !/\b\d{5}\b/.test(trimmed)) {
    return true;
  }

  // Pure time / session headers (e.g., "8-Pm", "1 PM", "6pm", "Booking: 25/12/2026. 8 pm")
  if (
    !/\b\d{5}\b/.test(trimmed) &&
    (/^[\d\s:-]*(?:am|pm)\b/i.test(trimmed) ||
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

  // Whole-line total markers like "50000 = 50ps TOTAL" or "BOX 12345" (only skip if explicit BOX/BOOK total line without prefix)
  if (/^\s*(?:total|grand\s*total|sum|box|book)\b/i.test(trimmed) && !/[=:-]\s*\d{5}/.test(trimmed)) {
    return true;
  }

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
    // Remove metadata tags like [span], [cite:1]
    .replace(/\[(?:span|cite)[^\]]*\]/gi, '')
    .trim();

  // Strip leading WhatsApp timestamp + sender prefix: "[25/12/26, 7:54:32 PM] Sudeb:" or "25/12/26, 7:54 pm - Sudeb:"
  s = s.replace(
    /^\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\]?\s*(?:-\s*)?[^:\n]{0,40}:\s*/i,
    ''
  );

  // Strip leading "Booking:" / "Book:" / "Ticket:" labels (keep numbers after it)
  s = s.replace(/^(?:booking|ticket|no\.?|sl\.?)\s*[:.-]?\s*/i, '');

  // Strip date prefixes like "25/12/2026. 8 pm " if on same line as numbers
  s = s.replace(/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}[.,\s]*(?:\d{1,2}\s*(?:am|pm))?[.,:\s]*/i, '');

  // Remove explicit total/exclusion tokens anywhere on line:
  //   =50ps, =50piss, =50pich, =70 pis, =50pcs, /5, /10 (when followed by end/space/non-5-digit), BOX, BOOK
  s = s.replace(/=\s*\d+\s*(?:pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc|p|box|book|tk|rs)\b\.?/gi, '');
  s = s.replace(/\b\d+\s*(?:pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc|box|book)\b\.?/gi, '');
  s = s.replace(/\b(?:box|book|total|pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc)\b/gi, '');

  return s.trim();
}

/**
 * Parse a single cleaned line into 0 or more ExtractedTicketRows.
 * Supports:
 * - Already tab-separated rows: "M5\t53680\t89" or "E5\t41484\t"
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
  currentPrefix: string
): { rows: ExtractedTicketRow[]; nextPrefix: string; hadExplicitPrefix: boolean } {
  // Fast path: already strict 2-, 3-, or 4-column TSV (e.g. from AI, Excel, or KK Sheet Copy)
  if (rawLine.includes('\t')) {
    const cols = rawLine.split('\t').map((c) => c.trim());
    // 4-column copied sheet row: "SONU\tM5\t39960\t65" or "\tM5\t39960\t"
    if (cols.length >= 3) {
      const sItem = cols[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const sNum = cols[2].replace(/\D/g, '');
      const sRange = (cols[3] || '').replace(/\D/g, '');
      const sMatch = sItem.match(/^[A-Z]+(\d{1,3})$/);
      if (sMatch && /^\d{5}$/.test(sNum)) {
        const mult = parseInt(sMatch[1], 10);
        const normPrefix = VALID_MULTIPLIERS.has(mult) ? `${prefixLetter}${mult}` : currentPrefix;
        const effectiveMult = parseInt(normPrefix.replace(/\D/g, ''), 10) || 5;
        const normRange =
          sRange && !isLikelyQuantityNotRange(sNum, sRange, effectiveMult, '-')
            ? normalizeRangeSuffix(sNum, sRange)
            : '';
        return {
          rows: [{ prefix: normPrefix, number: sNum, range: normRange }],
          nextPrefix: normPrefix,
          hadExplicitPrefix: VALID_MULTIPLIERS.has(mult),
        };
      }
    }
    if (cols.length >= 2) {
      const c0 = cols[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const c1 = cols[1].replace(/\D/g, '');
      const c2 = (cols[2] || '').replace(/\D/g, '');
      const pMatch = c0.match(/^[A-Z]*(\d{1,3})$/);
      if (pMatch && /^\d{5}$/.test(c1)) {
        const mult = parseInt(pMatch[1], 10);
        const normPrefix = VALID_MULTIPLIERS.has(mult) ? `${prefixLetter}${mult}` : currentPrefix;
        const effectiveMult = parseInt(normPrefix.replace(/\D/g, ''), 10) || 5;
        let normRange =
          c2 && !isLikelyQuantityNotRange(c1, c2, effectiveMult, '-')
            ? normalizeRangeSuffix(c1, c2)
            : '';
        let resolvedPrefix = normPrefix;
        if (!normRange && c2.length >= 4) {
          const recovered = recoverGluedRangeWithTotal(
            c1,
            c2,
            normPrefix,
            prefixLetter,
            VALID_MULTIPLIERS.has(mult)
          );
          if (recovered) {
            normRange = recovered.range;
            resolvedPrefix = recovered.prefix;
          }
        }
        // Optional 4th column from AI OCR carrying written total qty (e.g. "E10\t58870\t8879\t50" or "M5\t58826\t876\t5")
        const rawTotalCol =
          cols.length >= 4 ? parseInt((cols[3] || '').replace(/\D/g, ''), 10) || 0 : 0;
        const reconciled =
          normRange && rawTotalCol > 0
            ? reconcileRowWithTotal(prefixLetter, resolvedPrefix, c1, normRange, rawTotalCol)
            : { prefix: resolvedPrefix, number: c1, range: normRange };
        return {
          rows: [reconciled],
          nextPrefix: reconciled.prefix,
          hadExplicitPrefix: VALID_MULTIPLIERS.has(mult) || reconciled.prefix !== currentPrefix,
        };
      }
      // Also handle blank Col1 with autofill: "\t53680\t89" or "\t58826\t876\t5"
      if (!c0 && /^\d{5}$/.test(c1)) {
        const effectiveMult = parseInt(currentPrefix.replace(/\D/g, ''), 10) || 5;
        let normRange =
          c2 && !isLikelyQuantityNotRange(c1, c2, effectiveMult, '-')
            ? normalizeRangeSuffix(c1, c2)
            : '';
        let resolvedPrefix = currentPrefix;
        if (!normRange && c2.length >= 4) {
          const recovered = recoverGluedRangeWithTotal(c1, c2, currentPrefix, prefixLetter, false);
          if (recovered) {
            normRange = recovered.range;
            resolvedPrefix = recovered.prefix;
          }
        }
        const rawTotalCol =
          cols.length >= 4 ? parseInt((cols[3] || '').replace(/\D/g, ''), 10) || 0 : 0;
        const reconciled =
          normRange && rawTotalCol > 0
            ? reconcileRowWithTotal(prefixLetter, resolvedPrefix, c1, normRange, rawTotalCol)
            : { prefix: resolvedPrefix, number: c1, range: normRange };
        return {
          rows: [reconciled],
          nextPrefix: reconciled.prefix,
          hadExplicitPrefix: reconciled.prefix !== currentPrefix,
        };
      }
    }
  }

  // Capture explicit written total qty (e.g. "=50pich", "=30piss", "=20pis") BEFORE cleanLineForParsing strips it
  const explicitTotalMatch = rawLine.match(
    /=\s*(\d{1,4})\s*(?:pich|pic|pish|pice|pieces|piece|piss|pis|ps|pcs|pc|p)\b/i
  );
  const explicitTotalQty = explicitTotalMatch ? parseInt(explicitTotalMatch[1], 10) : 0;

  const line = cleanLineForParsing(rawLine);
  if (!line || shouldSkipWholeLine(line)) {
    return { rows: [], nextPrefix: currentPrefix, hadExplicitPrefix: false };
  }

  let activePrefix = currentPrefix;
  let hasExplicitLeadingPrefix = false;
  let rest = line;

  // Normalize "(E) (10)", "(10)", "M 5", "M/5", "E-10", "D(10)", "M:15" at line start
  rest = rest.replace(/^\(([A-Za-z]{1,2})\)\s*\((\d{1,3})\)(?=\s|[=\-/_]|$)/, '$1$2');
  rest = rest.replace(/^\(([A-Za-z]{1,2})\)\s*(\d{1,3})\)?(?=\s|[=\-/_)]|$)/, '$1$2');
  rest = rest.replace(/^\((\d{1,3})\)(?=\s|[=\-/_]|$)/, '$1');
  rest = rest.replace(/^([A-Za-z]{1,2})\s*[-:(/]?\s*(\d{1,3})\)?(?=\s|[=\-/_)]|$)/, '$1$2');

  // Normalize number-first Indian lottery shorthand: "10.Sm=15953", "10 sem=15953", "10 same 15953", "10m=15953", "10.5m=15953"
  rest = rest.replace(
    /^(\d{1,3})\s*(?:[.,-]?\s*(?:same|sem|sm|5m|pis|pcs|ps|m|d|e|s|p))\s*(?=[=)\]:/\\_-]|\s+\d{5}\b)/i,
    (full, mult: string) => {
      const mv = parseInt(mult, 10);
      return VALID_MULTIPLIERS.has(mv) ? `${mult} ` : full;
    }
  );

  // Split compact glued codes like "E1062213" -> "E10 62213" or "M2060054-59" -> "M20 60054-59"
  rest = rest.replace(/^([A-Za-z]{1,2})(\d{1,3})(\d{5})(?=$|\s|[-=/_])/, (full, l: string, mult: string, num: string) => {
    const mv = parseInt(mult, 10);
    return VALID_MULTIPLIERS.has(mv) ? `${l}${mult} ${num}` : full;
  });

  // Detect explicit leading prefix before a separator or 5-digit number:
  // Examples: "E5=41484", "M10 53680", "5=23456", "10=13400", "5) 95200", "M5-53680", "5/53680"
  const leadingPrefixMatch = rest.match(
    /^(?:([A-Za-z]{1,2})(\d{1,3})|(\d{1,3}))\s*(?:[=)\]:/\\_-]+\s*|\s+)(?=\d{5}\b)/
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
    for (const part of commaParts) {
      const sub = parseSingleSegment(
        part,
        prefixLetter,
        activePrefix,
        activeMult,
        hasExplicitLeadingPrefix
      );
      if (sub) {
        activePrefix = sub.prefix;
        multiRows.push(sub);
      }
    }
    return {
      rows: multiRows,
      nextPrefix: activePrefix,
      hadExplicitPrefix: hasExplicitLeadingPrefix || multiRows.some((r) => r.prefix !== currentPrefix),
    };
  }

  // Handle shorthand "+" pair like "45896+97" (consecutive -> range 45896\t97) or "45896+99" (two separate rows)
  // When followed by a standalone multiplier ("10" on next line), pendingBareRowIndices upgrades both/pair to E10.
  const plusPairMatch = rest.match(/^(\d{5})\s*\+\s*(\d{2,5})(?:\s*=\s*(\d{1,4})\b)?\s*$/);
  if (plusPairMatch) {
    const pStart = plusPairMatch[1];
    const pRawEnd = plusPairMatch[2];
    const pTotal = explicitTotalQty || (plusPairMatch[3] ? parseInt(plusPairMatch[3], 10) : 0);
    const normEnd = normalizeRangeSuffix(pStart, pRawEnd);
    const count = normEnd ? getRangeTicketCount(pStart, normEnd) : 0;
    if (normEnd && count === 2) {
      const finalPrefix =
        pTotal > 0
          ? reconcilePrefixWithRangeTotal(prefixLetter, activePrefix, pStart, normEnd, pTotal)
          : activePrefix;
      return {
        rows: [{ prefix: finalPrefix, number: pStart, range: normEnd }],
        nextPrefix: finalPrefix,
        hadExplicitPrefix: hasExplicitLeadingPrefix || finalPrefix !== currentPrefix,
      };
    }
    const second5 =
      pRawEnd.length === 5
        ? pRawEnd
        : pStart.slice(0, 5 - pRawEnd.length) + pRawEnd;
    if (/^\d{5}$/.test(second5) && second5 !== pStart) {
      const derivedPairPrefix =
        !hasExplicitLeadingPrefix && pTotal > 0 && pTotal % 2 === 0 && VALID_MULTIPLIERS.has(pTotal / 2)
          ? `${prefixLetter}${pTotal / 2}`
          : activePrefix;
      return {
        rows: [
          { prefix: derivedPairPrefix, number: pStart, range: '' },
          { prefix: derivedPairPrefix, number: second5, range: '' },
        ],
        nextPrefix: derivedPairPrefix,
        hadExplicitPrefix: hasExplicitLeadingPrefix || derivedPairPrefix !== currentPrefix,
      };
    }
  }

  const single = parseSingleSegment(
    rest,
    prefixLetter,
    activePrefix,
    activeMult,
    hasExplicitLeadingPrefix,
    explicitTotalQty
  );
  if (!single) {
    return { rows: [], nextPrefix: currentPrefix, hadExplicitPrefix: false };
  }

  const explicitOnLine =
    hasExplicitLeadingPrefix ||
    single.prefix !== currentPrefix ||
    /(?:^|[\s=\-/,:])([MDEmde])\s*[-:(/]?\s*(5|10|15|20)\s*$/.test(rest) ||
    /[=/\-\s](5|10|15|20)\s*$/.test(rest);

  return { rows: [single], nextPrefix: single.prefix, hadExplicitPrefix: explicitOnLine };
}

function parseSingleSegment(
  segment: string,
  prefixLetter: TicketPrefixLetter,
  activePrefix: string,
  activeMult: number,
  hasExplicitLeadingPrefix: boolean,
  explicitTotalQty = 0
): ExtractedTicketRow | null {
  let s = segment.trim();
  if (!s) return null;

  // Re-check inline prefix on sub-segment (e.g. after comma: "10=54321")
  let segPrefix = activePrefix;
  let segMult = activeMult;
  let segHasLeadingPrefix = hasExplicitLeadingPrefix;

  const inlinePrefix = s.match(
    /^(?:([A-Za-z]{1,2})(\d{1,3})|(\d{1,3}))\s*(?:[=)\]:/\\_-]+\s*|\s+)(?=\d{5}\b)/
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

  // Find the primary 5-digit number
  const startMatch = s.match(/(\d{5})/);
  if (!startMatch || startMatch.index === undefined) return null;

  const start5 = startMatch[1];
  let afterStart = s.slice(startMatch.index + 5).trimEnd();

  // Trailing letter-prefixed multiplier: "12000 M5", "12000-M10", "12000=E15", "12000/D20", "12000-09 M5", "12000 m 20"
  const trailingLetterMult = afterStart.match(/(?:^|[\s=\-/,:])([MDEmde])\s*[-:(/]?\s*(\d{1,3})\s*$/);
  if (trailingLetterMult) {
    const tVal = parseInt(trailingLetterMult[2], 10);
    if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(tVal)) {
      segPrefix = `${prefixLetter}${tVal}`;
      segMult = tVal;
    }
    afterStart = afterStart.slice(0, trailingLetterMult.index).trimEnd();
  }

  if (!afterStart.trim()) {
    return { prefix: segPrefix, number: start5, range: '' };
  }

  // Case 1: Explicit "to" / "_to" / ". To." range (e.g. "to 13409. =50", ". To. 86709. =25", "_to_89")
  const toMatch = afterStart.match(/^[.\s_-]*to[.\s_-]*(\d{1,5})\b(?:[.\s]*=\s*(\d{1,4})\b)?/i);
  if (toMatch) {
    const normRange = normalizeRangeSuffix(start5, toMatch[1]);
    const totalVal = explicitTotalQty || (toMatch[2] ? parseInt(toMatch[2], 10) : 0);
    return normRange && totalVal > 0
      ? reconcileRowWithTotal(prefixLetter, segPrefix, start5, normRange, totalVal)
      : { prefix: segPrefix, number: start5, range: normRange };
  }

  // Case 2: Two trailing numbers: "- 19 - 50", "-455=10", "=89=25", "/83=20", "- 876 - 5", "- 809 5", "- 884 10"
  // First is range suffix, second is total quantity (verifies & reconciles start/range/mult, excluded from Col3).
  const twoTrailing = afterStart.match(/^[-/_+=\s]+(\d{1,5})(?:\s*[=-]\s*|\s+)(\d{1,5})\b/);
  if (twoTrailing) {
    const rawRange = twoTrailing[1];
    const normRange = normalizeRangeSuffix(start5, rawRange);
    const totalVal = explicitTotalQty || parseInt(twoTrailing[2], 10) || 0;
    return normRange && totalVal > 0
      ? reconcileRowWithTotal(prefixLetter, segPrefix, start5, normRange, totalVal)
      : { prefix: segPrefix, number: start5, range: normRange };
  }

  // Case 3: Trailing "=N" (e.g. "53680=10" -> M10, "E5=41484=5" -> qty excluded, "5=65985=89" -> range 89)
  const eqMatch = afterStart.match(/^\s*=\s*(\d{1,5})\b/);
  if (eqMatch) {
    const rawEq = eqMatch[1];
    const eqVal = parseInt(rawEq, 10);
    // User rule: "Agar 53680=10 jaisa format ho, toh prefix M10 banega."
    if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(eqVal) && !rawEq.startsWith('0')) {
      segPrefix = `${prefixLetter}${eqVal}`;
      return { prefix: segPrefix, number: start5, range: '' };
    }
    // If prefix was already given (e.g. "5=65985=89") or eqVal is NOT a standard quantity/multiplier,
    // treat valid range suffixes (like 89 on 65985, 09 on 18706, 989 on 65985) as Column 3 range!
    const isLikelyQty =
      !rawEq.startsWith('0') &&
      (eqVal === segMult ||
        (STANDARD_QTY_TOKENS.has(eqVal) && eqVal <= parseInt(start5.slice(3), 10)));
    if (!isLikelyQty) {
      const normRange = normalizeRangeSuffix(start5, rawEq);
      if (normRange) {
        const finalPrefix =
          explicitTotalQty > 0
            ? reconcilePrefixWithRangeTotal(prefixLetter, segPrefix, start5, normRange, explicitTotalQty)
            : segPrefix;
        return { prefix: finalPrefix, number: start5, range: normRange };
      }
    }
    return { prefix: segPrefix, number: start5, range: '' };
  }

  // Case 4: Trailing "/N" (e.g. "53680/5", "53680/10", "53680/15", "53680/20") — Rule 3 excludes /5, /10 from Col 3
  const slashMatch = afterStart.match(/^\s*\/\s*(\d{1,5})\b/);
  if (slashMatch) {
    const rawSl = slashMatch[1];
    const slVal = parseInt(rawSl, 10);
    if (STANDARD_QTY_TOKENS.has(slVal) && !rawSl.startsWith('0')) {
      if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(slVal)) {
        segPrefix = `${prefixLetter}${slVal}`;
      }
      return { prefix: segPrefix, number: start5, range: '' };
    }
    const normRange = normalizeRangeSuffix(start5, rawSl);
    const finalPrefix =
      normRange && explicitTotalQty > 0
        ? reconcilePrefixWithRangeTotal(prefixLetter, segPrefix, start5, normRange, explicitTotalQty)
        : segPrefix;
    return { prefix: finalPrefix, number: start5, range: normRange };
  }

  // Case 5: Single trailing "-N", "_N", "+N", or " N" (up to 7 digits to catch glued "04=50" -> "04250")
  const dashOrSpaceMatch = afterStart.match(/^([-_+\s]+)(\d{1,7})\b/);
  if (dashOrSpaceMatch) {
    const sep = dashOrSpaceMatch[1].includes('-') ? '-' : ' ';
    const candidate = dashOrSpaceMatch[2];
    const candVal = parseInt(candidate, 10);
    if (isLikelyQuantityNotRange(start5, candidate, segMult, sep)) {
      if (!segHasLeadingPrefix && VALID_MULTIPLIERS.has(candVal) && !candidate.startsWith('0')) {
        segPrefix = `${prefixLetter}${candVal}`;
      }
      return { prefix: segPrefix, number: start5, range: '' };
    }
    let normRange = normalizeRangeSuffix(start5, candidate);
    let resolvedPrefix = segPrefix;
    if (!normRange && candidate.length >= 4) {
      const recovered = recoverGluedRangeWithTotal(
        start5,
        candidate,
        segPrefix,
        prefixLetter,
        segHasLeadingPrefix
      );
      if (recovered) {
        normRange = recovered.range;
        resolvedPrefix = recovered.prefix;
      }
    }
    const finalPrefix =
      normRange && explicitTotalQty > 0
        ? reconcilePrefixWithRangeTotal(prefixLetter, resolvedPrefix, start5, normRange, explicitTotalQty)
        : resolvedPrefix;
    return { prefix: finalPrefix, number: start5, range: normRange };
  }

  return { prefix: segPrefix, number: start5, range: '' };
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
  }
): TicketExtractionResult {
  const prefixLetter: TicketPrefixLetter = options?.prefixLetter || 'M';
  const initMultMatch = (options?.initialPrefix || '').match(/(\d{1,3})/);
  const initMultVal = initMultMatch ? parseInt(initMultMatch[1], 10) : 5;
  let currentPrefix = `${prefixLetter}${VALID_MULTIPLIERS.has(initMultVal) ? initMultVal : 5}`;

  const rows: ExtractedTicketRow[] = [];
  let skippedLines = 0;
  let pendingBareRowIndices: number[] = [];
  let hasActiveTopHeader = false;

  // Strip fenced markdown wrappers before line iteration
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/```[a-zA-Z]*\n?/g, '\n')
    .replace(/```/g, '\n');

  const lines = cleaned.split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Strip WhatsApp timestamps/labels before checking standalone multiplier line ("10", "M10", "10=", "5)", "10 sem")
    const cleanedCandidate = cleanLineForParsing(trimmed);
    const standaloneSource = cleanedCandidate || trimmed;

    const standalonePrefix = standaloneSource.match(
      /^(?:([A-Za-z]{1,2})\s*[-:(/]?\s*(\d{1,3})\)?|(\d{1,3})\s*(?:[=):/.-]|\s*(?:same|sem|sm|m|d|e))?)\s*$/i
    );
    if (standalonePrefix && !/\d{5}/.test(standaloneSource)) {
      const mVal = parseInt(standalonePrefix[2] || standalonePrefix[3], 10);
      if (VALID_MULTIPLIERS.has(mVal)) {
        const nextPref = `${prefixLetter}${mVal}`;
        if (pendingBareRowIndices.length > 0 && !hasActiveTopHeader) {
          // Pattern: "94536" on line above, standalone "10" directly below -> attach to the row(s) above!
          for (const idx of pendingBareRowIndices) {
            rows[idx] = { ...rows[idx], prefix: nextPref };
          }
          pendingBareRowIndices = [];
          currentPrefix = nextPref;
          hasActiveTopHeader = false;
        } else {
          // Pattern: standalone header "10" above ticket rows -> apply to following rows
          currentPrefix = nextPref;
          pendingBareRowIndices = [];
          hasActiveTopHeader = true;
        }
        continue;
      }
    }

    const parsed = parseTicketLine(trimmed, prefixLetter, currentPrefix);
    if (parsed.rows.length > 0) {
      const startIdx = rows.length;
      rows.push(...parsed.rows);
      currentPrefix = parsed.nextPrefix;
      if (parsed.hadExplicitPrefix) {
        pendingBareRowIndices = [];
        hasActiveTopHeader = false;
      } else if (!hasActiveTopHeader) {
        for (let k = 0; k < parsed.rows.length; k++) {
          pendingBareRowIndices.push(startIdx + k);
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

