import { reorderQueue } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { BreakPollViewSchema, BreakQueueReorderRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** PUT /api/dj/break-polls/[id]/queue : manually reorders break queue items and locks queue order. */
export async function PUT(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.queue.reorder', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-queue', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const parsed = await parseJsonBody(req, BreakQueueReorderRequestSchema, { maxBytes: 16 * 1024 });
    if (!parsed.ok) return parsed.response;

    const updated = await reorderQueue(pollId, parsed.data.order, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(updated));
  });
}
