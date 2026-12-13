import { describe, expect, it } from 'vitest';
import { remapTime, remapTrackTiming } from '@/server/encore/audio-edits';
import type { CandidateHook } from '@/shared/contracts';

const SAMPLE_HOOKS: CandidateHook[] = [
  {
    start_s: 10,
    end_s: 25,
    reason: 'Refren clar și memorabil pentru ascultare oarbă.',
    life_moment_caption: 'Când orașul se aprinde după ploaie.',
  },
  {
    start_s: 70,
    end_s: 85,
    reason: 'Bridge energic cu tranziție puternică.',
    life_moment_caption: 'Ultimul kilometru înainte de festival.',
  },
];

describe('remapTime', () => {
  it('remaps timestamps across a middle cut [a, b] with crossfade', () => {
    // Before cut: unchanged
    expect(remapTime(12.5, 'cut', 20, 40, 0.12)).toBe(12.5);
    // Inside cut [20, 40): snaps to cut start a
    expect(remapTime(20, 'cut', 20, 40, 0.12)).toBe(20);
    expect(remapTime(33.4, 'cut', 20, 40, 0.12)).toBe(20);
    // At & after cut end b: shifts left by (b - a) + fadeS
    expect(remapTime(40, 'cut', 20, 40, 0.12)).toBe(19.88);
    expect(remapTime(100, 'cut', 20, 40, 0.12)).toBe(79.88);
  });

  it('handles intro cut (a = 0) without subtracting phantom head crossfade', () => {
    expect(remapTime(0, 'cut', 0, 15, 0.12)).toBe(0);
    expect(remapTime(10, 'cut', 0, 15, 0.12)).toBe(0);
    expect(remapTime(15, 'cut', 0, 15, 0.12)).toBe(0);
    expect(remapTime(50, 'cut', 0, 15, 0.12)).toBe(35);
  });

  it('remaps timestamps across replace_range for shorter and longer clips', () => {
    // Replace [20, 40] (20s) with 10s clip, fade 0.12s -> delta = -10 - 0.24 = -10.24
    expect(remapTime(10, 'replace_range', 20, 40, 0.12, 10)).toBe(10);
    expect(remapTime(30, 'replace_range', 20, 40, 0.12, 10)).toBe(20);
    expect(remapTime(60, 'replace_range', 20, 40, 0.12, 10)).toBe(49.76);

    // Replace [20, 30] (10s) with 25s clip, fade 0.12s -> delta = +15 - 0.24 = +14.76
    expect(remapTime(60, 'replace_range', 20, 30, 0.12, 25)).toBe(74.76);

    // Replace intro [0, 20] with 10s clip -> only right crossfade (0.12s)
    expect(remapTime(40, 'replace_range', 0, 20, 0.12, 10)).toBe(29.88);
  });

  it('leaves non-negative timestamps untouched for replace_all', () => {
    expect(remapTime(42, 'replace_all', 0, 180, 0.12, 90)).toBe(42);
    expect(remapTime(-5, 'replace_all', 0, 180, 0.12, 90)).toBe(0);
  });
});

describe('remapTrackTiming', () => {
  it('shifts hook, trims, and candidate hooks cleanly after a middle cut', () => {
    const res = remapTrackTiming({
      hookStartS: 60,
      hookEndS: 75,
      trimStartS: 5,
      trimEndS: 110,
      candidateHooks: SAMPLE_HOOKS,
      op: 'cut',
      startS: 20,
      endS: 40,
      fadeS: 0.12,
      newDurationS: 99.88,
    });

    expect(res.trimStartS).toBe(5);
    expect(res.trimEndS).toBe(89.88);
    expect(res.hookStartS).toBe(39.88);
    expect(res.hookEndS).toBe(54.88);
    expect(res.hookEndS - res.hookStartS).toBeCloseTo(15, 2);
    expect(res.joinAtS).toBe(20);
    expect(res.candidateHooks).toHaveLength(2);
    expect(res.candidateHooks[0]!.start_s).toBe(10);
    expect(res.candidateHooks[0]!.end_s).toBe(25);
    expect(res.candidateHooks[1]!.start_s).toBe(49.88);
    expect(res.candidateHooks[1]!.end_s).toBe(64.88);
  });

  it('clamps hook to keep a 15s span when cutting near the end of the track', () => {
    const res = remapTrackTiming({
      hookStartS: 55,
      hookEndS: 70,
      trimStartS: null,
      trimEndS: null,
      candidateHooks: SAMPLE_HOOKS,
      op: 'cut',
      startS: 40,
      endS: 80,
      fadeS: 0.12,
      newDurationS: 40,
    });

    expect(res.hookStartS).toBe(25);
    expect(res.hookEndS).toBe(40);
    expect(res.hookEndS - res.hookStartS).toBe(15);
    for (const h of res.candidateHooks) {
      expect(h.start_s).toBeGreaterThanOrEqual(0);
      expect(h.end_s).toBeLessThanOrEqual(40);
      expect(h.end_s - h.start_s).toBeGreaterThanOrEqual(5);
    }
  });

  it('clears trims that collapse below 15s after a cut while keeping valid hook bounds', () => {
    const res = remapTrackTiming({
      hookStartS: 20,
      hookEndS: 35,
      trimStartS: 15,
      trimEndS: 45,
      op: 'cut',
      startS: 20,
      endS: 40,
      fadeS: 0.12,
      newDurationS: 40,
    });

    // Remapped trim window [15, 24.88] is < 15s -> trimEndS clears to null so [15, 40] fits 15s.
    expect(res.trimEndS).toBeNull();
    expect(res.hookStartS).toBeGreaterThanOrEqual(res.trimStartS ?? 0);
    expect(res.hookEndS - res.hookStartS).toBe(15);
    expect(res.hookEndS).toBeLessThanOrEqual(40);
  });

  it('clamps hook span to track duration for short tracks (< 15s)', () => {
    const res = remapTrackTiming({
      hookStartS: 2,
      hookEndS: 12,
      trimStartS: null,
      trimEndS: null,
      op: 'cut',
      startS: 4,
      endS: 6,
      fadeS: 0.12,
      newDurationS: 9.88,
    });

    expect(res.hookStartS).toBe(0);
    expect(res.hookEndS).toBe(9.88);
  });

  it('resets trims and keeps or resets hook on replace_all', () => {
    const fits = remapTrackTiming({
      hookStartS: 30,
      hookEndS: 45,
      trimStartS: 5,
      trimEndS: 100,
      candidateHooks: SAMPLE_HOOKS,
      op: 'replace_all',
      fadeS: 0.12,
      newDurationS: 90,
    });
    expect(fits.trimStartS).toBeNull();
    expect(fits.trimEndS).toBeNull();
    expect(fits.hookStartS).toBe(30);
    expect(fits.hookEndS).toBe(45);
    expect(fits.joinAtS).toBe(0);

    const overflows = remapTrackTiming({
      hookStartS: 80,
      hookEndS: 95,
      trimStartS: 10,
      trimEndS: 120,
      candidateHooks: SAMPLE_HOOKS,
      op: 'replace_all',
      fadeS: 0.12,
      newDurationS: 50,
    });
    expect(overflows.trimStartS).toBeNull();
    expect(overflows.trimEndS).toBeNull();
    expect(overflows.hookStartS).toBe(0);
    expect(overflows.hookEndS).toBe(15);
    for (const h of overflows.candidateHooks) {
      expect(h.end_s).toBeLessThanOrEqual(50);
      expect(h.end_s - h.start_s).toBeGreaterThanOrEqual(5);
    }
  });

  it('shifts hook forward when replace_range inserts a longer clip before the hook', () => {
    const res = remapTrackTiming({
      hookStartS: 40,
      hookEndS: 55,
      trimStartS: null,
      trimEndS: null,
      op: 'replace_range',
      startS: 10,
      endS: 15,
      fadeS: 0.12,
      repDurationS: 20,
      newDurationS: 114.76,
    });

    expect(res.hookStartS).toBe(54.76);
    expect(res.hookEndS).toBe(69.76);
    expect(res.joinAtS).toBe(10);
  });
});
