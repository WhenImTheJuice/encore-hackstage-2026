/**
 * POST /api/demo/claim {token}: verifies the DJ's signed demo QR token, binds the next unused
 * ticket code to a new ticket voter (same hashing as POST /api/voters/session) and sets the cookie.
 * Codes stay hashed; nothing personal is stored.
 */
import { z } from 'zod';
import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { mergeFanIdentityOnUpgrade } from '@/server/voting/service';
import { createVoterCookieHeader, getVoterSessionFromRequest, verifySignedToken } from '@/server/security/auth';
import {
  enforceRateLimit,
  internalError,
  jsonError,
  jsonOk,
  logServerError,
  parseJsonBody,
} from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DemoClaimSchema = z.object({
  token: z.string().trim().min(1).max(4096),
});

export async function POST(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'demo:claim', 10, 60_000);
  if (limited) return limited;

  const parsed = await parseJsonBody(req, DemoClaimSchema, { maxBytes: 4 * 1024 });
  if (!parsed.ok) return parsed.response;

  const claims = verifySignedToken<{ typ: string }>(parsed.data.token);
  if (!claims || claims.typ !== 'demo-claim') {
    return jsonError(401, 'unauthorized', 'Cod QR expirat. Cere unul nou la DJ.');
  }

  try {
    // Idempotent: if the caller already holds an active verified ticket voter row, reuse it without burning another code.
    const existingSession = getVoterSessionFromRequest(req);
    if (existingSession) {
      const existingRow = await query<{ id: string; kind: string }>(
        'SELECT id, kind FROM voters WHERE id = $1',
        [existingSession.voterId],
      );
      if (existingRow.rows[0]?.kind === 'ticket') {
        const voterId = existingRow.rows[0].id;
        return jsonOk(
          { voterId, kind: 'ticket', dataOrigin: 'ticket' },
          { status: 200, headers: { 'Set-Cookie': createVoterCookieHeader(voterId, 'ticket', req) } },
        );
      }
    }

    // Claim atomically inside a transaction using FOR UPDATE SKIP LOCKED so burst QR scans never collide.
    const voterId = await withTransaction(async (client) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const free = await client.query<{ code_hash: string }>(
          `SELECT tc.code_hash
             FROM ticket_codes tc
            WHERE tc.is_active = true
              AND NOT EXISTS (SELECT 1 FROM voters v WHERE v.code_hash = tc.code_hash)
            ORDER BY tc.id
            LIMIT 1
            FOR UPDATE SKIP LOCKED`,
        );
        const hash = free.rows[0]?.code_hash;
        if (!hash) return null;

        const ins = await client.query<{ id: string }>(
          `INSERT INTO voters (code_hash, kind)
           VALUES ($1, 'ticket')
           ON CONFLICT (code_hash) DO NOTHING
           RETURNING id`,
          [hash],
        );
        if (ins.rows[0]?.id) return ins.rows[0].id;
      }
      return null;
    });

    if (!voterId) {
      return jsonError(409, 'conflict', 'Nu mai sunt bilete demo libere.');
    }

    try {
      await appendAuditLog({
        actor: 'voter',
        action: 'voter.demo_ticket_claimed',
        targetType: 'voter',
        targetId: voterId,
        details: {},
      });
    } catch (auditErr) {
      logServerError('demo:claim:audit', auditErr);
    }

    await mergeFanIdentityOnUpgrade(existingSession?.voterId, voterId).catch((mergeErr) =>
      logServerError('demo:claim:upgrade-merge', mergeErr),
    );

    return jsonOk(
      { voterId, kind: 'ticket', dataOrigin: 'ticket' },
      { status: 201, headers: { 'Set-Cookie': createVoterCookieHeader(voterId, 'ticket', req) } },
    );
  } catch (err) {
    return internalError('demo:claim', err);
  }
}
