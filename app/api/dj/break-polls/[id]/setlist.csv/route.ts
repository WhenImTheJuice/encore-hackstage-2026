import { appendAuditLog } from '@/server/db/queries';
import { buildSetlistCsv } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/dj/break-polls/[id]/setlist.csv : RFC-4180 formula-safe CSV setlist for royalty reporting. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return guarded('dj.break-polls.setlist-csv', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-setlist', 30, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const pollId = parseUuidParam(id);

    const { csv, fileName, stageName, rowCount } = await buildSetlistCsv(pollId);

    await appendAuditLog({
      actor: gate.auth.actor,
      action: 'break_setlist_exported',
      targetType: 'break_poll',
      targetId: pollId,
      details: { stageName, rowCount },
    });

    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
