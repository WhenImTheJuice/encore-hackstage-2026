import { query } from '@/server/db/client';
import { getVoterSessionFromRequest } from '@/server/security/auth';
import { castBreakVote } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
} from '@/server/voting/http';
import {
  CastBreakVoteRequestSchema,
  CastBreakVoteResponseSchema,
} from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TICKET_REQUIRED_MSG =
  'TICKET_REQUIRED: Scanează biletul de festival pentru a vota în pauză.';

/** POST /api/break-polls/[id]/vote : ticket-gated break takeover vote (403 ticket_required if no verified ticket). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('break-polls.vote', async () => {
    const limited = enforceRateLimit(req, 'break-polls-vote', 30, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const session = getVoterSessionFromRequest(req);
    if (!session) {
      return jsonError(403, 'ticket_required', TICKET_REQUIRED_MSG);
    }

    const voterRes = await query<{ kind: 'ticket' | 'live_room' | 'seed' }>(
      'SELECT kind FROM voters WHERE id = $1',
      [session.voterId],
    );
    const voterRow = voterRes.rows[0];
    if (!voterRow || voterRow.kind !== 'ticket') {
      return jsonError(403, 'ticket_required', TICKET_REQUIRED_MSG);
    }

    const parsed = await parseJsonBody(req, CastBreakVoteRequestSchema, { maxBytes: 4 * 1024 });
    if (!parsed.ok) return parsed.response;

    const result = await castBreakVote(pollId, parsed.data.optionId, {
      voterId: session.voterId,
      kind: voterRow.kind,
    });

    return jsonOk(CastBreakVoteResponseSchema.parse(result), { status: 201 });
  });
}
