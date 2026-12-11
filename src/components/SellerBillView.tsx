import { AlertTriangle, ArrowUpRight, Check, Copy, ExternalLink, Eye, EyeOff, FileText, Loader2, Plus, RotateCcw, Send, ShieldAlert, Table2, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { formatDateDDMMYYYY, formatINR, formatLimitGroup, isMyChoiceName, round2 } from '../engine/calculations';
import { OverLimitBreakdownGroup, Seller, SellerBillRow, SessionComputation, SessionId } from '../types/ledger';
import { BillReceiptPayload, sendBillCardDirectToWhatsApp } from '../utils/billImageGenerator';
import { getSellerSessionLockStatus } from '../utils/sessionLock';
import { AppSounds } from '../utils/sound';
import { ActiveFormulaSession, FormulaNumberInput, SheetFormulaBar } from './FormulaNumberInput';
import kalaJaduLogo from '../assets/kala-jadu-logo.png';

/** Bill tab only separates entries whose output limit ("jo limit nikla") is strictly > 10 (e.g. M15, M20=61070; NOT M5 or M10). */
const BILL_EXCESS_LIMIT_CUTOFF = 10;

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
  limitThreshold = 10,
  onOpenSession,
}: SellerBillViewProps) {
  const [viewMode, setViewMode] = useState<'all' | 'limit'>('all');
  const [limitSessionFilter, setLimitSessionFilter] = useState<'ALL' | SessionId>('ALL');
  const [istClockNow, setIstClockNow] = useState<Date>(() => new Date());
  const [copiedLimitKey, setCopiedLimitKey] = useState<string | null>(null);

  // Refresh IST clock every 15s so the Limit >10 button automatically switches 1PM -> 6PM -> 8PM at exact Master cutoff times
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
      `${dateStr} • Net ₹${formatINR(row.total)}`,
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

  const visibleBills = useMemo(
    () => bills.filter((b) => !isMyChoiceName(b.name)),
    [bills]
  );

  const overLimitSummary = useMemo(() => {
    const order: SessionId[] = ['1PM', '6PM', '8PM'];
    const sessions = order.map((sid) => {
      const comp = sessionComputations?.[sid];
      const prefix = comp?.prefix ?? (sid === '1PM' ? 'M' : sid === '6PM' ? 'D' : 'E');
      const allGroups = comp?.overLimitGroups ?? [];
      // Only include entries where the calculated limit output itself is > 10 (e.g. M15, M20=61070 — NOT M5 or M10)
      const groups = allGroups.filter(
        (g) => g.excessQtyPerNum > BILL_EXCESS_LIMIT_CUTOFF + 0.001
      );
      const numberCount = groups.reduce((acc, g) => acc + g.count, 0);

      // Build exact sheet-style limit lines and total ONLY from these >10 limit-output entries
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
      const waBase = comp?.waUrl ? comp.waUrl.split('?')[0] : '';
      const waUrl =
        filteredTotal > 0 && waBase
          ? `${waBase}?text=${encodeURIComponent(waMessage)}`
          : '';

      return {
        sessionId: sid,
        prefix,
        overLimitTotal: filteredTotal,
        groups,
        numberCount,
        waMessage,
        waUrl,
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
  }, [sessionComputations]);

  // Follow exact Master IST cutoff times (1PM: 12:58 PM, 6PM: 5:58 PM, 8PM: 7:58 PM)
  // so All Cols button shows the current active session's Limit >10 live count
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
      <section aria-label="Daily agency summary" className="shrink-0 grid grid-cols-2 lg:grid-cols-5 gap-1.5 sm:gap-2.5">
        <div className="kk-surface-card kk-kpi-tickets rounded-xl sm:rounded-2xl px-3 py-1.5 sm:px-4 sm:py-3 text-center">
          <div className="text-[10.5px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-slate-400">Total Tickets Sold</div>
          <div className="mt-0.5 sm:mt-1 text-[17px] leading-tight sm:text-xl font-bold font-mono-tabular text-slate-950 dark:text-white">
            {formatINR(totals.sold)}
          </div>
        </div>
        <div className="kk-surface-card kk-kpi-gross rounded-xl sm:rounded-2xl px-3 py-1.5 sm:px-4 sm:py-3 text-center">
          <div className="text-[10.5px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-teal-200/85">Gross Bill</div>
          <div className="mt-0.5 sm:mt-1 text-[17px] leading-tight sm:text-xl font-bold font-mono-tabular text-slate-950 dark:text-white">
            ₹{formatINR(totals.bill)}
          </div>
        </div>
        <div className="kk-surface-card kk-kpi-prizes rounded-xl sm:rounded-2xl px-3 py-1.5 sm:px-4 sm:py-3 text-center">
          <div className="text-[10.5px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-rose-300/90">Seller Prizes (-)</div>
          <div className="mt-0.5 sm:mt-1 text-[17px] leading-tight sm:text-xl font-bold font-mono-tabular text-emerald-700 dark:text-rose-400">
            ₹{formatINR(totals.prize)}
          </div>
        </div>
        <div className="kk-surface-card kk-kpi-fresh rounded-xl sm:rounded-2xl px-3 py-1.5 sm:px-4 sm:py-3 text-center">
          <div className="text-[10.5px] sm:text-[11px] leading-tight font-semibold text-slate-500 dark:text-slate-300">Fresh Bill (=)</div>
          <div
            className={`mt-0.5 sm:mt-1 text-[17px] leading-tight sm:text-xl font-bold font-mono-tabular ${
              totals.fresh > 0
                ? 'text-emerald-700 dark:text-emerald-300'
                : totals.fresh < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-950 dark:text-white'
            }`}
          >
            ₹{formatINR(totals.fresh)}
          </div>
        </div>
        <div className="col-span-2 lg:col-span-1 kk-brand-gradient kk-kpi-net text-white rounded-xl sm:rounded-2xl px-3 py-2.5 sm:px-5 sm:py-3.5 flex flex-col items-center justify-center text-center">
          <div className="text-xs sm:text-[13.5px] lg:text-xs leading-tight font-bold tracking-wide text-white/90 whitespace-nowrap">
            Net Payable Total
          </div>
          <div
            className={`mt-1 sm:mt-1.5 text-[30px] min-[390px]:text-[34px] sm:text-[38px] lg:text-[26px] xl:text-[30px] leading-none font-extrabold font-mono-tabular tracking-tight truncate max-w-full drop-shadow-[0_2px_10px_rgba(0,0,0,0.28)] ${
              totals.total > 0
                ? 'text-emerald-300 dark:text-[#34F5C5]'
                : totals.total < 0
                  ? 'text-rose-300'
                  : 'text-white'
            }`}
          >
            ₹{formatINR(totals.total)}
          </div>
        </div>
      </section>

      {/* Toolbar */}
      <div className="shrink-0 kk-surface-card rounded-xl sm:rounded-2xl p-1.5 sm:px-3 sm:py-2.5 space-y-1.5 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-2.5">
        {/* Segmented View Switcher: All Cols | Limit >10 */}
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
            className={`inline-flex items-center justify-center gap-1.5 h-[30px] sm:h-8 px-3 text-xs font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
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
              className={`inline-flex items-center justify-center gap-1 sm:gap-1.5 h-[30px] sm:h-8 px-2 sm:px-3 text-[11px] sm:text-xs font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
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
                  <span>Limit &gt;{BILL_EXCESS_LIMIT_CUTOFF}</span>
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
                  <span>Limit &gt;{BILL_EXCESS_LIMIT_CUTOFF}</span>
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
              className={`inline-flex items-center justify-center gap-1 h-[34px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold border rounded-xl cursor-pointer whitespace-nowrap transition-colors ${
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
              className={`kk-btn-add-seller inline-flex items-center justify-center gap-1 h-[34px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold border rounded-xl cursor-pointer whitespace-nowrap transition-colors ${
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
                className="kk-btn-close-day inline-flex items-center justify-center gap-1 h-[34px] sm:h-9 px-2 sm:px-3 text-[11px] sm:text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] border border-transparent rounded-xl cursor-pointer whitespace-nowrap transition-colors shadow-xs"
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
            <span>Rate (₹)</span>
            <input
              type="number"
              step="0.05"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold font-mono-tabular text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700 rounded-xl sm:w-20 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-800 dark:text-slate-200">
            <span>Due (₹)</span>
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
            visibleBills.length >= 5 && overLimitSummary.grandTotal === 0
              ? 'flex-1 flex flex-col'
              : ''
          }`}
        >
          <div className="overflow-x-auto ledger-scroll flex-1 flex flex-col">
            <table
              className={`w-max min-w-full sm:min-w-[860px] border-collapse text-[12px] sm:text-[14.5px] tracking-[-0.025em] sm:tracking-normal ${
                visibleBills.length >= 5 && overLimitSummary.grandTotal === 0
                  ? 'flex-1 h-full'
                  : ''
              }`}
            >
              <thead>
                <tr className="h-[34px] sm:h-auto kk-table-head text-slate-100 text-[10.5px] sm:text-xs font-extrabold uppercase tracking-[-0.01em] sm:tracking-[0.04em] align-middle">
                  <th className="bill-col-name sticky left-0 z-20 bg-[var(--kk-brand)] dark:bg-[#22305B] sm:min-w-[128px] px-1 sm:px-3 py-1.5 sm:py-3 text-center border-r-2 border-white/25 whitespace-nowrap shadow-[2px_0_6px_-2px_rgba(0,0,0,0.28)]">
                    NAME
                  </th>
                  <th className="bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/15 whitespace-nowrap">MOR</th>
                  <th className="bill-col-day px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r border-white/15 whitespace-nowrap">DAY</th>
                  <th className="bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center border-r-2 border-white/25 whitespace-nowrap">EVE</th>
                  <th className="bill-col-sold px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-sky-200 border-r border-white/15 whitespace-nowrap">SOLD</th>
                  <th className="bill-col-bill px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-white border-r border-white/15 whitespace-nowrap">BILL</th>
                  <th className="bill-col-fresh px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center text-emerald-200 border-r border-white/15 whitespace-nowrap">FRESH</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">1PM ₹</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">6PM ₹</th>
                  <th className="min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">8PM ₹</th>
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
                        className={`bill-col-name sticky left-0 z-10 sm:min-w-[128px] px-[2px] sm:px-3 py-1.5 sm:py-3 text-center border-r-2 border-slate-300/90 dark:border-slate-500/60 font-sans font-extrabold sm:text-[14.5px] tracking-[-0.02em] sm:tracking-normal text-slate-900 dark:text-slate-100 whitespace-nowrap shadow-[2px_0_6px_-2px_rgba(15,23,42,0.08)] dark:shadow-[2px_0_8px_-2px_rgba(2,6,23,0.45)] ${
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
                      <td className={`bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] bg-orange-50/45 dark:bg-[#FF9933]/[0.07] border-r border-slate-300/80 dark:border-slate-600/65 whitespace-nowrap ${row.mor > 0 ? 'text-[#D96000] dark:text-[#FF9933]' : 'text-slate-400 dark:text-slate-500'}`}>{formatINR(row.mor)}</td>
                      <td className={`bill-col-day px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] bg-slate-100/50 dark:bg-white/[0.04] border-r border-slate-300/80 dark:border-slate-600/65 whitespace-nowrap ${row.day > 0 ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-slate-500'}`}>{formatINR(row.day)}</td>
                      <td className={`bill-col-sess px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] bg-green-50/45 dark:bg-[#138808]/[0.14] border-r-2 border-slate-300/90 dark:border-slate-500/60 whitespace-nowrap ${row.eve > 0 ? 'text-[#138808] dark:text-[#2BD954]' : 'text-slate-400 dark:text-slate-500'}`}>{formatINR(row.eve)}</td>
                      <td className={`bill-col-sold px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] bg-indigo-50/45 dark:bg-sky-500/12 border-r border-slate-300/80 dark:border-slate-600/65 whitespace-nowrap ${row.sold > 0 ? 'text-[var(--kk-brand)] dark:text-sky-300' : 'text-slate-400 dark:text-slate-500'}`}>
                        {formatINR(row.sold)}
                      </td>
                      <td className="bill-col-bill px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] text-slate-900 dark:text-white border-r border-slate-300/80 dark:border-slate-600/65 whitespace-nowrap">{formatINR(row.bill)}</td>
                      <td
                        className={`bill-col-fresh px-[1px] sm:px-2.5 py-1.5 sm:py-3 text-center font-extrabold sm:text-[14.5px] border-r border-slate-300/80 dark:border-slate-600/65 whitespace-nowrap ${
                          row.fresh > 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : row.fresh < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {formatINR(row.fresh)}
                      </td>
                      <td className={`min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center text-[13px] sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap ${row.amt1pm > 0 ? 'font-extrabold text-emerald-700 dark:text-emerald-300' : 'font-bold text-slate-600 dark:text-slate-300'}`}>
                        {formatINR(row.amt1pm)}
                      </td>
                      <td className={`min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center text-[13px] sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap ${row.amt6pm > 0 ? 'font-extrabold text-emerald-700 dark:text-emerald-300' : 'font-bold text-slate-600 dark:text-slate-300'}`}>
                        {formatINR(row.amt6pm)}
                      </td>
                      <td className={`min-w-[68px] px-2.5 py-1.5 sm:py-3 text-center text-[13px] sm:text-[14.5px] border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap ${row.amt8pm > 0 ? 'font-extrabold text-emerald-700 dark:text-emerald-300' : 'font-bold text-slate-600 dark:text-slate-300'}`}>
                        {formatINR(row.amt8pm)}
                      </td>
                      <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] py-0.5 px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45">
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
                      <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] py-0.5 px-1 sm:p-1.5 border-r border-slate-200/70 dark:border-slate-700/45">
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
                      <td
                        className={`min-w-[88px] px-2.5 sm:px-3 py-1.5 sm:py-3 text-center text-[14px] sm:text-[15.5px] font-extrabold bg-indigo-50/40 dark:bg-indigo-500/14 border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap ${
                          row.total > 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : row.total < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {formatINR(row.total)}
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
                  <tr className="h-[36px] sm:h-auto kk-table-head text-white text-[11.5px] sm:text-[14.5px] tracking-[-0.025em] sm:tracking-normal font-extrabold font-sans tabular-nums align-middle">
                    <td className="bill-col-name sticky left-0 z-10 bg-[var(--kk-brand)] dark:bg-[#22305B] sm:min-w-[128px] px-1 sm:px-3 py-2 sm:py-3 text-center font-sans sm:text-[13.5px] font-extrabold uppercase tracking-[-0.02em] sm:tracking-wide border-r-2 border-white/25 whitespace-nowrap shadow-[2px_0_6px_-2px_rgba(0,0,0,0.28)]">
                      <span className="block truncate sm:overflow-visible">TOTAL ({visibleBills.length})</span>
                    </td>
                    <td className="bill-col-sess px-[1px] sm:px-2.5 py-2 sm:py-3 text-center text-[#FF9933] sm:text-[14.5px] border-r border-white/15 whitespace-nowrap">{formatINR(totals.mor)}</td>
                    <td className="bill-col-day px-[1px] sm:px-2.5 py-2 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/15 whitespace-nowrap">{formatINR(totals.day)}</td>
                    <td className="bill-col-sess px-[1px] sm:px-2.5 py-2 sm:py-3 text-center text-[#2BD954] sm:text-[14.5px] border-r-2 border-white/25 whitespace-nowrap">{formatINR(totals.eve)}</td>
                    <td className="bill-col-sold px-[1px] sm:px-2.5 py-2 sm:py-3 text-center text-sky-300 sm:text-[14.5px] border-r border-white/15 whitespace-nowrap">{formatINR(totals.sold)}</td>
                    <td className="bill-col-bill px-[1px] sm:px-2.5 py-2 sm:py-3 text-center text-white sm:text-[14.5px] border-r border-white/15 whitespace-nowrap">{formatINR(totals.bill)}</td>
                    <td
                      className={`bill-col-fresh px-[1px] sm:px-2.5 py-2 sm:py-3 text-center sm:text-[14.5px] border-r border-white/15 whitespace-nowrap ${
                        totals.fresh > 0
                          ? 'text-emerald-300'
                          : totals.fresh < 0
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      {formatINR(totals.fresh)}
                    </td>
                    <td className="min-w-[68px] px-2.5 py-2 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt1pm)}</td>
                    <td className="min-w-[68px] px-2.5 py-2 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt6pm)}</td>
                    <td className="min-w-[68px] px-2.5 py-2 sm:py-3 text-center text-[13px] sm:text-[14.5px] text-emerald-300 border-r border-white/10 whitespace-nowrap">{formatINR(totals.amt8pm)}</td>
                    <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-2 sm:py-3 text-center text-[12.5px] sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.joma)}</td>
                    <td className="w-[94px] min-w-[94px] max-w-[94px] sm:w-[104px] sm:min-w-[104px] sm:max-w-[104px] px-1.5 sm:px-2.5 py-2 sm:py-3 text-center text-[12.5px] sm:text-[14.5px] border-r border-white/10 whitespace-nowrap">{formatINR(totals.due)}</td>
                    <td
                      className={`min-w-[88px] px-2.5 sm:px-3 py-2 sm:py-3 text-center text-[14px] sm:text-[15.5px] border-r border-white/10 whitespace-nowrap ${
                        totals.total > 0
                          ? 'text-emerald-300'
                          : totals.total < 0
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      ₹{formatINR(totals.total)}
                    </td>
                    {showRateMobile && (
                      <>
                        <td className="px-2 sm:px-2.5 py-2 sm:py-3 text-center font-sans border-r border-white/10 whitespace-nowrap">MOBILE</td>
                        <td className="px-2 sm:px-2.5 py-2 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">{formatINR(totals.rate)}</td>
                      </>
                    )}
                    <td className="px-1 sm:px-2 py-1 sm:py-1.5 text-center font-sans whitespace-nowrap align-middle">
                      <motion.div
                        animate={{
                          boxShadow: [
                            'inset 0 0 12px rgba(245,158,11,0.18), 0 2px 10px rgba(0,0,0,0.4)',
                            'inset 0 0 18px rgba(251,191,36,0.34), 0 2px 14px rgba(245,158,11,0.28)',
                            'inset 0 0 12px rgba(245,158,11,0.18), 0 2px 10px rgba(0,0,0,0.4)',
                          ],
                        }}
                        transition={{ duration: 3, repeat: Infinity, ease: 'easeInOut' }}
                        className="relative inline-flex items-center justify-center gap-1.5 sm:gap-2.5 w-full max-w-[270px] sm:max-w-[320px] rounded-xl border border-amber-400/60 bg-gradient-to-r from-[#091224] via-[#1E1324] to-[#091224] px-2.5 sm:px-4 py-1 sm:py-1.5 overflow-hidden"
                      >
                        {/* Sweeping Golden Shimmer Beam */}
                        <motion.span
                          aria-hidden="true"
                          animate={{ x: ['-140%', '260%'] }}
                          transition={{ duration: 3.6, repeat: Infinity, repeatDelay: 1.2, ease: 'easeInOut' }}
                          className="pointer-events-none absolute inset-y-0 left-0 w-1/2 -skew-x-12 bg-gradient-to-r from-transparent via-amber-200/18 to-transparent"
                        />

                        {/* Inner ornate gold hairline frame */}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-[2.5px] rounded-[9px] border border-amber-300/25"
                        />

                        {/* Left Rotating Mandala Corner Accent */}
                        <motion.svg
                          aria-hidden="true"
                          viewBox="0 0 36 36"
                          animate={{ rotate: [0, 360] }}
                          transition={{ duration: 24, repeat: Infinity, ease: 'linear' }}
                          className="pointer-events-none absolute -left-2 top-1/2 -translate-y-1/2 w-8 h-8 text-amber-300/25"
                          fill="none"
                        >
                          <circle cx="18" cy="18" r="14" stroke="currentColor" strokeWidth="0.9" strokeDasharray="2 2" />
                          <circle cx="18" cy="18" r="9" stroke="currentColor" strokeWidth="0.9" />
                          <circle cx="18" cy="18" r="4" stroke="currentColor" strokeWidth="0.8" />
                        </motion.svg>

                        {/* Right Rotating Mandala Corner Accent */}
                        <motion.svg
                          aria-hidden="true"
                          viewBox="0 0 36 36"
                          animate={{ rotate: [360, 0] }}
                          transition={{ duration: 24, repeat: Infinity, ease: 'linear' }}
                          className="pointer-events-none absolute -right-2 top-1/2 -translate-y-1/2 w-8 h-8 text-amber-300/25"
                          fill="none"
                        >
                          <circle cx="18" cy="18" r="14" stroke="currentColor" strokeWidth="0.9" strokeDasharray="2 2" />
                          <circle cx="18" cy="18" r="9" stroke="currentColor" strokeWidth="0.9" />
                          <circle cx="18" cy="18" r="4" stroke="currentColor" strokeWidth="0.8" />
                        </motion.svg>

                        {/* Twinkling Floating Golden Sparkles */}
                        <motion.span
                          aria-hidden="true"
                          animate={{ opacity: [0.25, 1, 0.25], scale: [0.7, 1.35, 0.7], y: [0, -2, 0] }}
                          transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
                          className="pointer-events-none absolute left-[24%] top-[3px] text-[8.5px] leading-none text-amber-200"
                        >
                          ✦
                        </motion.span>
                        <motion.span
                          aria-hidden="true"
                          animate={{ opacity: [1, 0.25, 1], scale: [1.3, 0.7, 1.3], y: [-1, 1, -1] }}
                          transition={{ duration: 2.3, repeat: Infinity, ease: 'easeInOut' }}
                          className="pointer-events-none absolute right-[24%] top-[3px] text-[8.5px] leading-none text-amber-200"
                        >
                          ✦
                        </motion.span>
                        <motion.span
                          aria-hidden="true"
                          animate={{ opacity: [0.2, 0.95, 0.2], scale: [0.8, 1.25, 0.8] }}
                          transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut', delay: 0.4 }}
                          className="pointer-events-none absolute left-[34%] bottom-[2px] text-[7.5px] leading-none text-amber-300/90"
                        >
                          ✦
                        </motion.span>
                        <motion.span
                          aria-hidden="true"
                          animate={{ opacity: [0.95, 0.2, 0.95], scale: [1.25, 0.8, 1.25] }}
                          transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut', delay: 0.4 }}
                          className="pointer-events-none absolute right-[34%] bottom-[2px] text-[7.5px] leading-none text-amber-300/90"
                        >
                          ✦
                        </motion.span>

                        {/* Left Lit Clay Diya with HTML-accelerated Flickering Flame */}
                        <span aria-hidden="true" className="relative inline-flex items-end justify-center w-6 h-7 sm:w-7 sm:h-7 shrink-0">
                          <motion.span
                            animate={{ opacity: [0.4, 0.95, 0.45], scale: [0.85, 1.3, 0.9] }}
                            transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
                            className="absolute top-0 w-5 h-5 rounded-full bg-amber-400/55 blur-[5px]"
                          />
                          <motion.span
                            animate={{
                              scaleY: [0.9, 1.24, 0.95, 1.16, 0.9],
                              scaleX: [1.05, 0.9, 1.04, 0.94, 1.05],
                              rotate: [-5, 5, -3, 4, -5],
                              y: [0, -1, 0.5, -0.5, 0],
                            }}
                            transition={{ duration: 1.35, repeat: Infinity, ease: 'easeInOut' }}
                            className="absolute top-[1px] w-3 h-4 origin-bottom"
                          >
                            <svg viewBox="0 0 16 22" className="w-full h-full overflow-visible">
                              <path d="M8 1 C13 8, 13.5 15.5, 8 20.5 C2.5 15.5, 3 8, 8 1 Z" fill="#F97316" />
                              <path d="M8 5 C11.5 10, 11.8 15.5, 8 19 C4.2 15.5, 4.5 10, 8 5 Z" fill="#FACC15" />
                              <path d="M8 9.5 C9.8 12.8, 9.8 16, 8 18 C6.2 16, 6.2 12.8, 8 9.5 Z" fill="#FEF9C3" />
                            </svg>
                          </motion.span>
                          <svg viewBox="0 0 36 18" className="relative w-full h-3.5 overflow-visible">
                            <defs>
                              <linearGradient id="diyaBowlLeft" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#D97706" />
                                <stop offset="55%" stopColor="#92400E" />
                                <stop offset="100%" stopColor="#451A03" />
                              </linearGradient>
                            </defs>
                            <ellipse cx="18" cy="3.5" rx="11.5" ry="2.6" fill="#F59E0B" opacity="0.5" />
                            <path
                              d="M5 3.5 C7 12, 12 15, 18 15 C24 15, 29 12, 31 3.5 Q18 7.3 5 3.5 Z"
                              fill="url(#diyaBowlLeft)"
                              stroke="#FBBF24"
                              strokeWidth="0.9"
                            />
                            <path
                              d="M9.5 7 Q18 10 26.5 7"
                              fill="none"
                              stroke="#FCD34D"
                              strokeWidth="0.8"
                              strokeDasharray="1.5 2"
                              opacity="0.8"
                            />
                          </svg>
                        </span>

                        {/* Left Crimson Hibiscus */}
                        <motion.span
                          aria-hidden="true"
                          animate={{ rotate: [8, -10, 8], scale: [0.96, 1.14, 0.96], y: [0, -1, 0] }}
                          transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
                          className="inline-flex items-center justify-center w-4 h-4 sm:w-5 sm:h-5 shrink-0"
                        >
                          <svg viewBox="0 0 36 36" className="w-full h-full drop-shadow-[0_1px_5px_rgba(220,38,38,0.65)]">
                            <g transform="translate(18,18)">
                              {[0, 72, 144, 216, 288].map((deg) => (
                                <path
                                  key={deg}
                                  transform={`rotate(${deg})`}
                                  d="M0 0 C-5 -6, -8.5 -13, 0 -15.5 C8.5 -13, 5 -6, 0 0 Z"
                                  fill="#DC2626"
                                  stroke="#7F1D1D"
                                  strokeWidth="0.6"
                                />
                              ))}
                              <circle cx="0" cy="0" r="3" fill="#7F1D1D" />
                              <line x1="0" y1="0" x2="4" y2="-6" stroke="#FDE047" strokeWidth="1.2" strokeLinecap="round" />
                              <circle cx="4.3" cy="-6.4" r="1.2" fill="#FACC15" />
                              <circle cx="2" cy="-5" r="0.9" fill="#FDE047" />
                            </g>
                          </svg>
                        </motion.span>

                        {/* Center Glowing Shimmering Golden Title */}
                        <motion.span
                          animate={{
                            backgroundPosition: ['0% 50%', '200% 50%'],
                            scale: [1, 1.045, 1],
                            filter: [
                              'drop-shadow(0 0 4px rgba(245,158,11,0.45))',
                              'drop-shadow(0 0 12px rgba(251,191,36,0.95))',
                              'drop-shadow(0 0 4px rgba(245,158,11,0.45))',
                            ],
                          }}
                          transition={{
                            backgroundPosition: { duration: 2.8, repeat: Infinity, ease: 'linear' },
                            scale: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' },
                            filter: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' },
                          }}
                          className="relative z-10 bg-gradient-to-r from-amber-200 via-yellow-100 via-amber-400 to-amber-200 bg-[length:200%_auto] bg-clip-text text-transparent font-black text-[17px] sm:text-[22px] leading-none tracking-wide py-0.5"
                        >
                          জয় মা তারা
                        </motion.span>

                        {/* Right Crimson Hibiscus */}
                        <motion.span
                          aria-hidden="true"
                          animate={{ rotate: [-8, 10, -8], scale: [0.96, 1.14, 0.96], y: [0, -1, 0] }}
                          transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut', delay: 0.3 }}
                          className="inline-flex items-center justify-center w-4 h-4 sm:w-5 sm:h-5 shrink-0"
                        >
                          <svg viewBox="0 0 36 36" className="w-full h-full drop-shadow-[0_1px_5px_rgba(220,38,38,0.65)]">
                            <g transform="translate(18,18) scale(-1,1)">
                              {[0, 72, 144, 216, 288].map((deg) => (
                                <path
                                  key={deg}
                                  transform={`rotate(${deg})`}
                                  d="M0 0 C-5 -6, -8.5 -13, 0 -15.5 C8.5 -13, 5 -6, 0 0 Z"
                                  fill="#DC2626"
                                  stroke="#7F1D1D"
                                  strokeWidth="0.6"
                                />
                              ))}
                              <circle cx="0" cy="0" r="3" fill="#7F1D1D" />
                              <line x1="0" y1="0" x2="4" y2="-6" stroke="#FDE047" strokeWidth="1.2" strokeLinecap="round" />
                              <circle cx="4.3" cy="-6.4" r="1.2" fill="#FACC15" />
                              <circle cx="2" cy="-5" r="0.9" fill="#FDE047" />
                            </g>
                          </svg>
                        </motion.span>

                        {/* Right Lit Clay Diya with HTML-accelerated Flickering Flame */}
                        <span aria-hidden="true" className="relative inline-flex items-end justify-center w-6 h-7 sm:w-7 sm:h-7 shrink-0">
                          <motion.span
                            animate={{ opacity: [0.45, 0.95, 0.4], scale: [0.9, 1.3, 0.85] }}
                            transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut', delay: 0.45 }}
                            className="absolute top-0 w-5 h-5 rounded-full bg-amber-400/55 blur-[5px]"
                          />
                          <motion.span
                            animate={{
                              scaleY: [0.9, 1.24, 0.95, 1.16, 0.9],
                              scaleX: [1.05, 0.9, 1.04, 0.94, 1.05],
                              rotate: [5, -5, 3, -4, 5],
                              y: [0, -1, 0.5, -0.5, 0],
                            }}
                            transition={{ duration: 1.35, repeat: Infinity, ease: 'easeInOut', delay: 0.35 }}
                            className="absolute top-[1px] w-3 h-4 origin-bottom"
                          >
                            <svg viewBox="0 0 16 22" className="w-full h-full overflow-visible">
                              <path d="M8 1 C13 8, 13.5 15.5, 8 20.5 C2.5 15.5, 3 8, 8 1 Z" fill="#F97316" />
                              <path d="M8 5 C11.5 10, 11.8 15.5, 8 19 C4.2 15.5, 4.5 10, 8 5 Z" fill="#FACC15" />
                              <path d="M8 9.5 C9.8 12.8, 9.8 16, 8 18 C6.2 16, 6.2 12.8, 8 9.5 Z" fill="#FEF9C3" />
                            </svg>
                          </motion.span>
                          <svg viewBox="0 0 36 18" className="relative w-full h-3.5 overflow-visible">
                            <defs>
                              <linearGradient id="diyaBowlRight" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#D97706" />
                                <stop offset="55%" stopColor="#92400E" />
                                <stop offset="100%" stopColor="#451A03" />
                              </linearGradient>
                            </defs>
                            <ellipse cx="18" cy="3.5" rx="11.5" ry="2.6" fill="#F59E0B" opacity="0.5" />
                            <path
                              d="M5 3.5 C7 12, 12 15, 18 15 C24 15, 29 12, 31 3.5 Q18 7.3 5 3.5 Z"
                              fill="url(#diyaBowlRight)"
                              stroke="#FBBF24"
                              strokeWidth="0.9"
                            />
                            <path
                              d="M9.5 7 Q18 10 26.5 7"
                              fill="none"
                              stroke="#FCD34D"
                              strokeWidth="0.8"
                              strokeDasharray="1.5 2"
                              opacity="0.8"
                            />
                          </svg>
                        </span>
                      </motion.div>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      ) : null}

      {/* BIG ANIMATED KALA JADU CREST BELOW BILL */}
      {viewMode !== 'limit' && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="relative rounded-2xl overflow-hidden border border-purple-400/35 bg-gradient-to-b from-slate-950 via-[#150c2b] to-slate-950 py-5 sm:py-6 px-3 flex items-center justify-center shadow-[0_12px_34px_rgba(88,28,135,0.34)] select-none"
        >
          {/* Sweeping mystic shimmer */}
          <motion.span
            aria-hidden="true"
            animate={{ x: ['-130%', '230%'] }}
            transition={{ duration: 4.4, repeat: Infinity, repeatDelay: 1.6, ease: 'easeInOut' }}
            className="pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-purple-400/15 to-transparent skew-x-[-20deg]"
          />

          {/* Pulsing cosmic nebula glow behind seal */}
          <motion.span
            aria-hidden="true"
            animate={{ scale: [0.92, 1.14, 0.92], opacity: [0.45, 0.88, 0.45] }}
            transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}
            className="pointer-events-none absolute w-72 h-72 sm:w-80 sm:h-80 rounded-full bg-radial from-purple-500/40 via-amber-400/14 to-transparent blur-2xl"
          />

          {/* Twinkling mystic sparkles in corners */}
          <motion.span
            aria-hidden="true"
            animate={{ opacity: [0.25, 1, 0.25], scale: [0.7, 1.25, 0.7] }}
            transition={{ duration: 2.1, repeat: Infinity, ease: 'easeInOut' }}
            className="pointer-events-none absolute left-[10%] top-5 text-purple-300 text-xs"
          >
            ✦
          </motion.span>
          <motion.span
            aria-hidden="true"
            animate={{ opacity: [0.2, 0.95, 0.2], scale: [0.75, 1.2, 0.75] }}
            transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut', delay: 0.8 }}
            className="pointer-events-none absolute right-[10%] top-5 text-amber-300 text-xs"
          >
            ✦
          </motion.span>
          <motion.span
            aria-hidden="true"
            animate={{ opacity: [0.2, 0.9, 0.2], scale: [0.7, 1.15, 0.7] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut', delay: 1.3 }}
            className="pointer-events-none absolute left-[12%] bottom-5 text-cyan-300 text-[11px]"
          >
            ✦
          </motion.span>
          <motion.span
            aria-hidden="true"
            animate={{ opacity: [0.25, 0.95, 0.25], scale: [0.75, 1.2, 0.75] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut', delay: 0.4 }}
            className="pointer-events-none absolute right-[12%] bottom-5 text-purple-300 text-[11px]"
          >
            ✦
          </motion.span>

          {/* Large Circular Arcane Seal containing Round Text + Big Kala Jadu Crest */}
          <div className="relative inline-flex items-center justify-center w-[292px] h-[292px] sm:w-[336px] sm:h-[336px]">
            {/* Outer continuously spinning purple & gold dashed rune rings */}
            <motion.svg
              aria-hidden="true"
              viewBox="0 0 300 300"
              animate={{ rotate: 360 }}
              transition={{ duration: 26, repeat: Infinity, ease: 'linear' }}
              className="pointer-events-none absolute inset-0 w-full h-full opacity-70"
            >
              <circle
                cx="150"
                cy="150"
                r="146"
                fill="none"
                stroke="#C084FC"
                strokeWidth="1.3"
                strokeDasharray="7 8"
              />
              <circle
                cx="150"
                cy="150"
                r="140"
                fill="none"
                stroke="#FBBF24"
                strokeWidth="0.9"
                strokeDasharray="2 10"
              />
            </motion.svg>

            {/* Continuously Rotating Circular Text Ring: 1ST PRIZE · 2ND PRIZE · 3RD PRIZE */}
            <motion.div
              animate={{
                rotate: [0, 360],
                filter: [
                  'drop-shadow(0 0 5px rgba(192,132,252,0.55))',
                  'drop-shadow(0 0 12px rgba(251,191,36,0.88))',
                  'drop-shadow(0 0 5px rgba(192,132,252,0.55))',
                ],
              }}
              transition={{
                rotate: { duration: 20, repeat: Infinity, ease: 'linear' },
                filter: { duration: 2.8, repeat: Infinity, ease: 'easeInOut' },
              }}
              className="pointer-events-none absolute inset-0 w-full h-full z-20"
            >
              <svg viewBox="0 0 300 300" className="w-full h-full overflow-visible">
                <defs>
                  <path
                    id="kalaJaduTopPrizeArc"
                    d="M 25.5,150 A 124.5,124.5 0 1,1 274.5,150"
                  />
                  <path
                    id="kalaJaduBottomPrizeArc"
                    d="M 274.5,150 A 124.5,124.5 0 1,1 25.5,150"
                  />
                  <linearGradient id="kalaJaduPrizeTextGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#FDE68A" />
                    <stop offset="32%" stopColor="#FBBF24" />
                    <stop offset="50%" stopColor="#67E8F9" />
                    <stop offset="70%" stopColor="#E9D5FF" />
                    <stop offset="100%" stopColor="#FDE68A" />
                  </linearGradient>
                </defs>
                <circle
                  cx="150"
                  cy="150"
                  r="138"
                  fill="none"
                  stroke="#A855F7"
                  strokeOpacity="0.38"
                  strokeWidth="1"
                />
                <circle
                  cx="150"
                  cy="150"
                  r="111"
                  fill="none"
                  stroke="#F59E0B"
                  strokeOpacity="0.34"
                  strokeWidth="1"
                />
                <text
                  fill="url(#kalaJaduPrizeTextGrad)"
                  fontSize="12"
                  fontWeight="800"
                  letterSpacing="1.6"
                >
                  <textPath href="#kalaJaduTopPrizeArc" startOffset="50%" textAnchor="middle">
                    ✦ 1ST PRIZE · 2ND PRIZE · 3RD PRIZE ✦
                  </textPath>
                </text>
                <text
                  fill="url(#kalaJaduPrizeTextGrad)"
                  fontSize="12"
                  fontWeight="800"
                  letterSpacing="1.6"
                >
                  <textPath href="#kalaJaduBottomPrizeArc" startOffset="50%" textAnchor="middle">
                    ✦ 1ST PRIZE · 2ND PRIZE · 3RD PRIZE ✦
                  </textPath>
                </text>
              </svg>
            </motion.div>

            {/* Inner counter-rotating cyan arcane ring inside text track */}
            <motion.svg
              aria-hidden="true"
              viewBox="0 0 300 300"
              animate={{ rotate: -360 }}
              transition={{ duration: 18, repeat: Infinity, ease: 'linear' }}
              className="pointer-events-none absolute inset-0 w-full h-full opacity-55"
            >
              <circle
                cx="150"
                cy="150"
                r="106"
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.1"
                strokeDasharray="20 18 4 14"
              />
            </motion.svg>

            {/* Levitating Big Kala Jadu Crest + কারোর হবে না ribbon right below BLACK MAGIC */}
            <motion.div
              animate={{
                y: [0, -5, 0],
                scale: [1, 1.045, 1],
                filter: [
                  'drop-shadow(0 0 14px rgba(168,85,247,0.7)) drop-shadow(0 0 6px rgba(251,191,36,0.45))',
                  'drop-shadow(0 0 26px rgba(192,132,252,0.98)) drop-shadow(0 0 14px rgba(251,191,36,0.8))',
                  'drop-shadow(0 0 14px rgba(168,85,247,0.7)) drop-shadow(0 0 6px rgba(251,191,36,0.45))',
                ],
              }}
              transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
              className="relative z-10 w-[198px] h-[198px] sm:w-[232px] sm:h-[232px] flex items-center justify-center"
            >
              <img
                src={kalaJaduLogo}
                alt="Kala Jadu Black Magic"
                decoding="async"
                className="w-full h-full object-contain -translate-y-2"
              />
              <motion.div
                animate={{
                  scale: [1, 1.05, 1],
                  boxShadow: [
                    '0 2px 8px rgba(0,0,0,0.9), 0 0 8px rgba(168,85,247,0.5)',
                    '0 2px 10px rgba(0,0,0,0.95), 0 0 15px rgba(251,191,36,0.85)',
                    '0 2px 8px rgba(0,0,0,0.9), 0 0 8px rgba(168,85,247,0.5)',
                  ],
                }}
                transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
                className="absolute bottom-[1.5%] sm:bottom-[2%] left-1/2 -translate-x-1/2 px-3 py-[3px] rounded-md bg-gradient-to-r from-[#140826]/95 via-[#2a1149]/95 to-[#140826]/95 border border-amber-400/75 whitespace-nowrap"
              >
                <motion.span
                  animate={{ backgroundPosition: ['0% 50%', '200% 50%'] }}
                  transition={{ duration: 2.8, repeat: Infinity, ease: 'linear' }}
                  className="block bg-gradient-to-r from-amber-200 via-yellow-100 via-amber-400 to-amber-200 bg-[length:200%_auto] bg-clip-text text-transparent font-black text-[11.5px] sm:text-[13px] leading-none tracking-wide"
                >
                  কারোর হবে না
                </motion.span>
              </motion.div>
            </motion.div>
          </div>
        </motion.div>
      )}

      {/* SEPARATE OVER-LIMIT (limit output > 10, e.g. M15, M20=61070) SECTION — Shown ONLY in Limit >10 tab */}
      {sessionComputations && viewMode === 'limit' && (
        <section
          aria-label={`Limit output above ${BILL_EXCESS_LIMIT_CUTOFF}`}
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
                    Limit &gt;{BILL_EXCESS_LIMIT_CUTOFF} (Above {BILL_EXCESS_LIMIT_CUTOFF} Limit)
                  </h2>
                  {overLimitSummary.grandTotal > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-white text-rose-700 text-[11px] font-mono-tabular font-extrabold">
                      Total {formatINR(overLimitSummary.grandTotal)}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-rose-100 font-medium">
                  {overLimitSummary.grandTotal > 0
                    ? `${overLimitSummary.totalNumbers} number${overLimitSummary.totalNumbers === 1 ? '' : 's'} with limit >${BILL_EXCESS_LIMIT_CUTOFF} (e.g. M15, M20+) across ${overLimitSummary.activeSessions.map((s) => s.sessionId).join(' · ')}`
                    : `No numbers have limit output above ${BILL_EXCESS_LIMIT_CUTOFF} (M10 / D10 / E10 and below stay in sheet)`}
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
                          ? `No limit above ${BILL_EXCESS_LIMIT_CUTOFF} right now`
                          : `${limitSessionFilter} me ${BILL_EXCESS_LIMIT_CUTOFF} limit ke upar koi number nahi hai`}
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
                            onClick={() => handleCopyLimitText(copyKey, sess.waMessage)}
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
                                <span>Copy</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.tap();
                              onPreviewMessage(
                                `${sess.sessionId} Limit >${BILL_EXCESS_LIMIT_CUTOFF}`,
                                `Total ${formatINR(sess.overLimitTotal)} (above ${BILL_EXCESS_LIMIT_CUTOFF} limit output)`,
                                sess.waMessage,
                                sess.waUrl
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer transition-colors"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Preview</span>
                          </button>

                          {sess.waUrl && (
                            <a
                              href={sess.waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => AppSounds.success()}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors"
                            >
                              <Send className="w-3 h-3" />
                              <span>Send limit</span>
                            </a>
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
                                      /{limitThreshold}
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
                                {sess.waUrl && (
                                  <a
                                    href={sess.waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => AppSounds.success()}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>Send limit</span>
                                  </a>
                                )}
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
                      Total: ₹{formatINR(deleteConfirm.seller.total)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 font-mono-tabular">
                    <span>Sold: {formatINR(deleteConfirm.seller.sold)}</span>
                    <span>·</span>
                    <span>Bill: ₹{formatINR(deleteConfirm.seller.bill)}</span>
                    <span>·</span>
                    <span>Due: ₹{formatINR(deleteConfirm.seller.due)}</span>
                  </div>
                </div>

                {deleteConfirm.step === 1 ? (
                  <p className="text-xs sm:text-sm font-medium text-slate-700 leading-relaxed">
                    Are you sure you want to delete <strong className="text-slate-950">{deleteConfirm.seller.name}</strong> from Seller Bill? A second confirmation will follow before removing.
                  </p>
                ) : (
                  <p className="text-xs sm:text-sm font-semibold text-red-800 leading-relaxed">
                    Final confirmation: Deleting <strong className="text-red-950">{deleteConfirm.seller.name}</strong> will permanently remove their Due (₹{formatINR(deleteConfirm.seller.due)}) and Seller Bill card from this sheet.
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
