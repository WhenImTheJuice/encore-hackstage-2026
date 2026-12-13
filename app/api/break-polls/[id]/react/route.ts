import { query } from '@/server/db/client';
import { getVoterSessionFromRequest } from '@/server/security/auth';
import { castReaction } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  parseJsonBody,
  parseUuidParam,
} from '@/server/voting/http';
import { BreakReactionRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TICKET_REQUIRED_MSG =
  'TICKET_REQUIRED: Scanează biletul de festival pentru a reacționa în pauză.';

/** POST /api/break-polls/[id]/react : ticket-gated crowd reaction (1 per 20s per voter on poll, 204). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('break-polls.react', async () => {
    const limited = enforceRateLimit(req, 'break-polls-react', 60, 60_000);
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

    const parsed = await parseJsonBody(req, BreakReactionRequestSchema, { maxBytes: 4 * 1024 });
    if (!parsed.ok) return parsed.response;

    await castReaction(
      pollId,
      { voterId: session.voterId, kind: voterRow.kind },
      parsed.data.kind,
    );

    return new Response(null, {
      status: 204,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  });
}
