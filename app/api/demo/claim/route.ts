/**
 * POST /api/demo/claim {token}: verifies the DJ's signed demo QR token, binds the next unused
 * ticket code to a new ticket voter (same hashing as POST /api/voters/session) and sets the cookie.
 * Codes stay hashed; nothing personal is stored.
 */
import { query } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { mergeLibrary } from '@/server/encore/library';
import { createVoterCookieHeader, getVoterSessionFromRequest, verifySignedToken } from '@/server/security/auth';
import { enforceRateLimit, internalError, jsonError, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'demo:claim', 10, 60_000);
  if (limited) return limited;
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const claims = verifySignedToken<{ typ: string }>(typeof body?.token === 'string' ? body.token : null);
  if (!claims || claims.typ !== 'demo-claim') return jsonError(401, 'unauthorized', 'Cod QR expirat. Cere unul nou la DJ.');
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const free = await query<{ code_hash: string }>(
        `SELECT tc.code_hash FROM ticket_codes tc
           LEFT JOIN voters v ON v.code_hash = tc.code_hash
          WHERE tc.is_active = true AND v.id IS NULL
          ORDER BY random() LIMIT 1`,
      );
      const hash = free.rows[0]?.code_hash;
      if (!hash) return jsonError(409, 'conflict', 'Nu mai sunt bilete demo libere.');
      const ins = await query<{ id: string }>(
        `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket') ON CONFLICT (code_hash) DO NOTHING RETURNING id`,
        [hash],
      );
      const voterId = ins.rows[0]?.id;
      if (!voterId) continue; // someone claimed it a moment earlier
      try {
        await appendAuditLog({ actor: 'voter', action: 'voter.demo_ticket_claimed', targetType: 'voter', targetId: voterId, details: {} });
      } catch {
        /* audit is best effort here */
      }
      await mergeLibrary(getVoterSessionFromRequest(req)?.voterId, voterId).catch(() => undefined);
      return jsonOk({ voterId, kind: 'ticket', dataOrigin: 'ticket' }, { status: 201, headers: { 'Set-Cookie': createVoterCookieHeader(voterId, 'ticket', req) } });
    }
    return jsonError(409, 'conflict', 'Încearcă din nou.');
  } catch (err) {
    return internalError('demo:claim', err);
  }
}
