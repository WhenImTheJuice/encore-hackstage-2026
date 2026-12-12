import { describe, expect, it } from 'vitest';
import {
  ANTI_BIAS_REASON,
  applyAntiBiasInjection,
  scoreTrack,
  type ScoreableAnalysis,
} from '@/server/analysis/scoring';
import {
  TriageScoreResultSchema,
  type CatalogGap,
  type TriageCriteria,
} from '@/shared/contracts';
import { DEFAULT_CATALOG_GAPS } from '@/shared/taxonomy';

function analysis(overrides: Partial<ScoreableAnalysis> = {}): ScoreableAnalysis {
  return {
    genre: 'trap',
    secondary_genre: 'drill',
    moods: ['energic', 'agresiv'],
    language: 'ro',
    vocal: 'male',
    confidence: 'high',
    ...overrides,
  };
}

function criteria(overrides: Partial<TriageCriteria> = {}): TriageCriteria {
  return {
    genres: [],
    languages: [],
    moods: [],
    vocal: null,
    catalogGaps: [],
    ...overrides,
  };
}

function gap(overrides: Partial<CatalogGap> & Pick<CatalogGap, 'id' | 'priority'>): CatalogGap {
  return {
    label: `Gol ${overrides.id}`,
    description: '',
    genres: [],
    languages: [],
    vocals: [],
    moods: [],
    active: true,
    ...overrides,
  };
}

describe('scoreTrack - deterministic base formula', () => {
  it('+40 when the primary genre matches', () => {
    const r = scoreTrack(analysis(), criteria({ genres: ['trap'] }));
    expect(r.baseScore).toBe(40);
    expect(r.score).toBe(40);
    expect(r.reasons.some((x) => x.includes('Gen principal') && x.includes('+40'))).toBe(true);
  });

  it('+15 when only the secondary genre matches', () => {
    const r = scoreTrack(analysis(), criteria({ genres: ['drill'] }));
    expect(r.baseScore).toBe(15);
    expect(r.reasons.some((x) => x.includes('Gen secundar') && x.includes('+15'))).toBe(true);
  });

  it('primary genre wins over secondary (no 40+15 stacking)', () => {
    const r = scoreTrack(analysis(), criteria({ genres: ['trap', 'drill'] }));
    expect(r.baseScore).toBe(40);
  });

  it('0 genre points when neither primary nor secondary matches', () => {
    const r = scoreTrack(analysis(), criteria({ genres: ['techno'] }));
    expect(r.baseScore).toBe(0);
  });

  it('+20 when the language matches', () => {
    const r = scoreTrack(analysis(), criteria({ languages: ['ro'] }));
    expect(r.baseScore).toBe(20);
    expect(r.reasons.some((x) => x.includes('+20'))).toBe(true);
  });

  it('+10 per matching mood', () => {
    const r = scoreTrack(analysis(), criteria({ moods: ['energic'] }));
    expect(r.baseScore).toBe(10);
  });

  it('mood points are capped at +20', () => {
    const r = scoreTrack(
      analysis({ moods: ['energic', 'agresiv', 'intunecat'] }),
      criteria({ moods: ['energic', 'agresiv', 'intunecat'] }),
    );
    expect(r.baseScore).toBe(20);
    expect(r.reasons.some((x) => x.includes('+20'))).toBe(true);
  });

  it('+10 when the vocal type matches', () => {
    const r = scoreTrack(analysis(), criteria({ vocal: 'male' }));
    expect(r.baseScore).toBe(10);
    const miss = scoreTrack(analysis(), criteria({ vocal: 'female' }));
    expect(miss.baseScore).toBe(0);
  });

  it('full match sums to 40 + 20 + 20 + 10 = 90', () => {
    const r = scoreTrack(
      analysis(),
      criteria({ genres: ['trap'], languages: ['ro'], moods: ['energic', 'agresiv'], vocal: 'male' }),
    );
    expect(r.baseScore).toBe(90);
    expect(r.score).toBe(90);
  });

  it('-10 when AI confidence is low', () => {
    const full = criteria({ genres: ['trap'], languages: ['ro'], moods: ['energic', 'agresiv'], vocal: 'male' });
    const r = scoreTrack(analysis({ confidence: 'low' }), full);
    expect(r.baseScore).toBe(80);
    expect(r.reasons.some((x) => x.includes('-10'))).toBe(true);
    expect(scoreTrack(analysis({ confidence: 'medium' }), full).baseScore).toBe(90);
  });

  it('low confidence never drives the score below 0', () => {
    const r = scoreTrack(analysis({ confidence: 'low' }), criteria({ genres: ['techno'] }));
    expect(r.baseScore).toBe(0);
    expect(r.score).toBe(0);
  });

  it('neutral baseline 55 without any A&R filter', () => {
    const r = scoreTrack(analysis(), criteria());
    expect(r.baseScore).toBe(55);
    expect(scoreTrack(analysis({ confidence: 'low' }), criteria()).baseScore).toBe(45);
  });

  it('manualGenreOverride beats the AI genre', () => {
    const overridden = analysis({ genre: 'trap', secondary_genre: null, manualGenreOverride: 'house' });
    const hit = scoreTrack(overridden, criteria({ genres: ['house'] }));
    expect(hit.baseScore).toBe(40);
    expect(hit.reasons.some((x) => x.includes('corecție manuală'))).toBe(true);

    const aiGenre = scoreTrack(overridden, criteria({ genres: ['trap'] }));
    expect(aiGenre.baseScore).toBe(0);
  });

  it('snake_case manual_genre_override is honoured as well', () => {
    const r = scoreTrack(
      analysis({ secondary_genre: null, manual_genre_override: 'pop' }),
      criteria({ genres: ['pop'] }),
    );
    expect(r.baseScore).toBe(40);
  });

  it('is deterministic and schema-valid', () => {
    const a = analysis();
    const c = criteria({ genres: ['trap'], languages: ['ro'] });
    const r1 = scoreTrack(a, c);
    const r2 = scoreTrack(a, c);
    expect(r1).toEqual(r2);
    expect(TriageScoreResultSchema.safeParse(r1).success).toBe(true);
  });
});

describe('scoreTrack - Catalog Gap Radar', () => {
  const highGap = gap({ id: 'hi-trap-ro-male', label: 'Trap masculin RO', priority: 'high', genres: ['trap'], languages: ['ro'], vocals: ['male'] });
  const mediumGap = gap({ id: 'med-energic', label: 'Energic', priority: 'medium', moods: ['energic'] });

  it('+15 for a fully matched high-priority gap', () => {
    const r = scoreTrack(analysis(), criteria({ genres: ['trap'], catalogGaps: [highGap] }));
    expect(r.catalogGapBonus).toBe(15);
    expect(r.baseScore).toBe(40);
    expect(r.score).toBe(55);
    expect(r.catalogGapFitScore).toBe(100);
    expect(r.matchedCatalogGaps).toEqual(['Trap masculin RO']);
    expect(r.reasons.some((x) => x.includes('prioritate mare') && x.includes('Trap masculin RO') && x.includes('+15'))).toBe(true);
  });

  it('+8 for a fully matched medium-priority gap', () => {
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [mediumGap] }));
    expect(r.catalogGapBonus).toBe(8);
    expect(r.score).toBe(55 + 8);
    expect(r.matchedCatalogGaps).toEqual(['Energic']);
    expect(r.reasons.some((x) => x.includes('prioritate medie') && x.includes('+8'))).toBe(true);
  });

  it('bonuses stack (+15 +8) but the final score is capped at 100', () => {
    const r = scoreTrack(
      analysis(),
      criteria({
        genres: ['trap'],
        languages: ['ro'],
        moods: ['energic', 'agresiv'],
        vocal: 'male',
        catalogGaps: [highGap, mediumGap],
      }),
    );
    expect(r.baseScore).toBe(90);
    expect(r.catalogGapBonus).toBe(23);
    expect(r.score).toBe(100);
    expect(r.matchedCatalogGaps).toEqual(['Trap masculin RO', 'Energic']);
  });

  it('total catalog gap bonus is clamped to the 30 point ceiling', () => {
    const gaps = ['a1', 'a2', 'a3'].map((id) => gap({ id, priority: 'high', genres: ['trap'] }));
    const r = scoreTrack(analysis(), criteria({ catalogGaps: gaps }));
    expect(r.catalogGapBonus).toBe(30);
    expect(r.matchedCatalogGaps).toHaveLength(3);
    expect(r.score).toBe(85);
  });

  it('inactive gaps are ignored', () => {
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [{ ...highGap, active: false }] }));
    expect(r.catalogGapBonus).toBe(0);
    expect(r.matchedCatalogGaps).toEqual([]);
    expect(r.catalogGapFitScore).toBe(0);
  });

  it('a partial match yields fit % but no bonus', () => {
    const partial = gap({ id: 'female-ro', priority: 'high', genres: ['trap'], languages: ['ro'], vocals: ['female'] });
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [partial] }));
    expect(r.catalogGapBonus).toBe(0);
    expect(r.matchedCatalogGaps).toEqual([]);
    expect(r.catalogGapFitScore).toBe(67);
  });

  it('secondary-genre gap match counts half for fit and never grants the bonus', () => {
    const secondary = gap({ id: 'drill-ro', priority: 'high', genres: ['drill'], languages: ['ro'] });
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [secondary] }));
    expect(r.catalogGapBonus).toBe(0);
    expect(r.catalogGapFitScore).toBe(75);
  });

  it('genre constraint is mandatory: wrong genre gives 0 fit even if other fields match', () => {
    const wrong = gap({ id: 'techno-ro', priority: 'high', genres: ['techno'], languages: ['ro'], vocals: ['male'] });
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [wrong] }));
    expect(r.catalogGapFitScore).toBe(0);
    expect(r.catalogGapBonus).toBe(0);
  });

  it('gaps evaluate the effective genre (manual override)', () => {
    const houseGap = gap({ id: 'house', priority: 'medium', genres: ['house'] });
    const r = scoreTrack(analysis({ manualGenreOverride: 'house' }), criteria({ catalogGaps: [houseGap] }));
    expect(r.catalogGapBonus).toBe(8);
  });

  it('a gap without constraints never matches', () => {
    const empty = gap({ id: 'empty', priority: 'high' });
    const r = scoreTrack(analysis(), criteria({ catalogGaps: [empty] }));
    expect(r.catalogGapBonus).toBe(0);
  });

  it('default catalog gaps: female R&B in Romanian hits the high-priority gap', () => {
    const defaults: CatalogGap[] = DEFAULT_CATALOG_GAPS.map((g) => ({ ...g }));
    const r = scoreTrack(
      analysis({ genre: 'rnb_soul', secondary_genre: null, vocal: 'female', moods: ['melancolic'] }),
      criteria({ catalogGaps: defaults }),
    );
    expect(r.catalogGapBonus).toBe(15);
    expect(r.matchedCatalogGaps).toEqual(['Voce feminină R&B/Trap în română']);
    expect(r.score).toBe(70);
    expect(TriageScoreResultSchema.safeParse(r).success).toBe(true);
  });
});

describe('applyAntiBiasInjection - Control Anti-Bias', () => {
  function makeRankedList(size: number) {
    return Array.from({ length: size }, (_, idx) => ({
      trackId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      triage: {
        score: Math.max(0, 100 - idx * 5),
        baseScore: Math.max(0, 100 - idx * 5),
        catalogGapFitScore: 0,
        catalogGapBonus: 0,
        matchedCatalogGaps: [] as string[],
        reasons: [`Scor inițial #${idx + 1}`],
        antiBiasInjected: false,
      },
    }));
  }

  it('deterministically injects exactly 2 tracks strictly from the lower half into prominent upper-half slots', () => {
    const input = makeRankedList(12);
    const lowerHalfIds = new Set(input.slice(6).map((t) => t.trackId));

    const out1 = applyAntiBiasInjection(input, { seed: 'session-alpha', enabled: true });
    const out2 = applyAntiBiasInjection(input, { seed: 'session-alpha', enabled: true });

    expect(out1).toEqual(out2);
    expect(out1).toHaveLength(input.length);

    // Exact same set of trackIds, zero duplicates or drops
    expect(new Set(out1.map((t) => t.trackId))).toEqual(new Set(input.map((t) => t.trackId)));

    const injected = out1
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.triage.antiBiasInjected === true);

    expect(injected).toHaveLength(2);
    expect(injected.map((x) => x.index)).toEqual([2, 5]);

    for (const { item } of injected) {
      expect(lowerHalfIds.has(item.trackId)).toBe(true);
      expect(item.triage.reasons).toContain(ANTI_BIAS_REASON);
      expect(TriageScoreResultSchema.safeParse(item.triage).success).toBe(true);
    }

    const nonInjected = out1.filter((item) => !item.triage.antiBiasInjected);
    expect(nonInjected).toHaveLength(10);
    for (const item of nonInjected) {
      expect(item.triage.antiBiasInjected).toBe(false);
    }
  });

  it('rotates which lower-half tracks are selected when the session seed changes', () => {
    const input = makeRankedList(16);
    const seenSelections = new Set<string>();
    for (const seed of ['s1', 's2', 's3', 's4', 's5', 's6']) {
      const out = applyAntiBiasInjection(input, { seed, enabled: true });
      const ids = out
        .filter((t) => t.triage.antiBiasInjected)
        .map((t) => t.trackId)
        .sort()
        .join(',');
      seenSelections.add(ids);
    }
    expect(seenSelections.size).toBeGreaterThan(1);
  });

  it('preserves order unchanged with antiBiasInjected=false when disabled or list has fewer than 6 tracks', () => {
    const list12 = makeRankedList(12);
    const disabled = applyAntiBiasInjection(list12, { seed: 'session-alpha', enabled: false });
    expect(disabled.map((t) => t.trackId)).toEqual(list12.map((t) => t.trackId));
    expect(disabled.every((t) => t.triage.antiBiasInjected === false)).toBe(true);

    const shortList = makeRankedList(5);
    const tooShort = applyAntiBiasInjection(shortList, { seed: 'session-alpha', enabled: true });
    expect(tooShort.map((t) => t.trackId)).toEqual(shortList.map((t) => t.trackId));
    expect(tooShort.every((t) => t.triage.antiBiasInjected === false)).toBe(true);
  });
});
