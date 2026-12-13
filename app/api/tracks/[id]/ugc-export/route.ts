/**
 * POST /api/tracks/[id]/ugc-export
 *
 * Renders a vertical 9:16 (1080x1920) MP4 UGC clip via the HMAC-authenticated FFmpeg worker,
 * stores it at `ugc/{trackId}/{exportId}.mp4`, updates `ugc_exports`, appends an audit_log entry,
 * and returns `UgcExportResponseSchema` with a signed GET `videoUrl`.
 */
import { trackAccess } from '@/server/encore/common';
import { randomUUID } from 'node:crypto';
import {
  UgcExportRequestSchema,
  UgcExportResponseSchema,
} from '@/shared/contracts';
import { GENRE_LABELS, PLATFORM_LIMITS } from '@/shared/taxonomy';
import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog, getAnalysisBySha256, getTrackWithArtist, isUuid } from '@/server/db/queries';
import {
  enforceRateLimit,
  internalError,
  jsonError,
  jsonOk,
  logServerError,
  parseJsonBody,
} from '@/server/security/api-response';
import { getStorage, toAbsoluteUrl } from '@/server/storage';
import { resolveLocalPath } from '@/server/storage/local-driver';
import { requestUgcRender, UgcClientError } from '@/server/ugc/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

function clampClipWindow(
  requestedStartS: number,
  requestedDurationS: number,
  trackDurationS: number | null,
  trimStartS: number | null = null,
  trimEndS: number | null = null,
): { hookStartS: number; durationS: number; hookEndS: number } {
  const rawDuration =
    trackDurationS !== null && Number.isFinite(trackDurationS) && trackDurationS > 0
      ? trackDurationS
      : null;
  let winStart =
    trimStartS !== null && Number.isFinite(trimStartS) && trimStartS >= 0 ? trimStartS : 0;
  let winEnd =
    trimEndS !== null && Number.isFinite(trimEndS) && trimEndS > 0
      ? rawDuration !== null
        ? Math.min(trimEndS, rawDuration)
        : trimEndS
      : rawDuration;

  if (winEnd !== null && winEnd - winStart < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
    winStart = 0;
    winEnd = rawDuration;
  }

  let hookStartS = Math.max(winStart, requestedStartS);
  let durationS = Math.min(
    PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS,
    Math.max(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS, requestedDurationS),
  );

  if (winEnd !== null && winEnd > 0) {
    const availableSpan = winEnd - winStart;
    if (availableSpan >= PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
      durationS = Math.min(durationS, availableSpan);
      if (hookStartS + durationS > winEnd) {
        hookStartS = Math.max(winStart, winEnd - durationS);
      }
    } else {
      hookStartS = 0;
    }
  }

  hookStartS = Number(hookStartS.toFixed(3));
  durationS = Number(durationS.toFixed(3));
  const hookEndS = Number((hookStartS + durationS).toFixed(3));
  return { hookStartS, durationS, hookEndS };
}

export async function POST(req: Request, context: RouteContext): Promise<Response> {
  const limited = enforceRateLimit(req, 'ugc-export', 6, 60_000);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isUuid(id)) {
    return jsonError(400, 'validation_failed', 'Identificator piesă invalid.');
  }

  const access = await trackAccess(req, id);
  if (!access) {
    return jsonError(
      401,
      'unauthorized',
      'Acces protejat: autentifică-te în Dashboard A&R sau folosește sesiunea de încărcare a piesei.',
    );
  }

  const parsedBody = await parseJsonBody(req, UgcExportRequestSchema, { maxBytes: 16 * 1024 });
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;

  try {
    const track = await getTrackWithArtist(id);
    if (!track) {
      return jsonError(404, 'not_found', 'Piesa nu a fost găsită.');
    }
    if (track.status !== 'ready') {
      return jsonError(
        409,
        'conflict',
        'Piesa nu este încă pregătită pentru export UGC. Așteaptă finalizarea analizei AI.',
      );
    }

    const storage = getStorage();
    const audioExists = await storage.objectExists(track.storage_key);
    if (!audioExists) {
      return jsonError(404, 'not_found', 'Fișierul audio al piesei lipsește din storage.');
    }

    const trimRes = await query<{
      trim_start_s: string | number | null;
      trim_end_s: string | number | null;
    }>('SELECT trim_start_s, trim_end_s FROM tracks WHERE id = $1', [track.id]);
    const trimRow = trimRes.rows[0];
    const trimStartS =
      trimRow?.trim_start_s !== null && trimRow?.trim_start_s !== undefined
        ? Number(trimRow.trim_start_s)
        : null;
    const trimEndS =
      trimRow?.trim_end_s !== null && trimRow?.trim_end_s !== undefined
        ? Number(trimRow.trim_end_s)
        : null;

    const { hookStartS, durationS, hookEndS } = clampClipWindow(
      body.hookStartS ?? track.hook_start_s ?? 0,
      body.durationS,
      track.duration_s,
      trimStartS,
      trimEndS,
    );

    if (
      hookEndS <= hookStartS ||
      hookEndS - hookStartS > PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS
    ) {
      return jsonError(400, 'validation_failed', 'Intervalul hook pentru export UGC este invalid.');
    }

    const signedAudioUrl = await storage.getSignedGetUrl(track.storage_key);
    const absoluteAudioUrl = toAbsoluteUrl(signedAudioUrl);
    const localAudioPath =
      storage.driver === 'local' ? resolveLocalPath(track.storage_key) : undefined;

    const exportId = randomUUID();
    const outputStorageKey = `ugc/${track.id}/${exportId}.mp4`;

    const insertRes = await query<{ created_at: Date }>(
      `INSERT INTO ugc_exports (id, track_id, caption, hook_start_s, hook_end_s, storage_key, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing')
       RETURNING created_at`,
      [exportId, track.id, body.caption, hookStartS, hookEndS, outputStorageKey],
    );
    const createdAt = insertRes.rows[0]?.created_at ?? new Date();

    const actor = access === 'dashboard' ? 'dashboard:ar' : `artist:${track.id}`;
    const artistLabel = track.artist_stage_name.trim().slice(0, 120) || 'Artist';
    const analysis = track.sha256 ? await getAnalysisBySha256(track.sha256) : null;
    const effectiveGenre = analysis?.manual_genre_override ?? analysis?.genre ?? null;
    const genreLabel = effectiveGenre ? GENRE_LABELS[effectiveGenre].slice(0, 60) : undefined;
    const trackTitle = track.title.trim().slice(0, 120) || undefined;
    const normalizedCaption = body.caption.trim();
    const aiCaptions = new Set<string>([
      ...(analysis?.ugc_captions ?? []).map((c) => c.trim()),
      ...(analysis?.candidate_hooks ?? []).map((h) => h.life_moment_caption.trim()),
    ]);
    const isAiCaption = analysis === null || aiCaptions.has(normalizedCaption);
    // EU AI Act Art. 50: always display 'Generat de AI' when the caption was authored by AI.
    const showAiBadge = isAiCaption ? true : (body.showAiBadge ?? false);
    let mp4Uploaded = false;

    try {
      const rendered = await requestUgcRender(
        {
          audioUrl: absoluteAudioUrl,
          startSec: hookStartS,
          durationSec: durationS,
          caption: body.caption,
          artistLabel,
          accentColor: body.accentColor,
          showAiBadge,
          ...(trackTitle ? { trackTitle } : {}),
          ...(genreLabel ? { genreLabel } : {}),
        },
        { localAudioPath },
      );

      const mp4Buffer = Buffer.from(rendered.mp4Base64, 'base64');
      if (mp4Buffer.length === 0) {
        throw new UgcClientError(502, 'upstream_failed', 'Fișierul MP4 returnat de worker este gol.');
      }

      await storage.putObjectBuffer(outputStorageKey, mp4Buffer, 'video/mp4');
      mp4Uploaded = true;

      await withTransaction(async (client) => {
        await query(
          `UPDATE ugc_exports
              SET status = 'ready',
                  render_ms = $1
            WHERE id = $2`,
          [rendered.renderMs, exportId],
          client,
        );

        await appendAuditLog(
          {
            actor,
            action: 'ugc_export_created',
            targetType: 'ugc_export',
            targetId: exportId,
            details: {
              trackId: track.id,
              storageKey: outputStorageKey,
              hookStartS,
              hookEndS,
              renderMs: rendered.renderMs,
              sizeBytes: rendered.sizeBytes,
              width: rendered.width,
              height: rendered.height,
            },
          },
          client,
        );
      });

      const signedVideoUrl = await storage.getSignedGetUrl(outputStorageKey, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS);

      const response = UgcExportResponseSchema.parse({
        export: {
          id: exportId,
          trackId: track.id,
          caption: body.caption,
          hookStartS,
          hookEndS,
          status: 'ready',
          renderMs: rendered.renderMs,
          videoUrl: signedVideoUrl,
          createdAt: createdAt.toISOString(),
        },
      });

      return jsonOk(response, { status: 201 });
    } catch (renderErr) {
      if (mp4Uploaded) {
        await storage
          .deleteObject(outputStorageKey)
          .catch((delErr) => logServerError('ugc-export:cleanup-orphan', delErr));
      }

      await query(
        `UPDATE ugc_exports
            SET status = 'failed'
          WHERE id = $1`,
        [exportId],
      ).catch((dbErr) => logServerError('ugc-export:mark-failed', dbErr));

      await appendAuditLog({
        actor,
        action: 'ugc_export_failed',
        targetType: 'ugc_export',
        targetId: exportId,
        details: {
          trackId: track.id,
          reason: renderErr instanceof Error ? renderErr.message.slice(0, 240) : 'unknown',
        },
      }).catch((auditErr) => logServerError('ugc-export:audit-failed', auditErr));

      if (renderErr instanceof UgcClientError) {
        return jsonError(renderErr.status, renderErr.code, renderErr.message, renderErr.details);
      }
      return internalError('ugc-export:render', renderErr);
    }
  } catch (err) {
    return internalError('ugc-export', err);
  }
}
