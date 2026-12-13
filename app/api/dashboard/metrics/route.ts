import { getAiRuntimeStatus } from '@/server/analysis/provider';
import { query } from '@/server/db/client';
import { getQrMetrics } from '@/server/encore/qr';
import { getBreakTakeoverMetrics } from '@/server/voting/break-polls';
import { DashboardMetricsResponseSchema } from '@/shared/contracts';
import { dashboardRuntimeInfo } from '@/server/voting/dashboard';
import { enforceRateLimit, guarded, jsonOk, requireDashboard } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type AnalysisStatsRow = {
  analyses_count: number;
  median_latency_ms: number | null;
  max_latency_ms: number | null;
  avg_cost_usd: number | null;
  total_cost_usd: number | null;
};

type TrackStatsRow = {
  total_tracks: number;
  approved_tracks: number;
  pending_tracks: number;
};

type ListenStatsRow = {
  total_qualified: number;
  live_room: number;
  ticket: number;
  seed: number;
};

type AuditRow = {
  id: number;
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  details: Record<string, unknown>;
  created_at: Date;
};

/** GET /api/dashboard/metrics : measured values only (no hard-coded numbers). */
export async function GET(req: Request): Promise<Response> {
  return guarded('dashboard.metrics', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-metrics', 120, 60_000);
    if (limited) return limited;

    const [analyses, tracks, listens, audits, auditLog, breakTakeover, qrMetrics] = await Promise.all([
      query<AnalysisStatsRow>(
        `SELECT count(*) AS analyses_count,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS median_latency_ms,
                max(latency_ms) AS max_latency_ms,
                avg(estimated_cost_usd) AS avg_cost_usd,
                sum(estimated_cost_usd) AS total_cost_usd
           FROM analyses`,
        [],
      ),
      query<TrackStatsRow>(
        `SELECT count(*) AS total_tracks,
                count(*) FILTER (WHERE moderation = 'approved') AS approved_tracks,
                count(*) FILTER (WHERE moderation = 'pending') AS pending_tracks
           FROM tracks`,
        [],
      ),
      query<ListenStatsRow>(
        `SELECT count(*) AS total_qualified,
                count(*) FILTER (WHERE data_origin = 'live_room') AS live_room,
                count(*) FILTER (WHERE data_origin = 'ticket') AS ticket,
                count(*) FILTER (WHERE data_origin = 'seed') AS seed
           FROM listens WHERE qualified_at IS NOT NULL`,
        [],
      ),
      query<{ n: number }>('SELECT count(*) AS n FROM ar_blind_audits', []),
      query<AuditRow>(
        `SELECT id, actor, action, target_type, target_id, details, created_at
           FROM audit_log ORDER BY id DESC LIMIT 100`,
        [],
      ),
      getBreakTakeoverMetrics(),
      getQrMetrics(),
    ]);

    const a = analyses.rows[0];
    const t = tracks.rows[0];
    const l = listens.rows[0];
    const avgCost = Number(a?.avg_cost_usd ?? 0);
    const info = dashboardRuntimeInfo();
    const aiRuntime = getAiRuntimeStatus();

    const base = DashboardMetricsResponseSchema.parse({
      analysesCount: Number(a?.analyses_count ?? 0),
      medianLatencyMs: Math.round(Number(a?.median_latency_ms ?? 0)),
      maxLatencyMs: Number(a?.max_latency_ms ?? 0),
      avgCostUsd: avgCost,
      totalCostUsd: Number(a?.total_cost_usd ?? 0),
      projectedCost10kUsd: avgCost * 10_000,
      totalTracks: Number(t?.total_tracks ?? 0),
      approvedTracks: Number(t?.approved_tracks ?? 0),
      pendingModerationTracks: Number(t?.pending_tracks ?? 0),
      totalQualifiedListens: Number(l?.total_qualified ?? 0),
      liveRoomListens: Number(l?.live_room ?? 0),
      ticketListens: Number(l?.ticket ?? 0),
      seedListens: Number(l?.seed ?? 0),
      blindAuditsCompleted: Number(audits.rows[0]?.n ?? 0),
      aiProviderMode: info.aiProviderMode,
      storageDriver: info.storageDriver,
      aiRuntimeStatus: aiRuntime.status,
      aiRuntimeLabel: aiRuntime.label,
      activeTickets: qrMetrics.activeTickets,
      breakTakeover,
      auditLog: auditLog.rows.map((r) => ({
        id: r.id,
        actor: r.actor,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        details: r.details ?? {},
        createdAt: r.created_at.toISOString(),
      })),
    });

    return jsonOk({
      ...base,
      qr: qrMetrics,
      activeTickets: qrMetrics.activeTickets,
      stagePollVotes: qrMetrics.stagePollVotes,
    });
  });
}
