export const WINNING_RANK_ORDER = ['1st', '2nd', '3rd', '4th', '5th'] as const;
export type WinningRankKey = (typeof WINNING_RANK_ORDER)[number];

export const EXPECTED_RANK_COUNTS: Record<WinningRankKey, number> = {
  '1st': 1,
  '2nd': 10,
  '3rd': 10,
  '4th': 10,
  '5th': 100,
};

export interface WinningOrderIssue {
  rank: WinningRankKey;
  number: string;
  prevNumber: string;
}

export interface FormattedWinningResult {
  buckets: Record<WinningRankKey, string[]>;
  cleanBlock: string;
  counts: Record<WinningRankKey, number>;
  totalCount: number;
  isExactStandardChart: boolean;
  countIssues: Array<{ rank: WinningRankKey; actual: number; expected: number }>;
  orderIssues: WinningOrderIssue[];
  skippedInvalidTokens: Array<{ rank: WinningRankKey; token: string }>;
}

function normalizeWinningRank(raw: string): WinningRankKey | null {
  const lower = raw.toLowerCase();
  if (/\b1\s*(?:st)?\b|1st|first/.test(lower)) return '1st';
  if (/\b2\s*(?:nd)?\b|2nd|second/.test(lower)) return '2nd';
  if (/\b3\s*(?:rd)?\b|3rd|third/.test(lower)) return '3rd';
  if (/\b4\s*(?:th)?\b|4th|fourth/.test(lower)) return '4th';
  if (/\b5\s*(?:th)?\b|5th|fifth/.test(lower)) return '5th';
  return null;
}

/**
 * Strips markdown fences, citation tags ([span], [cite]), brackets, explanatory prose,
 * 1st-prize series prefixes (e.g. "56E 42401" -> "42401"), and blank lines.
 * Never invents or silently truncates malformed tokens — flags count/order/length issues instead.
 * Outputs strictly vertical line-by-line format with zero empty lines.
 */
export function formatWinningResultCleanBlock(rawInput: string): FormattedWinningResult {
  const buckets: Record<WinningRankKey, string[]> = {
    '1st': [],
    '2nd': [],
    '3rd': [],
    '4th': [],
    '5th': [],
  };
  const seenByRank: Record<WinningRankKey, Set<string>> = {
    '1st': new Set(),
    '2nd': new Set(),
    '3rd': new Set(),
    '4th': new Set(),
    '5th': new Set(),
  };
  const skippedInvalidTokens: Array<{ rank: WinningRankKey; token: string }> = [];

  if (!rawInput || !rawInput.trim()) {
    return {
      buckets,
      cleanBlock: '',
      counts: { '1st': 0, '2nd': 0, '3rd': 0, '4th': 0, '5th': 0 },
      totalCount: 0,
      isExactStandardChart: false,
      countIssues: [],
      orderIssues: [],
      skippedInvalidTokens: [],
    };
  }

  // Remove code fences, [span...], [cite...], markdown bold/italic markers
  const sanitized = rawInput
    .replace(/```[a-z]*\s*/gi, '\n')
    .replace(/```/g, '\n')
    .replace(/\[(?:span|cite|source|ref)[^\]]*\]/gi, ' ')
    .replace(/\((?:span|cite|source|ref)[^)]*\)/gi, ' ')
    .replace(/[*_`#]+/g, ' ')
    .replace(/\s+(?=[1-5](?:st|nd|rd|th)\b)/gi, '\n');

  const lines = sanitized.split(/\r?\n/);
  let currentRank: WinningRankKey | null = null;

  const pushNumber = (rank: WinningRankKey, token: string) => {
    const cleanToken = token.trim().replace(/^[:.,;()\-–—]+|[:.,;()\-–—]+$/g, '');
    if (!cleanToken) return;

    const isFiveDigit = rank === '1st' || rank === '2nd';
    // Strip series letters attached to a 5-digit prize number (e.g. "56E42401" -> "42401")
    const strippedSeries = isFiveDigit
      ? cleanToken.replace(/^\d{1,3}[A-Z]{1,3}[-–]?/i, '')
      : cleanToken;
    const digits = strippedSeries.replace(/\D/g, '');
    if (!digits) return;

    // Never invent/pad short noise or silently truncate wrong-length tokens!
    if (isFiveDigit) {
      if (digits.length !== 5) {
        if (digits.length >= 4) {
          skippedInvalidTokens.push({ rank, token: cleanToken });
        }
        return;
      }
    } else {
      if (digits.length !== 4) {
        if (digits.length >= 3) {
          skippedInvalidTokens.push({ rank, token: cleanToken });
        }
        return;
      }
    }

    // For 1st prize keep strictly the main winning number (never duplicate consolation entry)
    if (rank === '1st' && buckets['1st'].length >= 1) return;
    if (seenByRank[rank].has(digits)) return;

    seenByRank[rank].add(digits);
    buckets[rank].push(digits);
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.replace(/\[[^\]]*\]/g, ' ').trim();
    if (!trimmed) continue;

    // Skip obvious metadata / prose / consolation / ad lines
    if (
      /^(?:plaintext|text|output|result|note|draw|date|time|mrp|seller|cons\.?\s*prize|consolation|ticket\s*no|warning|error|total)/i.test(
        trimmed
      )
    ) {
      continue;
    }

    // Detect rank heading (e.g. "1st", "2nd Prize", "3rd:", "4th Prize Amount", "5th")
    const rankMatch = trimmed.match(/^\s*([1-5](?:st|nd|rd|th)(?:\s*prize(?:\s*amount)?)?)\b[:\-–—.]*/i);
    if (rankMatch) {
      const nextRank = normalizeWinningRank(rankMatch[1]);
      if (nextRank) {
        currentRank = nextRank;
        const remainder = trimmed.slice(rankMatch[0].length).trim();
        if (!remainder) continue;
        const tokens = remainder
          .replace(/\b\d{1,3}[A-Z]{1,3}\s*[-–]?\s*(?=\d{5}\b)/gi, '')
          .split(/[\s,;|/]+/);
        for (const t of tokens) {
          if (currentRank) pushNumber(currentRank, t);
        }
        continue;
      }
    }

    if (/^\s*([1-5](?:st|nd|rd|th))\s*$/i.test(trimmed)) {
      currentRank = normalizeWinningRank(trimmed);
      continue;
    }

    if (!currentRank) continue;

    // Strip lottery series prefix like "56E 42401" -> "42401"
    const cleanedLine = trimmed.replace(/\b\d{1,3}[A-Z]{1,3}\s*[-–]?\s*(?=\d{5}\b)/gi, '');
    const tokens = cleanedLine.split(/[\s,;|/]+/);
    for (const token of tokens) {
      if (!/\d{3,}/.test(token)) continue;
      if (/^(?:20\d{2}|19\d{2})$/.test(token.replace(/\D/g, '')) && trimmed.includes('/')) continue;
      pushNumber(currentRank, token);
    }
  }

  const outLines: string[] = [];
  for (const rank of WINNING_RANK_ORDER) {
    if (buckets[rank].length > 0) {
      outLines.push(rank);
      for (const num of buckets[rank]) {
        outLines.push(num);
      }
    }
  }

  const counts: Record<WinningRankKey, number> = {
    '1st': buckets['1st'].length,
    '2nd': buckets['2nd'].length,
    '3rd': buckets['3rd'].length,
    '4th': buckets['4th'].length,
    '5th': buckets['5th'].length,
  };
  const totalCount =
    counts['1st'] + counts['2nd'] + counts['3rd'] + counts['4th'] + counts['5th'];

  const countIssues: Array<{ rank: WinningRankKey; actual: number; expected: number }> = [];
  for (const rank of WINNING_RANK_ORDER) {
    if (totalCount > 0 && counts[rank] !== EXPECTED_RANK_COUNTS[rank]) {
      countIssues.push({
        rank,
        actual: counts[rank],
        expected: EXPECTED_RANK_COUNTS[rank],
      });
    }
  }

  // Official Nagaland/Sikkim Dear Lottery 2nd, 3rd, 4th, and 5th prize tables are printed in strictly ascending order.
  // Any out-of-order jump is a strong signal of a single misread digit — flag it WITHOUT mutating anything!
  const orderIssues: WinningOrderIssue[] = [];
  for (const rank of ['2nd', '3rd', '4th', '5th'] as const) {
    const list = buckets[rank];
    for (let i = 1; i < list.length; i++) {
      const prevNum = list[i - 1];
      const currNum = list[i];
      if (parseInt(currNum, 10) <= parseInt(prevNum, 10)) {
        orderIssues.push({ rank, number: currNum, prevNumber: prevNum });
      }
    }
  }

  const isExactStandardChart =
    totalCount === 131 &&
    countIssues.length === 0 &&
    orderIssues.length === 0 &&
    skippedInvalidTokens.length === 0;

  return {
    buckets,
    cleanBlock: outLines.join('\n'),
    counts,
    totalCount,
    isExactStandardChart,
    countIssues,
    orderIssues,
    skippedInvalidTokens,
  };
}

/**
 * Formats an already-parsed rank bucket map cleanly for display/copying inside a black code block.
 */
export function buildCleanBlockFromBuckets(
  buckets: Record<WinningRankKey, string[]>
): string {
  const outLines: string[] = [];
  for (const rank of WINNING_RANK_ORDER) {
    if (buckets[rank] && buckets[rank].length > 0) {
      outLines.push(rank);
      for (const num of buckets[rank]) {
        outLines.push(num);
      }
    }
  }
  return outLines.join('\n');
}
