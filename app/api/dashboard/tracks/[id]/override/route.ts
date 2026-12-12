import { withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { OverrideGenreRequestSchema, OverrideGenreResponseSchema, type OverrideGenreResponse } from '@/shared/contracts';
import type { Genre } from '@/shared/taxonomy';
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

/** POST /api/dashboard/tracks/:id/override : manual genre correction (audited). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded('dashboard.override', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-override', 120, 60_000);
    if (limited) return limited;
    const { id: rawId } = await ctx.params;
    const trackId = parseUuidParam(rawId);
    const parsed = await parseJsonBody(req, OverrideGenreRequestSchema, { allowEmpty: false });
    if (!parsed.ok) return parsed.response;
    const { genre: newGenre, reason } = parsed.data;

    const result = await withTransaction<OverrideGenreResponse | null>(async (client) => {
      const found = await client.query<{ analysis_id: string; genre: Genre; manual_genre_override: Genre | null }>(
        `SELECT an.id AS analysis_id, an.genre, an.manual_genre_override
           FROM tracks t
           JOIN analyses an ON an.sha256 = t.sha256
          WHERE t.id = $1
          FOR UPDATE OF an`,
        [trackId],
      );
      const row = found.rows[0];
      if (!row) return null;
      const oldGenre: Genre = row.manual_genre_override ?? row.genre;
      await client.query('UPDATE analyses SET manual_genre_override = $2 WHERE id = $1', [row.analysis_id, newGenre]);
      const auditLogId = await appendAuditLog(
        {
          actor: gate.auth.actor,
          action: 'override_genre',
          targetType: 'track',
          targetId: trackId,
          details: { oldGenre, newGenre, aiGenre: row.genre, reason },
        },
        client,
      );
      return { trackId, previousGenre: oldGenre, newGenre, auditLogId };
    });

    if (!result) return jsonError(404, 'not_found', 'Piesa sau analiza ei nu a fost găsită.');
    return jsonOk(OverrideGenreResponseSchema.parse(result));
  });
}
