import { trackAccess } from '@/server/encore/common';
import { query } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import {
  ContestLabelRequestSchema,
  ContestLabelResponseSchema,
} from '@/shared/contracts';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  parseUuidParam,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/tracks/:id/contest : artist contests an AI label; recorded append-only in audit_log. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded('tracks.contest', async () => {
    const limited = enforceRateLimit(req, 'track-contest', 20, 60_000);
    if (limited) return limited;
    const { id: rawId } = await ctx.params;
    const trackId = parseUuidParam(rawId);

    const access = await trackAccess(req, trackId);
    if (!access) {
      return jsonError(
        401,
        'unauthorized',
        'Acces protejat: autentifică-te în Dashboard A&R sau folosește sesiunea de încărcare a piesei.',
      );
    }

    const parsed = await parseJsonBody(req, ContestLabelRequestSchema);
    if (!parsed.ok) return parsed.response;

    const exists = await query<{ id: string }>('SELECT id FROM tracks WHERE id = $1', [trackId]);
    if (!exists.rows[0]) return jsonError(404, 'not_found', 'Piesa nu a fost găsită.');

    const actor = access === 'dashboard' ? 'dashboard:ar' : `artist:${trackId}`;
    const auditLogId = await appendAuditLog({
      actor,
      action: 'contest_label',
      targetType: 'track',
      targetId: trackId,
      details: {
        field: parsed.data.field,
        proposedValue: parsed.data.proposedValue,
        reason: parsed.data.reason,
      },
    });
    return jsonOk(ContestLabelResponseSchema.parse({ trackId, recorded: true, auditLogId }));
  });
}
