import { describe, expect, it } from 'vitest';
import {
  approvalRatePct,
  buildRetentionCurve,
  findPeakDropSecond,
  median,
  medianRetentionSeconds,
  roundMedianApprovalRate,
  summarizeRetention,
  type ListenSample,
} from './retention';
import { RetentionSummarySchema } from '@/shared/contracts';

const s = (droppedAtS: number, completed = false, qualified = true): ListenSample => ({
  droppedAtS,
  completed,
  qualified,
});

describe('retention curve', () => {
  it('returns 16 zero points for no listens', () => {
    const pts = buildRetentionCurve([]);
    expect(pts).toHaveLength(16);
    expect(pts.every((p) => p.remainingCount === 0 && p.remainingPct === 0)).toBe(true);
    expect(findPeakDropSecond(pts)).toBeNull();
  });

  it('is non-increasing, starts at 100% and counts completed listens as full', () => {
    const samples = [s(0), s(3.9), s(3), s(10), s(15), s(2, true)];
    const pts = buildRetentionCurve(samples);
    expect(pts).toHaveLength(16);
    expect(pts[0]).toMatchObject({ second: 0, remainingCount: 6, remainingPct: 100 });
    for (let i = 1; i < pts.length; i += 1) {
      expect(pts[i]!.remainingCount).toBeLessThanOrEqual(pts[i - 1]!.remainingCount);
    }
    // floor(3.9)=3, 3 -> two listens drop out after second 3
    expect(pts[3]!.remainingCount).toBe(5);
    expect(pts[4]!.remainingCount).toBe(3);
    expect(pts[15]!.remainingCount).toBe(2);
  });

  it('clamps values above the window', () => {
    const pts = buildRetentionCurve([s(99)]);
    expect(pts[15]!.remainingCount).toBe(1);
  });

  it('finds the peak drop second (earliest on ties)', () => {
    const pts = buildRetentionCurve([s(3), s(3), s(7), s(7), s(15)]);
    // drops: 2 at s=4 (after 3), 2 at s=8 (after 7) -> earliest
    expect(findPeakDropSecond(pts)).toBe(4);
  });

  it('summary validates against the contract', () => {
    const summary = summarizeRetention([s(5), s(12, false, false), s(15, true)]);
    expect(() => RetentionSummarySchema.parse(summary)).not.toThrow();
    expect(summary.totalListens).toBe(3);
    expect(summary.qualifiedListens).toBe(2);
    expect(summary.medianRetentionS).toBe(12);
  });

  it('median helpers', () => {
    expect(median([])).toBe(0);
    expect(median([1, 3])).toBe(2);
    expect(medianRetentionSeconds([s(2), s(4), s(6), s(8)])).toBe(5);
  });
});

describe('approval rate', () => {
  it('computes percentages safely', () => {
    expect(approvalRatePct(0, 0)).toBe(0);
    expect(approvalRatePct(3, 4)).toBe(75);
    expect(approvalRatePct(9, 4)).toBe(100);
  });

  it('round median ignores tracks without qualified listens', () => {
    expect(
      roundMedianApprovalRate([
        { votes: 1, qualifiedListens: 4 },
        { votes: 3, qualifiedListens: 4 },
        { votes: 0, qualifiedListens: 0 },
        { votes: 2, qualifiedListens: 4 },
      ]),
    ).toBe(50);
    expect(roundMedianApprovalRate([])).toBe(0);
  });
});
