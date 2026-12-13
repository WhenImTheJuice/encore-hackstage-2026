/**
 * Fan Line-up: the artists whose songs you saved (Favorites or any playlist) and their next concerts,
 * soonest first. Empty for a brand-new fan; the page then shows the crowd's top as a start.
 */
import { query } from '@/server/db/client';
import { currentVoterId, mediaUrl, showView, type ShowRow } from '@/server/encore/common';
import { handle } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handle('lineup', async () => {
    const limited = enforceRateLimit(req, 'lineup:get', 180, 60_000);
    if (limited) return limited;
    const voterId = await currentVoterId(req);
    if (!voterId) return jsonOk({ artists: [], shows: [] });
    const a = await query<{ id: string; stage_name: string; avatar_key: string | null; songs: number }>(
      `SELECT ar.id, ar.stage_name, ar.avatar_key, count(DISTINCT COALESCE(pi.track_id, pi.link_id))::int AS songs
         FROM playlist_items pi
         JOIN playlists p ON p.id = pi.playlist_id AND p.voter_id = $1
         LEFT JOIN tracks t ON t.id = pi.track_id
         LEFT JOIN artist_links l ON l.id = pi.link_id
         JOIN artists ar ON ar.id = COALESCE(t.artist_id, l.artist_id)
        GROUP BY ar.id ORDER BY songs DESC, ar.stage_name`,
      [voterId],
    );
    const ids = a.rows.map((r) => r.id);
    const s = ids.length
      ? await query<ShowRow & { artist_id: string }>(
          `SELECT id, artist_id, starts_on, city, venue, ticket_url FROM artist_shows
            WHERE artist_id = ANY($1::uuid[]) AND starts_on >= current_date ORDER BY starts_on, city`,
          [ids],
        )
      : { rows: [] as Array<ShowRow & { artist_id: string }> };
    const names = new Map(a.rows.map((r) => [r.id, r.stage_name]));
    return jsonOk({
      artists: await Promise.all(
        a.rows.map(async (r) => ({
          id: r.id,
          name: r.stage_name,
          avatarUrl: await mediaUrl(r.avatar_key),
          songs: r.songs,
          shows: s.rows.filter((x) => x.artist_id === r.id).length,
        })),
      ),
      shows: s.rows.map((x) => ({ ...showView(x), artistId: x.artist_id, artistName: names.get(x.artist_id) ?? '' })),
    });
  });
}
