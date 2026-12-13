import { advanceQueue } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { BreakPollViewSchema, BreakQueueAdvanceRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dj/break-polls/[id]/queue/advance : advances queue playback (next/skip/backup) or unlocks live order. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.queue.advance', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-queue-advance', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const parsed = await parseJsonBody(req, BreakQueueAdvanceRequestSchema, { maxBytes: 4 * 1024 });
    if (!parsed.ok) return parsed.response;

    const updated = await advanceQueue(pollId, parsed.data.action, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(updated));
  });
}
