/**
 * Anonymous Fan Profile (`GET /api/fan/profile`, `PATCH /api/fan/profile`).
 *
 * Art. 9.5 privacy guarantees:
 * - Zero PII collected or passed to AI models.
 * - `displayName` is an optional 2-24 char anonymous festival handle (`null` -> `Fan #XXXX`).
 * - `recentPlays` surfaces only full-song plays of approved/ready tracks or platform links,
 *   never unvoted blind `/vote` hooks.
 */
import { z } from 'zod';
import { query } from '@/server/db/client';
import {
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
import { body, handle } from '@/server/encore/http';
import { linksForTracks } from '@/server/encore/library';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { getOrCreateVoter, withSetCookie } from '@/server/voting/http';
import {
  FAN_AVATAR_COLORS,
  GENRES,
  isGenre,
  type FanAvatarColor,
  type Genre,
} from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PatchFanProfileSchema = z
  .object({
    displayName: z
      .preprocess(
        (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
        z
          .string()
          .trim()
          .min(2, 'Handle-ul trebuie să aibă cel puțin 2 caractere.')
          .max(24, 'Handle-ul poate avea cel mult 24 de caractere.')
          .nullable(),
      )
      .optional(),
    avatarColor: z.enum(FAN_AVATAR_COLORS).optional(),
    favoriteGenres: z
      .array(z.enum(GENRES))
      .max(3, 'Poți alege cel mult 3 genuri preferate.')
      .transform((arr) => [...new Set(arr)])
      .optional(),
  })
  .strict();

function isAvatarColor(value: unknown): value is FanAvatarColor {
  return typeof value === 'string' && (FAN_AVATAR_COLORS as readonly string[]).includes(value);
}

function sanitizeFavoriteGenres(raw: unknown): Genre[] {
  if (!Array.isArray(raw)) return [];
  const out: Genre[] = [];
  for (const item of raw) {
    if (isGenre(item) && !out.includes(item)) {
      out.push(item);
      if (out.length >= 3) break;
    }
  }
  return out;
}

interface FanProfileRow {
  display_name: string | null;
  avatar_color: string;
  favorite_genres: unknown;
}

interface FollowedArtistRow {
  id: string;
  stage_name: string;
  avatar_key: string | null;
  song_count: number;
}

interface RecentHistoryRow {
  track_id: string | null;
  link_id: string | null;
  latest_played_at: Date;
}

async function buildFanProfilePayload(
  voterId: string,
  fallbackKind: 'live_room' | 'ticket',
) {
  const [
    voterRowRes,
    profileRes,
    statsRes,
    followingRes,
    recentHistoryRes,
  ] = await Promise.all([
    query<{ kind: 'live_room' | 'ticket' | 'seed' }>(
      'SELECT kind FROM voters WHERE id = $1',
      [voterId],
    ),
    query<FanProfileRow>(
      'SELECT display_name, avatar_color, favorite_genres FROM fan_profiles WHERE voter_id = $1',
      [voterId],
    ),
    query<{
      discovered: number;
      blind_votes: number;
      stage_votes: number;
      favorites: number;
      break_wins_predicted: number;
      playlists_count: number;
      following_count: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM listens l
           WHERE l.voter_id = $1 AND l.qualified_at IS NOT NULL) AS discovered,
         (SELECT count(*)::int FROM votes v
           WHERE v.voter_id = $1) AS blind_votes,
         (SELECT count(*)::int FROM break_poll_votes bpv
           WHERE bpv.voter_id = $1) AS stage_votes,
         (SELECT count(*)::int
            FROM playlist_items pi
            JOIN playlists p ON p.id = pi.playlist_id
            LEFT JOIN tracks t ON t.id = pi.track_id
            LEFT JOIN artist_links l ON l.id = pi.link_id
           WHERE p.voter_id = $1
             AND p.is_favorites = true
             AND (
               (pi.track_id IS NOT NULL AND t.status = 'ready' AND t.moderation = 'approved')
               OR (pi.link_id IS NOT NULL AND l.id IS NOT NULL)
             )) AS favorites,
         (SELECT count(DISTINCT bp.id)::int
            FROM break_polls bp
           WHERE bp.status = 'closed'
             AND bp.winner_track_id IS NOT NULL
             AND (
               EXISTS (
                 SELECT 1
                   FROM break_poll_votes bpv
                   JOIN break_poll_options bpo ON bpo.id = bpv.option_id
                  WHERE bpv.poll_id = bp.id
                    AND bpv.voter_id = $1
                    AND bpo.track_id = bp.winner_track_id
               )
               OR EXISTS (
                 SELECT 1
                   FROM votes v
                  WHERE v.voter_id = $1
                    AND v.track_id = bp.winner_track_id
                    AND v.created_at <= COALESCE(bp.closed_at, bp.ends_at, now())
               )
             )) AS break_wins_predicted,
         (SELECT count(*)::int FROM playlists p
           WHERE p.voter_id = $1 AND p.is_favorites = false) AS playlists_count,
         (SELECT count(*)::int FROM artist_follows af
           WHERE af.voter_id = $1) AS following_count`,
      [voterId],
    ),
    query<FollowedArtistRow>(
      `SELECT ar.id,
              ar.stage_name,
              ar.avatar_key,
              (
                (SELECT count(*)::int FROM tracks t2
                  WHERE t2.artist_id = ar.id AND t2.status = 'ready' AND t2.moderation = 'approved')
                + (SELECT count(*)::int FROM artist_links l2
                    WHERE l2.artist_id = ar.id AND l2.track_id IS NULL)
              )::int AS song_count
         FROM artist_follows af
         JOIN artists ar ON ar.id = af.artist_id
        WHERE af.voter_id = $1
        ORDER BY af.created_at DESC`,
      [voterId],
    ),
    query<RecentHistoryRow>(
      `SELECT ph.track_id,
              ph.link_id,
              max(ph.played_at) AS latest_played_at
         FROM play_history ph
         LEFT JOIN tracks t ON t.id = ph.track_id
         LEFT JOIN artist_links l ON l.id = ph.link_id
        WHERE ph.voter_id = $1
          AND (
            (ph.track_id IS NOT NULL AND t.status = 'ready' AND t.moderation = 'approved')
            OR (ph.link_id IS NOT NULL AND l.id IS NOT NULL)
          )
        GROUP BY ph.track_id, ph.link_id
        ORDER BY latest_played_at DESC
        LIMIT 12`,
      [voterId],
    ),
  ]);

  const kind = voterRowRes.rows[0]?.kind ?? fallbackKind;
  const profRow = profileRes.rows[0];
  const profile = {
    displayName: profRow?.display_name ?? null,
    avatarColor: isAvatarColor(profRow?.avatar_color) ? profRow.avatar_color : ('pink' as FanAvatarColor),
    favoriteGenres: sanitizeFavoriteGenres(profRow?.favorite_genres),
  };

  const s = statsRes.rows[0];
  const discovered = Number(s?.discovered ?? 0);
  const blindVotes = Number(s?.blind_votes ?? 0);
  const stageVotes = Number(s?.stage_votes ?? 0);
  const votes = blindVotes + stageVotes;
  const favorites = Number(s?.favorites ?? 0);
  const breakWinsPredicted = Number(s?.break_wins_predicted ?? 0);
  const playlistsCount = Number(s?.playlists_count ?? 0);
  const followingCount = Number(s?.following_count ?? 0);

  const badges = [
    { id: 'first_wave', unlocked: discovered >= 5 },
    { id: 'taste_formed', unlocked: favorites >= 3 },
    { id: 'live_stage', unlocked: kind === 'ticket' && stageVotes >= 1 },
    { id: 'early_scout', unlocked: breakWinsPredicted >= 1 },
    { id: 'curator', unlocked: playlistsCount >= 1 },
    { id: 'supporter', unlocked: followingCount >= 3 },
  ];

  const followedIds = followingRes.rows.map((r) => r.id);
  const recentTrackIds = recentHistoryRes.rows
    .map((r) => r.track_id)
    .filter((id): id is string => typeof id === 'string');
  const recentLinkIds = recentHistoryRes.rows
    .map((r) => r.link_id)
    .filter((id): id is string => typeof id === 'string');

  const [nextShowsRes, recentTracksRes, recentLinksRes, embeds] = await Promise.all([
    followedIds.length > 0
      ? query<ShowRow & { artist_id: string }>(
          `SELECT DISTINCT ON (artist_id) id, artist_id, starts_on, city, venue, ticket_url
             FROM artist_shows
            WHERE artist_id = ANY($1::uuid[])
              AND starts_on >= current_date
            ORDER BY artist_id, starts_on ASC, city ASC`,
          [followedIds],
        )
      : Promise.resolve({ rows: [] as Array<ShowRow & { artist_id: string }> }),
    recentTrackIds.length > 0
      ? query<TrackCardRow & { votes: number }>(
          `SELECT ${TRACK_CARD_SQL},
                  (SELECT count(*)::int FROM votes v WHERE v.track_id = t.id) AS votes
             FROM tracks t ${TRACK_CARD_JOIN}
            WHERE t.id = ANY($1::uuid[])
              AND t.status = 'ready'
              AND t.moderation = 'approved'`,
          [recentTrackIds],
        )
      : Promise.resolve({ rows: [] as Array<TrackCardRow & { votes: number }> }),
    recentLinkIds.length > 0
      ? query<LinkRow>(
          `SELECT l.*, ar.stage_name
             FROM artist_links l
             JOIN artists ar ON ar.id = l.artist_id
            WHERE l.id = ANY($1::uuid[])`,
          [recentLinkIds],
        )
      : Promise.resolve({ rows: [] as LinkRow[] }),
    linksForTracks(recentTrackIds),
  ]);

  const nextShowByArtist = new Map<string, ReturnType<typeof showView>>();
  for (const row of nextShowsRes.rows) {
    nextShowByArtist.set(row.artist_id, showView(row));
  }

  const following = await Promise.all(
    followingRes.rows.map(async (r) => ({
      id: r.id,
      name: r.stage_name,
      avatarUrl: await mediaUrl(r.avatar_key),
      songCount: Number(r.song_count ?? 0),
      nextShow: nextShowByArtist.get(r.id) ?? null,
    })),
  );

  const trackCardsMap = new Map<string, Awaited<ReturnType<typeof trackCard>> & { votes: number; embed: ReturnType<typeof linkCard> | null }>();
  await Promise.all(
    recentTracksRes.rows.map(async (r) => {
      trackCardsMap.set(r.id, {
        ...(await trackCard(r)),
        votes: Number(r.votes ?? 0),
        embed: embeds.get(r.id) ?? null,
      });
    }),
  );

  const linkCardsMap = new Map<string, ReturnType<typeof linkCard>>();
  for (const r of recentLinksRes.rows) {
    linkCardsMap.set(r.id, linkCard(r));
  }

  const recentPlays: Array<
    (Awaited<ReturnType<typeof trackCard>> & { votes: number; embed: ReturnType<typeof linkCard> | null })
    | ReturnType<typeof linkCard>
  > = [];

  for (const h of recentHistoryRes.rows) {
    if (h.track_id) {
      const card = trackCardsMap.get(h.track_id);
      if (card) recentPlays.push(card);
    } else if (h.link_id) {
      const card = linkCardsMap.get(h.link_id);
      if (card) recentPlays.push(card);
    }
  }

  return {
    voterId,
    shortId: voterId.slice(0, 4).toUpperCase(),
    kind,
    profile,
    stats: {
      discovered,
      votes,
      favorites,
      breakWinsPredicted,
      playlistsCount,
      followingCount,
    },
    badges,
    following,
    recentPlays,
  };
}

export async function GET(req: Request): Promise<Response> {
  return handle('fan:profile:get', async () => {
    const limited = enforceRateLimit(req, 'fan:profile:get', 120, 60_000);
    if (limited) return limited;

    const voter = await getOrCreateVoter(req);
    const payload = await buildFanProfilePayload(voter.voterId, voter.dataOrigin);
    return withSetCookie(jsonOk(payload), voter.setCookie);
  });
}

export async function PATCH(req: Request): Promise<Response> {
  return handle('fan:profile:patch', async () => {
    const limited = enforceRateLimit(req, 'fan:profile:patch', 60, 60_000);
    if (limited) return limited;

    const voter = await getOrCreateVoter(req);
    const input = await body(req, PatchFanProfileSchema);

    const existingRes = await query<FanProfileRow>(
      'SELECT display_name, avatar_color, favorite_genres FROM fan_profiles WHERE voter_id = $1',
      [voter.voterId],
    );
    const existing = existingRes.rows[0];

    const nextDisplayName =
      input.displayName !== undefined ? input.displayName : (existing?.display_name ?? null);
    const nextAvatarColor: FanAvatarColor =
      input.avatarColor !== undefined
        ? input.avatarColor
        : isAvatarColor(existing?.avatar_color)
          ? existing.avatar_color
          : 'pink';
    const nextFavoriteGenres: Genre[] =
      input.favoriteGenres !== undefined
        ? input.favoriteGenres
        : sanitizeFavoriteGenres(existing?.favorite_genres);

    await query(
      `INSERT INTO fan_profiles (voter_id, display_name, avatar_color, favorite_genres, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, now())
       ON CONFLICT (voter_id) DO UPDATE
         SET display_name    = EXCLUDED.display_name,
             avatar_color    = EXCLUDED.avatar_color,
             favorite_genres = EXCLUDED.favorite_genres,
             updated_at      = now()`,
      [voter.voterId, nextDisplayName, nextAvatarColor, JSON.stringify(nextFavoriteGenres)],
    );

    const payload = await buildFanProfilePayload(voter.voterId, voter.dataOrigin);
    return withSetCookie(jsonOk(payload), voter.setCookie);
  });
}
