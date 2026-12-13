import { body, handle } from '@/server/encore/http';
import { updateQrCode } from '@/server/encore/qr';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { UpdateQrCodeRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** PATCH /api/dashboard/qr/[id] : toggles active flag or renames a QR code label. */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('dashboard.qr.patch', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-qr:patch', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const data = await body(req, UpdateQrCodeRequestSchema);
    const qr = await updateQrCode(id, data, gate.auth.actor);
    return jsonOk({ ok: true, qr, code: qr });
  });
}
