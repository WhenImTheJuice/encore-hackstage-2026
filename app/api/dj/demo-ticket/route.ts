import { pickSeededDemoTicketCode } from '@/server/voting/break-polls';
import { enforceRateLimit, guarded, jsonOk, requireDashboard } from '@/server/voting/http';
import { DemoTicketResponseSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dj/demo-ticket : returns a valid seeded demo ticket code for booth QR scanning. */
export async function GET(req: Request): Promise<Response> {
  return guarded('dj.demo-ticket', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-demo-ticket', 30, 60_000);
    if (limited) return limited;

    const ticket = await pickSeededDemoTicketCode();
    return jsonOk(DemoTicketResponseSchema.parse(ticket));
  });
}
