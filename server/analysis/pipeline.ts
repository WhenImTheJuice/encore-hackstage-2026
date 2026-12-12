/**
 * AI audio analysis orchestration pipeline.
 *
 * Responsibilities:
 * - Content-addressed SHA-256 cache lookup in `analyses` before any AI call.
 * - Strict 30-second provider timeout wrapper + Zod validation against AnalysisOutputSchema.
 * - Exactly ONE automatic retry on Zod validation failure with a concise error summary.
 * - Transactional persistence of `analyses`, `tracks` hook bounds/status/moderation guard,
 *   and append-only `audit_log` entries for both successes and failures.
 * - Art. 9.5 compliance: never passes artist bio, stage name, or title to AI providers.
 */
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { query, withTransaction } from '@/server/db/client';
import {
  appendAuditLog,
  getAnalysisBySha256,
  getTrackWithArtist,
  type AnalysisRow,
} from '@/server/db/queries';
import { getStorage } from '@/server/storage';
import {
  AnalysisOutputSchema,
  type AnalysisOutput,
  type CandidateHook,
} from '@/shared/contracts';
import { PLATFORM_LIMITS, type ContentFlag } from '@/shared/taxonomy';
import {
  getAudioAnalysisProvider,
  recordGeminiFallback,
  recordGeminiSuccess,
  type AudioAnalysisProvider,
  type AudioAnalysisResult,
} from './provider';
import { MockAudioAnalysisProvider } from './mock-provider';

const SHA256_RE = /^[a-f0-9]{64}$/;
const HIGH_RISK_MODERATION_FLAGS: ReadonlySet<ContentFlag> = new Set([
  'explicit',
  'hate_suspected',
]);
const FORBIDDEN_ACOUSTIC_KEYS = ['bpm', 'key', 'musical_key', 'tonality'] as const;
const MOCK_FALLBACK_MODEL = 'mock-fallback-v1';

export interface AnalyzeAudioBufferInput {
  buffer: Buffer;
  mime: string;
  sha256?: string;
  durationS?: number;
  provider?: AudioAnalysisProvider;
  timeoutMs?: number;
}

export interface AnalyzeAudioBufferResult {
  analysisId: string;
  sha256: string;
  cached: boolean;
  provider: string;
  model: string;
  output: AnalysisOutput;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  latencyMs: number;
  attempts: number;
}

export interface AnalyzeTrackResult {
  analysisId: string;
  cached: boolean;
  status: 'ready' | 'failed';
}

export class AnalysisPipelineError extends Error {
  readonly sha256: string;
  readonly provider: string;
  readonly model: string;
  readonly attempts: number;
  readonly zodSummary: string | null;

  constructor(
    message: string,
    meta: {
      sha256: string;
      provider: string;
      model: string;
      attempts: number;
      zodSummary?: string | null;
    },
  ) {
    super(message);
    this.name = 'AnalysisPipelineError';
    this.sha256 = meta.sha256;
    this.provider = meta.provider;
    this.model = meta.model;
    this.attempts = meta.attempts;
    this.zodSummary = meta.zodSummary ?? null;
  }
}

function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function normalizeSha256(provided: string | undefined, buffer: Buffer): string {
  if (provided) {
    const lower = provided.trim().toLowerCase();
    if (SHA256_RE.test(lower)) {
      return lower;
    }
  }
  return computeSha256(buffer);
}

/**
 * Estimates audio duration in seconds from WAV headers when available,
 * falling back to a safe bitrate estimate bounded to (0, MAX_TRACK_DURATION_SECONDS].
 */
function estimateDurationSeconds(buffer: Buffer, mime: string): number {
  const isWav =
    buffer.length >= 44 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE';

  if (isWav) {
    let byteRate = 0;
    let dataSize = 0;
    let offset = 12;
    while (offset + 8 <= buffer.length) {
      const chunkId = buffer.toString('ascii', offset, offset + 4);
      const chunkSize = buffer.readUInt32LE(offset + 4);
      const chunkPayload = offset + 8;

      if (chunkId === 'fmt ' && chunkPayload + 12 <= buffer.length) {
        byteRate = buffer.readUInt32LE(chunkPayload + 8);
      } else if (chunkId === 'data') {
        dataSize = Math.min(chunkSize, Math.max(0, buffer.length - chunkPayload));
        break;
      }

      const padded = chunkSize + (chunkSize % 2);
      offset = chunkPayload + padded;
    }

    if (byteRate > 0 && dataSize > 0) {
      const secs = dataSize / byteRate;
      return Math.min(
        PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS,
        Math.max(1, Math.round(secs * 100) / 100),
      );
    }
  }

  const normalizedMime = mime.toLowerCase();
  const bytesPerSec = normalizedMime.includes('flac') ? 96_000 : 24_000;
  const approx = buffer.length > 0 ? buffer.length / bytesPerSec : 45;
  return Math.min(
    PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS,
    Math.max(15, Math.round(approx * 100) / 100),
  );
}

function resolveDurationS(provided: number | null | undefined, buffer: Buffer, mime: string): number {
  if (
    typeof provided === 'number' &&
    Number.isFinite(provided) &&
    provided > 0 &&
    provided <= PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS
  ) {
    return provided;
  }
  return estimateDurationSeconds(buffer, mime);
}

function formatZodErrorSummary(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ')
    .slice(0, 600);
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Audio analysis provider timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function toOutputFromRow(row: AnalysisRow): AnalysisOutput {
  return {
    genre: row.genre,
    secondary_genre: row.secondary_genre,
    moods: row.moods,
    language: row.language,
    vocal: row.vocal,
    confidence: row.confidence,
    distinctive: row.distinctive,
    strengths: row.strengths,
    gaps: row.gaps,
    mentorship_notes: row.mentorship_notes,
    content_flags: row.content_flags,
    transcript_excerpt: row.transcript_excerpt,
    candidate_hooks: row.candidate_hooks,
    ugc_captions: row.ugc_captions,
  };
}

function clampCandidateHooks(
  hooks: readonly CandidateHook[],
  durationS: number,
): CandidateHook[] {
  if (!Number.isFinite(durationS) || durationS < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
    return [...hooks];
  }
  const safeDur = Math.round(durationS * 100) / 100;
  return hooks.map((h) => {
    const desiredLen = Math.min(
      PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS,
      Math.max(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS, h.end_s - h.start_s),
    );
    const boundedLen = Math.min(desiredLen, safeDur);
    let endS = Math.min(safeDur, Math.max(boundedLen, h.end_s));
    let startS = Math.max(0, Math.min(h.start_s, endS - boundedLen));
    endS = Math.min(safeDur, Math.max(startS + PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS, endS));
    if (endS > safeDur) {
      endS = safeDur;
      startS = Math.max(0, endS - boundedLen);
    }
    return {
      ...h,
      start_s: Math.round(startS * 100) / 100,
      end_s: Math.round(endS * 100) / 100,
    };
  });
}

function stripForbiddenAcousticKeys(raw: unknown): { sanitized: unknown; strippedKeys: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { sanitized: raw, strippedKeys: [] };
  }
  const record = raw as Record<string, unknown>;
  const strippedKeys: string[] = [];
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if ((FORBIDDEN_ACOUSTIC_KEYS as readonly string[]).includes(k.toLowerCase())) {
      strippedKeys.push(k);
    } else {
      copy[k] = v;
    }
  }
  return { sanitized: copy, strippedKeys };
}

function isTransientProviderError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    /timed out|timeout|fetch failed|econnrefused|econnreset|enotfound|etimedout|network|dns|socket|abort/.test(msg) ||
    /\b(429|500|502|503|504)\b|resource_exhausted|quota|unavailable|overloaded|rate limit/.test(msg)
  );
}

function resolvePrimaryHookBounds(
  candidateHooks: readonly CandidateHook[],
  durationS: number | null | undefined,
): { hookStartS: number; hookEndS: number } {
  const first = candidateHooks[0];
  if (!first) {
    const fallbackEnd =
      durationS && Number.isFinite(durationS) && durationS > 0
        ? Math.min(PLATFORM_LIMITS.HOOK_DURATION_SECONDS, durationS)
        : PLATFORM_LIMITS.HOOK_DURATION_SECONDS;
    return { hookStartS: 0, hookEndS: Math.max(1, fallbackEnd) };
  }

  let startS = Math.max(0, Number(first.start_s) || 0);
  let endS = Math.max(startS + 1, Number(first.end_s) || startS + PLATFORM_LIMITS.HOOK_DURATION_SECONDS);

  if (durationS && Number.isFinite(durationS) && durationS > 1) {
    if (endS > durationS) {
      endS = Math.round(durationS * 100) / 100;
      startS = Math.max(0, Math.round(Math.min(startS, endS - 1) * 100) / 100);
    }
  }

  if (endS <= startS) {
    endS = startS + 1;
  }

  return { hookStartS: startS, hookEndS: endS };
}

function hasHighRiskContentFlags(flags: readonly ContentFlag[]): boolean {
  return flags.some((flag) => HIGH_RISK_MODERATION_FLAGS.has(flag));
}

async function readTrackAudioBuffer(storageKey: string): Promise<Buffer> {
  return getStorage().getObjectBuffer(storageKey);
}

async function persistAnalysisRow(params: {
  sha256: string;
  provider: string;
  model: string;
  output: AnalysisOutput;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  latencyMs: number;
}): Promise<string> {
  const inserted = await query<{ id: string }>(
    `INSERT INTO analyses (
       sha256, provider, model, genre, secondary_genre, moods, language, vocal,
       confidence, distinctive, strengths, gaps, mentorship_notes, content_flags,
       transcript_excerpt, candidate_hooks, ugc_captions,
       tokens_in, tokens_out, estimated_cost_usd, latency_ms
     )
     VALUES (
       $1, $2, $3, $4, $5, $6::jsonb, $7, $8,
       $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb,
       $15, $16::jsonb, $17::jsonb,
       $18, $19, $20, $21
     )
     ON CONFLICT (sha256) DO NOTHING
     RETURNING id`,
    [
      params.sha256,
      params.provider,
      params.model,
      params.output.genre,
      params.output.secondary_genre,
      JSON.stringify(params.output.moods),
      params.output.language,
      params.output.vocal,
      params.output.confidence,
      params.output.distinctive,
      JSON.stringify(params.output.strengths),
      JSON.stringify(params.output.gaps),
      JSON.stringify(params.output.mentorship_notes),
      JSON.stringify(params.output.content_flags),
      params.output.transcript_excerpt,
      JSON.stringify(params.output.candidate_hooks),
      JSON.stringify(params.output.ugc_captions),
      Math.max(0, Math.round(params.tokensIn)),
      Math.max(0, Math.round(params.tokensOut)),
      Math.max(0, Number(params.estimatedCostUsd.toFixed(6))),
      Math.max(0, Math.round(params.latencyMs)),
    ],
  );

  const insertedId = inserted.rows[0]?.id;
  if (insertedId) {
    return insertedId;
  }

  // Another concurrent worker inserted the exact same SHA-256 first.
  const existing = await getAnalysisBySha256(params.sha256);
  if (!existing) {
    throw new Error(`Failed to persist or retrieve analysis for sha256=${params.sha256}`);
  }
  return existing.id;
}

/**
 * Analyzes an audio buffer with SHA-256 cache lookup, strict 30s timeout,
 * Zod validation, and exactly one automatic retry on schema failure.
 */
export async function analyzeAudioBuffer(
  input: AnalyzeAudioBufferInput,
): Promise<AnalyzeAudioBufferResult> {
  const sha256 = normalizeSha256(input.sha256, input.buffer);

  // 1. Content-addressed cache lookup FIRST (zero AI call on hit).
  const cachedRow = await getAnalysisBySha256(sha256);
  if (cachedRow) {
    return {
      analysisId: cachedRow.id,
      sha256,
      cached: true,
      provider: cachedRow.provider,
      model: cachedRow.model,
      output: toOutputFromRow(cachedRow),
      tokensIn: cachedRow.tokens_in,
      tokensOut: cachedRow.tokens_out,
      estimatedCostUsd: cachedRow.estimated_cost_usd,
      latencyMs: cachedRow.latency_ms,
      attempts: 0,
    };
  }

  // 2. Cache miss -> call configured provider with 30s timeout and at most 1 Zod retry.
  const provider = input.provider ?? getAudioAnalysisProvider();
  const allowLiveMockFallback =
    !input.provider &&
    provider.name === 'gemini' &&
    process.env.AI_ALLOW_MOCK_FALLBACK !== 'false';
  const timeoutMs = input.timeoutMs ?? (Number(process.env.AI_TIMEOUT_MS) || PLATFORM_LIMITS.AI_TIMEOUT_MS);
  const durationS = resolveDurationS(input.durationS, input.buffer, input.mime);

  let retryErrorSummary: string | undefined;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let totalCostUsd = 0;
  let totalLatencyMs = 0;

  const runMockFallback = async (reason: string): Promise<AnalyzeAudioBufferResult> => {
    recordGeminiFallback(reason);
    console.warn(
      `[analysis:pipeline] Gemini indisponibil (${reason.slice(0, 200)}); activare fallback automat ${MOCK_FALLBACK_MODEL}.`,
    );
    const fallbackProvider = new MockAudioAnalysisProvider();
    const fallbackRaw = await fallbackProvider.analyze({
      audioBuffer: input.buffer,
      mime: input.mime,
      sha256,
      durationS,
    });
    const fallbackParsed = AnalysisOutputSchema.parse(fallbackRaw.rawJson);
    const clampedOutput: AnalysisOutput = {
      ...fallbackParsed,
      candidate_hooks: clampCandidateHooks(fallbackParsed.candidate_hooks, durationS),
    };
    const analysisId = await persistAnalysisRow({
      sha256,
      provider: 'mock',
      model: MOCK_FALLBACK_MODEL,
      output: clampedOutput,
      tokensIn: fallbackRaw.tokensIn,
      tokensOut: fallbackRaw.tokensOut,
      estimatedCostUsd: 0,
      latencyMs: totalLatencyMs + fallbackRaw.latencyMs,
    });
    return {
      analysisId,
      sha256,
      cached: false,
      provider: 'mock',
      model: MOCK_FALLBACK_MODEL,
      output: clampedOutput,
      tokensIn: fallbackRaw.tokensIn,
      tokensOut: fallbackRaw.tokensOut,
      estimatedCostUsd: 0,
      latencyMs: totalLatencyMs + fallbackRaw.latencyMs,
      attempts: 1,
    };
  };

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let rawResult: AudioAnalysisResult;
    try {
      rawResult = await runWithTimeout(
        provider.analyze({
          audioBuffer: input.buffer,
          mime: input.mime,
          sha256,
          durationS,
          retryErrorSummary,
        }),
        timeoutMs,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (allowLiveMockFallback && isTransientProviderError(err)) {
        return runMockFallback(message);
      }
      throw new AnalysisPipelineError(message, {
        sha256,
        provider: provider.name,
        model: provider.model,
        attempts: attempt,
        zodSummary: retryErrorSummary ?? null,
      });
    }

    totalTokensIn += Math.max(0, rawResult.tokensIn);
    totalTokensOut += Math.max(0, rawResult.tokensOut);
    totalCostUsd += Math.max(0, rawResult.estimatedCostUsd);
    totalLatencyMs += Math.max(0, rawResult.latencyMs);

    let parsed = AnalysisOutputSchema.safeParse(rawResult.rawJson);
    if (!parsed.success && attempt === 2) {
      const { sanitized, strippedKeys } = stripForbiddenAcousticKeys(rawResult.rawJson);
      if (strippedKeys.length > 0) {
        console.warn(
          `[analysis:pipeline] Stripped forbidden acoustic keys on retry (${strippedKeys.join(', ')}) for sha256=${sha256.slice(0, 12)}`,
        );
        parsed = AnalysisOutputSchema.safeParse(sanitized);
      }
    }

    if (parsed.success) {
      if (!input.provider && provider.name === 'gemini') {
        recordGeminiSuccess();
      }
      const clampedOutput: AnalysisOutput = {
        ...parsed.data,
        candidate_hooks: clampCandidateHooks(parsed.data.candidate_hooks, durationS),
      };
      const analysisId = await persistAnalysisRow({
        sha256,
        provider: provider.name,
        model: provider.model,
        output: clampedOutput,
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        estimatedCostUsd: totalCostUsd,
        latencyMs: totalLatencyMs,
      });

      return {
        analysisId,
        sha256,
        cached: false,
        provider: provider.name,
        model: provider.model,
        output: clampedOutput,
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
        latencyMs: totalLatencyMs,
        attempts: attempt,
      };
    }

    retryErrorSummary = formatZodErrorSummary(parsed.error);
    if (attempt === 2) {
      throw new AnalysisPipelineError(
        `AI analysis output failed schema validation after 2 attempts: ${retryErrorSummary}`,
        {
          sha256,
          provider: provider.name,
          model: provider.model,
          attempts: attempt,
          zodSummary: retryErrorSummary,
        },
      );
    }
  }

  throw new AnalysisPipelineError('Unexpected analysis pipeline termination', {
    sha256,
    provider: provider.name,
    model: provider.model,
    attempts: 2,
    zodSummary: retryErrorSummary ?? null,
  });
}

/**
 * Orchestrates full analysis for a persisted track:
 * - Instant SHA-256 cache reuse when available (no storage download, no AI call).
 * - Otherwise downloads audio from storage, runs analyzeAudioBuffer (timeout + 1 Zod retry),
 *   updates track hook bounds & status='ready' (preserving moderation='pending' for flagged content),
 *   and logs every outcome to append-only audit_log.
 */
export async function analyzeTrackById(trackId: string): Promise<AnalyzeTrackResult> {
  const track = await getTrackWithArtist(trackId);
  if (!track) {
    throw new Error(`Track not found: ${trackId}`);
  }

  // Fast path: if track already has sha256 and analyses cache hits, skip storage download & AI completely.
  if (track.sha256) {
    const cachedAnalysis = await getAnalysisBySha256(track.sha256);
    if (cachedAnalysis) {
      const { hookStartS, hookEndS } = resolvePrimaryHookBounds(
        cachedAnalysis.candidate_hooks,
        track.duration_s,
      );
      const forcePendingModeration = hasHighRiskContentFlags(cachedAnalysis.content_flags);

      await withTransaction(async (client) => {
        await query(
          `UPDATE tracks
              SET hook_start_s = $2,
                  hook_end_s = $3,
                  status = 'ready',
                  moderation = CASE
                    WHEN $4::boolean AND moderation <> 'rejected' THEN 'pending'
                    ELSE moderation
                  END
            WHERE id = $1`,
          [trackId, hookStartS, hookEndS, forcePendingModeration],
          client,
        );

        await appendAuditLog(
          {
            actor: 'ai_pipeline',
            action: 'analysis_cache_hit',
            targetType: 'track',
            targetId: trackId,
            details: {
              analysisId: cachedAnalysis.id,
              sha256: track.sha256,
              cached: true,
              provider: cachedAnalysis.provider,
              model: cachedAnalysis.model,
              genre: cachedAnalysis.genre,
              confidence: cachedAnalysis.confidence,
              contentFlags: cachedAnalysis.content_flags,
              hookStartS,
              hookEndS,
            },
          },
          client,
        );
      });

      return {
        analysisId: cachedAnalysis.id,
        cached: true,
        status: 'ready',
      };
    }
  }

  // Transition track to analyzing before calling storage/AI.
  await query(
    `UPDATE tracks SET status = 'analyzing' WHERE id = $1 AND status <> 'ready'`,
    [trackId],
  );

  let resolvedSha256: string | null = track.sha256;

  try {
    const audioBuffer = await readTrackAudioBuffer(track.storage_key);
    resolvedSha256 = normalizeSha256(track.sha256 ?? undefined, audioBuffer);
    const resolvedDuration = resolveDurationS(track.duration_s, audioBuffer, track.mime);

    const analysis = await analyzeAudioBuffer({
      buffer: audioBuffer,
      mime: track.mime,
      sha256: resolvedSha256,
      durationS: resolvedDuration,
    });

    const { hookStartS, hookEndS } = resolvePrimaryHookBounds(
      analysis.output.candidate_hooks,
      resolvedDuration,
    );
    const forcePendingModeration = hasHighRiskContentFlags(analysis.output.content_flags);

    await withTransaction(async (client) => {
      await query(
        `UPDATE tracks
            SET sha256 = COALESCE(sha256, $2),
                duration_s = COALESCE(duration_s, $3),
                hook_start_s = $4,
                hook_end_s = $5,
                status = 'ready',
                moderation = CASE
                  WHEN $6::boolean AND moderation <> 'rejected' THEN 'pending'
                  ELSE moderation
                END
          WHERE id = $1`,
        [
          trackId,
          analysis.sha256,
          resolvedDuration,
          hookStartS,
          hookEndS,
          forcePendingModeration,
        ],
        client,
      );

      await appendAuditLog(
        {
          actor: 'ai_pipeline',
          action: analysis.cached ? 'analysis_cache_hit' : 'analysis_completed',
          targetType: 'track',
          targetId: trackId,
          details: {
            analysisId: analysis.analysisId,
            sha256: analysis.sha256,
            cached: analysis.cached,
            provider: analysis.provider,
            model: analysis.model,
            genre: analysis.output.genre,
            confidence: analysis.output.confidence,
            contentFlags: analysis.output.content_flags,
            tokensIn: analysis.tokensIn,
            tokensOut: analysis.tokensOut,
            estimatedCostUsd: analysis.estimatedCostUsd,
            latencyMs: analysis.latencyMs,
            attempts: analysis.attempts,
            hookStartS,
            hookEndS,
          },
        },
        client,
      );
    });

    return {
      analysisId: analysis.analysisId,
      cached: analysis.cached,
      status: 'ready',
    };
  } catch (err) {
    const isPipelineErr = err instanceof AnalysisPipelineError;
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[analysis:pipeline] analyzeTrackById failed for trackId=${trackId}: ${message.slice(0, 300)}`,
    );

    try {
      await withTransaction(async (client) => {
        await query(
          `UPDATE tracks
              SET sha256 = COALESCE(sha256, $2),
                  status = 'failed'
            WHERE id = $1`,
          [trackId, resolvedSha256],
          client,
        );

        await appendAuditLog(
          {
            actor: 'ai_pipeline',
            action: 'analysis_failed',
            targetType: 'track',
            targetId: trackId,
            details: {
              sha256: isPipelineErr ? err.sha256 : resolvedSha256,
              provider: isPipelineErr ? err.provider : null,
              model: isPipelineErr ? err.model : null,
              attempts: isPipelineErr ? err.attempts : 1,
              zodSummary: isPipelineErr ? err.zodSummary : null,
              error: message.slice(0, 500),
            },
          },
          client,
        );
      });
    } catch (persistErr) {
      const pMsg = persistErr instanceof Error ? persistErr.message : String(persistErr);
      console.error(`[analysis:pipeline] failed to persist failure state for trackId=${trackId}: ${pMsg}`);
    }

    return {
      analysisId: '',
      cached: false,
      status: 'failed',
    };
  }
}
