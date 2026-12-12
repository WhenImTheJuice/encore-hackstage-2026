/**
 * GET /api/dj/claim-token?stage=… (A&R/DJ only): a signed, 2-hour token for the demo-ticket QR.
 * Every phone that scans it claims its OWN unused seeded ticket via POST /api/demo/claim,
 * so several jurors can vote from one QR (the original demo-ticket returned one fixed code).
 */
import { createSignedToken } from '@/server/security/auth';
import { enforceRateLimit, guarded, jsonOk, requireDashboard } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return guarded('dj.claim-token', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-claim-token', 30, 60_000);
    if (limited) return limited;
    return jsonOk({ token: createSignedToken({ typ: 'demo-claim' }, 2 * 60 * 60) });
  });
}
