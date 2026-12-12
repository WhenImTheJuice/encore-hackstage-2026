import { describe, expect, it } from 'vitest';
import { wilsonLowerBound } from '@/shared/wilson';

const TOLERANCE = 0.002;

describe('wilsonLowerBound - mandatory control values (z = 1.96, tolerance 0.002)', () => {
  const cases: Array<[votes: number, listens: number, expected: number]> = [
    [9, 10, 0.596],
    [8, 10, 0.4902],
    [160, 200, 0.739],
    [45, 50, 0.786],
    [3, 3, 0.438],
    [0, 0, 0],
    [0, 10, 0],
  ];

  it.each(cases)('wilsonLowerBound(%i, %i) ~= %f', (votes, listens, expected) => {
    const value = wilsonLowerBound(votes, listens);
    expect(Math.abs(value - expected)).toBeLessThanOrEqual(TOLERANCE);
  });

  it('returns exactly 0 (not merely close) for zero votes or zero listens', () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(0, 10)).toBe(0);
    expect(wilsonLowerBound(-1, 0)).toBe(0);
  });

  it('penalises small samples: 3/3 ranks below 160/200 and 45/50', () => {
    expect(wilsonLowerBound(3, 3)).toBeLessThan(wilsonLowerBound(160, 200));
    expect(wilsonLowerBound(3, 3)).toBeLessThan(wilsonLowerBound(45, 50));
    expect(wilsonLowerBound(45, 50)).toBeGreaterThan(wilsonLowerBound(160, 200));
  });

  it('always stays inside [0, 1]', () => {
    for (let n = 1; n <= 60; n += 1) {
      for (let v = 0; v <= n; v += 1) {
        const value = wilsonLowerBound(v, n);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it('is monotonic in votes for fixed listens', () => {
    let previous = -1;
    for (let v = 0; v <= 50; v += 1) {
      const value = wilsonLowerBound(v, 50);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });
});

describe('wilsonLowerBound - input validation', () => {
  it('throws RangeError when votes > listens', () => {
    expect(() => wilsonLowerBound(11, 10)).toThrow(RangeError);
    expect(() => wilsonLowerBound(1, 0)).toThrow(RangeError);
  });

  it.each([
    [Number.NaN, 10],
    [5, Number.NaN],
    [Number.POSITIVE_INFINITY, 10],
    [5, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, 10],
  ])('throws RangeError for non-finite input (votes=%s, listens=%s)', (votes, listens) => {
    expect(() => wilsonLowerBound(votes, listens)).toThrow(RangeError);
  });

  it('throws RangeError for a non-finite z', () => {
    expect(() => wilsonLowerBound(5, 10, Number.NaN)).toThrow(RangeError);
    expect(() => wilsonLowerBound(5, 10, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
