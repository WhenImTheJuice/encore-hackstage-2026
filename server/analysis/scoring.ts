/**
 * Deterministic A&R triage & Catalog Gap Radar scoring engine.
 *
 * Pure, explainable, auditable math with Romanian explanation lines and zero black-box weights.
 */
import type {
  CatalogGap,
  TriageCriteria,
  TriageScoreResult,
} from '@/shared/contracts';
import {
  GAP_PRIORITY_BONUS,
  GENRE_LABELS,
  LANGUAGE_LABELS,
  MOOD_LABELS,
  PLATFORM_LIMITS,
  VOCAL_TYPE_LABELS,
  type ConfidenceLevel,
  type Genre,
  type Language,
  type Mood,
  type VocalType,
} from '@/shared/taxonomy';

export interface ScoreableAnalysis {
  genre: Genre;
  secondary_genre?: Genre | null;
  manualGenreOverride?: Genre | null;
  manual_genre_override?: Genre | null;
  moods: readonly Mood[];
  language: Language;
  vocal: VocalType;
  confidence: ConfidenceLevel;
}

const EMPTY_CRITERIA_BASELINE = 55;
const MAX_CATALOG_GAP_BONUS = 30;

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

interface GapEvaluation {
  id: string;
  matched: boolean;
  fitPct: number;
  bonus: number;
  label: string;
  priority: CatalogGap['priority'];
}

function evaluateCatalogGap(
  analysis: ScoreableAnalysis,
  effectiveGenre: Genre,
  gap: CatalogGap,
): GapEvaluation {
  const hasGenres = gap.genres.length > 0;
  const hasLanguages = gap.languages.length > 0;
  const hasVocals = gap.vocals.length > 0;
  const hasMoods = gap.moods.length > 0;

  const constrainedCount =
    (hasGenres ? 1 : 0) +
    (hasLanguages ? 1 : 0) +
    (hasVocals ? 1 : 0) +
    (hasMoods ? 1 : 0);

  if (constrainedCount === 0) {
    return {
      id: gap.id,
      matched: false,
      fitPct: 0,
      bonus: 0,
      label: gap.label,
      priority: gap.priority,
    };
  }

  const primaryGenreMatched = hasGenres && gap.genres.includes(effectiveGenre);
  const secondaryGenreMatched =
    hasGenres &&
    !primaryGenreMatched &&
    analysis.secondary_genre !== null &&
    analysis.secondary_genre !== undefined &&
    gap.genres.includes(analysis.secondary_genre);

  const genresOk = !hasGenres || primaryGenreMatched;
  const languagesOk = !hasLanguages || gap.languages.includes(analysis.language);
  const vocalsOk = !hasVocals || gap.vocals.includes(analysis.vocal);
  const moodsOk = !hasMoods || analysis.moods.some((m) => gap.moods.includes(m));

  const fullMatch = genresOk && languagesOk && vocalsOk && moodsOk;

  // Genre constraint is mandatory when specified: if neither primary nor secondary matches, fit is 0.
  let fitPct = 0;
  if (!hasGenres || primaryGenreMatched || secondaryGenreMatched) {
    let satisfied = 0;
    if (hasGenres) {
      satisfied += primaryGenreMatched ? 1 : 0.5;
    }
    if (hasLanguages && languagesOk) {
      satisfied += 1;
    }
    if (hasVocals && vocalsOk) {
      satisfied += 1;
    }
    if (hasMoods && moodsOk) {
      satisfied += 1;
    }
    fitPct = clampInt((satisfied / constrainedCount) * 100, 0, 100);
  }

  return {
    id: gap.id,
    matched: fullMatch,
    fitPct,
    bonus: fullMatch ? GAP_PRIORITY_BONUS[gap.priority] : 0,
    label: gap.label,
    priority: gap.priority,
  };
}

export function scoreTrack(
  analysis: ScoreableAnalysis,
  criteria: TriageCriteria,
): TriageScoreResult & { matchedCatalogGapIds: string[] } {
  const override = analysis.manualGenreOverride ?? analysis.manual_genre_override ?? null;
  const effectiveGenre: Genre = override ?? analysis.genre;
  const reasons: string[] = [];

  const targetGenres = criteria.genres ?? [];
  const targetLanguages = criteria.languages ?? [];
  const targetMoods = criteria.moods ?? [];
  const targetVocal = criteria.vocal ?? null;

  const hasBaseFilters =
    targetGenres.length > 0 ||
    targetLanguages.length > 0 ||
    targetMoods.length > 0 ||
    targetVocal !== null;

  let rawBaseScore = 0;

  if (!hasBaseFilters) {
    rawBaseScore = EMPTY_CRITERIA_BASELINE;
    reasons.push(
      `Fără filtre A&R active: scor de bază neutru (${EMPTY_CRITERIA_BASELINE}) pentru diferențiere prin Catalog Gap Radar.`,
    );
  } else {
    if (targetGenres.length > 0) {
      if (targetGenres.includes(effectiveGenre)) {
        rawBaseScore += 40;
        const overrideSuffix = override ? ' (corecție manuală A&R)' : '';
        reasons.push(
          `Gen principal potrivit: ${GENRE_LABELS[effectiveGenre]}${overrideSuffix} (+40).`,
        );
      } else if (
        analysis.secondary_genre !== null &&
        analysis.secondary_genre !== undefined &&
        targetGenres.includes(analysis.secondary_genre)
      ) {
        rawBaseScore += 15;
        reasons.push(
          `Gen secundar potrivit: ${GENRE_LABELS[analysis.secondary_genre]} (+15).`,
        );
      }
    }

    if (targetLanguages.length > 0 && targetLanguages.includes(analysis.language)) {
      rawBaseScore += 20;
      reasons.push(`Limbă potrivită: ${LANGUAGE_LABELS[analysis.language]} (+20).`);
    }

    if (targetMoods.length > 0) {
      const commonMoods = Array.from(
        new Set(analysis.moods.filter((m) => targetMoods.includes(m))),
      );
      if (commonMoods.length > 0) {
        const moodPoints = Math.min(20, commonMoods.length * 10);
        rawBaseScore += moodPoints;
        const moodNames = commonMoods.map((m) => MOOD_LABELS[m]).join(', ');
        reasons.push(`Stare potrivită: ${moodNames} (+${moodPoints}).`);
      }
    }

    if (targetVocal !== null && analysis.vocal === targetVocal) {
      rawBaseScore += 10;
      reasons.push(`Tip vocal potrivit: ${VOCAL_TYPE_LABELS[analysis.vocal]} (+10).`);
    }
  }

  if (analysis.confidence === 'low') {
    rawBaseScore -= 10;
    reasons.push('Încredere AI scăzută (-10, necesită verificare A&R).');
  }

  const baseScore = clampInt(rawBaseScore, 0, 100);

  // Catalog Gap Radar evaluation across active gaps
  const activeGaps = (criteria.catalogGaps ?? []).filter((gap) => gap.active !== false);
  let rawGapBonus = 0;
  let maxGapFit = 0;
  const matchedCatalogGaps: string[] = [];
  const matchedCatalogGapIds: string[] = [];

  for (const gap of activeGaps) {
    const evalResult = evaluateCatalogGap(analysis, effectiveGenre, gap);
    if (evalResult.fitPct > maxGapFit) {
      maxGapFit = evalResult.fitPct;
    }
    if (evalResult.matched) {
      rawGapBonus += evalResult.bonus;
      matchedCatalogGaps.push(evalResult.label);
      matchedCatalogGapIds.push(evalResult.id);
      const priorityText =
        evalResult.priority === 'high' ? 'prioritate mare' : 'prioritate medie';
      reasons.push(
        `Acoperă gol de catalog (${priorityText}): «${evalResult.label}» (+${evalResult.bonus}).`,
      );
    }
  }

  const catalogGapBonus = clampInt(rawGapBonus, 0, MAX_CATALOG_GAP_BONUS);
  const catalogGapFitScore = clampInt(maxGapFit, 0, 100);
  const score = clampInt(baseScore + catalogGapBonus, 0, 100);

  return {
    score,
    baseScore,
    catalogGapFitScore,
    catalogGapBonus,
    matchedCatalogGaps,
    matchedCatalogGapIds,
    reasons,
    antiBiasInjected: false,
  };
}

export const ANTI_BIAS_REASON =
  'Control anti-bias: piesă din jumătatea inferioară introdusă intenționat pentru a preveni ratarea talentului lo-fi';

export interface AntiBiasInjectionOptions {
  seed?: string;
  enabled?: boolean;
  count?: number;
}

function fnv1a32(input: string, offsetBasis: number): number {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function antiBiasHash(seed: string, trackId: string): string {
  const input = `${seed}:${trackId}`;
  const hi = fnv1a32(input, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(`${trackId}:${seed}`, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${hi}${lo}`;
}

/**
 * Deterministic Control Anti-Bias rotation for A&R triage review lists.
 *
 * Picks `count` (default PLATFORM_LIMITS.ANTI_BIAS_INJECT_COUNT = 2) tracks from the
 * lower half of a descending ranked list using SHA-256(`${seed}:${trackId}`) and moves
 * them into prominent upper-half review slots with `antiBiasInjected: true`.
 */
export function applyAntiBiasInjection<
  T extends { trackId: string; triage: TriageScoreResult },
>(rankedTracks: readonly T[], opts: AntiBiasInjectionOptions = {}): T[] {
  const enabled = opts.enabled ?? true;
  const requestedCount = opts.count ?? PLATFORM_LIMITS.ANTI_BIAS_INJECT_COUNT;

  if (!enabled || rankedTracks.length < 6 || requestedCount <= 0) {
    return rankedTracks.map((item) => ({
      ...item,
      triage: { ...item.triage, antiBiasInjected: false },
    }));
  }

  const mid = Math.floor(rankedTracks.length / 2);
  const lowerHalf = rankedTracks.slice(mid);
  const count = Math.min(requestedCount, lowerHalf.length);
  const seed = opts.seed ?? 'default-session';

  const selected = [...lowerHalf]
    .sort((a, b) => antiBiasHash(seed, a.trackId).localeCompare(antiBiasHash(seed, b.trackId)))
    .slice(0, count);

  const selectedIds = new Set(selected.map((item) => item.trackId));
  const result: T[] = rankedTracks
    .filter((item) => !selectedIds.has(item.trackId))
    .map((item) => ({
      ...item,
      triage: { ...item.triage, antiBiasInjected: false },
    }));

  const targetSlots: number[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    if (i === 0) {
      targetSlots.push(2);
    } else if (i === 1) {
      targetSlots.push(Math.min(5, Math.max(3, mid - 1)));
    } else {
      targetSlots.push(2 + i * 3);
    }
  }

  for (let i = 0; i < selected.length; i += 1) {
    const item = selected[i]!;
    const existingReasons = item.triage.reasons.includes(ANTI_BIAS_REASON)
      ? item.triage.reasons
      : [...item.triage.reasons, ANTI_BIAS_REASON];
    const decorated: T = {
      ...item,
      triage: {
        ...item.triage,
        antiBiasInjected: true,
        reasons: existingReasons,
      },
    };
    const insertAt = Math.max(0, Math.min(targetSlots[i] ?? result.length, result.length));
    result.splice(insertAt, 0, decorated);
  }

  return result;
}
