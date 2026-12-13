import { z } from 'zod';
import { body, handle } from '@/server/encore/http';
import { deactivateTicketCode } from '@/server/encore/qr';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DeactivateTicketRequestSchema = z
  .object({
    code: z.string().trim().min(4).max(64).optional(),
    ticketCode: z.string().trim().min(4).max(64).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.code || v.ticketCode), {
    message: 'Specifică codul de bilet.',
  });

/** POST /api/dashboard/tickets/deactivate : hashes plaintext ticket code and sets is_active = false. */
export async function POST(req: Request): Promise<Response> {
  return handle('dashboard.tickets.deactivate', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-tickets:deactivate', 30, 60_000);
    if (limited) return limited;

    const data = await body(req, DeactivateTicketRequestSchema);
    const plaintextCode = (data.code ?? data.ticketCode)!;
    const res = await deactivateTicketCode(plaintextCode, gate.auth.actor);
    return jsonOk({ ok: true, ...res });
  });
}
