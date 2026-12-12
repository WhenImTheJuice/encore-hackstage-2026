import { ListenProgressRequestSchema, ListenProgressResponseSchema } from '@/shared/contracts';
import { reportListenProgress } from '@/server/voting/service';
import { enforceRateLimit, guarded, jsonOk, parseJsonBody, requireVoter } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/listens/progress : monotonic dropped_at_s (capped at 15 s / fragment length). */
export async function POST(req: Request): Promise<Response> {
  return guarded('listens.progress', async () => {
    const limited = enforceRateLimit(req, 'listens-progress', 1200, 60_000);
    if (limited) return limited;
    const parsed = await parseJsonBody(req, ListenProgressRequestSchema);
    if (!parsed.ok) return parsed.response;
    const voter = await requireVoter(req);
    const result = await reportListenProgress(
      voter.voterId,
      parsed.data.trackId,
      parsed.data.droppedAtS,
      parsed.data.completed,
    );
    return jsonOk(ListenProgressResponseSchema.parse(result));
  });
}
