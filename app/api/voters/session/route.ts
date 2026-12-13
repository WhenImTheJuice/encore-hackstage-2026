import { randomBytes } from 'node:crypto';
import { mergeFanIdentityOnUpgrade } from '@/server/voting/service';
import {
  VoterSessionRequestSchema,
  VoterSessionResponseSchema,
  type VoterSessionResponse,
} from '@/shared/contracts';
import { query } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import {
  createVoterCookieHeader,
  getVoterSessionFromRequest,
  type VoterKind,
  type VoterSession,
} from '@/server/security/auth';
import { hashTicketCode, saltedHash } from '@/server/security/hash';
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

function toResponse(session: VoterSession): VoterSessionResponse {
  return VoterSessionResponseSchema.parse({
    voterId: session.voterId,
    kind: session.kind,
    dataOrigin: session.kind,
  });
}

/** Confirms the cookie's voter still exists in the DB (e.g. after a reseed) with the same kind. */
async function resolveExistingSession(req: Request): Promise<VoterSession | null> {
  const session = getVoterSessionFromRequest(req);
  if (!session) return null;
  const { rows } = await query<{ id: string; kind: string }>('SELECT id, kind FROM voters WHERE id = $1', [
    session.voterId,
  ]);
  const row = rows[0];
  if (!row || (row.kind !== 'live_room' && row.kind !== 'ticket')) return null;
  return { voterId: row.id, kind: row.kind as VoterKind };
}

function respondWithSession(session: VoterSession, req: Request, status = 200): Response {
  return jsonOk(toResponse(session), {
    status,
    headers: { 'Set-Cookie': createVoterCookieHeader(session.voterId, session.kind, req) },
  });
}

export async function POST(req: Request): Promise<Response> {
  const parsed = await parseJsonBody(req, VoterSessionRequestSchema, { maxBytes: 2 * 1024 });
  if (!parsed.ok) {
    const limited = enforceRateLimit(req, 'voters:session', 120, 60_000);
    if (limited) return limited;
    return parsed.response;
  }
  const input = parsed.data;

  try {
    const existing = await resolveExistingSession(req);

    if (input.mode === 'live_room') {
      // Generous per-IP budget so shared festival Wi-Fi NAT doesn't hit 429 on anonymous sessions.
      const liveRoomLimited = enforceRateLimit(req, 'voters:session', 120, 60_000);
      if (liveRoomLimited) return liveRoomLimited;

      // Any valid session (live_room or the stronger ticket session) is reused.
      if (existing) return respondWithSession(existing, req);

      // Anonymous random token; only its salted SHA-256 is stored (zero PII).
      const anonymousToken = randomBytes(32).toString('hex');
      const codeHash = saltedHash(`live_room:${anonymousToken}`);
      const { rows } = await query<{ id: string }>(
        `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
        [codeHash],
      );
      const row = rows[0];
      if (!row) throw new Error('voter insert returned no row');
      return respondWithSession({ voterId: row.id, kind: 'live_room' }, req, 201);
    }

    // mode === 'ticket'
    if (existing?.kind === 'ticket') return respondWithSession(existing, req);

    // Strict brute-force limit ONLY for ticket code redemption.
    const ticketLimited = enforceRateLimit(req, 'voters:ticket', 10, 10 * 60_000);
    if (ticketLimited) return ticketLimited;

    const ticketHash = hashTicketCode(input.ticketCode);
    const ticket = await query<{ id: string }>(
      'SELECT id FROM ticket_codes WHERE code_hash = $1 AND is_active = true',
      [ticketHash],
    );
    const ticketRow = ticket.rows[0];
    if (!ticketRow) {
      // Uniform response: no distinction between unknown and deactivated codes.
      return jsonError(401, 'unauthorized', 'Cod de bilet invalid sau inactiv.');
    }

    // One ticket == one voter identity (reused across devices), keyed by the ticket hash.
    const voter = await query<{ id: string; kind: string; inserted: boolean }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket')
       ON CONFLICT (code_hash) DO UPDATE SET code_hash = EXCLUDED.code_hash
       RETURNING id, kind, (xmax = 0) AS inserted`,
      [ticketHash],
    );
    const voterRow = voter.rows[0];
    if (!voterRow || voterRow.kind !== 'ticket') {
      return jsonError(401, 'unauthorized', 'Cod de bilet invalid sau inactiv.');
    }

    try {
      await appendAuditLog({
        actor: 'voter',
        action: voterRow.inserted ? 'voter.ticket_verified' : 'voter.ticket_reused',
        targetType: 'voter',
        targetId: voterRow.id,
        details: { ticketCodeId: ticketRow.id, upgradedFromLiveRoom: existing?.kind === 'live_room' },
      });
    } catch (err) {
      logServerError('voters:session:audit', err);
    }

    if (existing?.kind === 'live_room') {
      await mergeFanIdentityOnUpgrade(existing.voterId, voterRow.id).catch((err) =>
        logServerError('voters:session:upgrade-merge', err),
      );
    }
    return respondWithSession({ voterId: voterRow.id, kind: 'ticket' }, req, voterRow.inserted ? 201 : 200);
  } catch (err) {
    return internalError('voters:session', err);
  }
}

export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'voters:session:get', 120, 60_000);
  if (limited) return limited;
  try {
    const session = await resolveExistingSession(req);
    if (!session) return jsonOk({ authenticated: false, session: null });
    return jsonOk({ authenticated: true, ...toResponse(session) });
  } catch (err) {
    return internalError('voters:session', err);
  }
}
