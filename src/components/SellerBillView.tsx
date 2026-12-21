import { AlertTriangle, ArrowUpRight, Check, Copy, ExternalLink, Eye, EyeOff, FileText, Loader2, Plus, RotateCcw, Send, ShieldAlert, Table2, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LIMIT_WHATSAPP,
  formatDateDDMMYYYY,
  formatINR,
  formatLimitGroup,
  normalizePhone,
  round2,
} from '../engine/calculations';
import {
  LimitBillState,
  LimitPrizeSessionGroup,
  OverLimitBreakdownGroup,
  ParsedWinningNumber,
  Seller,
  SellerBillRow,
  SessionComputation,
  SessionId,
} from '../types/ledger';
import { BillReceiptPayload, sendBillCardDirectToWhatsApp } from '../utils/billImageGenerator';
import { getSellerSessionLockStatus } from '../utils/sessionLock';
import { AppSounds } from '../utils/sound';
import {
  addManualLimitEntries,
  clearManualLimitEntries,
  clearSentLimitRecord,
  computeIncrementalGroupLimit,
  computeManualLimitPrizes,
  computeSentLimitPrizes,
  EMPTY_SENT_LIMIT_RECORD,
  LIMIT_BILL_MAX_ITEM,
  loadManualLimitEntries,
  loadSentLimitRecord,
  ManualLimitEntry,
  parseManualLimitText,
  removeManualLimitEntry,
  saveSentLimitRecord,
  SENT_LIMIT_UPDATED_EVENT,
  SentLimitRecord,
  summarizeSentLimitForBill,
} from '../utils/limitDispatchTracker';
import { ActiveFormulaSession, FormulaNumberInput, SheetFormulaBar } from './FormulaNumberInput';

/** Bill tab shows any single number whose combined total across all sellers exceeds 20 (> 20). */
const BILL_COMBINED_LIMIT = 20;

const SESSION_META: Record<SessionId, { label: string; badgeClass: string }> = {
  '1PM': { label: '1PM Morning', badgeClass: 'bg-indigo-950 text-amber-300' },
  '6PM': { label: '6PM Day', badgeClass: 'bg-sky-900 text-sky-100' },
  '8PM': { label: '8PM Evening', badgeClass: 'bg-slate-900 text-emerald-300' },
};

function formatGroupLimitCode(prefix: string, grp: OverLimitBreakdownGroup): string {
  if (grp.startNum === grp.endNum) {
    return `${prefix}${grp.excessQtyPerNum}=${grp.startNum}`;
  }
  const rangeLabel =
    grp.startNum.slice(0, 3) === grp.endNum.slice(0, 3)
      ? `${grp.startNum}-${grp.endNum.slice(-2)}`
      : `${grp.startNum}-${grp.endNum}`;
  const lineSum = round2(grp.excessQtyPerNum * grp.count);
  return `${prefix}${grp.excessQtyPerNum}=${rangeLabel}=${lineSum}`;
}

interface SellerBillViewProps {
  date: string;
  onChangeDate: (newDate: string) => void;
  bills: SellerBillRow[];
  onUpdateSeller: (sellerId: string, patch: Partial<Seller>) => void;
  onAddSeller: (seller: Omit<Seller, 'id'>) => void;
  onDeleteSeller: (sellerId: string) => void;
  onRolloverDay: () => void;
  onPreviewMessage: (
    title: string,
    subtitle: string,
    message: string,
    waUrl: string,
    billData?: BillReceiptPayload
  ) => void;
  hideRollover?: boolean;
  readOnlyDate?: boolean;
  lockedSellerId?: string;
  sessionComputations?: Record<SessionId, SessionComputation>;
  limitThreshold?: number;
  limitGrandTotal?: number;
  limitPrizeGroups?: LimitPrizeSessionGroup[];
  parsedWinning?: Record<SessionId, ParsedWinningNumber[]>;
  limitBill?: LimitBillState;
  onUpdateLimitBill?: (patch: Partial<LimitBillState>) => void;
  agencyWhatsappNumber?: string;
  onOpenSession?: (sessionId: SessionId) => void;
}

export const SellerBillView = memo(function SellerBillView({
  date,
  bills,
  onUpdateSeller,
  onAddSeller,
  onDeleteSeller,
  onRolloverDay,
  onPreviewMessage,
  hideRollover = false,
  lockedSellerId,
  sessionComputations,
  parsedWinning,
  limitBill,
  onUpdateLimitBill,
  agencyWhatsappNumber,
  onOpenSession,
}: SellerBillViewProps) {
  const [viewMode, setViewMode] = useState<'all' | 'limit'>('all');
  const [limitSessionFilter, setLimitSessionFilter] = useState<'ALL' | SessionId>('ALL');
  const [istClockNow, setIstClockNow] = useState<Date>(() => new Date());
  const [copiedLimitKey, setCopiedLimitKey] = useState<string | null>(null);

  // Refresh IST clock every 15s so the Limit >20 button automatically switches 1PM -> 6PM -> 8PM at exact Master cutoff times
  useEffect(() => {
    const timer = window.setInterval(() => {
      setIstClockNow(new Date());
    }, 15000);
    return () => window.clearInterval(timer);
  }, []);
  const [showRateMobile, setShowRateMobile] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newMobile, setNewMobile] = useState('91');
  const [newRate, setNewRate] = useState('10');
  const [newDue, setNewDue] = useState(0);
  const [confirmRollover, setConfirmRollover] = useState(false);
  const [activeFormula, setActiveFormula] = useState<ActiveFormulaSession | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    seller: SellerBillRow;
    step: 1 | 2;
  } | null>(null);
  const [sendingBillId, setSendingBillId] = useState<string | null>(null);
  const [waCardToast, setWaCardToast] = useState<{
    message: string;
    waUrl: string;
  } | null>(null);

  const handleActiveFormulaChange = useCallback(
    (session: ActiveFormulaSession | null, ownerId: string) => {
      if (session === null) {
        setActiveFormula((prev) => (prev && prev.id === ownerId ? null : prev));
      } else {
        setActiveFormula(session);
      }
    },
    []
  );

  const requestDeleteSeller = (seller: SellerBillRow) => {
    if (lockedSellerId && seller.id === lockedSellerId) return;
    AppSounds.warning();
    setDeleteConfirm({ seller, step: 1 });
  };

  const openBillPreview = (row: SellerBillRow) => {
    AppSounds.tap();
    const dateStr = formatDateDDMMYYYY(date);
    onPreviewMessage(
      `${row.name} — Bill Card`,
      `${dateStr} • Net ${formatINR(row.total)}`,
      row.waMessage,
      '',
      { bill: row, dateStr }
    );
  };

  const handleSendBillCard = async (
    row: SellerBillRow,
    photoType: 'bill' | 'prize' = 'bill'
  ) => {
    if (sendingBillId) return;
    const dateStr = formatDateDDMMYYYY(date);
    const key = `${row.id}:${photoType}`;
    setSendingBillId(key);
    try {
      const res = await sendBillCardDirectToWhatsApp({ bill: row, dateStr }, photoType);
      AppSounds.success();
      const label = res.photoType === 'prize' ? '2nd Photo (Prize List)' : '1st Photo (Bill)';
      const msg =
        res.method === 'copied_direct'
          ? res.hasNumber
            ? `${row.name} ka ${label} copy ho gaya — WhatsApp chat me bas Paste → Send karein.`
            : `${row.name} ka ${label} copy ho gaya — WhatsApp me Paste karein (number Rate & Mob me add karein).`
          : `${row.name} ka ${label} PNG save ho gaya — WhatsApp chat me attach karke bhej dein.`;
      setWaCardToast({ message: msg, waUrl: res.waUrl });
      window.setTimeout(() => {
        setWaCardToast((curr) => (curr?.message === msg ? null : curr));
      }, 6500);
    } catch {
      openBillPreview(row);
    } finally {
      setSendingBillId(null);
    }
  };

  const visibleBills = bills;

  // Per-session sent limit history for Bill tab `Limit >20` so new entries send separately
  const [sentBillLimitBySession, setSentBillLimitBySession] = useState<
    Record<SessionId, SentLimitRecord>
  >(() => ({
    '1PM': loadSentLimitRecord('bill_over20', date, '1PM'),
    '6PM': loadSentLimitRecord('bill_over20', date, '6PM'),
    '8PM': loadSentLimitRecord('bill_over20', date, '8PM'),
  }));

  // Per-session sent sheet limit history (`1PM`, `6PM`, `8PM` Send Limit) for Limit Bill below Total
  const [sentSheetLimitBySession, setSentSheetLimitBySession] = useState<
    Record<SessionId, SentLimitRecord>
  >(() => ({
    '1PM': loadSentLimitRecord('sheet', date, '1PM'),
    '6PM': loadSentLimitRecord('sheet', date, '6PM'),
    '8PM': loadSentLimitRecord('sheet', date, '8PM'),
  }));

  // Per-session manual limit entries (exact count — never cut at 10 or 20)
  const [manualLimitBySession, setManualLimitBySession] = useState<
    Record<SessionId, ManualLimitEntry[]>
  >(() => ({
    '1PM': loadManualLimitEntries(date, '1PM'),
    '6PM': loadManualLimitEntries(date, '6PM'),
    '8PM': loadManualLimitEntries(date, '8PM'),
  }));
  const [showManualLimitBox, setShowManualLimitBox] = useState(false);
  const [manualTargetSession, setManualTargetSession] = useState<'AUTO' | SessionId>('AUTO');
  const [manualLimitText, setManualLimitText] = useState('');

  useEffect(() => {
    const reloadSentRecords = () => {
      setSentBillLimitBySession({
        '1PM': loadSentLimitRecord('bill_over20', date, '1PM'),
        '6PM': loadSentLimitRecord('bill_over20', date, '6PM'),
        '8PM': loadSentLimitRecord('bill_over20', date, '8PM'),
      });
      setSentSheetLimitBySession({
        '1PM': loadSentLimitRecord('sheet', date, '1PM'),
        '6PM': loadSentLimitRecord('sheet', date, '6PM'),
        '8PM': loadSentLimitRecord('sheet', date, '8PM'),
      });
      setManualLimitBySession({
        '1PM': loadManualLimitEntries(date, '1PM'),
        '6PM': loadManualLimitEntries(date, '6PM'),
        '8PM': loadManualLimitEntries(date, '8PM'),
      });
    };
    reloadSentRecords();
    const handleUpdated = () => reloadSentRecords();
    window.addEventListener(SENT_LIMIT_UPDATED_EVENT, handleUpdated);
    window.addEventListener('storage', handleUpdated);
    return () => {
      window.removeEventListener(SENT_LIMIT_UPDATED_EVENT, handleUpdated);
      window.removeEventListener('storage', handleUpdated);
    };
  }, [date]);

  const manualParsePreview = useMemo(
    () => parseManualLimitText(manualLimitText, manualTargetSession, '8PM'),
    [manualLimitText, manualTargetSession]
  );

  const handleAddManualLimitSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const parsed = parseManualLimitText(manualLimitText, manualTargetSession, '8PM');
      if (parsed.entries.length === 0) return;
      const next = addManualLimitEntries(date, parsed.entries);
      setManualLimitBySession(next);
      setManualLimitText('');
      AppSounds.success();
    },
    [date, manualLimitText, manualTargetSession]
  );

  const handleRemoveManualEntry = useCallback(
    (sid: SessionId, entryId: string) => {
      AppSounds.tap();
      const next = removeManualLimitEntry(date, sid, entryId);
      setManualLimitBySession((prev) => ({ ...prev, [sid]: next }));
    },
    [date]
  );

  const handleClearSessionManual = useCallback(
    (sid: SessionId) => {
      AppSounds.tap();
      clearManualLimitEntries(date, sid);
      setManualLimitBySession((prev) => ({ ...prev, [sid]: [] }));
    },
    [date]
  );

  const limitBillCalc = useMemo(() => {
    const order: SessionId[] = ['1PM', '6PM', '8PM'];
    const rate =
      typeof limitBill?.rate === 'number' && Number.isFinite(limitBill.rate) && limitBill.rate >= 0
        ? round2(limitBill.rate)
        : 10.3;
    const dateFormatted = formatDateDDMMYYYY(date);

    const sessions = order.map((sid) => {
      const comp = sessionComputations?.[sid];
      const prefix = comp?.prefix ?? (sid === '1PM' ? 'M' : sid === '6PM' ? 'D' : 'E');
      const sentRec = sentSheetLimitBySession[sid] || EMPTY_SENT_LIMIT_RECORD;
      const manualEntries = manualLimitBySession[sid] || [];
      // STRICT: ONLY already-sent limit numbers, capped at 20 per number (never unsent/new limits)
      const summary = summarizeSentLimitForBill(date, sid, prefix, sentRec);
      // MANUAL: Exact entered qty (NEVER cut at 10 or 20!)
      const manualCount = round2(manualEntries.reduce((acc, e) => acc + e.totalQty, 0));
      const totalSessionCount = round2(summary.billableCount + manualCount);
      // STRICT: Prize matched from Sent limit (capped at 20/no.) + Manual limit (exact qty, no cut!)
      const sentPrizeData = computeSentLimitPrizes(sentRec, parsedWinning?.[sid] || [], prefix);
      const manualPrizeData = computeManualLimitPrizes(manualEntries, parsedWinning?.[sid] || []);
      const combinedPrizeMatches = [...sentPrizeData.matches, ...manualPrizeData.matches];
      const sessionBill = round2(totalSessionCount * rate);
      const sessionPrize = round2(sentPrizeData.total + manualPrizeData.total);
      const sessionFresh = round2(sessionBill - sessionPrize);

      const sWaLines: string[] = [
        `*KK AGENCY — ${sid} LIMIT BILL*`,
        `Date: ${dateFormatted}`,
        `━━━━━━━━━━━━━━`,
        `${sid} Count : ${formatINR(totalSessionCount)}${
          manualCount > 0 && summary.billableCount > 0
            ? ` (Sent ${formatINR(summary.billableCount)} + Manual ${formatINR(manualCount)})`
            : manualCount > 0
              ? ' (Manual)'
              : ''
        }`,
        `Rate : ${rate.toFixed(2)}`,
        `*Bill : ${formatINR(sessionBill)}*`,
        `Prize Limit (-) : ${formatINR(sessionPrize)}`,
      ];
      if (combinedPrizeMatches.length > 0) {
        for (const m of combinedPrizeMatches) {
          sWaLines.push(`• ${m.number} ${m.rank} ${m.item} = ${formatINR(m.total)}`);
        }
      }
      sWaLines.push(`━━━━━━━━━━━━━━`);
      sWaLines.push(`*${sid} NET : ${formatINR(sessionFresh)}*`);

      if (summary.over20Entries.length > 0) {
        sWaLines.push('');
        sWaLines.push(`*${sid} Item >${LIMIT_BILL_MAX_ITEM} (20 Count, Extra Cut):*`);
        for (const e of summary.over20Entries) {
          sWaLines.push(`${e.code} (-${formatINR(e.cutQty)})`);
        }
      }

      const limitWaPhone = normalizePhone(agencyWhatsappNumber || '') || DEFAULT_LIMIT_WHATSAPP;
      const sessionWaMessage = sWaLines.join('\n');
      const sessionWaUrl = `https://wa.me/${limitWaPhone}?text=${encodeURIComponent(sessionWaMessage)}`;

      return {
        ...summary,
        sentCount: summary.billableCount,
        manualEntries,
        manualCount,
        billableCount: totalSessionCount,
        sessionBill,
        sessionPrize,
        sessionPrizeMatches: combinedPrizeMatches,
        sessionFresh,
        sessionWaMessage,
        sessionWaUrl,
      };
    });

    const totalCount = round2(sessions.reduce((acc, s) => acc + s.billableCount, 0));
    const grossBill = round2(totalCount * rate);
    const prizeLimit = round2(sessions.reduce((acc, s) => acc + s.sessionPrize, 0));
    const fresh = round2(grossBill - prizeLimit);
    const joma =
      typeof limitBill?.joma === 'number' && Number.isFinite(limitBill.joma)
        ? round2(limitBill.joma)
        : 0;
    const due =
      typeof limitBill?.due === 'number' && Number.isFinite(limitBill.due)
        ? round2(limitBill.due)
        : 0;
    const netTotal = round2(fresh - joma + due);

    const over20Sessions = sessions.filter((s) => s.over20Entries.length > 0);
    const totalOver20Numbers = over20Sessions.reduce((acc, s) => acc + s.over20NumberCount, 0);
    const totalOver20Cut = round2(
      over20Sessions.reduce((acc, s) => acc + s.over20CutTotal, 0)
    );
    const over20CopyText = over20Sessions
      .map(
        (s) =>
          `${s.sessionId} (>20 Cut: ${formatINR(s.over20CutTotal)})\n${s.over20Entries
            .map((e) => `${e.code} (20 ok, ${formatINR(e.cutQty)} cut -> ${e.cutCode})`)
            .join('\n')}`
      )
      .join('\n\n');

    const prizeBreakdownParts = sessions
      .filter((s) => s.sessionPrize > 0)
      .map((s) => `${s.sessionId}: ${formatINR(s.sessionPrize)}`);

    const waLines: string[] = [
      `*KK AGENCY — LIMIT BILL (3 TIME)*`,
      `Date: ${dateFormatted}`,
      `━━━━━━━━━━━━━━`,
      `1PM : ${formatINR(sessions[0].billableCount)}`,
      `6PM : ${formatINR(sessions[1].billableCount)}`,
      `8PM : ${formatINR(sessions[2].billableCount)}`,
      `*Total Count : ${formatINR(totalCount)}*`,
      `Rate : ${rate.toFixed(2)}`,
      `*Bill : ${formatINR(grossBill)}*`,
      `Prize Limit (-) : ${formatINR(prizeLimit)}`,
    ];
    if (prizeBreakdownParts.length > 0) {
      waLines.push(`(${prizeBreakdownParts.join(' | ')})`);
    }
    waLines.push(`*Fresh : ${formatINR(fresh)}*`);
    if (joma !== 0) {
      waLines.push(`Joma (-) : ${formatINR(joma)}`);
    }
    if (due !== 0) {
      waLines.push(`Due (+) : ${formatINR(due)}`);
    }
    waLines.push(`━━━━━━━━━━━━━━`);
    waLines.push(`*LIMIT TOTAL : ${formatINR(netTotal)}*`);

    if (over20Sessions.length > 0) {
      waLines.push('');
      waLines.push(`*Item >${LIMIT_BILL_MAX_ITEM} (20 Counted, Extra Cut):*`);
      for (const s of over20Sessions) {
        waLines.push(
          `${s.sessionId}: ${s.over20Entries
            .map((e) => `${e.code} (-${formatINR(e.cutQty)})`)
            .join(', ')}`
        );
      }
    }

    const limitWaPhone = normalizePhone(agencyWhatsappNumber || '') || DEFAULT_LIMIT_WHATSAPP;
    const waMessage = waLines.join('\n');
    const waUrl = `https://wa.me/${limitWaPhone}?text=${encodeURIComponent(waMessage)}`;

    return {
      sessions,
      totalCount,
      rate,
      grossBill,
      prizeLimit,
      fresh,
      joma,
      due,
      netTotal,
      over20Sessions,
      totalOver20Numbers,
      totalOver20Cut,
      over20CopyText,
      waMessage,
      waUrl,
    };
  }, [
    date,
    sessionComputations,
    sentSheetLimitBySession,
    manualLimitBySession,
    parsedWinning,
    limitBill,
    agencyWhatsappNumber,
  ]);

  const markBillSessionLimitSent = useCallback(
    (sid: SessionId, nextRec: SentLimitRecord) => {
      AppSounds.success();
      saveSentLimitRecord('bill_over20', date, sid, nextRec);
      window.setTimeout(() => {
        setSentBillLimitBySession((prev) => ({ ...prev, [sid]: nextRec }));
      }, 150);
    },
    [date]
  );

  const resetBillSessionLimitSent = useCallback(
    (sid: SessionId) => {
      AppSounds.tap();
      clearSentLimitRecord('bill_over20', date, sid);
      setSentBillLimitBySession((prev) => ({ ...prev, [sid]: EMPTY_SENT_LIMIT_RECORD }));
    },
    [date]
  );

  const overLimitSummary = useMemo(() => {
    const order: SessionId[] = ['1PM', '6PM', '8PM'];
    const sessions = order.map((sid) => {
      const comp = sessionComputations?.[sid];
      const prefix = comp?.prefix ?? (sid === '1PM' ? 'M' : sid === '6PM' ? 'D' : 'E');
      // Include every single number whose combined total across all sellers is strictly > 20
      const groups = (comp?.over20Groups ?? []).filter((g) => g.excessQtyPerNum > 0.001);
      const numberCount = groups.reduce((acc, g) => acc + g.count, 0);

      // Build exact sheet-style limit lines and total for all numbers exceeding 20 combined
      const numsByExcess = new Map<number, number[]>();
      for (const grp of groups) {
        const key = round2(grp.excessQtyPerNum);
        let arr = numsByExcess.get(key);
        if (!arr) {
          arr = [];
          numsByExcess.set(key, arr);
        }
        for (let n = grp.startInt; n <= grp.endInt; n++) {
          arr.push(n);
        }
      }

      const sortedExcessKeys = Array.from(numsByExcess.keys()).sort((a, b) => a - b);
      const formattedLines: string[] = [];
      let filteredTotal = 0;
      for (const limVal of sortedExcessKeys) {
        const nums = (numsByExcess.get(limVal) || []).sort((a, b) => a - b);
        if (nums.length === 0) continue;
        const info = formatLimitGroup(limVal, nums, prefix);
        formattedLines.push(info.text);
        filteredTotal += info.lineTotal;
      }
      filteredTotal = round2(filteredTotal);

      const waLines = [...formattedLines];
      if (filteredTotal > 0) {
        waLines.push(`Total ${filteredTotal}`);
      }
      const waMessage = waLines.join('\n');
      const fallbackLimitWaPhone =
        normalizePhone(agencyWhatsappNumber || '') || DEFAULT_LIMIT_WHATSAPP;
      const waBase =
        comp?.waBaseUrl ||
        (comp?.waUrl ? comp.waUrl.split('?')[0] : '') ||
        `https://wa.me/${fallbackLimitWaPhone}`;
      const waUrl =
        filteredTotal > 0 && waBase
          ? `${waBase}?text=${encodeURIComponent(waMessage)}`
          : '';

      const incremental = computeIncrementalGroupLimit(
        groups,
        waBase,
        prefix,
        sentBillLimitBySession[sid] || EMPTY_SENT_LIMIT_RECORD
      );

      return {
        sessionId: sid,
        prefix,
        overLimitTotal: filteredTotal,
        groups,
        numberCount,
        waMessage,
        waUrl,
        incremental,
      };
    });
    const activeSessions = sessions.filter((s) => s.overLimitTotal > 0);
    const grandTotal = round2(activeSessions.reduce((acc, s) => acc + s.overLimitTotal, 0));
    const totalNumbers = activeSessions.reduce((acc, s) => acc + s.numberCount, 0);
    const combinedCopyText =
      activeSessions.length === 1
        ? activeSessions[0].waMessage
        : activeSessions
            .map((s) => `${s.sessionId} (${s.prefix})\n${s.waMessage}`)
            .join('\n\n');
    return {
      sessions,
      activeSessions,
      grandTotal,
      totalNumbers,
      combinedCopyText,
    };
  }, [sessionComputations, sentBillLimitBySession, agencyWhatsappNumber]);

  // Follow exact Master IST cutoff times (1PM: 12:55 PM, 6PM: 5:55 PM, 8PM: 7:55 PM)
  // so All Cols button shows the current active session's Limit >20 live count
  const activeCutoffLimitSession = useMemo(() => {
    const s1 = getSellerSessionLockStatus('1PM', date, istClockNow);
    const activeSid: SessionId = !s1.isLocked
      ? '1PM'
      : !getSellerSessionLockStatus('6PM', date, istClockNow).isLocked
        ? '6PM'
        : '8PM';
    return (
      overLimitSummary.sessions.find((s) => s.sessionId === activeSid) || {
        sessionId: activeSid,
        prefix: activeSid === '1PM' ? 'M' : activeSid === '6PM' ? 'D' : 'E',
        overLimitTotal: 0,
        groups: [],
        numberCount: 0,
        waMessage: '',
        waUrl: '',
      }
    );
  }, [date, istClockNow, overLimitSummary.sessions]);

  const handleCopyLimitText = useCallback(async (key: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    AppSounds.success();
    setCopiedLimitKey(key);
    window.setTimeout(() => {
      setCopiedLimitKey((curr) => (curr === key ? null : curr));
    }, 1800);
  }, []);

  const totals = useMemo(
    () =>
      visibleBills.reduce(
        (acc, row) => ({
          mor: acc.mor + row.mor,
          day: acc.day + row.day,
          eve: acc.eve + row.eve,
          sold: acc.sold + row.sold,
          bill: acc.bill + row.bill,
          prize: acc.prize + row.prizeTotal,
          fresh: acc.fresh + row.fresh,
          amt1pm: acc.amt1pm + row.amt1pm,
          amt6pm: acc.amt6pm + row.amt6pm,
          amt8pm: acc.amt8pm + row.amt8pm,
          joma: acc.joma + row.joma,
          due: acc.due + row.due,
          total: acc.total + row.total,
          rate: acc.rate + row.rate,
        }),
        {
          mor: 0,
          day: 0,
          eve: 0,
          sold: 0,
          bill: 0,
          prize: 0,
          fresh: 0,
          amt1pm: 0,
          amt6pm: 0,
          amt8pm: 0,
          joma: 0,
          due: 0,
          total: 0,
          rate: 0,
        }
      ),
    [visibleBills]
  );

  const handleCreateSeller = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim().toUpperCase();
    if (!trimmed) return;
    AppSounds.add();
    onAddSeller({
      name: trimmed,
      mobile: newMobile.trim(),
      rate: parseFloat(newRate) || 10,
      due: newDue || 0,
      joma: 0,
    });
    setNewName('');
    setNewMobile('91');
    setNewRate('10');
    setNewDue(0);
    setShowAddForm(false);
  };

  return (
    <div className="flex-1 flex flex-col gap-1.5 sm:gap-3">
      <AnimatePresence>
        {waCardToast && (
          <motion.div
            key="wa-card-toast"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="shrink-0 bg-emerald-50 dark:bg-emerald-950/80 border border-emerald-200 dark:border-emerald-500/40 text-emerald-950 dark:text-emerald-100 rounded-2xl px-3.5 py-2.5 text-xs font-bold flex items-center justify-between gap-2 shadow-xs"
          >
            <span className="leading-snug">{waCardToast.message}</span>
            <a
              href={waCardToast.waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-extrabold whitespace-nowrap"
            >
              <ExternalLink className="w-3 h-3" />
              <span>WhatsApp</span>
            </a>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Executive KPI Summary Strip */}
      <section aria-label="Daily agency summary" className="shrink-0 grid grid-cols-2 lg:grid-cols-5 gap-1 sm:gap-2.5">
        <div className="kk-surface-card kk-kpi-tickets rounded-xl sm:rounded-2xl px-2.5 py-1 sm:px-4 sm:py-3 text-center">
          <div className="text-[10px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-slate-400">Total Tickets Sold</div>
          <div className="mt-0 sm:mt-1 text-[16px] leading-tight sm:text-xl font-bold font-mono-tabular text-slate-950 dark:text-white">
            {formatINR(totals.sold)}
          </div>
        </div>
        <div className="kk-surface-card kk-kpi-gross rounded-xl sm:rounded-2xl px-2.5 py-1 sm:px-4 sm:py-3 text-center">
          <div className="text-[10px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-teal-200/85">Gross Bill</div>
          <div className="mt-0 sm:mt-1 text-[16px] leading-tight sm:text-xl font-bold font-mono-tabular text-slate-950 dark:text-white">
            {formatINR(totals.bill)}
          </div>
        </div>
        <div className="kk-surface-card kk-kpi-prizes rounded-xl sm:rounded-2xl px-2.5 py-1 sm:px-4 sm:py-3 text-center">
          <div className="text-[10px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-rose-300/90">Seller Prizes (-)</div>
          <div className="mt-0 sm:mt-1 text-[16px] leading-tight sm:text-xl font-bold font-mono-tabular text-emerald-700 dark:text-rose-400">
            {formatINR(totals.prize)}
          </div>
        </div>
        {(() => {
          const limitFresh = limitBillCalc.fresh;
          const topFreshAfterLimit = round2(totals.fresh - limitFresh);
          const hasLimitFresh = limitFresh !== 0;
          return (
            <div className="kk-surface-card kk-kpi-fresh rounded-xl sm:rounded-2xl px-2.5 py-1 sm:px-4 sm:py-3 text-center">
              <div className="text-[10px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-slate-300">
                {hasLimitFresh ? 'Fresh Bill (- Limit)' : 'Fresh Bill (=)'}
              </div>
              <div
                className={`mt-0 sm:mt-1 text-[16px] leading-tight sm:text-xl font-bold font-mono-tabular ${
                  topFreshAfterLimit > 0
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : topFreshAfterLimit < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-950 dark:text-white'
                }`}
              >
                {formatINR(topFreshAfterLimit)}
              </div>
              {hasLimitFresh && (
                <div className="text-[9px] sm:text-[10px] leading-tight font-semibold font-mono-tabular text-slate-400 dark:text-slate-400 truncate">
                  {formatINR(totals.fresh)} {limitFresh > 0 ? '-' : '+'} {formatINR(Math.abs(limitFresh))}
                </div>
              )}
            </div>
          );
        })()}
        <div className="col-span-2 lg:col-span-1 kk-brand-gradient kk-kpi-net text-white rounded-xl sm:rounded-2xl px-3 py-1.5 sm:px-5 sm:py-3.5 flex flex-col items-center justify-center text-center">
          <div className="text-[12px] sm:text-[14px] lg:text-xs leading-tight font-bold tracking-wide text-white/90 whitespace-nowrap">
            Net Payable Total
          </div>
          {(() => {
            const netText = `${formatINR(totals.total)}`;
            const mobileSizeClass =
              netText.length <= 8
                ? 'text-[42px] min-[390px]:text-[46px] sm:text-[58px]'
                : netText.length <= 11
                  ? 'text-[38px] min-[390px]:text-[44px] sm:text-[54px]'
                  : netText.length <= 13
                    ? 'text-[34px] min-[390px]:text-[38px] sm:text-[46px]'
                    : 'text-[28px] min-[390px]:text-[32px] sm:text-[38px]';
            return (
              <div
                className={`mt-0.5 sm:mt-1.5 ${mobileSizeClass} lg:text-[26px] xl:text-[30px] leading-none font-extrabold font-mono-tabular tracking-tight whitespace-nowrap max-w-full drop-shadow-[0_2px_10px_rgba(0,0,0,0.28)] ${
                  totals.total > 0
                    ? 'text-emerald-300 dark:text-[#34F5C5]'
                    : totals.total < 0
                      ? 'text-rose-300'
                      : 'text-white'
                }`}
              >
                {netText}
              </div>
            );
          })()}
        </div>
      </section>

      {/* Toolbar */}
      <div className="shrink-0 kk-surface-card rounded-xl sm:rounded-2xl p-1 sm:px-3 sm:py-2.5 space-y-1 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-2.5">
        {/* Segmented View Switcher: All Cols | Limit >20 */}
        <div
          className={`grid ${
            sessionComputations ? 'grid-cols-2' : 'grid-cols-1'
          } sm:inline-flex items-center gap-1 p-0.5 sm:p-1 bg-slate-100 dark:bg-slate-950/55 border border-slate-200/90 dark:border-slate-700/60 rounded-xl w-full sm:w-auto`}
        >
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              setViewMode('all');
            }}
            className={`inline-flex items-center justify-center gap-1.5 h-[27px] sm:h-8 px-3 text-xs font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
              viewMode === 'all'
                ? 'bg-white text-[var(--kk-brand)] shadow-xs dark:bg-white/14 dark:text-white dark:border dark:border-white/18'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <Table2 className="w-3.5 h-3.5 shrink-0" />
            <span>All Cols</span>
          </button>

          {sessionComputations && (
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setLimitSessionFilter('ALL');
                setViewMode('limit');
              }}
              className={`inline-flex items-center justify-center gap-1 sm:gap-1.5 h-[27px] sm:h-8 px-2 sm:px-3 text-[11px] sm:text-xs font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                viewMode === 'limit'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : activeCutoffLimitSession.overLimitTotal > 0
                    ? 'text-rose-700 hover:text-rose-900 bg-rose-50/90 dark:text-rose-300 dark:bg-rose-500/14 dark:hover:bg-rose-500/22'
                    : 'text-slate-600 hover:text-slate-900 dark:text-rose-300/90 dark:hover:text-rose-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {viewMode === 'all' ? (
                <>
                  <span className="px-1 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[10px] leading-none font-extrabold font-mono-tabular">
                    {activeCutoffLimitSession.sessionId}
                  </span>
                  <span>Limit &gt;{BILL_COMBINED_LIMIT}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] leading-none font-mono-tabular font-extrabold ${
                      activeCutoffLimitSession.overLimitTotal > 0
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-200 text-slate-700 dark:bg-white/15 dark:text-slate-200'
                    }`}
                  >
                    {formatINR(activeCutoffLimitSession.overLimitTotal)}
                  </span>
                </>
              ) : (
                <>
                  <span>Limit &gt;{BILL_COMBINED_LIMIT}</span>
                  {overLimitSummary.grandTotal > 0 && (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] leading-none font-mono-tabular font-extrabold bg-white/20 text-white">
                      {formatINR(overLimitSummary.grandTotal)}
                    </span>
                  )}
                </>
              )}
            </button>
          )}
        </div>

        {/* Action Buttons: Rate & Mob | Add Seller | Close Day */}
        {!hideRollover && confirmRollover ? (
          <div className="flex items-center justify-between gap-2 bg-amber-50 dark:bg-amber-950/75 border border-amber-300 dark:border-amber-400/45 rounded-xl px-3 py-1.5 w-full sm:w-auto">
            <span className="text-[11px] font-bold text-amber-950 dark:text-amber-100 leading-tight">
              Carry +Total→DUE, -Total→JOMA?
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  onRolloverDay();
                  setConfirmRollover(false);
                }}
                className="px-2.5 py-1 text-[11px] font-bold text-white bg-amber-700 hover:bg-amber-800 rounded-lg cursor-pointer"
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setConfirmRollover(false);
                }}
                className="px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-slate-100 bg-white dark:bg-slate-800 border border-amber-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-lg cursor-pointer"
              >
                No
              </button>
            </div>
          </div>
        ) : (
          <div
            className={`grid ${
              hideRollover ? 'grid-cols-2' : 'grid-cols-3'
            } sm:flex sm:items-center gap-1.5 sm:gap-2 w-full sm:w-auto`}
          >
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setShowRateMobile((prev) => !prev);
              }}
              title={showRateMobile ? 'Hide Rate & Mobile Number' : 'Show Rate & Mobile Number'}
              className={`inline-flex items-center justify-center gap-1 h-[30px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold border rounded-xl cursor-pointer whitespace-nowrap transition-colors ${
                showRateMobile
                  ? 'text-[var(--kk-brand)] bg-[var(--kk-tint)] border-[var(--kk-tint-border)] dark:text-teal-200'
                  : 'text-slate-700 bg-slate-100 hover:bg-slate-200 border-slate-200 dark:text-slate-100 dark:bg-white/10 dark:hover:bg-white/16 dark:border-slate-600/60'
              }`}
            >
              {showRateMobile ? (
                <EyeOff className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Eye className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">{showRateMobile ? 'Hide Rate' : 'Rate & Mob'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setShowAddForm((prev) => !prev);
              }}
              className={`kk-btn-add-seller inline-flex items-center justify-center gap-1 h-[30px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold border rounded-xl cursor-pointer whitespace-nowrap transition-colors ${
                showAddForm
                  ? 'text-[var(--kk-brand)] bg-[var(--kk-tint)] border-[var(--kk-tint-border)] dark:text-white'
                  : 'text-slate-900 bg-slate-100 hover:bg-slate-200 border-slate-200'
              }`}
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Add Seller</span>
            </button>

            {!hideRollover && (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setConfirmRollover(true);
                }}
                className="kk-btn-close-day inline-flex items-center justify-center gap-1 h-[30px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] border border-transparent rounded-xl cursor-pointer whitespace-nowrap transition-colors shadow-xs"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Close Day</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Inline Add Seller Form */}
      {showAddForm && (
        <form
          onSubmit={handleCreateSeller}
          className="bg-white dark:bg-slate-900/88 border border-slate-200 dark:border-slate-700/70 rounded-2xl p-3.5 shadow-xs grid grid-cols-2 sm:flex sm:flex-wrap items-end gap-2.5"
        >
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-800 dark:text-slate-200">
            <span>Seller Name</span>
            <input
              type="text"
              required
              placeholder="RAHUL"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700 rounded-xl uppercase sm:w-36 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-800 dark:text-slate-200">
            <span>WhatsApp Mobile</span>
            <input
              type="text"
              placeholder="919876543210"
              value={newMobile}
              onChange={(e) => setNewMobile(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold font-mono-tabular text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700 rounded-xl sm:w-36 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-800 dark:text-slate-200">
            <span>Rate</span>
            <input
              type="number"
              step="0.05"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold font-mono-tabular text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700 rounded-xl sm:w-20 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-800 dark:text-slate-200">
            <span>Due</span>
            <FormulaNumberInput
              id="new-seller-due"
              label="NEW · DUE"
              value={newDue}
              onCommit={(val) => setNewDue(val)}
              onActiveSessionChange={handleActiveFormulaChange}
              placeholder="0"
              className="px-3 py-1.5 text-xs font-semibold font-mono-tabular text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700 rounded-xl sm:w-28 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </label>
          <div className="col-span-2 flex items-center gap-2">
            <button
              type="submit"
              className="kk-btn-close-day px-4 py-1.5 text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] rounded-xl cursor-pointer"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* ALL COLUMNS MODE — Screen 1 fits NAME→FRESH edge-to-edge on mobile, swipe for 1PM→TOTAL */}
      {viewMode === 'all' ? (
        <div
          className={`kk-surface-card rounded-2xl overflow-hidden ${
            visibleBills.length >= 1 && visibleBills.length <= 12
              ? 'flex-1 flex flex-col sm:flex-none'
              : ''
          }`}
        >
          <div
            className={`overflow-x-auto ledger-scroll ${
              visibleBills.length >= 1 && visibleBills.length <= 12
                ? 'flex-1 flex flex-col sm:flex-none'
                : ''
            }`}
          >
            <table
              className={`w-max min-w-full sm:min-w-[860px] border-collapse text-[12px] sm:text-[14.5px] tracking-[-0.025em] sm:tracking-normal ${
                visibleBills.length >= 1 && visibleBills.length <= 12
                  ? 'flex-1 h-full sm:flex-none sm:h-auto'
                  : ''
              }`}
            >
              <thead>
                <tr className="h-[32px] sm:h-auto kk-table-head text-slate-100 text-[10.5px] sm:text-xs font-extrabold uppercase tracking-[-0.01em] sm:tracking-[0.04em] align-middle">
                  <th className="bill-col-name sticky left-0 z-20 bg-[var(--kk-brand)] dark:bg-[#22305B] sm:min-w-[128px] px-1 sm:px-3 py-1 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">
                    NAME
                  </th>
                  <th className="bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">MOR</th>
                  <th className="bill-col-day px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">DAY</th>
                  <th className="bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">EVE</th>
                  <th className="bill-col-sold px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-slate-100 border-r border-white/10 whitespace-nowrap">SOLD</th>
                  <th className="bill-col-bill px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-white border-r border-white/10 whitespace-nowrap">BILL</th>
                  <th className="bill-col-fresh px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-emerald-200 border-r border-white/10 whitespace-nowrap">FRESH</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">1PM</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">6PM</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">8PM</th>
                  <th className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">
                    JOMA<span className="hidden sm:inline"> (-)</span>
                  </th>
                  <th className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">
                    DUE<span className="hidden sm:inline"> (+)</span>
                  </th>
                  <th className="min-w-[88px] px-2.5 sm:px-3 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">TOTAL</th>
                  {showRateMobile && (
                    <>
                      <th className="px-2 sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">MOBILE</th>
                      <th className="px-2 sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">RATE</th>
                    </>
                  )}
                  <th className="px-2 sm:px-2.5 py-1.5 sm:py-3 text-center whitespace-nowrap">SEND</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/90 dark:divide-slate-600/55 text-slate-950 dark:text-slate-100 font-sans tabular-nums">
                {visibleBills.length === 0 ? (
                  <tr>
                    <td
                      colSpan={showRateMobile ? 16 : 14}
                      className="px-4 py-8 text-center font-sans text-sm font-medium text-slate-500 dark:text-slate-400"
                    >
                      No sellers added yet. Tap &ldquo;+ Add Seller&rdquo; to create a seller.
                    </td>
                  </tr>
                ) : (
                  visibleBills.map((row, idx) => (
                    <tr
                      key={row.id}
                      className={`align-middle ${
                        idx % 2 === 1
                          ? 'bg-slate-50/85 dark:bg-[#15223B]/80'
                          : 'bg-white dark:bg-[#0D1628]/80'
                      } hover:bg-indigo-50/40 dark:hover:bg-indigo-500/15`}
                    >
                      <td
                        className={`bill-col-name sticky left-0 z-10 sm:min-w-[128px] px-[2px] sm:px-3 py-0.5 sm:py-3 text-center border-r border-slate-200/70 dark:border-slate-700/45 font-sans font-extrabold sm:text-[14.5px] tracking-[-0.02em] sm:tracking-normal text-slate-900 dark:text-slate-100 whitespace-nowrap ${
                          idx % 2 === 1 ? 'bg-slate-50 dark:bg-[#162440]' : 'bg-white dark:bg-[#0E182D]'
                        }`}
                      >
                        <span
                          className={`block truncate sm:overflow-visible whitespace-nowrap ${
                            row.name.trim().length >= 10
                              ? 'text-[8px] tracking-[-0.055em] sm:text-[14.5px] sm:tracking-normal'
                              : row.name.trim().length >= 7
                                ? 'text-[9.5px] tracking-[-0.045em] sm:text-[14.5px] sm:tracking-normal'
                                : ''
                          }`}
                        >
                          {row.name}
                        </span>
                      </td>
                      <td className="bill-col-sess py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border ${row.mor !== 0 ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 text-slate-900 dark:text-slate-100' : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 text-slate-400 dark:text-slate-500'}`}>
                          {formatINR(row.mor)}
                        </div>
                      </td>
                      <td className="bill-col-day py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border ${row.day !== 0 ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 text-slate-900 dark:text-slate-100' : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 text-slate-400 dark:text-slate-500'}`}>
                          {formatINR(row.day)}
                        </div>
                      </td>
                      <td className="bill-col-sess py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border ${row.eve !== 0 ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 text-slate-900 dark:text-slate-100' : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 text-slate-400 dark:text-slate-500'}`}>
                          {formatINR(row.eve)}
                        </div>
                      </td>
                      <td className="bill-col-sold py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border ${row.sold !== 0 ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 text-slate-950 dark:text-white' : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 text-slate-400 dark:text-slate-500'}`}>
                          {formatINR(row.sold)}
                        </div>
                      </td>
                      <td className="bill-col-bill py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border text-slate-900 dark:text-white ${row.bill !== 0 ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600' : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70'}`}>
                          {formatINR(row.bill)}
                        </div>
                      </td>
                      <td className="bill-col-fresh py-[2px] px-[2px] sm:p-1.5 text-center font-extrabold sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div
                          className={`w-full h-[28px] sm:h-9 px-[1px] sm:px-2 flex items-center justify-center rounded-[7px] sm:rounded-md border ${
                            row.fresh !== 0
                              ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600'
                              : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70'
                          } ${
                            row.fresh > 0
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : row.fresh < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatINR(row.fresh)}
                        </div>
                      </td>
                      <td className="min-w-[74px] py-[2px] px-1 sm:p-1.5 text-center border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div
                          className={`w-full h-[28px] sm:h-9 px-2 flex items-center justify-center rounded-lg sm:rounded-md border text-[13px] sm:text-[14.5px] ${
                            row.amt1pm > 0
                              ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 font-extrabold text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 font-bold text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatINR(row.amt1pm)}
                        </div>
                      </td>
                      <td className="min-w-[74px] py-[2px] px-1 sm:p-1.5 text-center border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div
                          className={`w-full h-[28px] sm:h-9 px-2 flex items-center justify-center rounded-lg sm:rounded-md border text-[13px] sm:text-[14.5px] ${
                            row.amt6pm > 0
                              ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 font-extrabold text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 font-bold text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatINR(row.amt6pm)}
                        </div>
                      </td>
                      <td className="min-w-[74px] py-[2px] px-1 sm:p-1.5 text-center border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div
                          className={`w-full h-[28px] sm:h-9 px-2 flex items-center justify-center rounded-lg sm:rounded-md border text-[13px] sm:text-[14.5px] ${
                            row.amt8pm > 0
                              ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600 font-extrabold text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70 font-bold text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatINR(row.amt8pm)}
                        </div>
                      </td>
                      <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] py-[2px] px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45">
                        <FormulaNumberInput
                          id={`bill-joma-${row.id}`}
                          label={`${row.name} · JOMA`}
                          value={row.joma}
                          onCommit={(val) => onUpdateSeller(row.id, { joma: val })}
                          onActiveSessionChange={handleActiveFormulaChange}
                          compactBillWrapper
                          placeholder="0"
                          className={`ios-compact-input-bill w-full sm:h-9 px-2 text-center text-[14px] sm:text-[14.5px] font-extrabold font-sans tabular-nums rounded-lg sm:rounded-md border focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] transition-colors ${
                            row.joma !== 0
                              ? 'bg-white border-slate-300 text-slate-950 dark:bg-slate-900/90 dark:border-slate-600 dark:text-white'
                              : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-950 placeholder:text-slate-400 dark:bg-slate-950/60 dark:hover:bg-slate-900/80 dark:border-slate-700/70 dark:text-white dark:placeholder:text-slate-500'
                          }`}
                        />
                      </td>
                      <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] py-[2px] px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45">
                        <FormulaNumberInput
                          id={`bill-due-${row.id}`}
                          label={`${row.name} · DUE`}
                          value={row.due}
                          onCommit={(val) => onUpdateSeller(row.id, { due: val })}
                          onActiveSessionChange={handleActiveFormulaChange}
                          compactBillWrapper
                          placeholder="0"
                          className={`ios-compact-input-bill w-full sm:h-9 px-2 text-center text-[14px] sm:text-[14.5px] font-extrabold font-sans tabular-nums rounded-lg sm:rounded-md border focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] transition-colors ${
                            row.due !== 0
                              ? 'bg-white border-slate-300 text-slate-950 dark:bg-slate-900/90 dark:border-slate-600 dark:text-white'
                              : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-950 placeholder:text-slate-400 dark:bg-slate-950/60 dark:hover:bg-slate-900/80 dark:border-slate-700/70 dark:text-white dark:placeholder:text-slate-500'
                          }`}
                        />
                      </td>
                      <td className="min-w-[96px] py-[2px] px-1 sm:p-1.5 text-center border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                        <div
                          className={`w-full h-[28px] sm:h-9 px-2 flex items-center justify-center rounded-lg sm:rounded-md border text-[14px] sm:text-[15.5px] font-extrabold ${
                            row.total !== 0
                              ? 'bg-white border-slate-300 dark:bg-slate-900/90 dark:border-slate-600'
                              : 'bg-slate-50 border-slate-200 dark:bg-slate-950/60 dark:border-slate-700/70'
                          } ${
                            row.total > 0
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : row.total < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {formatINR(row.total)}
                        </div>
                      </td>
                      {showRateMobile && (
                        <>
                          <td className="py-0.5 px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45 min-w-[120px]">
                            <div className="ios-compact-wrap-bill">
                              <input
                                type="text"
                                inputMode="tel"
                                value={row.mobile}
                                onChange={(e) => onUpdateSeller(row.id, { mobile: e.target.value })}
                                className="ios-compact-input-bill w-full sm:h-9 px-2 text-center text-[13px] font-bold font-sans tabular-nums text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/65 hover:bg-slate-100 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg sm:rounded-md focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] transition-colors"
                              />
                            </div>
                          </td>
                          <td className="py-0.5 px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45 min-w-[64px]">
                            <div className="ios-compact-wrap-bill">
                              <input
                                type="number"
                                inputMode="decimal"
                                step="0.05"
                                value={row.rate}
                                onChange={(e) =>
                                  onUpdateSeller(row.id, { rate: parseFloat(e.target.value) || 0 })
                                }
                                className="ios-compact-input-bill w-full sm:h-9 px-2 text-center text-[14px] sm:text-[14.5px] font-extrabold font-sans tabular-nums text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/65 hover:bg-slate-100 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg sm:rounded-md focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] transition-colors"
                              />
                            </div>
                          </td>
                        </>
                      )}
                      <td className="px-1.5 py-0.5 sm:px-2 sm:py-1.5 text-center font-sans whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openBillPreview(row)}
                            title={`View ${row.name} Bill Card`}
                            className="inline-flex items-center gap-1 px-2 py-1 sm:py-1.5 text-xs font-bold text-[var(--kk-brand)] dark:text-sky-200 bg-indigo-50 dark:bg-indigo-500/20 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 border border-indigo-200 dark:border-indigo-400/35 rounded-lg cursor-pointer transition-colors"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Card</span>
                          </button>
                          <button
                            type="button"
                            disabled={sendingBillId !== null}
                            onClick={() => void handleSendBillCard(row, 'bill')}
                            title={`1 Photo Send — ${row.name} Bill Card on WhatsApp`}
                            className="inline-flex items-center gap-1 px-2 py-1 sm:py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer transition-colors disabled:opacity-60"
                          >
                            {sendingBillId === `${row.id}:bill` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            <span>1 Photo</span>
                          </button>
                          <button
                            type="button"
                            disabled={sendingBillId !== null || row.prizes.length === 0}
                            onClick={() => void handleSendBillCard(row, 'prize')}
                            title={
                              row.prizes.length > 0
                                ? `2 Photo Send — ${row.name} Complete Winning Prize List on WhatsApp`
                                : `${row.name} — Koi winning prize nahi hai`
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 sm:py-1.5 text-xs font-bold rounded-lg transition-colors ${
                              row.prizes.length > 0
                                ? 'text-white bg-teal-700 hover:bg-teal-800 cursor-pointer disabled:opacity-60'
                                : 'text-slate-400 dark:text-slate-500 bg-slate-200/80 dark:bg-slate-800/75 border border-slate-300/60 dark:border-slate-700/70 cursor-not-allowed opacity-55'
                            }`}
                          >
                            {sendingBillId === `${row.id}:prize` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            <span>2 Photo</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeleteSeller(row)}
                            className="p-1 sm:p-1.5 text-slate-500 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 bg-slate-100 dark:bg-slate-800/80 hover:bg-rose-50 dark:hover:bg-rose-500/20 border border-slate-200 dark:border-slate-700 hover:border-rose-200 dark:hover:border-rose-500/40 rounded-lg cursor-pointer transition-colors"
                            title={`Delete ${row.name}`}
                            aria-label={`Delete ${row.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {visibleBills.length > 0 && (
                <tfoot>
                  <tr className="h-[35px] sm:h-auto kk-table-head text-white text-[11.5px] sm:text-[14.5px] tracking-[-0.025em] sm:tracking-normal font-extrabold font-sans tabular-nums align-middle">
                    <td className="bill-col-name sticky left-0 z-10 bg-[var(--kk-brand)] dark:bg-[#22305B] sm:min-w-[128px] px-1 sm:px-3 py-1 sm:py-3 text-center font-sans sm:text-[13.5px] font-extrabold uppercase tracking-[-0.02em] sm:tracking-wide border-r border-white/10 whitespace-nowrap">
                      <span className="block truncate sm:overflow-visible">TOTAL ({visibleBills.length})</span>
                    </td>
                    <td className="bill-col-sess px-[1px] sm:px-2.5 py-1 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.mor)}</td>
                    <td className="bill-col-day px-[1px] sm:px-2.5 py-1 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.day)}</td>
                    <td className="bill-col-sess px-[1px] sm:px-2.5 py-1 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.eve)}</td>
                    <td className="bill-col-sold px-[1px] sm:px-2.5 py-1 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.sold)}</td>
                    <td className="bill-col-bill px-[1px] sm:px-2.5 py-1 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.bill)}</td>
                    <td
                      className={`bill-col-fresh px-[1px] sm:px-2.5 py-1 sm:py-3 text-center sm:text-[14.5px] border-r border-white/10 whitespace-nowrap ${
                        totals.fresh > 0
                          ? 'text-emerald-300'
                          : totals.fresh < 0
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      {formatINR(totals.fresh)}
                    </td>
                    <td className="min-w-[74px] px-2 py-1 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt1pm)}</td>
                    <td className="min-w-[74px] px-2 py-1 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt6pm)}</td>
                    <td className="min-w-[74px] px-2 py-1 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt8pm)}</td>
                    <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-1 sm:py-3 text-center text-[12.5px] sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.joma)}</td>
                    <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-1 sm:py-3 text-center text-[12.5px] sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.due)}</td>
                    <td
                      className={`min-w-[96px] px-2 sm:px-3 py-1 sm:py-3 text-center text-[14px] sm:text-[15.5px] border-r border-white/10 whitespace-nowrap ${
                        totals.total > 0
                          ? 'text-emerald-300'
                          : totals.total < 0
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      {formatINR(totals.total)}
                    </td>
                    {showRateMobile && (
                      <>
                        <td className="px-2 sm:px-2.5 py-1 sm:py-3 text-center font-sans border-r border-white/10 whitespace-nowrap">MOBILE</td>
                        <td className="px-2 sm:px-2.5 py-1 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">{formatINR(totals.rate)}</td>
                      </>
                    )}
                    <td className="px-1 sm:px-2 py-0.5 sm:py-1.5 text-center font-sans whitespace-nowrap align-middle">
                      <div className="relative inline-flex items-center justify-center gap-2 sm:gap-3 w-full h-7 sm:h-11 rounded-lg sm:rounded-xl border border-amber-400/80 bg-gradient-to-r from-[#071330] via-[#1c1042] to-[#081a38] px-3 sm:px-4 overflow-hidden shadow-[inset_0_0_18px_rgba(251,191,36,0.28),0_3px_14px_rgba(0,0,0,0.5)] select-none">
                        {/* Pulsing Center Nebula Aura */}
                        <span
                          aria-hidden="true"
                          className="kk-gpu-nebula pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-40 h-28 rounded-full bg-[radial-gradient(circle,rgba(251,191,36,0.34)_0%,rgba(56,189,248,0.18)_48%,transparent_72%)]"
                        />

                        {/* Sweeping Golden Shimmer Beam */}
                        <span
                          aria-hidden="true"
                          className="kk-gpu-shimmer pointer-events-none absolute inset-y-0 left-0 w-1/2 z-20 bg-gradient-to-r from-transparent via-amber-100/30 to-transparent"
                        />

                        {/* Inner ornate gold hairline frame */}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-[2px] rounded-[9px] border border-amber-300/35"
                        />

                        {/* Left Animated Accent Ray + Sparkle */}
                        <span
                          aria-hidden="true"
                          className="relative z-10 flex-1 min-w-[14px] flex items-center gap-1"
                        >
                          <span className="h-[1.5px] flex-1 rounded-full bg-gradient-to-r from-transparent via-amber-300/80 to-cyan-200" />
                          <span className="kk-gpu-twinkle text-amber-200 text-[10px] leading-none shrink-0">
                            ✦
                          </span>
                        </span>

                        {/* Full-Box Animated CHOICE NUMBER Title */}
                        <span className="kk-choice-text-shine relative z-10 font-black text-[15px] sm:text-[18px] leading-none tracking-[0.18em] sm:tracking-[0.22em] uppercase whitespace-nowrap">
                          CHOICE NUMBER
                        </span>

                        {/* Right Sparkle + Animated Accent Ray */}
                        <span
                          aria-hidden="true"
                          className="relative z-10 flex-1 min-w-[14px] flex items-center gap-1"
                        >
                          <span className="kk-gpu-twinkle-delay text-cyan-200 text-[10px] leading-none shrink-0">
                            ✦
                          </span>
                          <span className="h-[1.5px] flex-1 rounded-full bg-gradient-to-l from-transparent via-amber-300/80 to-cyan-200" />
                        </span>
                      </div>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      ) : null}

      {/* LIMIT BILL SECTION — Directly below TOTAL row on Bill tab */}
      {viewMode === 'all' && !hideRollover && onUpdateLimitBill && (
        <section
          aria-label="Limit Bill"
          className="shrink-0 kk-surface-card rounded-2xl overflow-hidden border border-indigo-200/80 dark:border-cyan-400/25 shadow-xs mt-1"
        >
          {/* Header */}
          <div className="kk-table-head px-3 sm:px-4 py-2 sm:py-2.5 flex flex-wrap items-center justify-between gap-2 text-white">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-lg bg-amber-400/20 border border-amber-300/40 text-amber-200 text-[10px] sm:text-[11px] font-extrabold tracking-wider uppercase">
                LIMIT BILL
              </span>
              <span className="text-[11px] sm:text-xs font-semibold text-slate-200/90 truncate">
                Sent + Manual
              </span>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setShowManualLimitBox((prev) => !prev);
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-extrabold cursor-pointer transition-colors whitespace-nowrap ${
                  showManualLimitBox
                    ? 'bg-sky-500 text-white border-sky-300'
                    : 'bg-white/10 hover:bg-white/20 text-sky-100 border-white/20'
                }`}
              >
                <Plus className="w-3 h-3 shrink-0" />
                <span>Manual</span>
              </button>
              <label className="inline-flex items-center gap-1 bg-white/10 border border-white/15 rounded-lg px-2 py-0.5 text-[11px] font-bold text-sky-100">
                <span className="text-[10px] uppercase tracking-wide text-slate-300">Rate</span>
                <FormulaNumberInput
                  id="limit-bill-rate"
                  label="LIMIT BILL · RATE"
                  value={limitBillCalc.rate}
                  onCommit={(val) => onUpdateLimitBill({ rate: Math.max(0, val) })}
                  onActiveSessionChange={handleActiveFormulaChange}
                  className="w-12 bg-transparent text-center font-mono-tabular font-extrabold text-amber-200 text-xs focus:outline-none"
                />
              </label>
              <a
                href={limitBillCalc.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => AppSounds.success()}
                title="Send Full 3-Time Limit Bill on WhatsApp (+918918692554)"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] sm:text-xs font-extrabold shadow-xs transition-colors whitespace-nowrap"
              >
                <Send className="w-3 h-3 shrink-0" />
                <span>All WA</span>
              </a>
            </div>
          </div>

          <div className="p-2.5 sm:p-3.5 space-y-2.5 sm:space-y-3">
            {/* Expandable Manual Limit Paste Box (Exact count — NO 10/20 cut) */}
            {showManualLimitBox && (
              <form
                onSubmit={handleAddManualLimitSubmit}
                className="rounded-xl border border-sky-300/80 dark:border-cyan-400/40 bg-sky-50/80 dark:bg-slate-900/90 p-2.5 sm:p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11px] sm:text-xs font-extrabold text-slate-900 dark:text-cyan-200">
                      Add Manual Limit
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-bold">
                      Exact count (No cut)
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {(['AUTO', '1PM', '6PM', '8PM'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          AppSounds.tap();
                          setManualTargetSession(opt);
                        }}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold cursor-pointer transition-colors ${
                          manualTargetSession === opt
                            ? 'bg-indigo-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                            : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {opt === 'AUTO' ? 'Auto' : opt}
                      </button>
                    ))}
                  </div>
                </div>

                <textarea
                  rows={4}
                  value={manualLimitText}
                  onChange={(e) => setManualLimitText(e.target.value)}
                  placeholder={'Paste karein (Example):\nE20\t78496\nE5\t91396\nE10\t43443'}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950/90 px-2.5 py-2 text-xs font-mono-tabular font-semibold text-slate-950 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-cyan-400"
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[10.5px] sm:text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    {manualParsePreview.entries.length > 0 ? (
                      <span className="text-emerald-700 dark:text-emerald-300 font-mono-tabular">
                        {manualParsePreview.entries.length} line{manualParsePreview.entries.length === 1 ? '' : 's'} ·{' '}
                        {formatINR(
                          round2(manualParsePreview.entries.reduce((a, e) => a + e.totalQty, 0))
                        )}{' '}
                        count ready
                      </span>
                    ) : (
                      <span>M = 1PM · D = 6PM · E = 8PM (E10 = 10 count, bina cut ke)</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setManualLimitText('');
                        setShowManualLimitBox(false);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-200/90 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold cursor-pointer"
                    >
                      Close
                    </button>
                    <button
                      type="submit"
                      disabled={manualParsePreview.entries.length === 0}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-cyan-500 dark:hover:bg-cyan-400 text-white dark:text-slate-950 text-[11px] font-extrabold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Manual</span>
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Row 1: Separate 1PM, 6PM, 8PM Sent + Manual Limit Bills with Individual WhatsApp Send Buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-2.5">
              {limitBillCalc.sessions.map((sess) => {
                const hasSent = sess.billableCount > 0 || sess.sessionPrize > 0;
                return (
                  <div
                    key={sess.sessionId}
                    className="rounded-xl border border-slate-200/90 dark:border-slate-700/75 bg-slate-50/90 dark:bg-slate-900/75 p-2.5 flex flex-col gap-2"
                  >
                    {/* Top row: Session Badge + Count + Quick Manual + Individual Send WA Button */}
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenSession?.(sess.sessionId)}
                        title={`Open ${sess.sessionId} sheet`}
                        className="flex items-center gap-2 min-w-0 cursor-pointer text-left"
                      >
                        <span className="px-2 py-0.5 rounded-lg bg-slate-900 dark:bg-slate-800 border border-slate-700/60 text-amber-300 text-[11px] font-extrabold font-mono-tabular shrink-0">
                          {sess.sessionId}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[17px] sm:text-lg font-extrabold font-mono-tabular text-slate-950 dark:text-white leading-none">
                            {formatINR(sess.billableCount)}
                          </div>
                          <div className="mt-0.5 text-[9.5px] font-semibold text-slate-500 dark:text-slate-400 leading-none truncate">
                            {sess.manualCount > 0 && sess.sentCount > 0
                              ? `Sent ${formatINR(sess.sentCount)} + Man ${formatINR(sess.manualCount)}`
                              : sess.manualCount > 0
                                ? `Manual (${sess.manualEntries.length})`
                                : sess.batches > 0
                                  ? `Sent (${sess.batches})`
                                  : 'Not Sent'}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            AppSounds.tap();
                            setManualTargetSession(sess.sessionId);
                            setShowManualLimitBox(true);
                          }}
                          title={`Add Manual Limit to ${sess.sessionId}`}
                          className="p-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 dark:bg-cyan-400/15 dark:hover:bg-cyan-400/25 border border-sky-300/60 dark:border-cyan-400/35 text-sky-800 dark:text-cyan-200 cursor-pointer transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        {hasSent ? (
                          <a
                            href={sess.sessionWaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => AppSounds.success()}
                            title={`Send ${sess.sessionId} Limit Bill on WhatsApp (+918918692554)`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold shadow-xs transition-colors whitespace-nowrap"
                          >
                            <Send className="w-3 h-3 shrink-0" />
                            <span>{sess.sessionId} WA</span>
                          </a>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-200/80 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500 text-[10.5px] font-bold whitespace-nowrap">
                            <Send className="w-3 h-3 shrink-0" />
                            <span>{sess.sessionId} WA</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Per-Session Bill / Sent+Manual Prize (-) / Net */}
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="rounded-lg bg-white dark:bg-slate-950/75 border border-slate-200/80 dark:border-slate-800 px-1.5 py-1">
                        <div className="text-[9px] font-bold uppercase text-slate-500 dark:text-slate-400">
                          Bill
                        </div>
                        <div className="text-[12px] sm:text-[13px] font-extrabold font-mono-tabular text-slate-900 dark:text-white leading-tight">
                          {formatINR(sess.sessionBill)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-rose-50/75 dark:bg-rose-950/35 border border-rose-200/75 dark:border-rose-500/30 px-1.5 py-1">
                        <div className="text-[9px] font-bold uppercase text-rose-700 dark:text-rose-300">
                          Prize (-)
                        </div>
                        <div className="text-[12px] sm:text-[13px] font-extrabold font-mono-tabular text-rose-700 dark:text-rose-300 leading-tight">
                          {formatINR(sess.sessionPrize)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white dark:bg-slate-950/75 border border-slate-200/80 dark:border-slate-800 px-1.5 py-1">
                        <div className="text-[9px] font-bold uppercase text-slate-500 dark:text-slate-300">
                          Net
                        </div>
                        <div
                          className={`text-[12px] sm:text-[13px] font-extrabold font-mono-tabular leading-tight ${
                            sess.sessionFresh > 0
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : sess.sessionFresh < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {formatINR(sess.sessionFresh)}
                        </div>
                      </div>
                    </div>

                    {/* Per-Session Manual Limit Entries (Exact Count — Removable) */}
                    {sess.manualEntries.length > 0 && (
                      <div className="rounded-lg border border-sky-300/75 dark:border-cyan-400/35 bg-sky-50/70 dark:bg-cyan-950/25 px-2 py-1.5">
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="text-[9.5px] font-extrabold text-sky-900 dark:text-cyan-200">
                            Manual ({sess.manualEntries.length} · {formatINR(sess.manualCount)})
                          </span>
                          <button
                            type="button"
                            onClick={() => handleClearSessionManual(sess.sessionId)}
                            className="text-[9.5px] font-bold text-rose-600 dark:text-rose-300 hover:underline cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                          {sess.manualEntries.map((entry) => (
                            <span
                              key={entry.id}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950/90 border border-sky-300/75 dark:border-cyan-400/35 text-sky-950 dark:text-cyan-100 text-[10px] font-mono-tabular font-bold"
                            >
                              <span>{entry.label}</span>
                              <button
                                type="button"
                                onClick={() => handleRemoveManualEntry(sess.sessionId, entry.id)}
                                title={`Remove ${entry.label}`}
                                className="text-slate-400 hover:text-rose-500 cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Per-Session >20 Cut Numbers (20 Counted, Extra Above 20 Cut) */}
                    {sess.over20Entries.length > 0 && (
                      <div className="rounded-lg border border-amber-300/80 dark:border-amber-400/35 bg-amber-50/75 dark:bg-amber-950/30 px-2 py-1.5">
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="text-[9.5px] font-extrabold text-amber-900 dark:text-amber-200">
                            &gt;{LIMIT_BILL_MAX_ITEM} Cut (20 ok)
                          </span>
                          <span className="text-[9.5px] font-mono-tabular font-extrabold text-rose-600 dark:text-rose-300">
                            -{formatINR(sess.over20CutTotal)}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {sess.over20Entries.map((entry, idx) => (
                            <span
                              key={`${sess.sessionId}-${idx}`}
                              title={`${entry.code}: 20 counted, ${entry.cutQty} cut (${entry.cutCode})`}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-slate-950/90 border border-amber-300/80 dark:border-amber-400/40 text-amber-950 dark:text-amber-200 text-[10px] font-mono-tabular font-bold"
                            >
                              <span>{entry.code}</span>
                              <span className="px-1 rounded bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[9px] font-extrabold">
                                -{formatINR(entry.cutQty)}
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Copy >20 Cut bar when any >20 items exist */}
            {limitBillCalc.totalOver20Numbers > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300/80 dark:border-amber-400/35 bg-amber-50/65 dark:bg-amber-950/25 px-2.5 py-1.5">
                <div className="flex items-center gap-1.5 text-[10.5px] sm:text-xs font-extrabold text-amber-950 dark:text-amber-100">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-300 shrink-0" />
                  <span>
                    Total &gt;{LIMIT_BILL_MAX_ITEM} Cut: -{formatINR(limitBillCalc.totalOver20Cut)} ({limitBillCalc.totalOver20Numbers} nos · 20 count, upar cut)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyLimitText('LIMIT_BILL_OVER20', limitBillCalc.over20CopyText)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-600/15 hover:bg-amber-600/25 dark:bg-amber-400/20 dark:hover:bg-amber-400/30 text-amber-900 dark:text-amber-100 text-[10px] font-bold cursor-pointer shrink-0 transition-colors"
                >
                  {copiedLimitKey === 'LIMIT_BILL_OVER20' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Row 2: 3-Time Combined Summary (3 TIME COUNT · BILL · SENT PRIZE LIMIT · FRESH) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2.5">
              <div className="rounded-xl border border-indigo-300/80 dark:border-cyan-400/40 bg-indigo-50/90 dark:bg-indigo-950/60 px-2.5 py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wide text-indigo-700 dark:text-cyan-300">
                  3 Time Count
                </div>
                <div className="mt-0.5 text-[15px] sm:text-lg font-extrabold font-mono-tabular text-indigo-950 dark:text-white leading-tight">
                  {formatINR(limitBillCalc.totalCount)}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 dark:border-slate-700/75 bg-white dark:bg-slate-950/65 px-2.5 py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Bill (×{limitBillCalc.rate.toFixed(2)})
                </div>
                <div className="mt-0.5 text-[15px] sm:text-lg font-extrabold font-mono-tabular text-slate-950 dark:text-white leading-tight">
                  {formatINR(limitBillCalc.grossBill)}
                </div>
              </div>

              <div className="rounded-xl border border-rose-200/90 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-950/35 px-2.5 py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wide text-rose-700 dark:text-rose-300">
                  Prize Limit (-)
                </div>
                <div className="mt-0.5 text-[15px] sm:text-lg font-extrabold font-mono-tabular text-rose-700 dark:text-rose-300 leading-tight">
                  {formatINR(limitBillCalc.prizeLimit)}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/90 dark:border-slate-700/75 bg-white dark:bg-slate-950/65 px-2.5 py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-300">
                  Fresh (=)
                </div>
                <div
                  className={`mt-0.5 text-[15px] sm:text-lg font-extrabold font-mono-tabular leading-tight ${
                    limitBillCalc.fresh > 0
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : limitBillCalc.fresh < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-950 dark:text-white'
                  }`}
                >
                  {formatINR(limitBillCalc.fresh)}
                </div>
              </div>
            </div>

            {/* Row 4: JOMA (-), DUE (+), and NET TOTAL Boxes */}
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
              <div className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/90 dark:bg-slate-900/75 px-2 py-1.5 sm:px-3 sm:py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wide text-slate-600 dark:text-slate-300 mb-1">
                  JOMA (-)
                </div>
                <FormulaNumberInput
                  id="limit-bill-joma"
                  label="LIMIT BILL · JOMA (-)"
                  value={limitBillCalc.joma}
                  onCommit={(val) => onUpdateLimitBill({ joma: val })}
                  onActiveSessionChange={handleActiveFormulaChange}
                  placeholder="0"
                  className="w-full h-8 sm:h-9 px-1.5 text-center text-[13.5px] sm:text-[15px] font-extrabold font-mono-tabular text-slate-950 dark:text-white bg-white dark:bg-slate-950/90 border border-slate-300 dark:border-slate-600/80 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-cyan-400"
                />
              </div>

              <div className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/90 dark:bg-slate-900/75 px-2 py-1.5 sm:px-3 sm:py-2 text-center">
                <div className="text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wide text-slate-600 dark:text-slate-300 mb-1">
                  DUE (+)
                </div>
                <FormulaNumberInput
                  id="limit-bill-due"
                  label="LIMIT BILL · DUE (+)"
                  value={limitBillCalc.due}
                  onCommit={(val) => onUpdateLimitBill({ due: val })}
                  onActiveSessionChange={handleActiveFormulaChange}
                  placeholder="0"
                  className="w-full h-8 sm:h-9 px-1.5 text-center text-[13.5px] sm:text-[15px] font-extrabold font-mono-tabular text-slate-950 dark:text-white bg-white dark:bg-slate-950/90 border border-slate-300 dark:border-slate-600/80 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-cyan-400"
                />
              </div>

              <div className="rounded-xl kk-brand-gradient text-white px-2 py-1.5 sm:px-3 sm:py-2 flex flex-col items-center justify-center text-center shadow-xs">
                <div className="text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wide text-white/85">
                  LIMIT TOTAL
                </div>
                <div
                  className={`mt-0.5 text-[17px] sm:text-xl font-extrabold font-mono-tabular leading-tight ${
                    limitBillCalc.netTotal > 0
                      ? 'text-emerald-300 dark:text-[#34F5C5]'
                      : limitBillCalc.netTotal < 0
                        ? 'text-rose-300'
                        : 'text-white'
                  }`}
                >
                  {formatINR(limitBillCalc.netTotal)}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* SEPARATE OVER-LIMIT (combined across all sellers > 20 per number) SECTION — Shown ONLY in Limit >20 tab */}
      {sessionComputations && viewMode === 'limit' && (
        <section
          aria-label={`Combined limit above ${BILL_COMBINED_LIMIT}`}
          className="bg-white dark:bg-slate-900/92 border border-rose-200 dark:border-rose-500/35 rounded-2xl overflow-hidden shadow-xs"
        >
          <div className="bg-rose-700 text-white px-3.5 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-amber-200" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-extrabold tracking-tight">
                    Limit &gt;{BILL_COMBINED_LIMIT} (All Sellers Combined)
                  </h2>
                  {overLimitSummary.grandTotal > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-white text-rose-700 text-[11px] font-mono-tabular font-extrabold">
                      Total {formatINR(overLimitSummary.grandTotal)}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-rose-100 font-medium">
                  {overLimitSummary.grandTotal > 0
                    ? `${overLimitSummary.totalNumbers} number${overLimitSummary.totalNumbers === 1 ? '' : 's'} crossed ${BILL_COMBINED_LIMIT} across all sellers · ${overLimitSummary.activeSessions.map((s) => s.sessionId).join(' · ')}`
                    : `Sab seller milake kisi bhi number par ${BILL_COMBINED_LIMIT} ke upar qty nahi hai`}
                </p>
              </div>
            </div>

            {overLimitSummary.grandTotal > 0 && (
              <button
                type="button"
                onClick={() => handleCopyLimitText('ALL', overLimitSummary.combinedCopyText)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white/15 hover:bg-white/25 text-white border border-white/20 rounded-xl cursor-pointer transition-colors"
              >
                {copiedLimitKey === 'ALL' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-200" />
                    <span>Copied All</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy All</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="p-3 sm:p-3.5 space-y-3">
            {/* Always show 1PM / 6PM / 8PM / All session selector buttons inside Limit >10 */}
            <div className="grid grid-cols-4 sm:flex sm:flex-wrap items-center gap-1.5">
              {overLimitSummary.sessions.map((sess) => {
                const isActive = limitSessionFilter === sess.sessionId;
                return (
                  <button
                    key={sess.sessionId}
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setLimitSessionFilter(sess.sessionId);
                    }}
                    className={`inline-flex items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-3 py-1.5 text-[11px] sm:text-xs font-extrabold rounded-xl border cursor-pointer transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                        : sess.overLimitTotal > 0
                          ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100 dark:bg-rose-500/14 dark:text-rose-200 dark:border-rose-500/35 dark:hover:bg-rose-500/22'
                          : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700'
                    }`}
                  >
                    <span>{sess.sessionId}</span>
                    <span className="font-mono-tabular text-[10px] sm:text-[11px] opacity-90">
                      ({formatINR(sess.overLimitTotal)})
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setLimitSessionFilter('ALL');
                }}
                className={`inline-flex items-center justify-center gap-0.5 sm:gap-1 px-1 sm:px-3 py-1.5 text-[11px] sm:text-xs font-extrabold rounded-xl border cursor-pointer transition-colors whitespace-nowrap ${
                  limitSessionFilter === 'ALL'
                    ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                    : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-700'
                }`}
              >
                <span>All</span>
                <span className="font-mono-tabular text-[10px] sm:text-[11px] opacity-90">
                  ({formatINR(overLimitSummary.grandTotal)})
                </span>
              </button>
            </div>

            {(() => {
              const displayedSessions =
                limitSessionFilter === 'ALL'
                  ? overLimitSummary.activeSessions
                  : overLimitSummary.activeSessions.filter(
                      (sess) => sess.sessionId === limitSessionFilter
                    );

              if (displayedSessions.length === 0) {
                return (
                  <div className="px-4 py-8 text-center">
                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-200 text-xs font-bold">
                      <Check className="w-4 h-4" />
                      <span>
                        {limitSessionFilter === 'ALL'
                          ? `Sab seller milake ${BILL_COMBINED_LIMIT} ke upar koi number nahi hai`
                          : `${limitSessionFilter} me sab seller milake ${BILL_COMBINED_LIMIT} ke upar koi number nahi hai`}
                      </span>
                    </div>
                  </div>
                );
              }

              return displayedSessions.map((sess) => {
                  const meta = SESSION_META[sess.sessionId];
                  const copyKey = `SESS-${sess.sessionId}`;
                  return (
                    <div
                      key={sess.sessionId}
                      className="border border-rose-200/90 rounded-2xl overflow-hidden bg-white"
                    >
                      {/* Session Header Bar */}
                      <div className="px-3 py-2.5 bg-rose-50/80 border-b border-rose-200/80 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold font-mono-tabular ${meta.badgeClass}`}
                          >
                            {sess.sessionId} · {sess.prefix}
                          </span>
                          <span className="text-xs font-extrabold text-rose-900 font-mono-tabular">
                            Total {formatINR(sess.overLimitTotal)}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-600">
                            ({sess.numberCount} {sess.numberCount === 1 ? 'no' : 'nos'})
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyLimitText(
                                copyKey,
                                sess.incremental.hasSentHistory && sess.incremental.newTotal > 0
                                  ? sess.incremental.waMessage
                                  : sess.waMessage
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer transition-colors"
                          >
                            {copiedLimitKey === copyKey ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-700" />
                                <span className="text-emerald-700">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>
                                  {sess.incremental.hasSentHistory && sess.incremental.newTotal > 0
                                    ? `Copy New (${formatINR(sess.incremental.newTotal)})`
                                    : 'Copy'}
                                </span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              const isNewOnly =
                                sess.incremental.hasSentHistory && sess.incremental.newTotal > 0;
                              onPreviewMessage(
                                `${sess.sessionId} Limit >${BILL_COMBINED_LIMIT}${isNewOnly ? ' (New Only)' : ''}`,
                                isNewOnly
                                  ? `New ${formatINR(sess.incremental.newTotal)} (Sent ${formatINR(sess.incremental.alreadySentTotal)})`
                                  : `Total ${formatINR(sess.overLimitTotal)} (combined above ${BILL_COMBINED_LIMIT})`,
                                isNewOnly ? sess.incremental.waMessage : sess.waMessage,
                                isNewOnly ? sess.incremental.waUrl : sess.waUrl
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer transition-colors"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Preview</span>
                          </button>

                          {sess.incremental.newTotal > 0 && sess.incremental.waUrl ? (
                            <a
                              href={sess.incremental.waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() =>
                                markBillSessionLimitSent(sess.sessionId, sess.incremental.nextRecord)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors"
                            >
                              <Send className="w-3 h-3" />
                              <span>
                                {sess.incremental.hasSentHistory
                                  ? `Send new (${formatINR(sess.incremental.newTotal)})`
                                  : 'Send limit'}
                              </span>
                            </a>
                          ) : sess.incremental.hasSentHistory ? (
                            <span className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg">
                              <Check className="w-3 h-3" />
                              <span>Sent ({formatINR(sess.incremental.alreadySentTotal)})</span>
                            </span>
                          ) : null}

                          {sess.incremental.hasSentHistory && (
                            <button
                              type="button"
                              onClick={() => resetBillSessionLimitSent(sess.sessionId)}
                              title="Reset sent history to resend full limit"
                              className="inline-flex items-center gap-0.5 px-2 py-1 text-[10.5px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg cursor-pointer transition-colors"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reset</span>
                            </button>
                          )}

                          {onOpenSession && (
                            <button
                              type="button"
                              onClick={() => onOpenSession(sess.sessionId)}
                              className="inline-flex items-center gap-0.5 px-2 py-1 text-[11px] font-bold text-[var(--kk-brand)] bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg cursor-pointer transition-colors"
                              title={`Open ${sess.sessionId} sheet`}
                            >
                              <span>Sheet</span>
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Over-Limit Rows Table */}
                      <div className="overflow-x-auto ledger-scroll">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-900 text-slate-100 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                              <th className="px-2.5 py-2 text-center border-r border-white/10 whitespace-nowrap">
                                LIMIT CODE
                              </th>
                              <th className="px-2.5 py-2 text-center border-r border-white/10 whitespace-nowrap">
                                NUMBER
                              </th>
                              <th className="px-2 py-2 text-center border-r border-white/10 whitespace-nowrap">
                                QTY
                              </th>
                              <th className="px-2 py-2 text-center border-r border-white/10 whitespace-nowrap">
                                OVER
                              </th>
                              <th className="px-2.5 py-2 text-center whitespace-nowrap">
                                SELLER
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rose-100">
                            {sess.groups.map((grp) => {
                              const limitCode = formatGroupLimitCode(sess.prefix, grp);
                              const totalExcess = round2(grp.excessQtyPerNum * grp.count);
                              return (
                                <tr
                                  key={grp.id}
                                  className="hover:bg-rose-50/50 transition-colors"
                                >
                                  <td className="px-2.5 py-2 text-center border-r border-slate-100 whitespace-nowrap">
                                    <span className="inline-block px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-rose-800 font-mono-tabular font-extrabold text-xs">
                                      {limitCode}
                                    </span>
                                  </td>
                                  <td className="px-2.5 py-2 text-center font-mono-tabular font-bold text-slate-900 border-r border-slate-100 whitespace-nowrap">
                                    {grp.startNum === grp.endNum ? (
                                      grp.startNum
                                    ) : (
                                      <span>
                                        {grp.startNum}–{grp.endNum}{' '}
                                        <span className="text-[10px] text-slate-500">
                                          ({grp.count})
                                        </span>
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-2 py-2 text-center font-mono-tabular font-bold text-slate-900 border-r border-slate-100 whitespace-nowrap">
                                    {grp.totalQtyPerNum}
                                    <span className="text-[10px] font-semibold text-slate-400">
                                      /{BILL_COMBINED_LIMIT}
                                    </span>
                                  </td>
                                  <td className="px-2 py-2 text-center font-mono-tabular font-extrabold text-rose-700 border-r border-slate-100 whitespace-nowrap">
                                    +{totalExcess}
                                  </td>
                                  <td className="px-2.5 py-2 text-center">
                                    <div className="flex flex-wrap items-center justify-center gap-1">
                                      {grp.sellers.map((s) => (
                                        <span
                                          key={`${grp.id}-${s.sellerName}`}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-900 whitespace-nowrap"
                                        >
                                          <span>{s.sellerName}</span>
                                          <span className="font-mono-tabular text-rose-700">
                                            ({s.qty})
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            <tr className="bg-rose-50/70 border-t border-rose-200 text-rose-950 font-bold">
                              <td colSpan={3} className="px-2.5 py-2 text-center text-xs">
                                {sess.sessionId} Over-Limit Total
                              </td>
                              <td className="px-2 py-2 text-center font-mono-tabular text-xs font-extrabold text-rose-700 whitespace-nowrap">
                                Total {formatINR(sess.overLimitTotal)}
                              </td>
                              <td className="px-2.5 py-2 text-center whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  {sess.incremental.newTotal > 0 && sess.incremental.waUrl ? (
                                    <a
                                      href={sess.incremental.waUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={() =>
                                        markBillSessionLimitSent(
                                          sess.sessionId,
                                          sess.incremental.nextRecord
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                                    >
                                      <Send className="w-3 h-3" />
                                      <span>
                                        {sess.incremental.hasSentHistory
                                          ? `Send new (${formatINR(sess.incremental.newTotal)})`
                                          : 'Send limit'}
                                      </span>
                                    </a>
                                  ) : sess.incremental.hasSentHistory ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg">
                                      <Check className="w-3 h-3" />
                                      <span>Sent ({formatINR(sess.incremental.alreadySentTotal)})</span>
                                    </span>
                                  ) : null}
                                  {sess.incremental.hasSentHistory && (
                                    <button
                                      type="button"
                                      onClick={() => resetBillSessionLimitSent(sess.sessionId)}
                                      title="Reset sent history"
                                      className="px-1.5 py-1 text-[10.5px] font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                                    >
                                      Reset
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>
                  );
                });
            })()}
          </div>
        </section>
      )}
      {/* Two-Step Double Permission Modal for Deleting a Seller */}
      <AnimatePresence>
        {deleteConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-seller-title"
          >
            <motion.div
              key={`${deleteConfirm.seller.id}-${deleteConfirm.step}`}
              initial={{ opacity: 0, scale: 0.94, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="w-full max-w-md bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xl"
            >
              <div
                className={`px-5 py-3.5 text-white flex items-center justify-between ${
                  deleteConfirm.step === 1 ? 'bg-[var(--kk-brand)]' : 'bg-red-700'
                }`}
              >
                <div className="flex items-center gap-2">
                  {deleteConfirm.step === 1 ? (
                    <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-white shrink-0" />
                  )}
                  <h3 id="delete-seller-title" className="text-sm font-bold">
                    {deleteConfirm.step === 1
                      ? 'Permission 1 of 2 · Remove Seller?'
                      : 'Permission 2 of 2 · Final Delete Confirmation'}
                  </h3>
                </div>
                <span className="text-[11px] font-mono-tabular font-bold bg-white/15 px-2 py-0.5 rounded-md">
                  {deleteConfirm.step}/2
                </span>
              </div>

              <div className="p-5 space-y-4">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between font-bold text-slate-950 text-sm">
                    <span>{deleteConfirm.seller.name}</span>
                    <span className="font-mono-tabular text-[var(--kk-brand)]">
                      Total: {formatINR(deleteConfirm.seller.total)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 font-mono-tabular">
                    <span>Sold: {formatINR(deleteConfirm.seller.sold)}</span>
                    <span>·</span>
                    <span>Bill: {formatINR(deleteConfirm.seller.bill)}</span>
                    <span>·</span>
                    <span>Due: {formatINR(deleteConfirm.seller.due)}</span>
                  </div>
                </div>

                {deleteConfirm.step === 1 ? (
                  <p className="text-xs sm:text-sm font-medium text-slate-700 leading-relaxed">
                    Are you sure you want to delete <strong className="text-slate-950">{deleteConfirm.seller.name}</strong> from Seller Bill? A second confirmation will follow before removing.
                  </p>
                ) : (
                  <p className="text-xs sm:text-sm font-semibold text-red-800 leading-relaxed">
                    Final confirmation: Deleting <strong className="text-red-950">{deleteConfirm.seller.name}</strong> will permanently remove their Due ({formatINR(deleteConfirm.seller.due)}) and Seller Bill card from this sheet.
                  </p>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      if (deleteConfirm.step === 2) {
                        setDeleteConfirm({ ...deleteConfirm, step: 1 });
                      } else {
                        setDeleteConfirm(null);
                      }
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-xl cursor-pointer"
                  >
                    {deleteConfirm.step === 2 ? 'Back' : 'Cancel'}
                  </button>

                  {deleteConfirm.step === 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.warning();
                        setDeleteConfirm({ ...deleteConfirm, step: 2 });
                      }}
                      className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl cursor-pointer"
                    >
                      Yes, Ask Final Permission →
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.remove();
                        onDeleteSeller(deleteConfirm.seller.id);
                        setDeleteConfirm(null);
                      }}
                      className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-xl cursor-pointer shadow-xs"
                    >
                      Confirm Delete Permanently
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Google-Sheets-style fx Quick Formula Bar (visible while editing JOMA / DUE) */}
      <SheetFormulaBar session={activeFormula} />
    </div>
  );
});
