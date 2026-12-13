/**
 * Non-destructive Artist Live Audio Section Editor service.
 *
 * Responsibilities:
 * - Pure timestamp and track-timing remapping (`remapTime`, `remapTrackTiming`) across
 *   `cut`, `replace_range`, and `replace_all` operations.
 * - Signed replacement clip / new master uploads under `tracks/{trackId}/edits/src-{uuid}.{ext}`.
 * - Synchronous FFmpeg preview rendering via `requestAudioEdit` with strict magic-byte and
 *   duration validation, storing immutable preview objects under `tracks/{trackId}/edits/res-{editId}.mp3`.
 * - Atomic transactional publishing (`SELECT ... FOR UPDATE` + optimistic version check -> 409)
 *   that snapshots the original master on first edit, preserves the `tracks.sha256 = analyses.sha256`
 *   JOIN via analysis cloning (`provider = 'edit-copy'`) and re-analysis on `replace_range`/`replace_all`,
 *   flags `replace_all` for moderation review, logs `audit_log`, and invalidates the break-poll cache.
 * - Instant zero-FFmpeg revert back to original (`toEditId = null`) or any prior live/superseded edit.
 */
import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { analyzeTrackById } from '@/server/analysis/pipeline';
import { query, withTransaction, type Queryable } from '@/server/db/client';
import { appendAuditLog, getAnalysisBySha256, isUuid, type AnalysisRow } from '@/server/db/queries';
import { HttpError } from '@/server/encore/http';
import { logServerError } from '@/server/security/api-response';
import { formatForMime, verifyAudioBuffer, type DetectedAudioFormat } from '@/server/security/magic-bytes';
import { contentTypeForKey, getStorage, isStorageNotFoundError, isValidStorageKey } from '@/server/storage';
import { requestAudioEdit } from '@/server/ugc/client';
import { invalidateBreakPollCache } from '@/server/voting/break-polls';
import {
  CreateAudioEditResponseSchema,
  PublishAudioEditResponseSchema,
  ReplacementUploadInitResponseSchema,
  type AudioEditItem,
  type CandidateHook,
  type CreateAudioEditRequest,
  type CreateAudioEditResponse,
  type PublishAudioEditResponse,
  type ReplacementUploadInitRequest,
  type ReplacementUploadInitResponse,
} from '@/shared/contracts';
import { PLATFORM_LIMITS, type AudioEditOp, type AudioEditStatus, type ModerationStatus } from '@/shared/taxonomy';

export type EditableAudioOp = 'cut' | 'replace_range' | 'replace_all';

const DEFAULT_FADE_MS = 120;
const MIN_SELECTION_SPAN_S = 0.2;
const SHORT_TRACK_THRESHOLD_S = 16;
const SHORT_TRACK_MIN_REMAINING_S = 5;
const CROSSFADE_FLOOR_TOLERANCE_S = 0.5;
const MAX_REPLACEMENT_RANGE_DURATION_S = 60;
const MIN_REPLACE_ALL_DURATION_S = 5;
const ALLOWED_EXTS: readonly DetectedAudioFormat[] = ['mp3', 'wav', 'flac'];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function editPrefix(trackId: string): string {
  return `tracks/${trackId}/edits/`;
}

function replacementUploadKey(trackId: string, uploadId: string, ext: DetectedAudioFormat): string {
  return `${editPrefix(trackId)}src-${uploadId}.${ext}`;
}

function editResultKey(trackId: string, editId: string): string {
  return `${editPrefix(trackId)}res-${editId}.mp3`;
}

function inferSourceExt(mime: string, storageKey: string): DetectedAudioFormat {
  const fromMime = formatForMime(mime);
  if (fromMime) return fromMime;
  const rawExt = storageKey.split('.').pop()?.toLowerCase();
  if (rawExt === 'wav' || rawExt === 'flac' || rawExt === 'mp3') return rawExt;
  return 'mp3';
}

function allowedMimeForKey(storageKey: string, fallbackMime: string): string {
  const ct = contentTypeForKey(storageKey);
  if (ct === 'audio/mpeg' || ct === 'audio/wav' || ct === 'audio/flac') return ct;
  return fallbackMime || 'audio/mpeg';
}

/* -------------------------------------------------------------------------- */
/* Pure timestamp & track-timing remapping                                    */
/* -------------------------------------------------------------------------- */

/**
 * Maps a single timestamp `t` (in seconds) across an audio section edit `[a, b]`.
 *
 * - `cut`: removes `[a, b]` with crossfade `fadeS` (0 overlap when `a === 0`).
 * - `replace_range`: replaces `[a, b]` with a clip of duration `repDurationS`, applying
 *   crossfade on each active join (`a > 0` left join and right join before `b`).
 * - `replace_all`: returns `max(0, t)` (track-level clamping / trim reset happens in `remapTrackTiming`).
 */
export function remapTime(
  t: number,
  op: EditableAudioOp,
  a: number,
  b: number,
  fadeS: number,
  repDurationS?: number,
): number {
  const safeT = Number.isFinite(t) ? t : 0;
  if (op === 'replace_all') {
    return round3(Math.max(0, safeT));
  }

  const start = Math.max(0, Number.isFinite(a) ? a : 0);
  const end = Math.max(start, Number.isFinite(b) ? b : start);
  const f = Math.max(0, Number.isFinite(fadeS) ? fadeS : 0);

  if (safeT < start) {
    return round3(Math.max(0, safeT));
  }
  if (safeT < end) {
    return round3(Math.max(0, start));
  }

  if (op === 'cut') {
    const effFade = start > 0 ? Math.min(f, start) : 0;
    return round3(Math.max(0, safeT - (end - start) - effFade));
  }

  const r = Math.max(0, typeof repDurationS === 'number' && Number.isFinite(repDurationS) ? repDurationS : 0);
  const fadeLeft = start > 0 ? Math.min(f, start, r / 2) : 0;
  const fadeRight = Math.min(f, r / 2);
  return round3(Math.max(0, safeT - (end - start) + r - fadeLeft - fadeRight));
}

export interface RemapTrackTimingInput {
  hookStartS: number;
  hookEndS: number;
  trimStartS: number | null;
  trimEndS: number | null;
  candidateHooks?: readonly CandidateHook[];
  op: EditableAudioOp;
  startS?: number;
  endS?: number;
  fadeS: number;
  repDurationS?: number;
  newDurationS: number;
}

export interface RemapTrackTimingResult {
  hookStartS: number;
  hookEndS: number;
  trimStartS: number | null;
  trimEndS: number | null;
  candidateHooks: CandidateHook[];
  joinAtS: number;
}

function clampCandidateHooksToDuration(
  hooks: readonly CandidateHook[],
  op: EditableAudioOp | 'revert',
  a: number,
  b: number,
  fadeS: number,
  repDurationS: number | undefined,
  newDurationS: number,
): CandidateHook[] {
  const safeDur = Math.max(0.1, round2(newDurationS));
  return hooks.map((hook) => {
    const rawLen = hook.end_s - hook.start_s;
    const desiredLen = Math.min(
      PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS,
      Math.max(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS, Number.isFinite(rawLen) ? rawLen : PLATFORM_LIMITS.HOOK_DURATION_SECONDS),
    );
    const boundedLen = Math.min(desiredLen, safeDur);

    let mappedStart: number;
    if (op === 'replace_all' || op === 'revert') {
      mappedStart =
        hook.start_s >= 0 && hook.start_s + boundedLen <= safeDur + 0.001
          ? hook.start_s
          : Math.max(0, Math.min(hook.start_s, safeDur - boundedLen));
    } else {
      mappedStart = remapTime(hook.start_s, op, a, b, fadeS, repDurationS);
    }

    let startS = round2(Math.max(0, Math.min(mappedStart, Math.max(0, safeDur - boundedLen))));
    let endS = round2(Math.min(safeDur, startS + boundedLen));

    if (safeDur >= PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS && endS - startS < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
      endS = round2(Math.min(safeDur, Math.max(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS, endS)));
      startS = round2(Math.max(0, endS - PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS));
    }
    if (endS <= startS) {
      startS = 0;
      endS = safeDur;
    }

    return {
      ...hook,
      start_s: startS,
      end_s: endS,
    };
  });
}

/**
 * Remaps hook bounds, trim bounds, and analysis `candidate_hooks` to stay valid within
 * `newDurationS`, preserving a 15 s hook span whenever `newDurationS >= 15`.
 */
export function remapTrackTiming(input: RemapTrackTimingInput): RemapTrackTimingResult {
  const newDur = Math.max(0.1, round2(input.newDurationS));
  const hookSpan = Math.min(PLATFORM_LIMITS.HOOK_DURATION_SECONDS, newDur);
  const a = Math.max(0, input.startS ?? 0);
  const b = Math.max(a, input.endS ?? a);
  const fadeS = Math.max(0, Number.isFinite(input.fadeS) ? input.fadeS : 0);

  const candidateHooks = clampCandidateHooksToDuration(
    input.candidateHooks ?? [],
    input.op,
    a,
    b,
    fadeS,
    input.repDurationS,
    newDur,
  );

  if (input.op === 'replace_all') {
    const fitsExisting =
      Number.isFinite(input.hookStartS) &&
      input.hookStartS >= 0 &&
      input.hookStartS + hookSpan <= newDur + 0.001;
    const hookStartS = fitsExisting
      ? round2(Math.min(input.hookStartS, Math.max(0, newDur - hookSpan)))
      : 0;
    const hookEndS = round2(Math.min(newDur, hookStartS + hookSpan));
    return {
      hookStartS,
      hookEndS: hookEndS > hookStartS ? hookEndS : newDur,
      trimStartS: null,
      trimEndS: null,
      candidateHooks,
      joinAtS: 0,
    };
  }

  let trimStartS: number | null =
    input.trimStartS !== null && Number.isFinite(input.trimStartS)
      ? round2(Math.min(newDur, Math.max(0, remapTime(input.trimStartS, input.op, a, b, fadeS, input.repDurationS))))
      : null;
  let trimEndS: number | null =
    input.trimEndS !== null && Number.isFinite(input.trimEndS)
      ? round2(Math.min(newDur, Math.max(0, remapTime(input.trimEndS, input.op, a, b, fadeS, input.repDurationS))))
      : null;

  if (trimStartS !== null && trimStartS <= 0.05) trimStartS = null;
  if (trimEndS !== null && trimEndS >= newDur - 0.05) trimEndS = null;
  if (trimStartS !== null && trimEndS !== null && trimEndS <= trimStartS) {
    trimStartS = null;
    trimEndS = null;
  }

  let effStart = trimStartS ?? 0;
  let effEnd = trimEndS ?? newDur;
  if (effEnd - effStart < hookSpan) {
    trimEndS = null;
    effEnd = newDur;
  }
  if (effEnd - effStart < hookSpan) {
    trimStartS = null;
    effStart = 0;
  }

  const rawHookStart = remapTime(input.hookStartS, input.op, a, b, fadeS, input.repDurationS);
  const maxHookStart = Math.max(effStart, effEnd - hookSpan);
  let hookStartS = round2(Math.max(effStart, Math.min(rawHookStart, maxHookStart)));
  let hookEndS = round2(Math.min(effEnd, hookStartS + hookSpan));

  if (newDur >= hookSpan && hookEndS - hookStartS < hookSpan - 0.01) {
    hookStartS = round2(Math.max(effStart, effEnd - hookSpan));
    hookEndS = round2(Math.min(newDur, hookStartS + hookSpan));
  }
  if (hookEndS <= hookStartS) {
    hookStartS = 0;
    hookEndS = newDur;
  }

  return {
    hookStartS,
    hookEndS,
    trimStartS,
    trimEndS,
    candidateHooks,
    joinAtS: round2(Math.max(0, Math.min(a, newDur))),
  };
}

/* -------------------------------------------------------------------------- */
/* DB row types & helpers                                                     */
/* -------------------------------------------------------------------------- */

interface TrackAudioRow extends QueryResultRow {
  id: string;
  artist_id: string;
  storage_key: string;
  sha256: string | null;
  mime: string;
  size_bytes: number;
  duration_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  trim_start_s: number | null;
  trim_end_s: number | null;
  status: string;
  moderation: ModerationStatus;
  audio_version: number;
  original_storage_key: string | null;
  original_sha256: string | null;
  original_duration_s: number | null;
  created_at: Date | string;
}

interface TrackAudioEditRow extends QueryResultRow {
  id: string;
  track_id: string;
  base_version: number;
  version: number | null;
  op: AudioEditOp;
  start_s: number | null;
  end_s: number | null;
  fade_ms: number;
  replacement_key: string | null;
  revert_to_edit_id: string | null;
  result_key: string | null;
  result_sha256: string | null;
  result_duration_s: number | null;
  result_size_bytes: number | null;
  prev_storage_key: string | null;
  prev_sha256: string | null;
  prev_duration_s: number | null;
  prev_hook_start_s: number | null;
  prev_trim_start_s: number | null;
  prev_trim_end_s: number | null;
  status: AudioEditStatus;
  error: string | null;
  render_ms: number | null;
  created_at: Date | string;
  published_at: Date | string | null;
}

async function cloneAnalysisRow(
  source: AnalysisRow,
  targetSha256: string,
  remappedCandidateHooks: readonly CandidateHook[],
  client?: Queryable,
): Promise<boolean> {
  const inserted = await query<{ id: string }>(
    `INSERT INTO analyses (
       sha256, provider, model, genre, secondary_genre, manual_genre_override, moods,
       language, vocal, confidence, distinctive, strengths, gaps, mentorship_notes,
       content_flags, transcript_excerpt, candidate_hooks, ugc_captions,
       tokens_in, tokens_out, estimated_cost_usd, latency_ms
     )
     VALUES (
       $1, 'edit-copy', $2, $3, $4, $5, $6::jsonb,
       $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb,
       $14::jsonb, $15, $16::jsonb, $17::jsonb,
       0, 0, 0, 0
     )
     ON CONFLICT (sha256) DO NOTHING
     RETURNING id`,
    [
      targetSha256,
      source.model,
      source.genre,
      source.secondary_genre,
      source.manual_genre_override,
      JSON.stringify(source.moods),
      source.language,
      source.vocal,
      source.confidence,
      source.distinctive,
      JSON.stringify(source.strengths),
      JSON.stringify(source.gaps),
      JSON.stringify(source.mentorship_notes),
      JSON.stringify(source.content_flags),
      source.transcript_excerpt,
      JSON.stringify(remappedCandidateHooks),
      JSON.stringify(source.ugc_captions),
    ],
    client,
  );
  return inserted.rows.length > 0;
}

async function resolveReplacementKey(
  trackId: string,
  input: Pick<CreateAudioEditRequest, 'uploadId' | 'replacementKey'>,
): Promise<string> {
  const prefix = editPrefix(trackId);
  if (input.replacementKey) {
    if (!isValidStorageKey(input.replacementKey) || !input.replacementKey.startsWith(prefix)) {
      throw new HttpError(400, 'Cheia fișierului de înlocuire este invalidă pentru această piesă.');
    }
    return input.replacementKey;
  }

  if (input.uploadId) {
    const storage = getStorage();
    for (const ext of ALLOWED_EXTS) {
      const candidate = replacementUploadKey(trackId, input.uploadId, ext);
      if (await storage.objectExists(candidate)) {
        return candidate;
      }
    }
    throw new HttpError(404, 'Fișierul de înlocuire nu a fost găsit. Încarcă-l din nou.');
  }

  throw new HttpError(400, 'Lipsește fișierul audio de înlocuire.');
}

function clampRevertedTiming(
  targetDurationS: number,
  preferredHookStartS: number,
  preferredTrimStartS: number | null,
  preferredTrimEndS: number | null,
): { hookStartS: number; hookEndS: number; trimStartS: number | null; trimEndS: number | null } {
  const dur = Math.max(0.1, round2(targetDurationS));
  const hookSpan = Math.min(PLATFORM_LIMITS.HOOK_DURATION_SECONDS, dur);

  let trimStartS =
    preferredTrimStartS !== null && Number.isFinite(preferredTrimStartS) && preferredTrimStartS > 0.05 && preferredTrimStartS < dur
      ? round2(preferredTrimStartS)
      : null;
  let trimEndS =
    preferredTrimEndS !== null && Number.isFinite(preferredTrimEndS) && preferredTrimEndS > 0 && preferredTrimEndS < dur - 0.05
      ? round2(preferredTrimEndS)
      : null;

  if (trimStartS !== null && trimEndS !== null && trimEndS <= trimStartS) {
    trimStartS = null;
    trimEndS = null;
  }

  let effStart = trimStartS ?? 0;
  let effEnd = trimEndS ?? dur;
  if (effEnd - effStart < hookSpan) {
    trimEndS = null;
    effEnd = dur;
  }
  if (effEnd - effStart < hookSpan) {
    trimStartS = null;
    effStart = 0;
  }

  const rawHook = Number.isFinite(preferredHookStartS) ? preferredHookStartS : 0;
  const hookStartS = round2(Math.max(effStart, Math.min(rawHook, Math.max(effStart, effEnd - hookSpan))));
  const hookEndS = round2(Math.min(dur, hookStartS + hookSpan));
  return {
    hookStartS,
    hookEndS: hookEndS > hookStartS ? hookEndS : dur,
    trimStartS,
    trimEndS,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. Signed replacement upload                                               */
/* -------------------------------------------------------------------------- */

export async function createReplacementUpload(
  trackId: string,
  input: ReplacementUploadInitRequest,
): Promise<ReplacementUploadInitResponse> {
  if (!isUuid(trackId)) throw new HttpError(404, 'Piesa nu a fost găsită.');

  const ext = formatForMime(input.mime);
  if (!ext) {
    throw new HttpError(415, 'Acceptăm doar fișiere MP3, WAV sau FLAC.');
  }
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > PLATFORM_LIMITS.MAX_UPLOAD_BYTES) {
    throw new HttpError(413, 'Fișierul depășește limita de 25 MB.');
  }

  const trackRes = await query<{ id: string }>('SELECT id FROM tracks WHERE id = $1', [trackId]);
  if (!trackRes.rows[0]) {
    throw new HttpError(404, 'Piesa nu a fost găsită.');
  }

  const uploadId = randomUUID();
  const storageKey = replacementUploadKey(trackId, uploadId, ext);
  const ttlSeconds = PLATFORM_LIMITS.SIGNED_URL_TTL_SECONDS;
  const uploadUrl = await getStorage().getSignedPutUrl(storageKey, input.mime, ttlSeconds);

  return ReplacementUploadInitResponseSchema.parse({
    uploadId,
    storageKey,
    uploadUrl,
    method: 'PUT',
    headers: { 'Content-Type': input.mime },
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  });
}

/* -------------------------------------------------------------------------- */
/* 2. Preview rendering                                                       */
/* -------------------------------------------------------------------------- */

export async function createAudioEditPreview(
  trackId: string,
  input: CreateAudioEditRequest,
): Promise<CreateAudioEditResponse> {
  if (!isUuid(trackId)) throw new HttpError(404, 'Piesa nu a fost găsită.');

  const trackRes = await query<TrackAudioRow>(
    `SELECT id, artist_id, storage_key, sha256, mime, size_bytes, duration_s,
            hook_start_s, hook_end_s, trim_start_s, trim_end_s, status, moderation,
            audio_version, original_storage_key, original_sha256, original_duration_s, created_at
       FROM tracks
      WHERE id = $1`,
    [trackId],
  );
  const track = trackRes.rows[0];
  if (!track) throw new HttpError(404, 'Piesa nu a fost găsită.');
  if (track.status !== 'ready') {
    throw new HttpError(409, 'Piesa trebuie să fie procesată înainte de editare.');
  }

  const durationS = track.duration_s === null ? Number(track.hook_end_s) : Number(track.duration_s);
  if (!Number.isFinite(durationS) || durationS <= 0) {
    throw new HttpError(400, 'Durata piesei este invalidă.');
  }

  const op = input.op;
  const fadeMs = input.fadeMs ?? DEFAULT_FADE_MS;
  const fadeS = fadeMs / 1000;
  const minRemainingLabelS =
    durationS >= SHORT_TRACK_THRESHOLD_S
      ? PLATFORM_LIMITS.HOOK_DURATION_SECONDS
      : SHORT_TRACK_MIN_REMAINING_S;
  const minRemainingFloorS =
    durationS >= SHORT_TRACK_THRESHOLD_S
      ? PLATFORM_LIMITS.HOOK_DURATION_SECONDS - CROSSFADE_FLOOR_TOLERANCE_S
      : SHORT_TRACK_MIN_REMAINING_S;

  let startS: number | undefined;
  let endS: number | undefined;

  if (op === 'cut' || op === 'replace_range') {
    if (
      typeof input.startS !== 'number' ||
      typeof input.endS !== 'number' ||
      !Number.isFinite(input.startS) ||
      !Number.isFinite(input.endS)
    ) {
      throw new HttpError(400, 'Selectează începutul și finalul bucății.');
    }
    startS = input.startS;
    endS = input.endS;

    if (startS < 0 || endS <= startS || endS > durationS) {
      throw new HttpError(400, 'Intervalul selectat depășește durata piesei.');
    }
    if (endS - startS < MIN_SELECTION_SPAN_S) {
      throw new HttpError(400, 'Selectează cel puțin 0,2 secunde.');
    }
  }

  if (op === 'cut') {
    const a = startS!;
    const b = endS!;
    const effFade = a > 0 && b < durationS ? Math.min(fadeS, a, durationS - b, 0.5) : 0;
    const expectedRemaining = durationS - (b - a) - effFade;
    if (expectedRemaining < minRemainingFloorS) {
      throw new HttpError(
        400,
        `Piesa rezultată trebuie să aibă cel puțin ${minRemainingLabelS} secunde.`,
      );
    }
  }

  const storage = getStorage();
  let replacementKey: string | null = null;
  let replacementBuf: Buffer | undefined;
  let replacementExt: DetectedAudioFormat | undefined;
  let repDurationS: number | undefined;

  if (op === 'replace_range' || op === 'replace_all') {
    replacementKey = await resolveReplacementKey(trackId, input);
    try {
      replacementBuf = await storage.getObjectBuffer(replacementKey);
    } catch (err) {
      if (isStorageNotFoundError(err)) {
        throw new HttpError(404, 'Fișierul de înlocuire nu a fost găsit. Încarcă-l din nou.');
      }
      throw err;
    }

    const verified = await verifyAudioBuffer(replacementBuf);
    if (!verified.valid || !verified.detectedFormat || !verified.durationS) {
      throw new HttpError(415, verified.reason ?? 'Fișierul audio de înlocuire nu este valid.');
    }

    replacementExt = verified.detectedFormat;
    repDurationS = verified.durationS;

    if (op === 'replace_range') {
      if (repDurationS <= 0 || repDurationS > MAX_REPLACEMENT_RANGE_DURATION_S) {
        throw new HttpError(400, 'Clipul de înlocuire poate avea maxim 60 de secunde.');
      }
      const a = startS!;
      const b = endS!;
      const fadeLeft = a > 0 ? Math.min(fadeS, a, repDurationS / 2) : 0;
      const fadeRight = b < durationS ? Math.min(fadeS, durationS - b, repDurationS / 2) : 0;
      const expectedDuration = durationS - (b - a) + repDurationS - fadeLeft - fadeRight;
      if (expectedDuration > PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS) {
        throw new HttpError(400, 'Piesa rezultată depășește durata maximă de 10 minute.');
      }
      if (expectedDuration < minRemainingFloorS) {
        throw new HttpError(
          400,
          `Piesa rezultată trebuie să aibă cel puțin ${minRemainingLabelS} secunde.`,
        );
      }
    } else {
      if (repDurationS < MIN_REPLACE_ALL_DURATION_S || repDurationS > PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS) {
        throw new HttpError(400, 'Piesa nouă trebuie să aibă între 5 și 600 de secunde.');
      }
    }
  }

  let sourceBuf: Buffer;
  try {
    sourceBuf = await storage.getObjectBuffer(track.storage_key);
  } catch (err) {
    if (isStorageNotFoundError(err)) {
      throw new HttpError(404, 'Fișierul audio al piesei lipsește din stocare.');
    }
    throw err;
  }

  const sourceExt = inferSourceExt(track.mime, track.storage_key);
  const rendered = await requestAudioEdit({
    sourceBuf,
    sourceExt,
    ...(replacementBuf && replacementExt ? { replacementBuf, replacementExt } : {}),
    op,
    ...(op !== 'replace_all' ? { startS, endS } : {}),
    durationS,
    fadeS,
  });

  if (rendered.sizeBytes > PLATFORM_LIMITS.MAX_UPLOAD_BYTES) {
    throw new HttpError(413, 'Fișierul rezultat depășește limita de 25 MB.');
  }
  if (rendered.durationS <= 0 || rendered.durationS > PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS) {
    throw new HttpError(400, 'Durata fișierului rezultat este în afara limitelor admise.');
  }

  const editId = randomUUID();
  const resultKey = editResultKey(trackId, editId);
  await storage.putObjectBuffer(resultKey, rendered.buffer, 'audio/mpeg');

  const stalePreviewKeys: string[] = [];
  try {
    await withTransaction(async (client) => {
      // Lock the track row so concurrent preview creations cannot collide on track_audio_edits_one_preview.
      const locked = await query<{ audio_version: number }>(
        'SELECT audio_version FROM tracks WHERE id = $1 FOR UPDATE',
        [trackId],
        client,
      );
      if (!locked.rows[0]) {
        throw new HttpError(404, 'Piesa nu a fost găsită.');
      }

      const prevPreviews = await query<{ id: string; result_key: string | null }>(
        `UPDATE track_audio_edits
            SET status = 'discarded'
          WHERE track_id = $1 AND status = 'preview'
          RETURNING id, result_key`,
        [trackId],
        client,
      );
      for (const row of prevPreviews.rows) {
        if (row.result_key) stalePreviewKeys.push(row.result_key);
      }

      await query(
        `INSERT INTO track_audio_edits (
           id, track_id, base_version, op, start_s, end_s, fade_ms,
           replacement_key, result_key, result_sha256, result_duration_s,
           result_size_bytes, status, render_ms
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'preview', $13)`,
        [
          editId,
          trackId,
          track.audio_version,
          op,
          op === 'replace_all' ? null : startS!,
          op === 'replace_all' ? null : endS!,
          fadeMs,
          replacementKey,
          resultKey,
          rendered.sha256,
          rendered.durationS,
          rendered.sizeBytes,
          rendered.renderMs,
        ],
        client,
      );
    });
  } catch (err) {
    await storage.deleteObject(resultKey).catch(() => undefined);
    throw err;
  }

  for (const staleKey of stalePreviewKeys) {
    if (staleKey && staleKey !== resultKey && staleKey !== track.storage_key && staleKey !== track.original_storage_key) {
      await storage.deleteObject(staleKey).catch((err) => logServerError('audio-edits:cleanup-preview', err));
    }
  }

  const remapped = remapTrackTiming({
    hookStartS: Number(track.hook_start_s),
    hookEndS: Number(track.hook_end_s),
    trimStartS: track.trim_start_s === null ? null : Number(track.trim_start_s),
    trimEndS: track.trim_end_s === null ? null : Number(track.trim_end_s),
    op,
    startS: op === 'replace_all' ? undefined : startS,
    endS: op === 'replace_all' ? undefined : endS,
    fadeS,
    repDurationS,
    newDurationS: rendered.durationS,
  });

  const previewUrl = await storage.getSignedGetUrl(resultKey, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS);

  return CreateAudioEditResponseSchema.parse({
    editId,
    previewUrl,
    durationS: rendered.durationS,
    hookStartS: remapped.hookStartS,
    hookEndS: remapped.hookEndS,
    trimStartS: remapped.trimStartS,
    trimEndS: remapped.trimEndS,
    joinAtS: remapped.joinAtS,
    renderMs: rendered.renderMs,
  });
}

/* -------------------------------------------------------------------------- */
/* 3. Publish preview -> live                                                 */
/* -------------------------------------------------------------------------- */

export async function publishAudioEdit(
  trackId: string,
  editId: string,
  actor = 'artist',
): Promise<PublishAudioEditResponse> {
  if (!isUuid(trackId) || !isUuid(editId)) {
    throw new HttpError(404, 'Editarea nu a fost găsită.');
  }

  const txResult = await withTransaction(async (client) => {
    const trackRes = await query<TrackAudioRow>(
      `SELECT id, artist_id, storage_key, sha256, mime, size_bytes, duration_s,
              hook_start_s, hook_end_s, trim_start_s, trim_end_s, status, moderation,
              audio_version, original_storage_key, original_sha256, original_duration_s, created_at
         FROM tracks
        WHERE id = $1
        FOR UPDATE`,
      [trackId],
      client,
    );
    const track = trackRes.rows[0];
    if (!track) throw new HttpError(404, 'Piesa nu a fost găsită.');

    const editRes = await query<TrackAudioEditRow>(
      `SELECT * FROM track_audio_edits
        WHERE id = $1 AND track_id = $2
        FOR UPDATE`,
      [editId, trackId],
      client,
    );
    const edit = editRes.rows[0];
    if (!edit) throw new HttpError(404, 'Editarea nu a fost găsită.');
    if (edit.status !== 'preview') {
      throw new HttpError(409, 'Această editare nu mai este în starea de previzualizare.');
    }
    if (edit.base_version !== track.audio_version) {
      throw new HttpError(409, 'Piesa s-a schimbat între timp. Reîncearcă.');
    }
    if (!edit.result_key || !edit.result_sha256 || !edit.result_duration_s || !edit.result_size_bytes) {
      throw new HttpError(400, 'Rezultatul editării lipsește.');
    }

    const op = edit.op as EditableAudioOp;
    const oldDurationS = track.duration_s === null ? Number(track.hook_end_s) : Number(track.duration_s);
    const newDurationS = Number(edit.result_duration_s);
    const fadeS = Number(edit.fade_ms) / 1000;
    const a = edit.start_s === null ? undefined : Number(edit.start_s);
    const b = edit.end_s === null ? undefined : Number(edit.end_s);

    let derivedRepDurationS: number | undefined;
    if (op === 'replace_range' && a !== undefined && b !== undefined) {
      const approxFadeLeft = a > 0 ? fadeS : 0;
      const approxFadeRight = b < oldDurationS ? fadeS : 0;
      derivedRepDurationS = Math.max(
        0,
        newDurationS - oldDurationS + (b - a) + approxFadeLeft + approxFadeRight,
      );
    }

    const currentAnalysis = track.sha256 ? await getAnalysisBySha256(track.sha256, client) : null;
    const remapped = remapTrackTiming({
      hookStartS: Number(track.hook_start_s),
      hookEndS: Number(track.hook_end_s),
      trimStartS: track.trim_start_s === null ? null : Number(track.trim_start_s),
      trimEndS: track.trim_end_s === null ? null : Number(track.trim_end_s),
      candidateHooks: currentAnalysis?.candidate_hooks,
      op,
      startS: a,
      endS: b,
      fadeS,
      repDurationS: derivedRepDurationS,
      newDurationS,
    });

    const existingResultAnalysis = await getAnalysisBySha256(edit.result_sha256, client);
    let insertedEditCopy = false;
    if (!existingResultAnalysis && currentAnalysis) {
      insertedEditCopy = await cloneAnalysisRow(
        currentAnalysis,
        edit.result_sha256,
        remapped.candidateHooks,
        client,
      );
    }

    const newAudioVersion = track.audio_version + 1;
    const isReplaceAll = op === 'replace_all';
    const nextModeration: ModerationStatus =
      isReplaceAll && track.moderation === 'approved' ? 'pending' : track.moderation;

    // Supersede prior live edit before marking this one live (unique partial index).
    await query(
      `UPDATE track_audio_edits
          SET status = 'superseded'
        WHERE track_id = $1 AND status = 'live'`,
      [trackId],
      client,
    );

    await query(
      `UPDATE track_audio_edits
          SET status = 'live',
              version = $2,
              prev_storage_key = $3,
              prev_sha256 = $4,
              prev_duration_s = $5,
              prev_hook_start_s = $6,
              prev_trim_start_s = $7,
              prev_trim_end_s = $8,
              published_at = now()
        WHERE id = $1`,
      [
        editId,
        newAudioVersion,
        track.storage_key,
        track.sha256,
        track.duration_s,
        track.hook_start_s,
        track.trim_start_s,
        track.trim_end_s,
      ],
      client,
    );

    await query(
      `UPDATE tracks
          SET original_storage_key = COALESCE(original_storage_key, storage_key),
              original_sha256 = COALESCE(original_sha256, sha256),
              original_duration_s = COALESCE(original_duration_s, duration_s),
              storage_key = $2,
              sha256 = $3,
              duration_s = $4,
              size_bytes = $5,
              mime = 'audio/mpeg',
              audio_version = $6,
              hook_start_s = $7,
              hook_end_s = $8,
              trim_start_s = $9,
              trim_end_s = $10,
              edited_at = now(),
              audio_replaced_at = CASE WHEN $11::boolean THEN now() ELSE audio_replaced_at END,
              moderation = $12
        WHERE id = $1`,
      [
        trackId,
        edit.result_key,
        edit.result_sha256,
        newDurationS,
        edit.result_size_bytes,
        newAudioVersion,
        remapped.hookStartS,
        remapped.hookEndS,
        remapped.trimStartS,
        remapped.trimEndS,
        isReplaceAll,
        nextModeration,
      ],
      client,
    );

    await appendAuditLog(
      {
        actor,
        action: 'track.audio_edit_published',
        targetType: 'track',
        targetId: trackId,
        details: {
          editId,
          op,
          startS: a ?? null,
          endS: b ?? null,
          fromVersion: track.audio_version,
          toVersion: newAudioVersion,
          moderation: nextModeration,
        },
      },
      client,
    );

    return {
      op,
      audioVersion: newAudioVersion,
      durationS: newDurationS,
      hookStartS: remapped.hookStartS,
      hookEndS: remapped.hookEndS,
      moderation: nextModeration,
      resultSha256: edit.result_sha256,
      currentAnalysis,
      remappedCandidateHooks: remapped.candidateHooks,
      insertedEditCopy,
      hadExistingAnalysis: Boolean(existingResultAnalysis),
    };
  });

  let finalModeration = txResult.moderation;
  let finalHookStartS = txResult.hookStartS;
  let finalHookEndS = txResult.hookEndS;

  // For replace_range / replace_all, safely run fresh analysis while keeping edit-copy as fallback.
  if (
    (txResult.op === 'replace_range' || txResult.op === 'replace_all') &&
    !txResult.hadExistingAnalysis
  ) {
    try {
      if (txResult.insertedEditCopy) {
        await query(
          `DELETE FROM analyses WHERE sha256 = $1 AND provider = 'edit-copy'`,
          [txResult.resultSha256],
        );
      }

      const analyzed = await analyzeTrackById(trackId);
      if (analyzed.status === 'ready') {
        if (txResult.currentAnalysis?.manual_genre_override) {
          await query(
            `UPDATE analyses
                SET manual_genre_override = COALESCE(manual_genre_override, $2)
              WHERE sha256 = $1`,
            [txResult.resultSha256, txResult.currentAnalysis.manual_genre_override],
          );
        }

        // Preserve remapped hook bounds for replace_range; read updated moderation (flags may set pending).
        if (txResult.op === 'replace_range') {
          await query(
            `UPDATE tracks SET hook_start_s = $2, hook_end_s = $3 WHERE id = $1`,
            [trackId, txResult.hookStartS, txResult.hookEndS],
          );
        }

        const refreshed = await query<{
          moderation: ModerationStatus;
          hook_start_s: number;
          hook_end_s: number;
        }>('SELECT moderation, hook_start_s, hook_end_s FROM tracks WHERE id = $1', [trackId]);
        if (refreshed.rows[0]) {
          finalModeration = refreshed.rows[0].moderation;
          finalHookStartS = Number(refreshed.rows[0].hook_start_s);
          finalHookEndS = Number(refreshed.rows[0].hook_end_s);
        }
      } else {
        // Restore cloned analysis baseline and keep track ready so JOIN never breaks.
        if (txResult.currentAnalysis) {
          await cloneAnalysisRow(
            txResult.currentAnalysis,
            txResult.resultSha256,
            txResult.remappedCandidateHooks,
          );
        }
        await query(
          `UPDATE tracks
              SET status = 'ready',
                  hook_start_s = $2,
                  hook_end_s = $3,
                  moderation = $4
            WHERE id = $1`,
          [trackId, txResult.hookStartS, txResult.hookEndS, txResult.moderation],
        );
      }
    } catch (err) {
      logServerError('audio-edits:reanalyze', err);
      try {
        if (txResult.currentAnalysis) {
          await cloneAnalysisRow(
            txResult.currentAnalysis,
            txResult.resultSha256,
            txResult.remappedCandidateHooks,
          );
        }
        await query(
          `UPDATE tracks
              SET status = 'ready',
                  hook_start_s = $2,
                  hook_end_s = $3,
                  moderation = $4
            WHERE id = $1`,
          [trackId, txResult.hookStartS, txResult.hookEndS, txResult.moderation],
        );
      } catch (restoreErr) {
        logServerError('audio-edits:reanalyze-restore', restoreErr);
      }
    }
  }

  invalidateBreakPollCache();

  return PublishAudioEditResponseSchema.parse({
    audioVersion: txResult.audioVersion,
    durationS: txResult.durationS,
    hookStartS: finalHookStartS,
    hookEndS: finalHookEndS,
    moderation: finalModeration,
  });
}

/* -------------------------------------------------------------------------- */
/* 4. Discard preview                                                         */
/* -------------------------------------------------------------------------- */

export async function discardAudioEdit(
  trackId: string,
  editId: string,
): Promise<{ ok: true; editId: string }> {
  if (!isUuid(trackId) || !isUuid(editId)) {
    throw new HttpError(404, 'Editarea nu a fost găsită.');
  }

  const res = await query<{ id: string; status: AudioEditStatus; result_key: string | null }>(
    `SELECT id, status, result_key
       FROM track_audio_edits
      WHERE id = $1 AND track_id = $2`,
    [editId, trackId],
  );
  const edit = res.rows[0];
  if (!edit) throw new HttpError(404, 'Editarea nu a fost găsită.');
  if (edit.status !== 'preview') {
    throw new HttpError(409, 'Doar previzualizările nepublicate pot fi șterse.');
  }

  await query(
    `UPDATE track_audio_edits
        SET status = 'discarded'
      WHERE id = $1 AND track_id = $2 AND status = 'preview'`,
    [editId, trackId],
  );

  if (edit.result_key) {
    await getStorage()
      .deleteObject(edit.result_key)
      .catch((err) => logServerError('audio-edits:discard-storage', err));
  }

  return { ok: true, editId };
}

/* -------------------------------------------------------------------------- */
/* 5. Instant zero-FFmpeg revert                                              */
/* -------------------------------------------------------------------------- */

export async function revertAudioEdit(
  trackId: string,
  toEditId: string | null,
  actor = 'artist',
): Promise<PublishAudioEditResponse> {
  if (!isUuid(trackId)) throw new HttpError(404, 'Piesa nu a fost găsită.');
  if (toEditId !== null && !isUuid(toEditId)) {
    throw new HttpError(400, 'Identificator de versiune invalid.');
  }

  // Probe original object size outside the DB row lock when reverting to original.
  let originalBytesHint: number | null = null;
  if (toEditId === null) {
    const pre = await query<{ original_storage_key: string | null }>(
      'SELECT original_storage_key FROM tracks WHERE id = $1',
      [trackId],
    );
    const origKey = pre.rows[0]?.original_storage_key;
    if (origKey) {
      try {
        const buf = await getStorage().getObjectBuffer(origKey);
        if (buf.length > 0 && buf.length <= PLATFORM_LIMITS.MAX_UPLOAD_BYTES) {
          originalBytesHint = buf.length;
        }
      } catch {
        // Fallback to existing size_bytes inside transaction if original object is synthetic/seed.
      }
    }
  }

  const result = await withTransaction(async (client) => {
    const trackRes = await query<TrackAudioRow>(
      `SELECT id, artist_id, storage_key, sha256, mime, size_bytes, duration_s,
              hook_start_s, hook_end_s, trim_start_s, trim_end_s, status, moderation,
              audio_version, original_storage_key, original_sha256, original_duration_s, created_at
         FROM tracks
        WHERE id = $1
        FOR UPDATE`,
      [trackId],
      client,
    );
    const track = trackRes.rows[0];
    if (!track) throw new HttpError(404, 'Piesa nu a fost găsită.');

    let targetKey: string;
    let targetSha: string | null;
    let targetDurationS: number;
    let targetSizeBytes: number;
    let targetMime: string;
    let preferredHookStartS = Number(track.hook_start_s);
    let preferredTrimStartS = track.trim_start_s === null ? null : Number(track.trim_start_s);
    let preferredTrimEndS = track.trim_end_s === null ? null : Number(track.trim_end_s);

    if (toEditId === null) {
      if (!track.original_storage_key) {
        throw new HttpError(400, 'Piesa este deja la varianta originală.');
      }
      targetKey = track.original_storage_key;
      targetSha = track.original_sha256 ?? track.sha256;
      targetDurationS = Number(track.original_duration_s ?? track.duration_s ?? track.hook_end_s);
      targetSizeBytes = originalBytesHint ?? Number(track.size_bytes);
      targetMime = allowedMimeForKey(targetKey, track.mime);

      const firstEditRes = await query<{
        prev_hook_start_s: number | null;
        prev_trim_start_s: number | null;
        prev_trim_end_s: number | null;
      }>(
        `SELECT prev_hook_start_s, prev_trim_start_s, prev_trim_end_s
           FROM track_audio_edits
          WHERE track_id = $1 AND version IS NOT NULL
          ORDER BY version ASC
          LIMIT 1`,
        [trackId],
        client,
      );
      const firstEdit = firstEditRes.rows[0];
      if (firstEdit) {
        if (firstEdit.prev_hook_start_s !== null) {
          preferredHookStartS = Number(firstEdit.prev_hook_start_s);
        }
        preferredTrimStartS = firstEdit.prev_trim_start_s === null ? null : Number(firstEdit.prev_trim_start_s);
        preferredTrimEndS = firstEdit.prev_trim_end_s === null ? null : Number(firstEdit.prev_trim_end_s);
      }
    } else {
      const targetRes = await query<TrackAudioEditRow>(
        `SELECT * FROM track_audio_edits
          WHERE id = $1 AND track_id = $2`,
        [toEditId, trackId],
        client,
      );
      const target = targetRes.rows[0];
      if (!target) throw new HttpError(404, 'Versiunea cerută nu a fost găsită.');
      if (
        (target.status !== 'live' && target.status !== 'superseded') ||
        !target.result_key ||
        !target.result_duration_s
      ) {
        throw new HttpError(400, 'Nu se poate reveni la această versiune.');
      }

      targetKey = target.result_key;
      targetSha = target.result_sha256 ?? track.sha256;
      targetDurationS = Number(target.result_duration_s);
      targetSizeBytes = Number(target.result_size_bytes ?? track.size_bytes);
      targetMime = allowedMimeForKey(targetKey, 'audio/mpeg');

      if (target.version !== null) {
        const nextEditRes = await query<{
          prev_hook_start_s: number | null;
          prev_trim_start_s: number | null;
          prev_trim_end_s: number | null;
        }>(
          `SELECT prev_hook_start_s, prev_trim_start_s, prev_trim_end_s
             FROM track_audio_edits
            WHERE track_id = $1 AND version > $2
            ORDER BY version ASC
            LIMIT 1`,
          [trackId, target.version],
          client,
        );
        const nextEdit = nextEditRes.rows[0];
        if (nextEdit) {
          if (nextEdit.prev_hook_start_s !== null) {
            preferredHookStartS = Number(nextEdit.prev_hook_start_s);
          }
          preferredTrimStartS = nextEdit.prev_trim_start_s === null ? null : Number(nextEdit.prev_trim_start_s);
          preferredTrimEndS = nextEdit.prev_trim_end_s === null ? null : Number(nextEdit.prev_trim_end_s);
        }
      }
    }

    const timing = clampRevertedTiming(
      targetDurationS,
      preferredHookStartS,
      preferredTrimStartS,
      preferredTrimEndS,
    );

    // Guarantee `tracks.sha256 = analyses.sha256` JOIN stays intact on target version.
    if (targetSha) {
      const targetAnalysis = await getAnalysisBySha256(targetSha, client);
      if (!targetAnalysis && track.sha256) {
        const currentAnalysis = await getAnalysisBySha256(track.sha256, client);
        if (currentAnalysis) {
          const clampedHooks = clampCandidateHooksToDuration(
            currentAnalysis.candidate_hooks,
            'revert',
            0,
            0,
            0,
            undefined,
            targetDurationS,
          );
          await cloneAnalysisRow(currentAnalysis, targetSha, clampedHooks, client);
        }
      }
    }

    const newAudioVersion = track.audio_version + 1;

    await query(
      `UPDATE track_audio_edits
          SET status = 'superseded'
        WHERE track_id = $1 AND status = 'live'`,
      [trackId],
      client,
    );

    const revertEditId = randomUUID();
    await query(
      `INSERT INTO track_audio_edits (
         id, track_id, base_version, version, op, start_s, end_s, fade_ms,
         revert_to_edit_id, result_key, result_sha256, result_duration_s, result_size_bytes,
         prev_storage_key, prev_sha256, prev_duration_s, prev_hook_start_s,
         prev_trim_start_s, prev_trim_end_s, status, published_at
       )
       VALUES (
         $1, $2, $3, $4, 'revert', NULL, NULL, 0,
         $5, $6, $7, $8, $9,
         $10, $11, $12, $13,
         $14, $15, 'live', now()
       )`,
      [
        revertEditId,
        trackId,
        track.audio_version,
        newAudioVersion,
        toEditId,
        targetKey,
        targetSha,
        targetDurationS,
        targetSizeBytes,
        track.storage_key,
        track.sha256,
        track.duration_s,
        track.hook_start_s,
        track.trim_start_s,
        track.trim_end_s,
      ],
      client,
    );

    await query(
      `UPDATE tracks
          SET storage_key = $2,
              sha256 = $3,
              duration_s = $4,
              size_bytes = $5,
              mime = $6,
              audio_version = $7,
              hook_start_s = $8,
              hook_end_s = $9,
              trim_start_s = $10,
              trim_end_s = $11,
              edited_at = now()
        WHERE id = $1`,
      [
        trackId,
        targetKey,
        targetSha,
        targetDurationS,
        targetSizeBytes,
        targetMime,
        newAudioVersion,
        timing.hookStartS,
        timing.hookEndS,
        timing.trimStartS,
        timing.trimEndS,
      ],
      client,
    );

    await appendAuditLog(
      {
        actor,
        action: 'track.audio_edit_reverted',
        targetType: 'track',
        targetId: trackId,
        details: {
          revertEditId,
          toEditId,
          fromVersion: track.audio_version,
          toVersion: newAudioVersion,
        },
      },
      client,
    );

    return {
      audioVersion: newAudioVersion,
      durationS: targetDurationS,
      hookStartS: timing.hookStartS,
      hookEndS: timing.hookEndS,
      moderation: track.moderation,
    };
  });

  invalidateBreakPollCache();

  return PublishAudioEditResponseSchema.parse(result);
}

/* -------------------------------------------------------------------------- */
/* 6. List version history                                                    */
/* -------------------------------------------------------------------------- */

export interface AudioEditHistoryResult {
  original: {
    durationS: number | null;
    createdAt: string;
  };
  currentVersion: number;
  audioVersion: number;
  items: AudioEditItem[];
}

export async function listAudioEdits(trackId: string): Promise<AudioEditHistoryResult> {
  if (!isUuid(trackId)) throw new HttpError(404, 'Piesa nu a fost găsită.');

  const trackRes = await query<{
    id: string;
    duration_s: number | null;
    original_duration_s: number | null;
    audio_version: number;
    created_at: Date | string;
  }>(
    `SELECT id, duration_s, original_duration_s, audio_version, created_at
       FROM tracks
      WHERE id = $1`,
    [trackId],
  );
  const track = trackRes.rows[0];
  if (!track) throw new HttpError(404, 'Piesa nu a fost găsită.');

  const editsRes = await query<{
    id: string;
    version: number | null;
    base_version: number;
    op: AudioEditOp;
    start_s: number | null;
    end_s: number | null;
    result_duration_s: number | null;
    status: AudioEditStatus;
    created_at: Date | string;
    published_at: Date | string | null;
  }>(
    `SELECT id, version, base_version, op, start_s, end_s, result_duration_s, status, created_at, published_at
       FROM track_audio_edits
      WHERE track_id = $1 AND status IN ('live', 'superseded', 'preview')
      ORDER BY published_at DESC NULLS FIRST, created_at DESC
      LIMIT 50`,
    [trackId],
  );

  const originalDurationS =
    track.original_duration_s !== null
      ? Number(track.original_duration_s)
      : track.duration_s !== null
        ? Number(track.duration_s)
        : null;

  return {
    original: {
      durationS: originalDurationS,
      createdAt: toIso(track.created_at),
    },
    currentVersion: track.audio_version,
    audioVersion: track.audio_version,
    items: editsRes.rows.map((row) => ({
      editId: row.id,
      version: row.version,
      baseVersion: row.base_version,
      op: row.op,
      startS: row.start_s === null ? null : Number(row.start_s),
      endS: row.end_s === null ? null : Number(row.end_s),
      durationS: row.result_duration_s === null ? null : Number(row.result_duration_s),
      status: row.status,
      createdAt: toIso(row.created_at),
      publishedAt: row.published_at ? toIso(row.published_at) : null,
    })),
  };
}
