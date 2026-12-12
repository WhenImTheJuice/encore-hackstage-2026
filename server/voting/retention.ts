/**
 * Retention curve (seconds 0..15) and round-level approval statistics.
 * Pure functions are exported separately from the DB helpers so they are unit-testable.
 */
import { query } from '@/server/db/client';
import type { RetentionPoint, RetentionSummary } from '@/shared/contracts';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

const WINDOW = PLATFORM_LIMITS.RETENTION_WINDOW_SECONDS;

export interface ListenSample {
  /** Seconds played before the listener dropped (monotonic max, capped at the fragment). */
  droppedAtS: number;
  completed: boolean;
  qualified: boolean;
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Effective seconds retained: completed listens retained the whole window. */
function effectiveSeconds(sample: ListenSample, windowS: number): number {
  if (sample.completed) return windowS;
  const v = Number.isFinite(sample.droppedAtS) ? sample.droppedAtS : 0;
  return Math.min(windowS, Math.max(0, v));
}

/** Median of a numeric list; 0 for an empty list. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * Builds exactly WINDOW+1 points (seconds 0..15). A listen counts as "remaining" at
 * second s when its effective retained seconds >= s, so the curve is non-increasing and
 * point 0 equals the total number of listens. With zero listens every point is 0 / 0%.
 */
export function buildRetentionCurve(
  samples: readonly ListenSample[],
  windowS: number = WINDOW,
): RetentionPoint[] {
  const total = samples.length;
  const histogram = new Array<number>(windowS + 1).fill(0);
  for (const s of samples) {
    const sec = Math.floor(effectiveSeconds(s, windowS));
    histogram[sec] = (histogram[sec] as number) + 1;
  }
  const points: RetentionPoint[] = [];
  let remaining = total;
  for (let second = 0; second <= windowS; second += 1) {
    // remaining(s) = listens whose floor(effective) >= s
    if (second > 0) remaining -= histogram[second - 1] as number;
    points.push({
      second,
      remainingCount: remaining,
      remainingPct: total === 0 ? 0 : round((remaining / total) * 100, 2),
    });
  }
  return points;
}

/**
 * Second (1..15) with the largest absolute drop between s-1 and s.
 * Null when nobody dropped inside the window (or there are no listens). Ties resolve earliest.
 */
export function findPeakDropSecond(points: readonly RetentionPoint[]): number | null {
  let best: number | null = null;
  let bestDrop = 0;
  for (let i = 1; i < points.length; i += 1) {
    const drop = (points[i - 1] as RetentionPoint).remainingCount - (points[i] as RetentionPoint).remainingCount;
    if (drop > bestDrop) {
      bestDrop = drop;
      best = (points[i] as RetentionPoint).second;
    }
  }
  return best;
}

/** Median retained seconds across listens (0..15). */
export function medianRetentionSeconds(
  samples: readonly ListenSample[],
  windowS: number = WINDOW,
): number {
  return round(median(samples.map((s) => effectiveSeconds(s, windowS))), 2);
}

export function summarizeRetention(
  samples: readonly ListenSample[],
  windowS: number = WINDOW,
): RetentionSummary {
  const points = buildRetentionCurve(samples, windowS);
  return {
    totalListens: samples.length,
    qualifiedListens: samples.filter((s) => s.qualified).length,
    peakDropSecond: findPeakDropSecond(points),
    medianRetentionS: medianRetentionSeconds(samples, windowS),
    points,
  };
}

export interface TrackApprovalSample {
  votes: number;
  qualifiedListens: number;
}

/** Approval rate = votes / qualified listens, 0..100 (2 decimals); 0 without qualified listens. */
export function approvalRatePct(votes: number, qualifiedListens: number): number {
  if (qualifiedListens <= 0 || votes <= 0) return 0;
  return round(Math.min(100, (votes / qualifiedListens) * 100), 2);
}

/**
 * Median approval rate across tracks that have at least one qualified listen
 * (tracks nobody has judged yet would drag the median to 0 artificially).
 */
export function roundMedianApprovalRate(tracks: readonly TrackApprovalSample[]): number {
  const rates = tracks
    .filter((t) => t.qualifiedListens > 0)
    .map((t) => approvalRatePct(t.votes, t.qualifiedListens));
  return round(median(rates), 2);
}

/* -------------------------------------------------------------------------- */
/* DB helpers (parameterised SQL only)                                        */
/* -------------------------------------------------------------------------- */

interface ListenRow {
  dropped_at_s: string | number;
  completed: boolean;
  qualified: boolean;
}

export async function getTrackRetention(trackId: string): Promise<RetentionSummary> {
  const res = await query<ListenRow>(
    `SELECT dropped_at_s, completed, (qualified_at IS NOT NULL) AS qualified
       FROM listens
      WHERE track_id = $1`,
    [trackId],
  );
  const samples: ListenSample[] = res.rows.map((r) => ({
    droppedAtS: Number(r.dropped_at_s),
    completed: r.completed,
    qualified: r.qualified,
  }));
  return summarizeRetention(samples);
}

interface ApprovalRow {
  votes: string | number;
  qualified: string | number;
}

/** Median approval rate of the round, over approved + ready tracks (rankings are never exposed). */
export async function getRoundMedianApprovalRatePct(): Promise<number> {
  const res = await query<ApprovalRow>(
    `SELECT
        (SELECT count(*) FROM votes v WHERE v.track_id = t.id) AS votes,
        (SELECT count(*) FROM listens l WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL) AS qualified
       FROM tracks t
      WHERE t.status = 'ready' AND t.moderation = 'approved'`,
    [],
  );
  return roundMedianApprovalRate(
    res.rows.map((r) => ({ votes: Number(r.votes), qualifiedListens: Number(r.qualified) })),
  );
}
