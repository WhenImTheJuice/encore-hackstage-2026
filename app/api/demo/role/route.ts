/**
 * Encore demo role switch (no login, per the pitch brief): one tap sets the session a role needs.
 *   label  -> HttpOnly A&R/DJ cookie (same as POST /api/dashboard/auth with DASHBOARD_DEMO_KEY)
 *   artist -> owner cookie for the demo artist's tracks (same cookie an upload sets)
 * Only answers the laptop itself (localhost); phones on the Wi-Fi only ever get the fan app.
 * Disable with DEMO_ROLE_SWITCH=0.
 */
import { query } from '@/server/db/client';
import { ARTIST_COOKIE, artistCookie, currentArtistId } from '@/server/encore/common';
import {
  ARTIST_TRACKS_COOKIE,
  clearDashboardCookieHeader,
  clearVoterCookieHeader,
  createDashboardCookieHeader,
} from '@/server/security/auth';
import { internalError, jsonError, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEMO_ARTIST = 'Daria Prisma';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLocal(req: Request): boolean {
  const host = (req.headers.get('host') ?? '').toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0] ?? '';
  return LOCAL_HOSTS.has(name);
}

function enabled(req: Request): boolean {
  return process.env.DEMO_ROLE_SWITCH !== '0' && isLocal(req);
}

export async function GET(req: Request): Promise<Response> {
  return jsonOk({ enabled: enabled(req) });
}

export async function POST(req: Request): Promise<Response> {
  if (!enabled(req)) return jsonError(403, 'forbidden', 'Schimbarea rolului merge doar pe laptopul de demo.');
  const body = (await req.json().catch(() => null)) as { role?: string } | null;
  const role = body?.role;
  try {
    if (role === 'label') {
      return jsonOk({ role }, { headers: { 'Set-Cookie': createDashboardCookieHeader('Demo A&R', req) } });
    }
    if (role === 'artist') {
      // Keep the profile this laptop already has (ids from before `db:reset-demo` no longer resolve).
      const current = await currentArtistId(req);
      if (current) return jsonOk({ role, artistId: current });
      const { rows } = await query<{ id: string }>(
        'SELECT id FROM artists WHERE stage_name = $1 ORDER BY created_at LIMIT 1',
        [DEMO_ARTIST],
      );
      const demo = rows[0];
      if (!demo) return jsonOk({ role, artistId: null });
      return jsonOk({ role, artistId: demo.id }, { headers: { 'Set-Cookie': artistCookie(demo.id, req) } });
    }
    if (role === 'fan') return jsonOk({ role });
    if (role === 'reset') {
      // Fresh demo on this laptop: new anonymous listener, no ticket, no owned uploads, no A&R session.
      const headers = new Headers();
      headers.append('Set-Cookie', clearVoterCookieHeader(req));
      headers.append('Set-Cookie', clearDashboardCookieHeader(req));
      headers.append('Set-Cookie', `${ARTIST_TRACKS_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
      headers.append('Set-Cookie', `${ARTIST_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
      return jsonOk({ role }, { headers });
    }
    return jsonError(400, 'bad_request', 'Rol necunoscut.');
  } catch (err) {
    return internalError('demo:role', err);
  }
}
