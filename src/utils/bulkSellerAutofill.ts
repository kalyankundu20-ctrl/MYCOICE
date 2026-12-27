import type { ComputedTicketRow, TicketEntryRow } from '../types/ledger';

export interface RowPatchEntry {
  rowId: string;
  patch: Partial<TicketEntryRow>;
}

/**
 * Builds autofill-clean Seller Name patches for any set of selected rows
 * (contiguous or non-contiguous, filtered or unfiltered) while strictly
 * preserving the original Seller Name of all unselected rows below each
 * selected block.
 *
 * Rules:
 * - Walks `allRows` in true sheet order (not filtered order).
 * - For each contiguous run of selected rows:
 *   - First row in the run gets `name: cleanSeller` (anchoring autofill).
 *   - Remaining selected rows in the same contiguous run get `name: ''`
 *     so they cleanly autofill `cleanSeller` down to the end of the selection.
 * - Immediately after each selected run ends, scans forward to the first
 *   unselected row that has data/an explicit name:
 *   - If it already has an explicit `row.name`, stop (it defines its own seller).
 *   - If its `row.name` is empty and its inherited `row.resolvedName` differs
 *     from `cleanSeller`, stamp `name: row.resolvedName.toUpperCase()` on that
 *     single boundary row so all unselected rows below keep their original seller.
 */
export function buildBulkSellerPatches(
  allRows: ComputedTicketRow[],
  selectedRowIds: ReadonlySet<string>,
  rawSellerName: string
): { patches: RowPatchEntry[]; updatedSelectedCount: number } {
  const cleanSeller = rawSellerName.trim().toUpperCase();
  if (!cleanSeller || selectedRowIds.size === 0 || allRows.length === 0) {
    return { patches: [], updatedSelectedCount: 0 };
  }

  const patches: RowPatchEntry[] = [];
  let updatedSelectedCount = 0;
  let prevWasSelected = false;
  let needBoundaryCheck = false;

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i];
    const isSelected = selectedRowIds.has(row.id);

    if (isSelected) {
      const targetName = prevWasSelected ? '' : cleanSeller;
      patches.push({ rowId: row.id, patch: { name: targetName } });
      updatedSelectedCount++;
      prevWasSelected = true;
      needBoundaryCheck = false;
      continue;
    }

    if (prevWasSelected) {
      needBoundaryCheck = true;
      prevWasSelected = false;
    }

    if (needBoundaryCheck) {
      const explicitName = row.name.trim();
      if (explicitName !== '') {
        // Row already anchors its own seller; rows below are naturally protected
        needBoundaryCheck = false;
      } else {
        const inheritedName = row.resolvedName.trim().toUpperCase();
        if (inheritedName !== '') {
          if (inheritedName !== cleanSeller) {
            patches.push({ rowId: row.id, patch: { name: inheritedName } });
          }
          needBoundaryCheck = false;
        }
        // Else completely blank spacer row: keep scanning downward to find the first
        // unselected data row whose inherited seller would otherwise be overwritten
      }
    }
  }

  return { patches, updatedSelectedCount };
}
