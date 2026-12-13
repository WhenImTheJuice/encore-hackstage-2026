import { body, handle } from '@/server/encore/http';
import { createQrCode, listQrCodes } from '@/server/encore/qr';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { CreateQrCodeRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dashboard/qr : lists managed QR codes with today/total scan counts. */
export async function GET(req: Request): Promise<Response> {
  return handle('dashboard.qr.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-qr:get', 120, 60_000);
    if (limited) return limited;

    const data = await listQrCodes();
    return jsonOk(data);
  });
}

/** POST /api/dashboard/qr : creates a custom QR code with auto-slugified unique code. */
export async function POST(req: Request): Promise<Response> {
  return handle('dashboard.qr.post', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-qr:post', 60, 60_000);
    if (limited) return limited;

    const data = await body(req, CreateQrCodeRequestSchema);
    const qr = await createQrCode(data, gate.auth.actor);
    return jsonOk({ ok: true, qr, code: qr }, { status: 201 });
  });
}
