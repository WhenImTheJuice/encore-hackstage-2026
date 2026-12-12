/**
 * CSV codecs: ticket-code import parsing and RFC-4180 dashboard export.
 * Pure functions, no I/O.
 */
import type { DashboardTrackItem } from '@/shared/contracts';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

/* -------------------------------------------------------------------------- */
/* Ticket codes import                                                        */
/* -------------------------------------------------------------------------- */

const TICKET_CODE_REGEX = /^[A-Za-z0-9_-]{4,64}$/;
const TICKET_HEADER_NAMES = new Set(['code', 'ticket_code', 'ticketcode', 'ticket-code']);
const FIELD_DELIMITERS = new Set([',', ';', '\t']);

export interface TicketCsvAnalysis {
  /** Valid, trimmed, de-duplicated codes (max PLATFORM_LIMITS.MAX_TICKET_IMPORT). */
  codes: string[];
  /** Non-empty data rows seen (header excluded). */
  received: number;
  /** Rows whose code failed validation. */
  invalid: number;
  /** Valid rows that repeated an earlier code inside the same file. */
  duplicatesInFile: number;
  /** True when valid unique codes beyond the import cap were dropped. */
  truncated: boolean;
}

/** Quote-aware record splitter (RFC-4180 quoting, CR/LF/CRLF, delimiters `,` `;` TAB). */
function splitCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;

  const endField = (): void => {
    record.push(field);
    field = '';
  };
  const endRecord = (): void => {
    endField();
    records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (FIELD_DELIMITERS.has(ch)) {
      endField();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      endRecord();
    } else if (ch === '\n') {
      endRecord();
    } else {
      field += ch;
    }
  }
  if (field !== '' || record.length > 0) endRecord();
  return records;
}

/**
 * Analyses a ticket CSV. Supports optional header (`code` / `ticket_code`), blank lines,
 * whitespace, in-file duplicates and a hard cap of MAX_TICKET_IMPORT valid codes.
 * If the header has several columns, the `code`/`ticket_code` column is used; otherwise column 0.
 */
export function analyzeTicketCodesCsv(csvText: string): TicketCsvAnalysis {
  const text = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const records = splitCsvRecords(text).filter((r) => r.some((c) => c.trim() !== ''));

  let codeColumn = 0;
  let start = 0;
  const first = records[0];
  if (first) {
    const headerIdx = first.findIndex((c) => TICKET_HEADER_NAMES.has(c.trim().toLowerCase()));
    if (headerIdx >= 0) {
      codeColumn = headerIdx;
      start = 1;
    }
  }

  const seen = new Set<string>();
  const codes: string[] = [];
  let received = 0;
  let invalid = 0;
  let duplicatesInFile = 0;
  let truncated = false;

  for (let i = start; i < records.length; i += 1) {
    const raw = ((records[i] as string[])[codeColumn] ?? '').trim();
    received += 1;
    if (!TICKET_CODE_REGEX.test(raw)) {
      invalid += 1;
      continue;
    }
    // Ticket codes are case-insensitive downstream (normalizeTicketCode uppercases).
    const key = raw.toUpperCase();
    if (seen.has(key)) {
      duplicatesInFile += 1;
      continue;
    }
    if (codes.length >= PLATFORM_LIMITS.MAX_TICKET_IMPORT) {
      truncated = true;
      continue;
    }
    seen.add(key);
    codes.push(raw);
  }

  return { codes, received, invalid, duplicatesInFile, truncated };
}

/** Extracts valid, unique ticket codes (max 10 000) from CSV text. */
export function parseTicketCodesCsv(csvText: string): string[] {
  return analyzeTicketCodesCsv(csvText).codes;
}

/* -------------------------------------------------------------------------- */
/* Dashboard tracks export (RFC-4180, formula-injection safe)                 */
/* -------------------------------------------------------------------------- */

/**
 * Neutralises spreadsheet formula injection: cells starting with `=`, `+`, `-`, `@`
 * (including after leading whitespace/tabs/newlines, or immediately after embedded line breaks)
 * receive a protective leading apostrophe.
 */
export function neutralizeFormula(value: string): string {
  let safe = /^[\s\t\r\n]*[=+\-@]/.test(value) || /^[\t\r]/.test(value) ? `'${value}` : value;
  safe = safe.replace(/([\r\n]+)([ \t]*[=+\-@])/g, "$1'$2");
  return safe;
}

/** Escapes one cell per RFC-4180: quote when it holds `,` `"` CR or LF; double inner quotes. */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = neutralizeFormula(typeof value === 'boolean' ? String(value) : value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const DASHBOARD_CSV_HEADERS = [
  'track_id',
  'title',
  'artist',
  'source_kind',
  'moderation',
  'is_seed',
  'genre',
  'secondary_genre',
  'moods',
  'language',
  'vocal',
  'confidence',
  'triage_score',
  'base_score',
  'catalog_gap_fit',
  'catalog_gap_bonus',
  'matched_catalog_gaps',
  'total_listens',
  'qualified_listens',
  'votes',
  'wilson_score',
  'median_retention_s',
  'ticket_listens',
  'ticket_votes',
  'live_room_listens',
  'live_room_votes',
  'seed_listens',
  'seed_votes',
  'created_at',
] as const;

export function buildDashboardTracksCsv(rows: readonly DashboardTrackItem[]): string {
  const lines: string[] = [DASHBOARD_CSV_HEADERS.join(',')];
  for (const r of rows) {
    const a = r.analysis;
    const t = r.triage;
    const cells: Array<string | number | boolean | null> = [
      r.trackId,
      r.title,
      r.artistName,
      r.sourceKind,
      r.moderation,
      r.isSeed,
      a ? a.effectiveGenre : null,
      a ? a.secondary_genre : null,
      a ? a.moods.join('|') : null,
      a ? a.language : null,
      a ? a.vocal : null,
      a ? a.confidence : null,
      t ? t.score : null,
      t ? t.baseScore : null,
      t ? t.catalogGapFitScore : null,
      t ? t.catalogGapBonus : null,
      t ? t.matchedCatalogGaps.join('|') : null,
      r.audience.totalListens,
      r.audience.qualifiedListens,
      r.audience.votes,
      Number(r.audience.wilsonScore.toFixed(4)),
      Number(r.audience.medianRetentionS.toFixed(2)),
      r.audience.ticketListens,
      r.audience.ticketVotes,
      r.audience.liveRoomListens,
      r.audience.liveRoomVotes,
      r.audience.seedListens,
      r.audience.seedVotes,
      r.createdAt,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
