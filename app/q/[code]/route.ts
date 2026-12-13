import { getOrCreateDeviceIdentity, recordQrScan } from '@/server/encore/qr';
import { enforceRateLimit } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /q/[code] : privacy-safe physical QR redirector (zero IP stored).
 * Issues a 1-year HttpOnly `hs_device` cookie on first scan and records a salted HMAC device hash.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ code: string }> },
): Promise<Response> {
  const limited = enforceRateLimit(req, 'qr:scan', 60, 60_000);
  if (limited) return limited;

  const { code } = await ctx.params;

  let redirectPath = '/vote';
  let setCookieHeader: string | null = null;

  try {
    const result = await recordQrScan(req, code);
    redirectPath = result.redirectPath;
    setCookieHeader = result.setCookieHeader;
  } catch {
    try {
      setCookieHeader = getOrCreateDeviceIdentity(req).setCookieHeader;
    } catch {
      setCookieHeader = null;
    }
    redirectPath = '/vote';
  }

  const headers = new Headers({
    Location: redirectPath,
    'Cache-Control': 'no-store, max-age=0',
  });
  if (setCookieHeader) {
    headers.append('Set-Cookie', setCookieHeader);
  }

  return new Response(null, { status: 302, headers });
}
