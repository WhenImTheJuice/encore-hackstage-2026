import { getVoterSessionFromRequest } from '@/server/security/auth';
import {
  etagMatches,
  getActiveBreakPollForViewer,
} from '@/server/voting/break-polls';
import { enforceRateLimit, guarded, jsonError, jsonOk } from '@/server/voting/http';
import { ActiveBreakPollResponseSchema, BreakStageNameSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_STAGE = 'Scena Principala';

/** GET /api/break-polls/active?stage=... : public snapshot backed by 500ms anti-spike cache + ETag/304. */
export async function GET(req: Request): Promise<Response> {
  return guarded('break-polls.active', async () => {
    const limited = enforceRateLimit(req, 'break-polls-active', 240, 60_000);
    if (limited) return limited;

    const sp = new URL(req.url).searchParams;
    const rawStage = sp.get('stage')?.trim() || DEFAULT_STAGE;
    const stageParsed = BreakStageNameSchema.safeParse(rawStage);
    if (!stageParsed.success) {
      return jsonError(400, 'validation_failed', 'Scenă invalidă pentru sondajul de pauză.');
    }

    const voterSession = getVoterSessionFromRequest(req);
    const { response, etag, cacheHit, isAnonymous } = await getActiveBreakPollForViewer(
      stageParsed.data,
      voterSession,
    );

    if (isAnonymous && etagMatches(req.headers.get('if-none-match'), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'no-cache',
          Vary: 'Cookie',
          'X-Break-Poll-Cache': cacheHit ? 'HIT' : 'MISS',
        },
      });
    }

    return jsonOk(ActiveBreakPollResponseSchema.parse(response), {
      headers: {
        ETag: etag,
        'Cache-Control': 'no-cache',
        Vary: 'Cookie',
        'X-Break-Poll-Cache': cacheHit ? 'HIT' : 'MISS',
      },
    });
  });
}
