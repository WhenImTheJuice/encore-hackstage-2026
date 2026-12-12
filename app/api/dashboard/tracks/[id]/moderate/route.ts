import { withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { ModerateTrackRequestSchema, ModerateTrackResponseSchema, type ModerateTrackResponse } from '@/shared/contracts';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dashboard/tracks/:id/moderate : approve / reject a track (audited). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded('dashboard.moderate', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-moderate', 120, 60_000);
    if (limited) return limited;
    const { id: rawId } = await ctx.params;
    const trackId = parseUuidParam(rawId);
    const parsed = await parseJsonBody(req, ModerateTrackRequestSchema);
    if (!parsed.ok) return parsed.response;
    const { moderation, reason } = parsed.data;

    const result = await withTransaction<ModerateTrackResponse | null>(async (client) => {
      const found = await client.query<{ moderation: string }>(
        'SELECT moderation FROM tracks WHERE id = $1 FOR UPDATE',
        [trackId],
      );
      const row = found.rows[0];
      if (!row) return null;
      await client.query('UPDATE tracks SET moderation = $2 WHERE id = $1', [trackId, moderation]);
      const auditLogId = await appendAuditLog(
        {
          actor: gate.auth.actor,
          action: 'moderate_track',
          targetType: 'track',
          targetId: trackId,
          details: { previous: row.moderation, moderation, reason },
        },
        client,
      );
      return { trackId, moderation, auditLogId };
    });

    if (!result) return jsonError(404, 'not_found', 'Piesa nu a fost găsită.');
    return jsonOk(ModerateTrackResponseSchema.parse(result));
  });
}
