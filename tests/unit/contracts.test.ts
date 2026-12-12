import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ActiveBreakPollResponseSchema,
  AnalysisOutputSchema,
  ApiErrorCodeSchema,
  ArtistTrackDetailSchema,
  BlindAuditPairResponseSchema,
  BreakPollOptionViewSchema,
  BreakPollStatusSchema,
  BreakPollViewSchema,
  BreakStageNameSchema,
  BreakVibeInputSchema,
  CandidateHookSchema,
  CastBreakVoteRequestSchema,
  CastBreakVoteResponseSchema,
  CatalogGapSchema,
  CloseBreakPollResponseSchema,
  ContestLabelRequestSchema,
  CreateBreakPollOptionInputSchema,
  CreateBreakPollRequestSchema,
  DashboardMetricsResponseSchema,
  DashboardTrackItemSchema,
  DashboardTracksQuerySchema,
  DemoTicketResponseSchema,
  FeedItemSchema,
  FeedNextResponseSchema,
  LiveStageDemandSchema,
  RetentionSummarySchema,
  ShortlistItemSchema,
  ShortlistResponseSchema,
  SuggestBreakPollRequestSchema,
  SuggestBreakPollResponseSchema,
  TriageScoreResultSchema,
  UgcExportRequestSchema,
  UgcWorkerRenderRequestSchema,
  UploadInitRequestSchema,
  VoterSessionRequestSchema,
  VoteResponseSchema,
  type FeedItem,
  type ShortlistItem,
} from '@/shared/contracts';
import {
  BREAK_POLL_DURATIONS_S,
  BREAK_POLL_STATUSES,
  BREAK_STAGE_LABELS,
  BREAK_STAGE_NAMES,
  DEFAULT_BREAK_SPONSOR_LABEL,
  DEFAULT_CATALOG_GAPS,
  PLATFORM_LIMITS,
  VOCAL_TYPE_LABELS,
} from '@/shared/taxonomy';

const UUID_A = '6f1c2b0e-9d7a-4c1e-8f3b-2a5d6e7f8a90';
const UUID_B = '7a2d3c1f-0e8b-4d2f-9a4c-3b6e7f8a9b01';

const feedItem = {
  trackId: UUID_A,
  audioUrl: '/api/storage/local-get?key=abc&sig=def',
  hookStartS: 12,
  hookEndS: 27,
  durationS: 120,
  lifeMomentCaption: 'Drumul spre casă după primul concert.',
  aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
  genre: 'trap',
  moods: ['energic'],
  qualifyAfterS: PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS,
};

const slot = (name: 'A' | 'B', trackId: string) => ({
  slot: name,
  trackId,
  audioUrl: '/api/storage/local-get?key=x',
  hookStartS: 0,
  hookEndS: 15,
  durationS: 90,
  genre: 'trap',
  moods: ['energic'],
  language: 'ro',
  vocal: 'female',
});

const pair = { status: 'pair', genre: 'trap', trackA: slot('A', UUID_A), trackB: slot('B', UUID_B) };

function validAnalysis(): Record<string, unknown> {
  return {
    genre: 'rnb_soul',
    secondary_genre: null,
    moods: ['melancolic'],
    language: 'ro',
    vocal: 'female',
    confidence: 'high',
    distinctive: 'Voce caldă cu armonii stratificate pe un beat minimalist.',
    strengths: ['Interpretare vocală controlată', 'Refren memorabil'],
    gaps: ['Mix-ul de bas este prea încărcat'],
    mentorship_notes: [
      'Redu cu 2-3 dB zona 200-300 Hz pe pad-uri pentru claritate vocală.',
      'Adaugă o pauză instrumentală înainte de al doilea refren.',
      'Folosește compresie paralelă discretă pe vocea principală.',
    ],
    content_flags: [],
    transcript_excerpt: null,
    candidate_hooks: [
      { start_s: 10, end_s: 25, reason: 'Intrarea refrenului', life_moment_caption: 'Seara în care am plecat de acasă.' },
      { start_s: 40, end_s: 55, reason: 'Pre-refren tensionat', life_moment_caption: 'Ploaie pe geam, tren de noapte.' },
    ],
    ugc_captions: ['Pentru nopțile lungi', 'Când orașul doarme', 'Prima zi de vară'],
  };
}

const uploadInit = {
  stageName: 'Artist Test',
  title: 'Piesa Test',
  sourceKind: 'demo',
  rightsDeclared: true,
  fileName: 'piesa.wav',
  mime: 'audio/wav',
  sizeBytes: 1024,
};

const shortlistItem = {
  trackId: UUID_A,
  artistName: 'Artist Test',
  trackTitle: 'Piesa Test',
  sourceKind: 'demo',
  genre: 'pop',
  moods: ['festiv'],
  audioUrl: null,
  hookStartS: 0,
  hookEndS: 15,
  distinctive: null,
  aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
};

const shortlist = {
  items: [shortlistItem],
  partner: { badge: 'Partener fictiv al rundei', name: 'Partener Demo', description: 'Partener fictiv pentru demo.' },
  aggregateStats: { totalListens: 100, completionRatePct: 62.5, totalApprovedTracks: 8 },
};

describe('FeedItemSchema (strict blind feed)', () => {
  it('accepts a blind item', () => {
    expect(FeedItemSchema.safeParse(feedItem).success).toBe(true);
  });

  it.each(['artistName', 'trackTitle', 'stageName', 'title', 'votes', 'wilsonScore'])(
    'rejects leaked field %s',
    (field) => {
      const res = FeedItemSchema.safeParse({ ...feedItem, [field]: 'Leak' });
      expect(res.success).toBe(false);
    },
  );

  it('requires the exact AI label and 10 s qualify rule', () => {
    expect(FeedItemSchema.safeParse({ ...feedItem, aiLabel: 'AI' }).success).toBe(false);
    expect(FeedItemSchema.safeParse({ ...feedItem, qualifyAfterS: 5 }).success).toBe(false);
  });

  it('FeedNextResponseSchema propagates strictness into nested items', () => {
    const res = FeedNextResponseSchema.safeParse({
      status: 'track',
      item: { ...feedItem, artistName: 'Leak' },
      remaining: 3,
      voterOrigin: 'live_room',
    });
    expect(res.success).toBe(false);
  });
});

describe('BlindAuditPairResponseSchema (blind A&R audit)', () => {
  it('accepts an anonymous pair and the exhausted state', () => {
    expect(BlindAuditPairResponseSchema.safeParse(pair).success).toBe(true);
    expect(BlindAuditPairResponseSchema.safeParse({ status: 'exhausted' }).success).toBe(true);
  });

  it.each(['artistName', 'trackTitle', 'votes', 'qualifiedListens', 'wilsonScore'])(
    'rejects slot field %s',
    (field) => {
      const leaked = { ...pair, trackA: { ...pair.trackA, [field]: field === 'artistName' || field === 'trackTitle' ? 'Leak' : 7 } };
      expect(BlindAuditPairResponseSchema.safeParse(leaked).success).toBe(false);
    },
  );

  it('rejects top-level vote data on the pair', () => {
    expect(BlindAuditPairResponseSchema.safeParse({ ...pair, votes: 10 }).success).toBe(false);
  });
});

describe('AnalysisOutputSchema', () => {
  it('accepts a complete valid analysis', () => {
    expect(AnalysisOutputSchema.safeParse(validAnalysis()).success).toBe(true);
  });

  it.each([2, 4])('requires exactly 3 mentorship_notes (rejects %i)', (count) => {
    const notes = Array.from({ length: count }, (_, i) => `Recomandare de studio numărul ${i + 1}.`);
    const res = AnalysisOutputSchema.safeParse({ ...validAnalysis(), mentorship_notes: notes });
    expect(res.success).toBe(false);
  });

  it('rejects mentorship_notes missing entirely', () => {
    const { mentorship_notes: _omit, ...rest } = validAnalysis();
    expect(AnalysisOutputSchema.safeParse(rest).success).toBe(false);
  });

  it('has no bpm / key / tonality field in its contract', () => {
    const keys = Object.keys(AnalysisOutputSchema.shape);
    for (const forbidden of ['bpm', 'tempo', 'key', 'musical_key', 'tonality', 'tonalitate']) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it('strictly rejects unknown fields such as bpm on AnalysisOutputSchema and key on CandidateHookSchema', () => {
    const withBpm = AnalysisOutputSchema.safeParse({ ...validAnalysis(), bpm: 128 });
    expect(withBpm.success).toBe(false);

    const validHook = {
      start_s: 10,
      end_s: 25,
      reason: 'Intrarea refrenului cu energie ridicată',
      life_moment_caption: 'Seara în care am plecat de acasă.',
    };
    expect(CandidateHookSchema.safeParse(validHook).success).toBe(true);
    expect(CandidateHookSchema.safeParse({ ...validHook, key: 'C minor' }).success).toBe(false);
  });

  it('rejects an invalid hook window (< 5 s or > 20 s) and fewer than 2 hooks or 3 captions', () => {
    const a = validAnalysis();
    expect(
      AnalysisOutputSchema.safeParse({
        ...a,
        candidate_hooks: [
          { start_s: 10, end_s: 12, reason: 'Prea scurt', life_moment_caption: 'Moment prea scurt aici.' },
          { start_s: 40, end_s: 55, reason: 'Pre-refren tensionat', life_moment_caption: 'Ploaie pe geam.' },
        ],
      }).success,
    ).toBe(false);
    expect(
      AnalysisOutputSchema.safeParse({
        ...a,
        candidate_hooks: [
          { start_s: 10, end_s: 35, reason: 'Prea lung (25s)', life_moment_caption: 'Moment prea lung aici.' },
          { start_s: 40, end_s: 55, reason: 'Pre-refren tensionat', life_moment_caption: 'Ploaie pe geam.' },
        ],
      }).success,
    ).toBe(false);
    expect(
      AnalysisOutputSchema.safeParse({
        ...a,
        candidate_hooks: (a.candidate_hooks as unknown[]).slice(0, 1),
      }).success,
    ).toBe(false);
    expect(
      AnalysisOutputSchema.safeParse({
        ...a,
        ugc_captions: (a.ugc_captions as unknown[]).slice(0, 2),
      }).success,
    ).toBe(false);
  });
});

describe('UploadInitRequestSchema', () => {
  it('accepts a valid request and defaults bio', () => {
    const res = UploadInitRequestSchema.safeParse(uploadInit);
    expect(res.success).toBe(true);
    if (res.success) expect(res.data.bio).toBe('');
  });

  it('accepts exactly 25 MB and rejects 25 MB + 1 byte', () => {
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, sizeBytes: 25 * 1024 * 1024 }).success).toBe(true);
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, sizeBytes: 25 * 1024 * 1024 + 1 }).success).toBe(false);
  });

  it('requires rightsDeclared: true', () => {
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, rightsDeclared: false }).success).toBe(false);
    const { rightsDeclared: _omit, ...rest } = uploadInit;
    expect(UploadInitRequestSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects non-audio MIME, path traversal names and oversize bio', () => {
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, mime: 'text/html' }).success).toBe(false);
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, fileName: '../etc/passwd' }).success).toBe(false);
    expect(UploadInitRequestSchema.safeParse({ ...uploadInit, bio: 'x'.repeat(501) }).success).toBe(false);
  });
});

describe('ShortlistResponseSchema (public, no vote data)', () => {
  it('accepts a valid shortlist', () => {
    expect(ShortlistResponseSchema.safeParse(shortlist).success).toBe(true);
  });

  it.each(['votes', 'wilsonScore', 'qualifiedListens', 'approvalRatePct', 'rank'])(
    'rejects item field %s',
    (field) => {
      const res = ShortlistResponseSchema.safeParse({ ...shortlist, items: [{ ...shortlistItem, [field]: 12 }] });
      expect(res.success).toBe(false);
    },
  );

  it('item schema has no vote-derived keys', () => {
    const keys = Object.keys(ShortlistItemSchema.shape);
    expect(keys.filter((k) => /vote|wilson|listen|approval/i.test(k))).toEqual([]);
  });

  it('caps items at SHORTLIST_SIZE (5)', () => {
    const items = Array.from({ length: 6 }, () => shortlistItem);
    expect(ShortlistResponseSchema.safeParse({ ...shortlist, items }).success).toBe(false);
  });

  it('rejects top-level vote totals', () => {
    expect(ShortlistResponseSchema.safeParse({ ...shortlist, totalVotes: 99 }).success).toBe(false);
  });
});

describe('VoteResponseSchema (reveal only after vote)', () => {
  it('carries artistName and trackTitle', () => {
    const res = VoteResponseSchema.safeParse({
      voteId: UUID_B,
      trackId: UUID_A,
      voted: true,
      artistName: 'Artist Test',
      trackTitle: 'Piesa Test',
      sourceKind: 'demo',
    });
    expect(res.success).toBe(true);
  });
});

describe('Additional canonical contracts (gaps, sessions, contest, retention, UGC)', () => {
  it('enforces blind type invariants at compile time', () => {
    expectTypeOf<FeedItem>().not.toHaveProperty('artistName');
    expectTypeOf<FeedItem>().not.toHaveProperty('trackTitle');
    expectTypeOf<ShortlistItem>().not.toHaveProperty('votes');
  });

  it('default catalog gaps are valid and there are exactly 3', () => {
    expect(DEFAULT_CATALOG_GAPS).toHaveLength(3);
    for (const gap of DEFAULT_CATALOG_GAPS) {
      expect(CatalogGapSchema.safeParse(gap).success).toBe(true);
    }
  });

  it('voter session requires a ticket code in ticket mode', () => {
    expect(VoterSessionRequestSchema.safeParse({ mode: 'live_room' }).success).toBe(true);
    expect(VoterSessionRequestSchema.safeParse({ mode: 'ticket' }).success).toBe(false);
    expect(VoterSessionRequestSchema.safeParse({ mode: 'ticket', ticketCode: 'HS26-ABCD' }).success).toBe(true);
  });

  it('contest label defaults to the genre field', () => {
    const parsed = ContestLabelRequestSchema.parse({ proposedValue: 'drill', reason: 'Piesa este drill.' });
    expect(parsed.field).toBe('genre');
  });

  it('retention summary requires exactly 16 points (0..15 s)', () => {
    const points = Array.from({ length: 16 }, (_, s) => ({
      second: s,
      remainingCount: 16 - s,
      remainingPct: ((16 - s) / 16) * 100,
    }));
    const summary = { totalListens: 16, qualifiedListens: 10, peakDropSecond: 3, medianRetentionS: 8, points };
    expect(RetentionSummarySchema.safeParse(summary).success).toBe(true);
    expect(RetentionSummarySchema.safeParse({ ...summary, points: points.slice(0, 15) }).success).toBe(false);
  });

  it('UGC export clip defaults to 15 s and is capped at 20 s', () => {
    expect(UgcExportRequestSchema.parse({ caption: 'Seară de vară' }).durationS).toBe(15);
    expect(UgcExportRequestSchema.safeParse({ caption: 'Seară de vară', durationS: 25 }).success).toBe(false);
  });

  it('UgcWorkerRenderRequestSchema stays backward compatible and accepts optional trackTitle & genreLabel', () => {
    const minimal = {
      audioUrl: '/api/storage/local-get?key=abc',
      startSec: 10,
      caption: 'Seară de vară la scenă',
      artistLabel: 'Luna E2E',
    };
    expect(UgcWorkerRenderRequestSchema.safeParse(minimal).success).toBe(true);
    const enriched = UgcWorkerRenderRequestSchema.parse({
      ...minimal,
      trackTitle: 'Frecvență Liberă',
      genreLabel: 'Drum & Bass',
    });
    expect(enriched.trackTitle).toBe('Frecvență Liberă');
    expect(enriched.genreLabel).toBe('Drum & Bass');
  });
});

describe('Break Takeover taxonomy & Anti-Bias / Live Stage Demand extensions', () => {
  const UUID_C = '8b3e4d2a-1f9c-4e3a-8b5d-4c7f8a9b0c12';
  const UUID_D = '9c4f5e3b-2a0d-4f4b-9c6e-5d8a9b0c1d23';
  const ISO_NOW = '2026-12-12T12:00:00Z';
  const ISO_END = '2026-12-12T12:01:00Z';

  const makeOptionView = (slotOrder: number, id: string, trackId: string, isWildcard = false) => ({
    id,
    trackId,
    slotOrder,
    title: `Piesa ${slotOrder}`,
    artistName: `Artist ${slotOrder}`,
    genre: 'house' as const,
    moods: ['festiv', 'energic'] as const,
    hookStartS: 10,
    hookEndS: 25,
    previewUrl: '/api/storage/local-get?key=preview',
    isWildcard,
    aiTransitionNote: 'Pod ritmic progresiv între finalul setului anterior și energia următoare.',
    votes: slotOrder === 1 ? 12 : 4,
    percentage: slotOrder === 1 ? 60 : 20,
    wilsonScore: 0.68,
  });

  const validPollView = {
    id: UUID_A,
    stageName: 'Scena Principala' as const,
    question: 'Ce piesă pornește în pauza de pe Scena Principală?',
    outgoingVibe: 'Indie melancolic · energie 2/5',
    incomingVibe: 'House festiv · energie 4/5',
    sponsorLabel: DEFAULT_BREAK_SPONSOR_LABEL,
    aiGeneratedRationale: true,
    aiProvider: 'gemini',
    aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
    status: 'active' as const,
    durationS: 60,
    startsAt: ISO_NOW,
    endsAt: ISO_END,
    closedAt: null,
    remainingMs: 42_000,
    serverNow: ISO_NOW,
    totalVotes: 20,
    votesPerMinute: 20,
    winnerTrackId: null,
    options: [
      makeOptionView(1, UUID_B, UUID_B, false),
      makeOptionView(2, UUID_C, UUID_C, false),
      makeOptionView(3, UUID_D, UUID_D, true),
    ],
  };

  it('exposes Art. 9.1 compliant Break Takeover taxonomy and updated instrumental label', () => {
    expect(BREAK_STAGE_NAMES).toEqual(['Scena Principala', 'Scena Apus', 'Scena Noapte']);
    expect(BREAK_STAGE_LABELS['Scena Principala']).toBe('Scena Principală');
    expect(BREAK_POLL_STATUSES).toEqual(['active', 'closed', 'cancelled']);
    expect(BREAK_POLL_DURATIONS_S).toEqual([30, 60, 90, 120]);
    expect(DEFAULT_BREAK_SPONSOR_LABEL).toContain('fictiv');
    expect(VOCAL_TYPE_LABELS.instrumental).toBe('Fără voce (instrumental)');
    expect(PLATFORM_LIMITS.ANTI_BIAS_INJECT_COUNT).toBe(2);
    expect(ApiErrorCodeSchema.safeParse('ticket_required').success).toBe(true);
    expect(BreakStageNameSchema.safeParse('Scena Apus').success).toBe(true);
    expect(BreakStageNameSchema.safeParse('Scena necunoscută').success).toBe(false);
    expect(BreakPollStatusSchema.safeParse('active').success).toBe(true);
  });

  it('defaults antiBiasInjected to false on TriageScoreResultSchema and DashboardTrackItemSchema', () => {
    const triage = TriageScoreResultSchema.parse({
      score: 78,
      baseScore: 63,
      catalogGapFitScore: 80,
      catalogGapBonus: 15,
      matchedCatalogGaps: ['Voce feminină R&B/Trap în română'],
      reasons: ['Potrivire principală (+40)'],
    });
    expect(triage.antiBiasInjected).toBe(false);

    const trackItem = DashboardTrackItemSchema.parse({
      trackId: UUID_A,
      title: 'Piesa Test',
      artistName: 'Artist Test',
      sourceKind: 'demo',
      status: 'ready',
      moderation: 'approved',
      isSeed: false,
      durationS: 120,
      hookStartS: 10,
      hookEndS: 25,
      audioUrl: null,
      analysis: null,
      triage: null,
      audience: {
        totalListens: 10,
        qualifiedListens: 8,
        votes: 5,
        wilsonScore: 0.3,
        medianRetentionS: 11,
        ticketListens: 4,
        ticketVotes: 3,
        liveRoomListens: 4,
        liveRoomVotes: 2,
        seedListens: 0,
        seedVotes: 0,
      },
      createdAt: ISO_NOW,
    });
    expect(trackItem.antiBiasInjected).toBe(false);
    expect(trackItem.liveStageDemand).toBeUndefined();
  });

  it('validates DashboardTracksQuerySchema anti-bias defaults and LiveStageDemandSchema', () => {
    const query = DashboardTracksQuerySchema.parse({});
    expect(query.enableAntiBias).toBe(true);
    expect(query.antiBiasSeed).toBeUndefined();

    const withSeed = DashboardTracksQuerySchema.parse({
      antiBiasSeed: 'round-2026-12-12',
      enableAntiBias: false,
    });
    expect(withSeed.antiBiasSeed).toBe('round-2026-12-12');
    expect(withSeed.enableAntiBias).toBe(false);

    const demand = {
      pollAppearances: 3,
      verifiedTicketVotes: 42,
      stageWins: 1,
      lastWonStage: 'Scena Principala' as const,
      lastWonAt: ISO_END,
    };
    expect(LiveStageDemandSchema.safeParse(demand).success).toBe(true);
    expect(LiveStageDemandSchema.safeParse({ ...demand, lastWonStage: 'Invalid' }).success).toBe(false);

    const points = Array.from({ length: 16 }, (_, second) => ({
      second,
      remainingCount: 16 - second,
      remainingPct: ((16 - second) / 16) * 100,
    }));
    expect(
      ArtistTrackDetailSchema.safeParse({
        track: {
          id: UUID_A,
          title: 'Piesa Test',
          artistName: 'Artist Test',
          sourceKind: 'demo',
          status: 'ready',
          moderation: 'approved',
          durationS: 120,
          hookStartS: 0,
          hookEndS: 15,
          audioUrl: null,
          isSeed: false,
          createdAt: ISO_NOW,
        },
        analysis: null,
        retention: {
          totalListens: 16,
          qualifiedListens: 10,
          peakDropSecond: 4,
          medianRetentionS: 9,
          points,
        },
        approvalRatePct: 60,
        roundMedianApprovalRatePct: 50,
        qualifiedListens: 10,
        votes: 6,
        contested: false,
        ugcExports: [],
        liveStageDemand: demand,
      }).success,
    ).toBe(true);
  });

  it('validates extended DashboardMetricsResponseSchema fields (aiRuntimeStatus, breakTakeover)', () => {
    const metrics = {
      analysesCount: 12,
      medianLatencyMs: 850,
      maxLatencyMs: 1400,
      avgCostUsd: 0.002,
      totalCostUsd: 0.024,
      projectedCost10kUsd: 20,
      totalTracks: 20,
      approvedTracks: 18,
      pendingModerationTracks: 2,
      totalQualifiedListens: 120,
      liveRoomListens: 40,
      ticketListens: 50,
      seedListens: 30,
      blindAuditsCompleted: 4,
      aiProviderMode: 'gemini' as const,
      storageDriver: 'local' as const,
      aiRuntimeStatus: 'gemini_live' as const,
      aiRuntimeLabel: 'Gemini 2.5 Flash (live)',
      breakTakeover: {
        totalPolls: 5,
        activePolls: 1,
        totalTicketVotes: 84,
        wildcardWins: 2,
      },
      auditLog: [],
    };
    expect(DashboardMetricsResponseSchema.safeParse(metrics).success).toBe(true);
    expect(
      DashboardMetricsResponseSchema.safeParse({ ...metrics, aiRuntimeStatus: 'unknown' }).success,
    ).toBe(false);
  });

  it('validates strict SuggestBreakPollRequest/Response & CreateBreakPollRequest schemas', () => {
    expect(BreakVibeInputSchema.safeParse({ genre: 'house', energy: 4 }).success).toBe(true);
    expect(BreakVibeInputSchema.safeParse({ genre: 'house', energy: 6 }).success).toBe(false);
    expect(BreakVibeInputSchema.safeParse({ genre: 'house', energy: 3, bpm: 128 }).success).toBe(false);

    const suggestReq = SuggestBreakPollRequestSchema.parse({
      stageName: 'Scena Apus',
      outgoingVibe: { genre: 'indie_alternativ', energy: 2 },
      incomingVibe: { genre: 'house', energy: 4 },
    });
    expect(suggestReq.optionCount).toBe(4);
    expect(
      SuggestBreakPollRequestSchema.safeParse({ ...suggestReq, extra: true }).success,
    ).toBe(false);

    const suggestRes = {
      question: 'Ce piesă menține energia pe Scena Apus?',
      outgoingVibeLabel: 'Indie melancolic (2/5)',
      incomingVibeLabel: 'House festiv (4/5)',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
      options: [UUID_A, UUID_B, UUID_C].map((id, i) => ({
        trackId: id,
        title: `Piesa ${i + 1}`,
        artistName: `Artist ${i + 1}`,
        genre: 'house' as const,
        moods: ['festiv'] as const,
        wilsonScore: 0.72,
        isWildcard: i === 2,
        aiTransitionNote: 'Tranziție fluidă între chitară atmosferică și groove de vară.',
      })),
    };
    expect(SuggestBreakPollResponseSchema.safeParse(suggestRes).success).toBe(true);
    expect(
      SuggestBreakPollResponseSchema.safeParse({ ...suggestRes, aiLabel: 'AI' }).success,
    ).toBe(false);
    expect(
      SuggestBreakPollResponseSchema.safeParse({ ...suggestRes, leaked: 1 }).success,
    ).toBe(false);

    const optInput = CreateBreakPollOptionInputSchema.parse({
      trackId: UUID_A,
      slotOrder: 1,
      aiTransitionNote: 'Deschide pauza cu ritm constant și energie curată.',
    });
    expect(optInput.isWildcard).toBe(false);

    const createReq = CreateBreakPollRequestSchema.parse({
      stageName: 'Scena Noapte',
      question: 'Ce alegem pentru pauza de pe Scena Noapte?',
      outgoingVibe: 'Techno întunecat · 4/5',
      incomingVibe: 'Drum & Bass energic · 5/5',
      options: [UUID_A, UUID_B, UUID_C].map((id, idx) => ({
        trackId: id,
        slotOrder: idx + 1,
        isWildcard: idx === 2,
        aiTransitionNote: 'Leagă pulsul sub-bas de trecerea spre breakbeat rapid.',
      })),
    });
    expect(createReq.durationS).toBe(60);
    expect(createReq.breakMinutes).toBe(20);
    expect(createReq.sponsorLabel).toBeNull();
    expect(createReq.aiGeneratedRationale).toBe(true);
    expect(createReq.aiProvider).toBe('gemini');
    expect(
      CreateBreakPollRequestSchema.safeParse({ ...createReq, durationS: 10 }).success,
    ).toBe(false);
    expect(
      CreateBreakPollRequestSchema.safeParse({ ...createReq, unknownField: 'x' }).success,
    ).toBe(false);
  });

  it('validates strict BreakPollView, ActiveBreakPoll, CastBreakVote, CloseBreakPoll & DemoTicket schemas', () => {
    expect(BreakPollOptionViewSchema.safeParse(validPollView.options[0]).success).toBe(true);
    expect(
      BreakPollOptionViewSchema.safeParse({ ...validPollView.options[0], extra: 1 }).success,
    ).toBe(false);

    expect(BreakPollViewSchema.safeParse(validPollView).success).toBe(true);
    expect(
      BreakPollViewSchema.safeParse({ ...validPollView, leakedField: true }).success,
    ).toBe(false);

    const activeRes = {
      stageName: 'Scena Principala' as const,
      poll: validPollView,
      lastClosedPoll: null,
      viewer: {
        hasSession: true,
        voterKind: 'ticket' as const,
        hasTicket: true,
        hasVoted: false,
        votedOptionId: null,
        earlyScoutWon: false,
      },
    };
    expect(ActiveBreakPollResponseSchema.safeParse(activeRes).success).toBe(true);
    expect(
      ActiveBreakPollResponseSchema.safeParse({
        ...activeRes,
        viewer: { ...activeRes.viewer, rawTicketCode: 'SECRET' },
      }).success,
    ).toBe(false);

    expect(CastBreakVoteRequestSchema.safeParse({ optionId: UUID_B }).success).toBe(true);
    expect(CastBreakVoteRequestSchema.safeParse({ optionId: UUID_B, voterId: UUID_A }).success).toBe(
      false,
    );

    expect(
      CastBreakVoteResponseSchema.safeParse({
        pollId: UUID_A,
        optionId: UUID_B,
        totalVotes: 21,
        poll: validPollView,
      }).success,
    ).toBe(true);

    expect(
      CloseBreakPollResponseSchema.safeParse({
        poll: { ...validPollView, status: 'closed', closedAt: ISO_END, winnerTrackId: UUID_B },
        winnerTrackId: UUID_B,
        tieBreakUsed: 'votes',
      }).success,
    ).toBe(true);
    expect(
      CloseBreakPollResponseSchema.safeParse({
        poll: validPollView,
        winnerTrackId: null,
        tieBreakUsed: 'random',
      }).success,
    ).toBe(false);

    expect(
      DemoTicketResponseSchema.safeParse({
        code: 'HACKSTAGE-2026-DEMO-01',
        isDemoUtility: true,
        note: 'Bilet demonstrativ generat pentru testarea Break Takeover.',
      }).success,
    ).toBe(true);
    expect(
      DemoTicketResponseSchema.safeParse({
        code: 'HACKSTAGE-2026-DEMO-01',
        isDemoUtility: false,
        note: 'Invalid utility flag.',
      }).success,
    ).toBe(false);
  });
});
