/**
 * Follow / Unfollow Artist (`POST` & `DELETE /api/artists/[id]/follow`).
 *
 * Keyed by anonymous `voter_id` cookie (`getOrCreateVoter`).
 */
import { query } from '@/server/db/client';
import { isUuid } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { getOrCreateVoter, withSetCookie } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function ensureArtistExists(artistId: string): Promise<void> {
  if (!isUuid(artistId)) {
    throw new HttpError(400, 'Identificator artist invalid.');
  }
  const found = await query('SELECT 1 FROM artists WHERE id = $1', [artistId]);
  if (found.rows.length === 0) {
    throw new HttpError(404, 'Artistul nu există.');
  }
}

async function countFollowers(artistId: string): Promise<number> {
  const res = await query<{ n: number }>(
    'SELECT count(*)::int AS n FROM artist_follows WHERE artist_id = $1',
    [artistId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('artists:follow:post', async () => {
    const limited = enforceRateLimit(req, 'artists:follow', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    await ensureArtistExists(id);
    const voter = await getOrCreateVoter(req);

    await query(
      `INSERT INTO artist_follows (voter_id, artist_id)
       VALUES ($1, $2)
       ON CONFLICT (voter_id, artist_id) DO NOTHING`,
      [voter.voterId, id],
    );

    const followerCount = await countFollowers(id);
    return withSetCookie(
      jsonOk({ following: true, followerCount }),
      voter.setCookie,
    );
  });
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('artists:follow:delete', async () => {
    const limited = enforceRateLimit(req, 'artists:follow', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    await ensureArtistExists(id);
    const voter = await getOrCreateVoter(req);

    await query(
      'DELETE FROM artist_follows WHERE voter_id = $1 AND artist_id = $2',
      [voter.voterId, id],
    );

    const followerCount = await countFollowers(id);
    return withSetCookie(
      jsonOk({ following: false, followerCount }),
      voter.setCookie,
    );
  });
}
