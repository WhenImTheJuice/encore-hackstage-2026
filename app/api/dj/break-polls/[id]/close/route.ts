import { z } from 'zod';
import { closeBreakPoll } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { CloseBreakPollResponseSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CloseBreakPollBodySchema = z
  .object({
    cancel: z.boolean().optional().default(false),
  })
  .strict();

/** POST /api/dj/break-polls/[id]/close : closes (or cancels with { cancel: true }) a poll cleanly. */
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

    const parsed = await parseJsonBody(req, CloseBreakPollBodySchema, {
      maxBytes: 4 * 1024,
      allowEmpty: true,
    });
    if (!parsed.ok) return parsed.response;

    const closed = await closeBreakPoll(pollId, gate.auth.actor, {
      cancel: parsed.data.cancel,
    });
    return jsonOk(CloseBreakPollResponseSchema.parse(closed));
  });
}
