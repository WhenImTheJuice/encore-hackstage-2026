import { getDjHistory } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  requireDashboard,
} from '@/server/voting/http';
import { BreakStageNameSchema } from '@/shared/contracts';
import type { BreakStageName } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dj/history?stage=&limit=20 : closed/cancelled break polls with winners and played tracks. */
export async function GET(req: Request): Promise<Response> {
  return guarded('dj.history', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-history', 60, 60_000);
    if (limited) return limited;

    const sp = new URL(req.url).searchParams;
    const rawStage = sp.get('stage')?.trim() || '';
    let stage: BreakStageName | undefined;
    if (rawStage) {
      const stageParsed = BreakStageNameSchema.safeParse(rawStage);
      if (!stageParsed.success) {
        return jsonError(400, 'validation_failed', 'Scenă invalidă pentru istoric.');
      }
      stage = stageParsed.data;
    }

    const rawLimit = sp.get('limit')?.trim();
    let limit = 20;
    if (rawLimit) {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        return jsonError(400, 'validation_failed', 'Parametrul limit trebuie să fie un întreg între 1 și 100.');
      }
      limit = parsedLimit;
    }

    const history = await getDjHistory(stage, limit);
    return jsonOk(history);
  });
}
