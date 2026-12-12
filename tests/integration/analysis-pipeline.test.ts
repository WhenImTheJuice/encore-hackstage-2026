/**
 * AI analysis pipeline integration test with an in-memory DB/storage stub and a scripted provider.
 * Runs without PostgreSQL (the sandbox may block TCP 5432); the DB-backed rules live in voting-rules.test.ts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioAnalysisInput, AudioAnalysisProvider, AudioAnalysisResult } from '@/server/analysis/provider';
import type { AnalysisRow, AuditLogEntry, TrackWithArtistRow } from '@/server/db/queries';
import { AnalysisOutputSchema, type AnalysisOutput } from '@/shared/contracts';

/* -------------------------------------------------------------------------- */
/* In-memory fakes (hoisted so vi.mock factories can reference them)          */
/* -------------------------------------------------------------------------- */

const fake = vi.hoisted(() => {
  const state = {
    analyses: new Map<string, Record<string, unknown>>(),
    tracks: new Map<string, Record<string, unknown>>(),
    objects: new Map<string, Buffer>(),
    audit: [] as Array<Record<string, unknown>>,
    sql: [] as string[],
    provider: null as unknown,
  };
  return state;
});

vi.mock('@/server/db/client', () => {
  const query = vi.fn(async (text: string, params: readonly unknown[] = []) => {
    fake.sql.push(text);
    if (/INSERT INTO analyses/i.test(text)) {
      const p = params as unknown[];
      const sha = String(p[0]);
      if (fake.analyses.has(sha)) return { rows: [], rowCount: 0 };
      const id = crypto.randomUUID();
      const parse = (v: unknown) => JSON.parse(String(v)) as unknown;
      fake.analyses.set(sha, {
        id,
        sha256: sha,
        provider: p[1],
        model: p[2],
        genre: p[3],
        secondary_genre: p[4],
        manual_genre_override: null,
        moods: parse(p[5]),
        language: p[6],
        vocal: p[7],
        confidence: p[8],
        distinctive: p[9],
        strengths: parse(p[10]),
        gaps: parse(p[11]),
        mentorship_notes: parse(p[12]),
        content_flags: parse(p[13]),
        transcript_excerpt: p[14],
        candidate_hooks: parse(p[15]),
        ugc_captions: parse(p[16]),
        tokens_in: p[17],
        tokens_out: p[18],
        estimated_cost_usd: p[19],
        latency_ms: p[20],
        created_at: new Date(),
      });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (/UPDATE tracks/i.test(text)) {
      const id = String(params[0]);
      const t = fake.tracks.get(id);
      if (t) {
        if (/status = 'analyzing'/.test(text)) {
          if (t.status !== 'ready') t.status = 'analyzing';
        } else if (/status = 'failed'/.test(text)) {
          t.status = 'failed';
          t.sha256 = t.sha256 ?? params[1];
        } else if (/status = 'ready'/.test(text)) {
          t.status = 'ready';
        }
      }
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  const withTransaction = vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({ query }));
  return { query, withTransaction, getPool: vi.fn(), pingDatabase: vi.fn(), closePool: vi.fn() };
});

vi.mock('@/server/db/queries', () => ({
  isUuid: (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v),
  getAnalysisBySha256: vi.fn(async (sha: string) => fake.analyses.get(sha) ?? null),
  getTrackWithArtist: vi.fn(async (id: string) => fake.tracks.get(id) ?? null),
  appendAuditLog: vi.fn(async (entry: Record<string, unknown>) => {
    fake.audit.push(entry);
    return fake.audit.length;
  }),
}));

vi.mock('@/server/storage', () => ({
  getStorage: () => ({
    driver: 'local',
    getObjectBuffer: async (key: string) => {
      const buf = fake.objects.get(key);
      if (!buf) throw new Error(`missing object ${key}`);
      return buf;
    },
  }),
}));

vi.mock('@/server/analysis/provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/analysis/provider')>();
  return {
    ...actual,
    getAudioAnalysisProvider: () => {
      if (!fake.provider) throw new Error('test provider not configured');
      return fake.provider;
    },
  };
});

// Imported after mocks are registered (vi.mock is hoisted above these).
const { analyzeAudioBuffer, analyzeTrackById, AnalysisPipelineError } = await import('@/server/analysis/pipeline');
const { buildAnalysisSystemPrompt, buildAnalysisUserPrompt } = await import('@/server/analysis/gemini-provider');
const { MockAudioAnalysisProvider } = await import('@/server/analysis/mock-provider');

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const REAL_WAV = readFileSync(path.resolve(process.cwd(), 'seed/generated-audio/01-nocturna-rnb-ro.wav'));
const BIO_MARKER = 'BIO_SECRET_MARKER_born_in_Cluj_contact_me_at_0722';
const STAGE_NAME_MARKER = 'StageNameMarkerXYZ';
const TITLE_MARKER = 'TitleMarkerQWE';

function validOutput(): AnalysisOutput {
  return {
    genre: 'rnb_soul',
    secondary_genre: 'pop',
    moods: ['melancolic', 'relaxat'],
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
      { start_s: 2, end_s: 12, reason: 'Intrarea refrenului', life_moment_caption: 'Seara în care am plecat de acasă.' },
      { start_s: 5, end_s: 15, reason: 'Pre-refren tensionat', life_moment_caption: 'Ploaie pe geam, tren de noapte.' },
    ],
    ugc_captions: ['Pentru nopțile lungi', 'Când orașul doarme', 'Prima zi de vară'],
  };
}

function invalidOutput(): Record<string, unknown> {
  const { mentorship_notes: _drop, ...rest } = validOutput();
  return { ...rest, mentorship_notes: ['Doar o singură recomandare aici.'], genre: 'polka' };
}

class ScriptedProvider implements AudioAnalysisProvider {
  readonly name = 'mock' as const;
  readonly model = 'scripted-test-model';
  readonly calls: AudioAnalysisInput[] = [];
  constructor(private readonly script: unknown[]) {}
  async analyze(input: AudioAnalysisInput): Promise<AudioAnalysisResult> {
    this.calls.push(input);
    const next = this.script[Math.min(this.calls.length - 1, this.script.length - 1)];
    return { rawJson: next, tokensIn: 100, tokensOut: 50, estimatedCostUsd: 0.0001, latencyMs: 5 };
  }
}

function uniqueBuffer(): Buffer {
  return Buffer.concat([REAL_WAV, Buffer.from(randomUUID())]);
}

function sha(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function seedTrack(buf: Buffer, overrides: Partial<TrackWithArtistRow> = {}): string {
  const id = randomUUID();
  const key = `tracks/${id}/${randomUUID()}.wav`;
  fake.objects.set(key, buf);
  const row: TrackWithArtistRow = {
    id,
    artist_id: randomUUID(),
    source_kind: 'demo',
    title: TITLE_MARKER,
    storage_key: key,
    sha256: null,
    mime: 'audio/wav',
    size_bytes: buf.length,
    duration_s: null,
    hook_start_s: 0,
    hook_end_s: 15,
    status: 'uploaded',
    moderation: 'approved',
    rights_declared: true,
    is_seed: false,
    created_at: new Date(),
    artist_stage_name: STAGE_NAME_MARKER,
    artist_bio: BIO_MARKER,
    artist_is_signed: false,
    artist_visible_to_ar: true,
    artist_is_seed: false,
    ...overrides,
  };
  fake.tracks.set(id, row as unknown as Record<string, unknown>);
  return id;
}

function serializeProviderInput(input: AudioAnalysisInput): string {
  const { audioBuffer: _audio, ...rest } = input;
  return JSON.stringify(rest);
}

beforeEach(() => {
  fake.analyses.clear();
  fake.tracks.clear();
  fake.objects.clear();
  fake.audit.length = 0;
  fake.sql.length = 0;
  fake.provider = null;
});

/* -------------------------------------------------------------------------- */
/* (a) SHA-256 cache                                                          */
/* -------------------------------------------------------------------------- */

describe('analysis pipeline - SHA-256 content-addressed cache', () => {
  it('second analysis of identical bytes reuses the cached row with zero provider calls', async () => {
    const buf = uniqueBuffer();
    const provider = new ScriptedProvider([validOutput()]);

    const first = await analyzeAudioBuffer({ buffer: buf, mime: 'audio/wav', provider });
    expect(first.cached).toBe(false);
    expect(first.attempts).toBe(1);
    expect(first.sha256).toBe(sha(buf));
    expect(provider.calls).toHaveLength(1);

    const second = await analyzeAudioBuffer({ buffer: Buffer.from(buf), mime: 'audio/wav', provider });
    expect(second.cached).toBe(true);
    expect(second.attempts).toBe(0);
    expect(second.analysisId).toBe(first.analysisId);
    expect(second.output).toEqual(first.output);
    expect(provider.calls).toHaveLength(1);
    expect(fake.analyses.size).toBe(1);
  });

  it('analyzeTrackById takes the fast path for a known sha256 (no storage read, no provider call)', async () => {
    const buf = uniqueBuffer();
    const warm = new ScriptedProvider([validOutput()]);
    await analyzeAudioBuffer({ buffer: buf, mime: 'audio/wav', provider: warm });

    const provider = new ScriptedProvider([validOutput()]);
    fake.provider = provider;
    const trackId = seedTrack(buf, { sha256: sha(buf) });
    fake.objects.clear(); // a storage read would now throw

    const res = await analyzeTrackById(trackId);
    expect(res).toMatchObject({ cached: true, status: 'ready' });
    expect(provider.calls).toHaveLength(0);
    expect(fake.tracks.get(trackId)?.status).toBe('ready');
    expect(fake.audit.at(-1)).toMatchObject({ action: 'analysis_cache_hit', targetId: trackId });
  });

  it('different bytes miss the cache', async () => {
    const provider = new ScriptedProvider([validOutput()]);
    await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider });
    await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider });
    expect(provider.calls).toHaveLength(2);
  });
});

/* -------------------------------------------------------------------------- */
/* (b) one retry with the Zod summary, (c) second failure => failed            */
/* -------------------------------------------------------------------------- */

describe('analysis pipeline - Zod validation retry', () => {
  it('invalid first response triggers exactly one retry carrying the Zod error summary', async () => {
    const provider = new ScriptedProvider([invalidOutput(), validOutput()]);
    const res = await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider });

    expect(provider.calls).toHaveLength(2);
    expect(res.attempts).toBe(2);
    expect(res.cached).toBe(false);
    expect(provider.calls[0]?.retryErrorSummary).toBeUndefined();
    const summary = provider.calls[1]?.retryErrorSummary ?? '';
    expect(summary).toContain('mentorship_notes');
    expect(summary).toContain('genre');
    expect(summary.length).toBeLessThanOrEqual(600);
    // tokens/cost of both attempts are accounted
    expect(res.tokensIn).toBe(200);
    expect(res.tokensOut).toBe(100);
  });

  it('the retry summary is injected into the Gemini user prompt', () => {
    const prompt = buildAnalysisUserPrompt(42, 'mentorship_notes: Array must contain exactly 3 element(s)');
    expect(prompt).toContain('RETRY UNIC');
    expect(prompt).toContain('mentorship_notes: Array must contain exactly 3 element(s)');
    expect(buildAnalysisUserPrompt(42)).not.toContain('RETRY');
  });

  it('two invalid responses throw AnalysisPipelineError after exactly 2 provider calls and persist nothing', async () => {
    const provider = new ScriptedProvider([invalidOutput(), invalidOutput(), validOutput()]);
    const err = await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnalysisPipelineError);
    const pe = err as InstanceType<typeof AnalysisPipelineError>;
    expect(pe.attempts).toBe(2);
    expect(pe.zodSummary).toContain('mentorship_notes');
    expect(provider.calls).toHaveLength(2);
    expect(fake.analyses.size).toBe(0);
  });

  it("analyzeTrackById marks the track status='failed' and audits the failure after the second invalid response", async () => {
    const provider = new ScriptedProvider([invalidOutput(), invalidOutput()]);
    fake.provider = provider;
    const trackId = seedTrack(uniqueBuffer());

    const res = await analyzeTrackById(trackId);
    expect(res.status).toBe('failed');
    expect(res.analysisId).toBe('');
    expect(provider.calls).toHaveLength(2);
    expect(fake.tracks.get(trackId)?.status).toBe('failed');
    const failure = fake.audit.find((e) => e.action === 'analysis_failed') as AuditLogEntry | undefined;
    expect(failure).toBeDefined();
    expect(failure?.details).toMatchObject({ attempts: 2 });
    expect(String(failure?.details?.zodSummary)).toContain('mentorship_notes');
  });

  it('provider timeout surfaces as a pipeline error without a retry', async () => {
    const slow: AudioAnalysisProvider = {
      name: 'mock',
      model: 'slow',
      analyze: vi.fn(() => new Promise<AudioAnalysisResult>(() => undefined)),
    };
    const err = await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider: slow, timeoutMs: 30 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AnalysisPipelineError);
    expect((err as Error).message).toMatch(/timed out/);
    expect(slow.analyze).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* (d) art. 9.5 privacy + no BPM/key                                           */
/* -------------------------------------------------------------------------- */

describe('analysis pipeline - privacy (art. 9.5) and no BPM / key', () => {
  it('never forwards artist bio, stage name or title to the provider', async () => {
    const provider = new ScriptedProvider([invalidOutput(), validOutput()]);
    fake.provider = provider;
    const trackId = seedTrack(uniqueBuffer());

    const res = await analyzeTrackById(trackId);
    expect(res.status).toBe('ready');
    expect(provider.calls.length).toBeGreaterThan(0);

    for (const call of provider.calls) {
      expect(Object.keys(call).sort()).toEqual(['audioBuffer', 'durationS', 'mime', 'retryErrorSummary', 'sha256'].sort());
      const serialized = serializeProviderInput(call);
      expect(serialized).not.toContain(BIO_MARKER);
      expect(serialized).not.toContain(STAGE_NAME_MARKER);
      expect(serialized).not.toContain(TITLE_MARKER);
      expect(call.audioBuffer.includes(Buffer.from(BIO_MARKER))).toBe(false);
    }
  });

  it('system and user prompts never ask for BPM, tempo or musical key', () => {
    const forbidden = /\bbpm\b|tempo|tonalit|musical key|\bcheie\b|gam[aă] muzical|beats per minute/i;
    expect(buildAnalysisSystemPrompt()).not.toMatch(forbidden);
    expect(buildAnalysisUserPrompt(180)).not.toMatch(forbidden);
    expect(buildAnalysisUserPrompt(180, 'genre: Invalid enum value')).not.toMatch(forbidden);
  });

  it('prompts never embed artist identity fields', () => {
    const all = `${buildAnalysisSystemPrompt()}\n${buildAnalysisUserPrompt(60)}`;
    expect(all).not.toContain(BIO_MARKER);
    expect(all).not.toMatch(/stage_?name|artistName|\bbio\b/i);
  });

  it('a provider that returns bpm/key never gets them persisted', async () => {
    const provider = new ScriptedProvider([{ ...validOutput(), bpm: 140, key: 'C# minor' }]);
    const res = await analyzeAudioBuffer({ buffer: uniqueBuffer(), mime: 'audio/wav', provider });
    expect(res.output).not.toHaveProperty('bpm');
    expect(res.output).not.toHaveProperty('key');
    const stored = fake.analyses.get(res.sha256) as AnalysisRow | undefined;
    expect(stored).toBeDefined();
    expect(stored).not.toHaveProperty('bpm');
    const insertSql = fake.sql.find((s) => /INSERT INTO analyses/i.test(s)) ?? '';
    expect(insertSql).not.toMatch(/bpm|musical_key|tonality/i);
  });
});

describe('MockAudioAnalysisProvider contract', () => {
  it('produces schema-valid output for the real seed WAV (exactly 3 mentorship notes)', async () => {
    const provider = new MockAudioAnalysisProvider();
    const raw = await provider.analyze({ audioBuffer: REAL_WAV, mime: 'audio/wav', sha256: sha(REAL_WAV), durationS: 30 });
    const parsed = AnalysisOutputSchema.safeParse(raw.rawJson);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.mentorship_notes).toHaveLength(3);
  });
});
