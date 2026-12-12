import { createBreakPoll } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';
import { BreakPollViewSchema, CreateBreakPollRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dj/break-polls : creates an active Break Takeover poll on a stage (dashboard auth). */
export async function POST(req: Request): Promise<Response> {
  return guarded('dj.break-polls.create', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-create', 20, 60_000);
    if (limited) return limited;

    const parsed = await parseJsonBody(req, CreateBreakPollRequestSchema, { maxBytes: 32 * 1024 });
    if (!parsed.ok) return parsed.response;

    const created = await createBreakPoll(parsed.data, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(created), { status: 201 });
  });
}
