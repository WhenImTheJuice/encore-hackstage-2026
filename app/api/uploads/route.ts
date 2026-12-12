import { randomUUID } from 'node:crypto';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import { UploadInitRequestSchema, UploadInitResponseSchema, type UploadInitResponse } from '@/shared/contracts';
import { withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { formatForMime } from '@/server/security/magic-bytes';
import { artistCookie, currentArtistId } from '@/server/encore/common';
import { appendArtistTrackCookie, createArtistTrackToken } from '@/server/security/auth';
import { enforceRateLimit, internalError, jsonError, jsonOk, parseJsonBody } from '@/server/security/api-response';
import { buildTrackStorageKey, getStorage } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTL_SECONDS = PLATFORM_LIMITS.SIGNED_URL_TTL_SECONDS;

export async function POST(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'uploads:init', 10, 60_000);
  if (limited) return limited;

  const parsed = await parseJsonBody(req, UploadInitRequestSchema, { maxBytes: 16 * 1024 });
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;

  const ext = formatForMime(input.mime);
  if (!ext) return jsonError(415, 'unsupported_media_type', 'Acceptăm doar fișiere MP3, WAV sau FLAC.');

  try {
    const trackId = randomUUID();
    const storageKey = buildTrackStorageKey(trackId, randomUUID(), ext);

    // One profile per browser: later uploads land on the same artist page.
    const existingArtist = await currentArtistId(req);
    const { artistId } = await withTransaction(async (client) => {
      const artist = existingArtist
        ? { rows: [{ id: existingArtist }] }
        : await client.query<{ id: string }>(
            `INSERT INTO artists (stage_name, bio, visible_to_ar)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [input.stageName, input.bio ? input.bio : null, input.visibleToAr],
          );
      const artistRow = artist.rows[0];
      if (!artistRow) throw new Error('artist insert returned no row');

      await client.query(
        `INSERT INTO tracks (id, artist_id, source_kind, title, storage_key, mime, size_bytes,
                             status, moderation, rights_declared)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'uploaded', 'pending', $8)`,
        [trackId, artistRow.id, input.sourceKind, input.title, storageKey, input.mime, input.sizeBytes, input.rightsDeclared],
      );

      await appendAuditLog(
        {
          actor: 'artist:upload',
          action: 'track.upload_init',
          targetType: 'track',
          targetId: trackId,
          details: { artistId: artistRow.id, sourceKind: input.sourceKind, mime: input.mime, sizeBytes: input.sizeBytes },
        },
        client,
      );
      return { artistId: artistRow.id };
    });

    const uploadUrl = await getStorage().getSignedPutUrl(storageKey, input.mime, TTL_SECONDS);
    const artistToken = createArtistTrackToken(trackId);
    const body: UploadInitResponse = UploadInitResponseSchema.parse({
      trackId,
      artistId,
      storageKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': input.mime },
      expiresAt: new Date(Date.now() + TTL_SECONDS * 1000).toISOString(),
      artistToken,
    });
    const res = appendArtistTrackCookie(req, jsonOk(body, { status: 201 }), trackId);
    // The profile cookie goes second: the original contract puts the track cookie first.
    if (!existingArtist) res.headers.append('Set-Cookie', artistCookie(artistId, req));
    return res;
  } catch (err) {
    return internalError('uploads', err);
  }
}
