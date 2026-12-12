import { randomInt } from 'node:crypto';
import { query } from '@/server/db/client';
import { ShortlistResponseSchema } from '@/shared/contracts';
import { PLATFORM_LIMITS, type Genre, type Mood, type SourceKind } from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';
import { getMinListens, signAudioUrl } from '@/server/voting/service';
import { enforceRateLimit, guarded, jsonOk } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ShortlistRow = {
  id: string;
  title: string;
  stage_name: string;
  source_kind: SourceKind;
  storage_key: string;
  hook_start_s: number;
  hook_end_s: number;
  is_seed: boolean;
  created_at: Date;
  genre: Genre;
  moods: Mood[];
  distinctive: string | null;
  live_qualified: number;
  live_votes: number;
  all_qualified: number;
  all_votes: number;
};

type StatsRow = {
  live_total_listens: number;
  live_completed_listens: number;
  all_total_listens: number;
  all_completed_listens: number;
  approved_tracks: number;
};

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/**
 * GET /api/shortlist : PUBLIC. Top 5 approved tracks by Wilson lower bound, returned in random order.
 * Live audience tracks (data_origin IN ('live_room', 'ticket')) meeting MIN_LISTENS are strictly
 * prioritized over seed data so test votes never contaminate a live round.
 * The strict schema guarantees no vote count and no score ever leaves the server.
 */
export async function GET(req: Request): Promise<Response> {
  return guarded('shortlist', async () => {
    const limited = enforceRateLimit(req, 'shortlist', 120, 60_000);
    if (limited) return limited;

    const minListens = getMinListens();

    const [rowsRes, statsRes] = await Promise.all([
      query<ShortlistRow>(
        `SELECT t.id, t.title, ar.stage_name, t.source_kind, t.storage_key, t.hook_start_s, t.hook_end_s,
                t.is_seed, t.created_at, COALESCE(an.manual_genre_override, an.genre) AS genre, an.moods, an.distinctive,
                (SELECT count(*) FROM listens l
                  WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL AND l.data_origin IN ('live_room', 'ticket')) AS live_qualified,
                (SELECT count(*) FROM votes v
                  WHERE v.track_id = t.id AND v.data_origin IN ('live_room', 'ticket')) AS live_votes,
                (SELECT count(*) FROM listens l
                  WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL) AS all_qualified,
                (SELECT count(*) FROM votes v
                  WHERE v.track_id = t.id) AS all_votes
           FROM tracks t
           JOIN artists ar ON ar.id = t.artist_id
           JOIN analyses an ON an.sha256 = t.sha256
          WHERE t.status = 'ready' AND t.moderation = 'approved'`,
        [],
      ),
      query<StatsRow>(
        `SELECT
           (SELECT count(*) FROM listens l JOIN tracks t ON t.id = l.track_id
             WHERE t.status = 'ready' AND t.moderation = 'approved' AND l.data_origin IN ('live_room', 'ticket')) AS live_total_listens,
           (SELECT count(*) FROM listens l JOIN tracks t ON t.id = l.track_id
             WHERE t.status = 'ready' AND t.moderation = 'approved' AND l.data_origin IN ('live_room', 'ticket') AND l.completed) AS live_completed_listens,
           (SELECT count(*) FROM listens l JOIN tracks t ON t.id = l.track_id
             WHERE t.status = 'ready' AND t.moderation = 'approved') AS all_total_listens,
           (SELECT count(*) FROM listens l JOIN tracks t ON t.id = l.track_id
             WHERE t.status = 'ready' AND t.moderation = 'approved' AND l.completed) AS all_completed_listens,
           (SELECT count(*) FROM tracks WHERE status = 'ready' AND moderation = 'approved') AS approved_tracks`,
        [],
      ),
    ]);

    const liveEligible = rowsRes.rows.filter((r) => Number(r.live_qualified) >= minListens);
    const useLiveOnly = liveEligible.length > 0;
    const candidateRows = useLiveOnly ? liveEligible : rowsRes.rows;

    const ranked = candidateRows
      .map((r) => {
        const qualified = useLiveOnly ? Number(r.live_qualified) : Number(r.all_qualified);
        const rawVotes = useLiveOnly ? Number(r.live_votes) : Number(r.all_votes);
        const votes = Math.min(qualified, rawVotes);
        return { r, votes, wilson: wilsonLowerBound(votes, qualified) };
      })
      .sort(
        (x, y) =>
          y.wilson - x.wilson ||
          y.votes - x.votes ||
          x.r.created_at.getTime() - y.r.created_at.getTime() ||
          x.r.id.localeCompare(y.r.id),
      )
      .slice(0, PLATFORM_LIMITS.SHORTLIST_SIZE);

    const includesSeedData = !useLiveOnly || ranked.some(({ r }) => r.is_seed);

    const items = await Promise.all(
      shuffle(ranked).map(async ({ r }) => ({
        trackId: r.id,
        artistName: r.stage_name,
        trackTitle: r.title,
        sourceKind: r.source_kind,
        genre: r.genre,
        moods: r.moods.slice(0, 3),
        audioUrl: await signAudioUrl(r.storage_key),
        hookStartS: Number(r.hook_start_s),
        hookEndS: Number(r.hook_end_s),
        distinctive: r.distinctive,
        aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
      })),
    );

    const s = statsRes.rows[0];
    const totalListens = Number(useLiveOnly ? s?.live_total_listens ?? 0 : s?.all_total_listens ?? 0);
    const completed = Number(useLiveOnly ? s?.live_completed_listens ?? 0 : s?.all_completed_listens ?? 0);

    return jsonOk(
      ShortlistResponseSchema.parse({
        items,
        partner: {
          badge: 'Partener fictiv al rundei',
          name: 'Scena Sonora Studio Partner',
          description:
            'Partener fictiv, creat strict pentru demonstrație: oferă o sesiune de studio simbolică pentru piesele din shortlist.',
        },
        aggregateStats: {
          totalListens,
          completionRatePct: totalListens === 0 ? 0 : Math.round((completed / totalListens) * 10_000) / 100,
          totalApprovedTracks: Number(s?.approved_tracks ?? 0),
        },
      }),
      {
        headers: {
          'X-Shortlist-Data-Scope': useLiveOnly ? 'live' : 'fallback-seed',
          'X-Shortlist-Includes-Seed': String(includesSeedData),
        },
      },
    );
  });
}
