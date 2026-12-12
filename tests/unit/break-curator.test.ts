import type * as GenAiModule from '@google/genai';
import type { BreakCandidateTrack } from '@/server/analysis/break-curator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SuggestBreakPollResponseSchema } from '@/shared/contracts';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

const sdkMocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof GenAiModule>();
  class MockGoogleGenAI {
    readonly models = {
      generateContent: sdkMocks.generateContent,
    };
  }
  return {
    ...actual,
    GoogleGenAI: MockGoogleGenAI,
  };
});

const { suggestBreakPoll } = await import('@/server/analysis/break-curator');
const { getAiRuntimeStatus, resetAiRuntimeStatus } = await import('@/server/analysis/provider');

const CANDIDATES: BreakCandidateTrack[] = [
  {
    trackId: '00000000-0000-4000-8000-000000000001',
    title: 'Sub-Bas pe Bulevard',
    artistName: 'Kora Nocturn',
    genre: 'trap',
    moods: ['energic', 'agresiv'],
    wilsonScore: 0.91,
    isUnsigned: false,
    catalogGapMatched: false,
    distinctive: '808 precis cu percuție urbană.',
  },
  {
    trackId: '00000000-0000-4000-8000-000000000002',
    title: 'Răsărit de Vară',
    artistName: 'Val Solar',
    genre: 'house',
    moods: ['festiv', 'energic'],
    wilsonScore: 0.88,
    isUnsigned: false,
    catalogGapMatched: true,
    distinctive: 'Sintetizator luminos pentru scenă mare.',
  },
  {
    trackId: '00000000-0000-4000-8000-000000000003',
    title: 'Neon Urban',
    artistName: 'Duo Ritm',
    genre: 'pop',
    moods: ['festiv'],
    wilsonScore: 0.85,
    isUnsigned: false,
    catalogGapMatched: false,
    distinctive: 'Refren imediat memorabil.',
  },
  {
    trackId: '00000000-0000-4000-8000-000000000004',
    title: 'Puls Electronic',
    artistName: 'Forma Subterană',
    genre: 'drum_and_bass',
    moods: ['energic'],
    wilsonScore: 0.84,
    isUnsigned: false,
    catalogGapMatched: false,
    distinctive: 'Break-uri rapide cu energie constantă.',
  },
  {
    trackId: '00000000-0000-4000-8000-000000000005',
    title: 'Ecoul din Studio',
    artistName: 'Mira Emergentă',
    genre: 'rnb_soul',
    moods: ['melancolic', 'relaxat'],
    wilsonScore: 0.42,
    isUnsigned: true,
    catalogGapMatched: true,
    distinctive: 'Voce feminină catifelată cu sub-bas cald.',
  },
  {
    trackId: '00000000-0000-4000-8000-000000000006',
    title: 'Zori Indie',
    artistName: 'Nord Alternativ',
    genre: 'indie_alternativ',
    moods: ['melancolic'],
    wilsonScore: 0.31,
    isUnsigned: true,
    catalogGapMatched: false,
    distinctive: 'Chitare atmosferice cu reverb natural.',
  },
];

describe('suggestBreakPoll - AI Bridge Curator', () => {
  const savedEnv = {
    AI_PROVIDER: process.env.AI_PROVIDER,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
  };

  beforeEach(() => {
    sdkMocks.generateContent.mockReset();
    resetAiRuntimeStatus();
    process.env.AI_PROVIDER = 'mock';
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    if (savedEnv.AI_PROVIDER === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = savedEnv.AI_PROVIDER;
    if (savedEnv.GEMINI_API_KEY === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedEnv.GEMINI_API_KEY;
    if (savedEnv.GEMINI_MODEL === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = savedEnv.GEMINI_MODEL;
    resetAiRuntimeStatus();
  });

  it('always includes exact 1 isWildcard=true from unsigned candidates even when signed tracks score higher', async () => {
    const res = await suggestBreakPoll({
      stageName: 'Scena Principala',
      outgoingVibe: { genre: 'trap', energy: 4 },
      incomingVibe: { genre: 'house', energy: 5 },
      optionCount: 4,
      candidates: CANDIDATES,
    });

    const parsed = SuggestBreakPollResponseSchema.parse(res);
    expect(parsed.options).toHaveLength(4);
    expect(parsed.aiLabel).toBe(PLATFORM_LIMITS.AI_GENERATED_LABEL);
    expect(parsed.provider).toBe('mock');

    const wildcards = parsed.options.filter((o) => o.isWildcard);
    expect(wildcards).toHaveLength(1);
    const pickedWildcard = CANDIDATES.find((c) => c.trackId === wildcards[0]!.trackId);
    expect(pickedWildcard?.isUnsigned).toBe(true);
    // Highest-scoring unsigned candidate (wilson 0.42 + catalogGapMatched) should win the wildcard slot
    expect(wildcards[0]!.trackId).toBe('00000000-0000-4000-8000-000000000005');
  });

  it('respects optionCount 3 and 4 with zero duplicate trackIds and varied Romanian notes', async () => {
    for (const optionCount of [3, 4] as const) {
      const res = await suggestBreakPoll({
        stageName: 'Scena Apus',
        outgoingVibe: { genre: 'house', energy: 5 },
        incomingVibe: { genre: 'indie_alternativ', energy: 2 },
        optionCount,
        candidates: CANDIDATES,
      });

      const parsed = SuggestBreakPollResponseSchema.parse(res);
      expect(parsed.options).toHaveLength(optionCount);
      expect(new Set(parsed.options.map((o) => o.trackId)).size).toBe(optionCount);
      expect(parsed.options.filter((o) => o.isWildcard)).toHaveLength(1);

      const uniqueNotes = new Set(parsed.options.map((o) => o.aiTransitionNote));
      expect(uniqueNotes.size).toBe(optionCount);
      for (const note of uniqueNotes) {
        expect(note.length).toBeGreaterThanOrEqual(15);
        expect(note.length).toBeLessThanOrEqual(220);
        expect(note).not.toMatch(/spotify|tiktok|instagram|youtube|untold|neversea/i);
      }
    }
  });

  it('uses live Gemini phrasing when available while preserving strict schema & unsigned wildcard guarantee', async () => {
    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-live-key';
    process.env.GEMINI_MODEL = 'gemini-2.5-flash';

    // Intentionally return isWildcard: false for all entries from Gemini to verify our hard guard enforces 1 unsigned wildcard!
    sdkMocks.generateContent.mockResolvedValue({
      text: JSON.stringify({
        question: 'Ce aprinde Scena Noapte până la următorul set electronic?',
        selections: [
          {
            trackId: '00000000-0000-4000-8000-000000000001',
            isWildcard: false,
            aiTransitionNote: 'Păstrează presiunea de bas din setul trap și o duce spre ritm rapid.',
          },
          {
            trackId: '00000000-0000-4000-8000-000000000002',
            isWildcard: false,
            aiTransitionNote: 'Deschide atmosfera de club cu un puls house luminos și energic.',
          },
          {
            trackId: '00000000-0000-4000-8000-000000000005',
            isWildcard: false,
            aiTransitionNote: 'Contrast vocal neașteptat care pregătește trecerea către următorul act.',
          },
        ],
      }),
    });

    const res = await suggestBreakPoll({
      stageName: 'Scena Noapte',
      outgoingVibe: { genre: 'trap', energy: 4 },
      incomingVibe: { genre: 'house', energy: 4 },
      optionCount: 3,
      candidates: CANDIDATES,
    });

    const parsed = SuggestBreakPollResponseSchema.parse(res);
    expect(sdkMocks.generateContent).toHaveBeenCalledTimes(1);
    expect(parsed.provider).toBe('gemini');
    expect(parsed.model).toBe('gemini-2.5-flash');
    expect(parsed.question).toBe('Ce aprinde Scena Noapte până la următorul set electronic?');
    expect(parsed.options[0]!.aiTransitionNote).toContain('presiunea de bas');
    expect(parsed.options.filter((o) => o.isWildcard)).toHaveLength(1);
    expect(parsed.options.find((o) => o.isWildcard)?.trackId).toBe('00000000-0000-4000-8000-000000000005');
    expect(getAiRuntimeStatus().status).toBe('gemini_live');
  });

  it('falls back deterministically when Gemini fails and honestly records fallback status', async () => {
    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-live-key';
    sdkMocks.generateContent.mockRejectedValue(new Error('503 Service Unavailable'));

    const res = await suggestBreakPoll({
      stageName: 'Scena Noapte',
      outgoingVibe: { genre: 'trap', energy: 3 },
      incomingVibe: { genre: 'house', energy: 5 },
      optionCount: 4,
      candidates: CANDIDATES,
    });

    const parsed = SuggestBreakPollResponseSchema.parse(res);
    expect(parsed.provider).toBe('mock');
    expect(parsed.options).toHaveLength(4);
    expect(parsed.options.filter((o) => o.isWildcard)).toHaveLength(1);
    expect(getAiRuntimeStatus().status).toBe('fallback_mock');
  });

  it('throws a clear error when fewer than 3 unique candidates are provided', async () => {
    await expect(
      suggestBreakPoll({
        stageName: 'Scena Principala',
        outgoingVibe: { genre: 'trap', energy: 3 },
        incomingVibe: { genre: 'pop', energy: 4 },
        optionCount: 3,
        candidates: CANDIDATES.slice(0, 2),
      }),
    ).rejects.toThrow(/minim 3 piese/i);
  });
});
