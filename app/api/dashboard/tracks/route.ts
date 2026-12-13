import { z } from 'zod';
import { applyAntiBiasInjection } from '@/server/analysis/scoring';
import { getLiveStageDemandMap } from '@/server/voting/break-polls';
import {
  DashboardTracksResponseSchema,
  type DashboardTrackItem,
  type LiveStageDemand,
  type TriageScoreResult,
} from '@/shared/contracts';
import {
  dashboardFiltersFromSearchParams,
  dashboardRuntimeInfo,
  DashboardFiltersSchema,
  listDashboardTracks,
} from '@/server/voting/dashboard';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ExtendedDashboardFiltersSchema = DashboardFiltersSchema.extend({
  antiBiasSeed: z.string().trim().max(64).optional(),
  enableAntiBias: z.boolean().optional().default(true),
});
type ExtendedDashboardFilters = z.infer<typeof ExtendedDashboardFiltersSchema>;

const EMPTY_STAGE_DEMAND: LiveStageDemand = {
  pollAppearances: 0,
  verifiedTicketVotes: 0,
  stageWins: 0,
  lastWonStage: null,
  lastWonAt: null,
};

function parseBooleanFlag(value: string | null): boolean | undefined {
  if (value === null || value === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
}

function normalizeFilterInput(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw };
  if (out.mode === 'inbox') {
    out.mode = 'unsorted';
  }
  if (out.sortView === 'ai_triaged' && out.mode === undefined) {
    out.mode = 'triaged';
  }
  return out;
}

const NormalizedPostFiltersSchema = z.preprocess(
  (raw) =>
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? normalizeFilterInput(raw as Record<string, unknown>)
      : raw,
  ExtendedDashboardFiltersSchema,
);

async function respond(filters: ExtendedDashboardFilters): Promise<Response> {
  const { tracks: rawTracks, total } = await listDashboardTracks(filters, {
    signUrls: true,
    limit: filters.mode === 'triaged' && filters.enableAntiBias ? Math.max(filters.limit, 200) : filters.limit,
  });

  const stageDemandMap = await getLiveStageDemandMap(rawTracks.map((t) => t.trackId));
  let enriched: DashboardTrackItem[] = rawTracks.map((track) => ({
    ...track,
    antiBiasInjected: false,
    liveStageDemand: stageDemandMap.get(track.trackId) ?? EMPTY_STAGE_DEMAND,
  }));

  if (filters.mode === 'triaged') {
    const withTriage: Array<DashboardTrackItem & { triage: TriageScoreResult }> = [];
    const withoutTriage: DashboardTrackItem[] = [];
    for (const item of enriched) {
      if (item.triage !== null) {
        withTriage.push(item as DashboardTrackItem & { triage: TriageScoreResult });
      } else {
        withoutTriage.push(item);
      }
    }

    const rotated = applyAntiBiasInjection(withTriage, {
      seed: filters.antiBiasSeed,
      enabled: filters.enableAntiBias,
    }).map((item) => ({
      ...item,
      antiBiasInjected: Boolean(item.triage.antiBiasInjected),
    }));

    enriched = [...rotated, ...withoutTriage].slice(0, filters.limit);
  } else {
    enriched = enriched.slice(0, filters.limit);
  }

  const info = dashboardRuntimeInfo();
  return jsonOk(
    DashboardTracksResponseSchema.parse({
      tracks: enriched,
      total,
      minListens: info.minListens,
      aiProviderMode: info.aiProviderMode,
      storageDriver: info.storageDriver,
    }),
  );
}

/** GET /api/dashboard/tracks?sourceKind&dataOrigin&mode&genres&languages&moods&vocal&catalogGaps(JSON)&antiBiasSeed&enableAntiBias */
export async function GET(req: Request): Promise<Response> {
  return guarded('dashboard.tracks.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-tracks', 240, 60_000);
    if (limited) return limited;

    const sp = new URL(req.url).searchParams;
    let raw: Record<string, unknown>;
    try {
      raw = normalizeFilterInput(dashboardFiltersFromSearchParams(sp));
    } catch {
      return jsonError(400, 'bad_request', 'Parametri de filtrare invalide.');
    }

    const antiBiasSeed = sp.get('antiBiasSeed');
    if (antiBiasSeed !== null && antiBiasSeed.trim() !== '') {
      raw.antiBiasSeed = antiBiasSeed.trim();
    }
    const enableAntiBias = parseBooleanFlag(sp.get('enableAntiBias'));
    if (enableAntiBias !== undefined) {
      raw.enableAntiBias = enableAntiBias;
    }
    const sortView = sp.get('sortView');
    if (sortView === 'ai_triaged' && raw.mode === undefined) {
      raw.mode = 'triaged';
    }

    const parsed = ExtendedDashboardFiltersSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonError(400, 'validation_failed', 'Filtre invalide.', {
        issues: parsed.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return respond(parsed.data);
  });
}

/** POST /api/dashboard/tracks : same filters in a JSON body (criteria + catalogGaps + anti-bias controls). */
export async function POST(req: Request): Promise<Response> {
  return guarded('dashboard.tracks.post', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-tracks', 240, 60_000);
    if (limited) return limited;

    const parsed = await parseJsonBody(req, NormalizedPostFiltersSchema, { allowEmpty: true, maxBytes: 256 * 1024 });
    if (!parsed.ok) return parsed.response;
    return respond(parsed.data);
  });
}
