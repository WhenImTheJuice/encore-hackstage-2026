import type { QueryResultRow } from 'pg';
import { suggestBreakPoll, type BreakCandidateTrack } from '@/server/analysis/break-curator';
import { scoreTrack } from '@/server/analysis/scoring';
import { query } from '@/server/db/client';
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

/** POST /api/dj/break-polls/suggest : AI Bridge Curator (3-4 options + mandatory Wildcard Emergent). */
export async function POST(req: Request): Promise<Response> {
  return guarded('dj.break-polls.suggest', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-suggest', 20, 60_000);
    if (limited) return limited;

    const parsed = await parseJsonBody(req, SuggestBreakPollRequestSchema, { maxBytes: 16 * 1024 });
    if (!parsed.ok) return parsed.response;

    const { rows } = await query<CandidateTrackRow>(
      `SELECT t.id AS track_id,
              t.title,
              ar.stage_name,
              ar.is_signed,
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
    );

    if (rows.length < 3) {
      throw new ServiceError(
        409,
        'conflict',
        `Sunt necesare minim 3 piese aprobate și analizate pentru sugestia AI (disponibile: ${rows.length}).`,
      );
    }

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
      };
    });

    const suggestion = await suggestBreakPoll({
      stageName: parsed.data.stageName,
      outgoingVibe: parsed.data.outgoingVibe,
      incomingVibe: parsed.data.incomingVibe,
      optionCount: parsed.data.optionCount,
      candidates,
    });

    return jsonOk(SuggestBreakPollResponseSchema.parse(suggestion));
  });
}
