import { query } from '@/server/db/client';
import { addToFavorites } from '@/server/encore/library';
import { logServerError } from '@/server/security/api-response';
import { VoteRequestSchema } from '@/shared/contracts';
import { castVote } from '@/server/voting/service';
import { enforceRateLimit, guarded, jsonOk, parseJsonBody, requireVoter } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/votes : requires a qualified listen (409) and one vote per track (409); reveals artist + title. */
export async function POST(req: Request): Promise<Response> {
  return guarded('votes.create', async () => {
    const limited = enforceRateLimit(req, 'votes', 300, 60_000);
    if (limited) return limited;
    const parsed = await parseJsonBody(req, VoteRequestSchema);
    if (!parsed.ok) return parsed.response;
    const voter = await requireVoter(req);
    const result = await castVote(voter.voterId, parsed.data.trackId, voter.dataOrigin);
    // A liked hook lands in the fan's Favorites playlist as the full song.
    let savedTo: 'favorites' | null = null;
    try {
      await addToFavorites(voter.voterId, parsed.data.trackId);
      savedTo = 'favorites';
    } catch (err) {
      logServerError('votes:favorites', err);
    }
    // After the vote the song is no longer blind: say whose it is so the fan can follow them.
    const who = await query<{ artist_id: string }>('SELECT artist_id FROM tracks WHERE id = $1', [parsed.data.trackId]);
    return jsonOk({ ...result, artistId: who.rows[0]?.artist_id ?? null, savedTo });
  });
}
