import { ListenQualifyRequestSchema, ListenQualifyResponseSchema } from '@/shared/contracts';
import { qualifyListen } from '@/server/voting/service';
import { enforceRateLimit, guarded, jsonOk, parseJsonBody, requireVoter } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/listens/qualify : 409 unless >= 10 s elapsed on the SERVER clock. */
export async function POST(req: Request): Promise<Response> {
  return guarded('listens.qualify', async () => {
    const limited = enforceRateLimit(req, 'listens-qualify', 600, 60_000);
    if (limited) return limited;
    const parsed = await parseJsonBody(req, ListenQualifyRequestSchema);
    if (!parsed.ok) return parsed.response;
    const voter = await requireVoter(req);
    const result = await qualifyListen(voter.voterId, parsed.data.trackId);
    return jsonOk(ListenQualifyResponseSchema.parse(result));
  });
}
