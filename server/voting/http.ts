/**
 * Route plumbing shared by the voting / dashboard API handlers.
 * Wraps the shared response helpers with: error mapping, voter-session resolution
 * and dashboard auth gating.
 */
import { randomUUID } from 'node:crypto';
import { query } from '@/server/db/client';
import { isUuid } from '@/server/db/queries';
import {
  createVoterCookieHeader,
  getVoterSessionFromRequest,
  verifyDashboardAuth,
  type DashboardAuthContext,
} from '@/server/security/auth';
import { internalError, jsonError } from '@/server/security/api-response';
import { saltedHash } from '@/server/security/hash';
import type { DataOrigin } from '@/shared/taxonomy';
import { ServiceError } from './errors';

export { jsonOk, jsonError, parseJsonBody, enforceRateLimit } from '@/server/security/api-response';

/** Runs a handler, mapping ServiceError -> ApiError envelope and anything else -> 500. */
export async function guarded(scope: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ServiceError) {
      return jsonError(err.status, err.code, err.message, err.details);
    }
    return internalError(scope, err);
  }
}

/** Dashboard gate: returns the auth context, or a ready-made 401 response. */
export function requireDashboard(
  req: Request,
): { ok: true; auth: DashboardAuthContext } | { ok: false; response: Response } {
  const auth = verifyDashboardAuth(req);
  if (!auth) {
    return { ok: false, response: jsonError(401, 'unauthorized', 'Acces interzis: autentificare dashboard necesară.') };
  }
  return { ok: true, auth };
}

export function parseUuidParam(value: string): string {
  if (!isUuid(value)) throw new ServiceError(400, 'validation_failed', 'Identificator invalid.');
  return value;
}

export interface ResolvedVoter {
  voterId: string;
  /** Data origin recorded on listens/votes. */
  dataOrigin: Extract<DataOrigin, 'live_room' | 'ticket'>;
  /** Set-Cookie value when a new anonymous session was created. */
  setCookie: string | null;
}

async function loadVoterKind(voterId: string): Promise<string | null> {
  const res = await query<{ kind: string }>('SELECT kind FROM voters WHERE id = $1', [voterId]);
  return res.rows[0]?.kind ?? null;
}

/** Existing, DB-confirmed voter session or 401. */
export async function requireVoter(req: Request): Promise<ResolvedVoter> {
  const session = getVoterSessionFromRequest(req);
  if (!session) throw new ServiceError(401, 'unauthorized', 'Sesiune de votant lipsă. Alătură-te din pagina principală.');
  const kind = await loadVoterKind(session.voterId);
  if (!kind) throw new ServiceError(401, 'unauthorized', 'Sesiune de votant invalidă.');
  return { voterId: session.voterId, dataOrigin: kind === 'ticket' ? 'ticket' : 'live_room', setCookie: null };
}

/**
 * Voter from the signed cookie, or a brand-new anonymous `live_room` voter
 * (random token stored only as a salted hash; zero PII) with an HttpOnly cookie.
 */
export async function getOrCreateVoter(req: Request): Promise<ResolvedVoter> {
  const session = getVoterSessionFromRequest(req);
  if (session) {
    const kind = await loadVoterKind(session.voterId);
    if (kind) {
      return { voterId: session.voterId, dataOrigin: kind === 'ticket' ? 'ticket' : 'live_room', setCookie: null };
    }
  }
  const codeHash = saltedHash(`live_room:${randomUUID()}`);
  const res = await query<{ id: string }>(
    `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
    [codeHash],
  );
  const id = res.rows[0]?.id;
  if (!id) throw new Error('voter insert returned no id');
  return { voterId: id, dataOrigin: 'live_room', setCookie: createVoterCookieHeader(id, 'live_room', req) };
}

/** Appends a Set-Cookie header to a Response. */
export function withSetCookie(res: Response, cookie: string | null): Response {
  if (cookie) res.headers.append('Set-Cookie', cookie);
  return res;
}
