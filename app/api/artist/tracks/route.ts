/**
 * GET /api/artist/tracks : the tracks this browser owns (signed `hs_artist_tracks` cookie set at upload).
 * Encore's artist home needs a list; the backend only had per-track detail.
 */
import { query } from '@/server/db/client';
import { currentArtistId, mediaUrl } from '@/server/encore/common';
import { getArtistTrackIdsFromCookie } from '@/server/security/auth';
import { enforceRateLimit, internalError, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Row {
  id: string;
  title: string;
  stage_name: string;
  source_kind: string;
  status: string;
  moderation: string;
  is_seed: boolean;
  created_at: Date;
  genre: string | null;
  qualified: number;
  votes: number;
  cover_key: string | null;
  edited_at: Date | null;
  saves: number;
}

export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'artist:tracks', 120, 60_000);
  if (limited) return limited;
  const ids = getArtistTrackIdsFromCookie(req);
  try {
    const artistId = await currentArtistId(req);
    if (ids.length === 0 && !artistId) return jsonOk({ tracks: [] });
    const { rows } = await query<Row>(
      `SELECT t.id, t.title, a.stage_name, t.source_kind, t.status, t.moderation, t.is_seed, t.created_at, t.cover_key,
              t.edited_at, (SELECT count(*)::int FROM playlist_items pi WHERE pi.track_id = t.id) AS saves,
              COALESCE(an.manual_genre_override, an.genre) AS genre,
              (SELECT count(*)::int FROM listens l WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL) AS qualified,
              (SELECT count(*)::int FROM votes v WHERE v.track_id = t.id) AS votes
         FROM tracks t
         JOIN artists a ON a.id = t.artist_id
         LEFT JOIN analyses an ON an.sha256 = t.sha256
        WHERE t.id = ANY($1::uuid[]) OR t.artist_id = $2
        ORDER BY t.created_at DESC`,
      [ids, artistId],
    );
    const covers = await Promise.all(rows.map((r) => mediaUrl(r.cover_key)));
    return jsonOk({
      tracks: rows.map((r, i) => ({
        coverUrl: covers[i],
        editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
        saves: r.saves,
        id: r.id,
        title: r.title,
        artistName: r.stage_name,
        sourceKind: r.source_kind,
        status: r.status,
        moderation: r.moderation,
        isSeed: r.is_seed,
        createdAt: new Date(r.created_at).toISOString(),
        genre: r.genre,
        qualifiedListens: r.qualified,
        votes: r.votes,
      })),
    });
  } catch (err) {
    return internalError('artist:tracks', err);
  }
}
