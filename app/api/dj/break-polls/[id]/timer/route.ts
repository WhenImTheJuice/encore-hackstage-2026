import { z } from 'zod';
import { updatePollTimer } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';
import { BreakPollViewSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TimerActionBodySchema = z
  .object({
    action: z.enum(['add30', 'pause', 'resume', 'end', 'cancel']),
  })
  .strict();

/** POST /api/dj/break-polls/[id]/timer : +30s, pause, resume, end, or cancel an active poll. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.timer', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-timer', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const parsed = await parseJsonBody(req, TimerActionBodySchema, { maxBytes: 4 * 1024 });
    if (!parsed.ok) return parsed.response;

    const updated = await updatePollTimer(pollId, parsed.data.action, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(updated));
  });
}
