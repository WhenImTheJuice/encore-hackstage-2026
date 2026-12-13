import { handle, HttpError } from '@/server/encore/http';
import { listRoster } from '@/server/encore/roster';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { ArtistRosterStatusSchema, type ArtistRosterStatus } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dashboard/artists : lists Label roster artists with status, best track, and notes. */
export async function GET(req: Request): Promise<Response> {
  return handle('dashboard.artists.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-artists:get', 120, 60_000);
    if (limited) return limited;

    const rawStatus = new URL(req.url).searchParams.get('status')?.trim();
    let statusFilter: ArtistRosterStatus | undefined;

    if (rawStatus && rawStatus !== 'all') {
      const parsed = ArtistRosterStatusSchema.safeParse(rawStatus);
      if (!parsed.success) {
        throw new HttpError(400, 'Filtru de stare invalid.');
      }
      statusFilter = parsed.data;
    }

    const artists = await listRoster(statusFilter);
    return jsonOk({ artists });
  });
}
