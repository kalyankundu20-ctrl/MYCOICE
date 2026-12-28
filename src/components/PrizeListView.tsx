import { Check, Copy, Eye, RotateCcw, Search, Send, Trophy } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSellerPrizeDispatches,
  formatDateDDMM,
  formatINR,
} from '../engine/calculations';
import { PrizeListRow, Seller, SessionId } from '../types/ledger';
import { AppSounds } from '../utils/sound';
import { NameFilterOption, NameFilterPopover } from './NameFilterPopover';

interface PrizeListViewProps {
  date: string;
  prizeList: PrizeListRow[];
  sellers: Seller[];
  excludedNames: string[];
  onPreviewMessage: (title: string, subtitle: string, message: string, waUrl: string) => void;
}

const CONFETTI_PIECES = [
  { id: 1, x: '8%', dx: -18, dy: -28, rot: -45, color: '#10b981', delay: 0.02, w: 6, h: 6 },
  { id: 2, x: '15%', dx: 14, dy: -36, rot: 70, color: '#f59e0b', delay: 0.05, w: 8, h: 4 },
  { id: 3, x: '22%', dx: -10, dy: -26, rot: 120, color: '#0f1742', delay: 0.08, w: 5, h: 5 },
  { id: 4, x: '31%', dx: 22, dy: -34, rot: -85, color: '#34d399', delay: 0.03, w: 7, h: 4 },
  { id: 5, x: '40%', dx: -16, dy: -40, rot: 45, color: '#fbbf24', delay: 0.09, w: 6, h: 6 },
  { id: 6, x: '50%', dx: 8, dy: -38, rot: -110, color: '#10b981', delay: 0.04, w: 8, h: 4 },
  { id: 7, x: '58%', dx: -20, dy: -30, rot: 95, color: '#38bdf8', delay: 0.07, w: 5, h: 5 },
  { id: 8, x: '67%', dx: 18, dy: -36, rot: -60, color: '#f59e0b', delay: 0.03, w: 7, h: 4 },
  { id: 9, x: '75%', dx: -12, dy: -32, rot: 130, color: '#10b981', delay: 0.06, w: 6, h: 6 },
  { id: 10, x: '83%', dx: 16, dy: -28, rot: -40, color: '#fbbf24', delay: 0.02, w: 8, h: 4 },
  { id: 11, x: '90%', dx: -14, dy: -34, rot: 80, color: '#34d399', delay: 0.08, w: 5, h: 5 },
  { id: 12, x: '26%', dx: 12, dy: 26, rot: -90, color: '#fbbf24', delay: 0.1, w: 5, h: 5 },
  { id: 13, x: '46%', dx: -14, dy: 28, rot: 65, color: '#10b981', delay: 0.06, w: 6, h: 4 },
  { id: 14, x: '64%', dx: 15, dy: 24, rot: -75, color: '#38bdf8', delay: 0.09, w: 5, h: 5 },
  { id: 15, x: '80%', dx: -10, dy: 26, rot: 115, color: '#f59e0b', delay: 0.05, w: 6, h: 4 },
];

function useAnimatedValue(target: number, triggerKey: number, durationMs = 680): number {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (target <= 0) {
      setDisplay(0);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      // Ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(target * eased));
      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        setDisplay(target);
      }
    };

    setDisplay(0);
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [target, triggerKey, durationMs]);

  return display;
}

function getRankBadgeClass(rank: string): string {
  const r = rank.toLowerCase();
  if (r.startsWith('1'))
    return 'bg-amber-100 dark:bg-amber-400/20 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-400/45';
  if (r.startsWith('2'))
    return 'bg-emerald-100 dark:bg-emerald-400/20 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-400/45';
  if (r.startsWith('3'))
    return 'bg-sky-100 dark:bg-sky-400/20 text-sky-900 dark:text-sky-200 border-sky-300 dark:border-sky-400/45';
  return 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-600/80';
}

export const PrizeListView = memo(function PrizeListView({
  date,
  prizeList,
  sellers,
  excludedNames,
  onPreviewMessage,
}: PrizeListViewProps) {
  const [sessionFilter, setSessionFilter] = useState<'ALL' | SessionId>('ALL');
  const [selectedNames, setSelectedNames] = useState<Set<string> | null>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [revealKey, setRevealKey] = useState(1);
  const [copiedSellerKey, setCopiedSellerKey] = useState<string | null>(null);
  const prevPrizeSignatureRef = useRef<string>('');

  const visiblePrizeList = prizeList;

  const displayedExcludedNames = useMemo(
    () => excludedNames.map((n) => n.trim().toUpperCase()).filter(Boolean),
    [excludedNames]
  );

  const nameFilterOptions = useMemo<NameFilterOption[]>(() => {
    const map = new Map<string, { label: string; count: number; total: number }>();
    for (const p of visiblePrizeList) {
      if (sessionFilter !== 'ALL' && p.time !== sessionFilter) continue;
      const key = p.name.trim().toUpperCase();
      const prev = map.get(key);
      if (prev) {
        prev.count += 1;
        prev.total += p.total;
      } else {
        map.set(key, { label: p.name, count: 1, total: p.total });
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, info]) => ({
        key,
        label: info.label,
        meta: `${info.count} · ${formatINR(info.total)}`,
      }));
  }, [visiblePrizeList, sessionFilter]);

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return visiblePrizeList.filter((row) => {
      if (sessionFilter !== 'ALL' && row.time !== sessionFilter) return false;
      if (selectedNames !== null && !selectedNames.has(row.name.trim().toUpperCase())) return false;
      if (q) {
        return (
          row.name.toLowerCase().includes(q) ||
          row.number.toLowerCase().includes(q) ||
          row.rank.toLowerCase().includes(q) ||
          row.item.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [visiblePrizeList, sessionFilter, selectedNames, deferredSearch]);

  useEffect(() => {
    setVisibleLimit(120);
  }, [sessionFilter, selectedNames, deferredSearch]);

  const totals = useMemo(() => {
    let prize = 0;
    let vc = 0;
    let svc = 0;
    let total = 0;
    for (let i = 0; i < filtered.length; i++) {
      const r = filtered[i];
      prize += r.prize;
      vc += r.vc;
      svc += r.svc;
      total += r.total;
    }
    return { prize, vc, svc, total };
  }, [filtered]);

  // Trigger celebratory reveal animation + ascending chime when prizeList appears or updates
  const prizeSignature = useMemo(() => {
    if (visiblePrizeList.length === 0) return '';
    const first = visiblePrizeList[0]?.id || '';
    const last = visiblePrizeList[visiblePrizeList.length - 1]?.id || '';
    return `${visiblePrizeList.length}:${first}:${last}:${totals.total}`;
  }, [visiblePrizeList, totals.total]);

  useEffect(() => {
    if (visiblePrizeList.length > 0 && prizeSignature !== prevPrizeSignatureRef.current) {
      prevPrizeSignatureRef.current = prizeSignature;
      setRevealKey((k) => k + 1);
      AppSounds.prizeReveal();
    } else if (visiblePrizeList.length === 0) {
      prevPrizeSignatureRef.current = '';
    }
  }, [visiblePrizeList.length, prizeSignature]);

  const animatedGrandTotal = useAnimatedValue(totals.total, revealKey);
  const animatedCount = useAnimatedValue(filtered.length, revealKey, 480);

  const sellerDispatches = useMemo(
    () =>
      computeSellerPrizeDispatches(
        filtered,
        sellers,
        date,
        sessionFilter === 'ALL' ? undefined : sessionFilter
      ),
    [filtered, sellers, date, sessionFilter]
  );

  const handleCopyPrizeMessage = async (sellerKey: string, message: string) => {
    try {
      await navigator.clipboard.writeText(message);
    } catch {
      const el = document.createElement('textarea');
      el.value = message;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    AppSounds.success();
    setCopiedSellerKey(sellerKey);
    window.setTimeout(() => {
      setCopiedSellerKey((curr) => (curr === sellerKey ? null : curr));
    }, 1600);
  };

  const handleReplayReveal = () => {
    AppSounds.prizeReveal();
    setRevealKey((k) => k + 1);
  };

  return (
    <div className="space-y-3">
      {/* Animated Prize Reveal Hero Banner */}
      <AnimatePresence mode="wait">
        {visiblePrizeList.length > 0 && (
          <motion.div
            key={`banner-${revealKey}`}
            initial={{ opacity: 0, y: -10, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
            className="relative overflow-hidden kk-brand-gradient text-white rounded-2xl px-4 py-3.5 shadow-sm"
          >
            {/* Contained confetti burst */}
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
              {CONFETTI_PIECES.map((c) => (
                <motion.span
                  key={`${revealKey}-${c.id}`}
                  initial={{
                    opacity: 0,
                    x: 0,
                    y: 0,
                    scale: 0.4,
                    rotate: 0,
                  }}
                  animate={{
                    opacity: [0, 1, 1, 0],
                    x: c.dx * 2.2,
                    y: c.dy * 1.4,
                    scale: [0.4, 1.15, 0.9, 0.5],
                    rotate: c.rot,
                  }}
                  transition={{
                    duration: 1.15,
                    delay: c.delay,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  style={{
                    position: 'absolute',
                    left: c.x,
                    top: '50%',
                    width: c.w,
                    height: c.h,
                    backgroundColor: c.color,
                    borderRadius: c.w === c.h ? '9999px' : '2px',
                  }}
                />
              ))}
            </div>

            <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <motion.div
                  initial={{ scale: 0.5, rotate: -18 }}
                  animate={{ scale: [0.5, 1.15, 1], rotate: [-18, 6, 0] }}
                  transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                  className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0"
                >
                  <Trophy className="w-5 h-5 text-amber-300" />
                </motion.div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-bold tracking-tight text-white">
                      Prize List Revealed
                    </span>
                  </div>
                  <p className="text-xs font-medium text-indigo-100/90 mt-0.5 font-mono-tabular">
                    {animatedCount} {filtered.length === 1 ? 'winning ticket' : 'winning tickets'} matched
                    {sessionFilter !== 'ALL' ? ` • ${sessionFilter}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 ml-auto">
                <div className="text-right">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-200/90">
                    Total Prize Payout
                  </div>
                  <motion.div
                    initial={{ scale: 0.92 }}
                    animate={{ scale: 1 }}
                    transition={{ duration: 0.35, delay: 0.15 }}
                    className="text-lg sm:text-xl font-bold font-mono-tabular text-emerald-300 leading-tight"
                  >
                    {formatINR(animatedGrandTotal)}
                  </motion.div>
                </div>

                <button
                  type="button"
                  onClick={handleReplayReveal}
                  title="Replay prize reveal animation"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white bg-white/10 hover:bg-white/20 border border-white/15 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Replay</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header & Filters */}
      <div className="kk-surface-card rounded-2xl px-3.5 py-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700/70 rounded-xl">
            {(['ALL', '1PM', '6PM', '8PM'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setSessionFilter(s);
                }}
                className={`px-2.5 py-1 text-xs font-bold rounded-lg cursor-pointer transition-colors ${
                  sessionFilter === s
                    ? 'bg-white dark:bg-white/14 text-[var(--kk-brand)] dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {s === 'ALL' ? 'All' : s}
              </button>
            ))}
          </div>

          <NameFilterPopover
            title="Name"
            options={nameFilterOptions}
            selectedKeys={selectedNames}
            onChange={setSelectedNames}
            variant="toolbar-light"
            align="left"
          />

          <div className="relative flex-1 min-w-[130px] sm:flex-initial">
            <Search className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search number..."
              className="h-9 sm:h-auto pl-8 pr-2.5 py-1 sm:py-1.5 text-base sm:text-xs font-medium text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-700 rounded-xl w-full sm:w-48 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)]"
            />
          </div>
        </div>

        {displayedExcludedNames.length > 0 && (
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Excluded: <span className="font-bold text-slate-950 dark:text-white">{displayedExcludedNames.join(', ')}</span>
          </div>
        )}
      </div>

      {/* Seller-Wise Send Prize Links */}
      {sellerDispatches.length > 0 && (
        <section
          aria-label="Seller-wise send prize links"
          className="kk-surface-card rounded-2xl overflow-hidden"
        >
          <div className="px-3.5 py-2.5 kk-table-head text-white flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Send className="w-3.5 h-3.5 text-emerald-300" />
              <span className="text-xs sm:text-sm font-bold tracking-tight">
                Seller-Wise Send Prize
              </span>
              {sessionFilter !== 'ALL' && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-white/15 rounded-md">
                  {sessionFilter}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold font-mono-tabular text-indigo-100">
              {sellerDispatches.length} {sellerDispatches.length === 1 ? 'seller' : 'sellers'}
            </span>
          </div>

          <div className="p-2.5 bg-slate-50/60 dark:bg-slate-950/35 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {sellerDispatches.map((d) => {
              const isCopied = copiedSellerKey === d.sellerKey;
              return (
                <div
                  key={d.sellerKey}
                  className="kk-cv-card bg-white dark:bg-slate-900/85 border border-slate-200/90 dark:border-slate-700/70 rounded-xl px-3 py-2.5 flex items-center justify-between gap-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-emerald-300/80"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-400/35 text-emerald-800 dark:text-emerald-300 font-extrabold font-mono-tabular text-[11px] flex items-center justify-center shrink-0">
                      {d.time}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-950 dark:text-white truncate">
                          {d.name}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 font-mono-tabular shrink-0">
                          ({d.ticketCount})
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-xs font-extrabold font-mono-tabular text-emerald-700 dark:text-emerald-300">
                          {formatINR(d.total)}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-400 truncate">
                          · {d.time} Total
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={d.waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => AppSounds.success()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap"
                      title={`Send ${d.time} ${d.name} Prize List on WhatsApp`}
                    >
                      <Send className="w-3 h-3" />
                      <span>Send {d.time}</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => handleCopyPrizeMessage(d.sellerKey, d.waMessage)}
                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-transparent dark:border-slate-700/70 transition-colors cursor-pointer"
                      title={`Copy ${d.time} ${d.name} prize message`}
                    >
                      {isCopied ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        onPreviewMessage(
                          `${d.time} - ${d.name} Prize List`,
                          `Date: ${formatDateDDMM(date)} · ${d.ticketCount} winning • ${formatINR(d.total)}`,
                          d.waMessage,
                          d.waUrl
                        );
                      }}
                      className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-transparent dark:border-slate-700/70 transition-colors cursor-pointer"
                      title={`Preview ${d.time} ${d.name} prize message`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Single-Screen Prize List Table (TIME to TOTAL — 100% Fit on One Screen) */}
      <div className="kk-surface-card rounded-2xl overflow-hidden">
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 text-emerald-50 text-[8.5px] sm:text-xs font-bold uppercase tracking-[-0.02em] sm:tracking-[0.03em] whitespace-nowrap">
              <th className="w-[7.5%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">TIME</th>
              <th className="w-[14.5%] px-0.5 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">NAME</th>
              <th className="w-[14%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">NUMBER</th>
              <th className="w-[8%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">RANK</th>
              <th className="w-[9%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">ITEM</th>
              <th className="w-[12.5%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">PRIZE</th>
              <th className="w-[9.5%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">VC</th>
              <th className="w-[8.5%] px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10">SVC</th>
              <th className="w-[16.5%] px-0.5 sm:px-3 py-2.5 sm:py-3 text-center">TOTAL</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/80 dark:divide-slate-700/45 text-slate-950 dark:text-slate-100 text-[12px] sm:text-[15px] font-mono-tabular">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center font-sans text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-400">
                  No winning tickets matched yet.
                </td>
              </tr>
            ) : (
              filtered.slice(0, visibleLimit).map((row, idx) => {
                const animateRow = filtered.length <= 15;
                const nameLen = row.name.trim().length;
                const nameSizeClass =
                  nameLen >= 10
                    ? 'text-[9px] sm:text-[14px] tracking-[-0.04em] sm:tracking-normal'
                    : nameLen >= 8
                      ? 'text-[10px] sm:text-[14.5px] tracking-[-0.03em] sm:tracking-normal'
                      : nameLen >= 7
                        ? 'text-[11px] sm:text-[14.5px] tracking-[-0.02em] sm:tracking-normal'
                        : 'text-[12px] sm:text-[15px]';
                const prizeStr = formatINR(row.prize);
                const vcStr = formatINR(row.vc);
                const svcStr = formatINR(row.svc);
                const totalStr = formatINR(row.total);
                const prizeSizeClass =
                  prizeStr.length >= 7
                    ? 'text-[9.5px] sm:text-[14.5px]'
                    : prizeStr.length >= 6
                      ? 'text-[10.5px] sm:text-[15px]'
                      : 'text-[12px] sm:text-[15px]';
                const vcSizeClass =
                  vcStr.length >= 6
                    ? 'text-[9.5px] sm:text-[14.5px]'
                    : vcStr.length >= 5
                      ? 'text-[10.5px] sm:text-[15px]'
                      : 'text-[12px] sm:text-[15px]';
                const svcSizeClass =
                  svcStr.length >= 5
                    ? 'text-[10px] sm:text-[14.5px]'
                    : 'text-[12px] sm:text-[15px]';
                const totalSizeClass =
                  totalStr.length >= 8
                    ? 'text-[10px] sm:text-[15px]'
                    : totalStr.length >= 7
                      ? 'text-[11px] sm:text-[15.5px]'
                      : 'text-[12.5px] sm:text-[15.5px]';
                const cells = (
                  <>
                    <td className="px-0 sm:px-2 py-2.5 sm:py-3 text-center font-sans font-bold text-[11px] sm:text-[14px] text-slate-600 dark:text-slate-300 border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                      {row.time}
                    </td>
                    <td
                      className={`px-0.5 sm:px-2 py-2.5 sm:py-3 text-center font-sans font-extrabold text-slate-950 dark:text-white border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap leading-tight ${nameSizeClass}`}
                    >
                      <span className="block truncate sm:overflow-visible whitespace-nowrap">
                        {row.name}
                      </span>
                    </td>
                    <td className="px-0 sm:px-2 py-2.5 sm:py-3 text-center text-[13px] sm:text-[15.5px] font-extrabold text-[var(--kk-brand)] dark:text-sky-300 border-r border-slate-200/70 dark:border-slate-700/45 tracking-[-0.02em] sm:tracking-normal whitespace-nowrap">
                      {row.number}
                    </td>
                    <td className="px-0 sm:px-2 py-2.5 sm:py-3 text-center font-sans font-bold border-r border-slate-200/70 dark:border-slate-700/45">
                      <span
                        className={`inline-block px-1 sm:px-2 py-0.5 rounded border text-[10.5px] sm:text-[13px] leading-tight ${getRankBadgeClass(
                          row.rank
                        )}`}
                      >
                        {row.rank}
                      </span>
                    </td>
                    <td className="px-0 sm:px-2 py-2.5 sm:py-3 text-center text-[13px] sm:text-[15.5px] font-extrabold text-slate-800 dark:text-slate-200 border-r border-slate-200/70 dark:border-slate-700/45 whitespace-nowrap">
                      {row.item}
                    </td>
                    <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center font-bold border-r border-slate-200/70 dark:border-slate-700/45 tracking-[-0.03em] sm:tracking-normal whitespace-nowrap ${prizeSizeClass}`}>
                      {prizeStr}
                    </td>
                    <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center font-bold border-r border-slate-200/70 dark:border-slate-700/45 tracking-[-0.03em] sm:tracking-normal whitespace-nowrap ${vcSizeClass}`}>
                      {vcStr}
                    </td>
                    <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center font-bold border-r border-slate-200/70 dark:border-slate-700/45 tracking-[-0.03em] sm:tracking-normal whitespace-nowrap ${svcSizeClass}`}>
                      {svcStr}
                    </td>
                    <td className={`px-0.5 sm:px-3 py-2.5 sm:py-3 text-center font-extrabold text-emerald-700 dark:text-emerald-300 tracking-[-0.03em] sm:tracking-normal whitespace-nowrap ${totalSizeClass}`}>
                      {totalStr}
                    </td>
                  </>
                );

                const rowSurfaceClass = `${
                  idx % 2 === 1
                    ? 'bg-slate-50/70 dark:bg-slate-800/35'
                    : 'bg-white dark:bg-slate-900/45'
                } hover:bg-emerald-50/45 dark:hover:bg-emerald-500/15 align-middle`;

                if (!animateRow) {
                  return (
                    <tr key={row.id} className={`kk-cv-row ${rowSurfaceClass}`}>
                      {cells}
                    </tr>
                  );
                }

                return (
                  <motion.tr
                    key={`${revealKey}-${row.id}`}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.32,
                      delay: Math.min(idx * 0.04, 0.55),
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className={rowSurfaceClass}
                  >
                    {cells}
                  </motion.tr>
                );
              })
            )}
          </tbody>
          {filtered.length > 0 && (() => {
            const sumPrize = formatINR(totals.prize);
            const sumVc = formatINR(totals.vc);
            const sumSvc = formatINR(totals.svc);
            const sumTotal = formatINR(totals.total);
            const footSize = (s: string, big = false) =>
              s.length >= 8
                ? 'text-[8.5px] sm:text-[14.5px]'
                : s.length >= 7
                  ? 'text-[9.5px] sm:text-[15px]'
                  : s.length >= 6
                    ? 'text-[10.5px] sm:text-[15px]'
                    : big
                      ? 'text-[12px] sm:text-[15.5px]'
                      : 'text-[11.5px] sm:text-[15px]';
            return (
              <tfoot>
                <tr className="bg-slate-100 dark:bg-[#0D1A32] font-extrabold font-mono-tabular text-slate-950 dark:text-white border-t border-slate-200 dark:border-slate-700/70 align-middle">
                  <td colSpan={5} className="px-1.5 sm:px-3 py-2.5 sm:py-3 font-sans text-[11.5px] sm:text-[14.5px] text-center border-r border-slate-200 dark:border-slate-700/60 truncate">
                    TOTAL ({filtered.length})
                  </td>
                  <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-slate-200 dark:border-slate-700/60 tracking-[-0.04em] sm:tracking-normal whitespace-nowrap ${footSize(sumPrize)}`}>
                    {sumPrize}
                  </td>
                  <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-slate-200 dark:border-slate-700/60 tracking-[-0.04em] sm:tracking-normal whitespace-nowrap ${footSize(sumVc)}`}>
                    {sumVc}
                  </td>
                  <td className={`px-0 sm:px-2 py-2.5 sm:py-3 text-center border-r border-slate-200 dark:border-slate-700/60 tracking-[-0.04em] sm:tracking-normal whitespace-nowrap ${footSize(sumSvc)}`}>
                    {sumSvc}
                  </td>
                  <td className={`px-0.5 sm:px-3 py-2.5 sm:py-3 text-center text-emerald-800 dark:text-emerald-300 tracking-[-0.04em] sm:tracking-normal whitespace-nowrap ${footSize(sumTotal, true)}`}>
                    {sumTotal}
                  </td>
                </tr>
              </tfoot>
            );
          })()}
        </table>
        {filtered.length > visibleLimit && (
          <div className="px-3 py-2.5 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-200 dark:border-slate-700/60 flex flex-wrap items-center justify-center gap-2">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 font-mono-tabular">
              Showing {visibleLimit} of {filtered.length} winning tickets
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((cur) => cur + 200)}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 text-xs font-bold text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              Show +200 more
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(filtered.length)}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white cursor-pointer"
            >
              Show All ({filtered.length})
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
