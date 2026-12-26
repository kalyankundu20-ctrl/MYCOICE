import {
  AlertTriangle,
  ArrowDown,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Eraser,
  Pencil,
  Plus,
  Redo2,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  memo,
  type ReactNode,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computeRowQtyAndRange,
  formatINR,
  formatSessionRowsForCopy,
  getRangeEndInt,
  normalizeSessionItem,
  pad5,
  parsePastedTicketText,
  round2,
} from '../engine/calculations';
import {
  ComputedTicketRow,
  SessionComputation,
  SessionId,
  TicketEntryRow,
} from '../types/ledger';
import { AppSounds } from '../utils/sound';
import {
  clearSentLimitRecord,
  computeIncrementalSessionLimit,
  EMPTY_SENT_LIMIT_RECORD,
  loadSentLimitRecord,
  saveSentLimitRecord,
  SentLimitRecord,
} from '../utils/limitDispatchTracker';
import { SessionLimitOver20Panel } from './SessionLimitOver20Panel';
import { TicketAiScannerModal } from './TicketAiScannerModal';
import type { AiScannerAuthContext } from '../services/aiTicketScanner';

type EditableColKey = 'name' | 'item' | 'start' | 'end' | 'qtyOverride';
const EDITABLE_COLS: EditableColKey[] = [
  'name',
  'item',
  'start',
  'end',
  'qtyOverride',
];

interface CellCoord {
  rowIdx: number;
  colIdx: number;
}

interface RowMetric {
  rowIdx: number;
  top: number;
  bottom: number;
}

interface ColMetric {
  colIdx: number;
  left: number;
  right: number;
}

interface SheetGeometry {
  rows: RowMetric[];
  cols: ColMetric[];
}

interface OverlayBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const VIRTUAL_ROW_THRESHOLD = 45;
const DEFAULT_VIRTUAL_ROW_HEIGHT = 44;
const VIRTUAL_OVERSCAN = 28;
const VIRTUAL_STEP_ROWS = 12;

function findRowMetric(rows: RowMetric[], rowIdx: number): RowMetric | undefined {
  if (rows.length === 0) return undefined;
  const firstIdx = rows[0].rowIdx;
  const offset = rowIdx - firstIdx;
  if (offset >= 0 && offset < rows.length && rows[offset].rowIdx === rowIdx) {
    return rows[offset];
  }
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const m = rows[mid];
    if (m.rowIdx === rowIdx) return m;
    if (m.rowIdx < rowIdx) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

function computeBoxFromGeometry(
  geom: SheetGeometry,
  anchor: CellCoord,
  focus: CellCoord
): OverlayBoxRect | null {
  if (geom.rows.length === 0) return null;
  const minRow = Math.min(anchor.rowIdx, focus.rowIdx);
  const maxRow = Math.max(anchor.rowIdx, focus.rowIdx);
  const minCol = Math.min(anchor.colIdx, focus.colIdx);
  const maxCol = Math.max(anchor.colIdx, focus.colIdx);
  const firstMounted = geom.rows[0];
  const lastMounted = geom.rows[geom.rows.length - 1];
  if (maxRow < firstMounted.rowIdx || minRow > lastMounted.rowIdx) return null;
  const topRow = findRowMetric(geom.rows, minRow) || firstMounted;
  const bottomRow = findRowMetric(geom.rows, maxRow) || lastMounted;
  const leftCol = geom.cols[minCol];
  const rightCol = geom.cols[maxCol];
  if (!topRow || !bottomRow || !leftCol || !rightCol) return null;
  return {
    left: leftCol.left,
    top: topRow.top,
    width: Math.max(4, rightCol.right - leftCol.left),
    height: Math.max(4, bottomRow.bottom - topRow.top),
  };
}

interface FastCellInputProps {
  value: string;
  debounceMs: number;
  disabled?: boolean;
  type?: 'text' | 'number';
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  list?: string;
  dataRowField?: string;
  ariaLabel: string;
  placeholder?: string;
  className: string;
  transform?: (raw: string) => string;
  normalizeOnBlur?: (raw: string) => string;
  shouldImmediateFlush?: (nextVal: string, prevVal: string) => boolean;
  onCommit: (nextVal: string, prevVal: string) => void;
  onFocus: () => void;
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

const FastCellInput = memo(function FastCellInput({
  value,
  debounceMs,
  disabled,
  type = 'text',
  inputMode,
  list,
  dataRowField,
  ariaLabel,
  placeholder,
  className,
  transform,
  normalizeOnBlur,
  shouldImmediateFlush,
  onCommit,
  onFocus,
  onPaste,
  onKeyDown,
}: FastCellInputProps) {
  const [localValue, setLocalValue] = useState(value);
  const focusedRef = useRef(false);
  const pendingRef = useRef<{ next: string; prev: string } | null>(null);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (!focusedRef.current && pendingRef.current === null) {
      setLocalValue(value);
    }
  }, [value]);

  const flushNow = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    if (pending) {
      pendingRef.current = null;
      onCommitRef.current(pending.next, pending.prev);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      if (pendingRef.current) {
        const p = pendingRef.current;
        pendingRef.current = null;
        onCommitRef.current(p.next, p.prev);
      }
    };
  }, []);

  return (
    <input
      type={type}
      disabled={disabled}
      inputMode={inputMode}
      list={list}
      data-row-field={dataRowField}
      aria-label={ariaLabel}
      value={localValue}
      placeholder={placeholder}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize={inputMode === 'numeric' || inputMode === 'decimal' ? 'off' : 'characters'}
      spellCheck={false}
      enterKeyHint="next"
      onFocus={(e) => {
        focusedRef.current = true;
        onFocus();
        const inputEl = e.currentTarget;
        // Defer full-cell selection by 1 tick so iOS Safari doesn't override it with start-of-text caret
        window.setTimeout(() => {
          if (document.activeElement === inputEl && inputEl.value.length > 0) {
            try {
              inputEl.setSelectionRange(0, inputEl.value.length);
            } catch {
              inputEl.select();
            }
          }
        }, 0);
      }}
      onBlur={() => {
        focusedRef.current = false;
        if (normalizeOnBlur) {
          const normalized = normalizeOnBlur(localValue);
          if (normalized !== localValue) {
            setLocalValue(normalized);
            pendingRef.current = { next: normalized, prev: localValue };
          }
        }
        flushNow();
      }}
      onChange={(e) => {
        if (disabled) return;
        const prevVal = localValue;
        const nextVal = transform ? transform(e.target.value) : e.target.value;
        setLocalValue(nextVal);
        if (debounceMs <= 0 || (shouldImmediateFlush && shouldImmediateFlush(nextVal, prevVal))) {
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          pendingRef.current = null;
          onCommitRef.current(nextVal, prevVal);
          return;
        }
        pendingRef.current = { next: nextVal, prev: prevVal };
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          const pending = pendingRef.current;
          if (pending) {
            pendingRef.current = null;
            onCommitRef.current(pending.next, pending.prev);
          }
        }, debounceMs);
      }}
      onPaste={(e) => {
        flushNow();
        onPaste?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          flushNow();
        }
        onKeyDown?.(e);
      }}
      className={`select-text ${className}`}
    />
  );
});

const toUpperTransform = (v: string) => v.toUpperCase();
const digits5Transform = (v: string) => v.replace(/\D/g, '').slice(0, 5);
const qtyNumericTransform = (v: string) => v.replace(/[^\d.]/g, '');
const flushOnFiveDigits = (next: string, prev: string) => next.length === 5 && prev.length < 5;

interface VirtualSheetRowProps {
  row: ComputedTicketRow;
  visibleIdx: number;
  sessionId: SessionId;
  sessionDefaultItem: string;
  readOnly: boolean;
  allowReadOnlyRangeDrag?: boolean;
  commitDelayMs: number;
  isRowSelected: boolean;
  isPastedRow: boolean;
  isPastedTop: boolean;
  isPastedBottom: boolean;
  isActiveSearchMatch: boolean;
  isOtherSearchMatch: boolean;
  isMasterPortalRow: boolean;
  nextVisibleRowId: string | null;
  nameOptionNodes: ReactNode;
  onToggleCheckbox: (rowId: string, visibleIdx: number, shiftKey: boolean) => void;
  onCellTouchStart: (visibleIdx: number, colIdx: number, e: React.TouchEvent<HTMLTableCellElement>) => void;
  onCellMouseDown: (visibleIdx: number, colIdx: number, e: React.MouseEvent<HTMLTableCellElement>) => void;
  onCellFocus: (visibleIdx: number, colIdx: number) => void;
  onReadOnlyCellTap: (visibleIdx: number, colIdx: number) => void;
  onUpdateRow: (rowId: string, patch: Partial<TicketEntryRow>) => void;
  onSmartPaste: (e: React.ClipboardEvent<HTMLInputElement>, rowId: string) => void;
  onFocusField: (selector: string) => void;
  onInspectOverLimit: (row: ComputedTicketRow) => void;
  onRequestDeleteRow: (row: ComputedTicketRow) => void;
}

const VirtualSheetTableRow = memo(function VirtualSheetTableRow({
  row,
  visibleIdx,
  sessionId,
  sessionDefaultItem,
  readOnly,
  allowReadOnlyRangeDrag = false,
  commitDelayMs,
  isRowSelected,
  isPastedRow,
  isPastedTop,
  isPastedBottom,
  isActiveSearchMatch,
  isOtherSearchMatch,
  isMasterPortalRow,
  nextVisibleRowId,
  nameOptionNodes,
  onToggleCheckbox,
  onCellTouchStart,
  onCellMouseDown,
  onCellFocus,
  onReadOnlyCellTap,
  onUpdateRow,
  onSmartPaste,
  onFocusField,
  onInspectOverLimit,
  onRequestDeleteRow,
}: VirtualSheetRowProps) {
  const isAutofilled = row.name.trim() === '' && row.resolvedName !== '';
  const enableReadOnlyDrag = readOnly && allowReadOnlyRangeDrag;
  const readOnlyCellDragStyle = enableReadOnlyDrag
    ? ({ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' } as React.CSSProperties)
    : undefined;
  const readOnlyCellDragClass = enableReadOnlyDrag ? 'select-none cursor-cell' : '';
  const readOnlyInputBlockClass = enableReadOnlyDrag ? 'pointer-events-none select-none' : '';
  const pastedQtyClass = !isPastedRow
    ? 'border-r border-slate-200/70 dark:border-slate-700/55'
    : [
        'border-l-2 border-l-blue-600 dark:border-l-cyan-400 border-r-2 border-r-blue-600 dark:border-r-cyan-400 bg-blue-50/55 dark:bg-cyan-500/18',
        isPastedTop ? 'border-t-2 border-t-blue-600 dark:border-t-cyan-400' : '',
        isPastedBottom ? 'border-b-2 border-b-blue-600 dark:border-b-cyan-400' : '',
      ]
        .filter(Boolean)
        .join(' ');

  const qtyDisplay =
    row.qtyOverride !== '' ? row.qtyOverride : row.qty ? String(row.qty) : '';

  return (
    <tr
      data-row-id={row.id}
      data-row-idx={visibleIdx}
      className={`${
        isActiveSearchMatch
          ? 'bg-amber-100/95 dark:bg-amber-500/30 ring-2 ring-inset ring-amber-500 dark:ring-amber-400'
          : isOtherSearchMatch
            ? 'bg-amber-50/85 dark:bg-amber-500/16 ring-1 ring-inset ring-amber-300 dark:ring-amber-400/50'
            : isRowSelected
              ? 'bg-blue-50/90 dark:bg-sky-500/24'
              : row.statusType === 'overlimit'
                ? 'bg-rose-50/75 dark:bg-rose-950/60 hover:bg-rose-50 dark:hover:bg-rose-900/55'
                : isMasterPortalRow
                  ? visibleIdx % 2 === 1
                    ? 'bg-teal-100/55 dark:bg-[#113542]/95 hover:bg-teal-100/80 dark:hover:bg-[#144152]'
                    : 'bg-teal-50/75 dark:bg-[#0D2B36]/95 hover:bg-teal-100/65 dark:hover:bg-[#113847]'
                  : visibleIdx % 2 === 1
                    ? 'bg-slate-50/60 dark:bg-[#12203A]/92 hover:bg-indigo-50/35 dark:hover:bg-sky-500/15'
                    : 'bg-white dark:bg-[#0B1528]/92 hover:bg-indigo-50/35 dark:hover:bg-sky-500/15'
      }`}
    >
      <td
        className={`p-0.5 text-center border-r border-slate-200/70 dark:border-slate-700/55 ${
          isMasterPortalRow ? 'border-l-[3px] border-l-teal-500 dark:border-l-teal-400' : ''
        }`}
      >
        <input
          type="checkbox"
          aria-label={`Select row ${row.rowIndex + 2}`}
          checked={isRowSelected}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheckbox(row.id, visibleIdx, e.shiftKey);
          }}
          onChange={() => {}}
          className="kk-sheet-checkbox w-4 h-4 accent-blue-600 cursor-pointer align-middle"
        />
      </td>

      <td className="hidden sm:table-cell px-0.5 py-2 sm:py-2.5 text-center border-r border-slate-200/70 dark:border-slate-700/55 text-[11px] sm:text-[13px] font-semibold font-mono-tabular text-slate-600 dark:text-slate-400">
        {sessionId}
      </td>

      <td
        data-cell-row={visibleIdx}
        data-cell-col={0}
        onTouchStart={(e) => onCellTouchStart(visibleIdx, 0, e)}
        onMouseDown={(e) => onCellMouseDown(visibleIdx, 0, e)}
        onClick={enableReadOnlyDrag ? () => onReadOnlyCellTap(visibleIdx, 0) : undefined}
        style={readOnlyCellDragStyle}
        className={`relative p-0.5 sm:px-1.5 sm:py-1 border-r border-slate-200/70 dark:border-slate-700/55 align-middle ${readOnlyCellDragClass}`}
      >
        <div className="relative min-h-[34px] sm:min-h-[36px] flex items-center overflow-hidden">
          {(() => {
            const displayName = row.name || (isAutofilled ? `↳ ${row.resolvedName}` : '');
            const nameLen = displayName.length;
            const mobileNameSize =
              nameLen >= 10
                ? 'text-[8.5px] tracking-[-0.03em]'
                : nameLen >= 7
                  ? 'text-[9.5px] tracking-[-0.02em]'
                  : 'text-[11px]';
            return (
              <span
                aria-hidden="true"
                className={`block w-full px-0.5 sm:px-3.5 py-1 text-center ${mobileNameSize} sm:text-xs sm:tracking-normal leading-[1.2] whitespace-nowrap overflow-hidden text-ellipsis pointer-events-none ${
                  isAutofilled
                    ? isMasterPortalRow
                      ? 'text-teal-700/80 dark:text-teal-300/80 font-semibold'
                      : 'text-slate-400 dark:text-sky-300/75 font-semibold'
                    : row.name
                      ? isMasterPortalRow
                        ? 'text-teal-900 dark:text-teal-200 font-extrabold'
                        : 'text-slate-900 dark:text-white font-extrabold'
                      : 'text-slate-400 dark:text-slate-500 font-medium'
                }`}
              >
                {displayName}
              </span>
            );
          })()}
          {!readOnly && (
            <>
              <select
                aria-label={`Row ${row.rowIndex + 2} Seller Name`}
                value={row.name}
                onFocus={() => onCellFocus(visibleIdx, 0)}
                onChange={(e) => onUpdateRow(row.id, { name: e.target.value })}
                className="absolute inset-0 w-full h-full opacity-0 text-[16px] sm:text-sm rounded-md cursor-pointer"
              >
                <option value="">{isAutofilled ? `↳ ${row.resolvedName}` : ''}</option>
                {nameOptionNodes}
              </select>
              <ChevronDown className="hidden sm:block w-3.5 h-3.5 text-slate-400 dark:text-slate-500 pointer-events-none absolute right-1 top-1/2 -translate-y-1/2" />
            </>
          )}
        </div>
      </td>

      <td
        data-cell-row={visibleIdx}
        data-cell-col={1}
        onTouchStart={(e) => onCellTouchStart(visibleIdx, 1, e)}
        onMouseDown={(e) => onCellMouseDown(visibleIdx, 1, e)}
        onClick={enableReadOnlyDrag ? () => onReadOnlyCellTap(visibleIdx, 1) : undefined}
        style={readOnlyCellDragStyle}
        className={`relative p-0 sm:px-1 sm:py-1 border-r border-slate-200/70 dark:border-slate-700/55 ${readOnlyCellDragClass}`}
      >
        <div className="ios-compact-wrap">
          <FastCellInput
            disabled={readOnly}
            debounceMs={commitDelayMs}
            list={readOnly ? undefined : `item-options-${sessionId}`}
            ariaLabel={`Row ${row.rowIndex + 2} Item`}
            value={row.item}
            placeholder={sessionDefaultItem}
            transform={toUpperTransform}
            normalizeOnBlur={(raw) =>
              normalizeSessionItem(raw, sessionDefaultItem.replace(/[^A-Z]/gi, '') || 'M', false)
            }
            onFocus={() => onCellFocus(visibleIdx, 1)}
            onCommit={(nextVal) =>
              onUpdateRow(row.id, {
                item: normalizeSessionItem(
                  nextVal,
                  sessionDefaultItem.replace(/[^A-Z]/gi, '') || 'M',
                  false
                ),
                qtyOverride: '',
                rangeOverride: '',
              })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onFocusField(`input[data-row-field="table-start-${row.id}"]`);
              }
            }}
            onPaste={(e) => onSmartPaste(e, row.id)}
            className={`ios-compact-input w-full px-0 sm:px-1 py-1.5 sm:py-2 text-center text-xs sm:text-sm font-bold font-mono-tabular uppercase text-slate-800 dark:text-teal-200 placeholder:text-slate-300 dark:placeholder:text-slate-600 bg-transparent focus:bg-blue-50/70 dark:focus:bg-sky-500/20 rounded-md focus:outline-none disabled:opacity-90 ${readOnlyInputBlockClass}`}
          />
        </div>
      </td>

      <td
        data-cell-row={visibleIdx}
        data-cell-col={2}
        onTouchStart={(e) => onCellTouchStart(visibleIdx, 2, e)}
        onMouseDown={(e) => onCellMouseDown(visibleIdx, 2, e)}
        onClick={enableReadOnlyDrag ? () => onReadOnlyCellTap(visibleIdx, 2) : undefined}
        style={readOnlyCellDragStyle}
        className={`relative p-0 sm:px-1 sm:py-1 border-r border-slate-200/70 dark:border-slate-700/55 ${readOnlyCellDragClass}`}
      >
        <div className="ios-compact-wrap">
          <FastCellInput
            disabled={readOnly}
            debounceMs={commitDelayMs}
            inputMode="numeric"
            dataRowField={`table-start-${row.id}`}
            ariaLabel={`Row ${row.rowIndex + 2} Start Number`}
            value={row.start}
            placeholder="00000"
            transform={digits5Transform}
            shouldImmediateFlush={flushOnFiveDigits}
            onFocus={() => onCellFocus(visibleIdx, 2)}
            onCommit={(nextVal, prevVal) => {
              onUpdateRow(row.id, {
                start: nextVal,
                qtyOverride: '',
                rangeOverride: '',
              });
              if (nextVal.length === 5 && prevVal.length < 5) {
                onFocusField(`input[data-row-field="table-end-${row.id}"]`);
              }
            }}
            onPaste={(e) => onSmartPaste(e, row.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onFocusField(`input[data-row-field="table-end-${row.id}"]`);
              }
            }}
            className={`ios-compact-input w-full px-0.5 sm:px-1 py-1.5 sm:py-2 text-center text-xs sm:text-sm font-bold font-mono-tabular text-slate-900 dark:text-white placeholder:text-slate-300 dark:placeholder:text-slate-600 bg-transparent focus:bg-slate-50 dark:focus:bg-sky-500/20 rounded-md focus:outline-none disabled:opacity-90 ${readOnlyInputBlockClass}`}
          />
        </div>
      </td>

      <td
        data-cell-row={visibleIdx}
        data-cell-col={3}
        onTouchStart={(e) => onCellTouchStart(visibleIdx, 3, e)}
        onMouseDown={(e) => onCellMouseDown(visibleIdx, 3, e)}
        onClick={enableReadOnlyDrag ? () => onReadOnlyCellTap(visibleIdx, 3) : undefined}
        style={readOnlyCellDragStyle}
        className={`relative p-0 sm:px-1 sm:py-1 border-r border-slate-200/70 dark:border-slate-700/55 ${readOnlyCellDragClass}`}
      >
        <div className="ios-compact-wrap">
          <FastCellInput
            disabled={readOnly}
            debounceMs={commitDelayMs}
            inputMode="numeric"
            dataRowField={`table-end-${row.id}`}
            ariaLabel={`Row ${row.rowIndex + 2} End Number`}
            value={row.end}
            placeholder="-"
            transform={digits5Transform}
            onFocus={() => onCellFocus(visibleIdx, 3)}
            onCommit={(nextVal) =>
              onUpdateRow(row.id, {
                end: nextVal,
                qtyOverride: '',
                rangeOverride: '',
              })
            }
            onPaste={(e) => onSmartPaste(e, row.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && nextVisibleRowId) {
                e.preventDefault();
                onFocusField(`input[data-row-field="table-start-${nextVisibleRowId}"]`);
              }
            }}
            className={`ios-compact-input w-full px-0.5 sm:px-1 py-1.5 sm:py-2 text-center text-xs sm:text-sm font-bold font-mono-tabular text-slate-900 dark:text-slate-100 placeholder:text-slate-300 dark:placeholder:text-slate-500 bg-transparent focus:bg-slate-50 dark:focus:bg-sky-500/20 rounded-md focus:outline-none disabled:opacity-90 ${readOnlyInputBlockClass}`}
          />
        </div>
      </td>

      <td
        data-cell-row={visibleIdx}
        data-cell-col={4}
        onTouchStart={(e) => onCellTouchStart(visibleIdx, 4, e)}
        onMouseDown={(e) => onCellMouseDown(visibleIdx, 4, e)}
        onClick={enableReadOnlyDrag ? () => onReadOnlyCellTap(visibleIdx, 4) : undefined}
        style={readOnlyCellDragStyle}
        className={`relative p-0 sm:px-1 sm:py-1 ${pastedQtyClass} ${readOnlyCellDragClass}`}
      >
        <div className="ios-compact-wrap">
          <FastCellInput
            type="text"
            inputMode="decimal"
            disabled={readOnly}
            debounceMs={commitDelayMs}
            ariaLabel={`Row ${row.rowIndex + 2} Qty`}
            value={qtyDisplay}
            placeholder="0"
            transform={qtyNumericTransform}
            onFocus={() => onCellFocus(visibleIdx, 4)}
            onCommit={(nextVal) => onUpdateRow(row.id, { qtyOverride: nextVal })}
            className={`ios-compact-input w-full px-0.5 sm:px-1.5 py-1.5 sm:py-2 text-center text-xs sm:text-sm font-bold font-mono-tabular text-slate-950 dark:text-cyan-200 placeholder:text-slate-400 dark:placeholder:text-slate-600 bg-transparent focus:bg-blue-50/70 dark:focus:bg-sky-500/20 rounded-md focus:outline-none disabled:opacity-90 ${readOnlyInputBlockClass}`}
          />
        </div>
      </td>

      <td
        title={row.limitStatus || undefined}
        className="px-0.5 sm:px-1.5 py-1.5 sm:py-2 border-r border-slate-200/70 dark:border-slate-700/55 text-[10px] sm:text-xs font-mono-tabular text-center align-middle"
      >
        {row.statusType === 'ok' &&
          (row.overLimitBreakdowns && row.overLimitBreakdowns.length > 0 ? (
            <button
              type="button"
              onClick={() => onInspectOverLimit(row)}
              className="inline-flex items-center justify-center gap-0.5 font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap cursor-pointer hover:opacity-80"
              title="Tap to see per-seller breakdown"
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>OK</span>
            </button>
          ) : (
            <span className="inline-flex items-center justify-center gap-0.5 font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>OK</span>
            </span>
          ))}
        {row.statusType === 'warning' && (
          <span className="inline-flex items-center justify-center gap-0.5 font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>OK</span>
          </span>
        )}
        {row.statusType === 'invalid' && (
          <span className="font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">Invalid</span>
        )}
        {row.statusType === 'overlimit' && (
          <button
            type="button"
            onClick={() => onInspectOverLimit(row)}
            className="w-full text-center cursor-pointer hover:opacity-75"
            title="Tap to see all sellers who contributed to over-limit"
          >
            {row.limitStatus.split('\n').map((line, idx) => (
              <span
                key={idx}
                className="block whitespace-nowrap font-extrabold text-slate-950 dark:text-rose-200 tracking-[-0.02em] leading-[1.35]"
              >
                {line}
              </span>
            ))}
          </button>
        )}
      </td>

      <td className="p-0 text-center align-middle">
        {!readOnly && (
          <button
            type="button"
            onClick={() => onRequestDeleteRow(row)}
            title="Delete row"
            aria-label="Delete row"
            className="w-full h-8 inline-flex items-center justify-center rounded-md text-rose-500/80 dark:text-rose-400/85 hover:text-rose-600 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          </button>
        )}
      </td>
    </tr>
  );
});

function buildTicketDupKey(
  name: string,
  item: string,
  start: string,
  end: string
): string {
  const rawStart = String(start || '').replace(/\D/g, '');
  if (!rawStart) return '';
  const cleanName = String(name || '').trim().toUpperCase();
  const cleanItem = String(item || '').trim().toUpperCase();
  const rawEnd = String(end || '').replace(/\D/g, '');
  const startInt = parseInt(rawStart, 10);
  if (Number.isFinite(startInt) && startInt >= 0 && startInt <= 99999) {
    const normStart = pad5(startInt);
    const normEnd = rawEnd
      ? pad5(getRangeEndInt(startInt, rawEnd, 0))
      : normStart;
    return `${cleanName}|${cleanItem}|${normStart}|${normEnd}`;
  }
  return `${cleanName}|${cleanItem}|${rawStart}|${rawEnd || rawStart}`;
}

export interface TeamPreviewEntryLike {
  name: string;
  item: string;
  start: string;
  end: string;
  qty?: number;
}

interface SessionSheetViewProps {
  sessionId: SessionId;
  date?: string;
  computation: SessionComputation;
  rawRows: TicketEntryRow[];
  availableNames: string[];
  itemOptions: string[];
  limitThreshold: number;
  highlightedRowIds?: string[];
  onDismissPasteHighlight?: () => void;
  canUndo: boolean;
  onUndo: () => void;
  canRedo: boolean;
  onRedo: () => void;
  onUpdateRow: (rowId: string, patch: Partial<TicketEntryRow>) => void;
  onDeleteRow: (rowId: string) => void;
  onDeleteRows: (rowIds: string[]) => void;
  onClearCells: (targets: Array<{ rowId: string; fields: EditableColKey[] }>) => void;
  onBatchPatchRows: (patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }>) => void;
  onAddRows: (count: number) => void;
  onQuickAddEntry: (entry: Omit<TicketEntryRow, 'id'>) => void;
  onBulkAddEntries: (entries: Array<Omit<TicketEntryRow, 'id'>>, targetRowId?: string) => void;
  onClearSession: () => void;
  onPreviewMessage: (title: string, subtitle: string, message: string, waUrl: string) => void;
  lockedPartyName?: string;
  hideLimitDispatch?: boolean;
  readOnly?: boolean;
  allowReadOnlyRangeDrag?: boolean;
  lockNotice?: ReactNode;
  teamExistingRows?: TeamPreviewEntryLike[];
  highlightMasterPortalRows?: boolean;
  agencyWhatsappNumber?: string;
  enableAiScanner?: boolean;
  aiScannerAuth?: AiScannerAuthContext;
}

const SESSION_ACCENT: Record<
  SessionId,
  { badgeBg: string; badgeText: string; label: string }
> = {
  '1PM': {
    badgeBg: 'bg-amber-400/20 border-amber-300/40',
    badgeText: 'text-amber-200',
    label: '1PM Morning',
  },
  '6PM': {
    badgeBg: 'bg-sky-400/20 border-sky-300/40',
    badgeText: 'text-sky-200',
    label: '6PM Day',
  },
  '8PM': {
    badgeBg: 'bg-violet-400/20 border-violet-300/40',
    badgeText: 'text-violet-200',
    label: '8PM Evening',
  },
};

export const SessionSheetView = memo(function SessionSheetView({
  sessionId,
  date = 'live',
  computation,
  availableNames,
  itemOptions,
  limitThreshold,
  highlightedRowIds,
  onDismissPasteHighlight,
  canUndo,
  onUndo,
  canRedo,
  onRedo,
  onUpdateRow,
  onDeleteRow,
  onDeleteRows,
  onClearCells,
  onBatchPatchRows,
  onAddRows,
  onQuickAddEntry,
  onBulkAddEntries,
  onClearSession,
  onPreviewMessage,
  lockedPartyName,
  hideLimitDispatch = false,
  readOnly = false,
  allowReadOnlyRangeDrag = false,
  lockNotice,
  teamExistingRows,
  highlightMasterPortalRows = false,
  agencyWhatsappNumber,
  enableAiScanner = false,
  aiScannerAuth,
}: SessionSheetViewProps) {
  // Fit-to-screen table view so ALL columns stay visible cleanly
  const viewMode = 'table' as 'table' | 'cards';
  const [aiScannerOpen, setAiScannerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [searchShowContext, setSearchShowContext] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchSlotRef = useRef<HTMLDivElement>(null);
  const stickySearchBarRef = useRef<HTMLDivElement>(null);
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [isScrolledPastSearch, setIsScrolledPastSearch] = useState(false);
  const [searchPinMetrics, setSearchPinMetrics] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  }>({ top: 0, left: 0, width: 0, height: 56 });
  const preFocusScrollTopRef = useRef<number>(0);
  const preFocusSlotOffsetRef = useRef<number>(0);
  const lockedSearchScrollTopRef = useRef<number>(0);
  const searchFocusGuardUntilRef = useRef<number>(0);
  const userScrollingDuringSearchRef = useRef<boolean>(false);
  const searchGuardTimersRef = useRef<number[]>([]);
  const isSearchFocusedRef = useRef<boolean>(false);
  isSearchFocusedRef.current = isSearchFocused;
  const [statusFilter, setStatusFilter] = useState<'all' | 'overlimit'>('all');
  const [inspectedOverLimitRow, setInspectedOverLimitRow] =
    useState<ComputedTicketRow | null>(null);
  const [pendingDeleteConfirm, setPendingDeleteConfirm] = useState<{
    mode: 'single' | 'bulk';
    rowIds: string[];
    summary: string;
  } | null>(null);

  // Google Sheets-style Selection State
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [rangeSelectMode, setRangeSelectMode] = useState(false);
  const [showSelectionHandles, setShowSelectionHandles] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkEditValue, setBulkEditValue] = useState('');
  const lastCheckedIdxRef = useRef<number | null>(null);
  const [rangeAnchor, setRangeAnchor] = useState<CellCoord | null>(null);
  const [rangeFocus, setRangeFocus] = useState<CellCoord | null>(null);
  const rangeAnchorRef = useRef<CellCoord | null>(null);
  const rangeFocusRef = useRef<CellCoord | null>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const cardListRef = useRef<HTMLDivElement>(null);
  const selectionBoxRef = useRef<HTMLDivElement>(null);
  const topLeftHandleRef = useRef<HTMLSpanElement>(null);
  const bottomRightHandleRef = useRef<HTMLSpanElement>(null);
  const dragGeometryRef = useRef<SheetGeometry | null>(null);
  const [overlayRect, setOverlayRect] = useState<OverlayBoxRect | null>(null);
  const isMouseDraggingRef = useRef(false);
  const isHandleDraggingRef = useRef(false);
  const [isTouchDragging, setIsTouchDragging] = useState(false);
  // Virtualization state driven by the outer page scroller (zero frozen boxes, quantized for 0-re-render smooth scrolling)
  const [virtualRange, setVirtualRange] = useState<{ startIdx: number; endIdx: number }>({
    startIdx: 0,
    endIdx: 60,
  });
  const virtualRangeRef = useRef<{ startIdx: number; endIdx: number }>(virtualRange);
  virtualRangeRef.current = virtualRange;
  const [visibleCardsLimit, setVisibleCardsLimit] = useState(80);
  const scrollRafRef = useRef<number | null>(null);
  const suppressFocusAnchorRef = useRef(false);
  const lastTouchInteractionAtRef = useRef<number>(0);
  const longPressActivatedAtRef = useRef<number>(0);
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchPointRef = useRef<{ x: number; y: number } | null>(null);
  const captureSheetGeometryRef = useRef<() => SheetGeometry | null>(() => null);
  const syncOuterVirtualWindowRef = useRef<(scrollRootEl?: HTMLElement | null) => void>(() => {});
  const dragMetaRef = useRef<{
    anchorRow: number;
    anchorCol: number;
    startFocusCol: number;
    startX: number;
    startY: number;
    grabOffsetX: number;
    grabOffsetY: number;
    singleColLock: boolean;
    hasMoved: boolean;
  } | null>(null);

  rangeAnchorRef.current = rangeAnchor;
  rangeFocusRef.current = rangeFocus;

  const captureSheetGeometry = useCallback((): SheetGeometry | null => {
    const container = tableContainerRef.current;
    const tbody = tbodyRef.current;
    if (!container || !tbody) return null;
    const containerRect = container.getBoundingClientRect();
    const rowEls = tbody.querySelectorAll<HTMLTableRowElement>('tr[data-row-idx]');
    if (rowEls.length === 0) return null;

    const rows: RowMetric[] = [];
    for (let i = 0; i < rowEls.length; i++) {
      const tr = rowEls[i];
      const r = tr.getBoundingClientRect();
      rows.push({
        rowIdx: Number(tr.dataset.rowIdx),
        top: r.top - containerRect.top,
        bottom: r.bottom - containerRect.top,
      });
    }

    const firstRow = rowEls[0];
    const cols: ColMetric[] = [];
    for (let c = 0; c < EDITABLE_COLS.length; c++) {
      const td = firstRow.querySelector<HTMLElement>(`td[data-cell-col="${c}"]`);
      if (!td) continue;
      const r = td.getBoundingClientRect();
      cols.push({
        colIdx: c,
        left: r.left - containerRect.left,
        right: r.right - containerRect.left,
      });
    }
    if (cols.length === 0) return null;
    return { rows, cols };
  }, []);
  captureSheetGeometryRef.current = captureSheetGeometry;

  // Copy & Paste State
  const [pastePanelOpen, setPastePanelOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [copiedBanner, setCopiedBanner] = useState(false);
  const [pasteFeedback, setPasteFeedback] = useState('');
  const [topCopyPasteBanner, setTopCopyPasteBanner] = useState<{
    mode: 'copy' | 'paste';
    rows: number;
    qty: number;
    detail?: string;
  } | null>(null);
  const [pendingPasteConfirm, setPendingPasteConfirm] = useState<{
    allEntries: Array<Omit<TicketEntryRow, 'id'>>;
    uniqueEntries: Array<Omit<TicketEntryRow, 'id'>>;
    duplicateEntries: Array<Omit<TicketEntryRow, 'id'>>;
    targetRowId?: string;
    fromBulkBox?: boolean;
    sampleLabel: string;
  } | null>(null);
  const pasteTextareaRef = useRef<HTMLTextAreaElement>(null);

  const sumEntriesQty = useCallback((entries: Array<Omit<TicketEntryRow, 'id'>>) => {
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      const calc = computeRowQtyAndRange({ id: '', ...entries[i] });
      if (Number.isFinite(calc.qty)) {
        total += calc.qty;
      }
    }
    return Math.round(total * 100) / 100;
  }, []);

  const existingTicketDupKeys = useMemo(() => {
    const keys = new Set<string>();
    for (let i = 0; i < computation.rows.length; i++) {
      const r = computation.rows[i];
      if (!r || r.statusType === 'empty') continue;
      const k = buildTicketDupKey(r.resolvedName || r.name, r.item, r.start, r.end);
      if (k) keys.add(k);
    }
    if (Array.isArray(teamExistingRows)) {
      for (let i = 0; i < teamExistingRows.length; i++) {
        const t = teamExistingRows[i];
        if (!t) continue;
        const k = buildTicketDupKey(t.name, t.item, t.start, t.end);
        if (k) keys.add(k);
      }
    }
    return keys;
  }, [computation.rows, teamExistingRows]);

  const sessionPrefix =
    (computation.prefix || (sessionId === '1PM' ? 'M' : sessionId === '6PM' ? 'D' : 'E'))
      .trim()
      .toUpperCase() || 'M';
  const sessionDefaultItem = `${sessionPrefix}5`;
  const sessionItemOptions = useMemo(() => {
    const primary = ['5', '10', '15', '20'].map((n) => `${sessionPrefix}${n}`);
    const extras = itemOptions
      .map((opt) => opt.trim().toUpperCase())
      .filter(
        (opt) =>
          opt.startsWith(sessionPrefix) &&
          !primary.includes(opt) &&
          !/^S\d+$/i.test(opt)
      );
    return [...primary, ...extras];
  }, [itemOptions, sessionPrefix]);

  // Quick Entry Bar State
  const [qName, setQName] = useState(lockedPartyName || '');
  const [qItem, setQItem] = useState(sessionDefaultItem);
  const [qStart, setQStart] = useState('');
  const [qEnd, setQEnd] = useState('');
  const quickStartRef = useRef<HTMLInputElement>(null);
  const quickEndRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (lockedPartyName) {
      setQName(lockedPartyName);
    }
  }, [lockedPartyName]);

  // Clear stale selection and column filter when switching between 1PM / 6PM / 8PM
  useEffect(() => {
    setQItem(sessionDefaultItem);
    setSelectedRowIds(new Set());
    setRangeSelectMode(false);
    setBulkEditOpen(false);
    setBulkEditValue('');
    setRangeAnchor(null);
    setRangeFocus(null);
    setPendingPasteConfirm(null);
    setTopCopyPasteBanner(null);
    lastCheckedIdxRef.current = null;
  }, [sessionId, sessionDefaultItem]);

  // Live preview of Quick Entry count as soon as Item + Start (+ End) are typed — BEFORE tapping "+ Add Entry"
  const quickEntryPreview = useMemo(() => {
    const startTrim = qStart.trim();
    if (!startTrim) return null;
    const effectiveItem = normalizeSessionItem(qItem, sessionPrefix, true);
    const calc = computeRowQtyAndRange({
      id: '__quick_preview__',
      name: qName,
      item: effectiveItem,
      start: startTrim,
      end: qEnd.trim(),
      qtyOverride: '',
      rangeOverride: '',
    });
    if (calc.qty <= 0 && calc.range <= 0) return null;
    return {
      item: effectiveItem,
      qty: calc.qty,
      range: calc.range,
      multiplier: calc.itemMultiplier,
      startLabel: calc.startNumInt !== null ? pad5(calc.startNumInt) : startTrim,
      endLabel: calc.rangeEndInt !== null ? pad5(calc.rangeEndInt) : null,
    };
  }, [qName, qItem, qStart, qEnd, sessionPrefix]);

  useEffect(() => {
    let dragRaf: number | null = null;

    const stopDragRaf = () => {
      if (dragRaf !== null) {
        window.cancelAnimationFrame(dragRaf);
        dragRaf = null;
      }
    };

    const cancelLongPress = () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      touchStartPosRef.current = null;
    };

    const resolveRowFromLocalY = (
      rows: RowMetric[],
      effY: number,
      currRowIdx: number
    ): number => {
      const last = rows.length - 1;
      if (last < 0) return currRowIdx;
      if (last === 0) return rows[0].rowIdx;
      const currMetric = findRowMetric(rows, currRowIdx);
      // 5px hysteresis band around current row stops micro-tremor jitter at borders
      if (currMetric && effY >= currMetric.top - 5 && effY <= currMetric.bottom + 5) {
        return currMetric.rowIdx;
      }
      if (effY <= rows[0].top) return rows[0].rowIdx;
      if (effY >= rows[last].bottom) return rows[last].rowIdx;

      // Binary search over monotonically increasing mounted row tops
      let lo = 0;
      let hi = last;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const m = rows[mid];
        if (effY < m.top) {
          hi = mid - 1;
        } else if (effY > m.bottom) {
          lo = mid + 1;
        } else {
          return m.rowIdx;
        }
      }
      const clampedIdx = Math.max(0, Math.min(last, lo));
      return rows[clampedIdx].rowIdx;
    };

    const resolveColFromLocalX = (
      cols: ColMetric[],
      effX: number,
      currColIdx: number
    ): number => {
      const last = cols.length - 1;
      if (last <= 0) return 0;
      const clampedCurr = Math.max(0, Math.min(last, currColIdx));
      const currMetric = cols[clampedCurr];
      if (effX >= currMetric.left - 6 && effX <= currMetric.right + 6) {
        return clampedCurr;
      }
      if (effX <= cols[0].left) return 0;
      if (effX >= cols[last].right) return last;
      for (let i = 0; i < cols.length; i++) {
        if (effX <= cols[i].right) return i;
      }
      return last;
    };

    const stepDragFrame = () => {
      dragRaf = null;
      if (!isHandleDraggingRef.current && !isMouseDraggingRef.current) return;
      const pt = lastTouchPointRef.current;
      const container = tableContainerRef.current;
      let geom = dragGeometryRef.current;
      const meta = dragMetaRef.current;
      const anchor = rangeAnchorRef.current;
      if (!pt || !container || !geom || !meta || !anchor) return;

      const { x, y } = pt;
      const containerRect = container.getBoundingClientRect();
      const localX = x - containerRect.left;
      const localY = y - containerRect.top;

      // Refresh cached row geometry whenever dragging nears/passes current virtual window edges
      if (
        geom.rows.length > 0 &&
        (localY >= geom.rows[geom.rows.length - 1].bottom - 44 ||
          localY <= geom.rows[0].top + 44)
      ) {
        const freshGeom = captureSheetGeometryRef.current();
        if (freshGeom && freshGeom.rows.length > 0) {
          dragGeometryRef.current = freshGeom;
          geom = freshGeom;
        }
      }

      if (!meta.hasMoved) {
        if (Math.hypot(x - meta.startX, y - meta.startY) >= 5) {
          meta.hasMoved = true;
        }
      }

      if (meta.hasMoved) {
        const effX = localX - meta.grabOffsetX;
        const effY = localY - meta.grabOffsetY;
        const currFocus = rangeFocusRef.current || {
          rowIdx: meta.anchorRow,
          colIdx: meta.startFocusCol,
        };

        const targetRow = resolveRowFromLocalY(geom.rows, effY, currFocus.rowIdx);

        let targetCol = meta.startFocusCol;
        const startColMetric = geom.cols[meta.startFocusCol];
        if (meta.singleColLock && startColMetric) {
          // Generous +-24px corridor around the starting column so vertical thumb drag never jumps sideways
          const withinCorridor =
            effX >= startColMetric.left - 24 && effX <= startColMetric.right + 24;
          if (!withinCorridor && Math.abs(x - meta.startX) >= 30) {
            targetCol = resolveColFromLocalX(geom.cols, effX, currFocus.colIdx);
          }
        } else {
          targetCol = resolveColFromLocalX(geom.cols, effX, currFocus.colIdx);
        }

        if (targetRow !== currFocus.rowIdx || targetCol !== currFocus.colIdx) {
          const nextFocus = { rowIdx: targetRow, colIdx: targetCol };
          rangeFocusRef.current = nextFocus;

          // Instantaneous GPU-composited DOM box move before React even reconciles
          const boxEl = selectionBoxRef.current;
          const nextBox = computeBoxFromGeometry(geom, anchor, nextFocus);
          if (boxEl && nextBox) {
            boxEl.style.transform = `translate3d(${nextBox.left}px, ${nextBox.top}px, 0)`;
            boxEl.style.width = `${nextBox.width}px`;
            boxEl.style.height = `${nextBox.height}px`;
          }

          setRangeFocus(nextFocus);
        }
      }

      // Smooth phase-locked edge auto-scroll in the exact same 60fps RAF loop
      const visibleViewportH = Math.min(
        window.innerHeight,
        window.visualViewport?.height || window.innerHeight
      );
      const bottomEdge = visibleViewportH - 128;
      const topEdge = 92;
      let scrollDelta = 0;

      if (y > bottomEdge) {
        const ratio = Math.min(1, (y - bottomEdge) / 84);
        scrollDelta = Math.round(3 + ratio * ratio * 15);
      } else if (y < topEdge) {
        const ratio = Math.min(1, (topEdge - y) / 76);
        scrollDelta = -Math.round(3 + ratio * ratio * 15);
      }

      if (scrollDelta !== 0) {
        const scrollRoot = tableContainerRef.current?.closest(
          '[data-kk-scroll-root="true"]'
        ) as HTMLElement | null;
        if (scrollRoot) {
          scrollRoot.scrollTop += scrollDelta;
          syncOuterVirtualWindowRef.current(scrollRoot);
        } else {
          window.scrollBy(0, scrollDelta);
          syncOuterVirtualWindowRef.current(null);
        }
        const freshAfterScroll = captureSheetGeometryRef.current();
        if (freshAfterScroll && freshAfterScroll.rows.length > 0) {
          dragGeometryRef.current = freshAfterScroll;
        }
        dragRaf = window.requestAnimationFrame(stepDragFrame);
      }
    };

    const scheduleDragFrame = (x: number, y: number) => {
      lastTouchPointRef.current = { x, y };
      if (dragRaf === null) {
        dragRaf = window.requestAnimationFrame(stepDragFrame);
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (!isHandleDraggingRef.current && !isMouseDraggingRef.current) return;
      scheduleDragFrame(e.clientX, e.clientY);
    };

    const handleTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      if (isHandleDraggingRef.current) {
        e.preventDefault();
        scheduleDragFrame(touch.clientX, touch.clientY);
        return;
      }
      if (touchStartPosRef.current && longPressTimerRef.current !== null) {
        const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
        const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
        if (dx > 8 || dy > 8) {
          cancelLongPress();
        }
      }
    };

    const handleEnd = (e?: Event) => {
      if (e && e.type.startsWith('touch')) {
        lastTouchInteractionAtRef.current = performance.now();
      }
      const wasDragging = isHandleDraggingRef.current || isMouseDraggingRef.current;
      const justLongPressed = performance.now() - longPressActivatedAtRef.current < 900;
      cancelLongPress();
      stopDragRaf();
      isMouseDraggingRef.current = false;
      isHandleDraggingRef.current = false;
      dragMetaRef.current = null;
      dragGeometryRef.current = null;
      lastTouchPointRef.current = null;
      document.documentElement.style.overscrollBehaviorY = '';
      if (wasDragging || justLongPressed) {
        suppressFocusAnchorRef.current = true;
        window.setTimeout(() => {
          suppressFocusAnchorRef.current = false;
        }, 480);
        if (wasDragging) {
          setIsTouchDragging(false);
        }
      } else {
        suppressFocusAnchorRef.current = false;
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('mouseup', handleEnd);
    window.addEventListener('touchend', handleEnd);
    window.addEventListener('touchcancel', handleEnd);
    return () => {
      cancelLongPress();
      stopDragRaf();
      document.documentElement.style.overscrollBehaviorY = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('mouseup', handleEnd);
      window.removeEventListener('touchend', handleEnd);
      window.removeEventListener('touchcancel', handleEnd);
    };
  }, []);

  // Play limit alert sound if over-limit total rises
  const prevOverLimitRef = useRef(computation.overLimitTotal);
  useEffect(() => {
    if (computation.overLimitTotal > prevOverLimitRef.current) {
      AppSounds.limitAlert();
    }
    prevOverLimitRef.current = computation.overLimitTotal;
  }, [computation.overLimitTotal]);

  const theme = SESSION_ACCENT[sessionId];

  const parsedPasteRows = useMemo(
    () =>
      parsePastedTicketText(pasteText, {
        defaultName: qName,
        defaultItem: normalizeSessionItem(qItem, sessionPrefix, true),
        knownNames: availableNames,
        forcePrefix: sessionPrefix,
      }),
    [pasteText, qName, qItem, availableNames, sessionPrefix]
  );

  const parsedPasteTotalQty = useMemo(
    () => sumEntriesQty(parsedPasteRows),
    [parsedPasteRows, sumEntriesQty]
  );

  const showPasteNotice = useCallback((msg: string) => {
    setPasteFeedback(msg);
    window.setTimeout(() => {
      setPasteFeedback((curr) => (curr === msg ? '' : curr));
    }, 2800);
  }, []);

  const focusField = useCallback((selector: string) => {
    const immediate = document.querySelector<HTMLInputElement>(selector);
    if (immediate) {
      immediate.focus();
      return;
    }
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>(selector);
      el?.focus();
    });
  }, []);
  const focusFieldStable = focusField;

  const onUpdateRowRef = useRef(onUpdateRow);
  onUpdateRowRef.current = onUpdateRow;
  const onUpdateRowStable = useCallback(
    (rowId: string, patch: Partial<TicketEntryRow>) => {
      onUpdateRowRef.current(rowId, patch);
    },
    []
  );

  const handleInspectOverLimitRow = useCallback((row: ComputedTicketRow) => {
    AppSounds.tap();
    setInspectedOverLimitRow(row);
  }, []);

  const handleRequestDeleteSingleRow = useCallback((row: ComputedTicketRow) => {
    if (readOnly) return;
    const labelParts = [
      row.resolvedName || row.name || 'Blank row',
      row.item || '',
      row.start ? (row.end ? `${row.start}-${row.end}` : row.start) : '',
      row.qty > 0 ? `Qty ${row.qty}` : '',
    ].filter(Boolean);
    AppSounds.warning();
    setPendingDeleteConfirm({
      mode: 'single',
      rowIds: [row.id],
      summary: labelParts.join(' · '),
    });
  }, [readOnly]);

  const handleCellInputFocusStable = useCallback((visibleIdx: number, colIdx: number) => {
    if (
      suppressFocusAnchorRef.current ||
      isHandleDraggingRef.current ||
      isMouseDraggingRef.current ||
      performance.now() - longPressActivatedAtRef.current < 450
    ) {
      return;
    }
    const coord = { rowIdx: visibleIdx, colIdx };
    rangeAnchorRef.current = coord;
    rangeFocusRef.current = coord;
    setSelectedRowIds((prev) => (prev.size > 0 ? new Set() : prev));
    // Hide corner drag handles during direct single-cell typing so adjacent boxes stay 100% tappable
    setShowSelectionHandles(false);
    setRangeAnchor(coord);
    setRangeFocus(coord);
  }, []);

  const handleReadOnlyCellTapStable = useCallback(
    (visibleIdx: number, colIdx: number) => {
      // Desktop mouse drag/select is already handled by onMouseDown; handle touch taps only here
      if (performance.now() - lastTouchInteractionAtRef.current > 650) return;
      handleCellInputFocusStable(visibleIdx, colIdx);
    },
    [handleCellInputFocusStable]
  );

  const handleCellTouchStartStable = useCallback(
    (visibleIdx: number, colIdx: number, e: React.TouchEvent<HTMLTableCellElement>) => {
      lastTouchInteractionAtRef.current = performance.now();
      const touch = e.touches[0];
      if (!touch) return;
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      const startX = touch.clientX;
      const startY = touch.clientY;
      touchStartPosRef.current = { x: startX, y: startY };
      // Fast 300ms long-press beats iOS Safari's ~480ms native text-selection timer so drag handles win cleanly
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        longPressActivatedAtRef.current = performance.now();
        suppressFocusAnchorRef.current = true;
        const coord = { rowIdx: visibleIdx, colIdx };
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        window.getSelection()?.removeAllRanges();
        AppSounds.tap();
        rangeAnchorRef.current = coord;
        rangeFocusRef.current = coord;
        setSelectedRowIds((prev) => (prev.size > 0 ? new Set() : prev));
        setBulkEditOpen(false);
        setShowSelectionHandles(true);
        setRangeAnchor(coord);
        setRangeFocus(coord);
      }, 300);
    },
    []
  );

  const handleCellMouseDownStable = useCallback(
    (visibleIdx: number, colIdx: number, e: React.MouseEvent<HTMLTableCellElement>) => {
      if (performance.now() - lastTouchInteractionAtRef.current < 650) return;
      if (e.button !== 0) return;

      const coord = { rowIdx: visibleIdx, colIdx };
      if (e.shiftKey && rangeAnchorRef.current) {
        e.preventDefault();
        AppSounds.tap();
        rangeFocusRef.current = coord;
        setSelectedRowIds((prev) => (prev.size > 0 ? new Set() : prev));
        setRangeFocus(coord);
        return;
      }

      const geom = captureSheetGeometry();
      if (!geom) return;
      dragGeometryRef.current = geom;
      dragMetaRef.current = {
        anchorRow: visibleIdx,
        anchorCol: colIdx,
        startFocusCol: colIdx,
        startX: e.clientX,
        startY: e.clientY,
        grabOffsetX: 0,
        grabOffsetY: 0,
        singleColLock: false,
        hasMoved: false,
      };
      rangeAnchorRef.current = coord;
      rangeFocusRef.current = coord;
      lastTouchPointRef.current = { x: e.clientX, y: e.clientY };
      isMouseDraggingRef.current = true;
      setSelectedRowIds((prev) => (prev.size > 0 ? new Set() : prev));
      setBulkEditOpen(false);
      setRangeAnchor(coord);
      setRangeFocus(coord);
    },
    [captureSheetGeometry]
  );

  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (!qStart.trim()) return;
    const normalizedItem = normalizeSessionItem(qItem, sessionPrefix, true);
    if (normalizedItem !== qItem) {
      setQItem(normalizedItem);
    }
    AppSounds.add();
    onQuickAddEntry({
      name: qName,
      item: normalizedItem,
      start: qStart.trim(),
      end: qEnd.trim(),
      qtyOverride: '',
      rangeOverride: '',
    });
    setQStart('');
    setQEnd('');
    quickStartRef.current?.focus();
  };

  const handlePasteFromClipboard = async () => {
    if (readOnly) return;
    AppSounds.tap();
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.trim()) {
        setPasteText(clip);
        return;
      }
    } catch {
      // Clipboard read blocked in iframe/browser — focus textarea for native paste
    }
    pasteTextareaRef.current?.focus();
  };

  const commitParsedEntriesWithDupGuard = useCallback(
    (
      rawEntries: Array<Omit<TicketEntryRow, 'id'>>,
      targetRowId?: string,
      fromBulkBox = false
    ) => {
      if (rawEntries.length === 0) return;
      const entries = rawEntries.map((entry) => ({
        ...entry,
        item: normalizeSessionItem(entry.item, sessionPrefix, true),
      }));
      const uniqueEntries: Array<Omit<TicketEntryRow, 'id'>> = [];
      const duplicateEntries: Array<Omit<TicketEntryRow, 'id'>> = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const k = buildTicketDupKey(e.name, e.item, e.start, e.end);
        if (k && existingTicketDupKeys.has(k)) {
          duplicateEntries.push(e);
        } else {
          uniqueEntries.push(e);
        }
      }

      if (duplicateEntries.length === 0) {
        const addedQty = sumEntriesQty(entries);
        AppSounds.success();
        onBulkAddEntries(entries, targetRowId);
        setTopCopyPasteBanner({
          mode: 'paste',
          rows: entries.length,
          qty: addedQty,
        });
        showPasteNotice(
          `Pasted ${entries.length} row${entries.length > 1 ? 's' : ''} · Count: ${formatINR(addedQty)}`
        );
        if (fromBulkBox) {
          setPasteText('');
          setPastePanelOpen(false);
        }
        return;
      }

      const firstDup = duplicateEntries[0];
      const sampleLabel = `${firstDup.name ? `${firstDup.name} ` : ''}${firstDup.item} ${firstDup.start}${firstDup.end ? `-${firstDup.end}` : ''}`.trim();
      AppSounds.tap();
      setPendingPasteConfirm({
        allEntries: entries,
        uniqueEntries,
        duplicateEntries,
        targetRowId,
        fromBulkBox,
        sampleLabel,
      });
    },
    [existingTicketDupKeys, onBulkAddEntries, sumEntriesQty, showPasteNotice, sessionPrefix]
  );

  const handleApplyBulkPaste = () => {
    if (readOnly) return;
    if (parsedPasteRows.length === 0) return;
    const targetId =
      selectedRowIds.size === 1 ? Array.from(selectedRowIds)[0] : undefined;
    commitParsedEntriesWithDupGuard(parsedPasteRows, targetId, true);
  };

  const writeClipboard = useCallback(async (text: string) => {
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
  }, []);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const trimmedSearch = deferredSearchQuery.trim();
  const isNumberSearch = /^\d{1,5}$/.test(trimmedSearch);

  // Build known item code set (e.g. M5, M10, M15, M20, D5, E10) so searching an Item
  // matches ONLY the Item column exactly — never M10 rows whose Limit Status says "M5=89052".
  const knownItemSet = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < sessionItemOptions.length; i++) {
      const code = sessionItemOptions[i].trim().toUpperCase();
      if (code) set.add(code);
    }
    for (let i = 0; i < computation.rows.length; i++) {
      const code = computation.rows[i].item.trim().toUpperCase();
      if (code) set.add(code);
    }
    return set;
  }, [sessionItemOptions, computation.rows]);

  const isItemCodeToken = useCallback(
    (token: string): boolean => {
      const upper = token.trim().toUpperCase();
      if (!upper || /^\d+$/.test(upper)) return false;
      return /^[MDE]\d{1,3}$/.test(upper) || knownItemSet.has(upper);
    },
    [knownItemSet]
  );

  const isItemSearch = trimmedSearch !== '' && !isNumberSearch && isItemCodeToken(trimmedSearch);

  // Detect seller-wise number search like "SUDEB 96357", "MY CHOICE 96357", "SUDEB E5 96357", or "96357 SUDEB"
  // so that ONLY that seller's full list opens with the searched number highlighted & pinned/jumpable!
  const sellerNumberSearch = useMemo(() => {
    if (!trimmedSearch || isNumberSearch) return null;
    const tokens = trimmedSearch.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return null;
    const numberTokens = tokens.filter((t) => /^\d{1,5}$/.test(t));
    const nonNumberTokens = tokens.filter((t) => !/^\d{1,5}$/.test(t));
    if (numberTokens.length === 0 || nonNumberTokens.length === 0) return null;
    const sellerTokens = nonNumberTokens.filter((t) => !isItemCodeToken(t));
    const itemTokens = nonNumberTokens.filter((t) => isItemCodeToken(t));
    if (sellerTokens.length === 0) return null;
    // If an actual seller name literally matches the full phrase (e.g. "RAM 2"), treat as plain name search
    const lowerFull = trimmedSearch.toLowerCase();
    for (let i = 0; i < computation.rows.length; i++) {
      const r = computation.rows[i];
      if (
        r.resolvedName.toLowerCase().includes(lowerFull) ||
        r.name.toLowerCase().includes(lowerFull)
      ) {
        return null;
      }
    }
    return {
      sellerQuery: sellerTokens.join(' '),
      sellerTokens,
      itemTokens,
      numberTokens,
      primaryNumber: numberTokens[numberTokens.length - 1],
    };
  }, [trimmedSearch, isNumberSearch, isItemCodeToken, computation.rows]);

  const hasNumberFocusSearch = isNumberSearch || Boolean(sellerNumberSearch);

  const rowMatchesSellerScope = useCallback(
    (
      r: ComputedTicketRow,
      scope: { sellerQuery: string; sellerTokens: string[]; itemTokens: string[] }
    ): boolean => {
      const rowItemUpper = r.item.trim().toUpperCase();
      if (
        scope.itemTokens.length > 0 &&
        !scope.itemTokens.every((tok) => rowItemUpper === tok.toUpperCase())
      ) {
        return false;
      }
      const rnLower = r.resolvedName.toLowerCase();
      const nLower = r.name.toLowerCase();
      const sellerLower = scope.sellerQuery.toLowerCase();
      if (rnLower.includes(sellerLower) || nLower.includes(sellerLower)) {
        return true;
      }
      return scope.sellerTokens.every((tok) => {
        const tl = tok.toLowerCase();
        return rnLower.includes(tl) || nLower.includes(tl);
      });
    },
    []
  );

  const rowMatchesNumberQuery = useCallback((r: ComputedTicketRow, q: string): boolean => {
    if (r.start.includes(q) || r.end.includes(q)) {
      return true;
    }
    // Also match middle numbers within the row's Start..End ticket range (e.g. searching 31857 matches 31855-59)
    if (q.length >= 2 && q.length <= 5 && r.startNumInt !== null && r.rangeEndInt !== null) {
      const numQuery = parseInt(q, 10);
      if (q.length === 5) {
        return numQuery >= r.startNumInt && numQuery <= r.rangeEndInt;
      }
      const span = r.rangeEndInt - r.startNumInt;
      if (span <= 200) {
        for (let n = r.startNumInt; n <= r.rangeEndInt; n++) {
          if (pad5(n).includes(q)) return true;
        }
      } else {
        // O(1) suffix match check for wide ranges (never blocks main thread even on 30,000 rows!)
        const mod = Math.pow(10, q.length);
        const rem = r.startNumInt % mod;
        const delta = (numQuery - rem + mod) % mod;
        if (r.startNumInt + delta <= r.rangeEndInt) return true;
      }
    }
    return false;
  }, []);

  const rowMatchesTextOrItemQuery = useCallback(
    (r: ComputedTicketRow, rawQuery: string): boolean => {
      const upper = rawQuery.toUpperCase();
      const lower = rawQuery.toLowerCase();
      const rowItemUpper = r.item.trim().toUpperCase();

      // Exact Item code search (e.g. M5, M10, M15, M20, D10, E5): match ONLY the Item column
      if (isItemCodeToken(rawQuery)) {
        return rowItemUpper === upper;
      }

      // Support multi-token combined search like "SUDEB M5" or "TAPAN M10"
      const tokens = rawQuery.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        // First allow full-phrase name match (e.g. "MY CHOICE")
        if (
          r.resolvedName.toLowerCase().includes(lower) ||
          r.name.toLowerCase().includes(lower)
        ) {
          return true;
        }
        return tokens.every((tok) => {
          if (isItemCodeToken(tok)) {
            return rowItemUpper === tok.toUpperCase();
          }
          if (/^\d{1,5}$/.test(tok)) {
            return rowMatchesNumberQuery(r, tok);
          }
          const tl = tok.toLowerCase();
          return (
            r.resolvedName.toLowerCase().includes(tl) ||
            r.name.toLowerCase().includes(tl) ||
            r.limitStatus.toLowerCase().includes(tl)
          );
        });
      }

      return (
        r.resolvedName.toLowerCase().includes(lower) ||
        r.name.toLowerCase().includes(lower) ||
        rowItemUpper.includes(upper) ||
        r.start.toLowerCase().includes(lower) ||
        r.end.toLowerCase().includes(lower) ||
        r.limitStatus.toLowerCase().includes(lower)
      );
    },
    [isItemCodeToken, rowMatchesNumberQuery]
  );

  // Stable Search Lock: once a search query matches rows, lock those row IDs in their exact order
  // until the user clears or changes the search query. Editing a searched number NEVER makes the row
  // jump up/down or vanish mid-edit!
  const pinnedSearchOrderRef = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const stableMatchedRowIds = useMemo(() => {
    const pinKey = `${sessionId}::${statusFilter}::${trimmedSearch}`;
    if (!trimmedSearch) {
      pinnedSearchOrderRef.current = { key: pinKey, ids: [] };
      return [] as string[];
    }
    const prevIds =
      pinnedSearchOrderRef.current.key === pinKey ? pinnedSearchOrderRef.current.ids : [];
    const existingRowIds = new Set<string>();
    for (let i = 0; i < computation.rows.length; i++) {
      existingRowIds.add(computation.rows[i].id);
    }

    const nextIds: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < prevIds.length; i++) {
      const id = prevIds[i];
      if (existingRowIds.has(id) && !seen.has(id)) {
        nextIds.push(id);
        seen.add(id);
      }
    }

    const q = trimmedSearch.toLowerCase();
    for (let i = 0; i < computation.rows.length; i++) {
      const r = computation.rows[i];
      if (seen.has(r.id)) continue;
      if (
        statusFilter === 'overlimit' &&
        r.statusType !== 'overlimit' &&
        !(r.overLimitBreakdowns && r.overLimitBreakdowns.length > 0)
      ) {
        continue;
      }
      const matches = isNumberSearch
        ? rowMatchesNumberQuery(r, q)
        : rowMatchesTextOrItemQuery(r, trimmedSearch);
      if (matches) {
        nextIds.push(r.id);
        seen.add(r.id);
      }
    }

    pinnedSearchOrderRef.current = { key: pinKey, ids: nextIds };
    return nextIds;
  }, [
    sessionId,
    statusFilter,
    trimmedSearch,
    isNumberSearch,
    computation.rows,
    rowMatchesNumberQuery,
    rowMatchesTextOrItemQuery,
  ]);

  const stableMatchedIdSet = useMemo(() => new Set(stableMatchedRowIds), [stableMatchedRowIds]);

  const baseFilteredRows = useMemo(
    () =>
      computation.rows.filter((r) => {
        // Keep any row already matched by the active search visible while user edits it
        if (trimmedSearch && stableMatchedIdSet.has(r.id)) {
          return true;
        }
        if (
          statusFilter === 'overlimit' &&
          r.statusType !== 'overlimit' &&
          !(r.overLimitBreakdowns && r.overLimitBreakdowns.length > 0)
        ) {
          return false;
        }
        // On pure numeric search (e.g. 25127), keep all rows available so matches can be pinned
        // right at the top AND full upar/niche context remains one tap away.
        if (!trimmedSearch || isNumberSearch) return true;
        // On seller-wise number search (e.g. "SUDEB 96357"), open ONLY that seller's full list
        // while keeping the searched number highlighted & pinned/jumpable inside that seller's list!
        if (sellerNumberSearch) {
          return rowMatchesSellerScope(r, sellerNumberSearch);
        }
        return rowMatchesTextOrItemQuery(r, trimmedSearch);
      }),
    [
      computation.rows,
      statusFilter,
      trimmedSearch,
      isNumberSearch,
      sellerNumberSearch,
      stableMatchedIdSet,
      rowMatchesSellerScope,
      rowMatchesTextOrItemQuery,
    ]
  );

  const baseMatchedRowIndices = useMemo(() => {
    if (!hasNumberFocusSearch || stableMatchedRowIds.length === 0) return [] as number[];
    const idxById = new Map<string, number>();
    for (let i = 0; i < baseFilteredRows.length; i++) {
      idxById.set(baseFilteredRows[i].id, i);
    }
    const indices: number[] = [];
    for (let i = 0; i < stableMatchedRowIds.length; i++) {
      const idx = idxById.get(stableMatchedRowIds[i]);
      if (idx !== undefined) {
        indices.push(idx);
      }
    }
    return indices;
  }, [hasNumberFocusSearch, stableMatchedRowIds, baseFilteredRows]);

  const safeMatchIdx =
    baseMatchedRowIndices.length > 0 ? Math.min(activeMatchIdx, baseMatchedRowIndices.length - 1) : 0;
  const activeMatchOriginalIdx =
    baseMatchedRowIndices.length > 0 ? baseMatchedRowIndices[safeMatchIdx] : -1;
  const activeMatchedRowId =
    activeMatchOriginalIdx >= 0 ? baseFilteredRows[activeMatchOriginalIdx]?.id ?? null : null;
  const aboveMatchCount = activeMatchOriginalIdx >= 0 ? activeMatchOriginalIdx : 0;
  const belowMatchCount =
    activeMatchOriginalIdx >= 0
      ? Math.max(0, baseFilteredRows.length - 1 - activeMatchOriginalIdx)
      : 0;

  const matchedRowIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const idx of baseMatchedRowIndices) {
      const row = baseFilteredRows[idx];
      if (row) set.add(row.id);
    }
    return set;
  }, [baseMatchedRowIndices, baseFilteredRows]);

  const isPinnedSearchTop =
    hasNumberFocusSearch && baseMatchedRowIndices.length > 0 && !searchShowContext;

  // When a searched number is found, place ALL matching rows right at the TOP of the table/cards
  // (with the active match first) so it is immediately visible under the header without scrolling,
  // and keep every matched row frozen in its exact slot while editing!
  const filteredRows = useMemo(() => {
    if (!isPinnedSearchTop) return baseFilteredRows;
    const matchedOrdered: ComputedTicketRow[] = [];
    for (let offset = 0; offset < baseMatchedRowIndices.length; offset++) {
      const origIdx = baseMatchedRowIndices[(safeMatchIdx + offset) % baseMatchedRowIndices.length];
      const row = baseFilteredRows[origIdx];
      if (row) matchedOrdered.push(row);
    }
    const rest: ComputedTicketRow[] = [];
    for (let i = 0; i < baseFilteredRows.length; i++) {
      const row = baseFilteredRows[i];
      if (!matchedRowIdSet.has(row.id)) {
        rest.push(row);
      }
    }
    return [...matchedOrdered, ...rest];
  }, [isPinnedSearchTop, baseFilteredRows, baseMatchedRowIndices, safeMatchIdx, matchedRowIdSet]);

  const matchedRowIndices = baseMatchedRowIndices;
  const activeMatchVisibleIdx = isPinnedSearchTop
    ? baseMatchedRowIndices.length > 0
      ? 0
      : -1
    : activeMatchOriginalIdx;

  const filteredTotalQty = useMemo(() => {
    let sum = 0;
    for (let i = 0; i < filteredRows.length; i++) {
      sum += filteredRows[i].qty;
    }
    return round2(sum);
  }, [filteredRows]);

  const searchStats = useMemo(() => {
    if (!trimmedSearch) return null;
    if (hasNumberFocusSearch) {
      let rowsQty = 0;
      for (let i = 0; i < baseMatchedRowIndices.length; i++) {
        const row = baseFilteredRows[baseMatchedRowIndices[i]];
        if (row) rowsQty += row.qty;
      }
      let exactNumQty: number | null = null;
      if (isNumberSearch && trimmedSearch.length === 5) {
        const idx = parseInt(trimmedSearch, 10);
        if (Number.isFinite(idx) && idx >= 0 && idx < computation.numberTotals.length) {
          exactNumQty = round2(computation.numberTotals[idx]);
        }
      } else if (sellerNumberSearch && sellerNumberSearch.primaryNumber.length === 5) {
        const targetInt = parseInt(sellerNumberSearch.primaryNumber, 10);
        if (Number.isFinite(targetInt)) {
          let sellerNumSum = 0;
          for (let i = 0; i < baseMatchedRowIndices.length; i++) {
            const row = baseFilteredRows[baseMatchedRowIndices[i]];
            if (!row || row.qty <= 0) continue;
            if (
              row.startNumInt !== null &&
              row.rangeEndInt !== null &&
              targetInt >= row.startNumInt &&
              targetInt <= row.rangeEndInt
            ) {
              const span = Math.max(1, row.rangeEndInt - row.startNumInt + 1);
              sellerNumSum += row.qty / span;
            }
          }
          if (sellerNumSum > 0) {
            exactNumQty = round2(sellerNumSum);
          }
        }
      }
      return {
        rowCount: baseMatchedRowIndices.length,
        totalQty: round2(rowsQty),
        exactNumQty,
      };
    }
    return {
      rowCount: filteredRows.length,
      totalQty: filteredTotalQty,
      exactNumQty: null as number | null,
    };
  }, [
    trimmedSearch,
    isNumberSearch,
    sellerNumberSearch,
    hasNumberFocusSearch,
    baseMatchedRowIndices,
    baseFilteredRows,
    filteredRows.length,
    filteredTotalQty,
    computation.numberTotals,
  ]);

  useEffect(() => {
    setActiveMatchIdx(0);
    setSearchShowContext(false);
  }, [trimmedSearch, statusFilter]);

  const getOuterScrollRoot = useCallback((): HTMLElement | null => {
    const marked =
      (tableContainerRef.current?.closest('[data-kk-scroll-root="true"]') as HTMLElement | null) ||
      (document.querySelector('[data-kk-scroll-root="true"]') as HTMLElement | null);
    if (marked) return marked;
    // Defensive fallback: find nearest scrollable ancestor so virtualization never stalls if attribute is missing
    let node: HTMLElement | null = tableContainerRef.current?.parentElement || null;
    while (node && node !== document.body && node !== document.documentElement) {
      const style = window.getComputedStyle(node);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }, []);

  const isVirtualized = viewMode === 'table' && filteredRows.length > VIRTUAL_ROW_THRESHOLD;
  const commitDelayMs =
    filteredRows.length > 3000 ? 180 : filteredRows.length > 300 ? 110 : 0;

  const cachedScrollMetricsRef = useRef<{
    rootTop: number;
    viewportH: number;
    theadH: number;
  }>({ rootTop: 0, viewportH: 720, theadH: 38 });

  const refreshScrollMetrics = useCallback(
    (scrollRootEl?: HTMLElement | null) => {
      const scrollRoot = scrollRootEl !== undefined ? scrollRootEl : getOuterScrollRoot();
      cachedScrollMetricsRef.current = {
        rootTop: scrollRoot ? scrollRoot.getBoundingClientRect().top : 0,
        viewportH: scrollRoot ? scrollRoot.clientHeight : window.innerHeight,
        theadH: theadRef.current ? theadRef.current.offsetHeight : 38,
      };
    },
    [getOuterScrollRoot]
  );

  const syncOuterVirtualWindow = useCallback(
    (scrollRootEl?: HTMLElement | null) => {
      const total = filteredRows.length;
      if (total === 0) return;
      const container = tableContainerRef.current;
      if (!container) return;

      const scrollRoot = scrollRootEl !== undefined ? scrollRootEl : getOuterScrollRoot();
      const rootTop = scrollRoot ? scrollRoot.getBoundingClientRect().top : 0;
      const viewportH = scrollRoot ? scrollRoot.clientHeight : window.innerHeight;
      const theadH = theadRef.current ? theadRef.current.offsetHeight : cachedScrollMetricsRef.current.theadH;
      cachedScrollMetricsRef.current = { rootTop, viewportH, theadH };

      const tbodyTopInViewport = container.getBoundingClientRect().top + theadH - rootTop;

      const visibleTopInBody = Math.max(0, -tbodyTopInViewport);
      const visibleBottomInBody = Math.max(0, viewportH - tbodyTopInViewport);
      const rowH = DEFAULT_VIRTUAL_ROW_HEIGHT;
      const maxIdx = total - 1;

      const minVisibleRows = Math.ceil((viewportH || 640) / rowH) + VIRTUAL_OVERSCAN;
      const maxAllowedStart = Math.max(0, maxIdx - minVisibleRows);

      const rawStart = Math.floor(visibleTopInBody / rowH) - VIRTUAL_OVERSCAN;
      const quantizedStart = Math.max(
        0,
        Math.floor(rawStart / VIRTUAL_STEP_ROWS) * VIRTUAL_STEP_ROWS
      );
      const startIdx = Math.min(maxAllowedStart, quantizedStart);

      const rawEnd = Math.ceil(visibleBottomInBody / rowH) + VIRTUAL_OVERSCAN;
      const quantizedEnd = Math.ceil(rawEnd / VIRTUAL_STEP_ROWS) * VIRTUAL_STEP_ROWS;
      const minWindowEnd = startIdx + minVisibleRows;
      const endIdx = Math.min(maxIdx, Math.max(minWindowEnd, quantizedEnd));

      const prev = virtualRangeRef.current;
      if (prev.startIdx !== startIdx || prev.endIdx !== endIdx) {
        const next = { startIdx, endIdx };
        virtualRangeRef.current = next;
        // Mark window update as non-urgent transition so React never blocks scroll compositor frames
        startTransition(() => {
          setVirtualRange(next);
        });
      }
    },
    [filteredRows.length, getOuterScrollRoot]
  );
  syncOuterVirtualWindowRef.current = syncOuterVirtualWindow;

  // Reset virtualization window and Cards window when switching sessions or filters
  useEffect(() => {
    setVisibleCardsLimit(80);
    const initialEnd = Math.min(Math.max(0, filteredRows.length - 1), 72);
    const next = { startIdx: 0, endIdx: initialEnd };
    virtualRangeRef.current = next;
    setVirtualRange(next);
  }, [sessionId, statusFilter]);

  // Drive virtualization directly from the outer page scroller (passive listener + RAF + cached layout metrics)
  useEffect(() => {
    if (!isVirtualized) return;

    const scrollRoot = getOuterScrollRoot();
    refreshScrollMetrics(scrollRoot);
    syncOuterVirtualWindow(scrollRoot);

    const scrollTarget: HTMLElement | Window = scrollRoot || window;

    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        syncOuterVirtualWindow(scrollRoot);
      });
    };

    const onResize = () => {
      refreshScrollMetrics(scrollRoot);
      onScroll();
    };

    scrollTarget.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      scrollTarget.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [isVirtualized, getOuterScrollRoot, refreshScrollMetrics, syncOuterVirtualWindow]);

  const virtualWindow = useMemo(() => {
    if (!isVirtualized) {
      return {
        startIdx: 0,
        endIdx: Math.max(0, filteredRows.length - 1),
        topSpacerPx: 0,
        bottomSpacerPx: 0,
      };
    }
    const maxIdx = Math.max(0, filteredRows.length - 1);
    const startIdx = Math.max(0, Math.min(maxIdx, virtualRange.startIdx));
    const endIdx = Math.max(startIdx, Math.min(maxIdx, virtualRange.endIdx));
    const rowH = DEFAULT_VIRTUAL_ROW_HEIGHT;
    const topSpacerPx = startIdx * rowH;
    const bottomSpacerPx = Math.max(0, (maxIdx - endIdx) * rowH);
    return { startIdx, endIdx, topSpacerPx, bottomSpacerPx };
  }, [isVirtualized, filteredRows.length, virtualRange.startIdx, virtualRange.endIdx]);

  const scrollSheetToEdge = useCallback(
    (edge: 'top' | 'bottom') => {
      const scrollRoot = getOuterScrollRoot();
      if (edge === 'top') {
        if (scrollRoot) {
          scrollRoot.scrollTo({ top: 0, behavior: 'auto' });
        } else {
          window.scrollTo({ top: 0, behavior: 'auto' });
        }
        const next = { startIdx: 0, endIdx: Math.min(Math.max(0, filteredRows.length - 1), 60) };
        virtualRangeRef.current = next;
        setVirtualRange(next);
      } else {
        const maxIdx = Math.max(0, filteredRows.length - 1);
        const startIdx = Math.max(0, maxIdx - 50);
        const next = { startIdx, endIdx: maxIdx };
        virtualRangeRef.current = next;
        setVirtualRange(next);
        window.requestAnimationFrame(() => {
          if (scrollRoot) {
            scrollRoot.scrollTo({
              top: Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight),
              behavior: 'auto',
            });
          } else {
            window.scrollTo({
              top: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
              behavior: 'auto',
            });
          }
          syncOuterVirtualWindow();
        });
      }
    },
    [filteredRows.length, getOuterScrollRoot, syncOuterVirtualWindow]
  );

  const nameOptionNodes = useMemo(
    () =>
      availableNames.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      )),
    [availableNames]
  );

  const scrollMatchedRowIntoPosition = useCallback(
    (peekAboveRows = 0, smooth = false, targetIndexOverride?: number) => {
      if (!hasNumberFocusSearch || !activeMatchedRowId) return;
      const targetVisibleIdx =
        targetIndexOverride !== undefined ? targetIndexOverride : activeMatchVisibleIdx;
      if (viewMode === 'table') {
        const scrollRoot = getOuterScrollRoot();
        const tbodyEl = tbodyRef.current;
        const containerEl = tableContainerRef.current;
        if (!tbodyEl || !containerEl) return;

        const getStickyOffset = () =>
          stickySearchBarRef.current ? stickySearchBarRef.current.offsetHeight + 8 : 12;

        const alignExactRow = () => {
          const tr = tbodyEl.querySelector<HTMLTableRowElement>(
            `tr[data-row-id="${activeMatchedRowId}"]`
          );
          if (!tr) return false;
          const trRect = tr.getBoundingClientRect();
          const rowHeight = Math.max(trRect.height, DEFAULT_VIRTUAL_ROW_HEIGHT);
          const stickyOffset = getStickyOffset();
          if (scrollRoot) {
            const rootRect = scrollRoot.getBoundingClientRect();
            const targetTop =
              trRect.top -
              rootRect.top +
              scrollRoot.scrollTop -
              stickyOffset -
              peekAboveRows * rowHeight;
            scrollRoot.scrollTo({
              top: Math.max(0, targetTop),
              behavior: smooth ? 'smooth' : 'auto',
            });
          } else {
            const targetTop =
              trRect.top + window.scrollY - stickyOffset - peekAboveRows * rowHeight;
            window.scrollTo({
              top: Math.max(0, targetTop),
              behavior: smooth ? 'smooth' : 'auto',
            });
          }
          syncOuterVirtualWindow();
          return true;
        };

        if (targetVisibleIdx >= 0) {
          const maxIdx = Math.max(0, filteredRows.length - 1);
          const nextStart = Math.max(0, targetVisibleIdx - VIRTUAL_OVERSCAN);
          const nextEnd = Math.min(maxIdx, targetVisibleIdx + 36);
          if (
            targetVisibleIdx < virtualRangeRef.current.startIdx ||
            targetVisibleIdx > virtualRangeRef.current.endIdx
          ) {
            const next = { startIdx: nextStart, endIdx: nextEnd };
            virtualRangeRef.current = next;
            setVirtualRange(next);
          }

          if (!alignExactRow()) {
            const theadH = theadRef.current ? theadRef.current.offsetHeight : 38;
            const containerRect = containerEl.getBoundingClientRect();
            const stickyOffset = getStickyOffset();
            if (scrollRoot) {
              const rootRect = scrollRoot.getBoundingClientRect();
              const tbodyOrigin = containerRect.top - rootRect.top + scrollRoot.scrollTop + theadH;
              const estimatedTop = Math.max(
                0,
                tbodyOrigin +
                  (targetVisibleIdx - peekAboveRows) * DEFAULT_VIRTUAL_ROW_HEIGHT -
                  stickyOffset
              );
              scrollRoot.scrollTop = estimatedTop;
            } else {
              const tbodyOrigin = containerRect.top + window.scrollY + theadH;
              const estimatedTop = Math.max(
                0,
                tbodyOrigin +
                  (targetVisibleIdx - peekAboveRows) * DEFAULT_VIRTUAL_ROW_HEIGHT -
                  stickyOffset
              );
              window.scrollTo(0, estimatedTop);
            }

            window.requestAnimationFrame(() => {
              window.requestAnimationFrame(() => {
                alignExactRow();
              });
            });
          }
        }
      } else {
        if (targetVisibleIdx >= visibleCardsLimit) {
          setVisibleCardsLimit(targetVisibleIdx + 40);
        }
        window.requestAnimationFrame(() => {
          const cardEl = cardListRef.current?.querySelector<HTMLElement>(
            `[data-card-row-id="${activeMatchedRowId}"]`
          );
          cardEl?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
        });
      }
    },
    [
      hasNumberFocusSearch,
      activeMatchedRowId,
      activeMatchVisibleIdx,
      filteredRows.length,
      viewMode,
      visibleCardsLimit,
      getOuterScrollRoot,
      syncOuterVirtualWindow,
    ]
  );

  // Measure search slot geometry & iOS visualViewport so the Search bar NEVER uses `position: sticky`
  // (which triggers iOS WebKit's infamous focus scroll-jump to ~50% of tall virtualized tables)
  const measureSearchPinState = useCallback(
    (forceFocused?: boolean) => {
      const slotEl = searchSlotRef.current;
      if (!slotEl) return null;
      const scrollRoot = getOuterScrollRoot();
      const rootRect = scrollRoot ? scrollRoot.getBoundingClientRect() : null;
      const mainTop = rootRect ? Math.max(0, Math.round(rootRect.top)) : 0;
      const slotRect = slotEl.getBoundingClientRect();
      const barHeight = Math.max(
        48,
        Math.round(stickySearchBarRef.current?.offsetHeight || slotRect.height || 56)
      );
      const scrollTop = scrollRoot ? scrollRoot.scrollTop : window.scrollY;
      const slotOffsetTop = Math.max(0, Math.round(slotRect.top - mainTop + scrollTop));
      const scrolledPast = scrollTop > slotOffsetTop + 2;

      const focusedNow = forceFocused !== undefined ? forceFocused : isSearchFocusedRef.current;
      const vvOffsetTop =
        typeof window !== 'undefined' && window.visualViewport
          ? Math.max(0, Math.round(window.visualViewport.offsetTop))
          : 0;
      let safeTopPx = 0;
      if (vvOffsetTop > 0 && typeof window !== 'undefined') {
        const satRaw = window
          .getComputedStyle(document.documentElement)
          .getPropertyValue('--kk-sat');
        safeTopPx = Math.max(0, Math.round(parseFloat(satRaw) || 0));
      }

      const pinnedTop = focusedNow
        ? Math.max(mainTop, vvOffsetTop > 0 ? vvOffsetTop + safeTopPx + 4 : mainTop)
        : mainTop;
      const nextLeft = Math.round(slotRect.left);
      const nextWidth = Math.round(slotRect.width);

      setIsScrolledPastSearch((prev) => (prev === scrolledPast ? prev : scrolledPast));
      setSearchPinMetrics((prev) =>
        prev.top === pinnedTop &&
        prev.left === nextLeft &&
        prev.width === nextWidth &&
        prev.height === barHeight
          ? prev
          : { top: pinnedTop, left: nextLeft, width: nextWidth, height: barHeight }
      );

      return { scrollRoot, mainTop, slotOffsetTop, scrolledPast, barHeight };
    },
    [getOuterScrollRoot]
  );

  // Track scroll & resize to smoothly dock/undock the non-sticky Search bar right below the app header
  useEffect(() => {
    const scrollRoot = getOuterScrollRoot();
    const scrollTarget: HTMLElement | Window = scrollRoot || window;
    let rafId: number | null = null;

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureSearchPinState();
      });
    };

    measureSearchPinState();
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && stickySearchBarRef.current) {
      resizeObserver = new ResizeObserver(() => {
        scheduleMeasure();
      });
      resizeObserver.observe(stickySearchBarRef.current);
    }

    return () => {
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
    };
  }, [getOuterScrollRoot, measureSearchPinState, sessionId, hasNumberFocusSearch, matchedRowIndices.length]);

  const clearSearchGuardTimers = useCallback(() => {
    if (searchGuardTimersRef.current.length > 0) {
      for (const id of searchGuardTimersRef.current) {
        window.clearTimeout(id);
      }
      searchGuardTimersRef.current = [];
    }
  }, []);

  useEffect(() => {
    return () => {
      clearSearchGuardTimers();
    };
  }, [clearSearchGuardTimers]);

  // While Search is focused on iOS/mobile:
  // 1) Keep window.scrollY at 0 & track visualViewport.offsetTop so the Search bar NEVER flies off screen
  // 2) Block WebKit's involuntary keyboard-open scroll jump on <main>, while yielding immediately on manual user touch/wheel
  useEffect(() => {
    if (!isSearchFocused) return;
    const scrollRoot = getOuterScrollRoot();
    const vv = window.visualViewport;

    const stabilizeViewport = () => {
      if (window.scrollY !== 0 || document.documentElement.scrollTop !== 0) {
        window.scrollTo(0, 0);
      }
      if (
        scrollRoot &&
        !userScrollingDuringSearchRef.current &&
        Date.now() < searchFocusGuardUntilRef.current
      ) {
        const target = lockedSearchScrollTopRef.current;
        if (Math.abs(scrollRoot.scrollTop - target) > 4) {
          scrollRoot.scrollTop = target;
        }
      }
      measureSearchPinState(true);
    };

    const onScrollRootScroll = () => {
      if (
        scrollRoot &&
        !userScrollingDuringSearchRef.current &&
        Date.now() < searchFocusGuardUntilRef.current
      ) {
        const target = lockedSearchScrollTopRef.current;
        if (Math.abs(scrollRoot.scrollTop - target) > 4) {
          scrollRoot.scrollTop = target;
          return;
        }
      }
      measureSearchPinState(true);
    };

    const onManualUserScrollIntent = (ev: Event) => {
      const targetNode = ev.target as Node | null;
      if (targetNode && stickySearchBarRef.current?.contains(targetNode)) return;
      userScrollingDuringSearchRef.current = true;
      searchFocusGuardUntilRef.current = 0;
    };

    scrollRoot?.addEventListener('scroll', onScrollRootScroll, { passive: true });
    scrollRoot?.addEventListener('touchstart', onManualUserScrollIntent, { passive: true });
    scrollRoot?.addEventListener('wheel', onManualUserScrollIntent, { passive: true });
    window.addEventListener('scroll', stabilizeViewport, { passive: true });
    vv?.addEventListener('resize', stabilizeViewport);
    vv?.addEventListener('scroll', stabilizeViewport);

    return () => {
      scrollRoot?.removeEventListener('scroll', onScrollRootScroll);
      scrollRoot?.removeEventListener('touchstart', onManualUserScrollIntent);
      scrollRoot?.removeEventListener('wheel', onManualUserScrollIntent);
      window.removeEventListener('scroll', stabilizeViewport);
      vv?.removeEventListener('resize', stabilizeViewport);
      vv?.removeEventListener('scroll', stabilizeViewport);
    };
  }, [isSearchFocused, getOuterScrollRoot, measureSearchPinState]);

  const handleSearchInputTouchPrep = useCallback(() => {
    const scrollRoot = getOuterScrollRoot();
    preFocusScrollTopRef.current = scrollRoot ? scrollRoot.scrollTop : window.scrollY;
    const measured = measureSearchPinState();
    if (measured) {
      preFocusSlotOffsetRef.current = measured.slotOffsetTop;
    }
    userScrollingDuringSearchRef.current = false;
  }, [getOuterScrollRoot, measureSearchPinState]);

  const handleSearchInputFocus = useCallback(() => {
    const scrollRoot = getOuterScrollRoot();
    const measured = measureSearchPinState(true);
    const currentScroll = scrollRoot ? scrollRoot.scrollTop : window.scrollY;
    const preFocusTop =
      preFocusScrollTopRef.current >= 0 ? preFocusScrollTopRef.current : currentScroll;
    const slotOffset =
      measured?.slotOffsetTop ?? preFocusSlotOffsetRef.current ?? 0;

    // On mobile viewports, if the user tapped Search while still above the search slot (Quick Add visible),
    // dock cleanly right at the search slot so the Search bar AND top table rows sit completely above the keyboard.
    const isCompactViewport = window.innerWidth < 1024;
    const desiredTop =
      isCompactViewport && preFocusTop < slotOffset - 4 ? slotOffset : preFocusTop;
    const maxScroll = scrollRoot
      ? Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight)
      : Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const clampedTarget = Math.max(0, Math.min(maxScroll, Math.round(desiredTop)));

    userScrollingDuringSearchRef.current = false;
    lockedSearchScrollTopRef.current = clampedTarget;
    searchFocusGuardUntilRef.current = Date.now() + 750;
    setIsSearchFocused(true);

    const enforceLock = () => {
      if (window.scrollY !== 0 || document.documentElement.scrollTop !== 0) {
        window.scrollTo(0, 0);
      }
      if (scrollRoot && !userScrollingDuringSearchRef.current) {
        const liveMax = Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight);
        const safeTarget = Math.max(0, Math.min(liveMax, clampedTarget));
        lockedSearchScrollTopRef.current = safeTarget;
        if (Math.abs(scrollRoot.scrollTop - safeTarget) > 2) {
          scrollRoot.scrollTop = safeTarget;
        }
        syncOuterVirtualWindow(scrollRoot);
      }
      measureSearchPinState(true);
    };

    enforceLock();
    clearSearchGuardTimers();
    window.requestAnimationFrame(enforceLock);
    for (const delay of [50, 140, 260, 420]) {
      const id = window.setTimeout(enforceLock, delay);
      searchGuardTimersRef.current.push(id);
    }
  }, [
    getOuterScrollRoot,
    measureSearchPinState,
    syncOuterVirtualWindow,
    clearSearchGuardTimers,
  ]);

  const handleSearchInputBlur = useCallback(() => {
    clearSearchGuardTimers();
    searchFocusGuardUntilRef.current = 0;
    userScrollingDuringSearchRef.current = false;
    setIsSearchFocused(false);
    const settleAfterKeyboard = () => {
      if (window.scrollY !== 0 || document.documentElement.scrollTop !== 0) {
        window.scrollTo(0, 0);
      }
      measureSearchPinState(false);
    };
    window.requestAnimationFrame(settleAfterKeyboard);
    for (const delay of [90, 240]) {
      const id = window.setTimeout(settleAfterKeyboard, delay);
      searchGuardTimersRef.current.push(id);
    }
  }, [clearSearchGuardTimers, measureSearchPinState]);

  // When matches are pinned at the top of the table, ensure virtualWindow includes index 0 immediately
  // and bring the top of the table into view under the pinned Search bar if the user was scrolled far down.
  // (Never yank the viewport while the user is actively editing an input inside the table!)
  useEffect(() => {
    if (!isPinnedSearchTop) return;
    if (
      tbodyRef.current &&
      document.activeElement &&
      tbodyRef.current.contains(document.activeElement)
    ) {
      return;
    }
    const nextEnd = Math.min(Math.max(0, filteredRows.length - 1), 60);
    if (virtualRangeRef.current.startIdx !== 0) {
      const next = { startIdx: 0, endIdx: nextEnd };
      virtualRangeRef.current = next;
      setVirtualRange(next);
    }
    if (isSearchFocusedRef.current) {
      const measured = measureSearchPinState(true);
      const scrollRoot = measured?.scrollRoot;
      if (scrollRoot && scrollRoot.scrollTop > (measured?.slotOffsetTop ?? 0) + 60) {
        const target = Math.max(0, Math.round(measured?.slotOffsetTop ?? 0));
        lockedSearchScrollTopRef.current = target;
        scrollRoot.scrollTop = target;
        syncOuterVirtualWindow(scrollRoot);
      }
    }
  }, [
    isPinnedSearchTop,
    activeMatchedRowId,
    filteredRows.length,
    measureSearchPinState,
    syncOuterVirtualWindow,
  ]);

  // When user switches to context view (showing upar/niche surrounding rows), scroll the match cleanly to the top
  useEffect(() => {
    if (!hasNumberFocusSearch || !activeMatchedRowId || !searchShowContext) return;
    if (
      tbodyRef.current &&
      document.activeElement &&
      tbodyRef.current.contains(document.activeElement)
    ) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        scrollMatchedRowIntoPosition(2, false, activeMatchOriginalIdx);
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    hasNumberFocusSearch,
    activeMatchedRowId,
    searchShowContext,
    activeMatchOriginalIdx,
    viewMode,
    scrollMatchedRowIntoPosition,
  ]);

  // Normalized rectangular cell selection bounds (when >= 2 cells or Shift/Drag selected)
  const cellRangeBounds = useMemo(() => {
    if (!rangeAnchor || !rangeFocus) return null;
    const minRow = Math.min(rangeAnchor.rowIdx, rangeFocus.rowIdx);
    const maxRow = Math.max(rangeAnchor.rowIdx, rangeFocus.rowIdx);
    const minCol = Math.min(rangeAnchor.colIdx, rangeFocus.colIdx);
    const maxCol = Math.max(rangeAnchor.colIdx, rangeFocus.colIdx);
    const cellCount = (maxRow - minRow + 1) * (maxCol - minCol + 1);
    return { minRow, maxRow, minCol, maxCol, cellCount };
  }, [rangeAnchor, rangeFocus]);

  const hasMultiCellRange = Boolean(cellRangeBounds && cellRangeBounds.cellCount > 1);
  const hasSelection = selectedRowIds.size > 0 || hasMultiCellRange;

  // Live Google Sheets-style calculation over selected cells or checked rows
  const selectionCalc = useMemo(() => {
    if (selectedRowIds.size > 0) {
      const nums: number[] = [];
      let excludedRows = 0;
      for (const row of filteredRows) {
        if (!selectedRowIds.has(row.id)) continue;
        if (row.isExcludedFromCount) {
          excludedRows++;
          continue;
        }
        const qVal = row.qtyOverride !== '' ? Number(row.qtyOverride) : row.qty;
        if (Number.isFinite(qVal)) {
          nums.push(qVal);
        }
      }
      const sum = nums.reduce((a, b) => a + b, 0);
      const avg = nums.length > 0 ? sum / nums.length : 0;
      const max = nums.length > 0 ? Math.max(...nums) : 0;
      const min = nums.length > 0 ? Math.min(...nums) : 0;
      return {
        mode: 'rows' as const,
        count: selectedRowIds.size,
        numericCount: nums.length,
        excludedRows,
        sum: Math.round(sum * 100) / 100,
        avg: Math.round(avg * 100) / 100,
        max: Math.round(max * 100) / 100,
        min: Math.round(min * 100) / 100,
        canFillDown: false,
      };
    }

    if (!cellRangeBounds) return null;

    const nums: number[] = [];
    let nonEmptyCells = 0;
    let excludedRows = 0;

    for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
      const row = filteredRows[r];
      if (!row) continue;
      if (row.isExcludedFromCount) {
        excludedRows++;
      }
      for (let c = cellRangeBounds.minCol; c <= cellRangeBounds.maxCol; c++) {
        if (c === 4) {
          if (row.isExcludedFromCount) continue;
          const v = row.qtyOverride !== '' ? Number(row.qtyOverride) : row.qty;
          const numericVal = Number.isFinite(v) ? v : 0;
          nums.push(numericVal);
          nonEmptyCells++;
        } else if (c === 2 || c === 3) {
          const raw = c === 2 ? row.start.trim() : row.end.trim();
          if (raw !== '' && !Number.isNaN(Number(raw))) {
            nums.push(Number(raw));
            nonEmptyCells++;
          }
        } else if (c === 0 || c === 1) {
          const raw = c === 0 ? (row.name.trim() || row.resolvedName.trim()) : row.item.trim();
          if (raw !== '') nonEmptyCells++;
        }
      }
    }

    const sum = nums.reduce((a, b) => a + b, 0);
    const avg = nums.length > 0 ? sum / nums.length : 0;
    const max = nums.length > 0 ? Math.max(...nums) : 0;
    const min = nums.length > 0 ? Math.min(...nums) : 0;

    return {
      mode: 'cells' as const,
      count: cellRangeBounds.cellCount,
      nonEmptyCells,
      numericCount: nums.length,
      excludedRows,
      sum: Math.round(sum * 100) / 100,
      avg: Math.round(avg * 100) / 100,
      max: Math.round(max * 100) / 100,
      min: Math.round(min * 100) / 100,
      canFillDown: cellRangeBounds.maxRow > cellRangeBounds.minRow,
    };
  }, [selectedRowIds, filteredRows, cellRangeBounds]);

  // Keep persistent single-box Google Sheets overlay synced to table row/column geometry
  useLayoutEffect(() => {
    if (!cellRangeBounds || !rangeAnchor || !rangeFocus || viewMode !== 'table') {
      setOverlayRect(null);
      return;
    }
    const freshGeom = captureSheetGeometry();
    if (freshGeom && freshGeom.rows.length > 0 && (isHandleDraggingRef.current || isMouseDraggingRef.current)) {
      dragGeometryRef.current = freshGeom;
    }
    const geom = freshGeom || dragGeometryRef.current;
    if (!geom) {
      setOverlayRect(null);
      return;
    }
    const box = computeBoxFromGeometry(geom, rangeAnchor, rangeFocus);
    setOverlayRect(box);
  }, [
    cellRangeBounds,
    rangeAnchor,
    rangeFocus,
    filteredRows,
    viewMode,
    virtualWindow.startIdx,
    virtualWindow.endIdx,
    captureSheetGeometry,
  ]);

  useEffect(() => {
    if (!cellRangeBounds || viewMode !== 'table') return;
    const container = tableContainerRef.current;
    if (!container) return;

    const refreshRect = () => {
      if (isHandleDraggingRef.current || isMouseDraggingRef.current) return;
      const anchor = rangeAnchorRef.current;
      const focus = rangeFocusRef.current;
      if (!anchor || !focus) return;
      const geom = captureSheetGeometry();
      if (!geom) return;
      setOverlayRect(computeBoxFromGeometry(geom, anchor, focus));
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(refreshRect);
      ro.observe(container);
    }
    window.addEventListener('resize', refreshRect);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', refreshRect);
    };
  }, [cellRangeBounds, viewMode, captureSheetGeometry]);

  const clearSelection = useCallback(() => {
    setSelectedRowIds(new Set());
    setRangeSelectMode(false);
    setShowSelectionHandles(false);
    setBulkEditOpen(false);
    setBulkEditValue('');
    setRangeAnchor(null);
    setRangeFocus(null);
    setOverlayRect(null);
    lastCheckedIdxRef.current = null;
  }, []);

  const startCornerHandleDrag = useCallback(
    (
      corner: 'topLeft' | 'bottomRight',
      e: TouchEvent | React.TouchEvent<HTMLElement> | React.MouseEvent<HTMLElement>
    ) => {
      const isTouch = 'touches' in e;
      if (isTouch) {
        lastTouchInteractionAtRef.current = performance.now();
      } else if (performance.now() - lastTouchInteractionAtRef.current < 650) {
        return;
      }

      if (!cellRangeBounds) return;
      e.stopPropagation();
      if ('cancelable' in e ? e.cancelable : true) {
        try {
          e.preventDefault();
        } catch {
          // Passive listener fallback
        }
      }
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      const clientX = isTouch ? e.touches[0]?.clientX ?? 0 : e.clientX;
      const clientY = isTouch ? e.touches[0]?.clientY ?? 0 : e.clientY;

      const geom = captureSheetGeometry();
      const container = tableContainerRef.current;
      if (!geom || !container) return;

      const containerRect = container.getBoundingClientRect();
      const startLocalX = clientX - containerRect.left;
      const startLocalY = clientY - containerRect.top;

      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      window.getSelection()?.removeAllRanges();
      AppSounds.tap();

      const fixedAnchor: CellCoord =
        corner === 'bottomRight'
          ? { rowIdx: cellRangeBounds.minRow, colIdx: cellRangeBounds.minCol }
          : { rowIdx: cellRangeBounds.maxRow, colIdx: cellRangeBounds.maxCol };
      const movingFocus: CellCoord =
        corner === 'bottomRight'
          ? { rowIdx: cellRangeBounds.maxRow, colIdx: cellRangeBounds.maxCol }
          : { rowIdx: cellRangeBounds.minRow, colIdx: cellRangeBounds.minCol };

      const targetRowMetric = findRowMetric(geom.rows, movingFocus.rowIdx);
      const targetColMetric = geom.cols[movingFocus.colIdx];
      const handleDotX = targetColMetric
        ? corner === 'bottomRight'
          ? targetColMetric.right
          : targetColMetric.left
        : startLocalX;
      const handleDotY = targetRowMetric
        ? corner === 'bottomRight'
          ? targetRowMetric.bottom
          : targetRowMetric.top
        : startLocalY;

      const clampOffset = (v: number) => Math.max(-22, Math.min(22, v));
      const isSingleCol = cellRangeBounds.minCol === cellRangeBounds.maxCol;

      dragGeometryRef.current = geom;
      dragMetaRef.current = {
        anchorRow: fixedAnchor.rowIdx,
        anchorCol: fixedAnchor.colIdx,
        startFocusCol: movingFocus.colIdx,
        startX: clientX,
        startY: clientY,
        grabOffsetX: clampOffset(startLocalX - handleDotX),
        grabOffsetY: clampOffset(startLocalY - handleDotY),
        singleColLock: isSingleCol,
        hasMoved: false,
      };
      rangeAnchorRef.current = fixedAnchor;
      rangeFocusRef.current = movingFocus;
      lastTouchPointRef.current = { x: clientX, y: clientY };
      isHandleDraggingRef.current = true;
      document.documentElement.style.overscrollBehaviorY = 'none';
      setShowSelectionHandles(true);
      setIsTouchDragging(true);
      setSelectedRowIds(new Set());
      setBulkEditOpen(false);
      setRangeAnchor(fixedAnchor);
      setRangeFocus(movingFocus);
    },
    [cellRangeBounds, captureSheetGeometry]
  );

  const startCornerHandleDragRef = useRef(startCornerHandleDrag);
  startCornerHandleDragRef.current = startCornerHandleDrag;

  // Bind non-passive native touchstart listeners directly on corner drag handles so iOS Safari
  // NEVER steals the drag touch to open the keyboard, AutoFill Contact, or native text selection.
  useEffect(() => {
    const tl = topLeftHandleRef.current;
    const br = bottomRightHandleRef.current;
    const onTlTouchStart = (e: TouchEvent) => {
      startCornerHandleDragRef.current('topLeft', e);
    };
    const onBrTouchStart = (e: TouchEvent) => {
      startCornerHandleDragRef.current('bottomRight', e);
    };
    tl?.addEventListener('touchstart', onTlTouchStart, { passive: false });
    br?.addEventListener('touchstart', onBrTouchStart, { passive: false });
    return () => {
      tl?.removeEventListener('touchstart', onTlTouchStart);
      br?.removeEventListener('touchstart', onBrTouchStart);
    };
  }, [Boolean(cellRangeBounds && overlayRect), showSelectionHandles, hasMultiCellRange, isTouchDragging]);

  const handleToggleRowCheckbox = (
    rowId: string,
    visibleIdx: number,
    shiftKey: boolean
  ) => {
    AppSounds.tap();
    setRangeAnchor(null);
    setRangeFocus(null);

    const useRange = (shiftKey || rangeSelectMode) && lastCheckedIdxRef.current !== null;
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (useRange && lastCheckedIdxRef.current !== null) {
        const start = Math.min(lastCheckedIdxRef.current, visibleIdx);
        const end = Math.max(lastCheckedIdxRef.current, visibleIdx);
        const shouldSelect = rangeSelectMode ? true : !prev.has(rowId);
        for (let i = start; i <= end; i++) {
          const r = filteredRows[i];
          if (r) {
            if (shouldSelect) next.add(r.id);
            else next.delete(r.id);
          }
        }
      } else {
        if (next.has(rowId)) next.delete(rowId);
        else next.add(rowId);
      }
      return next;
    });
    if (rangeSelectMode) {
      setRangeSelectMode(false);
    }
    lastCheckedIdxRef.current = visibleIdx;
  };

  const handleToggleRowCheckboxRef = useRef(handleToggleRowCheckbox);
  handleToggleRowCheckboxRef.current = handleToggleRowCheckbox;
  const handleToggleRowCheckboxStable = useCallback(
    (rowId: string, visibleIdx: number, shiftKey: boolean) => {
      handleToggleRowCheckboxRef.current(rowId, visibleIdx, shiftKey);
    },
    []
  );

  const allFilteredSelected =
    selectedRowIds.size > 0 &&
    filteredRows.length > 0 &&
    selectedRowIds.size >= filteredRows.length &&
    filteredRows.every((r) => selectedRowIds.has(r.id));

  const handleToggleSelectAll = () => {
    AppSounds.tap();
    setRangeAnchor(null);
    setRangeFocus(null);
    if (allFilteredSelected) {
      setSelectedRowIds(new Set());
    } else {
      setSelectedRowIds(new Set(filteredRows.map((r) => r.id)));
    }
  };

  const buildCopyTextFromSelection = useCallback((): string => {
    if (selectedRowIds.size > 0) {
      const chosen = filteredRows.filter((r) => selectedRowIds.has(r.id));
      return formatSessionRowsForCopy(chosen, 'sheet', sessionDefaultItem);
    }
    if (hasMultiCellRange && cellRangeBounds) {
      const lines: string[] = [];
      for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
        const row = filteredRows[r];
        if (!row) continue;
        const vals: string[] = [];
        for (let c = cellRangeBounds.minCol; c <= cellRangeBounds.maxCol; c++) {
          const key = EDITABLE_COLS[c];
          vals.push(String(row[key] || ''));
        }
        lines.push(vals.join('\t'));
      }
      return lines.join('\n');
    }
    return formatSessionRowsForCopy(computation.rows, 'sheet', sessionDefaultItem);
  }, [selectedRowIds, filteredRows, hasMultiCellRange, cellRangeBounds, computation.rows, sessionDefaultItem]);

  const handleCopySelectionOrSheet = useCallback(async () => {
    const text = buildCopyTextFromSelection();
    if (!text) return;
    await writeClipboard(text);
    AppSounds.success();
    setCopiedBanner(true);

    const effectiveRowQty = (r: ComputedTicketRow) => {
      if (r.isExcludedFromCount) return 0;
      const v = r.qtyOverride !== '' ? Number(r.qtyOverride) : r.qty;
      return Number.isFinite(v) ? v : 0;
    };

    if (selectedRowIds.size > 0) {
      let qtySum = 0;
      let count = 0;
      for (const r of filteredRows) {
        if (!selectedRowIds.has(r.id)) continue;
        count++;
        qtySum += effectiveRowQty(r);
      }
      const roundedQty = Math.round(qtySum * 100) / 100;
      setTopCopyPasteBanner({ mode: 'copy', rows: count, qty: roundedQty });
      showPasteNotice(
        `Copied ${count} row${count > 1 ? 's' : ''} · Count: ${formatINR(roundedQty)}`
      );
    } else if (hasMultiCellRange && cellRangeBounds) {
      let qtySum = 0;
      let rowCount = 0;
      for (let rIdx = cellRangeBounds.minRow; rIdx <= cellRangeBounds.maxRow; rIdx++) {
        const r = filteredRows[rIdx];
        if (!r) continue;
        rowCount++;
        qtySum += effectiveRowQty(r);
      }
      const roundedQty = Math.round(qtySum * 100) / 100;
      setTopCopyPasteBanner({
        mode: 'copy',
        rows: rowCount,
        qty: roundedQty,
        detail: `${cellRangeBounds.cellCount} cells`,
      });
      showPasteNotice(
        `Copied ${cellRangeBounds.cellCount} cells · Count: ${formatINR(roundedQty)}`
      );
    } else {
      let filledCount = 0;
      for (let i = 0; i < computation.rows.length; i++) {
        const r = computation.rows[i];
        if (
          (r.name || r.item || r.start || r.end || r.qtyOverride || r.rangeOverride) &&
          !r.isExcludedFromCount
        ) {
          filledCount++;
        }
      }
      setTopCopyPasteBanner({
        mode: 'copy',
        rows: filledCount,
        qty: computation.totalQty,
      });
      showPasteNotice(
        `Copied ${filledCount} row${filledCount === 1 ? '' : 's'} · Count: ${formatINR(computation.totalQty)}`
      );
    }
    window.setTimeout(() => setCopiedBanner(false), 2000);
  }, [
    buildCopyTextFromSelection,
    writeClipboard,
    selectedRowIds,
    filteredRows,
    hasMultiCellRange,
    cellRangeBounds,
    computation.rows,
    computation.totalQty,
    showPasteNotice,
  ]);

  const handleClearSelection = useCallback(() => {
    if (readOnly) return;
    if (selectedRowIds.size > 0) {
      AppSounds.remove();
      onClearCells(
        Array.from(selectedRowIds).map((rowId) => ({
          rowId,
          fields: [...EDITABLE_COLS],
        }))
      );
      showPasteNotice(`Cleared ${selectedRowIds.size} row${selectedRowIds.size > 1 ? 's' : ''}`);
      clearSelection();
      return;
    }
    if (hasMultiCellRange && cellRangeBounds) {
      AppSounds.remove();
      const fields = EDITABLE_COLS.slice(
        cellRangeBounds.minCol,
        cellRangeBounds.maxCol + 1
      );
      const targets: Array<{ rowId: string; fields: EditableColKey[] }> = [];
      for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
        const row = filteredRows[r];
        if (row) targets.push({ rowId: row.id, fields });
      }
      onClearCells(targets);
      showPasteNotice(`Cleared ${cellRangeBounds.cellCount} cells`);
      clearSelection();
    }
  }, [
    readOnly,
    selectedRowIds,
    hasMultiCellRange,
    cellRangeBounds,
    filteredRows,
    onClearCells,
    showPasteNotice,
    clearSelection,
  ]);

  const handleFillDownSelection = useCallback(() => {
    if (readOnly) return;
    if (!cellRangeBounds || cellRangeBounds.maxRow <= cellRangeBounds.minRow) return;
    const sourceRow = filteredRows[cellRangeBounds.minRow];
    if (!sourceRow) return;

    const patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }> = [];
    for (let r = cellRangeBounds.minRow + 1; r <= cellRangeBounds.maxRow; r++) {
      const targetRow = filteredRows[r];
      if (!targetRow) continue;
      const patch: Partial<TicketEntryRow> = {};
      for (let c = cellRangeBounds.minCol; c <= cellRangeBounds.maxCol; c++) {
        const key = EDITABLE_COLS[c];
        if (key === 'name') {
          patch.name = sourceRow.name || sourceRow.resolvedName || '';
        } else if (key === 'qtyOverride') {
          patch.qtyOverride =
            sourceRow.qtyOverride !== ''
              ? sourceRow.qtyOverride
              : sourceRow.qty > 0
                ? String(sourceRow.qty)
                : '';
        } else {
          patch[key] = sourceRow[key];
        }
      }
      patches.push({ rowId: targetRow.id, patch });
    }

    if (patches.length === 0) return;
    AppSounds.add();
    onBatchPatchRows(patches);
    showPasteNotice(`Filled down ${patches.length} row${patches.length > 1 ? 's' : ''}`);
  }, [readOnly, cellRangeBounds, filteredRows, onBatchPatchRows, showPasteNotice]);

  const handleOpenBulkEdit = useCallback(() => {
    if (readOnly) return;
    AppSounds.tap();
    if (hasMultiCellRange && cellRangeBounds) {
      const firstRow = filteredRows[cellRangeBounds.minRow];
      const key = EDITABLE_COLS[cellRangeBounds.minCol];
      if (firstRow && key) {
        const initVal =
          key === 'name'
            ? firstRow.name || firstRow.resolvedName || ''
            : key === 'qtyOverride'
              ? firstRow.qtyOverride !== ''
                ? firstRow.qtyOverride
                : firstRow.qty > 0
                  ? String(firstRow.qty)
                  : ''
              : String(firstRow[key] || '');
        setBulkEditValue(initVal);
      } else {
        setBulkEditValue('');
      }
      setBulkEditOpen(true);
      return;
    }
    if (selectedRowIds.size > 0) {
      const firstSelected = filteredRows.find((r) => selectedRowIds.has(r.id));
      setBulkEditValue(firstSelected?.item || sessionDefaultItem);
      setBulkEditOpen(true);
    }
  }, [hasMultiCellRange, cellRangeBounds, filteredRows, selectedRowIds, sessionDefaultItem]);

  const handleApplyBulkEdit = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (readOnly) return;
      const rawVal = bulkEditValue.trim();
      const patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }> = [];

      if (hasMultiCellRange && cellRangeBounds) {
        for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
          const targetRow = filteredRows[r];
          if (!targetRow) continue;
          const patch: Partial<TicketEntryRow> = {};
          for (let c = cellRangeBounds.minCol; c <= cellRangeBounds.maxCol; c++) {
            const key = EDITABLE_COLS[c];
            if (key === 'name') {
              patch.name = rawVal.toUpperCase();
            } else if (key === 'item') {
              patch.item = normalizeSessionItem(rawVal, sessionPrefix, false);
              patch.qtyOverride = '';
              patch.rangeOverride = '';
            } else if (key === 'start') {
              patch.start = rawVal.replace(/\D/g, '').slice(0, 5);
              patch.qtyOverride = '';
              patch.rangeOverride = '';
            } else if (key === 'end') {
              patch.end = rawVal.replace(/\D/g, '').slice(0, 5);
              patch.qtyOverride = '';
              patch.rangeOverride = '';
            } else if (key === 'qtyOverride') {
              patch.qtyOverride = rawVal.replace(/[^\d.]/g, '');
            }
          }
          patches.push({ rowId: targetRow.id, patch });
        }
      } else if (selectedRowIds.size > 0) {
        const cleanItem = normalizeSessionItem(rawVal, sessionPrefix, false);
        for (const rowId of selectedRowIds) {
          patches.push({
            rowId,
            patch: { item: cleanItem, qtyOverride: '', rangeOverride: '' },
          });
        }
      }

      if (patches.length > 0) {
        AppSounds.success();
        onBatchPatchRows(patches);
        showPasteNotice(`Updated ${patches.length} row${patches.length > 1 ? 's' : ''}`);
      }
      setBulkEditOpen(false);
    },
    [
      readOnly,
      bulkEditValue,
      hasMultiCellRange,
      cellRangeBounds,
      filteredRows,
      selectedRowIds,
      onBatchPatchRows,
      showPasteNotice,
      sessionPrefix,
    ]
  );

  const handleDeleteSelectedRows = useCallback(() => {
    if (readOnly) return;
    let idsToDelete: string[] = [];
    if (selectedRowIds.size > 0) {
      idsToDelete = Array.from(selectedRowIds);
    } else if (hasMultiCellRange && cellRangeBounds) {
      for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
        const row = filteredRows[r];
        if (row) idsToDelete.push(row.id);
      }
    }
    if (idsToDelete.length === 0) return;
    AppSounds.warning();
    setPendingDeleteConfirm({
      mode: 'bulk',
      rowIds: idsToDelete,
      summary: `${idsToDelete.length} selected ${idsToDelete.length === 1 ? 'row' : 'rows'} in ${sessionId}`,
    });
  }, [
    readOnly,
    selectedRowIds,
    hasMultiCellRange,
    cellRangeBounds,
    filteredRows,
    sessionId,
  ]);

  const handleCutSelection = useCallback(async () => {
    if (readOnly || !hasSelection) return;
    const text = buildCopyTextFromSelection();
    if (text) {
      await writeClipboard(text);
    }
    if (selectedRowIds.size > 0) {
      const count = selectedRowIds.size;
      AppSounds.remove();
      onDeleteRows(Array.from(selectedRowIds));
      showPasteNotice(`Cut ${count} row${count > 1 ? 's' : ''}`);
      clearSelection();
    } else {
      handleClearSelection();
    }
  }, [
    readOnly,
    hasSelection,
    buildCopyTextFromSelection,
    writeClipboard,
    selectedRowIds,
    onDeleteRows,
    showPasteNotice,
    clearSelection,
    handleClearSelection,
  ]);

  const handlePasteAtSelection = async () => {
    if (readOnly) return;
    AppSounds.tap();
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.trim()) {
        // If user selected a cell column/grid and copied plain column values, paste straight into selected cells
        if (hasMultiCellRange && cellRangeBounds) {
          const clipLines = clip
            .replace(/\r/g, '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          const isSingleColSelection = cellRangeBounds.minCol === cellRangeBounds.maxCol;
          const colKey = EDITABLE_COLS[cellRangeBounds.minCol];
          const looksLikeSimpleValues =
            isSingleColSelection &&
            clipLines.length > 0 &&
            clipLines.every((l) => !l.includes('\t') && !l.includes('='));

          if (looksLikeSimpleValues && colKey) {
            const patches: Array<{ rowId: string; patch: Partial<TicketEntryRow> }> = [];
            for (let r = cellRangeBounds.minRow; r <= cellRangeBounds.maxRow; r++) {
              const targetRow = filteredRows[r];
              if (!targetRow) continue;
              const val = clipLines[(r - cellRangeBounds.minRow) % clipLines.length];
              const patch: Partial<TicketEntryRow> = {};
              if (colKey === 'name') {
                patch.name = val.toUpperCase();
              } else if (colKey === 'item') {
                patch.item = normalizeSessionItem(val, sessionPrefix, false);
                patch.qtyOverride = '';
                patch.rangeOverride = '';
              } else if (colKey === 'start') {
                patch.start = val.replace(/\D/g, '').slice(0, 5);
                patch.qtyOverride = '';
                patch.rangeOverride = '';
              } else if (colKey === 'end') {
                patch.end = val.replace(/\D/g, '').slice(0, 5);
                patch.qtyOverride = '';
                patch.rangeOverride = '';
              } else if (colKey === 'qtyOverride') {
                patch.qtyOverride = val.replace(/[^\d.]/g, '');
              }
              patches.push({ rowId: targetRow.id, patch });
            }
            if (patches.length > 0) {
              let qtySum = 0;
              for (const p of patches) {
                const orig = filteredRows.find((r) => r.id === p.rowId);
                if (!orig) continue;
                const merged: TicketEntryRow = {
                  id: orig.id,
                  name: p.patch.name ?? orig.name,
                  item: p.patch.item ?? orig.item,
                  start: p.patch.start ?? orig.start,
                  end: p.patch.end ?? orig.end,
                  qtyOverride: p.patch.qtyOverride ?? orig.qtyOverride,
                  rangeOverride: p.patch.rangeOverride ?? orig.rangeOverride,
                };
                const calc = computeRowQtyAndRange(merged);
                if (Number.isFinite(calc.qty)) qtySum += calc.qty;
              }
              const roundedQty = Math.round(qtySum * 100) / 100;
              AppSounds.success();
              onBatchPatchRows(patches);
              setTopCopyPasteBanner({
                mode: 'paste',
                rows: patches.length,
                qty: roundedQty,
                detail: `${patches.length} cells`,
              });
              showPasteNotice(
                `Pasted ${patches.length} cells · Count: ${formatINR(roundedQty)}`
              );
              clearSelection();
              return;
            }
          }
        }

        const parsed = parsePastedTicketText(clip, {
          defaultName: qName,
          defaultItem: normalizeSessionItem(qItem, sessionPrefix, true),
          knownNames: availableNames,
          forcePrefix: sessionPrefix,
        });
        if (parsed.length > 0) {
          const targetId =
            selectedRowIds.size >= 1
              ? filteredRows.find((r) => selectedRowIds.has(r.id))?.id
              : cellRangeBounds
                ? filteredRows[cellRangeBounds.minRow]?.id
                : rangeAnchor
                  ? filteredRows[rangeAnchor.rowIdx]?.id
                  : undefined;
          commitParsedEntriesWithDupGuard(parsed, targetId, false);
          clearSelection();
          return;
        }
      }
    } catch {
      // Fallback to paste box if clipboard API requires gesture inside box
    }
    setPastePanelOpen(true);
    requestAnimationFrame(() => pasteTextareaRef.current?.focus());
  };

  const handleSmartCellPaste = (
    e: React.ClipboardEvent<HTMLInputElement>,
    targetRowId?: string
  ) => {
    if (readOnly) {
      e.preventDefault();
      return;
    }
    const raw = e.clipboardData.getData('text');
    if (!raw) return;
    const trimmed = raw.trim();
    const isStructuredOrBulk =
      trimmed.includes('\n') ||
      trimmed.includes('\t') ||
      trimmed.includes('=') ||
      /^[A-Za-z]{1,2}\d{6,8}/.test(trimmed) ||
      /\s/.test(trimmed) ||
      /^\d{5}[-–/]\d{1,5}$/.test(trimmed) ||
      /^\d{1,3}[-–/]\d{5}$/.test(trimmed);

    if (!isStructuredOrBulk) return;

    const parsed = parsePastedTicketText(trimmed, {
      defaultName: targetRowId ? '' : qName,
      defaultItem: normalizeSessionItem(qItem, sessionPrefix, true),
      knownNames: availableNames,
      forcePrefix: sessionPrefix,
    });
    if (parsed.length === 0) return;

    e.preventDefault();
    commitParsedEntriesWithDupGuard(parsed, targetRowId, false);
  };

  const handleSmartCellPasteRef = useRef(handleSmartCellPaste);
  handleSmartCellPasteRef.current = handleSmartCellPaste;
  const handleSmartCellPasteStable = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>, targetRowId?: string) => {
      handleSmartCellPasteRef.current(e, targetRowId);
    },
    []
  );

  const handleSheetKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    const targetEl = e.target as HTMLElement | null;
    const tag = targetEl?.tagName?.toLowerCase();
    const isTextInput =
      tag === 'input' || tag === 'textarea' || tag === 'select';
    const inputHasSelection =
      tag === 'input' &&
      (targetEl as HTMLInputElement).selectionStart !==
        (targetEl as HTMLInputElement).selectionEnd;

    if (!readOnly && mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      if (canUndo && !isTextInput) {
        e.preventDefault();
        AppSounds.tap();
        onUndo();
        showPasteNotice('Undid last change');
      }
      return;
    }

    if (
      !readOnly &&
      mod &&
      (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
    ) {
      if (canRedo && !isTextInput) {
        e.preventDefault();
        AppSounds.tap();
        onRedo();
        showPasteNotice('Redid change');
      }
      return;
    }

    if (mod && e.key.toLowerCase() === 'c' && hasSelection && !inputHasSelection) {
      e.preventDefault();
      void handleCopySelectionOrSheet();
      return;
    }

    if (!readOnly && mod && e.key.toLowerCase() === 'x' && hasSelection && !inputHasSelection) {
      e.preventDefault();
      void handleCutSelection();
      return;
    }

    if (mod && e.key.toLowerCase() === 'a' && !isTextInput) {
      e.preventDefault();
      AppSounds.tap();
      setSelectedRowIds(new Set(filteredRows.map((r) => r.id)));
      return;
    }

    if (
      !readOnly &&
      (e.key === 'Delete' || e.key === 'Backspace') &&
      hasSelection &&
      !isTextInput
    ) {
      e.preventDefault();
      if (selectedRowIds.size > 0) {
        handleDeleteSelectedRows();
      } else {
        handleClearSelection();
      }
      return;
    }

    if (e.key === 'Escape' && hasSelection) {
      e.preventDefault();
      clearSelection();
    }
  };

  const cardRows = useMemo(() => {
    if (viewMode !== 'cards') return [] as ComputedTicketRow[];
    const hasFilter =
      (deferredSearchQuery.trim() !== '' && !isNumberSearch) || statusFilter === 'overlimit';
    if (hasFilter) return filteredRows;
    const populated: ComputedTicketRow[] = [];
    let firstEmpty: ComputedTicketRow | null = null;
    for (let i = 0; i < filteredRows.length; i++) {
      const r = filteredRows[i];
      if (r.name || r.item || r.start || r.end || r.qtyOverride || r.rangeOverride) {
        populated.push(r);
      } else if (!firstEmpty) {
        firstEmpty = r;
      }
    }
    return firstEmpty ? [...populated, firstEmpty] : populated;
  }, [viewMode, deferredSearchQuery, isNumberSearch, statusFilter, filteredRows]);

  const highlightedSet = useMemo(
    () => new Set(highlightedRowIds || []),
    [highlightedRowIds]
  );

  const pastedSummary = useMemo(() => {
    if (highlightedSet.size === 0) return null;
    let visibleCount = 0;
    let qtySum = 0;

    for (const row of filteredRows) {
      if (!highlightedSet.has(row.id)) continue;
      visibleCount++;
      if (row.isExcludedFromCount) continue;
      const qVal = row.qtyOverride !== '' ? Number(row.qtyOverride) : row.qty;
      if (Number.isFinite(qVal)) {
        qtySum += qVal;
      }
    }

    if (visibleCount === 0) return null;
    return {
      visibleCount,
      qtySum: Math.round(qtySum * 100) / 100,
    };
  }, [filteredRows, highlightedSet]);

  const { overLimitRowCount, filledRowCount } = useMemo(() => {
    let overLimit = 0;
    let filled = 0;
    const rows = computation.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (
        r.statusType === 'overlimit' ||
        (r.overLimitBreakdowns && r.overLimitBreakdowns.length > 0)
      ) {
        overLimit++;
      }
      if (
        (r.name || r.item || r.start || r.end || r.qtyOverride || r.rangeOverride) &&
        !r.isExcludedFromCount
      ) {
        filled++;
      }
    }
    return { overLimitRowCount: overLimit, filledRowCount: filled };
  }, [computation.rows]);

  // Track already-sent limit excess per (date, sessionId) so new entries send separately without mixing previous sends
  const [sentLimitRecord, setSentLimitRecord] = useState<SentLimitRecord>(() =>
    loadSentLimitRecord('sheet', date, sessionId)
  );

  useEffect(() => {
    setSentLimitRecord(loadSentLimitRecord('sheet', date, sessionId));
  }, [date, sessionId]);

  useEffect(() => {
    if (filledRowCount === 0 && (sentLimitRecord.batches > 0 || Object.keys(sentLimitRecord.sentByNum).length > 0)) {
      clearSentLimitRecord('sheet', date, sessionId);
      setSentLimitRecord(EMPTY_SENT_LIMIT_RECORD);
    }
  }, [filledRowCount, date, sessionId, sentLimitRecord]);

  const incrementalLimit = useMemo(
    () => computeIncrementalSessionLimit(computation, limitThreshold, sentLimitRecord),
    [computation, limitThreshold, sentLimitRecord]
  );

  const handleDispatchLimitClick = useCallback(() => {
    AppSounds.success();
    if (incrementalLimit.newTotal <= 0) return;
    const nextRec = incrementalLimit.nextRecord;
    const sentQty = incrementalLimit.newTotal;
    const wasIncremental = incrementalLimit.hasSentHistory;
    // Persist synchronously before WhatsApp opens so iOS backgrounding never drops the record
    saveSentLimitRecord('sheet', date, sessionId, nextRec);
    window.setTimeout(() => {
      setSentLimitRecord(nextRec);
      showPasteNotice(
        wasIncremental
          ? `New limit sent (${formatINR(sentQty)}) — purana limit mix nahi hua`
          : `Limit sent (${formatINR(sentQty)}) — aage ki nayi entry alag se send hogi`
      );
    }, 150);
  }, [incrementalLimit, date, sessionId, showPasteNotice]);

  const handleResetSentLimit = useCallback(() => {
    AppSounds.tap();
    clearSentLimitRecord('sheet', date, sessionId);
    setSentLimitRecord(EMPTY_SENT_LIMIT_RECORD);
    showPasteNotice('Sent limit history reset — ab full limit send hoga');
  }, [date, sessionId, showPasteNotice]);

  return (
    <div
      className="space-y-3 outline-none"
      tabIndex={-1}
      onKeyDown={handleSheetKeyDown}
    >
      {/* TOP Copy / Paste Count Banner (always visible at the very top of the sheet) */}
      {topCopyPasteBanner && (
        <div
          className={`rounded-2xl px-3.5 py-2 border-2 flex items-center justify-between gap-2 shadow-xs ${
            topCopyPasteBanner.mode === 'paste'
              ? 'bg-blue-50 dark:bg-sky-500/20 border-blue-500 dark:border-cyan-400/70 text-blue-950 dark:text-sky-100'
              : 'bg-emerald-50 dark:bg-emerald-500/20 border-emerald-500 dark:border-emerald-400/70 text-emerald-950 dark:text-emerald-100'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold min-w-0">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-extrabold uppercase tracking-wide text-white ${
                topCopyPasteBanner.mode === 'paste'
                  ? 'bg-blue-600 dark:bg-cyan-500/45'
                  : 'bg-emerald-600 dark:bg-emerald-500/45'
              }`}
            >
              {topCopyPasteBanner.mode === 'paste' ? (
                <ClipboardPaste className="w-3 h-3" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>{topCopyPasteBanner.mode === 'paste' ? 'Pasted' : 'Copied'}</span>
            </span>
            <span className="font-mono-tabular text-sm font-black">
              Count: {formatINR(topCopyPasteBanner.qty)}
            </span>
            <span className="text-[11px] font-bold opacity-80 font-mono-tabular">
              ({topCopyPasteBanner.rows} {topCopyPasteBanner.rows === 1 ? 'row' : 'rows'}
              {topCopyPasteBanner.detail ? ` · ${topCopyPasteBanner.detail}` : ''})
            </span>
          </div>
          <button
            type="button"
            onClick={() => setTopCopyPasteBanner(null)}
            aria-label="Dismiss copy/paste count"
            className="p-1 rounded-lg opacity-75 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Executive Session Header + Quick Entry */}
      <form
        onSubmit={handleQuickSubmit}
        className="kk-surface-card rounded-2xl overflow-hidden"
      >
        <div className="kk-table-head text-white px-3.5 sm:px-4 py-2 sm:py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold min-w-0">
            <span
              className={`px-2 py-0.5 rounded-md border text-[11px] font-extrabold font-mono-tabular shrink-0 ${theme.badgeBg} ${theme.badgeText}`}
            >
              {sessionId}
            </span>
            <span className="truncate">
              {theme.label} · {computation.prefix}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] sm:text-xs font-mono-tabular font-semibold text-indigo-100 shrink-0">
            <span>Rows: <strong className="text-white">{filledRowCount}</strong></span>
            <span>Limit: <strong className="text-white">{limitThreshold}</strong></span>
            <span className="inline-flex items-center gap-1">
              <span>Qty: <strong className="text-white">{formatINR(computation.totalQty)}</strong></span>
              {quickEntryPreview && (
                <span className="px-1.5 py-0.5 rounded-md bg-emerald-400/25 border border-emerald-300/60 text-emerald-200 text-[10.5px] font-black leading-none">
                  +{formatINR(quickEntryPreview.qty)}
                </span>
              )}
            </span>
          </div>
        </div>

        {lockNotice && <div className="px-3 pt-2.5 pb-2.5">{lockNotice}</div>}

        {!readOnly && (
        <div className="p-2.5 sm:p-3 grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
          <label className="flex flex-col gap-0.5">
            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300 leading-tight">Name</span>
            <select
              value={qName}
              onChange={(e) => setQName(e.target.value)}
              className="w-full h-9 sm:h-9 px-2 text-base sm:text-xs font-bold text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70"
            >
              <option value="">(Auto prev)</option>
              {availableNames.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-col gap-0.5">
            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300 leading-tight">Item</span>
            <input
              type="text"
              list={`item-options-${sessionId}`}
              aria-label="Quick entry item"
              value={qItem}
              onChange={(e) => setQItem(e.target.value.toUpperCase())}
              onBlur={() => setQItem((curr) => normalizeSessionItem(curr, sessionPrefix, true))}
              placeholder={sessionDefaultItem}
              className="w-full h-9 sm:h-9 px-2 text-base sm:text-xs font-bold font-mono-tabular uppercase text-slate-950 dark:text-teal-200 bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70"
            />
          </div>

          <label className="flex flex-col gap-0.5">
            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300 leading-tight">Start (or Paste)</span>
            <input
              ref={quickStartRef}
              type="text"
              inputMode="numeric"
              value={qStart}
              onChange={(e) => {
                const prevLen = qStart.length;
                const nextVal = e.target.value.replace(/\D/g, '').slice(0, 5);
                setQStart(nextVal);
                if (nextVal.length === 5 && prevLen < 5) {
                  quickEndRef.current?.focus();
                  quickEndRef.current?.select();
                }
              }}
              onPaste={(e) => handleSmartCellPaste(e)}
              placeholder="12200"
              className="w-full h-9 sm:h-9 px-2 text-base sm:text-xs font-bold font-mono-tabular text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70"
            />
          </label>

          <label className="flex flex-col gap-0.5">
            <span className="text-[10.5px] font-bold text-slate-600 dark:text-slate-300 leading-tight">End</span>
            <input
              ref={quickEndRef}
              type="text"
              inputMode="numeric"
              value={qEnd}
              onChange={(e) => setQEnd(e.target.value.replace(/\D/g, '').slice(0, 5))}
              placeholder="09"
              className="w-full h-9 sm:h-9 px-2 text-base sm:text-xs font-bold font-mono-tabular text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70"
            />
          </label>

          {quickEntryPreview && (
            <div className="col-span-2 sm:col-span-5 sm:order-6 rounded-xl px-3 py-1.5 bg-emerald-50 dark:bg-emerald-500/18 border border-emerald-300/90 dark:border-emerald-400/45 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-950 dark:text-emerald-100">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-600 dark:bg-emerald-500/40 text-white font-mono-tabular font-black text-xs">
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Count: {formatINR(quickEntryPreview.qty)}</span>
                </span>
                <span className="font-mono-tabular text-[11.5px] font-bold text-emerald-800 dark:text-emerald-200">
                  {quickEntryPreview.range} {quickEntryPreview.range === 1 ? 'no' : 'nos'} × {quickEntryPreview.multiplier}
                </span>
              </div>
              <span className="font-mono-tabular text-[11px] font-extrabold text-emerald-900/80 dark:text-emerald-200/90">
                {quickEntryPreview.item} · {quickEntryPreview.startLabel}
                {quickEntryPreview.endLabel && quickEntryPreview.endLabel !== quickEntryPreview.startLabel
                  ? `–${quickEntryPreview.endLabel}`
                  : ''}
              </span>
            </div>
          )}

          <button
            type="submit"
            className="col-span-2 sm:col-span-1 sm:order-5 h-9 inline-flex items-center justify-center gap-1.5 px-3 text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] dark:bg-gradient-to-r dark:from-sky-500 dark:to-teal-500 dark:hover:from-sky-400 dark:hover:to-teal-400 rounded-xl transition-colors cursor-pointer shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Add Entry</span>
            {quickEntryPreview && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-md bg-white/20 text-[11px] font-mono-tabular font-black leading-none">
                {formatINR(quickEntryPreview.qty)}
              </span>
            )}
          </button>

          {/* One-tap Session Item Code Bar + All / Limit Filter */}
          <div
            className={`col-span-2 sm:col-span-5 sm:order-7 flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-700/55 ${
              hideLimitDispatch ? 'justify-between' : 'justify-center'
            }`}
          >
            <div
              className={`flex items-center overflow-x-auto no-scrollbar min-w-0 ${
                hideLimitDispatch ? 'gap-1' : 'justify-center gap-2 sm:gap-2.5'
              }`}
            >
              {hideLimitDispatch && (
                <span className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 shrink-0 mr-0.5 hidden min-[410px]:inline">
                  Quick Item:
                </span>
              )}
              {sessionItemOptions.slice(0, 6).map((opt) => {
                const active = qItem.trim().toUpperCase() === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setQItem(opt);
                      quickStartRef.current?.focus();
                    }}
                    className={`shrink-0 font-extrabold font-mono-tabular border transition-colors cursor-pointer ${
                      hideLimitDispatch
                        ? 'px-2 py-1 text-[11px] rounded-lg'
                        : 'px-3.5 sm:px-4 py-1.5 text-[13px] sm:text-sm rounded-xl min-w-[54px] sm:min-w-[62px] text-center'
                    } ${
                      active
                        ? 'bg-[var(--kk-brand)] text-white border-[var(--kk-brand)] dark:bg-teal-500/25 dark:text-teal-200 dark:border-teal-400/60 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700/80 hover:bg-[var(--kk-tint)] hover:text-[var(--kk-brand)] hover:border-[var(--kk-tint-border)] dark:hover:bg-white/10 dark:hover:text-white'
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>

            {hideLimitDispatch && (
              <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-slate-950/65 border border-slate-200 dark:border-slate-700/70 rounded-xl shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    setStatusFilter('all');
                  }}
                  className={`h-7 px-2 text-[11px] font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                    statusFilter === 'all'
                      ? 'bg-white text-[var(--kk-brand)] dark:bg-white/15 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    setStatusFilter('overlimit');
                  }}
                  className={`h-7 px-2 text-[11px] font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                    statusFilter === 'overlimit'
                      ? 'bg-white text-red-700 dark:bg-rose-500/25 dark:text-rose-200 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Limit ({formatINR(computation.overLimitTotal)})
                </button>
              </div>
            )}
          </div>
        </div>
        )}

        {readOnly && hideLimitDispatch && (
          <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-700/55 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-300">Filter Rows:</span>
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 dark:bg-slate-950/65 border border-slate-200 dark:border-slate-700/70 rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setStatusFilter('all');
                }}
                className={`h-7 px-2.5 text-[11px] font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                  statusFilter === 'all'
                    ? 'bg-white text-[var(--kk-brand)] dark:bg-white/15 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setStatusFilter('overlimit');
                }}
                className={`h-7 px-2.5 text-[11px] font-bold rounded-lg cursor-pointer transition-colors whitespace-nowrap ${
                  statusFilter === 'overlimit'
                    ? 'bg-white text-red-700 dark:bg-rose-500/25 dark:text-rose-200 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Limit ({formatINR(computation.overLimitTotal)})
              </button>
            </div>
          </div>
        )}
      </form>

      <datalist id={`item-options-${sessionId}`}>
        {sessionItemOptions.map((opt) => (
          <option key={opt} value={opt} />
        ))}
      </datalist>

      {!hideLimitDispatch && (
        <SessionLimitOver20Panel
          sessionId={sessionId}
          date={date}
          computation={computation}
          agencyWhatsappNumber={agencyWhatsappNumber}
          onPreviewMessage={onPreviewMessage}
          overLimitRowCount={overLimitRowCount}
          isOverLimitFilterActive={statusFilter === 'overlimit'}
          onToggleOverLimitFilter={() =>
            setStatusFilter((prev) => (prev === 'overlimit' ? 'all' : 'overlimit'))
          }
          incrementalLimit={incrementalLimit}
          onDispatchLimit={handleDispatchLimitClick}
          onResetSentLimit={handleResetSentLimit}
        />
      )}

      {pasteFeedback && (
        <div className="bg-emerald-50 dark:bg-emerald-500/18 border border-emerald-200 dark:border-emerald-400/40 text-emerald-900 dark:text-emerald-200 rounded-2xl px-3.5 py-2 text-xs font-bold flex items-center justify-between shadow-xs">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300" />
            {pasteFeedback}
          </span>
          <button
            type="button"
            onClick={() => setPasteFeedback('')}
            className="text-emerald-800 dark:text-emerald-200 hover:text-emerald-950 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Bulk Paste Box (E1062213 / E5 64005 007 / Excel / Sheets) */}
      {pastePanelOpen && !readOnly && (
        <div className="bg-white dark:bg-[#0D1A32]/95 border-2 border-[var(--kk-brand)] dark:border-teal-400/60 rounded-2xl p-3.5 space-y-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs sm:text-sm font-bold text-slate-950 dark:text-white">
                Paste Numbers in {sessionId}
              </div>
              <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                Supports E1062213, E5 64005 007, E5 47362, M5=54321-25, or Sheet rows
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[var(--kk-brand)] dark:text-teal-200 bg-indigo-50 dark:bg-teal-500/20 hover:bg-indigo-100 dark:hover:bg-teal-500/30 rounded-xl cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>Paste Clipboard</span>
              </button>
              <button
                type="button"
                onClick={() => setPastePanelOpen(false)}
                className="p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white bg-slate-100 dark:bg-white/10 rounded-xl cursor-pointer"
                aria-label="Close paste panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <textarea
            ref={pasteTextareaRef}
            rows={5}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={`Paste list here:\n${sessionPrefix}1062213\n${sessionPrefix}5 64005 007\n${sessionPrefix}15 47362\n${sessionPrefix}2060054`}
            className="w-full p-2.5 text-xs font-mono-tabular font-semibold text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-200 font-mono-tabular">
              {parsedPasteRows.length > 0 ? (
                <span className="inline-flex flex-wrap items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-600 text-white font-black text-[11px]">
                    Count: {formatINR(parsedPasteTotalQty)}
                  </span>
                  <span>
                    {parsedPasteRows.length} row{parsedPasteRows.length > 1 ? 's' : ''} · First:{' '}
                    {parsedPasteRows[0].item} {parsedPasteRows[0].start}
                    {parsedPasteRows[0].end ? `-${parsedPasteRows[0].end}` : ''}
                  </span>
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">Paste numbers above to preview</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {pasteText && (
                <button
                  type="button"
                  onClick={() => setPasteText('')}
                  className="px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 rounded-xl cursor-pointer"
                >
                  Clear Box
                </button>
              )}
              <button
                type="button"
                disabled={parsedPasteRows.length === 0}
                onClick={handleApplyBulkPaste}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] dark:bg-gradient-to-r dark:from-sky-500 dark:to-teal-500 disabled:opacity-40 rounded-xl cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  Add {parsedPasteRows.length || ''} Rows
                  {parsedPasteTotalQty > 0 ? ` (${formatINR(parsedPasteTotalQty)})` : ''}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Entry Warning Alert (Prevents Admin + Agent Double Entry) */}
      {pendingPasteConfirm && !readOnly && (
        <div className="bg-amber-50 dark:bg-amber-500/15 border-2 border-amber-400 dark:border-amber-400/65 rounded-2xl p-3.5 space-y-2.5 shadow-sm">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-300 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-xs sm:text-sm font-extrabold text-amber-950 dark:text-amber-100">
                Duplicate Entry Alert — {pendingPasteConfirm.duplicateEntries.length} entry pehle se maujood hai
              </div>
              <div className="text-[11px] sm:text-xs font-medium text-amber-900 dark:text-amber-200">
                Jaise: <span className="font-mono-tabular font-extrabold">{pendingPasteConfirm.sampleLabel}</span> (aur {pendingPasteConfirm.duplicateEntries.length} match) {sessionId} sheet / team me pehle se enter ho chuka hai.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setPendingPasteConfirm(null);
              }}
              className="p-1 text-amber-800 dark:text-amber-200 hover:bg-amber-200/50 dark:hover:bg-white/10 rounded-lg cursor-pointer"
              aria-label="Cancel paste"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pendingPasteConfirm.uniqueEntries.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const addedQty = sumEntriesQty(pendingPasteConfirm.uniqueEntries);
                  AppSounds.success();
                  onBulkAddEntries(
                    pendingPasteConfirm.uniqueEntries,
                    pendingPasteConfirm.targetRowId
                  );
                  setTopCopyPasteBanner({
                    mode: 'paste',
                    rows: pendingPasteConfirm.uniqueEntries.length,
                    qty: addedQty,
                  });
                  showPasteNotice(
                    `Skipped ${pendingPasteConfirm.duplicateEntries.length} duplicates · Added ${pendingPasteConfirm.uniqueEntries.length} rows · Count: ${formatINR(addedQty)}`
                  );
                  if (pendingPasteConfirm.fromBulkBox) {
                    setPasteText('');
                    setPastePanelOpen(false);
                  }
                  setPendingPasteConfirm(null);
                }}
                className="px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold cursor-pointer shadow-xs"
              >
                Skip {pendingPasteConfirm.duplicateEntries.length} Duplicates &amp; Add {pendingPasteConfirm.uniqueEntries.length} New
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const addedQty = sumEntriesQty(pendingPasteConfirm.allEntries);
                AppSounds.success();
                onBulkAddEntries(
                  pendingPasteConfirm.allEntries,
                  pendingPasteConfirm.targetRowId
                );
                setTopCopyPasteBanner({
                  mode: 'paste',
                  rows: pendingPasteConfirm.allEntries.length,
                  qty: addedQty,
                });
                showPasteNotice(
                  `Pasted ${pendingPasteConfirm.allEntries.length} rows · Count: ${formatINR(addedQty)}`
                );
                if (pendingPasteConfirm.fromBulkBox) {
                  setPasteText('');
                  setPastePanelOpen(false);
                }
                setPendingPasteConfirm(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-amber-600/15 dark:bg-amber-400/20 border border-amber-500/50 text-amber-950 dark:text-amber-100 hover:bg-amber-600/25 text-xs font-bold cursor-pointer"
            >
              Paste All {pendingPasteConfirm.allEntries.length} Anyway
            </button>
            <button
              type="button"
              onClick={() => {
                AppSounds.tap();
                setPendingPasteConfirm(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-white/10 border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Non-sticky Fixed-Docked Search & Match Bar (immune to iOS WebKit sticky-input scroll jumps) */}
      <div
        ref={searchSlotRef}
        style={
          isScrolledPastSearch || isSearchFocused
            ? { minHeight: `${searchPinMetrics.height}px` }
            : undefined
        }
        className="relative -mx-2 sm:mx-0"
      >
        <div
          ref={stickySearchBarRef}
          style={
            (isScrolledPastSearch || isSearchFocused) && searchPinMetrics.width > 0
              ? {
                  position: 'fixed',
                  top: `${searchPinMetrics.top}px`,
                  left: `${searchPinMetrics.left}px`,
                  width: `${searchPinMetrics.width}px`,
                }
              : undefined
          }
          className={`${
            isSearchFocused
              ? 'z-[35] shadow-md'
              : isScrolledPastSearch
                ? 'z-30 shadow-xs'
                : 'relative z-20'
          } bg-[var(--kk-canvas)] dark:bg-[#071122]/98 pt-0.5 pb-1.5 px-2 sm:px-0 space-y-1.5`}
        >
          <div className="kk-surface-card rounded-2xl p-2 flex items-center gap-1.5 shadow-xs">
            <div
              className="relative flex-1 min-w-0"
              onTouchStart={handleSearchInputTouchPrep}
              onPointerDown={handleSearchInputTouchPrep}
            >
              <Search className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={searchQuery}
                onFocus={handleSearchInputFocus}
                onBlur={handleSearchInputBlur}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && hasNumberFocusSearch && matchedRowIndices.length > 0) {
                    e.preventDefault();
                    searchInputRef.current?.blur();
                    if (matchedRowIndices.length > 1) {
                      setActiveMatchIdx((prev) => (prev + 1) % matchedRowIndices.length);
                    } else if (searchShowContext) {
                      scrollMatchedRowIntoPosition(2, true, activeMatchOriginalIdx);
                    } else {
                      scrollMatchedRowIntoPosition(0, true, 0);
                    }
                  } else if (e.key === 'Escape') {
                    searchInputRef.current?.blur();
                  }
                }}
                placeholder="Search Name, Item (M5), or Number..."
                className="w-full h-8 pl-8 pr-7 text-base sm:text-xs font-medium text-slate-950 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-400 bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-700/80 rounded-xl focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-[var(--kk-brand)] dark:focus:ring-teal-400/70 [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {isSearchFocused && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  AppSounds.tap();
                  searchInputRef.current?.blur();
                }}
                title="Close Keyboard"
                className="sm:hidden h-8 px-3 inline-flex items-center justify-center text-xs font-extrabold text-emerald-950 dark:text-emerald-100 bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-500/25 dark:hover:bg-emerald-500/35 border border-emerald-300 dark:border-emerald-400/45 rounded-xl transition-colors cursor-pointer shrink-0 shadow-xs whitespace-nowrap"
              >
                Done
              </button>
            )}

            <button
              type="button"
              onMouseDown={(e) => {
                if (isSearchFocused) e.preventDefault();
              }}
              onClick={() => {
                AppSounds.tap();
                if (isSearchFocused) {
                  searchInputRef.current?.blur();
                }
                scrollSheetToEdge('top');
              }}
              title="Scroll to Top"
              className={`${
                isSearchFocused ? 'hidden sm:inline-flex' : 'inline-flex'
              } h-8 px-3 items-center justify-center gap-1 text-xs font-bold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] dark:bg-sky-500/25 dark:hover:bg-sky-500/35 dark:border dark:border-sky-400/40 rounded-xl transition-colors cursor-pointer shrink-0 shadow-xs whitespace-nowrap`}
            >
              <ChevronUp className="w-3.5 h-3.5 shrink-0" />
              <span>Top</span>
            </button>
          </div>

        {hasNumberFocusSearch && (
          <div
            className={`rounded-2xl px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-bold border shadow-xs ${
              matchedRowIndices.length > 0
                ? 'bg-amber-50 dark:bg-amber-500/18 border-amber-300 dark:border-amber-400/45 text-amber-950 dark:text-amber-100'
                : 'bg-slate-50 dark:bg-slate-900/85 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            {matchedRowIndices.length > 0 ? (
              <>
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      searchInputRef.current?.blur();
                      if (searchShowContext) {
                        setSearchShowContext(false);
                        scrollSheetToEdge('top');
                      } else {
                        scrollMatchedRowIntoPosition(0, true, 0);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500 text-white font-mono-tabular font-black text-[11px] uppercase cursor-pointer"
                    title="Show searched number at top"
                  >
                    <span>{trimmedSearch}</span>
                    {matchedRowIndices.length > 1 && (
                      <span className="opacity-90">
                        ({safeMatchIdx + 1}/{matchedRowIndices.length})
                      </span>
                    )}
                  </button>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-600 dark:bg-emerald-500/40 text-white font-mono-tabular font-black text-[11px]">
                    <Calculator className="w-3 h-3" />
                    <span>
                      Count:{' '}
                      {formatINR(
                        searchStats?.exactNumQty && searchStats.exactNumQty > 0
                          ? searchStats.exactNumQty
                          : searchStats?.totalQty ?? 0
                      )}
                    </span>
                  </span>
                  <span className="text-[11px] font-semibold text-amber-900/85 dark:text-amber-200 truncate">
                    Row #{activeMatchOriginalIdx + 1} · ↑{aboveMatchCount} upar · ↓{belowMatchCount} niche
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {viewMode === 'table' && (aboveMatchCount > 0 || searchShowContext) && (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        searchInputRef.current?.blur();
                        if (searchShowContext) {
                          setSearchShowContext(false);
                          scrollSheetToEdge('top');
                        } else {
                          setSearchShowContext(true);
                        }
                      }}
                      className="h-7 px-2 inline-flex items-center gap-0.5 rounded-lg bg-white dark:bg-slate-900/80 hover:bg-amber-100 dark:hover:bg-amber-500/25 border border-amber-300 dark:border-amber-400/45 text-amber-950 dark:text-amber-100 text-[11px] font-extrabold cursor-pointer"
                      title={
                        searchShowContext
                          ? 'Matched number ko top par dekhein'
                          : 'Upar aur niche ke rows ke saath dekhein'
                      }
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>{searchShowContext ? 'Top Pe' : 'Upar'}</span>
                    </button>
                  )}
                  {matchedRowIndices.length > 1 && (
                    <div className="inline-flex items-center">
                      <button
                        type="button"
                        aria-label="Previous matching number"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          AppSounds.tap();
                          setActiveMatchIdx(
                            (prev) => (prev - 1 + matchedRowIndices.length) % matchedRowIndices.length
                          );
                        }}
                        className="h-7 w-7 inline-flex items-center justify-center rounded-l-lg bg-white dark:bg-slate-900/80 hover:bg-amber-100 dark:hover:bg-amber-500/25 border border-amber-300 dark:border-amber-400/45 text-amber-950 dark:text-amber-100 cursor-pointer"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next matching number"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          AppSounds.tap();
                          setActiveMatchIdx((prev) => (prev + 1) % matchedRowIndices.length);
                        }}
                        className="h-7 w-7 inline-flex items-center justify-center rounded-r-lg bg-white dark:bg-slate-900/80 hover:bg-amber-100 dark:hover:bg-amber-500/25 border border-l-0 border-amber-300 dark:border-amber-400/45 text-amber-950 dark:text-amber-100 cursor-pointer"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <span className="text-[11px] font-semibold">
                <strong className="font-mono-tabular text-slate-900 dark:text-white uppercase">
                  {trimmedSearch}
                </strong>{' '}
                — koi matching number nahi mila
                {sellerNumberSearch && baseFilteredRows.length > 0 && (
                  <span className="ml-1.5 text-slate-500 dark:text-slate-400 font-mono-tabular">
                    ({sellerNumberSearch.sellerQuery.toUpperCase()}: {formatINR(baseFilteredRows.length)}{' '}
                    {baseFilteredRows.length === 1 ? 'row' : 'rows'})
                  </span>
                )}
              </span>
            )}
          </div>
        )}

        {trimmedSearch && !hasNumberFocusSearch && searchStats && (
          <div
            className={`rounded-2xl px-3 py-1.5 flex items-center justify-between gap-2 text-xs font-bold border shadow-xs ${
              searchStats.rowCount > 0
                ? 'bg-emerald-50 dark:bg-emerald-500/18 border-emerald-300 dark:border-emerald-400/45 text-emerald-950 dark:text-emerald-100'
                : 'bg-slate-50 dark:bg-slate-900/85 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            {searchStats.rowCount > 0 ? (
              <>
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[var(--kk-brand)] dark:bg-sky-500/40 text-white font-mono-tabular font-black text-[11px] uppercase">
                    {isItemSearch ? `Item: ${trimmedSearch.toUpperCase()}` : trimmedSearch}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-600 dark:bg-emerald-500/40 text-white font-mono-tabular font-black text-[11px]">
                    <Calculator className="w-3 h-3" />
                    <span>Count: {formatINR(searchStats.totalQty)}</span>
                  </span>
                </div>
                <span className="font-mono-tabular text-[11px] font-extrabold text-emerald-900/85 dark:text-emerald-200 shrink-0">
                  {formatINR(searchStats.rowCount)} {searchStats.rowCount === 1 ? 'row' : 'rows'}
                </span>
              </>
            ) : (
              <span className="text-[11px] font-semibold">
                <strong className="font-mono-tabular text-slate-900 dark:text-white uppercase">
                  {isItemSearch ? `Item ${trimmedSearch.toUpperCase()}` : trimmedSearch}
                </strong>{' '}
                — koi matching entry nahi mila
              </span>
            )}
          </div>
        )}

        {pastedSummary && (
          <div className="bg-blue-50 dark:bg-sky-500/20 border-2 border-blue-600 dark:border-cyan-400/70 text-blue-950 dark:text-sky-100 rounded-2xl px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-blue-600 dark:bg-cyan-500/35 dark:border dark:border-cyan-300/45 text-white font-mono-tabular">
                <Calculator className="w-3.5 h-3.5" />
                <span>SUM: {formatINR(pastedSummary.qtySum)}</span>
              </span>
              <span className="text-[11px] font-bold text-blue-900 dark:text-sky-200 font-mono-tabular">
                ({pastedSummary.visibleCount} {pastedSummary.visibleCount === 1 ? 'row' : 'rows'})
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  const chosen = filteredRows.filter((r) => highlightedSet.has(r.id));
                  const text = formatSessionRowsForCopy(chosen, 'sheet', sessionDefaultItem);
                  if (!text) return;
                  await writeClipboard(text);
                  AppSounds.success();
                  setTopCopyPasteBanner({
                    mode: 'copy',
                    rows: chosen.length,
                    qty: pastedSummary.qtySum,
                  });
                  showPasteNotice(`Copied ${chosen.length} pasted rows (Count: ${formatINR(pastedSummary.qtySum)})`);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-blue-900 dark:text-sky-100 bg-white dark:bg-white/10 hover:bg-blue-100 dark:hover:bg-white/20 border border-blue-300 dark:border-sky-400/40 rounded-lg cursor-pointer transition-colors"
              >
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </button>
              {onDismissPasteHighlight && (
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    onDismissPasteHighlight();
                  }}
                  className="px-2.5 py-1 text-[11px] font-bold text-white bg-blue-600 dark:bg-teal-500/35 hover:bg-blue-700 dark:hover:bg-teal-500/50 dark:border dark:border-teal-300/45 rounded-lg cursor-pointer transition-colors"
                >
                  OK
                </button>
              )}
            </div>
          </div>
        )}

        {isScrolledPastSearch && topCopyPasteBanner && !pastedSummary && (
          <div
            className={`rounded-2xl px-3 py-1.5 border flex items-center justify-between gap-2 text-xs font-bold shadow-xs ${
              topCopyPasteBanner.mode === 'paste'
                ? 'bg-blue-50 dark:bg-sky-500/20 border-blue-400 dark:border-cyan-400/60 text-blue-950 dark:text-sky-100'
                : 'bg-emerald-50 dark:bg-emerald-500/20 border-emerald-400 dark:border-emerald-400/60 text-emerald-950 dark:text-emerald-100'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 font-mono-tabular">
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase text-white ${
                  topCopyPasteBanner.mode === 'paste' ? 'bg-blue-600' : 'bg-emerald-600'
                }`}
              >
                {topCopyPasteBanner.mode === 'paste' ? 'Pasted' : 'Copied'}
              </span>
              <span className="font-black">Count: {formatINR(topCopyPasteBanner.qty)}</span>
              <span className="text-[11px] opacity-80">
                ({topCopyPasteBanner.rows} {topCopyPasteBanner.rows === 1 ? 'row' : 'rows'})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTopCopyPasteBanner(null)}
              aria-label="Dismiss copy/paste count"
              className="p-0.5 opacity-75 hover:opacity-100 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        </div>
      </div>

      {/* Compact Sheet Actions Bar (Undo/Redo + Paste/Copy) */}
      <div className="kk-surface-card rounded-2xl px-2 py-2 flex items-center justify-between sm:justify-end gap-1.5 overflow-x-auto no-scrollbar">
        {!readOnly && (
          <>
            <div className="inline-flex items-center shrink-0">
              <button
                type="button"
                disabled={!canUndo}
                onClick={() => {
                  AppSounds.tap();
                  onUndo();
                  showPasteNotice('Undid last change');
                }}
                className="h-8 inline-flex items-center gap-1 px-2.5 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-slate-50 dark:bg-white/10 hover:bg-slate-100 dark:hover:bg-white/18 border border-slate-200 dark:border-slate-600/60 rounded-l-xl cursor-pointer disabled:opacity-40 disabled:cursor-default"
                title="Undo (Ctrl+Z)"
              >
                <Undo2 className="w-3 h-3" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={() => {
                  AppSounds.tap();
                  onRedo();
                  showPasteNotice('Redid change');
                }}
                className="h-8 inline-flex items-center gap-1 px-2.5 text-[11px] font-bold text-slate-800 dark:text-slate-100 bg-slate-50 dark:bg-white/10 hover:bg-slate-100 dark:hover:bg-white/18 border border-l-0 border-slate-200 dark:border-slate-600/60 rounded-r-xl cursor-pointer disabled:opacity-40 disabled:cursor-default"
                title="Redo (Ctrl+Y)"
              >
                <Redo2 className="w-3 h-3" />
                <span>Redo</span>
              </button>
            </div>

            {!(enableAiScanner && aiScannerAuth) && (
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setPastePanelOpen((v) => !v);
                }}
                className={`shrink-0 h-8 inline-flex items-center gap-1 px-2.5 text-[11px] font-bold rounded-xl border cursor-pointer transition-colors ${
                  pastePanelOpen
                    ? 'bg-[var(--kk-brand)] text-white border-[var(--kk-brand)] dark:bg-teal-500/30 dark:text-teal-100 dark:border-teal-400/60'
                    : 'bg-indigo-50 dark:bg-sky-500/18 hover:bg-indigo-100 dark:hover:bg-sky-500/28 text-[var(--kk-brand)] dark:text-sky-200 border-indigo-200 dark:border-sky-400/40'
                }`}
              >
                <ClipboardPaste className="w-3 h-3" />
                <span>Paste</span>
              </button>
            )}
          </>
        )}

        {enableAiScanner && aiScannerAuth && (
          <button
            type="button"
            onClick={() => {
              AppSounds.tap();
              setAiScannerOpen(true);
            }}
            className="shrink-0 h-8 inline-flex items-center gap-1.5 px-3 text-[11px] font-extrabold rounded-xl border cursor-pointer transition-colors bg-gradient-to-r from-indigo-600 to-teal-600 hover:from-indigo-700 hover:to-teal-700 text-white border-indigo-600/80 shadow-xs"
            title="Paste text, sheet rows, or up to 50 photos into 3-column tab format"
          >
            <Sparkles className="w-3 h-3" />
            <span>Paste / AI Scan</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleCopySelectionOrSheet()}
          disabled={filledRowCount === 0 && !hasSelection}
          className={`shrink-0 h-8 inline-flex items-center gap-1 px-2.5 text-[11px] font-bold rounded-xl border cursor-pointer disabled:opacity-40 transition-colors ${
            copiedBanner
              ? 'bg-emerald-700 text-white border-emerald-700 dark:bg-emerald-500/30 dark:text-emerald-100 dark:border-emerald-400/60'
              : 'bg-slate-50 dark:bg-white/10 hover:bg-slate-100 dark:hover:bg-white/18 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-600/60'
          }`}
        >
          {copiedBanner ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          <span>{copiedBanner ? 'Copied' : selectedRowIds.size > 0 ? `Copy (${selectedRowIds.size})` : 'Copy'}</span>
        </button>
      </div>

      {/* FIT-ON-ONE-SCREEN TABLE VIEW: Virtualized for 15,000+ rows at 60fps */}
      {viewMode === 'table' ? (
        <div className="space-y-1.5">
          {isVirtualized && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-100/90 dark:bg-slate-900/80 border border-slate-200 dark:border-teal-400/25 rounded-xl text-[11px] font-bold text-slate-700 dark:text-slate-300">
              <span className="font-mono-tabular truncate">
                Showing rows {virtualWindow.startIdx + 1}–{Math.min(filteredRows.length, virtualWindow.endIdx + 1)} of{' '}
                <strong className="text-slate-950 dark:text-teal-200">{formatINR(filteredRows.length)}</strong>
                {' · '}Count:{' '}
                <strong className="text-emerald-700 dark:text-emerald-300">{formatINR(filteredTotalQty)}</strong>
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    scrollSheetToEdge('top');
                  }}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg bg-white dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/18 border border-slate-200 dark:border-slate-600/60 text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  <ChevronUp className="w-3 h-3" />
                  <span>Top</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    scrollSheetToEdge('bottom');
                  }}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] dark:bg-teal-500/25 dark:hover:bg-teal-500/35 dark:border dark:border-teal-400/45 text-white cursor-pointer"
                >
                  <ChevronDown className="w-3 h-3" />
                  <span>Bottom</span>
                </button>
              </div>
            </div>
          )}
          <div ref={tableScrollRef}>
            <div
              ref={tableContainerRef}
              className="relative"
              onClickCapture={(e) => {
                if (
                  suppressFocusAnchorRef.current ||
                  performance.now() - longPressActivatedAtRef.current < 550
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              onFocusCapture={(e) => {
                if (
                  suppressFocusAnchorRef.current ||
                  performance.now() - longPressActivatedAtRef.current < 550
                ) {
                  e.stopPropagation();
                  if (e.target instanceof HTMLElement) {
                    e.target.blur();
                  }
                }
              }}
            >
              <div
                className={`kk-surface-card rounded-2xl overflow-hidden ${
                  isTouchDragging ? 'select-none touch-none' : ''
                }`}
              >
                <table className="w-full table-fixed border-collapse">
                  <thead ref={theadRef}>
                    <tr className="kk-table-head text-white text-[10.5px] sm:text-xs font-bold uppercase tracking-[0.03em] whitespace-nowrap">
                      <th className="w-[5.5%] sm:w-[4%] px-0.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        <input
                          type="checkbox"
                          aria-label="Select all rows"
                          checked={allFilteredSelected}
                          onChange={handleToggleSelectAll}
                          className="kk-sheet-checkbox w-4 h-4 accent-blue-500 cursor-pointer align-middle"
                        />
                      </th>
                      <th className="hidden sm:table-cell sm:w-[5.5%] px-1 py-2.5 sm:py-3 text-center border-r border-white/10">
                        Time
                      </th>
                      <th className="w-[17%] sm:w-[16%] px-0.5 sm:px-1.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        Name
                      </th>
                      <th className="w-[9%] sm:w-[9%] px-0.5 sm:px-1.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        Item
                      </th>
                      <th className="w-[13%] sm:w-[13%] px-0.5 sm:px-1.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        Start
                      </th>
                      <th className="w-[10.5%] sm:w-[12%] px-0.5 sm:px-1.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        End
                      </th>
                      <th className="w-[11.5%] sm:w-[10.5%] px-0.5 sm:px-1.5 py-2.5 sm:py-3 text-center border-r border-white/10">
                        Qty
                      </th>
                      <th className="w-[26.5%] sm:w-[24.5%] px-0.5 sm:px-2 py-2.5 sm:py-3 text-center border-r border-white/10 whitespace-nowrap">
                        Limit Status
                      </th>
                      <th className="w-[7%] sm:w-[5.5%] px-0 py-2.5 sm:py-3 text-center"></th>
                    </tr>
                  </thead>
                  <tbody
                    ref={tbodyRef}
                    className={`divide-y divide-slate-200/80 dark:divide-slate-700/55 text-slate-950 dark:text-slate-100 ${
                      isTouchDragging ? 'pointer-events-none select-none' : ''
                    }`}
                  >
                    {isVirtualized && virtualWindow.topSpacerPx > 0 && (
                      <tr aria-hidden="true" style={{ height: virtualWindow.topSpacerPx }}>
                        <td colSpan={9} className="p-0 border-0" />
                      </tr>
                    )}
                    {filteredRows
                      .slice(
                        isVirtualized ? virtualWindow.startIdx : 0,
                        isVirtualized ? virtualWindow.endIdx + 1 : filteredRows.length
                      )
                      .map((row, sliceOffset) => {
                        const visibleIdx = (isVirtualized ? virtualWindow.startIdx : 0) + sliceOffset;
                        const prevVisibleRow = filteredRows[visibleIdx - 1];
                        const nextVisibleRow = filteredRows[visibleIdx + 1];
                        const isPastedRow = highlightedSet.has(row.id);
                        const isPastedTop =
                          isPastedRow && (!prevVisibleRow || !highlightedSet.has(prevVisibleRow.id));
                        const isPastedBottom =
                          isPastedRow && (!nextVisibleRow || !highlightedSet.has(nextVisibleRow.id));
                        const isActiveSearchMatch =
                          hasNumberFocusSearch && row.id === activeMatchedRowId;
                        const isOtherSearchMatch =
                          hasNumberFocusSearch && !isActiveSearchMatch && matchedRowIdSet.has(row.id);
                        const isMasterPortalRow = Boolean(
                          highlightMasterPortalRows &&
                            (row.id.startsWith('seller::') || row.id.startsWith('sub::'))
                        );

                        return (
                          <VirtualSheetTableRow
                            key={row.id}
                            row={row}
                            visibleIdx={visibleIdx}
                            sessionId={sessionId}
                            sessionDefaultItem={sessionDefaultItem}
                            readOnly={readOnly}
                            allowReadOnlyRangeDrag={allowReadOnlyRangeDrag}
                            commitDelayMs={commitDelayMs}
                            isRowSelected={selectedRowIds.has(row.id)}
                            isPastedRow={isPastedRow}
                            isPastedTop={isPastedTop}
                            isPastedBottom={isPastedBottom}
                            isActiveSearchMatch={isActiveSearchMatch}
                            isOtherSearchMatch={isOtherSearchMatch}
                            isMasterPortalRow={isMasterPortalRow}
                            nextVisibleRowId={nextVisibleRow ? nextVisibleRow.id : null}
                            nameOptionNodes={nameOptionNodes}
                            onToggleCheckbox={handleToggleRowCheckboxStable}
                            onCellTouchStart={handleCellTouchStartStable}
                            onCellMouseDown={handleCellMouseDownStable}
                            onCellFocus={handleCellInputFocusStable}
                            onReadOnlyCellTap={handleReadOnlyCellTapStable}
                            onUpdateRow={onUpdateRowStable}
                            onSmartPaste={handleSmartCellPasteStable}
                            onFocusField={focusFieldStable}
                            onInspectOverLimit={handleInspectOverLimitRow}
                            onRequestDeleteRow={handleRequestDeleteSingleRow}
                          />
                        );
                      })}
                    {isVirtualized && virtualWindow.bottomSpacerPx > 0 && (
                      <tr aria-hidden="true" style={{ height: virtualWindow.bottomSpacerPx }}>
                        <td colSpan={9} className="p-0 border-0" />
                      </tr>
                    )}
                    {filteredRows.length === 0 && (
                      <tr className="bg-white dark:bg-[#0B1528]/90">
                        <td colSpan={9} className="px-4 py-8 text-center text-xs font-semibold text-slate-600 dark:text-slate-400">
                          <span>No entries match the current filter.</span>
                        </td>
                      </tr>
                    )}
                  </tbody>
            {filledRowCount > 0 && (
              <tfoot className="border-t-2 border-slate-300 dark:border-slate-600/70 bg-slate-50/90 dark:bg-[#0E1C36] text-[11px] sm:text-xs font-mono-tabular">
                <tr className="border-b border-slate-200/90 dark:border-slate-700/60">
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2" />
                  <td className="hidden sm:table-cell border-r border-slate-200/70 dark:border-slate-700/55 py-2" />
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2 px-1 text-center font-sans font-extrabold text-slate-900 dark:text-white tracking-wide">
                    TOTAL
                  </td>
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2" />
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2" />
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2" />
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2 px-0.5 text-center font-extrabold text-slate-950 dark:text-cyan-200 whitespace-nowrap overflow-hidden">
                    {(() => {
                      const totalQtyStr = formatINR(computation.totalQty);
                      const qtySizeClass =
                        totalQtyStr.length >= 7
                          ? 'text-[9px] tracking-[-0.03em]'
                          : totalQtyStr.length >= 6
                            ? 'text-[10px] tracking-[-0.02em]'
                            : 'text-[11px]';
                      return (
                        <span className={`block w-full truncate ${qtySizeClass} sm:text-xs sm:tracking-normal`}>
                          {totalQtyStr}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-2 text-center font-extrabold whitespace-nowrap">
                    {computation.overLimitTotal > 0 ? (
                      <div className="flex flex-col items-center leading-tight gap-0.5">
                        <span className="text-slate-950 dark:text-rose-200">
                          Total {computation.overLimitTotal}
                        </span>
                        {incrementalLimit.hasSentHistory && incrementalLimit.alreadySentTotal > 0 && (
                          <span className="text-[9.5px] font-bold font-mono-tabular">
                            {incrementalLimit.newTotal > 0 ? (
                              <span className="text-emerald-700 dark:text-emerald-300">
                                New {incrementalLimit.newTotal} · Sent {incrementalLimit.alreadySentTotal}
                              </span>
                            ) : (
                              <span className="text-emerald-700 dark:text-emerald-300">
                                ✓ All Sent
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-300">
                        {filledRowCount} {filledRowCount === 1 ? 'row' : 'rows'}
                      </span>
                    )}
                  </td>
                  <td className="py-2" />
                </tr>
                {computation.overLimitTotal > 0 && !hideLimitDispatch && (
                  <tr>
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="hidden sm:table-cell border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5" />
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5 text-center font-semibold text-slate-400 dark:text-slate-500">
                      {incrementalLimit.newTotal > 0 ? incrementalLimit.newTotal : 0}
                    </td>
                    <td className="border-r border-slate-200/70 dark:border-slate-700/55 py-1.5 px-1 text-center whitespace-nowrap">
                      <div className="inline-flex items-center justify-center gap-1.5">
                        {incrementalLimit.newTotal > 0 && incrementalLimit.waUrl ? (
                          <a
                            href={incrementalLimit.waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={handleDispatchLimitClick}
                            className="font-bold text-blue-600 dark:text-teal-300 underline hover:text-blue-800 dark:hover:text-teal-200 cursor-pointer"
                          >
                            {incrementalLimit.hasSentHistory
                              ? `Send new (${incrementalLimit.newTotal})`
                              : 'Send limit'}
                          </a>
                        ) : (
                          <span className="font-extrabold text-emerald-700 dark:text-emerald-300">
                            ✓ Sent ({incrementalLimit.alreadySentTotal})
                          </span>
                        )}
                        {incrementalLimit.hasSentHistory && (
                          <button
                            type="button"
                            onClick={handleResetSentLimit}
                            title="Reset sent history to send full limit again"
                            className="px-1.5 py-0.5 text-[9.5px] font-bold rounded-md bg-slate-200/90 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-1.5" />
                  </tr>
                )}
              </tfoot>
            )}
          </table>
          </div>

          {/* Single Persistent Google Sheets Selection Box (bottom-right drag dot always ready on cell select; both dots on long-press/multi-select) */}
          {cellRangeBounds && overlayRect && (
            <div
              ref={selectionBoxRef}
              aria-hidden="true"
              style={{
                transform: `translate3d(${overlayRect.left}px, ${overlayRect.top}px, 0)`,
                width: `${overlayRect.width}px`,
                height: `${overlayRect.height}px`,
              }}
              className={`pointer-events-none absolute top-0 left-0 z-10 border-2 border-blue-600 dark:border-teal-400 will-change-transform ${
                hasMultiCellRange
                  ? 'bg-blue-500/[0.14] dark:bg-teal-400/[0.16]'
                  : 'bg-blue-500/[0.05] dark:bg-teal-400/[0.08]'
              }`}
            >
              {(showSelectionHandles || hasMultiCellRange || isTouchDragging) && (
                <span
                  ref={topLeftHandleRef}
                  key="sheet-handle-tl"
                  role="presentation"
                  aria-label="Drag selection start handle"
                  onMouseDown={(e) => startCornerHandleDrag('topLeft', e)}
                  style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', touchAction: 'none' }}
                  className="pointer-events-auto absolute -top-[16px] -left-[16px] w-8 h-8 flex items-center justify-center z-20 touch-none cursor-nwse-resize select-none"
                >
                  <span className="w-[12px] h-[12px] rounded-full bg-blue-600 dark:bg-teal-400 ring-2 ring-white dark:ring-slate-950 shadow-md pointer-events-none" />
                </span>
              )}
              <span
                ref={bottomRightHandleRef}
                key="sheet-handle-br"
                role="presentation"
                aria-label="Drag selection end handle"
                onMouseDown={(e) => startCornerHandleDrag('bottomRight', e)}
                style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', touchAction: 'none' }}
                className={`pointer-events-auto absolute flex items-center justify-center z-20 touch-none cursor-nwse-resize select-none ${
                  showSelectionHandles || hasMultiCellRange || isTouchDragging
                    ? '-bottom-[16px] -right-[16px] w-8 h-8'
                    : '-bottom-[13px] -right-[13px] w-[26px] h-[26px]'
                }`}
              >
                <span className="w-[12px] h-[12px] rounded-full bg-blue-600 dark:bg-teal-400 ring-2 ring-white dark:ring-slate-950 shadow-md pointer-events-none" />
              </span>
            </div>
          )}
        </div>
        {hasNumberFocusSearch && matchedRowIndices.length > 0 && (
          <div aria-hidden="true" className="h-[38vh] pointer-events-none" />
        )}
        </div>
        </div>
      ) : (
        /* CARDS VIEW (windowed so 15,000+ rows never freeze) */
        <div ref={cardListRef} className="space-y-3">
          {cardRows.slice(0, visibleCardsLimit).map((row, cardIdx) => {
            const isAutofilled = row.name.trim() === '' && row.resolvedName !== '';
            const nextCardRow = cardRows[cardIdx + 1];
            const isCardSelected = selectedRowIds.has(row.id);
            const isCardPasted = highlightedSet.has(row.id);
            const isCardActiveMatch = hasNumberFocusSearch && row.id === activeMatchedRowId;
            const isCardOtherMatch =
              hasNumberFocusSearch && !isCardActiveMatch && matchedRowIdSet.has(row.id);
            return (
              <div
                key={row.id}
                data-card-row-id={row.id}
                className={`border rounded-2xl p-3.5 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${
                  isCardActiveMatch
                    ? 'bg-amber-50 dark:bg-amber-500/20 border-amber-500 dark:border-amber-400 ring-2 ring-amber-400'
                    : isCardOtherMatch
                      ? 'bg-amber-50/50 dark:bg-amber-500/12 border-amber-300 dark:border-amber-400/50'
                      : isCardSelected
                        ? 'bg-blue-50/80 dark:bg-teal-500/18 border-blue-500 dark:border-teal-400 ring-1 ring-blue-500 dark:ring-teal-400'
                        : isCardPasted
                          ? 'bg-blue-50/45 dark:bg-sky-500/15 border-blue-500 dark:border-sky-400'
                          : row.statusType === 'overlimit'
                            ? 'bg-rose-50/70 dark:bg-rose-950/55 border-rose-200 dark:border-rose-500/40'
                            : 'bg-white dark:bg-[#0B1528]/92 border-slate-200/90 dark:border-slate-700/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Select row ${row.rowIndex + 2}`}
                    checked={isCardSelected}
                    onClick={(e) => handleToggleRowCheckbox(row.id, cardIdx, e.shiftKey)}
                    onChange={() => {}}
                    className="kk-sheet-checkbox w-4 h-4 accent-[var(--kk-brand)] cursor-pointer shrink-0"
                  />
                  <span className="text-sm font-bold font-mono-tabular text-slate-700 dark:text-sky-200 bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/70 px-2.5 py-1 rounded-lg">
                    {sessionId} · #{row.rowIndex + 2}
                  </span>
                  <select
                    aria-label={`Row ${row.rowIndex + 2} Seller Name`}
                    disabled={readOnly}
                    value={row.name}
                    onChange={(e) => !readOnly && onUpdateRow(row.id, { name: e.target.value })}
                    className={`flex-1 min-w-0 px-2.5 py-2 text-sm font-bold rounded-xl border border-slate-200 dark:border-slate-700/70 focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none disabled:opacity-90 ${
                      isAutofilled
                        ? 'text-[var(--kk-brand)] dark:text-sky-300 bg-slate-50 dark:bg-slate-900/80'
                        : 'text-slate-950 dark:text-white bg-white dark:bg-slate-900/90'
                    }`}
                  >
                    <option value="" className="dark:bg-slate-900 dark:text-slate-200">
                      {isAutofilled ? `↳ ${row.resolvedName}` : 'Select Seller'}
                    </option>
                    {availableNames.map((n) => (
                      <option key={n} value={n} className="dark:bg-slate-900 dark:text-white">
                        {n}
                      </option>
                    ))}
                  </select>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        const labelParts = [
                          row.resolvedName || row.name || 'Blank row',
                          row.item || '',
                          row.start ? (row.end ? `${row.start}-${row.end}` : row.start) : '',
                          row.qty > 0 ? `Qty ${row.qty}` : '',
                        ].filter(Boolean);
                        AppSounds.warning();
                        setPendingDeleteConfirm({
                          mode: 'single',
                          rowIds: [row.id],
                          summary: labelParts.join(' · '),
                        });
                      }}
                      title="Delete row"
                      className="p-2 text-slate-600 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-400 bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/70 rounded-xl cursor-pointer transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Item</span>
                    <div className="ios-compact-wrap-md">
                      <input
                        type="text"
                        disabled={readOnly}
                        list={`item-options-${sessionId}`}
                        value={row.item}
                        placeholder={sessionDefaultItem}
                        onChange={(e) =>
                          !readOnly &&
                          onUpdateRow(row.id, {
                            item: e.target.value.toUpperCase(),
                            qtyOverride: '',
                            rangeOverride: '',
                          })
                        }
                        onBlur={(e) => {
                          if (readOnly) return;
                          const normalized = normalizeSessionItem(e.target.value, sessionPrefix, false);
                          if (normalized !== row.item) {
                            onUpdateRow(row.id, {
                              item: normalized,
                              qtyOverride: '',
                              rangeOverride: '',
                            });
                          }
                        }}
                        onPaste={(e) => handleSmartCellPaste(e, row.id)}
                        className="ios-compact-input-md w-full px-1.5 py-1.5 text-sm font-bold font-mono-tabular uppercase text-center text-slate-950 dark:text-teal-200 bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/70 rounded-xl focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none disabled:opacity-90"
                      />
                    </div>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Start</span>
                    <div className="ios-compact-wrap-md">
                      <input
                        type="text"
                        disabled={readOnly}
                        inputMode="numeric"
                        data-row-field={`card-start-${row.id}`}
                        value={row.start}
                        placeholder="00000"
                        onChange={(e) => {
                          if (readOnly) return;
                          const prevLen = row.start.length;
                          const nextVal = e.target.value.replace(/\D/g, '').slice(0, 5);
                          onUpdateRow(row.id, {
                            start: nextVal,
                            qtyOverride: '',
                            rangeOverride: '',
                          });
                          if (nextVal.length === 5 && prevLen < 5) {
                            focusField(`input[data-row-field="card-end-${row.id}"]`);
                          }
                        }}
                        onPaste={(e) => handleSmartCellPaste(e, row.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            focusField(`input[data-row-field="card-end-${row.id}"]`);
                          }
                        }}
                        className="ios-compact-input-md w-full px-1 py-1.5 text-sm font-bold font-mono-tabular text-center text-slate-950 dark:text-white bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/70 rounded-xl focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none disabled:opacity-90"
                      />
                    </div>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">End</span>
                    <div className="ios-compact-wrap-md">
                      <input
                        type="text"
                        disabled={readOnly}
                        inputMode="numeric"
                        data-row-field={`card-end-${row.id}`}
                        value={row.end}
                        placeholder="-"
                        onChange={(e) =>
                          !readOnly &&
                          onUpdateRow(row.id, {
                            end: e.target.value.replace(/\D/g, '').slice(0, 5),
                            qtyOverride: '',
                            rangeOverride: '',
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && nextCardRow) {
                            e.preventDefault();
                            focusField(`input[data-row-field="card-start-${nextCardRow.id}"]`);
                          }
                        }}
                        className="ios-compact-input-md w-full px-1 py-1.5 text-sm font-bold font-mono-tabular text-center text-slate-950 dark:text-slate-100 bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/70 rounded-xl focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none disabled:opacity-90"
                      />
                    </div>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Qty</span>
                    <div className="ios-compact-wrap-md">
                      <input
                        type="number"
                        disabled={readOnly}
                        value={row.qtyOverride !== '' ? row.qtyOverride : row.qty || ''}
                        placeholder="0"
                        onChange={(e) => !readOnly && onUpdateRow(row.id, { qtyOverride: e.target.value })}
                        className="ios-compact-input-md w-full px-1 py-1.5 text-sm font-bold font-mono-tabular text-right text-slate-950 dark:text-cyan-200 bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/70 rounded-xl focus:border-[var(--kk-brand)] dark:focus:border-teal-400 focus:outline-none disabled:opacity-90"
                      />
                    </div>
                  </label>
                </div>

                {row.statusType !== 'empty' && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-700/60 text-sm font-mono-tabular">
                    {row.statusType === 'ok' && (
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Limit Status: OK</span>
                      </span>
                    )}
                    {row.statusType === 'warning' && (
                      <span className="inline-flex items-center gap-1 font-bold text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="w-4 h-4" />
                        <span>OK (Merged on last row)</span>
                      </span>
                    )}
                    {row.statusType === 'invalid' && (
                      <span className="inline-flex items-center gap-1 font-bold text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="w-4 h-4" />
                        <span>Invalid Qty / End</span>
                      </span>
                    )}
                    {row.statusType === 'overlimit' && (
                      <div className="space-y-1.5">
                        <div className="font-bold text-rose-700 dark:text-rose-200 whitespace-pre-line">
                          {row.limitStatus}
                        </div>
                        {row.overLimitBreakdowns && row.overLimitBreakdowns.length > 0 && (
                          <div className="space-y-1 font-sans">
                            {row.overLimitBreakdowns.map((grp) => (
                              <div key={grp.id} className="flex flex-wrap items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded-md bg-slate-900 dark:bg-rose-500/25 dark:border dark:border-rose-400/40 text-white dark:text-rose-100 text-xs font-mono-tabular font-bold">
                                  {grp.startNum} Total {grp.totalQtyPerNum}
                                </span>
                                {grp.sellers.map((s) => (
                                  <span
                                    key={s.sellerName}
                                    className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900/90 border border-rose-200 dark:border-rose-500/35 text-xs font-bold text-slate-900 dark:text-slate-100"
                                  >
                                    {s.sellerName}:{' '}
                                    <span className="font-mono-tabular text-rose-700 dark:text-rose-300">{s.qty}</span>
                                  </span>
                                ))}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {cardRows.length > visibleCardsLimit && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => {
                  AppSounds.tap();
                  setVisibleCardsLimit((prev) => prev + 100);
                }}
                className="px-4 py-2 text-xs font-extrabold text-white bg-[var(--kk-brand)] hover:bg-[var(--kk-brand-hover)] rounded-xl shadow-xs cursor-pointer"
              >
                Load +100 More Rows ({formatINR(cardRows.length - visibleCardsLimit)} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      {/* Google Sheets-style Floating fx Live Calculation Bar & Modals — portaled to document.body so they ALWAYS stay pinned right in front of dragged rows on screen */}
      {typeof document !== 'undefined' &&
        createPortal(
          <>
            <AnimatePresence>
              {hasSelection && selectionCalc ? (
                <motion.div
                  key="fx-selection-bar"
                  initial={{ opacity: 0, y: 20, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 16, scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                  role="region"
                  aria-label="Selection actions"
                  className={`fixed bottom-[calc(4.9rem+env(safe-area-inset-bottom))] left-2 right-2 lg:left-auto lg:right-6 lg:bottom-5 z-40 bg-white dark:bg-[#0D1A32] text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-teal-400/35 rounded-2xl shadow-2xl overflow-hidden ${
                    isTouchDragging ? 'pointer-events-none' : ''
                  }`}
                >
            {/* Google Sheets fx Stats Row: fx | SUM | AVG | MAX | MIN | COUNT */}
            <div className="flex items-stretch border-b border-slate-200 dark:border-slate-700/70 bg-white dark:bg-[#0B162C] overflow-x-auto no-scrollbar font-mono-tabular">
              <div className="shrink-0 px-3 py-2 flex items-center justify-center border-r border-slate-200 dark:border-slate-700/70 bg-slate-50 dark:bg-slate-900/90">
                <span className="font-serif italic font-extrabold text-base text-blue-600 dark:text-teal-300 select-none">
                  fx
                </span>
              </div>
              {selectionCalc.numericCount > 0 ? (
                <>
                  <div className="shrink-0 px-3 py-2 border-r border-slate-200 dark:border-slate-700/70 text-xs font-extrabold text-slate-950 dark:text-white whitespace-nowrap bg-blue-50/60 dark:bg-teal-500/15">
                    SUM: <span className="text-blue-700 dark:text-teal-300">{formatINR(selectionCalc.sum)}</span>
                  </div>
                  <div className="shrink-0 px-3 py-2 border-r border-slate-200 dark:border-slate-700/70 text-xs font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    AVG: {formatINR(selectionCalc.avg)}
                  </div>
                  <div className="shrink-0 px-3 py-2 border-r border-slate-200 dark:border-slate-700/70 text-xs font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    MAX: {formatINR(selectionCalc.max)}
                  </div>
                  <div className="shrink-0 px-3 py-2 border-r border-slate-200 dark:border-slate-700/70 text-xs font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    MIN: {formatINR(selectionCalc.min)}
                  </div>
                  <div className="shrink-0 px-3 py-2 text-xs font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    COUNT: {selectionCalc.count}
                  </div>
                </>
              ) : (
                <div className="px-3 py-2 text-xs font-sans font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                  COUNT: {selectionCalc.count} {selectionCalc.mode === 'rows' ? 'rows' : 'cells'}
                </div>
              )}
            </div>

            {!isTouchDragging && (
              <div className="px-2.5 py-2 bg-[var(--kk-brand)] text-white flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {selectedRowIds.size >= 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        AppSounds.tap();
                        setRangeSelectMode((v) => !v);
                      }}
                      className={`shrink-0 px-2.5 py-1.5 text-[11px] font-bold rounded-xl cursor-pointer border ${
                        rangeSelectMode
                          ? 'bg-sky-400 text-slate-950 border-sky-300'
                          : 'bg-white/15 hover:bg-white/25 text-white border-white/25'
                      }`}
                    >
                      {rangeSelectMode ? 'Tap End Row...' : 'Range'}
                    </button>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={handleOpenBulkEdit}
                      className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-xl cursor-pointer transition-colors ${
                        bulkEditOpen
                          ? 'bg-sky-400 text-slate-950'
                          : 'bg-white/15 hover:bg-white/25 text-white'
                      }`}
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Edit</span>
                    </button>
                  )}
                  {!readOnly && selectionCalc.canFillDown && (
                    <button
                      type="button"
                      onClick={handleFillDownSelection}
                      className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                      <span>Fill ↓</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopySelectionOrSheet()}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-white text-[var(--kk-brand)] hover:bg-indigo-50 rounded-xl cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy</span>
                  </button>
                  {!readOnly && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCutSelection()}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-white/15 hover:bg-white/25 text-white rounded-xl cursor-pointer"
                      >
                        <Scissors className="w-3 h-3" />
                        <span>Cut</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePasteAtSelection()}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-indigo-500/40 hover:bg-indigo-500/60 border border-indigo-300/30 text-white rounded-xl cursor-pointer"
                      >
                        <ClipboardPaste className="w-3 h-3" />
                        <span>Paste</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleClearSelection}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-xl cursor-pointer"
                      >
                        <Eraser className="w-3 h-3" />
                        <span>Clear</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteSelectedRows}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={clearSelection}
                  aria-label="Clear selection"
                  className="shrink-0 p-1 text-white/80 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {bulkEditOpen && !isTouchDragging && !readOnly && (
              <form
                onSubmit={handleApplyBulkEdit}
                className="flex items-center gap-2 px-2.5 py-2 bg-[var(--kk-brand)] border-t border-white/15"
              >
                {hasMultiCellRange && cellRangeBounds?.minCol === 0 && cellRangeBounds?.maxCol === 0 ? (
                  <select
                    value={bulkEditValue}
                    onChange={(e) => setBulkEditValue(e.target.value)}
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-sm font-bold text-slate-950 dark:text-white bg-white dark:bg-slate-900/95 border border-transparent dark:border-slate-700/70 rounded-xl focus:outline-none"
                  >
                    <option value="" className="dark:bg-slate-900">-- Select Seller --</option>
                    {availableNames.map((n) => (
                      <option key={n} value={n} className="dark:bg-slate-900">
                        {n}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    autoFocus
                    value={bulkEditValue}
                    onChange={(e) => setBulkEditValue(e.target.value)}
                    placeholder={
                      hasMultiCellRange && cellRangeBounds
                        ? `New ${EDITABLE_COLS[cellRangeBounds.minCol] === 'qtyOverride' ? 'Qty' : EDITABLE_COLS[cellRangeBounds.minCol].toUpperCase()} value...`
                        : 'New Item (e.g. E10)...'
                    }
                    className="flex-1 min-w-0 px-3 py-1.5 text-sm font-bold font-mono-tabular uppercase text-slate-950 dark:text-white placeholder:text-slate-400 bg-white dark:bg-slate-900/95 border border-transparent dark:border-slate-700/70 rounded-xl focus:outline-none"
                  />
                )}
                <button
                  type="submit"
                  className="px-3.5 py-1.5 text-xs font-bold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-xl cursor-pointer shrink-0"
                >
                  Apply
                </button>
              </form>
            )}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Over-Limit Contributor Inspector Modal */}
      <AnimatePresence>
        {inspectedOverLimitRow && inspectedOverLimitRow.overLimitBreakdowns && (
          <motion.div
            key="overlimit-modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Over-limit seller details"
            onClick={() => setInspectedOverLimitRow(null)}
          >
            <motion.div
              key="overlimit-modal-card"
              initial={{ opacity: 0, scale: 0.92, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 10 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              className="w-full max-w-md bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-slate-700/80 rounded-2xl overflow-hidden shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-rose-900 via-rose-800 to-red-800 text-white px-4 py-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-bold flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-rose-200 shrink-0" />
                    <span>Over-Limit Sellers Details</span>
                  </div>
                  <div className="text-[11px] text-rose-100 mt-0.5 truncate">
                    Row #{inspectedOverLimitRow.rowIndex + 2} · {inspectedOverLimitRow.resolvedName || 'Row'} ({inspectedOverLimitRow.item} {inspectedOverLimitRow.start}{inspectedOverLimitRow.end ? `-${inspectedOverLimitRow.end}` : ''})
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    AppSounds.tap();
                    setInspectedOverLimitRow(null);
                  }}
                  aria-label="Close over-limit details"
                  className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-3 max-h-[65vh] overflow-y-auto">
                {inspectedOverLimitRow.overLimitBreakdowns.map((grp) => {
                  const numLabel =
                    grp.startNum === grp.endNum
                      ? grp.startNum
                      : `${grp.startNum}–${grp.endNum}`;
                  return (
                    <div
                      key={grp.id}
                      className="border border-rose-200/90 dark:border-rose-400/30 bg-rose-50/35 dark:bg-rose-950/35 rounded-xl p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded-lg bg-[var(--kk-brand)] dark:bg-sky-500/30 text-white text-xs font-extrabold font-mono-tabular">
                            {numLabel}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-500/25 text-rose-800 dark:text-rose-200 text-[11px] font-extrabold font-mono-tabular">
                            {sessionPrefix}{grp.excessQtyPerNum} over
                          </span>
                        </div>
                        <span className="text-xs font-bold font-mono-tabular text-slate-700 dark:text-slate-300">
                          Total {grp.totalQtyPerNum} / {limitThreshold}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {grp.sellers.map((s) => (
                          <div
                            key={s.sellerName}
                            className="bg-white dark:bg-slate-900/80 border border-slate-200/90 dark:border-slate-700/70 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-bold text-slate-950 dark:text-white truncate">
                                {s.sellerName}
                              </span>
                              <span className="text-[10px] font-mono-tabular font-semibold text-slate-500 dark:text-slate-400">
                                {s.items.join(', ')} · {s.rowCount} {s.rowCount === 1 ? 'row' : 'rows'}
                              </span>
                            </div>
                            <span className="font-mono-tabular font-extrabold text-rose-700 dark:text-rose-300 shrink-0">
                              Qty {s.qty}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      const sellerList: string[] = [];
                      for (const grp of inspectedOverLimitRow.overLimitBreakdowns || []) {
                        for (const s of grp.sellers) {
                          if (!sellerList.includes(s.sellerName)) sellerList.push(s.sellerName);
                        }
                      }
                      setStatusFilter('overlimit');
                      if (sellerList.length === 1) {
                        setSearchQuery(sellerList[0]);
                      }
                      setInspectedOverLimitRow(null);
                    }}
                    className="px-3 py-1.5 text-xs font-bold text-white kk-brand-gradient rounded-xl cursor-pointer"
                  >
                    Show Over-Limit Rows
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setInspectedOverLimitRow(null);
                    }}
                    className="px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 rounded-xl cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Row Delete Permission Confirmation Modal */}
      <AnimatePresence>
        {pendingDeleteConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => {
              AppSounds.tap();
              setPendingDeleteConfirm(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#0D1A32] border border-slate-200 dark:border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-4 py-3.5 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-500/30 flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-rose-100 dark:bg-rose-500/25 text-rose-700 dark:text-rose-200 shrink-0">
                  <Trash2 className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="text-sm font-extrabold text-rose-950 dark:text-rose-100">
                    {pendingDeleteConfirm.mode === 'bulk'
                      ? `Delete ${pendingDeleteConfirm.rowIds.length} Rows?`
                      : 'Delete Entry Row?'}
                  </h3>
                  <p className="text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                    Permission required before deleting
                  </p>
                </div>
              </div>

              <div className="p-4 space-y-3">
                <div className="bg-slate-50 dark:bg-slate-950/75 border border-slate-200 dark:border-slate-700/80 rounded-xl px-3 py-2.5 text-xs font-bold font-mono-tabular text-slate-900 dark:text-white">
                  {pendingDeleteConfirm.summary}
                </div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Kya aap is entry ko delete karna chahte hain?
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.tap();
                      setPendingDeleteConfirm(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 rounded-xl cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      AppSounds.remove();
                      if (pendingDeleteConfirm.mode === 'single') {
                        onDeleteRow(pendingDeleteConfirm.rowIds[0]);
                      } else {
                        onDeleteRows(pendingDeleteConfirm.rowIds);
                        showPasteNotice(
                          `Deleted ${pendingDeleteConfirm.rowIds.length} row${pendingDeleteConfirm.rowIds.length > 1 ? 's' : ''}`
                        );
                        clearSelection();
                      }
                      setPendingDeleteConfirm(null);
                    }}
                    className="px-3.5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer transition-colors"
                  >
                    Yes, Delete
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
          </>,
          document.body
        )}
      {enableAiScanner && aiScannerAuth && (
        <TicketAiScannerModal
          open={aiScannerOpen}
          onClose={() => setAiScannerOpen(false)}
          sessionId={sessionId}
          availableNames={availableNames}
          readOnly={readOnly}
          authContext={aiScannerAuth}
          existingSheetRows={computation.rows}
          onAddEntriesToSheet={(entries) => {
            if (readOnly || entries.length === 0) return;
            const targetId =
              selectedRowIds.size === 1 ? Array.from(selectedRowIds)[0] : undefined;
            commitParsedEntriesWithDupGuard(entries, targetId, false);
          }}
          onDeleteRowsFromSheet={(rowIds) => {
            if (readOnly || rowIds.length === 0) return;
            onDeleteRows(rowIds);
          }}
        />
      )}
    </div>
  );
});
