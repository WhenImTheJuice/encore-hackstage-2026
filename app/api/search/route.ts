/**
 * Universal Fan Search (`GET /api/search?q=&genre=&mood=&type=all|tracks|artists`).
 *
 * Strictly queries `status = 'ready' AND moderation = 'approved'` tracks, their artists,
 * and standalone platform links (`artist_links`), signing media URLs via `mediaUrl`.
 */
import { query } from '@/server/db/client';
import {
  currentVoterId,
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
import {
  GENRES,
  GENRE_LABELS,
  isGenre,
  isMood,
  MOODS,
  MOOD_LABELS,
  type Genre,
  type Mood,
} from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type SearchType = 'all' | 'tracks' | 'artists';

function isSearchType(value: string): value is SearchType {
  return value === 'all' || value === 'tracks' || value === 'artists';
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

function foldAscii(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ăâ]/gi, 'a')
    .replace(/î/gi, 'i')
    .replace(/[șş]/gi, 's')
    .replace(/[țţ]/gi, 't')
    .toLowerCase();
}

function matchingTaxonomyKeys(rawQuery: string): { genres: Genre[]; moods: Mood[] } {
  if (!rawQuery) return { genres: [], moods: [] };
  const needle = foldAscii(rawQuery);
  if (needle.length < 2) return { genres: [], moods: [] };

  const genres = GENRES.filter(
    (g) => g.includes(needle) || foldAscii(GENRE_LABELS[g]).includes(needle),
  );
  const moods = MOODS.filter(
    (m) => m.includes(needle) || foldAscii(MOOD_LABELS[m]).includes(needle),
  );
  return { genres, moods };
}

interface SearchArtistSqlRow {
  id: string;
  stage_name: string;
  avatar_key: string | null;
  song_count: number;
  follower_count: number;
}

export async function GET(req: Request): Promise<Response> {
  return handle('search:get', async () => {
    const limited = enforceRateLimit(req, 'search:get', 120, 60_000);
    if (limited) return limited;

    const url = new URL(req.url);
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
    const rawGenre = url.searchParams.get('genre')?.trim() || null;
    const rawMood = url.searchParams.get('mood')?.trim() || null;
    const rawType = (url.searchParams.get('type') ?? 'all').trim();

    if (rawGenre !== null && !isGenre(rawGenre)) {
      throw new HttpError(400, 'Gen invalid.');
    }
    if (rawMood !== null && !isMood(rawMood)) {
      throw new HttpError(400, 'Stare invalidă.');
    }
    if (!isSearchType(rawType)) {
      throw new HttpError(400, 'Filtru de căutare invalid.');
    }

    const genre: Genre | null = rawGenre;
    const mood: Mood | null = rawMood;
    const type: SearchType = rawType;
    const likePattern = q.length > 0 ? `%${escapeLike(q)}%` : null;
    const exactQuery = q.length > 0 ? q : null;
    const { genres: labelGenres, moods: labelMoods } = matchingTaxonomyKeys(q);

    const voterId = await currentVoterId(req);

    const [voterState, tracksRes, linksRes, artistsRes] = await Promise.all([
      voterId
        ? Promise.all([
            query<{ ref: string }>(
              `SELECT COALESCE(pi.track_id, pi.link_id)::text AS ref
                 FROM playlist_items pi
                 JOIN playlists p ON p.id = pi.playlist_id
                WHERE p.voter_id = $1 AND p.is_favorites = true`,
              [voterId],
            ),
            query<{ artist_id: string }>(
              `SELECT artist_id::text AS artist_id
                 FROM artist_follows
                WHERE voter_id = $1
                ORDER BY created_at DESC`,
              [voterId],
            ),
          ])
        : Promise.resolve([
            { rows: [] as Array<{ ref: string }> },
            { rows: [] as Array<{ artist_id: string }> },
          ] as const),

      type === 'all' || type === 'tracks'
        ? query<TrackCardRow & { votes: number }>(
            `SELECT ${TRACK_CARD_SQL},
                    (SELECT count(*)::int FROM votes v WHERE v.track_id = t.id) AS votes
               FROM tracks t ${TRACK_CARD_JOIN}
              WHERE t.status = 'ready'
                AND t.moderation = 'approved'
                AND ($1::text IS NULL OR COALESCE(an.manual_genre_override, an.genre) = $1 OR an.secondary_genre = $1)
                AND ($2::text IS NULL OR COALESCE(an.moods, '[]'::jsonb) @> jsonb_build_array($2::text))
                AND (
                  $3::text IS NULL
                  OR ar.stage_name ILIKE $3 ESCAPE '\\'
                  OR t.title ILIKE $3 ESCAPE '\\'
                  OR COALESCE(t.artist_tags::text, '') ILIKE $3 ESCAPE '\\'
                  OR COALESCE(an.manual_genre_override, an.genre, '') ILIKE $3 ESCAPE '\\'
                  OR COALESCE(an.moods::text, '') ILIKE $3 ESCAPE '\\'
                  OR (cardinality($4::text[]) > 0 AND (
                    COALESCE(an.manual_genre_override, an.genre) = ANY($4::text[])
                    OR an.secondary_genre = ANY($4::text[])
                  ))
                  OR (cardinality($5::text[]) > 0 AND EXISTS (
                    SELECT 1
                      FROM jsonb_array_elements_text(COALESCE(an.moods, '[]'::jsonb)) AS m
                     WHERE m = ANY($5::text[])
                  ))
                )
              ORDER BY
                CASE
                  WHEN $6::text IS NOT NULL AND lower(t.title) = lower($6) THEN 0
                  WHEN $6::text IS NOT NULL AND lower(t.title) LIKE lower($6) || '%' THEN 1
                  WHEN $6::text IS NOT NULL AND lower(ar.stage_name) LIKE lower($6) || '%' THEN 2
                  ELSE 3
                END,
                votes DESC,
                t.created_at DESC
              LIMIT 40`,
            [genre, mood, likePattern, labelGenres, labelMoods, exactQuery],
          )
        : Promise.resolve({ rows: [] as Array<TrackCardRow & { votes: number }> }),

      (type === 'all' || type === 'tracks') && genre === null && mood === null
        ? query<LinkRow>(
            `SELECT l.*, ar.stage_name
               FROM artist_links l
               JOIN artists ar ON ar.id = l.artist_id
              WHERE l.track_id IS NULL
                AND (
                  $1::text IS NULL
                  OR l.title ILIKE $1 ESCAPE '\\'
                  OR ar.stage_name ILIKE $1 ESCAPE '\\'
                  OR COALESCE(l.author, '') ILIKE $1 ESCAPE '\\'
                  OR l.platform ILIKE $1 ESCAPE '\\'
                )
              ORDER BY l.created_at DESC
              LIMIT 24`,
            [likePattern],
          )
        : Promise.resolve({ rows: [] as LinkRow[] }),

      type === 'all' || type === 'artists'
        ? query<SearchArtistSqlRow>(
            `SELECT ar.id,
                    ar.stage_name,
                    ar.avatar_key,
                    (
                      (SELECT count(*)::int FROM tracks t2
                        WHERE t2.artist_id = ar.id AND t2.status = 'ready' AND t2.moderation = 'approved')
                      + (SELECT count(*)::int FROM artist_links l2
                          WHERE l2.artist_id = ar.id AND l2.track_id IS NULL)
                    )::int AS song_count,
                    (SELECT count(*)::int FROM artist_follows af WHERE af.artist_id = ar.id)::int AS follower_count
               FROM artists ar
              WHERE (
                EXISTS (
                  SELECT 1
                    FROM tracks t
                    LEFT JOIN analyses an ON an.sha256 = t.sha256
                   WHERE t.artist_id = ar.id
                     AND t.status = 'ready'
                     AND t.moderation = 'approved'
                     AND ($1::text IS NULL OR COALESCE(an.manual_genre_override, an.genre) = $1 OR an.secondary_genre = $1)
                     AND ($2::text IS NULL OR COALESCE(an.moods, '[]'::jsonb) @> jsonb_build_array($2::text))
                     AND (
                       $3::text IS NULL
                       OR ar.stage_name ILIKE $3 ESCAPE '\\'
                       OR t.title ILIKE $3 ESCAPE '\\'
                       OR COALESCE(t.artist_tags::text, '') ILIKE $3 ESCAPE '\\'
                       OR COALESCE(an.manual_genre_override, an.genre, '') ILIKE $3 ESCAPE '\\'
                       OR COALESCE(an.moods::text, '') ILIKE $3 ESCAPE '\\'
                       OR (cardinality($4::text[]) > 0 AND (
                         COALESCE(an.manual_genre_override, an.genre) = ANY($4::text[])
                         OR an.secondary_genre = ANY($4::text[])
                       ))
                       OR (cardinality($5::text[]) > 0 AND EXISTS (
                         SELECT 1
                           FROM jsonb_array_elements_text(COALESCE(an.moods, '[]'::jsonb)) AS m
                          WHERE m = ANY($5::text[])
                       ))
                     )
                )
                OR (
                  $1::text IS NULL
                  AND $2::text IS NULL
                  AND EXISTS (
                    SELECT 1
                      FROM artist_links l
                     WHERE l.artist_id = ar.id
                       AND l.track_id IS NULL
                       AND (
                         $3::text IS NULL
                         OR ar.stage_name ILIKE $3 ESCAPE '\\'
                         OR l.title ILIKE $3 ESCAPE '\\'
                         OR COALESCE(l.author, '') ILIKE $3 ESCAPE '\\'
                       )
                  )
                )
              )
              ORDER BY
                CASE
                  WHEN $6::text IS NOT NULL AND lower(ar.stage_name) = lower($6) THEN 0
                  WHEN $6::text IS NOT NULL AND lower(ar.stage_name) LIKE lower($6) || '%' THEN 1
                  ELSE 2
                END,
                follower_count DESC,
                song_count DESC,
                ar.stage_name ASC
              LIMIT 24`,
            [genre, mood, likePattern, labelGenres, labelMoods, exactQuery],
          )
        : Promise.resolve({ rows: [] as SearchArtistSqlRow[] }),
    ]);

    const artistIds = artistsRes.rows.map((a) => a.id);
    const [embeds, nextShowsRes] = await Promise.all([
      linksForTracks(tracksRes.rows.map((t) => t.id)),
      artistIds.length > 0
        ? query<ShowRow & { artist_id: string }>(
            `SELECT DISTINCT ON (artist_id) id, artist_id, starts_on, city, venue, ticket_url
               FROM artist_shows
              WHERE artist_id = ANY($1::uuid[])
                AND starts_on >= current_date
              ORDER BY artist_id, starts_on ASC, city ASC`,
            [artistIds],
          )
        : Promise.resolve({ rows: [] as Array<ShowRow & { artist_id: string }> }),
    ]);

    const nextShowByArtist = new Map<string, ReturnType<typeof showView>>();
    for (const row of nextShowsRes.rows) {
      nextShowByArtist.set(row.artist_id, showView(row));
    }

    const [artists, tracks] = await Promise.all([
      Promise.all(
        artistsRes.rows.map(async (a) => ({
          id: a.id,
          name: a.stage_name,
          avatarUrl: await mediaUrl(a.avatar_key),
          songCount: Number(a.song_count ?? 0),
          followerCount: Number(a.follower_count ?? 0),
          nextShow: nextShowByArtist.get(a.id) ?? null,
        })),
      ),
      Promise.all(
        tracksRes.rows.map(async (t) => ({
          ...(await trackCard(t)),
          votes: Number(t.votes ?? 0),
          embed: embeds.get(t.id) ?? null,
        })),
      ),
    ]);

    const links = linksRes.rows.map(linkCard);
    const saved = voterState[0].rows.map((r) => r.ref);
    const following = voterState[1].rows.map((r) => r.artist_id);

    return jsonOk({
      artists,
      tracks,
      links,
      saved,
      following,
    });
  });
}
