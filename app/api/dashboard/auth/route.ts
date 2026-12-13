import { z } from 'zod';
import { appendAuditLog } from '@/server/db/queries';
import {
  clearDashboardCookieHeader,
  createDashboardCookieHeader,
  isValidDashboardKey,
  sanitizeActor,
  verifyDashboardAuth,
} from '@/server/security/auth';
import {
  enforceRateLimit,
  jsonError,
  jsonOk,
  logServerError,
  parseJsonBody,
} from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DashboardLoginSchema = z.object({
  key: z.string().min(1).max(512),
  actor: z.string().trim().max(64).optional(),
});

export async function POST(req: Request): Promise<Response> {
  // General flood cap on login endpoint; strict 5/min brute-force cap is charged on invalid keys below.
  const limited = enforceRateLimit(req, 'dashboard:auth', 30, 60_000);
  if (limited) return limited;

  const parsed = await parseJsonBody(req, DashboardLoginSchema, { maxBytes: 2 * 1024 });
  if (!parsed.ok) return parsed.response;

  if (!isValidDashboardKey(parsed.data.key)) {
    const failedLimited = enforceRateLimit(req, 'dashboard:auth:failed', 5, 60_000);
    if (failedLimited) return failedLimited;
    return jsonError(401, 'unauthorized', 'Cheie de acces invalidă.');
  }

  const actor = sanitizeActor(parsed.data.actor);
  try {
    await appendAuditLog({
      actor,
      action: 'dashboard.login',
      targetType: 'dashboard',
      targetId: 'session',
      details: {},
    });
  } catch (err) {
    logServerError('dashboard:auth:audit', err);
  }

  return jsonOk(
    { authenticated: true, actor },
    { headers: { 'Set-Cookie': createDashboardCookieHeader(actor, req) } },
  );
}

export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'dashboard:auth:get', 120, 60_000);
  if (limited) return limited;
  const auth = verifyDashboardAuth(req);
  return jsonOk(auth ? { authenticated: true, actor: auth.actor, via: auth.via } : { authenticated: false });
}

export async function DELETE(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'dashboard:auth:delete', 30, 60_000);
  if (limited) return limited;
  return jsonOk({ authenticated: false }, { headers: { 'Set-Cookie': clearDashboardCookieHeader(req) } });
}
