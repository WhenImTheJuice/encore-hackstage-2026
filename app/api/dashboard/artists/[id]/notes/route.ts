import { body, handle } from '@/server/encore/http';
import { addArtistNote, normalizeLabelActor } from '@/server/encore/roster';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { CreateArtistNoteRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/dashboard/artists/[id]/notes : appends a private internal Label note. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle('dashboard.artists.notes.post', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-artists:notes', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const data = await body(req, CreateArtistNoteRequestSchema);
    const note = await addArtistNote(id, data.body, normalizeLabelActor(gate.auth.actor));
    return jsonOk({ ok: true, note }, { status: 201 });
  });
}
