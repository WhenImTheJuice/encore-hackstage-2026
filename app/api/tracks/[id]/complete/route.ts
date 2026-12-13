import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import {
  TrackCompleteRequestSchema,
  TrackCompleteResponseSchema,
  UuidSchema,
  type TrackCompleteResponse,
} from '@/shared/contracts';
import { query } from '@/server/db/client';
import { appendAuditLog, getAnalysisBySha256, getTrackWithArtist } from '@/server/db/queries';
import { after as afterResponse } from 'next/server';
import { analyzeTrackById } from '@/server/analysis/pipeline';
import { getAudioAnalysisProvider } from '@/server/analysis/provider';
import { trackAccess } from '@/server/encore/common';
import { sha256Hex, timingSafeEqualHex } from '@/server/security/hash';
import { verifyAudioBuffer, type AudioRejectCode } from '@/server/security/magic-bytes';
import {
  enforceRateLimit,
  internalError,
  jsonError,
  jsonOk,
  logServerError,
  parseJsonBody,
} from '@/server/security/api-response';
import { getStorage, isStorageNotFoundError } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

type RouteContext = { params: Promise<{ id: string }> };

const REJECT_STATUS: Readonly<Record<AudioRejectCode, { status: number; code: 'unsupported_media_type' | 'bad_request' | 'payload_too_large' }>> = {
  empty: { status: 400, code: 'bad_request' },
  too_large: { status: 413, code: 'payload_too_large' },
  unsupported_format: { status: 415, code: 'unsupported_media_type' },
  mime_mismatch: { status: 415, code: 'unsupported_media_type' },
  corrupt: { status: 415, code: 'unsupported_media_type' },
  duration_unknown: { status: 400, code: 'bad_request' },
  duration_exceeded: { status: 400, code: 'bad_request' },
};

async function rejectUpload(
  trackId: string,
  storageKey: string,
  reason: string,
  details: Record<string, unknown>,
): Promise<void> {
  await getStorage()
    .deleteObject(storageKey)
    .catch((err: unknown) => logServerError('tracks:complete:delete', err));
  await query(`UPDATE tracks SET status = 'failed', analyzing_started_at = NULL WHERE id = $1 AND status <> 'ready'`, [trackId]);
  await appendAuditLog({
    actor: 'upload_validator',
    action: 'track.upload_rejected',
    targetType: 'track',
    targetId: trackId,
    details: { reason, ...details },
  });
}

function buildResponse(input: TrackCompleteResponse): Response {
  return jsonOk(TrackCompleteResponseSchema.parse(input));
}

export async function POST(req: Request, context: RouteContext): Promise<Response> {
  const limited = enforceRateLimit(req, 'tracks:complete', 10, 60_000);
  if (limited) return limited;

  const { id } = await context.params;
  const idParsed = UuidSchema.safeParse(id);
  if (!idParsed.success) return jsonError(400, 'validation_failed', 'ID piesă invalid.');
  const trackId = idParsed.data;

  const access = await trackAccess(req, trackId);
  if (!access) {
    return jsonError(
      401,
      'unauthorized',
      'Acces protejat: autentifică-te în Dashboard A&R sau folosește sesiunea de încărcare a piesei.',
    );
  }

  const parsed = await parseJsonBody(req, TrackCompleteRequestSchema, { maxBytes: 4 * 1024, allowEmpty: true });
  if (!parsed.ok) return parsed.response;
  const clientClaims = parsed.data;

  try {
    const track = await getTrackWithArtist(trackId);
    if (!track) return jsonError(404, 'not_found', 'Piesa nu există.');

    if (track.status === 'ready' && track.sha256 && track.duration_s) {
      return buildResponse({
        trackId,
        status: track.status,
        moderation: track.moderation,
        sha256: track.sha256,
        durationS: track.duration_s,
        analysisCached: true,
      });
    }

    // 0. Acquire atomic analyzing lock BEFORE touching storage or running AI (prevents concurrent double-run).
    const lock = await query<{ id: string }>(
      `UPDATE tracks
          SET status = 'analyzing',
              analyzing_started_at = now()
        WHERE id = $1
          AND (
            status IN ('uploaded', 'failed')
            OR (status = 'analyzing' AND COALESCE(analyzing_started_at, created_at) < now() - interval '90 seconds')
          )
        RETURNING id`,
      [trackId],
    );
    if (lock.rowCount !== 1) {
      return jsonError(409, 'conflict', 'Piesa este deja în analiză.');
    }

    // 1. Read the real uploaded bytes from storage (never trust client-declared size/hash/duration).
    let buffer: Buffer;
    try {
      buffer = await getStorage().getObjectBuffer(track.storage_key);
    } catch (err) {
      await query(`UPDATE tracks SET status = 'uploaded', analyzing_started_at = NULL WHERE id = $1 AND status = 'analyzing'`, [trackId]);
      if (isStorageNotFoundError(err)) {
        return jsonError(400, 'bad_request', 'Fișierul nu a fost încărcat încă. Reîncearcă încărcarea.');
      }
      throw err;
    }

    // 2. Size limit.
    if (buffer.length === 0 || buffer.length > PLATFORM_LIMITS.MAX_UPLOAD_BYTES) {
      await rejectUpload(trackId, track.storage_key, buffer.length === 0 ? 'empty' : 'too_large', {
        sizeBytes: buffer.length,
      });
      return buffer.length === 0
        ? jsonError(400, 'bad_request', 'Fișierul încărcat este gol.')
        : jsonError(413, 'payload_too_large', 'Fișierul depășește limita de 25 MB.');
    }

    // 3. Content hash (and optional integrity check against the client's hash).
    const sha256 = sha256Hex(buffer);
    if (clientClaims.sha256 && !timingSafeEqualHex(clientClaims.sha256, sha256)) {
      await rejectUpload(trackId, track.storage_key, 'sha256_mismatch', { sizeBytes: buffer.length });
      return jsonError(400, 'bad_request', 'Hash-ul SHA-256 nu corespunde fișierului încărcat. Reîncearcă încărcarea.');
    }

    // 4. Magic bytes + container parsing + duration limits (5s..600s).
    const verification = await verifyAudioBuffer(buffer, track.mime);
    if (!verification.valid || !verification.durationS) {
      const code: AudioRejectCode = verification.code ?? 'unsupported_format';
      await rejectUpload(trackId, track.storage_key, code, {
        sizeBytes: buffer.length,
        declaredMime: track.mime,
        detectedFormat: verification.detectedFormat ?? null,
        durationS: verification.durationS ?? null,
      });
      const mapped = REJECT_STATUS[code];
      return jsonError(mapped.status, mapped.code, verification.reason ?? 'Fișier audio invalid.', {
        reason: code,
        ...(verification.detectedFormat ? { detectedFormat: verification.detectedFormat } : {}),
      });
    }
    const durationS = verification.durationS;
    if (durationS < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
      await rejectUpload(trackId, track.storage_key, 'duration_too_short', {
        sizeBytes: buffer.length,
        durationS,
      });
      return jsonError(
        400,
        'validation_failed',
        `Piesa trebuie să aibă o durată minimă de ${PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS} secunde.`,
        { reason: 'duration_too_short', durationS },
      );
    }

    // 5. Persist verified facts while holding the analyzing lock.
    await query(
      `UPDATE tracks
          SET sha256 = $2, duration_s = $3, size_bytes = $4
        WHERE id = $1`,
      [trackId, sha256, durationS, buffer.length],
    );
    await appendAuditLog({
      actor: 'upload_validator',
      action: 'track.upload_verified',
      targetType: 'track',
      targetId: trackId,
      details: { sha256, durationS, sizeBytes: buffer.length, format: verification.detectedFormat },
    });

    // 6. AI analysis (SHA-256 cache aware). On failure, persist 'failed' and surface 502 upstream_failed.
    let analysisCached = (await getAnalysisBySha256(sha256)) !== null;
    const runAnalysis = async () => {
      try {
        const result = await analyzeTrackById(trackId);
        if (typeof result?.cached === 'boolean') analysisCached = result.cached;
      } catch (err) {
        logServerError('tracks:complete:analysis', err);
        await query(`UPDATE tracks SET status = 'failed', analyzing_started_at = NULL WHERE id = $1 AND status = 'analyzing'`, [trackId]);
        await appendAuditLog({
          actor: 'ai_pipeline',
          action: 'analysis_failed',
          targetType: 'track',
          targetId: trackId,
          details: { sha256, error: err instanceof Error ? err.message.slice(0, 300) : String(err) },
        }).catch((auditErr) => logServerError('tracks:complete:audit', auditErr));
      }
    };

    // Encore: a live Gemini analysis takes 30-60 s. Answer now ('analyzing') and finish after the
    // response; the song page polls every 2 s. The offline analysis and cached results stay instant.
    if (!analysisCached && getAudioAnalysisProvider().name === 'gemini') {
      let scheduled = false;
      try {
        afterResponse(runAnalysis);
        scheduled = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/outside a request scope/i.test(msg)) {
          logServerError('tracks:complete:after', err);
        }
      }
      if (scheduled) {
        return buildResponse({ trackId, status: 'analyzing', moderation: track.moderation, sha256, durationS, analysisCached: false });
      }
    }
    await runAnalysis();

    const after = await getTrackWithArtist(trackId);
    const finalStatus = after?.status ?? 'failed';
    if (finalStatus === 'failed') {
      return jsonError(
        502,
        'upstream_failed',
        'Analiza AI a eșuat temporar. Piesa a fost marcată ca eșuată și poate fi reîncercată.',
        { trackId, status: 'failed', sha256, durationS },
      );
    }

    return buildResponse({
      trackId,
      status: finalStatus,
      moderation: after?.moderation ?? 'pending',
      sha256,
      durationS,
      analysisCached,
    });
  } catch (err) {
    return internalError('tracks:complete', err);
  }
}
