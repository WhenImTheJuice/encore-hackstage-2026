/** Public artist page: photo, banner, songs (full), platform links, upcoming concerts. */
import { query } from '@/server/db/client';
import {
  currentVoterId,
  isUuid,
  linkCard,
  mediaUrl,
  showView,
  trackCard,
  TRACK_CARD_JOIN,
  TRACK_CARD_SQL,
  type LinkRow,
  type ShowRow,
  type TrackCardRow,
} from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { linksForTracks } from '@/server/encore/library';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artists:public', async () => {
    const limited = enforceRateLimit(req, 'artists:public', 180, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    if (!isUuid(id)) throw new HttpError(404, 'Artistul nu există.');
    const a = await query<{ id: string; stage_name: string; bio: string | null; avatar_key: string | null; banner_key: string | null }>(
      'SELECT id, stage_name, bio, avatar_key, banner_key FROM artists WHERE id = $1',
      [id],
    );
    const artist = a.rows[0];
    if (!artist) throw new HttpError(404, 'Artistul nu există.');

    const [tracks, links, shows, votes] = await Promise.all([
      query<TrackCardRow & { votes: number }>(
        `SELECT ${TRACK_CARD_SQL}, (SELECT count(*)::int FROM votes v WHERE v.track_id = t.id) AS votes
           FROM tracks t ${TRACK_CARD_JOIN}
          WHERE t.artist_id = $1 AND t.status = 'ready' AND t.moderation = 'approved'
          ORDER BY votes DESC, t.created_at DESC`,
        [id],
      ),
      query<LinkRow>(
        `SELECT l.*, ar.stage_name FROM artist_links l JOIN artists ar ON ar.id = l.artist_id
          WHERE l.artist_id = $1 AND l.track_id IS NULL ORDER BY l.created_at DESC`,
        [id],
      ),
      query<ShowRow>(
        `SELECT id, starts_on, city, venue, ticket_url FROM artist_shows
          WHERE artist_id = $1 AND starts_on >= current_date ORDER BY starts_on LIMIT 12`,
        [id],
      ),
      query<{ n: number }>('SELECT count(*)::int AS n FROM votes v JOIN tracks t ON t.id = v.track_id WHERE t.artist_id = $1', [id]),
    ]);

    const embeds = await linksForTracks(tracks.rows.map((t) => t.id));
    const voterId = await currentVoterId(req);
    let saved: string[] = [];
    if (voterId) {
      const s = await query<{ ref: string }>(
        `SELECT COALESCE(pi.track_id, pi.link_id)::text AS ref FROM playlist_items pi
           JOIN playlists p ON p.id = pi.playlist_id WHERE p.voter_id = $1 AND p.is_favorites`,
        [voterId],
      );
      saved = s.rows.map((r) => r.ref);
    }

    return jsonOk({
      artist: {
        id: artist.id,
        name: artist.stage_name,
        bio: artist.bio ?? '',
        avatarUrl: await mediaUrl(artist.avatar_key),
        bannerUrl: await mediaUrl(artist.banner_key),
        votes: votes.rows[0]?.n ?? 0,
      },
      tracks: await Promise.all(
        tracks.rows.map(async (t) => ({ ...(await trackCard(t)), votes: t.votes, embed: embeds.get(t.id) ?? null })),
      ),
      links: links.rows.map(linkCard),
      shows: shows.rows.map(showView),
      saved,
    });
  });
}
