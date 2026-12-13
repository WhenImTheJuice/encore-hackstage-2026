import { relaunchPoll } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { BreakPollViewSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dj/break-polls/[id]/relaunch : starts a new round on the same stage with the same options & settings. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.relaunch', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-relaunch', 20, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const relaunched = await relaunchPoll(pollId, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(relaunched), { status: 201 });
  });
}
