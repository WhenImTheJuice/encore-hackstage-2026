import { appendAuditLog } from '@/server/db/queries';
import { buildDashboardTracksCsv } from '@/server/csv/codecs';
import {
  DashboardFiltersSchema,
  dashboardFiltersFromSearchParams,
  listDashboardTracks,
} from '@/server/voting/dashboard';
import { enforceRateLimit, guarded, jsonError, requireDashboard } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dashboard/export : RFC-4180 CSV attachment (same filters as /api/dashboard/tracks, default mode=triaged). */
export async function GET(req: Request): Promise<Response> {
  return guarded('dashboard.export', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-export', 30, 60_000);
    if (limited) return limited;

    let raw: Record<string, unknown>;
    try {
      raw = dashboardFiltersFromSearchParams(new URL(req.url).searchParams);
    } catch {
      return jsonError(400, 'bad_request', 'Parametri de filtrare invalide.');
    }
    const parsed = DashboardFiltersSchema.safeParse({ mode: 'triaged', ...raw });
    if (!parsed.success) return jsonError(400, 'validation_failed', 'Filtre invalide.');

    const { tracks } = await listDashboardTracks(parsed.data, { signUrls: false, limit: 2000 });
    const csv = buildDashboardTracksCsv(tracks);

    await appendAuditLog({
      actor: gate.auth.actor,
      action: 'export_csv',
      targetType: 'dashboard_tracks',
      targetId: 'export',
      details: { rows: tracks.length, mode: parsed.data.mode, sourceKind: parsed.data.sourceKind, dataOrigin: parsed.data.dataOrigin },
    });

    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="hackstage-tracks-${stamp}.csv"`,
        'Cache-Control': 'no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
