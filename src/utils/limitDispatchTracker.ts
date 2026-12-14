import { formatLimitGroup, round2 } from '../engine/calculations';
import { SessionComputation, SessionId } from '../types/ledger';

export type LimitDispatchScope = 'sheet' | 'bill_over10';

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
  } catch {
    // Ignore
  }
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
  const waBase = computation.waUrl ? computation.waUrl.split('?')[0] : '';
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
 * Computes ONLY new / unsent excess entries for SellerBillView's `Limit > cutoff` tab.
 */
export function computeIncrementalCutoffLimit(
  computation: SessionComputation | undefined,
  cutoff: number,
  prefix: string,
  sentRecord: SentLimitRecord
): IncrementalLimitDispatch {
  const sentByNum = sentRecord.sentByNum || {};
  const hasSentHistory = Object.keys(sentByNum).length > 0 || sentRecord.batches > 0;
  const allGroups = computation?.overLimitGroups ?? [];
  const eligibleGroups = allGroups.filter((g) => g.excessQtyPerNum > cutoff + 0.001);

  const nextSentByNum: Record<number, number> = { ...sentByNum };
  const numsByDelta = new Map<number, number[]>();
  let alreadySentTotal = 0;
  let newNumberCount = 0;

  for (const grp of eligibleGroups) {
    const currentExcess = round2(grp.excessQtyPerNum);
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
  const waBase = computation?.waUrl ? computation.waUrl.split('?')[0] : '';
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
