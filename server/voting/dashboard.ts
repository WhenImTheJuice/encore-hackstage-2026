/**
 * Dashboard read model: filter parsing, analysis view mapping and the scored track listing
 * shared by /api/dashboard/tracks and /api/dashboard/export. Parameterised SQL only.
 */
import { z } from 'zod';
import { query } from '@/server/db/client';
import type { AnalysisRow } from '@/server/db/queries';
import { mediaUrl } from '@/server/encore/common';
import { scoreTrack } from '@/server/analysis/scoring';
import { getEnv } from '@/server/env';
import {
  CatalogGapSchema,
  DataOriginSchema,
  GenreSchema,
  LanguageSchema,
  ModerationStatusSchema,
  MoodSchema,
  SourceKindSchema,
  VocalTypeSchema,
  type AnalysisView,
  type DashboardTrackItem,
  type TriageCriteria,
} from '@/shared/contracts';
import {
  DATA_ORIGINS,
  DEFAULT_CATALOG_GAPS,
  PLATFORM_LIMITS,
  type DataOrigin,
  type SourceKind,
} from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';
import { medianRetentionSeconds, type ListenSample } from './retention';
import { signAudioUrl } from './service';

const MAX_ROWS = 2000;

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

export const DashboardFiltersSchema = z.object({
  sourceKind: z.union([z.literal('all'), SourceKindSchema]).default('all'),
  dataOrigin: z.union([z.literal('all'), DataOriginSchema]).default('all'),
  mode: z.enum(['unsorted', 'triaged']).default('unsorted'),
  moderation: z.union([z.literal('all'), ModerationStatusSchema]).optional(),
  criteria: z
    .object({
      genres: z.array(GenreSchema).max(14).default([]),
      languages: z.array(LanguageSchema).max(5).default([]),
      moods: z.array(MoodSchema).max(6).default([]),
      vocal: VocalTypeSchema.nullable().optional(),
      catalogGaps: z.array(CatalogGapSchema).max(30).optional(),
    })
    .optional(),
  catalogGaps: z.array(CatalogGapSchema).max(30).optional(),
  limit: z.number().int().min(1).max(MAX_ROWS).default(200),
});
export type DashboardFilters = z.infer<typeof DashboardFiltersSchema>;

function csvParam(value: string | null): string[] | undefined {
  if (value === null || value.trim() === '') return undefined;
  return value.split(',').map((v) => v.trim()).filter(Boolean).slice(0, 30);
}

/** Maps GET query-string params to the same shape as the POST body (then validate with the schema). */
export function dashboardFiltersFromSearchParams(sp: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const simple = ['sourceKind', 'dataOrigin', 'mode', 'moderation'] as const;
  for (const key of simple) {
    const v = sp.get(key);
    if (v !== null && v !== '') out[key] = v;
  }
  const limit = sp.get('limit');
  if (limit !== null && limit !== '') out.limit = Number(limit);

  const criteria: Record<string, unknown> = {};
  const genres = csvParam(sp.get('genres'));
  const languages = csvParam(sp.get('languages'));
  const moods = csvParam(sp.get('moods'));
  const vocal = sp.get('vocal');
  if (genres) criteria.genres = genres;
  if (languages) criteria.languages = languages;
  if (moods) criteria.moods = moods;
  if (vocal) criteria.vocal = vocal;
  if (Object.keys(criteria).length > 0) out.criteria = criteria;

  const gaps = sp.get('catalogGaps');
  if (gaps !== null && gaps !== '') {
    if (gaps.length > 50_000) throw new RangeError('catalogGaps too large');
    out.catalogGaps = JSON.parse(gaps) as unknown;
  }
  return out;
}

/** Resolves effective triage criteria; catalog gaps fall back to the editable defaults when not supplied. */
export function resolveCriteria(filters: DashboardFilters): TriageCriteria {
  const c = filters.criteria;
  const gaps = filters.catalogGaps ?? c?.catalogGaps ?? DEFAULT_CATALOG_GAPS.map((g) => CatalogGapSchema.parse(g));
  return {
    genres: c?.genres ?? [],
    languages: c?.languages ?? [],
    moods: c?.moods ?? [],
    vocal: c?.vocal ?? null,
    catalogGaps: gaps,
  };
}

/* -------------------------------------------------------------------------- */
/* Mapping                                                                    */
/* -------------------------------------------------------------------------- */

export function analysisRowToView(row: AnalysisRow): AnalysisView {
  const override = row.manual_genre_override ?? null;
  return {
    id: row.id,
    sha256: row.sha256,
    provider: row.provider,
    model: row.model,
    genre: row.genre,
    secondary_genre: row.secondary_genre,
    moods: row.moods,
    language: row.language,
    vocal: row.vocal,
    confidence: row.confidence,
    distinctive: row.distinctive,
    strengths: row.strengths,
    gaps: row.gaps,
    mentorship_notes: row.mentorship_notes ?? [],
    content_flags: row.content_flags ?? [],
    transcript_excerpt: row.transcript_excerpt,
    candidate_hooks: row.candidate_hooks,
    ugc_captions: row.ugc_captions,
    manualGenreOverride: override,
    effectiveGenre: override ?? row.genre,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    estimatedCostUsd: row.estimated_cost_usd,
    latencyMs: row.latency_ms,
    aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
    createdAt: row.created_at.toISOString(),
  };
}

export const ANALYSIS_COLUMNS = `id, sha256, provider, model, genre, secondary_genre, manual_genre_override, moods,
  language, vocal, confidence, distinctive, strengths, gaps, mentorship_notes, content_flags,
  transcript_excerpt, candidate_hooks, ugc_captions, tokens_in, tokens_out, estimated_cost_usd,
  latency_ms, created_at`;

/* -------------------------------------------------------------------------- */
/* Listing                                                                    */
/* -------------------------------------------------------------------------- */

type TrackListRow = {
  id: string;
  title: string;
  stage_name: string;
  source_kind: SourceKind;
  status: DashboardTrackItem['status'];
  moderation: DashboardTrackItem['moderation'];
  is_seed: boolean;
  duration_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  storage_key: string;
  cover_key: string | null;
  sha256: string | null;
  created_at: Date;
};

type ListenAggRow = {
  track_id: string;
  data_origin: DataOrigin;
  dropped_at_s: number;
  completed: boolean;
  qualified: boolean;
};

type VoteAggRow = { track_id: string; data_origin: DataOrigin; votes: number };

interface OriginCounts {
  listens: number;
  qualified: number;
  votes: number;
}

function emptyCounts(): Record<DataOrigin, OriginCounts> {
  return {
    live_room: { listens: 0, qualified: 0, votes: 0 },
    ticket: { listens: 0, qualified: 0, votes: 0 },
    seed: { listens: 0, qualified: 0, votes: 0 },
  };
}

export interface DashboardListing {
  tracks: DashboardTrackItem[];
  total: number;
}

export async function listDashboardTracks(
  filters: DashboardFilters,
  opts: { signUrls: boolean; limit?: number } = { signUrls: true },
): Promise<DashboardListing> {
  const moderationFilter = filters.moderation ?? 'all';
  const includePendingOptOut =
    moderationFilter === 'pending' || (filters.mode === 'unsorted' && filters.moderation === undefined);

  const tracksRes = await query<TrackListRow>(
    `SELECT t.id, t.title, a.stage_name, t.source_kind, t.status, t.moderation, t.is_seed,
            t.duration_s, t.hook_start_s, t.hook_end_s, t.storage_key, t.cover_key, t.sha256, t.created_at
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
      WHERE t.status = 'ready'
        AND ($1::text = 'all' OR t.source_kind = $1::text)
        AND ($2::text = 'all' OR t.moderation = $2::text)
        AND (a.visible_to_ar = true OR ($3::boolean AND t.moderation = 'pending'))
      ORDER BY t.created_at DESC
      LIMIT $4`,
    [filters.sourceKind, moderationFilter, includePendingOptOut, MAX_ROWS],
  );
  const trackRows = tracksRes.rows;
  if (trackRows.length === 0) return { tracks: [], total: 0 };

  const trackIds = trackRows.map((r) => r.id);
  const shas = [...new Set(trackRows.map((r) => r.sha256).filter((s): s is string => s !== null))];

  const [analysesRes, listensRes, votesRes] = await Promise.all([
    query<AnalysisRow>(`SELECT ${ANALYSIS_COLUMNS} FROM analyses WHERE sha256 = ANY($1::text[])`, [shas]),
    query<ListenAggRow>(
      `SELECT track_id, data_origin, dropped_at_s, completed, (qualified_at IS NOT NULL) AS qualified
         FROM listens WHERE track_id = ANY($1::uuid[])`,
      [trackIds],
    ),
    query<VoteAggRow>(
      `SELECT track_id, data_origin, count(*) AS votes
         FROM votes WHERE track_id = ANY($1::uuid[]) GROUP BY track_id, data_origin`,
      [trackIds],
    ),
  ]);

  const analysisBySha = new Map(analysesRes.rows.map((a) => [a.sha256, a]));
  const listensByTrack = new Map<string, ListenAggRow[]>();
  for (const l of listensRes.rows) {
    const arr = listensByTrack.get(l.track_id);
    if (arr) arr.push(l);
    else listensByTrack.set(l.track_id, [l]);
  }
  const votesByTrack = new Map<string, VoteAggRow[]>();
  for (const v of votesRes.rows) {
    const arr = votesByTrack.get(v.track_id);
    if (arr) arr.push(v);
    else votesByTrack.set(v.track_id, [v]);
  }

  const criteria = resolveCriteria(filters);
  const triaged = filters.mode === 'triaged';
  const candidates: Array<{ item: DashboardTrackItem; storageKey: string; coverKey: string | null }> = [];

  for (const row of trackRows) {
    const analysisRow = row.sha256 ? analysisBySha.get(row.sha256) ?? null : null;
    const counts = emptyCounts();
    const samples: ListenSample[] = [];
    let totalListens = 0;

    for (const l of listensByTrack.get(row.id) ?? []) {
      const c = counts[l.data_origin];
      c.listens += 1;
      if (l.qualified) c.qualified += 1;
      if (filters.dataOrigin === 'all' || filters.dataOrigin === l.data_origin) {
        totalListens += 1;
        samples.push({ droppedAtS: Number(l.dropped_at_s), completed: l.completed, qualified: l.qualified });
      }
    }
    for (const v of votesByTrack.get(row.id) ?? []) counts[v.data_origin].votes += Number(v.votes);

    const scope: readonly DataOrigin[] = filters.dataOrigin === 'all' ? DATA_ORIGINS : [filters.dataOrigin];
    const qualifiedListens = scope.reduce((n, o) => n + counts[o].qualified, 0);
    const votes = Math.min(
      qualifiedListens,
      scope.reduce((n, o) => n + counts[o].votes, 0),
    );

    candidates.push({
      storageKey: row.storage_key,
      coverKey: row.cover_key,
      item: {
        trackId: row.id,
        title: row.title,
        artistName: row.stage_name,
        sourceKind: row.source_kind,
        status: row.status,
        moderation: row.moderation,
        isSeed: row.is_seed,
        durationS: row.duration_s,
        hookStartS: Number(row.hook_start_s),
        hookEndS: Number(row.hook_end_s),
        audioUrl: null,
        coverUrl: null,
        analysis: analysisRow ? analysisRowToView(analysisRow) : null,
        triage: triaged && analysisRow ? scoreTrack(analysisRow, criteria) : null,
        audience: {
          totalListens,
          qualifiedListens,
          votes,
          wilsonScore: wilsonLowerBound(votes, qualifiedListens),
          medianRetentionS: medianRetentionSeconds(samples),
          ticketListens: counts.ticket.qualified,
          ticketVotes: counts.ticket.votes,
          liveRoomListens: counts.live_room.qualified,
          liveRoomVotes: counts.live_room.votes,
          seedListens: counts.seed.qualified,
          seedVotes: counts.seed.votes,
        },
        createdAt: row.created_at.toISOString(),
      },
    });
  }

  if (triaged) {
    candidates.sort(
      (a, b) =>
        (b.item.triage?.score ?? -1) - (a.item.triage?.score ?? -1) ||
        b.item.audience.wilsonScore - a.item.audience.wilsonScore ||
        b.item.createdAt.localeCompare(a.item.createdAt),
    );
  }

  const total = candidates.length;
  const sliced = candidates.slice(0, opts.limit ?? filters.limit);

  if (!opts.signUrls) {
    return { tracks: sliced.map(({ item }) => item), total };
  }

  const tracks = await Promise.all(
    sliced.map(async ({ item, storageKey, coverKey }) => {
      const [audioUrl, coverUrl] = await Promise.all([
        signAudioUrl(storageKey),
        coverKey ? mediaUrl(coverKey) : Promise.resolve(null),
      ]);
      return { ...item, audioUrl, coverUrl };
    }),
  );

  return { tracks, total };
}

export function dashboardRuntimeInfo(): { aiProviderMode: 'gemini' | 'mock'; storageDriver: 's3' | 'local'; minListens: number } {
  const env = getEnv();
  return { aiProviderMode: env.AI_PROVIDER, storageDriver: env.STORAGE_DRIVER, minListens: env.MIN_LISTENS };
}
