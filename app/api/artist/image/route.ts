/**
 * POST /api/artist/image?kind=avatar|banner|cover[&trackId=] with the raw image as the body.
 * PNG / JPEG / WebP up to 5 MB, checked by its first bytes; the old picture is deleted.
 */
import { randomUUID } from 'node:crypto';
import { query } from '@/server/db/client';
import { currentArtistId, IMAGE_MIME, MAX_IMAGE_BYTES, mediaUrl, ownsTrack, sniffImage } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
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

    const declared = Number(req.headers.get('content-length') ?? 0);
    if (declared > MAX_IMAGE_BYTES) throw new HttpError(413, 'Imaginea are peste 5 MB.');
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length === 0) throw new HttpError(400, 'Alege o imagine.');
    if (buf.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'Imaginea are peste 5 MB.');
    const ext = sniffImage(buf);
    if (!ext) throw new HttpError(415, 'Merge doar PNG, JPG sau WebP.');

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
    if (old && old.startsWith('images/')) await storage.deleteObject(old).catch(() => undefined);

    return jsonOk({ url: await mediaUrl(key) });
  });
}
