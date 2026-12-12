import { closeBreakPoll } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { CloseBreakPollResponseSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dj/break-polls/[id]/close : closes a poll with deterministic tie-breaking. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.close', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-close', 30, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const closed = await closeBreakPoll(pollId, gate.auth.actor);
    return jsonOk(CloseBreakPollResponseSchema.parse(closed));
  });
}
