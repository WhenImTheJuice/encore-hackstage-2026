/**
 * GET /api/artist/analytics : real PostgreSQL aggregations for Artist Studio Analytics.
 *
 * Computes KPI totals, per-track performance rows, catalog & per-track 0..15s retention curves,
 * and audience breakdown (live room vs verified ticket, repeat listeners, top moods & tags).
 */
import { query } from '@/server/db/client';
import { currentArtistId, mediaUrl } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { approvalRatePct, summarizeRetention, type ListenSample } from '@/server/voting/retention';
import { isMood, type Genre, type ModerationStatus, type Mood, type TrackStatus } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface TrackAnalyticsRow {
  id: string;
  title: string;
  status: TrackStatus;
  moderation: ModerationStatus;
  cover_key: string | null;
  duration_s: number | null;
  hook_end_s: number;
  artist_tags: unknown;
  genre: Genre | null;
  moods: unknown;
}

interface ListenAnalyticsRow {
  track_id: string;
  voter_id: string;
  data_origin: string;
  dropped_at_s: number;
  completed: boolean;
  qualified: boolean;
}

interface VoteAnalyticsRow {
  track_id: string;
  voter_id: string;
  data_origin: string;
}

interface SaveAnalyticsRow {
  track_id: string | null;
  link_id: string | null;
  voter_id: string;
  is_favorites: boolean;
}

interface StageAnalyticsRow {
  track_id: string;
  appearances: number;
  wins: number;
}

export async function GET(req: Request): Promise<Response> {
  return handle('artist:analytics', async () => {
    const limited = enforceRateLimit(req, 'artist:analytics', 60, 60_000);
    if (limited) return limited;

    const artistId = await currentArtistId(req);
    if (!artistId) throw new HttpError(401, 'Fă-ți întâi un profil de artist.');

    const [tracksRes, listensRes, votesRes, savesRes, stageRes, followersRes] = await Promise.all([
      query<TrackAnalyticsRow>(
        `SELECT t.id, t.title, t.status, t.moderation, t.cover_key, t.duration_s, t.hook_end_s,
                t.artist_tags,
                COALESCE(a.manual_genre_override, a.genre) AS genre,
                a.moods
           FROM tracks t
           LEFT JOIN analyses a ON a.sha256 = t.sha256
          WHERE t.artist_id = $1
          ORDER BY t.created_at DESC`,
        [artistId],
      ),
      query<ListenAnalyticsRow>(
        `SELECT l.track_id, l.voter_id, l.data_origin, l.dropped_at_s, l.completed,
                (l.qualified_at IS NOT NULL) AS qualified
           FROM listens l
           JOIN tracks t ON t.id = l.track_id
          WHERE t.artist_id = $1`,
        [artistId],
      ),
      query<VoteAnalyticsRow>(
        `SELECT v.track_id, v.voter_id, v.data_origin
           FROM votes v
           JOIN tracks t ON t.id = v.track_id
          WHERE t.artist_id = $1`,
        [artistId],
      ),
      query<SaveAnalyticsRow>(
        `SELECT pi.track_id, pi.link_id, p.voter_id, p.is_favorites
           FROM playlist_items pi
           JOIN playlists p ON p.id = pi.playlist_id
           LEFT JOIN tracks t ON t.id = pi.track_id
           LEFT JOIN artist_links al ON al.id = pi.link_id
          WHERE t.artist_id = $1 OR al.artist_id = $1`,
        [artistId],
      ),
      query<StageAnalyticsRow>(
        `SELECT bpo.track_id,
                count(DISTINCT bpo.poll_id)::int AS appearances,
                count(DISTINCT CASE WHEN bp.winner_track_id = bpo.track_id AND bp.status = 'closed' THEN bp.id END)::int AS wins
           FROM break_poll_options bpo
           JOIN break_polls bp ON bp.id = bpo.poll_id
           JOIN tracks t ON t.id = bpo.track_id
          WHERE t.artist_id = $1
          GROUP BY bpo.track_id`,
        [artistId],
      ),
      query<{ voter_id: string }>('SELECT voter_id FROM artist_follows WHERE artist_id = $1', [artistId]),
    ]);

    const tracks = tracksRes.rows;
    const listens = listensRes.rows;
    const votes = votesRes.rows;
    const saves = savesRes.rows;

    const followerSet = new Set<string>(followersRes.rows.map((r) => r.voter_id));
    const engagedVoters = new Set<string>(followerSet);

    // Group listens by track and compute global audience origin counts.
    const listensByTrack = new Map<string, ListenSample[]>();
    const allListenSamples: ListenSample[] = [];
    let totalQualifiedListens = 0;
    let totalCompletedListens = 0;
    let liveRoomCount = 0;
    let ticketCount = 0;

    for (const row of listens) {
      engagedVoters.add(row.voter_id);
      if (row.data_origin === 'live_room' || row.data_origin === 'seed') liveRoomCount += 1;
      else if (row.data_origin === 'ticket') ticketCount += 1;

      const sample: ListenSample = {
        droppedAtS: Number(row.dropped_at_s),
        completed: Boolean(row.completed),
        qualified: Boolean(row.qualified),
      };
      allListenSamples.push(sample);
      if (sample.qualified) totalQualifiedListens += 1;
      if (sample.completed) totalCompletedListens += 1;

      const arr = listensByTrack.get(row.track_id);
      if (arr) arr.push(sample);
      else listensByTrack.set(row.track_id, [sample]);
    }

    // Group votes by track and track voters who voted.
    const votesByTrack = new Map<string, number>();
    const votersWhoVoted = new Set<string>();
    const favVotersByTrack = new Map<string, Set<string>>();
    for (const row of votes) {
      engagedVoters.add(row.voter_id);
      votersWhoVoted.add(row.voter_id);
      votesByTrack.set(row.track_id, (votesByTrack.get(row.track_id) ?? 0) + 1);
      // Seeded demo baseline votes mirror blind-feed saves without populating playlists
      // (preserving reset-demo's zero-playlists baseline invariant).
      if (row.data_origin === 'seed') {
        let set = favVotersByTrack.get(row.track_id);
        if (!set) {
          set = new Set<string>();
          favVotersByTrack.set(row.track_id, set);
        }
        set.add(row.voter_id);
      }
    }

    // Group favorites and custom playlist saves by track and by voter (for repeat listeners).
    const playlistAddsByTrack = new Map<string, number>();
    const savedItemsByVoter = new Map<string, Set<string>>();
    let totalPlaylistAdds = 0;

    for (const row of saves) {
      engagedVoters.add(row.voter_id);
      const itemRef = row.track_id ? `track:${row.track_id}` : row.link_id ? `link:${row.link_id}` : null;
      if (itemRef) {
        let set = savedItemsByVoter.get(row.voter_id);
        if (!set) {
          set = new Set<string>();
          savedItemsByVoter.set(row.voter_id, set);
        }
        set.add(itemRef);
      }
      if (row.track_id) {
        if (row.is_favorites) {
          let set = favVotersByTrack.get(row.track_id);
          if (!set) {
            set = new Set<string>();
            favVotersByTrack.set(row.track_id, set);
          }
          set.add(row.voter_id);
        } else {
          playlistAddsByTrack.set(row.track_id, (playlistAddsByTrack.get(row.track_id) ?? 0) + 1);
          totalPlaylistAdds += 1;
        }
      }
    }

    const favsByTrack = new Map<string, number>();
    let totalFavoritesSaves = 0;
    for (const [trackId, voters] of favVotersByTrack.entries()) {
      favsByTrack.set(trackId, voters.size);
      totalFavoritesSaves += voters.size;
    }

    // Stage wins & appearances by track.
    const stageByTrack = new Map<string, { appearances: number; wins: number }>();
    let totalStageWins = 0;
    let totalStageAppearances = 0;
    for (const row of stageRes.rows) {
      const appearances = Number(row.appearances);
      const wins = Number(row.wins);
      stageByTrack.set(row.track_id, { appearances, wins });
      totalStageAppearances += appearances;
      totalStageWins += wins;
    }

    // Repeat listeners: saved >= 2 distinct items of this artist OR (voted AND follows artist).
    let repeatListenersCount = 0;
    for (const voterId of engagedVoters) {
      const savedCount = savedItemsByVoter.get(voterId)?.size ?? 0;
      const votedAndFollows = votersWhoVoted.has(voterId) && followerSet.has(voterId);
      if (savedCount >= 2 || votedAndFollows) {
        repeatListenersCount += 1;
      }
    }
    const repeatRatePct =
      engagedVoters.size === 0 ? 0 : round2((repeatListenersCount / engagedVoters.size) * 100);

    // Per-track rows, per-track retention curves, top moods, and top tags.
    const covers = await Promise.all(tracks.map((t) => mediaUrl(t.cover_key)));
    const retentionByTrack: Record<
      string,
      ReturnType<typeof summarizeRetention> & {
        completionPct: number;
        recommendedActionTrackId: string | null;
      }
    > = {};

    const moodAcc = new Map<Mood, { trackCount: number; qualifiedListens: number; votes: number }>();
    const artistTagCounts = new Map<string, number>();
    const genreTagCounts = new Map<string, number>();

    let recommendedActionTrackId: string | null = null;
    let worstScore: { completion: number; listens: number } | null = null;

    const trackRows = tracks.map((t, i) => {
      const samples = listensByTrack.get(t.id) ?? [];
      const retention = summarizeRetention(samples);
      const completedCount = samples.filter((s) => s.completed).length;
      const trackCompletionPct =
        samples.length === 0 ? 0 : round2((completedCount / samples.length) * 100);
      const qualifiedListens = retention.qualifiedListens;
      const trackVotes = votesByTrack.get(t.id) ?? 0;
      const trackApprovalPct = approvalRatePct(trackVotes, qualifiedListens);
      const favoritesSaves = favsByTrack.get(t.id) ?? 0;
      const playlistAdds = playlistAddsByTrack.get(t.id) ?? 0;
      const stage = stageByTrack.get(t.id) ?? { appearances: 0, wins: 0 };
      const durationS = t.duration_s === null ? Number(t.hook_end_s) : Number(t.duration_s);

      retentionByTrack[t.id] = {
        ...retention,
        completionPct: trackCompletionPct,
        recommendedActionTrackId: t.id,
      };

      if (samples.length > 0) {
        if (
          !worstScore ||
          trackCompletionPct < worstScore.completion ||
          (trackCompletionPct === worstScore.completion && samples.length > worstScore.listens)
        ) {
          worstScore = { completion: trackCompletionPct, listens: samples.length };
          recommendedActionTrackId = t.id;
        }
      }

      if (Array.isArray(t.moods)) {
        for (const rawMood of t.moods) {
          if (!isMood(rawMood)) continue;
          const entry = moodAcc.get(rawMood) ?? { trackCount: 0, qualifiedListens: 0, votes: 0 };
          entry.trackCount += 1;
          entry.qualifiedListens += qualifiedListens;
          entry.votes += trackVotes;
          moodAcc.set(rawMood, entry);
        }
      }

      if (Array.isArray(t.artist_tags)) {
        for (const rawTag of t.artist_tags) {
          if (typeof rawTag !== 'string') continue;
          const clean = rawTag.trim().toLowerCase();
          if (!clean) continue;
          artistTagCounts.set(clean, (artistTagCounts.get(clean) ?? 0) + 1);
        }
      }
      if (t.genre) {
        genreTagCounts.set(t.genre, (genreTagCounts.get(t.genre) ?? 0) + 1);
      }

      return {
        trackId: t.id,
        title: t.title,
        genre: t.genre,
        status: t.status,
        moderation: t.moderation,
        coverUrl: covers[i] ?? null,
        listens: qualifiedListens,
        qualifiedListens,
        votes: trackVotes,
        approvalPct: trackApprovalPct,
        approvalRatePct: trackApprovalPct,
        favoritesSaves,
        playlistAdds,
        completionRatePct: trackCompletionPct,
        stageWins: stage.wins,
        stageAppearances: stage.appearances,
        durationS,
      };
    });

    const overallCompletionPct =
      allListenSamples.length === 0
        ? 0
        : round2((totalCompletedListens / allListenSamples.length) * 100);
    const retentionAllBase = summarizeRetention(allListenSamples);
    const retentionAll = {
      ...retentionAllBase,
      completionPct: overallCompletionPct,
      recommendedActionTrackId,
    };

    const topMoods = [...moodAcc.entries()]
      .map(([mood, stats]) => ({
        mood,
        count: totalQualifiedListens > 0 ? stats.qualifiedListens : stats.trackCount,
        approvalPct: approvalRatePct(stats.votes, stats.qualifiedListens),
      }))
      .sort((a, b) => b.approvalPct - a.approvalPct || b.count - a.count)
      .slice(0, 5);

    const tagSource = artistTagCounts.size > 0 ? artistTagCounts : genreTagCounts;
    const topTags = [...tagSource.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, 5);

    return jsonOk({
      kpis: {
        totalListens: totalQualifiedListens,
        favoritesSaves: totalFavoritesSaves,
        playlistAdds: totalPlaylistAdds,
        completionRatePct: overallCompletionPct,
        stageWins: totalStageWins,
        stageAppearances: totalStageAppearances,
        followers: followerSet.size,
      },
      tracks: trackRows,
      retentionAll,
      retentionByTrack,
      audience: {
        liveRoomCount,
        ticketCount,
        repeatListenersCount,
        repeatRatePct,
        topMoods,
        topTags,
      },
    });
  });
}
