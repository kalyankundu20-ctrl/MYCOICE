import { AlertTriangle, Check, ChevronDown, ChevronUp, Copy, Eye, RotateCcw, Send } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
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
import {
  clearSentLimitRecord,
  computeIncrementalGroupLimit,
  EMPTY_SENT_LIMIT_RECORD,
  loadSentLimitRecord,
  saveSentLimitRecord,
  SENT_LIMIT_UPDATED_EVENT,
  SentLimitRecord,
} from '../utils/limitDispatchTracker';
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
}

export const SessionLimitOver20Panel = memo(function SessionLimitOver20Panel({
  sessionId,
  date,
  computation,
  agencyWhatsappNumber,
  onPreviewMessage,
}: SessionLimitOver20PanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sentRecord, setSentRecord] = useState<SentLimitRecord>(() =>
    loadSentLimitRecord('bill_over20', date, sessionId)
  );

  useEffect(() => {
    const reload = () => setSentRecord(loadSentLimitRecord('bill_over20', date, sessionId));
    reload();
    window.addEventListener(SENT_LIMIT_UPDATED_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => {
      window.removeEventListener(SENT_LIMIT_UPDATED_EVENT, reload);
      window.removeEventListener('storage', reload);
    };
  }, [date, sessionId]);

  const markSent = useCallback(
    (nextRec: SentLimitRecord) => {
      AppSounds.success();
      saveSentLimitRecord('bill_over20', date, sessionId, nextRec);
      window.setTimeout(() => setSentRecord(nextRec), 150);
    },
    [date, sessionId]
  );

  const resetSent = useCallback(() => {
    AppSounds.tap();
    clearSentLimitRecord('bill_over20', date, sessionId);
    setSentRecord(EMPTY_SENT_LIMIT_RECORD);
  }, [date, sessionId]);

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

    const incremental = computeIncrementalGroupLimit(
      groups,
      waBase,
      prefix,
      sentRecord || EMPTY_SENT_LIMIT_RECORD
    );

    return {
      prefix,
      overLimitTotal: filteredTotal,
      groups,
      numberCount,
      waMessage,
      waUrl,
      incremental,
    };
  }, [computation, sessionId, sentRecord, agencyWhatsappNumber]);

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
      {/* Compact Header Bar */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          AppSounds.tap();
          setExpanded((v) => !v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            AppSounds.tap();
            setExpanded((v) => !v);
          }
        }}
        className={`w-full px-3 py-2 flex items-center justify-between gap-2 cursor-pointer select-none ${
          hasOver20
            ? 'bg-rose-50/90 dark:bg-rose-950/55 hover:bg-rose-100/75 dark:hover:bg-rose-950/75'
            : 'hover:bg-slate-50/90 dark:hover:bg-white/5'
        }`}
      >
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <AlertTriangle
            className={`w-4 h-4 shrink-0 ${
              hasOver20 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          />
          <span
            className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold font-mono-tabular shrink-0 ${SESSION_BADGE_CLASS[sessionId]}`}
          >
            {sessionId}
          </span>
          <span
            className={`text-xs font-extrabold whitespace-nowrap ${
              hasOver20 ? 'text-rose-900 dark:text-rose-100' : 'text-slate-800 dark:text-slate-100'
            }`}
          >
            Limit &gt;{COMBINED_LIMIT_THRESHOLD}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded-md text-[11px] font-mono-tabular font-extrabold shrink-0 ${
              hasOver20
                ? 'bg-rose-600 text-white'
                : 'bg-slate-200/90 dark:bg-white/12 text-slate-700 dark:text-slate-200'
            }`}
          >
            {formatINR(summary.overLimitTotal)}
          </span>
          {hasOver20 && (
            <span className="hidden sm:inline text-[11px] font-semibold text-rose-800/90 dark:text-rose-200/85 truncate">
              ({summary.numberCount} {summary.numberCount === 1 ? 'no' : 'nos'})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasOver20 && summary.incremental.newTotal > 0 && summary.incremental.waUrl && (
            <a
              href={summary.incremental.waUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                markSent(summary.incremental.nextRecord);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Send className="w-3 h-3" />
              <span>
                {summary.incremental.hasSentHistory
                  ? `Send new (${formatINR(summary.incremental.newTotal)})`
                  : 'Send limit'}
              </span>
            </a>
          )}
          {hasOver20 && summary.incremental.newTotal === 0 && summary.incremental.hasSentHistory && (
            <span className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[10.5px] font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 rounded-lg whitespace-nowrap">
              <Check className="w-3 h-3" />
              <span>Sent</span>
            </span>
          )}
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-slate-500 dark:text-slate-300 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-300 shrink-0" />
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
                    onClick={() =>
                      void handleCopy(
                        summary.incremental.hasSentHistory && summary.incremental.newTotal > 0
                          ? summary.incremental.waMessage
                          : summary.waMessage
                      )
                    }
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
                        <span>
                          {summary.incremental.hasSentHistory && summary.incremental.newTotal > 0
                            ? `Copy New (${formatINR(summary.incremental.newTotal)})`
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
                        summary.incremental.hasSentHistory && summary.incremental.newTotal > 0;
                      onPreviewMessage(
                        `${sessionId} Limit >${COMBINED_LIMIT_THRESHOLD}${isNewOnly ? ' (New Only)' : ''}`,
                        isNewOnly
                          ? `New ${formatINR(summary.incremental.newTotal)} (Sent ${formatINR(summary.incremental.alreadySentTotal)})`
                          : `Total ${formatINR(summary.overLimitTotal)} (combined above ${COMBINED_LIMIT_THRESHOLD})`,
                        isNewOnly ? summary.incremental.waMessage : summary.waMessage,
                        isNewOnly ? summary.incremental.waUrl : summary.waUrl
                      );
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg cursor-pointer transition-colors"
                  >
                    <Eye className="w-3 h-3" />
                    <span>Preview</span>
                  </button>

                  {summary.incremental.newTotal > 0 && summary.incremental.waUrl ? (
                    <a
                      href={summary.incremental.waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => markSent(summary.incremental.nextRecord)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors"
                    >
                      <Send className="w-3 h-3" />
                      <span>
                        {summary.incremental.hasSentHistory
                          ? `Send new (${formatINR(summary.incremental.newTotal)})`
                          : 'Send limit'}
                      </span>
                    </a>
                  ) : summary.incremental.hasSentHistory ? (
                    <span className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 rounded-lg">
                      <Check className="w-3 h-3" />
                      <span>Sent ({formatINR(summary.incremental.alreadySentTotal)})</span>
                    </span>
                  ) : null}

                  {summary.incremental.hasSentHistory && (
                    <button
                      type="button"
                      onClick={resetSent}
                      title="Reset sent history to resend full limit"
                      className="inline-flex items-center gap-0.5 px-2 py-1 text-[10.5px] font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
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
