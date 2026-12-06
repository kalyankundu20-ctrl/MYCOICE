import {
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  Phone,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  Trash2,
  UserMinus,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import {
  formatDateDDMMYYYY,
  formatINR,
  isMyChoiceName,
  normalizePhone,
  round2,
} from '../engine/calculations';
import { DaySnapshot } from '../types/ledger';
import { AppSounds } from '../utils/sound';
import { NameFilterPopover } from './NameFilterPopover';

interface ArchiveViewProps {
  billingDate: string;
  onChangeBillingDate?: (newDate: string) => void;
  snapshots: DaySnapshot[];
  recycleBin?: DaySnapshot[];
  onArchiveNow?: () => void;
  onRestoreSnapshot?: (snapshot: DaySnapshot) => void;
  onSyncSnapshotToParties?: (snapshot: DaySnapshot) => Promise<void> | void;
  onRemoveSnapshotFromParties?: (snapshot: DaySnapshot) => Promise<void> | void;
  onUpdateSnapshotDate: (snapshotId: string, newDate: string) => void;
  onDeleteSnapshot: (snapshotId: string) => void;
  onRecoverFromBin?: (snapshotId: string) => void;
  onPermanentDeleteFromBin?: (snapshotId: string) => void;
  onEmptyRecycleBin?: () => void;
  title?: string;
  subtitle?: string;
  archiveButtonLabel?: string;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  hideRestore?: boolean;
  hideLimitPrize?: boolean;
  readOnly?: boolean;
  partyOwnerName?: string;
  sellerMobileMap?: Record<string, string>;
}

export function ArchiveView({
  snapshots,
  recycleBin = [],
  onRestoreSnapshot,
  onSyncSnapshotToParties,
  onRemoveSnapshotFromParties,
  onUpdateSnapshotDate,
  onDeleteSnapshot,
  onRecoverFromBin,
  onPermanentDeleteFromBin,
  onEmptyRecycleBin,
  title,
  subtitle,
  secondaryActionLabel,
  onSecondaryAction,
  hideRestore = false,
  hideLimitPrize = false,
  readOnly = false,
  partyOwnerName,
  sellerMobileMap,
}: ArchiveViewProps) {
  const [viewMode, setViewMode] = useState<'records' | 'report'>('records');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedNames, setSelectedNames] = useState<Set<string> | null>(null);
  const [reportSelectedNames, setReportSelectedNames] = useState<Set<string> | null>(null);
  const [reportFromDate, setReportFromDate] = useState<string>('');
  const [reportToDate, setReportToDate] = useState<string>('');
  const [reportSortOrder, setReportSortOrder] = useState<'desc' | 'asc'>('desc');
  const [reportCopied, setReportCopied] = useState<boolean>(false);
  const [pendingDeleteSnap, setPendingDeleteSnap] = useState<DaySnapshot | null>(null);
  const [pendingRestoreSnap, setPendingRestoreSnap] = useState<DaySnapshot | null>(null);
  const [editingDateSnap, setEditingDateSnap] = useState<DaySnapshot | null>(null);
  const [editingDateValue, setEditingDateValue] = useState<string>('');
  const [recycleBinOpen, setRecycleBinOpen] = useState<boolean>(false);
  const [pendingPermDeleteSnap, setPendingPermDeleteSnap] = useState<DaySnapshot | null>(null);
  const [confirmEmptyBin, setConfirmEmptyBin] = useState<boolean>(false);
  const [syncingSnapId, setSyncingSnapId] = useState<string | null>(null);
  const [removingSnapId, setRemovingSnapId] = useState<string | null>(null);
  const [pendingRemoveFromIdsSnap, setPendingRemoveFromIdsSnap] = useState<DaySnapshot | null>(null);

  const resolvedMobileByUpperName = useMemo(() => {
    const map: Record<string, string> = {};
    // Fallback from archived snapshots first (oldest -> newest so newer wins)
    for (let i = snapshots.length - 1; i >= 0; i -= 1) {
      const snapSellers = snapshots[i]?.sellers || [];
      for (const s of snapSellers) {
        const up = String(s.name || '').trim().toUpperCase();
        const mob = String(s.mobile || '').trim();
        if (up && mob) map[up] = mob;
      }
    }
    // Live mobile numbers from Rate & Mob / Seller IDs take highest priority
    if (sellerMobileMap) {
      for (const [key, val] of Object.entries(sellerMobileMap)) {
        const up = key.trim().toUpperCase();
        const mob = String(val || '').trim();
        if (up && mob) map[up] = mob;
      }
    }
    return map;
  }, [snapshots, sellerMobileMap]);

  const allReportSellerOptions = useMemo(() => {
    const totalsByUpper = new Map<string, { label: string; latestTotal: number }>();
    for (const snap of snapshots) {
      const list = (snap.sellerSummaries || []).filter((s) => !isMyChoiceName(s.name));
      for (const s of list) {
        const up = s.name.trim().toUpperCase();
        if (!up) continue;
        if (!totalsByUpper.has(up)) {
          totalsByUpper.set(up, { label: s.name.trim(), latestTotal: s.total });
        }
      }
    }
    return Array.from(totalsByUpper.entries())
      .map(([key, info]) => ({
        key,
        label: info.label,
        meta: resolvedMobileByUpperName[key]
          ? `₹${formatINR(info.latestTotal)} · ${resolvedMobileByUpperName[key]}`
          : `₹${formatINR(info.latestTotal)}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [snapshots, resolvedMobileByUpperName]);

  const filteredSortedReportSnapshots = useMemo(() => {
    return [...snapshots]
      .filter((snap) => {
        if (reportFromDate && snap.date < reportFromDate) return false;
        if (reportToDate && snap.date > reportToDate) return false;
        return true;
      })
      .sort((a, b) => {
        const cmp = a.date.localeCompare(b.date) || a.savedAt.localeCompare(b.savedAt);
        return reportSortOrder === 'desc' ? -cmp : cmp;
      });
  }, [snapshots, reportFromDate, reportToDate, reportSortOrder]);

  const buildReportRowsForFilter = (
    snaps: DaySnapshot[],
    nameFilterSet: Set<string> | null
  ) => {
    return snaps.map((snap) => {
      const summaries = (snap.sellerSummaries || []).filter((s) => !isMyChoiceName(s.name));
      const matched = summaries.filter(
        (s) => nameFilterSet === null || nameFilterSet.has(s.name.trim().toUpperCase())
      );

      // Build per-seller time-wise prize lookup from snap.prizeList for backwards compatibility with older snapshots
      const prizeBySellerUpper = new Map<string, { p1: number; p6: number; p8: number }>();
      let allP1 = 0;
      let allP6 = 0;
      let allP8 = 0;
      for (const p of snap.prizeList || []) {
        if (isMyChoiceName(p.name)) continue;
        const up = String(p.name || '').trim().toUpperCase();
        const amt = Number(p.total) || 0;
        if (p.time === '1PM') allP1 += amt;
        else if (p.time === '6PM') allP6 += amt;
        else if (p.time === '8PM') allP8 += amt;
        if (!up) continue;
        let bucket = prizeBySellerUpper.get(up);
        if (!bucket) {
          bucket = { p1: 0, p6: 0, p8: 0 };
          prizeBySellerUpper.set(up, bucket);
        }
        if (p.time === '1PM') bucket.p1 += amt;
        else if (p.time === '6PM') bucket.p6 += amt;
        else if (p.time === '8PM') bucket.p8 += amt;
      }

      let mor = 0;
      let day = 0;
      let eve = 0;
      let sold = 0;
      let prize1pm = 0;
      let prize6pm = 0;
      let prize8pm = 0;
      let bill = 0;
      let prize = 0;
      let fresh = 0;
      let joma = 0;
      let due = 0;
      let total = 0;

      if (matched.length > 0) {
        for (const s of matched) {
          mor += s.mor || 0;
          day += s.day || 0;
          eve += s.eve || 0;
          sold += s.sold || 0;
          bill += s.bill || 0;
          prize += s.prizeTotal || 0;
          fresh += s.fresh || 0;
          joma += s.joma || 0;
          due += s.due || 0;
          total += s.total || 0;
          if (
            typeof s.amt1pm === 'number' ||
            typeof s.amt6pm === 'number' ||
            typeof s.amt8pm === 'number'
          ) {
            prize1pm += s.amt1pm || 0;
            prize6pm += s.amt6pm || 0;
            prize8pm += s.amt8pm || 0;
          } else {
            const b = prizeBySellerUpper.get(s.name.trim().toUpperCase());
            if (b) {
              prize1pm += b.p1;
              prize6pm += b.p6;
              prize8pm += b.p8;
            }
          }
        }
      } else if (nameFilterSet === null) {
        if (snap.adminAccountSummary) {
          const a = snap.adminAccountSummary;
          mor = a.mor || 0;
          day = a.day || 0;
          eve = a.eve || 0;
          sold = a.sold || 0;
          bill = a.bill || 0;
          prize = a.prizeTotal || 0;
          fresh = a.fresh || 0;
          joma = a.joma || 0;
          due = a.due || 0;
          total = a.total || 0;
          if (
            typeof a.amt1pm === 'number' ||
            typeof a.amt6pm === 'number' ||
            typeof a.amt8pm === 'number'
          ) {
            prize1pm = a.amt1pm || 0;
            prize6pm = a.amt6pm || 0;
            prize8pm = a.amt8pm || 0;
          } else {
            const b = prizeBySellerUpper.get(a.name.trim().toUpperCase());
            if (b) {
              prize1pm = b.p1;
              prize6pm = b.p6;
              prize8pm = b.p8;
            } else {
              prize1pm = allP1;
              prize6pm = allP6;
              prize8pm = allP8;
            }
          }
        } else if (summaries.length === 0) {
          sold = snap.totalSold || 0;
          bill = snap.totalBill || 0;
          prize = snap.totalPrize || 0;
          fresh = round2(bill - prize);
          total = snap.totalNetPayable || 0;
          prize1pm = allP1;
          prize6pm = allP6;
          prize8pm = allP8;
        }
      }

      let weekday = '';
      const parts = snap.date.split('-').map(Number);
      if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
        const dt = new Date(parts[0], parts[1] - 1, parts[2]);
        if (!Number.isNaN(dt.getTime())) {
          weekday = dt.toLocaleDateString('en-IN', { weekday: 'short' });
        }
      }

      return {
        snap,
        dateFormatted: formatDateDDMMYYYY(snap.date),
        weekday,
        sellerCount: matched.length,
        mor: round2(mor),
        day: round2(day),
        eve: round2(eve),
        sold: round2(sold),
        prize1pm: round2(prize1pm),
        prize6pm: round2(prize6pm),
        prize8pm: round2(prize8pm),
        bill: round2(bill),
        prize: round2(prize),
        fresh: round2(fresh),
        joma: round2(joma),
        due: round2(due),
        total: round2(total),
        limitTotal: round2(snap.limitGrandTotal || 0),
      };
    });
  };

  const computeTotalsForReportRows = (
    rows: ReturnType<typeof buildReportRowsForFilter>,
    sortOrder: 'desc' | 'asc'
  ) => {
    const latestRow =
      rows.length === 0
        ? null
        : sortOrder === 'desc'
          ? rows[0]
          : rows[rows.length - 1];
    const sums = rows.reduce(
      (acc, r) => ({
        mor: round2(acc.mor + r.mor),
        day: round2(acc.day + r.day),
        eve: round2(acc.eve + r.eve),
        sold: round2(acc.sold + r.sold),
        prize1pm: round2(acc.prize1pm + r.prize1pm),
        prize6pm: round2(acc.prize6pm + r.prize6pm),
        prize8pm: round2(acc.prize8pm + r.prize8pm),
        bill: round2(acc.bill + r.bill),
        prize: round2(acc.prize + r.prize),
        fresh: round2(acc.fresh + r.fresh),
        joma: round2(acc.joma + r.joma),
        due: round2(acc.due + r.due),
        limitTotal: round2(acc.limitTotal + r.limitTotal),
      }),
      {
        mor: 0,
        day: 0,
        eve: 0,
        sold: 0,
        prize1pm: 0,
        prize6pm: 0,
        prize8pm: 0,
        bill: 0,
        prize: 0,
        fresh: 0,
        joma: 0,
        due: 0,
        limitTotal: 0,
      }
    );
    return {
      ...sums,
      latestDue: round2(latestRow?.due || 0),
      latestJoma: round2(latestRow?.joma || 0),
      latestNet: round2(latestRow?.total || 0),
    };
  };

  const formatReportMessageText = (
    rows: ReturnType<typeof buildReportRowsForFilter>,
    totals: ReturnType<typeof computeTotalsForReportRows>,
    accountLabel: string
  ) => {
    if (rows.length === 0) return '';
    const lines: string[] = [
      `*DATE-WISE ARCHIVE REPORT*`,
      `Seller: ${accountLabel}`,
      `Total Dates: ${rows.length} ${rows.length === 1 ? 'Day' : 'Days'}`,
      `----------------------------`,
    ];
    for (const r of rows) {
      lines.push(
        `*${r.dateFormatted}* (${r.weekday || '-'})\n` +
          `Sold: 1PM ${formatINR(r.mor)} | 6PM ${formatINR(r.day)} | 8PM ${formatINR(r.eve)} = *${formatINR(r.sold)}*\n` +
          `Bill: ₹${formatINR(r.bill)}\n` +
          `Prize: 1PM ₹${formatINR(r.prize1pm)} | 6PM ₹${formatINR(r.prize6pm)} | 8PM ₹${formatINR(r.prize8pm)} = *₹${formatINR(r.prize)}*\n` +
          `Fresh: ₹${formatINR(r.fresh)} | Due: ₹${formatINR(r.due)} | Joma: ₹${formatINR(r.joma)}\n` +
          `*Net Total: ₹${formatINR(r.total)}*`
      );
    }
    lines.push(`----------------------------`);
    lines.push(
      `*GRAND TOTAL (${rows.length} Days)*\n` +
        `Sold: 1PM ${formatINR(totals.mor)} | 6PM ${formatINR(totals.day)} | 8PM ${formatINR(totals.eve)} = *${formatINR(totals.sold)}*\n` +
        `Bill: ₹${formatINR(totals.bill)}\n` +
        `Prize: 1PM ₹${formatINR(totals.prize1pm)} | 6PM ₹${formatINR(totals.prize6pm)} | 8PM ₹${formatINR(totals.prize8pm)} = *₹${formatINR(totals.prize)}*\n` +
        `Fresh: ₹${formatINR(totals.fresh)} | Total Due: ₹${formatINR(totals.due)} | Total Joma: ₹${formatINR(totals.joma)}\n` +
        `*Latest Net Total: ₹${formatINR(totals.latestNet)}*`
    );
    return lines.join('\n');
  };

  const dateWiseReportRows = useMemo(
    () => buildReportRowsForFilter(filteredSortedReportSnapshots, reportSelectedNames),
    [filteredSortedReportSnapshots, reportSelectedNames]
  );

  const dateWiseReportTotals = useMemo(
    () => computeTotalsForReportRows(dateWiseReportRows, reportSortOrder),
    [dateWiseReportRows, reportSortOrder]
  );

  // If exactly 1 seller is targeted, route top WhatsApp button directly to that seller's saved mobile number
  const singleTargetSellerInfo = useMemo(() => {
    let targetUpper: string | null = null;
    if (reportSelectedNames && reportSelectedNames.size === 1) {
      targetUpper = Array.from(reportSelectedNames)[0] || null;
    } else if (reportSelectedNames === null && allReportSellerOptions.length === 1) {
      targetUpper = allReportSellerOptions[0]?.key || null;
    }
    if (!targetUpper) return null;
    const matchedOption = allReportSellerOptions.find((o) => o.key === targetUpper);
    const rawMobile = resolvedMobileByUpperName[targetUpper] || '';
    const phone = normalizePhone(rawMobile);
    return {
      key: targetUpper,
      label: matchedOption?.label || targetUpper,
      rawMobile,
      phone,
    };
  }, [reportSelectedNames, allReportSellerOptions, resolvedMobileByUpperName]);

  const reportShareText = useMemo(() => {
    const filterLabel =
      reportSelectedNames === null
        ? singleTargetSellerInfo
          ? singleTargetSellerInfo.label
          : partyOwnerName
            ? `${partyOwnerName} (All)`
            : 'All Sellers'
        : Array.from(reportSelectedNames).join(', ');
    return formatReportMessageText(dateWiseReportRows, dateWiseReportTotals, filterLabel);
  }, [
    dateWiseReportRows,
    dateWiseReportTotals,
    reportSelectedNames,
    singleTargetSellerInfo,
    partyOwnerName,
  ]);

  const reportMainWaUrl = useMemo(() => {
    if (!reportShareText) return '';
    const phone = singleTargetSellerInfo?.phone || '';
    return phone
      ? `https://wa.me/${phone}?text=${encodeURIComponent(reportShareText)}`
      : `https://wa.me/?text=${encodeURIComponent(reportShareText)}`;
  }, [reportShareText, singleTargetSellerInfo]);

  // Seller-Wise Direct WhatsApp list: lets Admin/Master send each seller's date-wise report straight to their saved phone number
  const sellerDirectWhatsAppList = useMemo(() => {
    if (filteredSortedReportSnapshots.length === 0 || allReportSellerOptions.length === 0) return [];
    const targetOptions = allReportSellerOptions.filter(
      (opt) => reportSelectedNames === null || reportSelectedNames.has(opt.key)
    );
    return targetOptions
      .map((opt) => {
        const singleSet = new Set<string>([opt.key]);
        const rows = buildReportRowsForFilter(filteredSortedReportSnapshots, singleSet).filter(
          (r) => r.sellerCount > 0
        );
        if (rows.length === 0) return null;
        const totals = computeTotalsForReportRows(rows, reportSortOrder);
        const msg = formatReportMessageText(rows, totals, opt.label);
        const rawMobile = resolvedMobileByUpperName[opt.key] || '';
        const phone = normalizePhone(rawMobile);
        const waUrl = phone
          ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`
          : `https://wa.me/?text=${encodeURIComponent(msg)}`;
        return {
          key: opt.key,
          label: opt.label,
          rawMobile,
          phone,
          daysCount: rows.length,
          totals,
          waUrl,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [
    filteredSortedReportSnapshots,
    allReportSellerOptions,
    reportSelectedNames,
    reportSortOrder,
    resolvedMobileByUpperName,
  ]);

  const handleCopyReport = async () => {
    if (!reportShareText) return;
    try {
      await navigator.clipboard.writeText(reportShareText);
      AppSounds.success();
      setReportCopied(true);
      window.setTimeout(() => setReportCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted webview
    }
  };

  return (
    <div className="space-y-4">
      <div className="kk-surface-card rounded-2xl px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-950 dark:text-white">
              {title || `Daily Archive Records (${snapshots.length})`}
            </h2>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-0.5">
              {subtitle ||
                "Only Close Day saves today's snapshot, carries +Total → Due & -Total → Joma to the new date, and moves records to Recycle Bin after 7 days."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segmented Mode Switcher: Daily Archives vs Date-Wise Report List */}
            <div
              role="tablist"
              aria-label="Archive view mode"
              className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700/70"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'records'}
                onClick={() => {
                  AppSounds.tap();
                  setViewMode('records');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'records'
                    ? 'bg-white dark:bg-[#0F203E] text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                <Calendar className="w-3.5 h-3.5 shrink-0" />
                <span>Daily Archives</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'report'}
                onClick={() => {
                  AppSounds.tap();
                  setViewMode('report');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'report'
                    ? 'kk-brand-gradient text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                <span>Date-Wise Report</span>
              </button>
            </div>

            {!readOnly && secondaryActionLabel && onSecondaryAction && (
              <button
                type="button"
                onClick={onSecondaryAction}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-bold text-white kk-brand-gradient hover:opacity-95 rounded-xl transition-opacity cursor-pointer shadow-xs whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{secondaryActionLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {viewMode === 'report' ? (
        snapshots.length === 0 ? (
          <div className="kk-surface-card rounded-2xl p-10 text-center space-y-2">
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              Abhi koi archived date available nahi hai.
            </p>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Close Day karne ke baad sabhi dates ki Date-Wise Report List yahan dikhegi.
            </p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {/* Report Filter & Action Bar */}
            <div className="kk-surface-card rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {allReportSellerOptions.length > 0 && (
                  <NameFilterPopover
                    title="Seller"
                    options={allReportSellerOptions}
                    selectedKeys={reportSelectedNames}
                    onChange={setReportSelectedNames}
                    variant="toolbar-light"
                    align="left"
                  />
                )}
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <input
                    type="date"
                    aria-label="From date"
                    value={reportFromDate}
                    onChange={(e) => setReportFromDate(e.target.value)}
                    className="px-2.5 py-1.5 min-h-[36px] text-xs font-bold font-mono-tabular text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-[var(--kk-brand)]"
                  />
                  <span className="text-slate-400">–</span>
                  <input
                    type="date"
                    aria-label="To date"
                    value={reportToDate}
                    onChange={(e) => setReportToDate(e.target.value)}
                    className="px-2.5 py-1.5 min-h-[36px] text-xs font-bold font-mono-tabular text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-[var(--kk-brand)]"
                  />
                  {(reportFromDate || reportToDate || reportSelectedNames !== null) && (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        setReportFromDate('');
                        setReportToDate('');
                        setReportSelectedNames(null);
                      }}
                      className="px-2.5 py-1.5 min-h-[36px] text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    setReportSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold text-slate-700 dark:text-slate-100 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600/70 rounded-xl cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <ArrowUpDown className="w-3.5 h-3.5" />
                  <span>{reportSortOrder === 'desc' ? 'Newest First' : 'Oldest First'}</span>
                </button>
                <button
                  type="button"
                  disabled={dateWiseReportRows.length === 0}
                  onClick={() => void handleCopyReport()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold text-slate-700 dark:text-slate-100 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600/70 rounded-xl cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {reportCopied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-300" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{reportCopied ? 'Copied' : 'Copy'}</span>
                </button>
                {reportMainWaUrl && (
                  <a
                    href={reportMainWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={
                      singleTargetSellerInfo?.phone
                        ? `Direct WhatsApp to ${singleTargetSellerInfo.label} (+${singleTargetSellerInfo.phone})`
                        : singleTargetSellerInfo
                          ? `${singleTargetSellerInfo.label} ka mobile number add nahi hai — WhatsApp contact picker khulega`
                          : 'Share Date-Wise Report on WhatsApp'
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/20 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 border border-emerald-200 dark:border-emerald-400/45 rounded-xl transition-colors whitespace-nowrap shrink-0"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>
                      {singleTargetSellerInfo?.phone
                        ? `WhatsApp · ${singleTargetSellerInfo.label}`
                        : 'WhatsApp'}
                    </span>
                  </a>
                )}
              </div>
            </div>

            {/* Period Summary KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="kk-surface-card rounded-2xl px-3.5 py-2.5">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  Time-Wise Sold ({dateWiseReportRows.length}{' '}
                  {dateWiseReportRows.length === 1 ? 'Day' : 'Days'})
                </div>
                <div className="text-base sm:text-lg font-extrabold font-mono-tabular text-slate-950 dark:text-white mt-0.5 truncate">
                  {formatINR(dateWiseReportTotals.sold)}{' '}
                  <span className="text-xs font-bold text-sky-700 dark:text-sky-300">
                    · ₹{formatINR(dateWiseReportTotals.bill)}
                  </span>
                </div>
                <div className="text-[10.5px] font-semibold font-mono-tabular text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                  1PM {formatINR(dateWiseReportTotals.mor)} · 6PM {formatINR(dateWiseReportTotals.day)} · 8PM {formatINR(dateWiseReportTotals.eve)}
                </div>
              </div>
              <div className="kk-surface-card rounded-2xl px-3.5 py-2.5">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  Time-Wise Prize Payout
                </div>
                <div className="text-base sm:text-lg font-extrabold font-mono-tabular text-emerald-700 dark:text-emerald-300 mt-0.5">
                  ₹{formatINR(dateWiseReportTotals.prize)}
                </div>
                <div className="text-[10.5px] font-semibold font-mono-tabular text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                  1PM ₹{formatINR(dateWiseReportTotals.prize1pm)} · 6PM ₹{formatINR(dateWiseReportTotals.prize6pm)} · 8PM ₹{formatINR(dateWiseReportTotals.prize8pm)}
                </div>
              </div>
              <div className="kk-surface-card rounded-2xl px-3.5 py-2.5">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  Period Fresh (Bill − Prize)
                </div>
                <div
                  className={`text-base sm:text-lg font-extrabold font-mono-tabular mt-0.5 ${
                    dateWiseReportTotals.fresh > 0
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : dateWiseReportTotals.fresh < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-950 dark:text-white'
                  }`}
                >
                  ₹{formatINR(dateWiseReportTotals.fresh)}
                </div>
                <div className="text-[10.5px] font-semibold font-mono-tabular text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                  Latest Net: ₹{formatINR(dateWiseReportTotals.latestNet)}
                </div>
              </div>
              <div className="kk-surface-card rounded-2xl px-3.5 py-2.5">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  Total Due · Total Joma
                </div>
                <div className="text-base sm:text-lg font-extrabold font-mono-tabular text-amber-700 dark:text-amber-300 mt-0.5 truncate">
                  ₹{formatINR(dateWiseReportTotals.due)}{' '}
                  <span className="text-xs font-bold text-sky-700 dark:text-sky-300">
                    · ₹{formatINR(dateWiseReportTotals.joma)}
                  </span>
                </div>
                <div className="text-[10.5px] font-semibold font-mono-tabular text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                  Latest: Due ₹{formatINR(dateWiseReportTotals.latestDue)} · Joma ₹{formatINR(dateWiseReportTotals.latestJoma)}
                </div>
              </div>
            </div>

            {dateWiseReportRows.length === 0 ? (
              <div className="kk-surface-card rounded-2xl p-8 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                Chune gaye date range ya seller filter ke liye koi record nahi mila.
              </div>
            ) : (
              <>
                {/* Mobile Card List */}
                <div className="md:hidden space-y-2.5">
                  {dateWiseReportRows.map((row) => (
                    <div
                      key={row.snap.id}
                      className="kk-surface-card rounded-2xl overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          AppSounds.tap();
                          setSelectedNames(reportSelectedNames);
                          setExpandedId(row.snap.id);
                          setViewMode('records');
                        }}
                        className="w-full kk-table-head text-white px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold font-mono-tabular flex items-center gap-1.5">
                            <span>{row.dateFormatted}</span>
                            {row.weekday && (
                              <span className="text-[11px] font-semibold text-sky-200">
                                · {row.weekday}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-medium text-indigo-100/90 mt-0.5">
                            {row.snap.trigger === 'day-close'
                              ? 'Day Close'
                              : row.snap.trigger === 'daily-auto'
                                ? 'Daily Auto'
                                : 'Manual'}
                            {' · Tap for details'}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] font-semibold text-indigo-200">NET TOTAL</div>
                          <div
                            className={`text-sm font-extrabold font-mono-tabular ${
                              row.total > 0
                                ? 'text-emerald-300'
                                : row.total < 0
                                  ? 'text-rose-300'
                                  : 'text-white'
                            }`}
                          >
                            ₹{formatINR(row.total)}
                          </div>
                        </div>
                      </button>

                      {/* Time-Wise Sold Row */}
                      <div className="grid grid-cols-4 text-center border-b border-slate-200 dark:border-slate-700/60 bg-slate-50 dark:bg-slate-900/70 font-mono-tabular text-[11px]">
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-amber-800 dark:text-amber-300">1PM SOLD</div>
                          <div className="font-bold text-slate-950 dark:text-white">{formatINR(row.mor)}</div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-sky-800 dark:text-sky-300">6PM SOLD</div>
                          <div className="font-bold text-slate-950 dark:text-white">{formatINR(row.day)}</div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-violet-800 dark:text-violet-300">8PM SOLD</div>
                          <div className="font-bold text-slate-950 dark:text-white">{formatINR(row.eve)}</div>
                        </div>
                        <div className="p-1.5 bg-indigo-50/70 dark:bg-sky-500/15">
                          <div className="font-sans text-[9px] font-bold text-[var(--kk-brand)] dark:text-sky-300">SOLD</div>
                          <div className="font-bold text-[var(--kk-brand)] dark:text-sky-200">{formatINR(row.sold)}</div>
                        </div>
                      </div>

                      {/* Time-Wise Prize Amount Row */}
                      <div className="grid grid-cols-4 text-center border-b border-slate-200 dark:border-slate-700/60 bg-emerald-50/35 dark:bg-emerald-500/8 font-mono-tabular text-[11px]">
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-emerald-800 dark:text-emerald-300">1PM PRIZE</div>
                          <div className="font-bold text-emerald-700 dark:text-emerald-300">₹{formatINR(row.prize1pm)}</div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-emerald-800 dark:text-emerald-300">6PM PRIZE</div>
                          <div className="font-bold text-emerald-700 dark:text-emerald-300">₹{formatINR(row.prize6pm)}</div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-emerald-800 dark:text-emerald-300">8PM PRIZE</div>
                          <div className="font-bold text-emerald-700 dark:text-emerald-300">₹{formatINR(row.prize8pm)}</div>
                        </div>
                        <div className="p-1.5 bg-emerald-100/60 dark:bg-emerald-500/18">
                          <div className="font-sans text-[9px] font-bold text-emerald-900 dark:text-emerald-200">PRIZE</div>
                          <div className="font-extrabold text-emerald-700 dark:text-emerald-200">₹{formatINR(row.prize)}</div>
                        </div>
                      </div>

                      {/* Bill, Fresh, Due & Joma Row */}
                      <div className="grid grid-cols-4 text-center font-mono-tabular text-[11px]">
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-slate-600 dark:text-slate-300">BILL</div>
                          <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(row.bill)}</div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-slate-600 dark:text-slate-300">FRESH</div>
                          <div
                            className={`font-bold ${
                              row.fresh > 0
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : row.fresh < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-950 dark:text-white'
                            }`}
                          >
                            ₹{formatINR(row.fresh)}
                          </div>
                        </div>
                        <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                          <div className="font-sans text-[9px] font-bold text-amber-800 dark:text-amber-300">DUE</div>
                          <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(row.due)}</div>
                        </div>
                        <div className="p-1.5">
                          <div className="font-sans text-[9px] font-bold text-sky-800 dark:text-sky-300">JOMA</div>
                          <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(row.joma)}</div>
                        </div>
                      </div>

                      {!hideLimitPrize && row.limitTotal > 0 && (
                        <div className="px-3 py-1.5 border-t border-slate-200 dark:border-slate-700/60 bg-slate-50/80 dark:bg-slate-900/50 flex items-center justify-between text-[11px] font-mono-tabular">
                          <span className="font-sans text-[10px] font-bold text-slate-600 dark:text-slate-300">LIMIT PRIZE</span>
                          <span className="font-bold text-slate-950 dark:text-white">₹{formatINR(row.limitTotal)}</span>
                        </div>
                      )}
                    </div>
                  ))}

                  {/* Mobile Period Total Card */}
                  <div className="bg-[var(--kk-brand)] text-white rounded-2xl overflow-hidden shadow-xs">
                    <div className="px-3.5 py-2.5 flex items-center justify-between text-xs font-bold border-b border-white/10">
                      <span>GRAND TOTAL ({dateWiseReportRows.length} Dates)</span>
                      <span
                        className={`font-mono-tabular text-sm ${
                          dateWiseReportTotals.latestNet > 0
                            ? 'text-emerald-300'
                            : dateWiseReportTotals.latestNet < 0
                              ? 'text-rose-300'
                              : 'text-white'
                        }`}
                      >
                        Latest: ₹{formatINR(dateWiseReportTotals.latestNet)}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 text-center border-b border-white/10 font-mono-tabular text-[11px]">
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-indigo-200">1PM SOLD</div>
                        <div className="font-bold">{formatINR(dateWiseReportTotals.mor)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-indigo-200">6PM SOLD</div>
                        <div className="font-bold">{formatINR(dateWiseReportTotals.day)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-indigo-200">8PM SOLD</div>
                        <div className="font-bold">{formatINR(dateWiseReportTotals.eve)}</div>
                      </div>
                      <div className="p-1.5">
                        <div className="font-sans text-[9px] text-indigo-200">SOLD</div>
                        <div className="font-bold">{formatINR(dateWiseReportTotals.sold)}</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 text-center border-b border-white/10 font-mono-tabular text-[11px]">
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-emerald-200">1PM PRIZE</div>
                        <div className="font-bold text-emerald-300">₹{formatINR(dateWiseReportTotals.prize1pm)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-emerald-200">6PM PRIZE</div>
                        <div className="font-bold text-emerald-300">₹{formatINR(dateWiseReportTotals.prize6pm)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-emerald-200">8PM PRIZE</div>
                        <div className="font-bold text-emerald-300">₹{formatINR(dateWiseReportTotals.prize8pm)}</div>
                      </div>
                      <div className="p-1.5">
                        <div className="font-sans text-[9px] text-emerald-200">PRIZE</div>
                        <div className="font-bold text-emerald-300">₹{formatINR(dateWiseReportTotals.prize)}</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 text-center font-mono-tabular text-[11px]">
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-indigo-200">BILL</div>
                        <div className="font-bold">₹{formatINR(dateWiseReportTotals.bill)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-indigo-200">FRESH</div>
                        <div className="font-bold">₹{formatINR(dateWiseReportTotals.fresh)}</div>
                      </div>
                      <div className="p-1.5 border-r border-white/10">
                        <div className="font-sans text-[9px] text-amber-200">DUE</div>
                        <div className="font-bold text-amber-200">₹{formatINR(dateWiseReportTotals.due)}</div>
                      </div>
                      <div className="p-1.5">
                        <div className="font-sans text-[9px] text-sky-200">JOMA</div>
                        <div className="font-bold text-sky-200">₹{formatINR(dateWiseReportTotals.joma)}</div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Desktop Full Date-Wise Report Table */}
                <div className="hidden md:block overflow-x-auto kk-surface-card rounded-2xl">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="kk-table-head text-white text-[10.5px] font-bold uppercase tracking-[0.03em]">
                        <th className="px-3 py-2.5 text-left border-r border-white/10 whitespace-nowrap">Date</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap">1PM</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap">6PM</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap">8PM</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap">Sold</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap">Bill</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-emerald-200">1PM P</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-emerald-200">6PM P</th>
                        <th className="px-2 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-emerald-200">8PM P</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-emerald-200">Prize</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap">Fresh</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-amber-200">Due</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap text-sky-200">Joma</th>
                        <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap">Net Total</th>
                        {!hideLimitPrize && (
                          <th className="px-2.5 py-2.5 text-right border-r border-white/10 whitespace-nowrap">Limit</th>
                        )}
                        <th className="px-2.5 py-2.5 text-center whitespace-nowrap">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 dark:divide-slate-700/50 font-mono-tabular text-slate-950 dark:text-slate-100">
                      {dateWiseReportRows.map((row) => (
                        <tr
                          key={row.snap.id}
                          className="even:bg-slate-50/55 dark:even:bg-slate-800/40 odd:bg-white dark:odd:bg-[#0B1528]/90 hover:bg-indigo-50/40 dark:hover:bg-teal-500/12 transition-colors"
                        >
                          <td className="px-3 py-2.5 text-left border-r border-slate-200/70 dark:border-slate-700/50 whitespace-nowrap">
                            <div className="font-bold text-slate-950 dark:text-white">
                              {row.dateFormatted}
                            </div>
                            <div className="font-sans text-[10px] font-medium text-slate-500 dark:text-slate-400">
                              {row.weekday ? `${row.weekday} · ` : ''}
                              {row.snap.trigger === 'day-close'
                                ? 'Day Close'
                                : row.snap.trigger === 'daily-auto'
                                  ? 'Daily Auto'
                                  : 'Manual'}
                            </div>
                          </td>
                          <td className="px-2 py-2.5 text-right border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(row.mor)}</td>
                          <td className="px-2 py-2.5 text-right border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(row.day)}</td>
                          <td className="px-2 py-2.5 text-right border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(row.eve)}</td>
                          <td className="px-2.5 py-2.5 text-right font-bold dark:text-sky-300 border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(row.sold)}</td>
                          <td className="px-2.5 py-2.5 text-right border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.bill)}</td>
                          <td className="px-2 py-2.5 text-right text-emerald-700 dark:text-emerald-300/90 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.prize1pm)}</td>
                          <td className="px-2 py-2.5 text-right text-emerald-700 dark:text-emerald-300/90 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.prize6pm)}</td>
                          <td className="px-2 py-2.5 text-right text-emerald-700 dark:text-emerald-300/90 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.prize8pm)}</td>
                          <td className="px-2.5 py-2.5 text-right font-semibold text-emerald-700 dark:text-emerald-300 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.prize)}</td>
                          <td
                            className={`px-2.5 py-2.5 text-right font-bold border-r border-slate-200/70 dark:border-slate-700/50 ${
                              row.fresh > 0
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : row.fresh < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            ₹{formatINR(row.fresh)}
                          </td>
                          <td className="px-2.5 py-2.5 text-right text-amber-800 dark:text-amber-300 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.due)}</td>
                          <td className="px-2.5 py-2.5 text-right text-sky-800 dark:text-sky-300 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.joma)}</td>
                          <td
                            className={`px-2.5 py-2.5 text-right font-extrabold border-r border-slate-200/70 dark:border-slate-700/50 ${
                              row.total > 0
                                ? 'text-emerald-700 dark:text-emerald-300'
                                : row.total < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            ₹{formatINR(row.total)}
                          </td>
                          {!hideLimitPrize && (
                            <td className="px-2.5 py-2.5 text-right border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(row.limitTotal)}</td>
                          )}
                          <td className="px-2.5 py-2.5 text-center font-sans">
                            <button
                              type="button"
                              onClick={() => {
                                AppSounds.tap();
                                setSelectedNames(reportSelectedNames);
                                setExpandedId(row.snap.id);
                                setViewMode('records');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-[var(--kk-brand)] dark:text-sky-200 bg-[var(--kk-tint)] dark:bg-sky-500/20 hover:opacity-90 border border-[var(--kk-tint-border)] dark:border-sky-400/40 rounded-lg cursor-pointer transition-opacity whitespace-nowrap"
                            >
                              <span>Open</span>
                              <ChevronRight className="w-3 h-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="kk-table-head text-white font-bold font-mono-tabular">
                        <td className="px-3 py-2.5 font-sans uppercase tracking-wider border-r border-white/10 whitespace-nowrap">
                          TOTAL ({dateWiseReportRows.length})
                        </td>
                        <td className="px-2 py-2.5 text-right border-r border-white/10">{formatINR(dateWiseReportTotals.mor)}</td>
                        <td className="px-2 py-2.5 text-right border-r border-white/10">{formatINR(dateWiseReportTotals.day)}</td>
                        <td className="px-2 py-2.5 text-right border-r border-white/10">{formatINR(dateWiseReportTotals.eve)}</td>
                        <td className="px-2.5 py-2.5 text-right border-r border-white/10">{formatINR(dateWiseReportTotals.sold)}</td>
                        <td className="px-2.5 py-2.5 text-right border-r border-white/10">₹{formatINR(dateWiseReportTotals.bill)}</td>
                        <td className="px-2 py-2.5 text-right text-emerald-300 border-r border-white/10">₹{formatINR(dateWiseReportTotals.prize1pm)}</td>
                        <td className="px-2 py-2.5 text-right text-emerald-300 border-r border-white/10">₹{formatINR(dateWiseReportTotals.prize6pm)}</td>
                        <td className="px-2 py-2.5 text-right text-emerald-300 border-r border-white/10">₹{formatINR(dateWiseReportTotals.prize8pm)}</td>
                        <td className="px-2.5 py-2.5 text-right text-emerald-300 border-r border-white/10">₹{formatINR(dateWiseReportTotals.prize)}</td>
                        <td
                          className={`px-2.5 py-2.5 text-right border-r border-white/10 ${
                            dateWiseReportTotals.fresh > 0
                              ? 'text-emerald-300'
                              : dateWiseReportTotals.fresh < 0
                                ? 'text-rose-300'
                                : 'text-white'
                          }`}
                        >
                          ₹{formatINR(dateWiseReportTotals.fresh)}
                        </td>
                        <td className="px-2.5 py-2.5 text-right text-amber-200 border-r border-white/10">₹{formatINR(dateWiseReportTotals.due)}</td>
                        <td className="px-2.5 py-2.5 text-right text-sky-200 border-r border-white/10">₹{formatINR(dateWiseReportTotals.joma)}</td>
                        <td
                          className={`px-2.5 py-2.5 text-right border-r border-white/10 ${
                            dateWiseReportTotals.latestNet > 0
                              ? 'text-emerald-300'
                              : dateWiseReportTotals.latestNet < 0
                                ? 'text-rose-300'
                                : 'text-white'
                          }`}
                          title="Latest date's Net Payable"
                        >
                          <span className="font-sans text-[9px] text-indigo-200 mr-1">Latest</span>
                          ₹{formatINR(dateWiseReportTotals.latestNet)}
                        </td>
                        {!hideLimitPrize && (
                          <td className="px-2.5 py-2.5 text-right border-r border-white/10">₹{formatINR(dateWiseReportTotals.limitTotal)}</td>
                        )}
                        <td className="px-2.5 py-2.5" />
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Seller-Wise Direct WhatsApp Send List (routes directly to each seller's added phone number) */}
                {sellerDirectWhatsAppList.length > 0 && (
                  <div className="kk-surface-card rounded-2xl overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700/60 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs sm:text-sm font-bold text-slate-950 dark:text-white">
                          Seller-Wise Direct WhatsApp ({sellerDirectWhatsAppList.length})
                        </h3>
                        <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mt-0.5">
                          Har seller ka date-wise report sidha uske saved WhatsApp number par bhejein.
                        </p>
                      </div>
                    </div>
                    <div className="divide-y divide-slate-200/80 dark:divide-slate-700/50">
                      {sellerDirectWhatsAppList.map((item) => (
                        <div
                          key={item.key}
                          className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/35 transition-colors"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  AppSounds.tap();
                                  setReportSelectedNames(
                                    reportSelectedNames &&
                                      reportSelectedNames.size === 1 &&
                                      reportSelectedNames.has(item.key)
                                      ? null
                                      : new Set([item.key])
                                  );
                                }}
                                className="text-xs sm:text-sm font-extrabold text-slate-950 dark:text-white hover:text-[var(--kk-brand)] dark:hover:text-sky-300 transition-colors cursor-pointer"
                              >
                                {item.label}
                              </button>
                              <span className="text-[11px] font-mono-tabular font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                                <Phone className="w-3 h-3 shrink-0" />
                                {item.phone ? `+${item.phone}` : 'Number add nahi hai'}
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                · {item.daysCount} {item.daysCount === 1 ? 'Day' : 'Days'}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono-tabular font-semibold text-slate-600 dark:text-slate-300 mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              <span>
                                Sold: <strong className="text-slate-950 dark:text-white">{formatINR(item.totals.sold)}</strong>{' '}
                                ({formatINR(item.totals.mor)}/{formatINR(item.totals.day)}/{formatINR(item.totals.eve)})
                              </span>
                              <span>
                                Prize: <strong className="text-emerald-700 dark:text-emerald-300">₹{formatINR(item.totals.prize)}</strong>{' '}
                                (₹{formatINR(item.totals.prize1pm)}/₹{formatINR(item.totals.prize6pm)}/₹{formatINR(item.totals.prize8pm)})
                              </span>
                              <span>
                                Due: <strong className="text-amber-700 dark:text-amber-300">₹{formatINR(item.totals.due)}</strong>
                              </span>
                              <span>
                                Joma: <strong className="text-sky-700 dark:text-sky-300">₹{formatINR(item.totals.joma)}</strong>
                              </span>
                              <span>
                                Net:{' '}
                                <strong
                                  className={
                                    item.totals.latestNet > 0
                                      ? 'text-emerald-700 dark:text-emerald-300'
                                      : item.totals.latestNet < 0
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-slate-950 dark:text-white'
                                  }
                                >
                                  ₹{formatINR(item.totals.latestNet)}
                                </strong>
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <a
                              href={item.waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={
                                item.phone
                                  ? `Send ${item.label} date-wise report to +${item.phone}`
                                  : `${item.label} ka mobile number Rate & Mob me add karein (abhi contact picker khulega)`
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] text-xs font-bold rounded-xl transition-colors whitespace-nowrap shrink-0 ${
                                item.phone
                                  ? 'text-white bg-emerald-700 hover:bg-emerald-800 shadow-2xs'
                                  : 'text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/20 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 border border-emerald-200 dark:border-emerald-400/45'
                              }`}
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>{item.phone ? 'WhatsApp' : 'Pick Chat'}</span>
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )
      ) : snapshots.length === 0 ? (
        <div className="kk-surface-card rounded-2xl p-10 text-center space-y-2">
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            No archived daily records yet.
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
            Use &ldquo;Close Day&rdquo; on Seller Bill to save daily records.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {snapshots.map((snap) => {
            const isExpanded = expandedId === snap.id;
            const sellerSummaries = (snap.sellerSummaries || []).filter(
              (s) => !isMyChoiceName(s.name)
            );
            const prizeList = snap.prizeList || [];
            const limitGroups = snap.limitPrizeGroups || [];
            const overLimits = snap.overLimitTotals || { '1PM': 0, '6PM': 0, '8PM': 0 };

            const visibleSummaries = sellerSummaries.filter(
              (s) =>
                selectedNames === null ||
                selectedNames.has(s.name.trim().toUpperCase())
            );
            const sellerTotals = visibleSummaries.reduce(
              (acc, s) => ({
                mor: acc.mor + s.mor,
                day: acc.day + s.day,
                eve: acc.eve + s.eve,
                sold: acc.sold + s.sold,
                bill: acc.bill + s.bill,
                prizeTotal: acc.prizeTotal + s.prizeTotal,
                fresh: acc.fresh + s.fresh,
                joma: acc.joma + s.joma,
                due: acc.due + s.due,
                total: acc.total + s.total,
              }),
              {
                mor: 0,
                day: 0,
                eve: 0,
                sold: 0,
                bill: 0,
                prizeTotal: 0,
                fresh: 0,
                joma: 0,
                due: 0,
                total: 0,
              }
            );

            return (
              <div
                key={snap.id}
                className="kk-card-lift kk-surface-card rounded-2xl overflow-hidden"
              >
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setExpandedId(isExpanded ? null : snap.id);
                    }}
                    className="flex items-center gap-2.5 text-left cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-[var(--kk-brand)] dark:text-sky-300 shrink-0 transition-transform" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0 transition-transform" />
                    )}
                    <div>
                      <div className="text-sm font-bold text-slate-950 dark:text-white flex flex-wrap items-center gap-1.5">
                        <span>{formatDateDDMMYYYY(snap.date)}</span>
                        <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                          · {snap.trigger === 'day-close' ? 'Day Close' : snap.trigger === 'daily-auto' ? 'Daily Auto' : 'Manual'}
                          {' · '}
                          {new Date(snap.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 font-mono-tabular mt-0.5">
                        Sold: {formatINR(snap.totalSold)} · Bill: ₹{formatINR(snap.totalBill)} · Prize: ₹{formatINR(snap.totalPrize)} · Net:{' '}
                        <span
                          className={
                            snap.totalNetPayable > 0
                              ? 'text-emerald-700 dark:text-emerald-300 font-bold'
                              : snap.totalNetPayable < 0
                                ? 'text-rose-600 dark:text-rose-400 font-bold'
                                : ''
                          }
                        >
                          ₹{formatINR(snap.totalNetPayable)}
                        </span>
                        {!hideLimitPrize && <> · Limit Prize: ₹{formatINR(snap.limitGrandTotal)}</>}
                      </div>
                    </div>
                  </button>

                  {!readOnly && (
                    <div className="w-full sm:w-auto flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                      <button
                        type="button"
                        title="Customize archived date"
                        onClick={(e) => {
                          e.stopPropagation();
                          AppSounds.tap();
                          setEditingDateSnap(snap);
                          setEditingDateValue(snap.date);
                        }}
                        className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-slate-700 dark:text-slate-100 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600/70 rounded-xl cursor-pointer transition-colors"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Date</span>
                      </button>
                      {onSyncSnapshotToParties && (
                        <button
                          type="button"
                          disabled={syncingSnapId === snap.id || removingSnapId === snap.id}
                          title="Send / Sync this date to all Master & Sub-Master archives"
                          onClick={async (e) => {
                            e.stopPropagation();
                            AppSounds.tap();
                            setSyncingSnapId(snap.id);
                            await new Promise((r) => window.setTimeout(r, 0));
                            try {
                              await onSyncSnapshotToParties(snap);
                            } finally {
                              setSyncingSnapId((cur) => (cur === snap.id ? null : cur));
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-500/20 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 border border-emerald-200 dark:border-emerald-400/45 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${syncingSnapId === snap.id ? 'animate-spin' : ''}`}
                          />
                          <span>{syncingSnapId === snap.id ? 'Syncing' : 'Sync IDs'}</span>
                        </button>
                      )}
                      {onRemoveSnapshotFromParties && (
                        <button
                          type="button"
                          disabled={removingSnapId === snap.id || syncingSnapId === snap.id}
                          title="Remove this date from Master & Sub-Master archives (Admin archive stays safe)"
                          onClick={(e) => {
                            e.stopPropagation();
                            AppSounds.warning();
                            setPendingRemoveFromIdsSnap(snap);
                          }}
                          className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/20 hover:bg-amber-100 dark:hover:bg-amber-500/30 border border-amber-200 dark:border-amber-400/45 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <UserMinus className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                          <span>{removingSnapId === snap.id ? 'Removing' : 'Remove IDs'}</span>
                        </button>
                      )}
                      {!hideRestore && onRestoreSnapshot && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            AppSounds.tap();
                            setPendingRestoreSnap(snap);
                          }}
                          className="inline-flex items-center gap-1 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold text-[var(--kk-brand)] dark:text-teal-200 bg-[var(--kk-tint)] dark:bg-teal-500/20 hover:opacity-90 dark:hover:bg-teal-500/30 border border-[var(--kk-tint-border)] dark:border-teal-400/50 rounded-xl transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                          <span>Restore</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          AppSounds.warning();
                          setPendingDeleteSnap(snap);
                        }}
                        title={onRecoverFromBin ? 'Move archived record to Recycle Bin' : 'Delete archived record'}
                        className="p-1.5 text-slate-600 dark:text-slate-300 hover:text-red-700 dark:hover:text-rose-300 hover:bg-red-50 dark:hover:bg-rose-500/20 border border-slate-200 dark:border-slate-600/70 rounded-xl transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <AnimatePresence initial={false}>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="border-t border-slate-200 dark:border-slate-700/60 p-4 space-y-4 bg-slate-50/70 dark:bg-[#081122]/85">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-700 dark:text-slate-300 font-mono-tabular">
                        <span>1PM Limit: <strong className="text-slate-950 dark:text-white">{formatINR(overLimits['1PM'] || 0)}</strong></span>
                        <span>6PM Limit: <strong className="text-slate-950 dark:text-white">{formatINR(overLimits['6PM'] || 0)}</strong></span>
                        <span>8PM Limit: <strong className="text-slate-950 dark:text-white">{formatINR(overLimits['8PM'] || 0)}</strong></span>
                        <span>Prize Matches: <strong className="text-slate-950 dark:text-white">{prizeList.length}</strong></span>
                      </div>
                      {sellerSummaries.length > 0 && (
                        <NameFilterPopover
                          title="Name"
                          options={sellerSummaries.map((s) => ({
                            key: s.name.trim().toUpperCase(),
                            label: s.name,
                            meta: `₹${formatINR(s.total)}`,
                          }))}
                          selectedKeys={selectedNames}
                          onChange={setSelectedNames}
                          variant="toolbar-light"
                          align="right"
                        />
                      )}
                    </div>

                    {(() => {
                      if (!partyOwnerName) return null;
                      const ownerUpper = partyOwnerName.trim().toUpperCase();
                      const alreadyInSummaries = sellerSummaries.some(
                        (s) => s.name.trim().toUpperCase() === ownerUpper
                      );
                      if (alreadyInSummaries) return null;
                      const adminSum = snap.adminAccountSummary;
                      const ownSeller = (snap.sellers || []).find(
                        (s) => s.name.trim().toUpperCase() === ownerUpper
                      );
                      if (!adminSum && !ownSeller) return null;
                      return (
                        <div className="bg-indigo-50/90 border border-indigo-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-indigo-950">
                          <span className="uppercase tracking-wide">
                            Admin Account · {adminSum?.name || ownSeller?.name}
                          </span>
                          <div className="flex flex-wrap items-center gap-3 font-mono-tabular">
                            {adminSum ? (
                              <>
                                <span>Sold: {formatINR(adminSum.sold)}</span>
                                <span>Bill: ₹{formatINR(adminSum.bill)}</span>
                                <span className="text-emerald-700">
                                  Prize: ₹{formatINR(adminSum.prizeTotal)}
                                </span>
                                <span className="text-sky-800">
                                  Joma: ₹{formatINR(adminSum.joma)}
                                </span>
                                <span className="text-amber-800">
                                  Due: ₹{formatINR(adminSum.due)}
                                </span>
                                <span
                                  className={
                                    adminSum.total > 0
                                      ? 'text-emerald-700 font-extrabold'
                                      : adminSum.total < 0
                                        ? 'text-rose-600 font-extrabold'
                                        : ''
                                  }
                                >
                                  Total: ₹{formatINR(adminSum.total)}
                                </span>
                              </>
                            ) : (
                              <>
                                <span>Rate: ₹{formatINR(ownSeller!.rate)}</span>
                                <span className="text-sky-800">
                                  Joma: ₹{formatINR(ownSeller!.joma)}
                                </span>
                                <span className="text-amber-800">
                                  Due: ₹{formatINR(ownSeller!.due)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {sellerSummaries.length > 0 && (
                      <>
                        {/* Mobile: Full-visibility seller breakdown + TOTAL card (no horizontal clipping) */}
                        <div className="md:hidden space-y-2">
                          {visibleSummaries.map((s) => (
                            <div
                              key={s.name}
                              className="bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-slate-700/70 rounded-xl overflow-hidden shadow-2xs"
                            >
                              <div className="bg-[var(--kk-brand)] kk-table-head text-white px-3 py-1.5 flex items-center justify-between text-xs font-bold">
                                <span>{s.name}</span>
                                <span
                                  className={`font-mono-tabular ${
                                    s.total > 0
                                      ? 'text-emerald-300'
                                      : s.total < 0
                                        ? 'text-rose-300'
                                        : 'text-white'
                                  }`}
                                >
                                  Total: ₹{formatINR(s.total)}
                                </span>
                              </div>
                              <div className="grid grid-cols-4 text-center border-b border-slate-200 dark:border-slate-700/60 bg-slate-50 dark:bg-slate-900/70 font-mono-tabular text-[11px]">
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-amber-800 dark:text-amber-300">MOR</div>
                                  <div className="font-bold text-slate-950 dark:text-white">{formatINR(s.mor)}</div>
                                </div>
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-sky-800 dark:text-sky-300">DAY</div>
                                  <div className="font-bold text-slate-950 dark:text-white">{formatINR(s.day)}</div>
                                </div>
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-violet-800 dark:text-violet-300">EVE</div>
                                  <div className="font-bold text-slate-950 dark:text-white">{formatINR(s.eve)}</div>
                                </div>
                                <div className="p-1.5 bg-indigo-50/70 dark:bg-sky-500/15">
                                  <div className="font-sans text-[9px] font-bold text-[var(--kk-brand)] dark:text-sky-300">SOLD</div>
                                  <div className="font-bold text-[var(--kk-brand)] dark:text-sky-200">{formatINR(s.sold)}</div>
                                </div>
                              </div>
                              <div className="grid grid-cols-3 text-center border-b border-slate-200 dark:border-slate-700/60 font-mono-tabular text-[11px]">
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-slate-600 dark:text-slate-300">BILL</div>
                                  <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(s.bill)}</div>
                                </div>
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60 bg-emerald-50/50 dark:bg-emerald-500/12">
                                  <div className="font-sans text-[9px] font-bold text-emerald-800 dark:text-emerald-300">PRIZE</div>
                                  <div className="font-bold text-emerald-700 dark:text-emerald-300">₹{formatINR(s.prizeTotal)}</div>
                                </div>
                                <div className="p-1.5">
                                  <div className="font-sans text-[9px] font-bold text-slate-600 dark:text-slate-300">FRESH</div>
                                  <div
                                    className={`font-bold ${
                                      s.fresh > 0
                                        ? 'text-emerald-700 dark:text-emerald-300'
                                        : s.fresh < 0
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-slate-950 dark:text-white'
                                    }`}
                                  >
                                    ₹{formatINR(s.fresh)}
                                  </div>
                                </div>
                              </div>
                              <div className="grid grid-cols-3 text-center font-mono-tabular text-[11px]">
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-sky-800 dark:text-sky-300">JOMA</div>
                                  <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(s.joma)}</div>
                                </div>
                                <div className="p-1.5 border-r border-slate-200 dark:border-slate-700/60">
                                  <div className="font-sans text-[9px] font-bold text-amber-800 dark:text-amber-300">DUE</div>
                                  <div className="font-bold text-slate-950 dark:text-white">₹{formatINR(s.due)}</div>
                                </div>
                                <div className="p-1.5 bg-indigo-50/70 dark:bg-teal-500/15">
                                  <div className="font-sans text-[9px] font-bold text-[var(--kk-brand)] dark:text-teal-200">TOTAL</div>
                                  <div
                                    className={`font-extrabold ${
                                      s.total > 0
                                        ? 'text-emerald-700 dark:text-emerald-300'
                                        : s.total < 0
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-slate-950 dark:text-white'
                                    }`}
                                  >
                                    ₹{formatINR(s.total)}
                                  </div>
                                </div>
                              </div>
                            </div>
                          ))}

                          <div className="bg-[var(--kk-brand)] text-white rounded-xl overflow-hidden shadow-xs">
                            <div className="px-3 py-2 flex items-center justify-between text-xs font-bold border-b border-white/10">
                              <span>TOTAL ({visibleSummaries.length} Sellers)</span>
                              <span
                                className={`font-mono-tabular text-sm ${
                                  sellerTotals.total > 0
                                    ? 'text-emerald-300'
                                    : sellerTotals.total < 0
                                      ? 'text-rose-300'
                                      : 'text-white'
                                }`}
                              >
                                ₹{formatINR(sellerTotals.total)}
                              </span>
                            </div>
                            <div className="grid grid-cols-4 text-center border-b border-white/10 font-mono-tabular text-[10.5px]">
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-indigo-200">MOR</div>
                                <div className="font-bold">{formatINR(sellerTotals.mor)}</div>
                              </div>
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-indigo-200">DAY</div>
                                <div className="font-bold">{formatINR(sellerTotals.day)}</div>
                              </div>
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-indigo-200">EVE</div>
                                <div className="font-bold">{formatINR(sellerTotals.eve)}</div>
                              </div>
                              <div className="p-1.5">
                                <div className="font-sans text-[9px] text-indigo-200">SOLD</div>
                                <div className="font-bold">{formatINR(sellerTotals.sold)}</div>
                              </div>
                            </div>
                            <div className="grid grid-cols-3 text-center border-b border-white/10 font-mono-tabular text-[10.5px]">
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-indigo-200">BILL</div>
                                <div className="font-bold">₹{formatINR(sellerTotals.bill)}</div>
                              </div>
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-emerald-300">PRIZE</div>
                                <div className="font-bold text-emerald-300">₹{formatINR(sellerTotals.prizeTotal)}</div>
                              </div>
                              <div className="p-1.5">
                                <div className="font-sans text-[9px] text-indigo-200">FRESH</div>
                                <div
                                  className={`font-bold ${
                                    sellerTotals.fresh > 0
                                      ? 'text-emerald-300'
                                      : sellerTotals.fresh < 0
                                        ? 'text-rose-300'
                                        : 'text-white'
                                  }`}
                                >
                                  ₹{formatINR(sellerTotals.fresh)}
                                </div>
                              </div>
                            </div>
                            <div className="grid grid-cols-3 text-center font-mono-tabular text-[10.5px]">
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-indigo-200">JOMA</div>
                                <div className="font-bold">₹{formatINR(sellerTotals.joma)}</div>
                              </div>
                              <div className="p-1.5 border-r border-white/10">
                                <div className="font-sans text-[9px] text-amber-300">DUE</div>
                                <div className="font-bold text-amber-200">₹{formatINR(sellerTotals.due)}</div>
                              </div>
                              <div className="p-1.5">
                                <div className="font-sans text-[9px] text-indigo-200">TOTAL</div>
                                <div
                                  className={`font-extrabold ${
                                    sellerTotals.total > 0
                                      ? 'text-emerald-300'
                                      : sellerTotals.total < 0
                                        ? 'text-rose-300'
                                        : 'text-white'
                                  }`}
                                >
                                  ₹{formatINR(sellerTotals.total)}
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Desktop Full 11-Column Table */}
                        <div className="hidden md:block overflow-x-auto kk-surface-card rounded-xl">
                          <table className="w-full border-collapse text-xs">
                            <thead>
                              <tr className="kk-table-head text-white text-[10.5px] font-bold uppercase tracking-[0.03em]">
                                <th className="px-1.5 py-1.5 text-left border-r border-white/10">
                                  <NameFilterPopover
                                    title="Seller"
                                    options={sellerSummaries.map((s) => ({
                                      key: s.name.trim().toUpperCase(),
                                      label: s.name,
                                      meta: `₹${formatINR(s.total)}`,
                                    }))}
                                    selectedKeys={selectedNames}
                                    onChange={setSelectedNames}
                                    variant="header-dark"
                                    align="left"
                                  />
                                </th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">MOR</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">DAY</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">EVE</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">SOLD</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">Bill</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">Prize</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">Fresh</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">Joma</th>
                                <th className="px-2.5 py-2.5 text-center border-r border-white/10">Due</th>
                                <th className="px-2.5 py-2.5 text-center">Total</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-700/50 font-mono-tabular text-slate-950 dark:text-slate-100">
                              {visibleSummaries.map((s) => (
                                <tr key={s.name} className="even:bg-slate-50/55 dark:even:bg-slate-800/40 odd:bg-white dark:odd:bg-[#0B1528]/90 hover:bg-indigo-50/35 dark:hover:bg-teal-500/12 transition-colors">
                                  <td className="px-2.5 py-2 text-center font-sans font-bold text-slate-900 dark:text-white border-r border-slate-200/70 dark:border-slate-700/50">
                                    {s.name}
                                  </td>
                                  <td className="px-2.5 py-2 text-center font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(s.mor)}</td>
                                  <td className="px-2.5 py-2 text-center font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(s.day)}</td>
                                  <td className="px-2.5 py-2 text-center font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(s.eve)}</td>
                                  <td className="px-2.5 py-2 text-center font-bold dark:text-sky-300 border-r border-slate-200/70 dark:border-slate-700/50">{formatINR(s.sold)}</td>
                                  <td className="px-2.5 py-2 text-center border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(s.bill)}</td>
                                  <td className="px-2.5 py-2 text-center font-semibold text-emerald-700 dark:text-emerald-300 border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(s.prizeTotal)}</td>
                                  <td
                                    className={`px-2.5 py-2 text-center font-bold border-r border-slate-200/70 dark:border-slate-700/50 ${
                                      s.fresh > 0
                                        ? 'text-emerald-700 dark:text-emerald-300'
                                        : s.fresh < 0
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-slate-900 dark:text-white'
                                    }`}
                                  >
                                    ₹{formatINR(s.fresh)}
                                  </td>
                                  <td className="px-2.5 py-2 text-center border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(s.joma)}</td>
                                  <td className="px-2.5 py-2 text-center border-r border-slate-200/70 dark:border-slate-700/50">₹{formatINR(s.due)}</td>
                                  <td
                                    className={`px-2.5 py-2 text-center font-bold ${
                                      s.total > 0
                                        ? 'text-emerald-700 dark:text-emerald-300'
                                        : s.total < 0
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-slate-900 dark:text-white'
                                    }`}
                                  >
                                    ₹{formatINR(s.total)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot>
                              <tr className="kk-table-head text-white font-bold font-mono-tabular">
                                <td className="px-2.5 py-2.5 text-center font-sans uppercase tracking-wider border-r border-white/10">TOTAL</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">{formatINR(sellerTotals.mor)}</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">{formatINR(sellerTotals.day)}</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">{formatINR(sellerTotals.eve)}</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">{formatINR(sellerTotals.sold)}</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">₹{formatINR(sellerTotals.bill)}</td>
                                <td className="px-2.5 py-2.5 text-center text-emerald-300 border-r border-white/10">₹{formatINR(sellerTotals.prizeTotal)}</td>
                                <td
                                  className={`px-2.5 py-2.5 text-center border-r border-white/10 ${
                                    sellerTotals.fresh > 0
                                      ? 'text-emerald-300'
                                      : sellerTotals.fresh < 0
                                        ? 'text-rose-300'
                                        : 'text-white'
                                  }`}
                                >
                                  ₹{formatINR(sellerTotals.fresh)}
                                </td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">₹{formatINR(sellerTotals.joma)}</td>
                                <td className="px-2.5 py-2.5 text-center border-r border-white/10">₹{formatINR(sellerTotals.due)}</td>
                                <td
                                  className={`px-2.5 py-2.5 text-center ${
                                    sellerTotals.total > 0
                                      ? 'text-emerald-300'
                                      : sellerTotals.total < 0
                                        ? 'text-rose-300'
                                        : 'text-white'
                                  }`}
                                >
                                  ₹{formatINR(sellerTotals.total)}
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      </>
                    )}

                    {limitGroups.length > 0 && (
                      <div className="text-xs text-slate-900 dark:text-slate-200 space-y-1">
                        <div className="font-bold dark:text-white">Limit Prize Breakdown</div>
                        <div className="font-mono-tabular font-semibold space-y-0.5">
                          {limitGroups.map((g) => (
                            <div key={g.sessionId}>
                              {g.sessionId}: {g.rows.length} entries · Total ₹{formatINR(g.sessionTotal)}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}

      {/* Recycle Bin Section */}
      {!readOnly && onRecoverFromBin && (
        <div className="kk-surface-card rounded-2xl overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setRecycleBinOpen((prev) => !prev);
              }}
              className="flex items-center gap-2.5 text-left cursor-pointer min-w-0"
            >
              {recycleBinOpen ? (
                <ChevronDown className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
              )}
              <Trash2 className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <div>
                <div className="text-sm font-bold text-slate-950 dark:text-white">
                  Recycle Bin ({recycleBin.length})
                </div>
                <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Delete ki gayi aur 7 din purani archive dates yahan safe rehti hain — jab chahein Recover karein
                </div>
              </div>
            </button>

            {recycleBin.length > 0 && onEmptyRecycleBin && (
              <button
                type="button"
                onClick={() => {
                  AppSounds.warning();
                  setConfirmEmptyBin(true);
                }}
                className="px-3 py-1.5 text-xs font-bold text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-400/45 rounded-xl cursor-pointer transition-colors shrink-0"
              >
                Empty Bin
              </button>
            )}
          </div>

          <AnimatePresence initial={false}>
            {recycleBinOpen && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18 }}
                className="overflow-hidden border-t border-slate-200 dark:border-slate-700/60 bg-slate-50/70 dark:bg-[#081122]/85"
              >
                {recycleBin.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs font-semibold text-slate-500 dark:text-slate-300">
                    Recycle Bin khali hai.
                  </div>
                ) : (
                  <div className="p-3 space-y-2.5">
                    {recycleBin.map((binSnap) => (
                      <div
                        key={binSnap.id}
                        className="bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-slate-700/70 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-950 dark:text-white flex flex-wrap items-center gap-1.5">
                            <span>{formatDateDDMMYYYY(binSnap.date)}</span>
                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              · Deleted{' '}
                              {binSnap.deletedAt
                                ? new Date(binSnap.deletedAt).toLocaleDateString('en-IN', {
                                    day: '2-digit',
                                    month: 'short',
                                  }) +
                                  ' ' +
                                  new Date(binSnap.deletedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : ''}
                            </span>
                          </div>
                          <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 font-mono-tabular mt-0.5">
                            Sold: {formatINR(binSnap.totalSold)} · Bill: ₹{formatINR(binSnap.totalBill)} · Prize: ₹{formatINR(binSnap.totalPrize)} · Net:{' '}
                            <span
                              className={
                                binSnap.totalNetPayable > 0
                                  ? 'text-emerald-700 dark:text-emerald-300 font-bold'
                                  : binSnap.totalNetPayable < 0
                                    ? 'text-rose-600 dark:text-rose-400 font-bold'
                                    : ''
                              }
                            >
                              ₹{formatINR(binSnap.totalNetPayable)}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              AppSounds.success();
                              onRecoverFromBin(binSnap.id);
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl cursor-pointer transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Recover</span>
                          </button>
                          {onPermanentDeleteFromBin && (
                            <button
                              type="button"
                              onClick={() => {
                                AppSounds.warning();
                                setPendingPermDeleteSnap(binSnap);
                              }}
                              title="Delete permanently"
                              className="p-1.5 text-rose-600 dark:text-rose-300 hover:text-rose-800 dark:hover:text-rose-200 hover:bg-rose-50 dark:hover:bg-rose-500/20 border border-rose-200 dark:border-rose-500/40 rounded-xl cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Restore Archive Confirmation Modal */}
      <AnimatePresence>
        {pendingRestoreSnap && onRestoreSnapshot && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setPendingRestoreSnap(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-teal-400/35 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3.5 bg-indigo-50 dark:bg-teal-500/15 border-b border-indigo-200 dark:border-teal-400/30 flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-indigo-100 dark:bg-teal-500/25 text-indigo-700 dark:text-teal-200 shrink-0">
                  <RotateCcw className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-indigo-950 dark:text-white">
                    Confirm Restore Archive?
                  </h3>
                  <p className="text-[11px] font-semibold text-indigo-800 dark:text-teal-200/90">
                    Confirm karein tabhi date restore hogi
                  </p>
                </div>
              </div>

              <div className="p-4 space-y-3">
                <div className="bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-700/70 rounded-xl p-3 text-xs space-y-1">
                  <div className="font-bold font-mono-tabular text-slate-950 dark:text-white">
                    Date: {formatDateDDMMYYYY(pendingRestoreSnap.date)}
                  </div>
                  <div className="font-mono-tabular text-slate-700 dark:text-slate-300">
                    Sold: {formatINR(pendingRestoreSnap.totalSold)} · Bill: ₹{formatINR(pendingRestoreSnap.totalBill)}
                  </div>
                  <div className="font-mono-tabular text-slate-700 dark:text-slate-300">
                    Prize: ₹{formatINR(pendingRestoreSnap.totalPrize)} · Net: ₹{formatINR(pendingRestoreSnap.totalNetPayable)}
                  </div>
                </div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Kya aap <strong className="dark:text-white">{formatDateDDMMYYYY(pendingRestoreSnap.date)}</strong> ka archive data restore karke dekhna chahte hain?
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setPendingRestoreSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = pendingRestoreSnap;
                      setPendingRestoreSnap(null);
                      onRestoreSnapshot(target);
                    }}
                    className="px-4 py-2 text-xs font-bold text-white kk-brand-gradient hover:opacity-95 rounded-xl cursor-pointer transition-opacity"
                  >
                    Yes, Restore
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Edit Archive Date Modal (isolated from Restore button so mobile taps never open Calendar by mistake) */}
      <AnimatePresence>
        {editingDateSnap && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setEditingDateSnap(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xs bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-teal-400/35 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-700/70 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[var(--kk-brand)] dark:text-teal-300 shrink-0" />
                <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">Change Archive Date</h3>
              </div>
              <div className="p-4 space-y-3">
                <input
                  type="date"
                  value={editingDateValue}
                  onChange={(e) => setEditingDateValue(e.target.value)}
                  className="w-full px-3 py-2.5 text-sm font-bold font-mono-tabular text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/80 border border-slate-300 dark:border-slate-600 rounded-xl focus:bg-white dark:focus:bg-slate-900 focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setEditingDateSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!editingDateValue}
                    onClick={() => {
                      if (editingDateValue) {
                        AppSounds.success();
                        onUpdateSnapshotDate(editingDateSnap.id, editingDateValue);
                      }
                      setEditingDateSnap(null);
                    }}
                    className="px-4 py-2 text-xs font-bold text-white kk-brand-gradient hover:opacity-95 rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    Save Date
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Archive Delete (Move to Recycle Bin) Confirmation Modal */}
      <AnimatePresence>
        {pendingDeleteSnap && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setPendingDeleteSnap(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-rose-500/40 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3.5 bg-rose-50 dark:bg-rose-950/75 border-b border-rose-200 dark:border-rose-500/35 flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-rose-950 dark:text-rose-100">
                    {onRecoverFromBin ? 'Move Archive to Recycle Bin?' : 'Delete Archived Record?'}
                  </h3>
                  <p className="text-[11px] font-semibold text-rose-800 dark:text-rose-200/90">
                    {onRecoverFromBin
                      ? 'Deleted record Recycle Bin me safe rahega'
                      : 'Permission required before deleting'}
                  </p>
                </div>
              </div>

              <div className="p-4 space-y-3">
                <div className="bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-700/70 rounded-xl p-3 text-xs space-y-1">
                  <div className="font-bold font-mono-tabular text-slate-950 dark:text-white">
                    Date: {formatDateDDMMYYYY(pendingDeleteSnap.date)}
                  </div>
                  <div className="font-mono-tabular text-slate-700 dark:text-slate-300">
                    Sold: {formatINR(pendingDeleteSnap.totalSold)} · Bill: ₹{formatINR(pendingDeleteSnap.totalBill)}
                  </div>
                  <div className="font-mono-tabular text-slate-700 dark:text-slate-300">
                    Prize: ₹{formatINR(pendingDeleteSnap.totalPrize)} · Net: ₹{formatINR(pendingDeleteSnap.totalNetPayable)}
                  </div>
                </div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {onRecoverFromBin
                    ? 'Is archive date ko delete karne ke baad yeh Recycle Bin me chala jayega — aap jab chahein wapas Recover kar sakte hain.'
                    : 'Kya aap sach me is archive record ko delete karna chahte hain?'}
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setPendingDeleteSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.remove();
                      onDeleteSnapshot(pendingDeleteSnap.id);
                      setPendingDeleteSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer transition-colors"
                  >
                    {onRecoverFromBin ? 'Move to Bin' : 'Yes, Delete'}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Permanent Delete from Recycle Bin Modal */}
      <AnimatePresence>
        {pendingPermDeleteSnap && onPermanentDeleteFromBin && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setPendingPermDeleteSnap(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-rose-500/40 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3.5 bg-rose-50 dark:bg-rose-950/75 border-b border-rose-200 dark:border-rose-500/35 flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-rose-950 dark:text-rose-100">
                    Delete Permanently?
                  </h3>
                  <p className="text-[11px] font-semibold text-rose-800 dark:text-rose-200/90">
                    Recycle Bin se hamesha ke liye hat jayega
                  </p>
                </div>
              </div>
              <div className="p-4 space-y-3">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Kya aap <strong className="dark:text-white">{formatDateDDMMYYYY(pendingPermDeleteSnap.date)}</strong> ko Recycle Bin se permanently delete karna chahte hain?
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setPendingPermDeleteSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.remove();
                      onPermanentDeleteFromBin(pendingPermDeleteSnap.id);
                      setPendingPermDeleteSnap(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer"
                  >
                    Delete Forever
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Empty Recycle Bin Confirmation Modal */}
      <AnimatePresence>
        {confirmEmptyBin && onEmptyRecycleBin && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setConfirmEmptyBin(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-rose-500/40 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3.5 bg-rose-50 dark:bg-rose-950/75 border-b border-rose-200 dark:border-rose-500/35 flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 shrink-0">
                  <AlertTriangle className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-rose-950 dark:text-rose-100">Empty Recycle Bin?</h3>
                  <p className="text-[11px] font-semibold text-rose-800 dark:text-rose-200/90">
                    Saare {recycleBin.length} deleted archives permanently hat jayenge
                  </p>
                </div>
              </div>
              <div className="p-4 space-y-3">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Kya aap Recycle Bin ko poori tarah khali karna chahte hain?
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setConfirmEmptyBin(false);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.remove();
                      onEmptyRecycleBin();
                      setConfirmEmptyBin(false);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer"
                  >
                    Yes, Empty Bin
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* Remove from Master / Sub-Master IDs Confirmation Modal */}
      <AnimatePresence>
        {pendingRemoveFromIdsSnap && onRemoveSnapshotFromParties && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setPendingRemoveFromIdsSnap(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] rounded-2xl border border-amber-200 dark:border-amber-500/40 shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-4 bg-amber-50/90 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-500/30 flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
                  <UserMinus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-amber-950 dark:text-amber-100">
                    Remove from Master / Sub-Master IDs?
                  </h3>
                  <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-200/90">
                    Admin ka Archive bilkul safe rahega
                  </p>
                </div>
              </div>
              <div className="p-5 space-y-4">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200 leading-relaxed">
                  Kya aap{' '}
                  <strong className="text-slate-950 dark:text-white">
                    {formatDateDDMMYYYY(pendingRemoveFromIdsSnap.date)}
                  </strong>{' '}
                  ko sabhi Master / Sub-Master / Seller IDs ke Archive se remove karna chahte hain?
                  Admin ke paas yeh data safe rahega aur aap jab chahein{' '}
                  <strong className="text-emerald-700 dark:text-emerald-300">Sync IDs</strong> dabakar
                  wapas de sakte hain.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingRemoveFromIdsSnap(null)}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const target = pendingRemoveFromIdsSnap;
                      setPendingRemoveFromIdsSnap(null);
                      setRemovingSnapId(target.id);
                      try {
                        await onRemoveSnapshotFromParties(target);
                      } finally {
                        setRemovingSnapId((cur) => (cur === target.id ? null : cur));
                      }
                    }}
                    className="px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Yes, Remove from IDs
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
