import { getDjOverview } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dj/overview : 3-stage live summary (active polls, remaining time, pulse, nowPlaying, stage settings). */
export async function GET(req: Request): Promise<Response> {
  return guarded('dj.overview', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-overview', 120, 60_000);
    if (limited) return limited;

    const overview = await getDjOverview();
    return jsonOk(overview);
  });
}
