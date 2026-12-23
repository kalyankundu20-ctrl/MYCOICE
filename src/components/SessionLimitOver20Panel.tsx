import { AlertTriangle, Check, ChevronDown, ChevronUp, Copy, Eye, RotateCcw, Send } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  DEFAULT_LIMIT_WHATSAPP,
  formatINR,
  formatLimitGroup,
  normalizePhone,
  round2,
} from '../engine/calculations';
import {
  OverLimitBreakdownGroup,
  SessionComputation,
  SessionId,
} from '../types/ledger';
import { IncrementalLimitDispatch } from '../utils/limitDispatchTracker';
import { AppSounds } from '../utils/sound';

const COMBINED_LIMIT_THRESHOLD = 20;

const SESSION_BADGE_CLASS: Record<SessionId, string> = {
  '1PM': 'bg-indigo-950 text-amber-300',
  '6PM': 'bg-sky-900 text-sky-100',
  '8PM': 'bg-slate-900 text-emerald-300',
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

interface SessionLimitOver20PanelProps {
  sessionId: SessionId;
  date: string;
  computation: SessionComputation;
  agencyWhatsappNumber?: string;
  onPreviewMessage: (title: string, subtitle: string, message: string, waUrl: string) => void;
  overLimitRowCount?: number;
  isOverLimitFilterActive?: boolean;
  onToggleOverLimitFilter?: () => void;
  incrementalLimit?: IncrementalLimitDispatch;
  onDispatchLimit?: () => void;
  onResetSentLimit?: () => void;
}

export const SessionLimitOver20Panel = memo(function SessionLimitOver20Panel({
  sessionId,
  computation,
  agencyWhatsappNumber,
  onPreviewMessage,
  overLimitRowCount = 0,
  isOverLimitFilterActive = false,
  onToggleOverLimitFilter,
  incrementalLimit,
  onDispatchLimit,
  onResetSentLimit,
}: SessionLimitOver20PanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const summary = useMemo(() => {
    const prefix = computation.prefix || (sessionId === '1PM' ? 'M' : sessionId === '6PM' ? 'D' : 'E');
    const groups = (computation.over20Groups ?? []).filter((g) => g.excessQtyPerNum > 0.001);
    const numberCount = groups.reduce((acc, g) => acc + g.count, 0);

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
      computation.waBaseUrl ||
      (computation.waUrl ? computation.waUrl.split('?')[0] : '') ||
      `https://wa.me/${fallbackLimitWaPhone}`;
    const waUrl =
      filteredTotal > 0 && waBase
        ? `${waBase}?text=${encodeURIComponent(waMessage)}`
        : '';

    return {
      prefix,
      overLimitTotal: filteredTotal,
      groups,
      numberCount,
      waMessage,
      waUrl,
    };
  }, [computation, sessionId, agencyWhatsappNumber]);

  const handleCopy = useCallback(async (text: string) => {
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
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }, []);

  const hasOver20 = summary.overLimitTotal > 0;

  return (
    <section
      aria-label={`${sessionId} combined limit above ${COMBINED_LIMIT_THRESHOLD}`}
      className={`rounded-2xl overflow-hidden shadow-xs border transition-colors ${
        hasOver20
          ? 'bg-white dark:bg-slate-900/92 border-rose-300 dark:border-rose-500/45'
          : 'kk-surface-card border-slate-200/90 dark:border-slate-700/60'
      }`}
    >
      {/* Compact Header Bar: Limit >20 toggle + Limit (count) & Send */}
      <div
        className={`w-full px-2 sm:px-3 py-1.5 sm:py-2 flex items-center justify-between gap-1.5 sm:gap-2 ${
          hasOver20
            ? 'bg-rose-50/90 dark:bg-rose-950/55'
            : 'bg-white/70 dark:bg-slate-900/60'
        }`}
      >
        {/* Left: Limit >20 Expandable Toggle Button (no Send button on Limit >20) */}
        <button
          type="button"
          onClick={() => {
            AppSounds.tap();
            setExpanded((v) => !v);
          }}
          className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 py-1 rounded-xl border transition-colors cursor-pointer min-w-0 shrink ${
            hasOver20
              ? 'bg-white/90 dark:bg-rose-950/80 border-rose-200/90 dark:border-rose-500/45 hover:bg-rose-100/70 dark:hover:bg-rose-900/60'
              : 'bg-slate-50/90 dark:bg-white/8 border-slate-200/90 dark:border-slate-700/70 hover:bg-slate-100/90 dark:hover:bg-white/12'
          }`}
        >
          <AlertTriangle
            className={`w-3.5 h-3.5 shrink-0 ${
              hasOver20 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          />
          <span
            className={`hidden sm:inline-block px-1.5 py-0.5 rounded-md text-[10px] font-extrabold font-mono-tabular shrink-0 ${SESSION_BADGE_CLASS[sessionId]}`}
          >
            {sessionId}
          </span>
          <span
            className={`text-[11px] sm:text-xs font-extrabold whitespace-nowrap ${
              hasOver20 ? 'text-rose-900 dark:text-rose-100' : 'text-slate-800 dark:text-slate-100'
            }`}
          >
            Limit &gt;{COMBINED_LIMIT_THRESHOLD}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-md text-[10.5px] sm:text-[11px] font-mono-tabular font-extrabold shrink-0 ${
              hasOver20
                ? 'bg-rose-600 text-white'
                : 'bg-slate-200/90 dark:bg-white/12 text-slate-700 dark:text-slate-200'
            }`}
          >
            {formatINR(summary.overLimitTotal)}
          </span>
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300 shrink-0" />
          )}
        </button>

        {/* Right: Session Limit (count) Button + Send Button */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {onToggleOverLimitFilter && (
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                onToggleOverLimitFilter();
              }}
              className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-extrabold font-mono-tabular rounded-xl border transition-colors cursor-pointer whitespace-nowrap ${
                isOverLimitFilterActive
                  ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                  : computation.overLimitTotal > 0
                    ? 'bg-white dark:bg-slate-800/90 text-rose-700 dark:text-rose-200 border-rose-300 dark:border-rose-500/45 hover:bg-rose-50 dark:hover:bg-rose-950/60'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>Limit ({formatINR(computation.overLimitTotal)})</span>
            </button>
          )}

          {computation.overLimitTotal > 0 && incrementalLimit && (
            incrementalLimit.newTotal > 0 && incrementalLimit.waUrl ? (
              <a
                href={incrementalLimit.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onDispatchLimit?.()}
                title={
                  incrementalLimit.hasSentHistory
                    ? `Send new limit (${formatINR(incrementalLimit.newTotal)}) on WhatsApp`
                    : `Send limit (${formatINR(incrementalLimit.newTotal)}) on WhatsApp`
                }
                className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 text-[11px] font-extrabold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors whitespace-nowrap shadow-xs"
              >
                <Send className="w-3 h-3 shrink-0" />
                <span>
                  {incrementalLimit.hasSentHistory
                    ? `Send (${formatINR(incrementalLimit.newTotal)})`
                    : 'Send'}
                </span>
              </a>
            ) : incrementalLimit.hasSentHistory ? (
              <div className="inline-flex items-center gap-1">
                <span className="inline-flex items-center gap-0.5 px-2 py-1.5 text-[10.5px] font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 rounded-xl whitespace-nowrap">
                  <Check className="w-3 h-3 shrink-0" />
                  <span>Sent</span>
                </span>
                {onResetSentLimit && (
                  <button
                    type="button"
                    onClick={onResetSentLimit}
                    title="Reset sent limit history to resend"
                    aria-label="Reset sent limit history"
                    className="p-1.5 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : null
          )}
        </div>
      </div>

      {/* Expanded Limit >20 Table & Controls */}
      {expanded && (
        <div className="border-t border-rose-200/80 dark:border-rose-500/30">
          {!hasOver20 ? (
            <div className="px-4 py-5 text-center">
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-200 text-xs font-bold">
                <Check className="w-4 h-4 shrink-0" />
                <span>
                  {sessionId} me sab seller milake {COMBINED_LIMIT_THRESHOLD} ke upar koi number nahi hai
                </span>
              </div>
            </div>
          ) : (
            <div>
              {/* Action Toolbar */}
              <div className="px-3 py-2 bg-rose-50/50 dark:bg-rose-950/35 border-b border-rose-200/70 dark:border-rose-500/25 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-bold text-rose-900 dark:text-rose-200">
                  {sessionId} · {summary.prefix} · Total {formatINR(summary.overLimitTotal)} ({summary.numberCount}{' '}
                  {summary.numberCount === 1 ? 'no' : 'nos'})
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopy(summary.waMessage)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg cursor-pointer transition-colors"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-700 dark:text-emerald-300" />
                        <span className="text-emerald-700 dark:text-emerald-300">Copied</span>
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
                        `${sessionId} Limit >${COMBINED_LIMIT_THRESHOLD}`,
                        `Total ${formatINR(summary.overLimitTotal)} (combined above ${COMBINED_LIMIT_THRESHOLD})`,
                        summary.waMessage,
                        summary.waUrl
                      );
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg cursor-pointer transition-colors"
                  >
                    <Eye className="w-3 h-3" />
                    <span>Preview</span>
                  </button>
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
                  <tbody className="divide-y divide-rose-100 dark:divide-rose-500/20">
                    {summary.groups.map((grp) => {
                      const limitCode = formatGroupLimitCode(summary.prefix, grp);
                      const totalExcess = round2(grp.excessQtyPerNum * grp.count);
                      return (
                        <tr
                          key={grp.id}
                          className="hover:bg-rose-50/50 dark:hover:bg-rose-500/10 transition-colors"
                        >
                          <td className="px-2.5 py-2 text-center border-r border-slate-100 dark:border-slate-800 whitespace-nowrap">
                            <span className="inline-block px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 border border-rose-200 dark:border-rose-400/40 text-rose-800 dark:text-rose-200 font-mono-tabular font-extrabold text-xs">
                              {limitCode}
                            </span>
                          </td>
                          <td className="px-2.5 py-2 text-center font-mono-tabular font-bold text-slate-900 dark:text-slate-100 border-r border-slate-100 dark:border-slate-800 whitespace-nowrap">
                            {grp.startNum === grp.endNum ? (
                              grp.startNum
                            ) : (
                              <span>
                                {grp.startNum}–{grp.endNum}{' '}
                                <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                  ({grp.count})
                                </span>
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-center font-mono-tabular font-bold text-slate-900 dark:text-slate-100 border-r border-slate-100 dark:border-slate-800 whitespace-nowrap">
                            {grp.totalQtyPerNum}
                            <span className="text-[10px] font-semibold text-slate-400">
                              /{COMBINED_LIMIT_THRESHOLD}
                            </span>
                          </td>
                          <td className="px-2 py-2 text-center font-mono-tabular font-extrabold text-rose-700 dark:text-rose-300 border-r border-slate-100 dark:border-slate-800 whitespace-nowrap">
                            +{totalExcess}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              {grp.sellers.map((s) => (
                                <span
                                  key={`${grp.id}-${s.sellerName}`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap"
                                >
                                  <span>{s.sellerName}</span>
                                  <span className="font-mono-tabular text-rose-700 dark:text-rose-300">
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
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
