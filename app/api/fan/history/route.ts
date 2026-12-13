/**
 * Full-song listening history (`POST /api/fan/history`).
 *
 * Records full-song plays of approved/ready tracks or platform links (`artist_links`),
 * deduplicating repeat plays of the same item within 60 seconds and capping per-voter
 * history at the 50 newest entries. Never records unvoted blind `/vote` hooks.
 */
import { withTransaction } from '@/server/db/client';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { getOrCreateVoter, withSetCookie } from '@/server/voting/http';
import { RecordPlayHistoryRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_HISTORY_PER_VOTER = 50;

export async function POST(req: Request): Promise<Response> {
  return handle('fan:history:post', async () => {
    const limited = enforceRateLimit(req, 'fan:history:post', 120, 60_000);
    if (limited) return limited;

    const voter = await getOrCreateVoter(req);
    const input = await body(req, RecordPlayHistoryRequestSchema);
    const trackId = input.trackId ?? null;
    const linkId = input.linkId ?? null;

    const recorded = await withTransaction(async (client) => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('play_history:' || $1::text))`,
        [voter.voterId],
      );

      if (trackId !== null) {
        const trackExists = await client.query(
          `SELECT 1 FROM tracks WHERE id = $1 AND status = 'ready' AND moderation = 'approved'`,
          [trackId],
        );
        if (trackExists.rows.length === 0) {
          throw new HttpError(404, 'Piesa nu a fost găsită.');
        }
      } else if (linkId !== null) {
        const linkExists = await client.query(
          'SELECT 1 FROM artist_links WHERE id = $1',
          [linkId],
        );
        if (linkExists.rows.length === 0) {
          throw new HttpError(404, 'Linkul nu a fost găsit.');
        }
      }

      const recent = await client.query<{ id: string }>(
        `SELECT id
           FROM play_history
          WHERE voter_id = $1
            AND (($2::uuid IS NOT NULL AND track_id = $2) OR ($3::uuid IS NOT NULL AND link_id = $3))
            AND played_at >= now() - interval '60 seconds'
          LIMIT 1`,
        [voter.voterId, trackId, linkId],
      );

      if (recent.rows.length > 0) {
        return false;
      }

      await client.query(
        `INSERT INTO play_history (voter_id, track_id, link_id)
         VALUES ($1, $2, $3)`,
        [voter.voterId, trackId, linkId],
      );

      await client.query(
        `DELETE FROM play_history
          WHERE id IN (
            SELECT id
              FROM play_history
             WHERE voter_id = $1
             ORDER BY played_at DESC, id DESC
            OFFSET $2
          )`,
        [voter.voterId, MAX_HISTORY_PER_VOTER],
      );

      return true;
    });

    return withSetCookie(jsonOk({ ok: true, recorded }), voter.setCookie);
  });
}
