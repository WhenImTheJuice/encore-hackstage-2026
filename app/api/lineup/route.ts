/**
 * Fan Line-up: merges artists whose songs the fan saved (Favorites or any playlist)
 * WITH artists followed via `artist_follows`, plus all their upcoming concerts soonest first.
 * Empty for a brand-new fan; `/shortlist` then displays the crowd's top 5 as a start.
 */
import { query } from '@/server/db/client';
import { currentVoterId, mediaUrl, showView, type ShowRow } from '@/server/encore/common';
import { handle } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface LineupArtistSqlRow {
  id: string;
  stage_name: string;
  avatar_key: string | null;
  songs: number;
  is_followed: boolean;
}

export async function GET(req: Request): Promise<Response> {
  return handle('lineup', async () => {
    const limited = enforceRateLimit(req, 'lineup:get', 180, 60_000);
    if (limited) return limited;
    const voterId = await currentVoterId(req);
    if (!voterId) return jsonOk({ artists: [], shows: [] });

    const a = await query<LineupArtistSqlRow>(
      `WITH saved_counts AS (
         SELECT COALESCE(t.artist_id, l.artist_id) AS artist_id,
                count(DISTINCT COALESCE(pi.track_id, pi.link_id))::int AS saved_songs
           FROM playlist_items pi
           JOIN playlists p ON p.id = pi.playlist_id AND p.voter_id = $1
           LEFT JOIN tracks t ON t.id = pi.track_id
           LEFT JOIN artist_links l ON l.id = pi.link_id
          WHERE COALESCE(t.artist_id, l.artist_id) IS NOT NULL
          GROUP BY 1
       ),
       followed AS (
         SELECT artist_id, created_at
           FROM artist_follows
          WHERE voter_id = $1
       ),
       combined_ids AS (
         SELECT artist_id FROM saved_counts
         UNION
         SELECT artist_id FROM followed
       )
       SELECT ar.id,
              ar.stage_name,
              ar.avatar_key,
              COALESCE(sc.saved_songs, 0)::int AS songs,
              (f.artist_id IS NOT NULL) AS is_followed
         FROM combined_ids c
         JOIN artists ar ON ar.id = c.artist_id
         LEFT JOIN saved_counts sc ON sc.artist_id = ar.id
         LEFT JOIN followed f ON f.artist_id = ar.id
        ORDER BY COALESCE(sc.saved_songs, 0) DESC, (f.artist_id IS NOT NULL) DESC, ar.stage_name ASC`,
      [voterId],
    );

    const ids = a.rows.map((r) => r.id);
    const s = ids.length
      ? await query<ShowRow & { artist_id: string }>(
          `SELECT id, artist_id, starts_on, city, venue, ticket_url
             FROM artist_shows
            WHERE artist_id = ANY($1::uuid[])
              AND starts_on >= current_date
            ORDER BY starts_on, city`,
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
          songs: Number(r.songs ?? 0),
          shows: s.rows.filter((x) => x.artist_id === r.id).length,
          following: Boolean(r.is_followed),
        })),
      ),
      shows: s.rows.map((x) => ({
        ...showView(x),
        artistId: x.artist_id,
        artistName: names.get(x.artist_id) ?? '',
      })),
    });
  });
}
