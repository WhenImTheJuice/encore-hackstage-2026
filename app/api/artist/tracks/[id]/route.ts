/**
 * PATCH /api/artist/tracks/:id : live edits after the studio notes, no re-upload.
 *   title, own tags, the line fans read (caption), which 15 s fans hear (hook) and
 *   cut intro / outro for the full song (trim). Applies to the very next listener.
 */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { ownsTrack } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Tag = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Un tag are minim 2 litere.')
  .max(24, 'Un tag are maxim 24 de litere.')
  .regex(/^[\p{L}\p{N} &'+-]+$/u, 'Tagurile au doar litere și cifre.');

const Patch = z.object({
  title: z.string().trim().min(1, 'Titlul nu poate fi gol.').max(120).optional(),
  tags: z.array(Tag).max(8, 'Maxim 8 taguri.').optional(),
  caption: z.string().trim().max(120, 'Maxim 120 de caractere.').nullable().optional(),
  hookStartS: z.number().min(0).optional(),
  trimStartS: z.number().min(0).nullable().optional(),
  trimEndS: z.number().positive().nullable().optional(),
});

const r1 = (n: number) => Math.round(n * 10) / 10;

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:track:edit', async () => {
    const limited = enforceRateLimit(req, 'artist:track:edit', 90, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei o poate modifica.');
    const input = await body(req, Patch);
    if (input.caption !== undefined && input.caption !== null && input.caption.length > 0 && input.caption.length < 5) {
      throw new HttpError(400, 'Fraza are minim 5 caractere.');
    }

    const cur = await query<{
      duration_s: string | null; hook_start_s: string; hook_end_s: string;
      trim_start_s: string | null; trim_end_s: string | null;
    }>('SELECT duration_s, hook_start_s, hook_end_s, trim_start_s, trim_end_s FROM tracks WHERE id = $1', [id]);
    const t = cur.rows[0];
    if (!t) throw new HttpError(404, 'Piesa nu a fost găsită.');

    const hookLen = PLATFORM_LIMITS.HOOK_DURATION_SECONDS;
    const duration = t.duration_s === null ? Number(t.hook_end_s) : Number(t.duration_s);
    const has = (k: keyof typeof input) => Object.prototype.hasOwnProperty.call(input, k);

    let trimStart = has('trimStartS') ? input.trimStartS ?? 0 : Number(t.trim_start_s ?? 0);
    let trimEnd = has('trimEndS') ? input.trimEndS ?? duration : Number(t.trim_end_s ?? duration);
    trimStart = r1(Math.max(0, Math.min(trimStart, duration)));
    trimEnd = r1(Math.max(0, Math.min(trimEnd, duration)));
    const span = Math.min(hookLen, duration);
    if (trimEnd - trimStart < span) throw new HttpError(400, `Lasă cel puțin ${Math.round(span)} secunde din piesă.`);

    // The 15 s fans hear always sits inside what is left after trimming.
    let hookStart = has('hookStartS') ? input.hookStartS! : Number(t.hook_start_s);
    hookStart = r1(Math.max(trimStart, Math.min(hookStart, trimEnd - span)));
    const hookEnd = r1(hookStart + span);

    const caption = has('caption') ? (input.caption ? input.caption : null) : undefined;
    const timing = has('hookStartS') || has('trimStartS') || has('trimEndS');
    const visible = timing || has('caption') || has('title');
    await query(
      `UPDATE tracks SET
         title = COALESCE($2, title),
         artist_tags = COALESCE($3::jsonb, artist_tags),
         caption_override = CASE WHEN $4::boolean THEN $5 ELSE caption_override END,
         hook_start_s = CASE WHEN $10::boolean THEN $6 ELSE hook_start_s END,
         hook_end_s = CASE WHEN $10::boolean THEN $7 ELSE hook_end_s END,
         trim_start_s = CASE WHEN $10::boolean THEN $8 ELSE trim_start_s END,
         trim_end_s = CASE WHEN $10::boolean THEN $9 ELSE trim_end_s END,
         edited_at = CASE WHEN $11::boolean THEN now() ELSE edited_at END
       WHERE id = $1`,
      [
        id,
        input.title ?? null,
        input.tags ? JSON.stringify([...new Set(input.tags)]) : null,
        caption !== undefined,
        caption ?? null,
        hookStart,
        hookEnd,
        trimStart > 0 ? trimStart : null,
        trimEnd < duration ? trimEnd : null,
        timing,
        visible,
      ],
    );
    await appendAuditLog({
      actor: 'artist',
      action: 'track.live_edit',
      targetType: 'track',
      targetId: id,
      details: { fields: Object.keys(input), hookStart, hookEnd, trimStart, trimEnd },
    }).catch(() => undefined);

    return jsonOk({ ok: true, hookStartS: hookStart, hookEndS: hookEnd, trimStartS: trimStart, trimEndS: trimEnd });
  });
}
