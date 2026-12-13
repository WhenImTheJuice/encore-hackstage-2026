import { handle } from '@/server/encore/http';
import { deleteCatalogNeed, listCatalogNeeds } from '@/server/encore/roster';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** DELETE /api/dashboard/needs/[id] : removes a catalog need and logs audit_log. */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('dashboard.needs.delete', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-needs:delete', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const res = await deleteCatalogNeed(id, gate.auth.actor);
    return jsonOk({ ok: true, ...res, needs: await listCatalogNeeds() });
  });
}
