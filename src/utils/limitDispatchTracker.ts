import { formatLimitGroup, getLimitPrizeRates, getRangeEndInt, pad5, round2 } from '../engine/calculations';
import { OverLimitBreakdownGroup, ParsedWinningNumber, SessionComputation, SessionId } from '../types/ledger';

export type LimitDispatchScope = 'sheet' | 'bill_over20';

export interface SentLimitRecord {
  /** Maps 5-digit integer ticket number (0..99999) -> excess qty already dispatched */
  sentByNum: Record<number, number>;
  /** Number of send batches completed for this date + session */
  batches: number;
  /** Timestamp (ms) of the most recent send */
  lastSentAt: number;
}

export interface IncrementalLimitDispatch {
  hasSentHistory: boolean;
  batches: number;
  /** Total excess qty currently over limit that was ALREADY sent earlier */
  alreadySentTotal: number;
  /** Total NEW / unsent excess qty remaining to send right now */
  newTotal: number;
  /** Count of unique numbers with new unsent excess */
  newNumberCount: number;
  /** Formatted WhatsApp lines ONLY for the new unsent excess */
  newLines: string[];
  /** Ready-to-send WhatsApp message containing ONLY new unsent excess + Total */
  waMessage: string;
  /** Ready-to-open WhatsApp URL containing ONLY new unsent excess */
  waUrl: string;
  /** Snapshot to persist when the user sends this new batch */
  nextRecord: SentLimitRecord;
}

const STORAGE_PREFIX = 'kk_sent_limit_v1::';
export const SENT_LIMIT_UPDATED_EVENT = 'kk-sent-limit-updated';
export const LIMIT_BILL_MAX_ITEM = 20;

export interface SentLimitOver20Entry {
  /** Full sent code, e.g. M35=48543 or M25=61919-20=50 */
  code: string;
  /** Cut excess code above 20, e.g. M15=48543 or M5=61919-20=10 */
  cutCode: string;
  /** Per-number sent item qty (e.g. 35) */
  sentQtyPerNum: number;
  /** Total counted qty included in billableCount (20 * count) */
  countedQty: number;
  /** Total excluded qty above 20 ((sentQtyPerNum - 20) * count), NEVER added to billableCount */
  cutQty: number;
  /** Number of ticket numbers in this range */
  numberCount: number;
}

export interface SentLimitBillSessionSummary {
  sessionId: SessionId;
  prefix: string;
  /** Sent limit count capped at 20 per number (e.g. M35 counts 20, skips 15) */
  billableCount: number;
  /** Unique ticket numbers with sent limit > 0 */
  billableNumberCount: number;
  /** Formatted full sent lines for numbers whose sent limit item > 20 */
  over20Lines: string[];
  /** Detailed >20 entries with both full sent code and excluded excess above 20 */
  over20Entries: SentLimitOver20Entry[];
  /** Total excluded qty above 20 ONLY (e.g. M35 contributes 15, never added to billableCount) */
  over20CutTotal: number;
  /** Total raw qty of >20 items (informational only) */
  over20QtyTotal: number;
  /** Unique ticket numbers with sent limit item > 20 */
  over20NumberCount: number;
  /** Number of send batches recorded for this session */
  batches: number;
}

function notifySentLimitUpdated(
  scope: LimitDispatchScope,
  date: string,
  sessionId: SessionId
): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent(SENT_LIMIT_UPDATED_EVENT, {
        detail: { scope, date, sessionId },
      })
    );
  } catch {
    // Ignore event dispatch errors in restricted environments
  }
}

export const EMPTY_SENT_LIMIT_RECORD: SentLimitRecord = {
  sentByNum: {},
  batches: 0,
  lastSentAt: 0,
};

function makeStorageKey(scope: LimitDispatchScope, date: string, sessionId: SessionId): string {
  const safeDate = (date || 'live').trim() || 'live';
  return `${STORAGE_PREFIX}${scope}::${safeDate}::${sessionId}`;
}

export function loadSentLimitRecord(
  scope: LimitDispatchScope,
  date: string,
  sessionId: SessionId
): SentLimitRecord {
  if (typeof window === 'undefined') return EMPTY_SENT_LIMIT_RECORD;
  try {
    const raw = window.localStorage.getItem(makeStorageKey(scope, date, sessionId));
    if (!raw) return EMPTY_SENT_LIMIT_RECORD;
    const parsed = JSON.parse(raw) as Partial<SentLimitRecord> | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.sentByNum || typeof parsed.sentByNum !== 'object') {
      return EMPTY_SENT_LIMIT_RECORD;
    }
    const cleanMap: Record<number, number> = {};
    for (const [k, v] of Object.entries(parsed.sentByNum)) {
      const num = Number(k);
      const qty = Number(v);
      if (Number.isInteger(num) && num >= 0 && num <= 99999 && Number.isFinite(qty) && qty > 0) {
        cleanMap[num] = round2(qty);
      }
    }
    return {
      sentByNum: cleanMap,
      batches: typeof parsed.batches === 'number' && parsed.batches >= 0 ? parsed.batches : Object.keys(cleanMap).length > 0 ? 1 : 0,
      lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : 0,
    };
  } catch {
    return EMPTY_SENT_LIMIT_RECORD;
  }
}

export function saveSentLimitRecord(
  scope: LimitDispatchScope,
  date: string,
  sessionId: SessionId,
  record: SentLimitRecord
): void {
  if (typeof window === 'undefined') return;
  try {
    const key = makeStorageKey(scope, date, sessionId);
    if (Object.keys(record.sentByNum).length === 0 && record.batches === 0) {
      window.localStorage.removeItem(key);
      notifySentLimitUpdated(scope, date, sessionId);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(record));

    // Opportunistically prune stale records older than 10 days so localStorage stays lean
    const cutoffMs = Date.now() - 10 * 24 * 60 * 60 * 1000;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(STORAGE_PREFIX) || k === key) continue;
      try {
        const item = JSON.parse(window.localStorage.getItem(k) || 'null') as { lastSentAt?: number } | null;
        if (item && typeof item.lastSentAt === 'number' && item.lastSentAt > 0 && item.lastSentAt < cutoffMs) {
          keysToRemove.push(k);
        }
      } catch {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
    notifySentLimitUpdated(scope, date, sessionId);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearSentLimitRecord(
  scope: LimitDispatchScope,
  date: string,
  sessionId: SessionId
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(makeStorageKey(scope, date, sessionId));
    notifySentLimitUpdated(scope, date, sessionId);
  } catch {
    // Ignore
  }
}

/**
 * Summarizes sent sheet limit for Limit Bill:
 * - Every sent number counts up to 20 (LIMIT_BILL_MAX_ITEM) into `billableCount`.
 * - For numbers > 20 (e.g. M35=48543): 20 is added to `billableCount`, while the extra
 *   above 20 (15 -> M15=48543) is NOT added to `billableCount` and is listed separately.
 */
export function summarizeSentLimitForBill(
  date: string,
  sessionId: SessionId,
  prefix: string,
  record?: SentLimitRecord
): SentLimitBillSessionSummary {
  const sentRecord = record ?? loadSentLimitRecord('sheet', date, sessionId);
  const sentByNum = sentRecord.sentByNum || {};
  const over20Threshold = LIMIT_BILL_MAX_ITEM + 0.001;

  let billableCount = 0;
  let billableNumberCount = 0;
  let over20CutTotal = 0;
  let over20QtyTotal = 0;
  let over20NumberCount = 0;
  const over20NumsByQty = new Map<number, number[]>();

  for (const [k, rawQty] of Object.entries(sentByNum)) {
    const num = Number(k);
    const qty = round2(Number(rawQty));
    if (!Number.isInteger(num) || num < 0 || num > 99999 || !Number.isFinite(qty) || qty <= 0) {
      continue;
    }
    billableNumberCount += 1;
    if (qty > over20Threshold) {
      const counted = LIMIT_BILL_MAX_ITEM;
      const cut = round2(qty - LIMIT_BILL_MAX_ITEM);
      billableCount += counted;
      over20CutTotal += cut;
      over20QtyTotal += qty;
      over20NumberCount += 1;
      let arr = over20NumsByQty.get(qty);
      if (!arr) {
        arr = [];
        over20NumsByQty.set(qty, arr);
      }
      arr.push(num);
    } else {
      billableCount += qty;
    }
  }

  const sortedOver20Keys = Array.from(over20NumsByQty.keys()).sort((a, b) => a - b);
  const over20Lines: string[] = [];
  const over20Entries: SentLimitOver20Entry[] = [];
  for (const limVal of sortedOver20Keys) {
    const nums = (over20NumsByQty.get(limVal) || []).sort((a, b) => a - b);
    if (nums.length === 0) continue;
    const cutVal = round2(limVal - LIMIT_BILL_MAX_ITEM);

    // Split into contiguous ranges so each chip knows its exact numberCount and cutQty
    let rangeStart = nums[0];
    let prev = nums[0];
    const ranges: Array<[number, number]> = [];
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === prev + 1) {
        prev = nums[i];
      } else {
        ranges.push([rangeStart, prev]);
        rangeStart = nums[i];
        prev = nums[i];
      }
    }
    ranges.push([rangeStart, prev]);

    for (const [s, e] of ranges) {
      const sliceNums: number[] = [];
      for (let n = s; n <= e; n++) sliceNums.push(n);
      const count = e - s + 1;
      const fullFormatted = formatLimitGroup(limVal, sliceNums, prefix).text.trim();
      const cutFormatted = formatLimitGroup(cutVal, sliceNums, prefix).text.trim();
      if (fullFormatted) {
        over20Lines.push(fullFormatted);
        over20Entries.push({
          code: fullFormatted,
          cutCode: cutFormatted,
          sentQtyPerNum: limVal,
          countedQty: round2(LIMIT_BILL_MAX_ITEM * count),
          cutQty: round2(cutVal * count),
          numberCount: count,
        });
      }
    }
  }

  return {
    sessionId,
    prefix,
    billableCount: round2(billableCount),
    billableNumberCount,
    over20Lines,
    over20Entries,
    over20CutTotal: round2(over20CutTotal),
    over20QtyTotal: round2(over20QtyTotal),
    over20NumberCount,
    batches: sentRecord.batches || 0,
  };
}

export interface SentLimitPrizeMatch {
  number: string;
  rank: string;
  item: string;
  countedQty: number;
  prize: number;
  vc: number;
  svc: number;
  total: number;
}

/**
 * Computes Limit Prize STRICTLY from the already-SENT limit (`sentRecord.sentByNum`),
 * capped at `maxPerNumber` (20) per number — NEVER includes unsent/new limit numbers
 * and NEVER includes the >20 cut excess.
 */
export function computeSentLimitPrizes(
  sentRecord: SentLimitRecord,
  sessionWins: ParsedWinningNumber[],
  prefix: string,
  maxPerNumber = LIMIT_BILL_MAX_ITEM
): { matches: SentLimitPrizeMatch[]; total: number } {
  if (!sessionWins || sessionWins.length === 0) {
    return { matches: [], total: 0 };
  }
  const sentByNum = sentRecord?.sentByNum || {};
  const sentNums = Object.keys(sentByNum)
    .map((k) => Number(k))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 99999 && (sentByNum[n] || 0) > 0)
    .sort((a, b) => a - b);

  if (sentNums.length === 0) {
    return { matches: [], total: 0 };
  }

  const firstSecWins: ParsedWinningNumber[] = [];
  const last4WinMap = new Map<number, ParsedWinningNumber[]>();
  for (let w = 0; w < sessionWins.length; w++) {
    const winObj = sessionWins[w];
    if (winObj.isFirstOrSecond) {
      firstSecWins.push(winObj);
    } else {
      let bucket = last4WinMap.get(winObj.win4DigitsInt);
      if (!bucket) {
        bucket = [];
        last4WinMap.set(winObj.win4DigitsInt, bucket);
      }
      bucket.push(winObj);
    }
  }

  const matches: SentLimitPrizeMatch[] = [];
  let total = 0;

  for (let i = 0; i < sentNums.length; i++) {
    const numInt = sentNums[i];
    const rawSentQty = round2(Number(sentByNum[numInt]) || 0);
    if (rawSentQty <= 0) continue;
    const countedQty = round2(Math.min(rawSentQty, maxPerNumber));
    if (countedQty <= 0) continue;

    const numStr = pad5(numInt);

    for (let w = 0; w < firstSecWins.length; w++) {
      const winObj = firstSecWins[w];
      if (winObj.fullInt === numInt) {
        const rates = getLimitPrizeRates(winObj.rank);
        const prizeAmt = round2(rates.prize * countedQty);
        const vcAmt = round2(rates.vc * countedQty);
        const svcAmt = round2(rates.svc * countedQty);
        const totalAmt = round2(prizeAmt + vcAmt + svcAmt);
        total += totalAmt;
        matches.push({
          number: numStr,
          rank: winObj.rank,
          item: `${prefix}${countedQty}`,
          countedQty,
          prize: prizeAmt,
          vc: vcAmt,
          svc: svcAmt,
          total: totalAmt,
        });
      }
    }

    const matchedLast4 = last4WinMap.get(numInt % 10000);
    if (matchedLast4) {
      for (let m = 0; m < matchedLast4.length; m++) {
        const winObj = matchedLast4[m];
        const rates = getLimitPrizeRates(winObj.rank);
        const prizeAmt = round2(rates.prize * countedQty);
        const vcAmt = round2(rates.vc * countedQty);
        const svcAmt = round2(rates.svc * countedQty);
        const totalAmt = round2(prizeAmt + vcAmt + svcAmt);
        total += totalAmt;
        matches.push({
          number: numStr,
          rank: winObj.rank,
          item: `${prefix}${countedQty}`,
          countedQty,
          prize: prizeAmt,
          vc: vcAmt,
          svc: svcAmt,
          total: totalAmt,
        });
      }
    }
  }

  return {
    matches,
    total: round2(total),
  };
}

/**
 * Computes ONLY the new / unsent over-limit excess for a session sheet, preserving exact
 * row-by-row sheet ordering and exact `formatLimitGroup` formatting.
 *
 * Example:
 * - Batch 1 sent: 65874 had excess 5 (`M5=65874`) -> stored as sentByNum[65874] = 5.
 * - Later: 65874 gets +10 more tickets (now excess 15) and 81234 gets excess 5.
 * - Batch 2 sends ONLY: `M10=65874`, `M5=81234`, `Total 15` (never re-sends the original 5!).
 */
export function computeIncrementalSessionLimit(
  computation: SessionComputation,
  limitThreshold: number,
  sentRecord: SentLimitRecord
): IncrementalLimitDispatch {
  const sentByNum = sentRecord.sentByNum || {};
  const hasSentHistory = Object.keys(sentByNum).length > 0 || sentRecord.batches > 0;
  const thresholdLimit = limitThreshold + 0.001;
  const numberTotals = computation.numberTotals;

  // Map each ticket number to its last valid row index so output preserves exact sheet order
  const lastRowForNumber = new Int32Array(100000);
  lastRowForNumber.fill(-1);
  for (let j = 0; j < computation.rows.length; j++) {
    const r = computation.rows[j];
    if (r.startNumInt === null || r.rangeEndInt === null || r.statusType === 'invalid') {
      continue;
    }
    for (let num = r.startNumInt; num <= r.rangeEndInt; num++) {
      lastRowForNumber[num] = j;
    }
  }

  const nextSentByNum: Record<number, number> = { ...sentByNum };
  const newLines: string[] = [];
  let newTotal = 0;
  let alreadySentTotal = 0;
  let newNumberCount = 0;

  for (let j = 0; j < computation.rows.length; j++) {
    const r = computation.rows[j];
    if (r.startNumInt === null || r.rangeEndInt === null || r.statusType === 'invalid') {
      continue;
    }
    const deltaGroups: Record<string, number[]> = Object.create(null);
    const deltaKeys: number[] = [];

    for (let num = r.startNumInt; num <= r.rangeEndInt; num++) {
      if (lastRowForNumber[num] !== j) continue;
      const total = numberTotals[num];
      if (total <= thresholdLimit) continue;

      const currentExcess = round2(total - limitThreshold);
      const prevSent = sentByNum[num] || 0;
      const sentPortion = Math.min(prevSent, currentExcess);
      if (sentPortion > 0) {
        alreadySentTotal += sentPortion;
      }

      const delta = round2(currentExcess - prevSent);
      if (delta > 0.001) {
        const key = String(delta);
        if (!deltaGroups[key]) {
          deltaGroups[key] = [];
          deltaKeys.push(delta);
        }
        deltaGroups[key].push(num);
        newNumberCount += 1;
        nextSentByNum[num] = currentExcess;
      }
    }

    if (deltaKeys.length > 0) {
      deltaKeys.sort((a, b) => a - b);
      const rowLines: string[] = [];
      for (let k = 0; k < deltaKeys.length; k++) {
        const limVal = deltaKeys[k];
        const nums = deltaGroups[String(limVal)];
        const groupInfo = formatLimitGroup(limVal, nums, computation.prefix);
        rowLines.push(groupInfo.text);
        newTotal += groupInfo.lineTotal;
      }
      newLines.push(rowLines.join('\n'));
    }
  }

  newTotal = round2(newTotal);
  alreadySentTotal = round2(alreadySentTotal);

  const waLines = [...newLines];
  if (newTotal > 0) {
    waLines.push(`Total ${newTotal}`);
  }
  const waMessage = waLines.join('\n');
  const waBase =
    computation.waBaseUrl || (computation.waUrl ? computation.waUrl.split('?')[0] : '');
  const waUrl =
    newTotal > 0 && waBase
      ? `${waBase}?text=${encodeURIComponent(waMessage)}`
      : '';

  return {
    hasSentHistory,
    batches: sentRecord.batches,
    alreadySentTotal,
    newTotal,
    newNumberCount,
    newLines,
    waMessage,
    waUrl,
    nextRecord: {
      sentByNum: nextSentByNum,
      batches: sentRecord.batches + (newTotal > 0 ? 1 : 0),
      lastSentAt: Date.now(),
    },
  };
}

/**
 * Computes ONLY new / unsent excess entries for SellerBillView's `Limit >20` (all sellers combined) tab.
 */
export function computeIncrementalGroupLimit(
  groups: OverLimitBreakdownGroup[],
  waBaseUrl: string,
  prefix: string,
  sentRecord: SentLimitRecord
): IncrementalLimitDispatch {
  const sentByNum = sentRecord.sentByNum || {};
  const hasSentHistory = Object.keys(sentByNum).length > 0 || sentRecord.batches > 0;

  const nextSentByNum: Record<number, number> = { ...sentByNum };
  const numsByDelta = new Map<number, number[]>();
  let alreadySentTotal = 0;
  let newNumberCount = 0;

  for (const grp of groups) {
    const currentExcess = round2(grp.excessQtyPerNum);
    if (currentExcess <= 0.001) continue;
    for (let num = grp.startInt; num <= grp.endInt; num++) {
      const prevSent = sentByNum[num] || 0;
      const sentPortion = Math.min(prevSent, currentExcess);
      if (sentPortion > 0) {
        alreadySentTotal += sentPortion;
      }
      const delta = round2(currentExcess - prevSent);
      if (delta > 0.001) {
        let arr = numsByDelta.get(delta);
        if (!arr) {
          arr = [];
          numsByDelta.set(delta, arr);
        }
        arr.push(num);
        newNumberCount += 1;
        nextSentByNum[num] = currentExcess;
      }
    }
  }

  const sortedDeltaKeys = Array.from(numsByDelta.keys()).sort((a, b) => a - b);
  const newLines: string[] = [];
  let newTotal = 0;
  for (const limVal of sortedDeltaKeys) {
    const nums = (numsByDelta.get(limVal) || []).sort((a, b) => a - b);
    if (nums.length === 0) continue;
    const info = formatLimitGroup(limVal, nums, prefix);
    newLines.push(info.text);
    newTotal += info.lineTotal;
  }

  newTotal = round2(newTotal);
  alreadySentTotal = round2(alreadySentTotal);

  const waLines = [...newLines];
  if (newTotal > 0) {
    waLines.push(`Total ${newTotal}`);
  }
  const waMessage = waLines.join('\n');
  const waUrl =
    newTotal > 0 && waBaseUrl
      ? `${waBaseUrl}?text=${encodeURIComponent(waMessage)}`
      : '';

  return {
    hasSentHistory,
    batches: sentRecord.batches,
    alreadySentTotal,
    newTotal,
    newNumberCount,
    newLines,
    waMessage,
    waUrl,
    nextRecord: {
      sentByNum: nextSentByNum,
      batches: sentRecord.batches + (newTotal > 0 ? 1 : 0),
      lastSentAt: Date.now(),
    },
  };
}

// =============================================================================
// MANUAL LIMIT ENTRIES (Exact Count — NEVER cut at 10 or 20!)
// =============================================================================

export interface ManualLimitEntry {
  id: string;
  sessionId: SessionId;
  /** Exact prefix character used (M / D / E) */
  prefix: string;
  /** Exact item multiplier per number — NEVER cut (e.g. E10 -> 10, E20 -> 20, E35 -> 35) */
  qtyPerNum: number;
  startInt: number;
  endInt: number;
  /** Number of ticket numbers in [startInt..endInt] */
  numberCount: number;
  /** Exact total tickets = round2(qtyPerNum * numberCount) */
  totalQty: number;
  /** Display label such as E20=78496 or E5=91396-98=15 */
  label: string;
  addedAt: number;
}

const MANUAL_STORAGE_PREFIX = 'kk_manual_limit_v1::';

function makeManualStorageKey(date: string, sessionId: SessionId): string {
  const safeDate = (date || 'live').trim() || 'live';
  return `${MANUAL_STORAGE_PREFIX}${safeDate}::${sessionId}`;
}

export function sessionPrefixForId(sessionId: SessionId): string {
  return sessionId === '1PM' ? 'M' : sessionId === '6PM' ? 'D' : 'E';
}

export function loadManualLimitEntries(date: string, sessionId: SessionId): ManualLimitEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(makeManualStorageKey(date, sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ManualLimitEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const qtyPerNum = round2(Number(item.qtyPerNum));
      const startInt = Number(item.startInt);
      const endInt = Number(item.endInt);
      if (
        !Number.isFinite(qtyPerNum) ||
        qtyPerNum <= 0 ||
        !Number.isInteger(startInt) ||
        startInt < 0 ||
        startInt > 99999 ||
        !Number.isInteger(endInt) ||
        endInt < startInt ||
        endInt > 99999
      ) {
        continue;
      }
      const numberCount = endInt - startInt + 1;
      const totalQty = round2(qtyPerNum * numberCount);
      const prefix =
        typeof item.prefix === 'string' && item.prefix.trim()
          ? item.prefix.trim().toUpperCase().slice(0, 1)
          : sessionPrefixForId(sessionId);
      const sStr = pad5(startInt);
      const eStr = pad5(endInt);
      const label =
        typeof item.label === 'string' && item.label.trim()
          ? item.label.trim()
          : startInt === endInt
            ? `${prefix}${qtyPerNum}=${sStr}`
            : `${prefix}${qtyPerNum}=${sStr}-${sStr.slice(0, 3) === eStr.slice(0, 3) ? eStr.slice(-2) : eStr}=${totalQty}`;
      out.push({
        id: typeof item.id === 'string' && item.id ? item.id : `man-${startInt}-${endInt}-${out.length}`,
        sessionId,
        prefix,
        qtyPerNum,
        startInt,
        endInt,
        numberCount,
        totalQty,
        label,
        addedAt: typeof item.addedAt === 'number' ? item.addedAt : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveManualLimitEntries(
  date: string,
  sessionId: SessionId,
  entries: ManualLimitEntry[]
): void {
  if (typeof window === 'undefined') return;
  try {
    const key = makeManualStorageKey(date, sessionId);
    if (entries.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(entries));
    }
    notifySentLimitUpdated('sheet', date, sessionId);
  } catch {
    // Ignore storage quota errors
  }
}

export function addManualLimitEntries(
  date: string,
  newEntries: ManualLimitEntry[]
): Record<SessionId, ManualLimitEntry[]> {
  const bySession: Record<SessionId, ManualLimitEntry[]> = {
    '1PM': loadManualLimitEntries(date, '1PM'),
    '6PM': loadManualLimitEntries(date, '6PM'),
    '8PM': loadManualLimitEntries(date, '8PM'),
  };
  const touched = new Set<SessionId>();
  for (const entry of newEntries) {
    bySession[entry.sessionId] = [...bySession[entry.sessionId], entry];
    touched.add(entry.sessionId);
  }
  for (const sid of touched) {
    saveManualLimitEntries(date, sid, bySession[sid]);
  }
  return bySession;
}

export function removeManualLimitEntry(
  date: string,
  sessionId: SessionId,
  entryId: string
): ManualLimitEntry[] {
  const next = loadManualLimitEntries(date, sessionId).filter((e) => e.id !== entryId);
  saveManualLimitEntries(date, sessionId, next);
  return next;
}

export function clearManualLimitEntries(date: string, sessionId: SessionId): void {
  saveManualLimitEntries(date, sessionId, []);
}

/**
 * Parses pasted manual limit lines into exact ManualLimitEntry records (NO cutting!).
 * Supports Excel/Sheet tab-separated (`E20\t78496`), space-separated (`E5 91396`),
 * WhatsApp format (`E5=91396-98=15`, `M10=54321`), range end column (`E10\t78496\t78498`),
 * and comma-separated pairs.
 *
 * When `targetSession === 'AUTO'`, prefix M -> 1PM, D -> 6PM, E -> 8PM (fallback `fallbackSession`).
 */
export function parseManualLimitText(
  rawText: string,
  targetSession: 'AUTO' | SessionId,
  fallbackSession: SessionId = '8PM'
): { entries: ManualLimitEntry[]; skippedLines: string[] } {
  const entries: ManualLimitEntry[] = [];
  const skippedLines: string[] = [];
  if (!rawText || !rawText.trim()) return { entries, skippedLines };

  // Split by newlines or commas (when multiple pairs are comma-separated on one line)
  const rawSegments = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split(/[\n,]+/);

  const now = Date.now();
  let seq = 0;

  for (const rawSeg of rawSegments) {
    const trimmed = rawSeg.trim();
    if (!trimmed) continue;
    // Skip summary/header lines like "Total 150"
    if (/^total\b/i.test(trimmed)) continue;

    // Normalize `=` and whitespace/tabs into clean tokens
    // Pattern 1: Prefix+Item = Start[-End][=Sum]  e.g. E20=78496, M5=65874-76=15
    // Pattern 2: Prefix+Item <tab/space> Start [<tab/space> End] e.g. E20\t78496 or E10\t78496\t78498
    // Pattern 3: PlainQty <tab/space> Start[-End] e.g. 10\t78496
    const parts = trimmed
      .split(/[\t=\s]+/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length < 2) {
      skippedLines.push(trimmed);
      continue;
    }

    const itemToken = parts[0].toUpperCase();
    const itemMatch = itemToken.match(/^([MDE])?(\d+(?:\.\d+)?)$/);
    if (!itemMatch) {
      skippedLines.push(trimmed);
      continue;
    }

    const explicitPrefix = itemMatch[1] || '';
    const qtyPerNum = round2(parseFloat(itemMatch[2]));
    if (!Number.isFinite(qtyPerNum) || qtyPerNum <= 0) {
      skippedLines.push(trimmed);
      continue;
    }

    let resolvedSession: SessionId;
    if (targetSession !== 'AUTO') {
      resolvedSession = targetSession;
    } else if (explicitPrefix === 'M') {
      resolvedSession = '1PM';
    } else if (explicitPrefix === 'D') {
      resolvedSession = '6PM';
    } else if (explicitPrefix === 'E') {
      resolvedSession = '8PM';
    } else {
      resolvedSession = fallbackSession;
    }
    const prefix = explicitPrefix || sessionPrefixForId(resolvedSession);

    const numToken = parts[1];
    let startStr = '';
    let endStr = '';

    if (numToken.includes('-')) {
      const rangeParts = numToken.split('-').map((s) => s.trim());
      startStr = rangeParts[0] || '';
      endStr = rangeParts[1] || '';
    } else {
      startStr = numToken;
      // Optional 3rd column is End number ONLY if original segment didn't use `=` total syntax
      const isEqualsSummary = trimmed.includes('=') && parts.length >= 3;
      if (!isEqualsSummary && parts[2] && /^\d{1,5}$/.test(parts[2])) {
        endStr = parts[2];
      }
    }

    const startDigits = startStr.replace(/\D/g, '');
    if (!startDigits || startDigits.length > 5) {
      skippedLines.push(trimmed);
      continue;
    }
    const startInt = parseInt(startDigits, 10);
    if (!Number.isInteger(startInt) || startInt < 0 || startInt > 99999) {
      skippedLines.push(trimmed);
      continue;
    }

    const endDigits = endStr.replace(/\D/g, '');
    const endInt = endDigits ? getRangeEndInt(startInt, endDigits, 0) : startInt;
    if (endInt < startInt || endInt > 99999 || endInt - startInt > 10000) {
      skippedLines.push(trimmed);
      continue;
    }

    const numberCount = endInt - startInt + 1;
    const totalQty = round2(qtyPerNum * numberCount);
    const sStr = pad5(startInt);
    const eStr = pad5(endInt);
    const label =
      startInt === endInt
        ? `${prefix}${qtyPerNum}=${sStr}`
        : `${prefix}${qtyPerNum}=${sStr}-${sStr.slice(0, 3) === eStr.slice(0, 3) ? eStr.slice(-2) : eStr}=${totalQty}`;

    seq += 1;
    entries.push({
      id: `man-${now}-${seq}-${Math.random().toString(36).slice(2, 6)}`,
      sessionId: resolvedSession,
      prefix,
      qtyPerNum,
      startInt,
      endInt,
      numberCount,
      totalQty,
      label,
      addedAt: now,
    });
  }

  return { entries, skippedLines };
}

/**
 * Computes Limit Prize for Manual Limit entries using EXACT entered qty (NO 10/20 cut!).
 */
export function computeManualLimitPrizes(
  manualEntries: ManualLimitEntry[],
  sessionWins: ParsedWinningNumber[]
): { matches: SentLimitPrizeMatch[]; total: number } {
  if (!manualEntries || manualEntries.length === 0 || !sessionWins || sessionWins.length === 0) {
    return { matches: [], total: 0 };
  }

  const firstSecWins: ParsedWinningNumber[] = [];
  const last4WinMap = new Map<number, ParsedWinningNumber[]>();
  for (let w = 0; w < sessionWins.length; w++) {
    const winObj = sessionWins[w];
    if (winObj.isFirstOrSecond) {
      firstSecWins.push(winObj);
    } else {
      let bucket = last4WinMap.get(winObj.win4DigitsInt);
      if (!bucket) {
        bucket = [];
        last4WinMap.set(winObj.win4DigitsInt, bucket);
      }
      bucket.push(winObj);
    }
  }

  const matches: SentLimitPrizeMatch[] = [];
  let total = 0;

  for (const entry of manualEntries) {
    const qty = round2(entry.qtyPerNum);
    if (qty <= 0) continue;

    for (let numInt = entry.startInt; numInt <= entry.endInt; numInt++) {
      const numStr = pad5(numInt);

      for (let w = 0; w < firstSecWins.length; w++) {
        const winObj = firstSecWins[w];
        if (winObj.fullInt === numInt) {
          const rates = getLimitPrizeRates(winObj.rank);
          const prizeAmt = round2(rates.prize * qty);
          const vcAmt = round2(rates.vc * qty);
          const svcAmt = round2(rates.svc * qty);
          const totalAmt = round2(prizeAmt + vcAmt + svcAmt);
          total += totalAmt;
          matches.push({
            number: numStr,
            rank: winObj.rank,
            item: `${entry.prefix}${qty}`,
            countedQty: qty,
            prize: prizeAmt,
            vc: vcAmt,
            svc: svcAmt,
            total: totalAmt,
          });
        }
      }

      const matchedLast4 = last4WinMap.get(numInt % 10000);
      if (matchedLast4) {
        for (let m = 0; m < matchedLast4.length; m++) {
          const winObj = matchedLast4[m];
          const rates = getLimitPrizeRates(winObj.rank);
          const prizeAmt = round2(rates.prize * qty);
          const vcAmt = round2(rates.vc * qty);
          const svcAmt = round2(rates.svc * qty);
          const totalAmt = round2(prizeAmt + vcAmt + svcAmt);
          total += totalAmt;
          matches.push({
            number: numStr,
            rank: winObj.rank,
            item: `${entry.prefix}${qty}`,
            countedQty: qty,
            prize: prizeAmt,
            vc: vcAmt,
            svc: svcAmt,
            total: totalAmt,
          });
        }
      }
    }
  }

  return {
    matches,
    total: round2(total),
  };
}

