/**
 * Encore demo role switch (no login, per the pitch brief): one tap sets the session a role needs.
 *   label  -> HttpOnly A&R/DJ cookie (same as POST /api/dashboard/auth with DASHBOARD_DEMO_KEY)
 *   artist -> owner cookie for the demo artist's tracks (same cookie an upload sets)
 * Only answers the laptop itself (localhost + loopback peer IP); phones on the Wi-Fi only ever get the fan app.
 * Disable with DEMO_ROLE_SWITCH=0.
 */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { ARTIST_COOKIE, artistCookie, currentArtistId } from '@/server/encore/common';
import {
  clearArtistTracksCookieHeader,
  clearCookieHeader,
  clearDashboardCookieHeader,
  clearVoterCookieHeader,
  createDashboardCookieHeader,
} from '@/server/security/auth';
import { enforceRateLimit, internalError, jsonError, jsonOk, parseJsonBody } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEMO_ARTIST = 'Daria Prisma';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', '[::1]']);

const RoleSwitchSchema = z.object({
  role: z.string().trim().max(32).optional(),
});

function hostnameOf(rawHost: string | null | undefined): string {
  const host = (rawHost ?? '').trim().toLowerCase();
  if (!host) return '';
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0] ?? '';
}

function isLoopbackIp(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return LOOPBACK_IPS.has(raw.trim().toLowerCase());
}

function isLocal(req: Request): boolean {
  if (!LOCAL_HOSTS.has(hostnameOf(req.headers.get('host')))) return false;

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0];
  if (forwardedHost && !LOCAL_HOSTS.has(hostnameOf(forwardedHost))) return false;

  // Never permit tunnelled / proxied Cloudflare traffic.
  if (req.headers.get('cf-connecting-ip')) return false;

  const peerCandidates: string[] = [];

  const reqIp = (req as Request & { ip?: string }).ip;
  if (reqIp) {
    if (!isLoopbackIp(reqIp)) return false;
    peerCandidates.push(reqIp);
  }

  const realIp = req.headers.get('x-real-ip');
  if (realIp) {
    if (!isLoopbackIp(realIp)) return false;
    peerCandidates.push(realIp);
  }

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0 || !parts.every(isLoopbackIp)) return false;
    peerCandidates.push(parts[parts.length - 1]!);
  }

  // Require at least one verified loopback peer/forwarded IP so LAN Host-header spoofing fails closed.
  return peerCandidates.length > 0;
}

function enabled(req: Request): boolean {
  return process.env.DEMO_ROLE_SWITCH !== '0' && isLocal(req);
}

export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'demo:role:get', 120, 60_000);
  if (limited) return limited;
  return jsonOk({ enabled: enabled(req) });
}

export async function POST(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'demo:role', 30, 60_000);
  if (limited) return limited;
  if (!enabled(req)) return jsonError(403, 'forbidden', 'Schimbarea rolului merge doar pe laptopul de demo.');

  const parsed = await parseJsonBody(req, RoleSwitchSchema, { maxBytes: 1024, allowEmpty: true });
  if (!parsed.ok) return parsed.response;
  const role = parsed.data.role;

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
      headers.append('Set-Cookie', clearArtistTracksCookieHeader(req));
      headers.append('Set-Cookie', clearCookieHeader(ARTIST_COOKIE, { sameSite: 'Lax', req }));
      return jsonOk({ role }, { headers });
    }
    return jsonError(400, 'bad_request', 'Rol necunoscut.');
  } catch (err) {
    return internalError('demo:role', err);
  }
}
