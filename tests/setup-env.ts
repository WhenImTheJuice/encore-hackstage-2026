/**
 * Vitest global setup: isolates ALL test runs onto DATABASE_URL_TEST and a temporary
 * local storage directory so tests NEVER mutate the live demo database or `.local-storage/`.
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resetEnvCache } from '@/server/env';

const ROOT = process.cwd();
const explicitLocalStorageDir = Boolean(process.env.LOCAL_STORAGE_DIR?.trim());
const explicitTrustProxy = process.env.TRUST_PROXY !== undefined;

function parseEnvFile(filePath: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!existsSync(filePath)) return parsed;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

function hydrateTestEnv(): void {
  const envFiles = ['.env.local', '.env'];
  for (const name of envFiles) {
    const entries = parseEnvFile(path.join(ROOT, name));
    for (const [key, value] of Object.entries(entries)) {
      if (key === 'TRUST_PROXY' && !explicitTrustProxy) continue;
      if (process.env[key] === undefined || process.env[key] === '') {
        process.env[key] = value;
      }
    }
  }

  if (process.env.ALLOW_LIVE_AI_IN_TESTS !== '1') {
    process.env.AI_PROVIDER = 'mock';
  }

  const testDbUrl = process.env.DATABASE_URL_TEST?.trim();
  if (testDbUrl) {
    process.env.DATABASE_URL = testDbUrl;
    if (!explicitLocalStorageDir) {
      process.env.LOCAL_STORAGE_DIR = path.join(os.tmpdir(), 'hackstage-2026-test-storage');
    }
  }

  resetEnvCache();
}

hydrateTestEnv();
