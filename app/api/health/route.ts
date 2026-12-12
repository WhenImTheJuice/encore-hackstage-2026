import { getEnv, getLocalStorageRoot } from '@/server/env';
import { getAiRuntimeStatus } from '@/server/analysis/provider';
import { pingDatabase } from '@/server/db/client';
import { enforceRateLimit, jsonOk, logServerError } from '@/server/security/api-response';
import { access, constants, mkdir } from 'node:fs/promises';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DB_PING_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'health', 120, 60_000);
  if (limited) return limited;

  let env;
  try {
    env = getEnv();
  } catch (err) {
    logServerError('health', err);
    return jsonOk(
      { status: 'error', checks: { env: { ok: false } }, timestamp: new Date().toISOString() },
      { status: 503 },
    );
  }

  const db: { ok: boolean; latencyMs?: number } = { ok: false };
  try {
    db.latencyMs = await withTimeout(pingDatabase(), DB_PING_TIMEOUT_MS);
    db.ok = true;
  } catch (err) {
    logServerError('health:db', err);
  }

  const storage: { ok: boolean; driver: 'local' | 's3' } = { ok: true, driver: env.STORAGE_DRIVER };
  if (env.STORAGE_DRIVER === 'local') {
    try {
      const root = getLocalStorageRoot(env);
      await mkdir(root, { recursive: true });
      await access(root, constants.R_OK | constants.W_OK);
    } catch (err) {
      storage.ok = false;
      logServerError('health:storage', err);
    }
  }

  const aiRuntime = getAiRuntimeStatus();
  const ai = {
    ok: aiRuntime.effectiveProvider === 'mock' || Boolean(env.GEMINI_API_KEY),
    mode: aiRuntime.effectiveProvider,
    configuredMode: aiRuntime.configuredProvider,
    model: aiRuntime.model,
    runtimeStatus: aiRuntime.status,
    runtimeLabel: aiRuntime.label,
    lastFallbackReason: aiRuntime.lastFallbackReason,
  };

  const healthy = db.ok && storage.ok && ai.ok;
  return jsonOk(
    {
      status: healthy ? 'ok' : 'degraded',
      aiRuntimeStatus: aiRuntime.status,
      aiRuntimeLabel: aiRuntime.label,
      checks: { env: { ok: true }, db, storage, ai },
      timestamp: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 },
  );
}
