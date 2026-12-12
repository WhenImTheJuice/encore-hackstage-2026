import { describe, expect, it } from 'vitest';
import {
  analyzeTicketCodesCsv,
  buildDashboardTracksCsv,
  escapeCsvCell,
  parseTicketCodesCsv,
} from './codecs';
import type { DashboardTrackItem } from '@/shared/contracts';

describe('parseTicketCodesCsv', () => {
  it('handles header, blanks, whitespace, duplicates and invalid rows', () => {
    const csv = '\uFEFFticket_code\r\n  ABCD-1234 \r\n\r\nABCD-1234\r\nbad code!\r\nxy\r\nQWER_5678\n';
    expect(parseTicketCodesCsv(csv)).toEqual(['ABCD-1234', 'QWER_5678']);
    const a = analyzeTicketCodesCsv(csv);
    expect(a).toMatchObject({ received: 5, invalid: 2, duplicatesInFile: 1, truncated: false });
  });

  it('works without header and picks the code column', () => {
    expect(parseTicketCodesCsv('AAAA1111\nBBBB2222')).toEqual(['AAAA1111', 'BBBB2222']);
    expect(parseTicketCodesCsv('name,code\nx,"CODE-0001"\ny,CODE-0002')).toEqual(['CODE-0001', 'CODE-0002']);
  });

  it('caps at 10000 unique codes', () => {
    const csv = Array.from({ length: 10_050 }, (_, i) => `CODE${String(i).padStart(6, '0')}`).join('\n');
    const a = analyzeTicketCodesCsv(csv);
    expect(a.codes).toHaveLength(10_000);
    expect(a.truncated).toBe(true);
  });
});

describe('csv escaping', () => {
  it('neutralises formula injection and quotes per RFC-4180', () => {
    expect(escapeCsvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(escapeCsvCell('+1')).toBe("'+1");
    expect(escapeCsvCell('-1')).toBe("'-1");
    expect(escapeCsvCell('@cmd')).toBe("'@cmd");
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(0.5)).toBe('0.5');
    // Extended formula-injection & numeric edge cases
    expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1");
    expect(escapeCsvCell('\r+cmd')).toBe(`"'\r'+cmd"`);
    expect(escapeCsvCell(' =SUM(A1)')).toBe("' =SUM(A1)");
    expect(escapeCsvCell('line\n=CMD()')).toBe(`"line\n'=CMD()"`);
    expect(escapeCsvCell(Number.NaN)).toBe('');
    expect(escapeCsvCell(Number.POSITIVE_INFINITY)).toBe('');
    expect(escapeCsvCell(Number.NEGATIVE_INFINITY)).toBe('');
  });

  it('builds a CRLF csv with header and sanitised cells', () => {
    const row = {
      trackId: '00000000-0000-4000-8000-000000000001',
      title: '=HYPERLINK("x")',
      artistName: 'Nume, Artist',
      sourceKind: 'demo',
      status: 'ready',
      moderation: 'approved',
      isSeed: false,
      durationS: 100,
      hookStartS: 0,
      hookEndS: 15,
      audioUrl: null,
      analysis: null,
      triage: null,
      audience: {
        totalListens: 10,
        qualifiedListens: 8,
        votes: 4,
        wilsonScore: 0.2153,
        medianRetentionS: 9.5,
        ticketListens: 3,
        ticketVotes: 1,
        liveRoomListens: 5,
        liveRoomVotes: 3,
        seedListens: 0,
        seedVotes: 0,
      },
      createdAt: '2026-12-12T10:00:00.000Z',
    } as DashboardTrackItem;
    const csv = buildDashboardTracksCsv([row]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toContain('wilson_score');
    expect(lines[0]).toContain('catalog_gap_fit');
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[1]).toContain('"Nume, Artist"');
    expect(lines[1]).not.toContain('audio');
  });
});
