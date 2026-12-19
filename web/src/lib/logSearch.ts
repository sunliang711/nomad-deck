export interface LogSearchOptions {
  caseSensitive: boolean;
  filterLines: boolean;
}

export interface LogSearchSegment {
  text: string;
  matchIndex: number | null;
}

export interface LogSearchResult {
  totalMatches: number;
  matchedLines: number;
  segments: LogSearchSegment[];
}

const MAX_HIGHLIGHT_MATCHES = 2000;

/**
 * Splits log text into plain and matched segments for highlighting and optional
 * line-only filtering. Highlight rendering is capped to keep large live logs responsive.
 */
export function computeLogSearch(
  logs: string,
  rawQuery: string,
  options: LogSearchOptions,
): LogSearchResult {
  if (!logs || !rawQuery) {
    return {
      totalMatches: 0,
      matchedLines: 0,
      segments: logs ? [{ text: logs, matchIndex: null }] : [],
    };
  }

  const needle = options.caseSensitive ? rawQuery : rawQuery.toLowerCase();
  const lines = logs.split('\n');
  const segments: LogSearchSegment[] = [];
  let totalMatches = 0;
  let matchedLines = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf) {
      segments.push({ text: plainBuf, matchIndex: null });
      plainBuf = '';
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const haystack = options.caseSensitive ? line : line.toLowerCase();
    let idx = haystack.indexOf(needle);

    if (idx === -1) {
      if (!options.filterLines) {
        plainBuf += i < lines.length - 1 ? `${line}\n` : line;
      }
      continue;
    }

    matchedLines += 1;
    let cursor = 0;

    while (idx !== -1) {
      if (idx > cursor) {
        plainBuf += line.slice(cursor, idx);
      }
      const matchText = line.slice(idx, idx + rawQuery.length);
      if (totalMatches < MAX_HIGHLIGHT_MATCHES) {
        flushPlain();
        segments.push({ text: matchText, matchIndex: totalMatches });
      } else {
        plainBuf += matchText;
      }
      totalMatches += 1;
      cursor = idx + rawQuery.length;
      idx = haystack.indexOf(needle, cursor);
    }

    const tail = line.slice(cursor);
    plainBuf += i < lines.length - 1 ? `${tail}\n` : tail;
  }

  flushPlain();

  return {
    totalMatches,
    matchedLines,
    segments,
  };
}

export function wrapMatchIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  if (current < 0) return delta >= 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}
