import { ListenStartRequestSchema, ListenStartResponseSchema } from '@/shared/contracts';
import { startListen } from '@/server/voting/service';
import { enforceRateLimit, guarded, jsonOk, parseJsonBody, requireVoter } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/listens/start : UPSERT listen with server-side started_at. */
export async function POST(req: Request): Promise<Response> {
  return guarded('listens.start', async () => {
    const limited = enforceRateLimit(req, 'listens-start', 600, 60_000);
    if (limited) return limited;
    const parsed = await parseJsonBody(req, ListenStartRequestSchema);
    if (!parsed.ok) return parsed.response;
    const voter = await requireVoter(req);
    const result = await startListen(voter.voterId, parsed.data.trackId, voter.dataOrigin);
    return jsonOk(ListenStartResponseSchema.parse(result));
  });
}
