import type { QueryResultRow } from 'pg';
import {
  fetchRecentlyPlayedTrackIds,
  suggestBreakPoll,
  type BreakCandidateTrack,
} from '@/server/analysis/break-curator';
import { scoreTrack } from '@/server/analysis/scoring';
import { query } from '@/server/db/client';
import { getStorage } from '@/server/storage';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';
import { ServiceError } from '@/server/voting/errors';
import {
  CatalogGapSchema,
  SuggestBreakPollRequestSchema,
  SuggestBreakPollResponseSchema,
  type TriageCriteria,
} from '@/shared/contracts';
import {
  DEFAULT_CATALOG_GAPS,
  PLATFORM_LIMITS,
  isGenre,
  isMood,
  type ConfidenceLevel,
  type Genre,
  type Language,
  type Mood,
  type VocalType,
} from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CandidateTrackRow extends QueryResultRow {
  track_id: string;
  title: string;
  stage_name: string;
  is_signed: boolean;
  storage_key: string;
  duration_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  genre: Genre;
  secondary_genre: Genre | null;
  manual_genre_override: Genre | null;
  moods: unknown;
  language: Language;
  vocal: VocalType;
  confidence: ConfidenceLevel;
  distinctive: string | null;
  qualified_listens: number;
  votes: number;
}

const DEFAULT_CRITERIA: TriageCriteria = {
  genres: [],
  languages: [],
  moods: [],
  vocal: null,
  catalogGaps: DEFAULT_CATALOG_GAPS.map((g) => CatalogGapSchema.parse(g)),
};

/** POST /api/dj/break-polls/suggest : AI Bridge Curator (2-12 options, 60m anti-repeat, wildcard guarantee). */
export async function POST(req: Request): Promise<Response> {
  return guarded('dj.break-polls.suggest', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-suggest', 20, 60_000);
    if (limited) return limited;

    const parsed = await parseJsonBody(req, SuggestBreakPollRequestSchema, { maxBytes: 16 * 1024 });
    if (!parsed.ok) return parsed.response;

    const [{ rows }, recentTrackIds] = await Promise.all([
      query<CandidateTrackRow>(
        `SELECT t.id AS track_id,
                t.title,
                ar.stage_name,
                ar.is_signed,
                t.storage_key,
                t.duration_s,
                t.hook_start_s,
                t.hook_end_s,
                an.genre,
                an.secondary_genre,
                an.manual_genre_override,
                an.moods,
                an.language,
                an.vocal,
                an.confidence,
                an.distinctive,
                COALESCE(ql.qualified_listens, 0) AS qualified_listens,
                COALESCE(tv.votes, 0) AS votes
           FROM tracks t
           JOIN artists ar ON ar.id = t.artist_id
           JOIN analyses an ON an.sha256 = t.sha256
           LEFT JOIN (
             SELECT track_id, count(*) AS qualified_listens
               FROM listens
              WHERE qualified_at IS NOT NULL
              GROUP BY track_id
           ) ql ON ql.track_id = t.id
           LEFT JOIN (
             SELECT track_id, count(*) AS votes
               FROM votes
              GROUP BY track_id
           ) tv ON tv.track_id = t.id
          WHERE t.status = 'ready'
            AND t.moderation = 'approved'
          ORDER BY t.created_at DESC
          LIMIT 200`,
        [],
      ),
      fetchRecentlyPlayedTrackIds(parsed.data.stageName, 60),
    ]);

    const minRequired = Math.min(parsed.data.optionCount, 3);
    if (rows.length < minRequired) {
      throw new ServiceError(
        409,
        'conflict',
        `Sunt necesare minim ${minRequired} piese aprobate și analizate pentru sugestia AI (disponibile: ${rows.length}).`,
      );
    }

    const rowByTrackId = new Map(rows.map((r) => [r.track_id, r]));

    const candidates: BreakCandidateTrack[] = rows.map((row) => {
      const effectiveGenre: Genre = isGenre(row.manual_genre_override)
        ? row.manual_genre_override
        : row.genre;
      const validMoods = Array.isArray(row.moods)
        ? Array.from(new Set(row.moods.filter((m): m is Mood => isMood(m)))).slice(0, 3)
        : [];
      const moods: Mood[] = validMoods.length > 0 ? validMoods : ['energic'];

      const qualified = Math.max(0, Number(row.qualified_listens ?? 0));
      const votes = Math.min(qualified, Math.max(0, Number(row.votes ?? 0)));
      const wilsonScore = wilsonLowerBound(votes, qualified);

      const triage = scoreTrack(
        {
          genre: row.genre,
          secondary_genre: row.secondary_genre,
          manual_genre_override: row.manual_genre_override,
          moods,
          language: row.language,
          vocal: row.vocal,
          confidence: row.confidence,
        },
        DEFAULT_CRITERIA,
      );

      return {
        trackId: row.track_id,
        title: row.title,
        artistName: row.stage_name,
        genre: effectiveGenre,
        moods,
        wilsonScore,
        isUnsigned: !row.is_signed,
        catalogGapMatched: triage.matchedCatalogGaps.length > 0,
        distinctive: row.distinctive,
        storageKey: row.storage_key,
        durationS: row.duration_s !== null ? Number(row.duration_s) : null,
      };
    });

    const suggestion = SuggestBreakPollResponseSchema.parse(
      await suggestBreakPoll({
        stageName: parsed.data.stageName,
        outgoingVibe: parsed.data.outgoingVibe,
        incomingVibe: parsed.data.incomingVibe,
        optionCount: parsed.data.optionCount,
        excludeTrackIds: Array.from(recentTrackIds),
        candidates,
      }),
    );

    const includeMedia = new URL(req.url).searchParams.get('includeMedia') === '1';
    if (!includeMedia) {
      return jsonOk(suggestion);
    }

    const storage = getStorage();
    const enrichedOptions = await Promise.all(
      suggestion.options.map(async (opt) => {
        const row = rowByTrackId.get(opt.trackId);
        let previewUrl: string | null = null;
        if (row?.storage_key) {
          try {
            previewUrl = await storage.getSignedGetUrl(
              row.storage_key,
              PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS,
            );
          } catch {
            previewUrl = null;
          }
        }
        const hookStartS = Math.max(0, Number(row?.hook_start_s ?? 0));
        const hookEndS = Math.max(hookStartS + 1, Number(row?.hook_end_s ?? hookStartS + 15));
        const durationS =
          row && row.duration_s !== null && Number(row.duration_s) > 0
            ? Number(row.duration_s)
            : null;
        return {
          ...opt,
          previewUrl,
          audioUrl: previewUrl,
          durationS,
          hookStartS,
          hookEndS,
        };
      }),
    );

    return jsonOk({ ...suggestion, options: enrichedOptions });
  });
}
