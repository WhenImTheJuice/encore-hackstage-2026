/**
 * POST /api/artist/image?kind=avatar|banner|cover[&trackId=] with the raw image as the body.
 * PNG / JPEG / WebP up to 5 MB, checked by its first bytes; the old picture is deleted.
 */
import { randomUUID } from 'node:crypto';
import { query } from '@/server/db/client';
import { currentArtistId, IMAGE_MIME, MAX_IMAGE_BYTES, mediaUrl, ownsTrack, sniffImage } from '@/server/encore/common';
import { handle, HttpError, readBodyCapped } from '@/server/encore/http';
import { enforceRateLimit, jsonOk, logServerError } from '@/server/security/api-response';
import { getStorage } from '@/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handle('artist:image', async () => {
    const limited = enforceRateLimit(req, 'artist:image', 30, 60_000);
    if (limited) return limited;
    const url = new URL(req.url);
    const kind = url.searchParams.get('kind');
    if (kind !== 'avatar' && kind !== 'banner' && kind !== 'cover') throw new HttpError(400, 'Tip de imagine necunoscut.');

    // Verify artist authentication BEFORE reading any body bytes.
    let artistId: string | null;
    let trackId: string | null = null;
    if (kind === 'cover') {
      trackId = url.searchParams.get('trackId');
      artistId = trackId ? await ownsTrack(req, trackId) : null;
      if (!artistId) throw new HttpError(401, 'Doar artistul piesei poate schimba coperta.');
    } else {
      artistId = await currentArtistId(req);
      if (!artistId) throw new HttpError(401, 'Fă-ți întâi un profil de artist.');
    }

    const buf = await readBodyCapped(req, MAX_IMAGE_BYTES, 'Imaginea are peste 5 MB.');
    if (buf.length === 0) throw new HttpError(400, 'Alege o imagine.');
    const ext = sniffImage(buf);
    if (!ext) throw new HttpError(415, 'Merge doar PNG, JPG sau WebP.');

    const key = `images/${artistId}/${kind}-${randomUUID()}.${ext}`;
    const storage = getStorage();
    await storage.putObjectBuffer(key, buf, IMAGE_MIME[ext]);

    const prev =
      kind === 'cover'
        ? await query<{ k: string | null }>('SELECT cover_key AS k FROM tracks WHERE id = $1', [trackId])
        : await query<{ k: string | null }>(`SELECT ${kind}_key AS k FROM artists WHERE id = $1`, [artistId]);
    if (kind === 'cover') await query('UPDATE tracks SET cover_key = $2 WHERE id = $1', [trackId, key]);
    else await query(`UPDATE artists SET ${kind}_key = $2 WHERE id = $1`, [artistId, key]);
    const old = prev.rows[0]?.k;
    if (old && old.startsWith('images/')) {
      await storage.deleteObject(old).catch((err) => logServerError('artist:image:delete-old', err));
    }

    return jsonOk({ url: await mediaUrl(key) });
  });
}
