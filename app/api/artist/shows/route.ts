/** The artist's concerts (shown to fans who saved their songs, in Line-up). */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { currentArtistId, showView, type ShowRow } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handle('artist:shows', async () => {
    const artistId = await currentArtistId(req);
    if (!artistId) return jsonOk({ shows: [] });
    const r = await query<ShowRow>(
      `SELECT id, starts_on, city, venue, ticket_url FROM artist_shows
        WHERE artist_id = $1 AND starts_on >= current_date ORDER BY starts_on`,
      [artistId],
    );
    return jsonOk({ shows: r.rows.map(showView) });
  });
}

export async function POST(req: Request): Promise<Response> {
  return handle('artist:shows:add', async () => {
    const limited = enforceRateLimit(req, 'artist:shows', 30, 60_000);
    if (limited) return limited;
    const artistId = await currentArtistId(req);
    if (!artistId) throw new HttpError(401, 'Fă-ți întâi un profil de artist.');
    const input = await body(
      req,
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Alege data.'),
        city: z.string().trim().min(2, 'Scrie orașul.').max(60),
        venue: z.string().trim().min(2, 'Scrie locul.').max(80),
        ticketUrl: z.string().trim().url('Link de bilete invalid.').regex(/^https?:\/\//).max(500).nullable().optional().or(z.literal('')),
      }),
    );
    const r = await query<ShowRow>(
      `INSERT INTO artist_shows (artist_id, starts_on, city, venue, ticket_url)
       SELECT $1, $2::date, $3, $4, $5 WHERE $2::date >= current_date
       RETURNING id, starts_on, city, venue, ticket_url`,
      [artistId, input.date, input.city, input.venue, input.ticketUrl || null],
    );
    if (!r.rows[0]) throw new HttpError(400, 'Data a trecut deja.');
    return jsonOk({ show: showView(r.rows[0]) }, { status: 201 });
  });
}
