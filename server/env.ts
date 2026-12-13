/**
 * Server-only environment loader validated with Zod.
 *
 * - Reads `process.env`; when keys are missing (scripts run via tsx, vitest), it auto-loads
 *   `.env.local` then `.env` from the project root without overriding existing values.
 * - Empty strings are treated as "unset" so `.env.example`-style blanks fall back to defaults.
 * - Validation errors list only variable NAMES, never values (zero secrets in logs).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
const secret = (min: number) => z.preprocess(emptyToUndefined, z.string().min(min));
const optionalSecret = (min: number) => z.preprocess(emptyToUndefined, z.string().min(min).optional());
const withDefault = <T extends z.ZodTypeAny>(schema: T, fallback: z.input<T>) =>
  z.preprocess(emptyToUndefined, schema.default(fallback));

const EnvSchema = z
  .object({
    NODE_ENV: withDefault(z.enum(['development', 'production', 'test']), 'development'),

    DATABASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .min(1)
        .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgres:// or postgresql:// URL'),
    ),

    STORAGE_DRIVER: withDefault(z.enum(['local', 's3']), 'local'),
    LOCAL_STORAGE_DIR: withDefault(z.string().trim().min(1), '.local-storage'),
    LOCAL_STORAGE_SIGNING_SECRET: optionalSecret(32),
    S3_ENDPOINT: z.preprocess(emptyToUndefined, z.string().url().optional()),
    S3_REGION: optionalString,
    S3_BUCKET: optionalString,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,

    AI_PROVIDER: withDefault(z.enum(['gemini', 'mock']), 'mock'),
    GEMINI_API_KEY: optionalString,
    GEMINI_MODEL: withDefault(z.string().trim().min(1), 'gemini-2.5-flash'),

    HASH_SALT: secret(16),
    SESSION_HMAC_SECRET: secret(32),
    DASHBOARD_DEMO_KEY: secret(8),

    UGC_WORKER_URL: withDefault(z.string().url(), 'http://127.0.0.1:4100'),
    UGC_WORKER_SECRET: optionalSecret(16),
    UGC_WORKER_PORT: withDefault(z.coerce.number().int().min(1).max(65535), 4100),
    UGC_ALLOW_LOCAL_FALLBACK: z.preprocess(
      emptyToUndefined,
      z
        .enum(['0', '1', 'true', 'false'])
        .transform((v) => v === '1' || v === 'true')
        .default('0'),
    ),
    FFMPEG_BIN: optionalString,
    FFPROBE_BIN: optionalString,

    APP_BASE_URL: withDefault(z.string().url(), 'http://127.0.0.1:3000'),
    MIN_LISTENS: withDefault(z.coerce.number().int().positive().max(10_000), PLATFORM_LIMITS.DEFAULT_MIN_LISTENS),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 'local' && !env.LOCAL_STORAGE_SIGNING_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['LOCAL_STORAGE_SIGNING_SECRET'],
        message: 'required (min 32 chars) when STORAGE_DRIVER=local',
      });
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const key of ['S3_REGION', 'S3_BUCKET'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'required when STORAGE_DRIVER=s3' });
        }
      }
      if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['S3_SECRET_ACCESS_KEY'],
          message: 'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together',
        });
      }
    }
    if (env.AI_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_API_KEY'],
        message: 'required when AI_PROVIDER=gemini',
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

const ENV_FILES = ['.env.local', '.env'] as const;
const REQUIRED_KEYS = ['DATABASE_URL', 'HASH_SALT', 'SESSION_HMAC_SECRET', 'DASHBOARD_DEMO_KEY'] as const;

let cachedEnv: Env | null = null;
let envFilesLoaded = false;

function loadEnvFilesIfMissing(): void {
  if (envFilesLoaded) return;
  envFilesLoaded = true;
  const missing = REQUIRED_KEYS.some((key) => !process.env[key]);
  if (!missing) return;
  if (typeof process.loadEnvFile !== 'function') return;
  for (const name of ENV_FILES) {
    const file = path.resolve(process.cwd(), name);
    if (existsSync(file)) {
      // Node >= 20.12: never overrides variables already present in process.env.
      process.loadEnvFile(file);
    }
  }
}

export class EnvValidationError extends Error {
  readonly invalidKeys: string[];
  constructor(invalidKeys: string[], summary: string) {
    super(`Invalid server environment: ${summary}`);
    this.name = 'EnvValidationError';
    this.invalidKeys = invalidKeys;
  }
}

/** Returns the validated, cached server environment. Throws EnvValidationError (names only, no values). */
export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;
  loadEnvFilesIfMissing();
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      key: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    const keys = [...new Set(issues.map((i) => i.key))];
    const summary = issues.map((i) => `${i.key}: ${i.message}`).join('; ');
    throw new EnvValidationError(keys, summary);
  }
  cachedEnv = Object.freeze(parsed.data) as Env;
  return cachedEnv;
}

/** Test helper: drop the cached environment so the next getEnv() re-reads process.env. */
export function resetEnvCache(): void {
  cachedEnv = null;
  envFilesLoaded = false;
}

/** Absolute path of the local storage root (resolved against cwd). */
export function getLocalStorageRoot(env: Env = getEnv()): string {
  return path.resolve(process.cwd(), env.LOCAL_STORAGE_DIR);
}
