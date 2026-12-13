import { isUuid } from '@/server/db/queries';
import { body, handle, HttpError } from '@/server/encore/http';
import { listRoster, updateRosterStatus } from '@/server/encore/roster';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { UpdateArtistRosterRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dashboard/artists/[id] : fetches a single roster artist entry. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('dashboard.artists.detail', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-artists:detail', 120, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    if (!isUuid(id)) {
      throw new HttpError(400, 'Identificator artist invalid.');
    }

    const roster = await listRoster();
    const artist = roster.find((a) => a.artistId === id);
    if (!artist) {
      throw new HttpError(404, 'Artistul nu a fost găsit.');
    }

    return jsonOk({ artist });
  });
}

/** PATCH /api/dashboard/artists/[id] : updates roster status and syncs artists.is_signed. */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('dashboard.artists.patch', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-artists:patch', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const data = await body(req, UpdateArtistRosterRequestSchema);
    const updated = await updateRosterStatus(id, data.status, gate.auth.actor);
    return jsonOk({ ok: true, ...updated });
  });
}
