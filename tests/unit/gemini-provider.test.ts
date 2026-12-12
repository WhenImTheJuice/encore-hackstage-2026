import type * as GenAiModule from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalysisOutputSchema, type AnalysisOutput } from '@/shared/contracts';

const sdkMocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  filesUpload: vi.fn(),
  filesDelete: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof GenAiModule>();
  class MockGoogleGenAI {
    readonly models = {
      generateContent: sdkMocks.generateContent,
    };
    readonly files = {
      upload: sdkMocks.filesUpload,
      delete: sdkMocks.filesDelete,
    };
  }
  return {
    ...actual,
    GoogleGenAI: MockGoogleGenAI,
  };
});

const {
  GeminiAudioAnalysisProvider,
  estimateGeminiFlashCostUsd,
} = await import('@/server/analysis/gemini-provider');

const VALID_SHA = 'a'.repeat(64);
const LARGE_AUDIO_BYTES = 14 * 1024 * 1024 + 1;

function validAnalysisFixture(): AnalysisOutput {
  return {
    genre: 'rnb_soul',
    secondary_genre: 'trap',
    moods: ['melancolic', 'relaxat'],
    language: 'ro',
    vocal: 'female',
    confidence: 'high',
    distinctive: 'Voce caldă cu armonii stratificate și sub-bas aerisit.',
    strengths: ['Dicție clară în refren', 'Dinamică echilibrată pe secțiunea de vârf'],
    gaps: ['Registrul 250 Hz poate fi ușor curățat în strofă'],
    mentorship_notes: [
      'Aplică un EQ dinamic subtil (-2 dB) la 250 Hz pe pad-uri pentru claritate vocală.',
      'Adaugă o pauză percusivă de jumătate de măsură înainte de intrarea refrenului.',
      'Folosește compresie paralelă discretă pe magistrala de tobe pentru impact constant.',
    ],
    content_flags: [],
    transcript_excerpt: 'Lumină pe bulevard la miezul nopții.',
    candidate_hooks: [
      {
        start_s: 5,
        end_s: 20,
        reason: 'Intrarea refrenului cu impact melodic maxim.',
        life_moment_caption: 'Ploaie pe parbriz și orașul luminat la miezul nopții.',
      },
      {
        start_s: 22,
        end_s: 37,
        reason: 'Tranziție expresivă cu armonii stratificate.',
        life_moment_caption: 'Ultimul metrou spre casă, căștile la maxim.',
      },
    ],
    ugc_captions: [
      '15 secunde pentru serile liniștite de oraș.',
      'O voce nouă descoperită pe nevăzute.',
      'Refrenul care rămâne pe repeat până dimineața.',
    ],
  };
}

describe('GeminiAudioAnalysisProvider', () => {
  beforeEach(() => {
    sdkMocks.generateContent.mockReset();
    sdkMocks.filesUpload.mockReset();
    sdkMocks.filesDelete.mockReset();
    sdkMocks.filesDelete.mockResolvedValue(undefined);
  });

  it('uploads buffers > 14 MB via files.upload and always calls files.delete on timeout', async () => {
    sdkMocks.filesUpload.mockResolvedValue({
      name: 'files/temp-timeout-audio',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/temp-timeout-audio',
      mimeType: 'audio/wav',
    });
    sdkMocks.generateContent.mockImplementation(
      () => new Promise(() => undefined),
    );

    const provider = new GeminiAudioAnalysisProvider({
      apiKey: 'test-gemini-key',
      model: 'gemini-2.5-flash',
      timeoutMs: 40,
    });

    await expect(
      provider.analyze({
        audioBuffer: Buffer.alloc(LARGE_AUDIO_BYTES, 1),
        mime: 'audio/wav',
        sha256: VALID_SHA,
        durationS: 60,
      }),
    ).rejects.toThrow(/timed out/i);

    expect(sdkMocks.filesUpload).toHaveBeenCalledTimes(1);
    expect(sdkMocks.filesDelete).toHaveBeenCalledTimes(1);
    expect(sdkMocks.filesDelete).toHaveBeenCalledWith({ name: 'files/temp-timeout-audio' });
  });

  it('always calls files.delete in finally when generateContent throws 503', async () => {
    sdkMocks.filesUpload.mockResolvedValue({
      name: 'files/temp-503-audio',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/temp-503-audio',
      mimeType: 'audio/wav',
    });
    sdkMocks.generateContent.mockRejectedValue(new Error('503 Service Unavailable'));

    const provider = new GeminiAudioAnalysisProvider({
      apiKey: 'test-gemini-key',
      model: 'gemini-2.5-flash',
    });

    await expect(
      provider.analyze({
        audioBuffer: Buffer.alloc(LARGE_AUDIO_BYTES, 2),
        mime: 'audio/wav',
        sha256: VALID_SHA,
        durationS: 45,
      }),
    ).rejects.toThrow(/503/);

    expect(sdkMocks.filesUpload).toHaveBeenCalledTimes(1);
    expect(sdkMocks.filesDelete).toHaveBeenCalledTimes(1);
    expect(sdkMocks.filesDelete).toHaveBeenCalledWith({ name: 'files/temp-503-audio' });
  });

  it('throws a clear error when files.upload returns no uri and still cleans up uploaded file', async () => {
    sdkMocks.filesUpload.mockResolvedValue({
      name: 'files/missing-uri-audio',
      mimeType: 'audio/wav',
    });

    const provider = new GeminiAudioAnalysisProvider({
      apiKey: 'test-gemini-key',
    });

    await expect(
      provider.analyze({
        audioBuffer: Buffer.alloc(LARGE_AUDIO_BYTES, 3),
        mime: 'audio/wav',
        sha256: VALID_SHA,
        durationS: 30,
      }),
    ).rejects.toThrow(/did not return a file URI/i);

    expect(sdkMocks.generateContent).not.toHaveBeenCalled();
    expect(sdkMocks.filesDelete).toHaveBeenCalledTimes(1);
    expect(sdkMocks.filesDelete).toHaveBeenCalledWith({ name: 'files/missing-uri-audio' });
  });

  it('strips markdown ```json fences and parses a schema-valid response', async () => {
    const fixture = validAnalysisFixture();
    sdkMocks.generateContent.mockResolvedValue({
      text: `\`\`\`json\n${JSON.stringify(fixture, null, 2)}\n\`\`\``,
      usageMetadata: {
        promptTokenCount: 2_500,
        candidatesTokenCount: 600,
        thoughtsTokenCount: 200,
        promptTokensDetails: [
          { modality: 'AUDIO', tokenCount: 2_000 },
          { modality: 'TEXT', tokenCount: 500 },
        ],
      },
    });

    const provider = new GeminiAudioAnalysisProvider({
      apiKey: 'test-gemini-key',
      model: 'gemini-2.5-flash',
    });

    const res = await provider.analyze({
      audioBuffer: Buffer.from('small-inline-audio'),
      mime: 'audio/x-wav',
      sha256: VALID_SHA,
      durationS: 60,
    });

    expect(sdkMocks.filesUpload).not.toHaveBeenCalled();
    expect(AnalysisOutputSchema.parse(res.rawJson)).toEqual(fixture);
    expect(res.tokensIn).toBe(2_500);
    expect(res.tokensOut).toBe(600);
    // 2000 audio ($0.002) + 500 text ($0.00015) + 800 out+thoughts ($0.002) = $0.00415
    expect(res.estimatedCostUsd).toBe(0.00415);
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('estimates exact USD across audio input, text input, output, and thinking tokens', () => {
    // 1M audio = $1.00, 1M text = $0.30, 1M output+thinking = $2.50
    const exact = estimateGeminiFlashCostUsd({
      tokensIn: 1_500_000,
      audioTokensIn: 1_000_000, // leaves 500,000 text tokens ($0.15)
      tokensOut: 300_000,
      thoughtsTokensOut: 100_000, // 400,000 billable output ($1.00)
    });
    expect(exact).toBe(2.15);

    const small = estimateGeminiFlashCostUsd({
      tokensIn: 5_000,
      audioTokensIn: 4_000, // $0.004
      tokensOut: 500, // + 300 thinking = 800 * $2.50/1M = $0.002
      thoughtsTokensOut: 300,
    });
    // 4000 audio ($0.004) + 1000 text ($0.0003) + 800 out ($0.002) = $0.0063
    expect(small).toBe(0.0063);

    // Negative / zero inputs clamp safely to 0
    expect(estimateGeminiFlashCostUsd({ tokensIn: -10, tokensOut: -5 })).toBe(0);
  });
});
