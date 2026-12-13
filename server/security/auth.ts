/**
 * HMAC-SHA256 signed tokens and HttpOnly session cookies.
 *
 * Token format: base64url(JSON payload) + "." + base64url(HMAC-SHA256(SESSION_HMAC_SECRET, payloadPart)).
 * Payload always carries `iat` and `exp` (unix seconds). Signatures are compared in constant time.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getEnv } from '@/server/env';
import { timingSafeEqualString } from '@/server/security/hash';

export const VOTER_COOKIE_NAME = 'hs_voter';
export const DASHBOARD_COOKIE_NAME = 'hs_dashboard';
export const ARTIST_TRACKS_COOKIE = 'hs_artist_tracks';
export const DASHBOARD_KEY_HEADER = 'x-dashboard-key';
export const ARTIST_TOKEN_HEADER = 'x-artist-token';

export const VOTER_SESSION_TTL_SECONDS = 24 * 60 * 60;
export const DASHBOARD_SESSION_TTL_SECONDS = 8 * 60 * 60;
export const ARTIST_TRACK_TTL_SECONDS = 24 * 60 * 60;

const MAX_ARTIST_COOKIE_TRACKS = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOKEN_LENGTH = 4096;

export interface SignedTokenClaims {
  iat: number;
  exp: number;
}

type HeaderCarrier = { headers: Headers };

/* -------------------------------------------------------------------------- */
/* Tokens                                                                      */
/* -------------------------------------------------------------------------- */

function sign(payloadPart: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadPart, 'utf8').digest('base64url');
}

function dashboardKeyFingerprint(): string {
  return createHash('sha256').update(getEnv().DASHBOARD_DEMO_KEY, 'utf8').digest('hex').slice(0, 16);
}

export function createSignedToken(
  payload: Record<string, unknown>,
  ttlSeconds: number,
  secret: string = getEnv().SESSION_HMAC_SECRET,
): string {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new Error('createSignedToken: ttlSeconds must be > 0');
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + Math.floor(ttlSeconds) };
  const payloadPart = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  return `${payloadPart}.${sign(payloadPart, secret)}`;
}

/** Returns the payload when the signature is valid and not expired; otherwise null. */
export function verifySignedToken<T extends Record<string, unknown> = Record<string, unknown>>(
  token: string | null | undefined,
  secret: string = getEnv().SESSION_HMAC_SECRET,
): (T & SignedTokenClaims) | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts as [string, string];
  if (!/^[A-Za-z0-9_-]+$/.test(payloadPart) || !/^[A-Za-z0-9_-]+$/.test(signaturePart)) return null;

  const expectedSig = sign(payloadPart, secret);
  const expected = Buffer.from(expectedSig, 'utf8');
  const provided = Buffer.from(signaturePart, 'utf8');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const claims = payload as Record<string, unknown>;
  if (typeof claims.exp !== 'number' || typeof claims.iat !== 'number') return null;
  if (claims.exp <= Math.floor(Date.now() / 1000)) return null;
  return claims as T & SignedTokenClaims;
}

/* -------------------------------------------------------------------------- */
/* Cookies                                                                     */
/* -------------------------------------------------------------------------- */

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name in out) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

export function getCookie(req: HeaderCarrier, name: string): string | undefined {
  return parseCookies(req.headers.get('cookie'))[name];
}

export function isSecureDeployment(req?: HeaderCarrier): boolean {
  const forwardedProto = req?.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  try {
    return getEnv().APP_BASE_URL.startsWith('https://');
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}

interface CookieOptions {
  maxAgeSeconds: number;
  sameSite: 'Strict' | 'Lax';
  req?: HeaderCarrier;
}

function serializeCookie(name: string, value: string, opts: CookieOptions): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${opts.sameSite}`,
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`,
  ];
  if (opts.maxAgeSeconds <= 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  if (isSecureDeployment(opts.req)) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookieHeader(
  name: string,
  opts: { sameSite?: 'Strict' | 'Lax'; req?: HeaderCarrier } = {},
): string {
  return serializeCookie(name, '', {
    maxAgeSeconds: 0,
    sameSite: opts.sameSite ?? 'Lax',
    req: opts.req,
  });
}

export function clearArtistTracksCookieHeader(req?: HeaderCarrier): string {
  return clearCookieHeader(ARTIST_TRACKS_COOKIE, { sameSite: 'Lax', req });
}

/* -------------------------------------------------------------------------- */
/* Voter session                                                               */
/* -------------------------------------------------------------------------- */

export type VoterKind = 'live_room' | 'ticket';

export interface VoterSession {
  voterId: string;
  kind: VoterKind;
}

interface VoterTokenPayload extends Record<string, unknown> {
  typ: 'voter';
  vid: string;
  knd: VoterKind;
}

export function createVoterCookieHeader(voterId: string, kind: VoterKind, req?: HeaderCarrier): string {
  if (!UUID_RE.test(voterId)) throw new Error('createVoterCookieHeader: voterId must be a UUID');
  const token = createSignedToken({ typ: 'voter', vid: voterId, knd: kind }, VOTER_SESSION_TTL_SECONDS);
  return serializeCookie(VOTER_COOKIE_NAME, token, {
    maxAgeSeconds: VOTER_SESSION_TTL_SECONDS,
    sameSite: 'Lax',
    req,
  });
}

export function clearVoterCookieHeader(req?: HeaderCarrier): string {
  return serializeCookie(VOTER_COOKIE_NAME, '', { maxAgeSeconds: 0, sameSite: 'Lax', req });
}

/** Decodes the signed voter cookie. Does NOT check the DB; callers should confirm the voter row exists. */
export function getVoterSessionFromRequest(req: HeaderCarrier): VoterSession | null {
  const payload = verifySignedToken<VoterTokenPayload>(getCookie(req, VOTER_COOKIE_NAME));
  if (!payload || payload.typ !== 'voter') return null;
  if (typeof payload.vid !== 'string' || !UUID_RE.test(payload.vid)) return null;
  if (payload.knd !== 'live_room' && payload.knd !== 'ticket') return null;
  return { voterId: payload.vid, kind: payload.knd };
}

/* -------------------------------------------------------------------------- */
/* Dashboard auth                                                              */
/* -------------------------------------------------------------------------- */

export interface DashboardAuthContext {
  actor: string;
  via: 'cookie' | 'header';
}

interface DashboardTokenPayload extends Record<string, unknown> {
  typ: 'dashboard';
  act: string;
  /** Short SHA-256 fingerprint of DASHBOARD_DEMO_KEY so key rotation revokes active cookies. */
  dkf: string;
}

const DEFAULT_DASHBOARD_ACTOR = 'ar-demo';

export function sanitizeActor(actor: string | undefined | null): string {
  const cleaned = (actor ?? '').replace(/[^\p{L}\p{N} _.:@-]/gu, '').trim().slice(0, 64);
  return cleaned.length >= 2 ? cleaned : DEFAULT_DASHBOARD_ACTOR;
}

/** Constant-time check of a candidate key against DASHBOARD_DEMO_KEY. */
export function isValidDashboardKey(candidate: string | null | undefined): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 512) return false;
  return timingSafeEqualString(candidate, getEnv().DASHBOARD_DEMO_KEY);
}

/**
 * Accepts either a valid signed `hs_dashboard` cookie (bound to current DASHBOARD_DEMO_KEY fingerprint)
 * or an `x-dashboard-key` header equal to DASHBOARD_DEMO_KEY (timing-safe).
 */
export function verifyDashboardAuth(req: HeaderCarrier): DashboardAuthContext | null {
  const payload = verifySignedToken<DashboardTokenPayload>(getCookie(req, DASHBOARD_COOKIE_NAME));
  if (
    payload &&
    payload.typ === 'dashboard' &&
    typeof payload.act === 'string' &&
    typeof payload.dkf === 'string' &&
    timingSafeEqualString(payload.dkf, dashboardKeyFingerprint())
  ) {
    return { actor: sanitizeActor(payload.act), via: 'cookie' };
  }
  const headerKey = req.headers.get(DASHBOARD_KEY_HEADER);
  if (headerKey && isValidDashboardKey(headerKey)) {
    return { actor: DEFAULT_DASHBOARD_ACTOR, via: 'header' };
  }
  return null;
}

export function createDashboardCookieHeader(actor?: string, req?: HeaderCarrier): string {
  const token = createSignedToken(
    { typ: 'dashboard', act: sanitizeActor(actor), dkf: dashboardKeyFingerprint() },
    DASHBOARD_SESSION_TTL_SECONDS,
  );
  return serializeCookie(DASHBOARD_COOKIE_NAME, token, {
    maxAgeSeconds: DASHBOARD_SESSION_TTL_SECONDS,
    sameSite: 'Strict',
    req,
  });
}

export function clearDashboardCookieHeader(req?: HeaderCarrier): string {
  return serializeCookie(DASHBOARD_COOKIE_NAME, '', { maxAgeSeconds: 0, sameSite: 'Strict', req });
}

/* -------------------------------------------------------------------------- */
/* Artist track ownership tokens & cookie                                      */
/* -------------------------------------------------------------------------- */

interface ArtistTrackTokenPayload extends Record<string, unknown> {
  typ: 'artist-track';
  tid: string;
}

interface ArtistTracksCookiePayload extends Record<string, unknown> {
  typ: 'artist-tracks';
  tids: string[];
}

export function createArtistTrackToken(
  trackId: string,
  ttlSeconds: number = ARTIST_TRACK_TTL_SECONDS,
): string {
  if (!UUID_RE.test(trackId)) throw new Error('createArtistTrackToken: trackId must be a UUID');
  return createSignedToken({ typ: 'artist-track', tid: trackId.toLowerCase() }, ttlSeconds);
}

export function verifyArtistTrackToken(
  token: string | null | undefined,
  expectedTrackId: string,
): boolean {
  if (!UUID_RE.test(expectedTrackId)) return false;
  const payload = verifySignedToken<ArtistTrackTokenPayload>(token);
  if (!payload || payload.typ !== 'artist-track' || typeof payload.tid !== 'string') return false;
  if (!UUID_RE.test(payload.tid)) return false;
  return timingSafeEqualString(payload.tid.toLowerCase(), expectedTrackId.toLowerCase());
}

export function getArtistTrackIdsFromCookie(req: HeaderCarrier): string[] {
  const raw = getCookie(req, ARTIST_TRACKS_COOKIE);
  if (!raw) return [];
  const payload = verifySignedToken<ArtistTracksCookiePayload>(raw);
  if (!payload || payload.typ !== 'artist-tracks' || !Array.isArray(payload.tids)) return [];
  return payload.tids
    .filter((id): id is string => typeof id === 'string' && UUID_RE.test(id))
    .map((id) => id.toLowerCase())
    .slice(-MAX_ARTIST_COOKIE_TRACKS);
}

export function appendArtistTrackCookie(
  req: HeaderCarrier,
  res: Response,
  trackId: string,
  ttlSeconds: number = ARTIST_TRACK_TTL_SECONDS,
): Response {
  if (!UUID_RE.test(trackId)) throw new Error('appendArtistTrackCookie: trackId must be a UUID');
  const normalized = trackId.toLowerCase();
  const existing = getArtistTrackIdsFromCookie(req).filter((id) => id !== normalized);
  const nextIds = [...existing, normalized].slice(-MAX_ARTIST_COOKIE_TRACKS);
  const token = createSignedToken({ typ: 'artist-tracks', tids: nextIds }, ttlSeconds);
  const cookieHeader = serializeCookie(ARTIST_TRACKS_COOKIE, token, {
    maxAgeSeconds: ttlSeconds,
    sameSite: 'Lax',
    req,
  });
  res.headers.append('Set-Cookie', cookieHeader);
  return res;
}

function extractBearerToken(req: HeaderCarrier): string | null {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Verifies access to a track's private artist/owner operations:
 * 1. Valid A&R dashboard session/header -> 'dashboard'
 * 2. Valid `x-artist-token` or `Authorization: Bearer ...` -> 'artist'
 * 3. Valid `hs_artist_tracks` HttpOnly cookie containing `trackId` -> 'artist'
 */
export function verifyTrackAccess(
  req: HeaderCarrier,
  trackId: string,
): 'dashboard' | 'artist' | null {
  if (!UUID_RE.test(trackId)) return null;
  if (verifyDashboardAuth(req)) return 'dashboard';

  const headerToken = req.headers.get(ARTIST_TOKEN_HEADER)?.trim() || extractBearerToken(req);
  if (headerToken && verifyArtistTrackToken(headerToken, trackId)) {
    return 'artist';
  }

  const normalized = trackId.toLowerCase();
  const cookieTrackIds = getArtistTrackIdsFromCookie(req);
  if (cookieTrackIds.includes(normalized)) {
    return 'artist';
  }

  return null;
}
