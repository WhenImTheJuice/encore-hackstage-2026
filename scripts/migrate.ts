/**
 * Applies SQL migrations from ./migrations in lexical order (0001_init.sql first).
 *
 *   npm run db:migrate            apply pending migrations
 *   npm run db:migrate -- --status list applied / pending without changing anything
 *
 * - DATABASE_URL comes from the process env, then .env.local, then .env (existing env wins).
 * - Each file runs in its own transaction and is recorded in schema_migrations with a SHA-256
 *   checksum. A changed checksum for an applied file aborts: write a new migration instead.
 * - A session advisory lock serialises concurrent runs (CI + local, multiple agents).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'migrations');
const ADVISORY_LOCK_KEY = 2026_1212;
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

function loadEnvFiles(): void {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (existsSync(file)) {
      // Node >= 20.12: does not override variables already present in process.env.
      process.loadEnvFile(file);
    }
  }
}

function redact(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<unparseable DATABASE_URL>';
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

async function readMigrations(): Promise<MigrationFile[]> {
  const entries = await readdir(MIGRATIONS_DIR);
  const names = entries.filter((n) => MIGRATION_FILE.test(n)).sort();
  if (names.length === 0) {
    throw new Error(`No migrations found in ${MIGRATIONS_DIR}`);
  }
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(path.join(MIGRATIONS_DIR, name), 'utf8');
      return { name, sql, checksum: sha256(sql) };
    }),
  );
}

async function main(): Promise<void> {
  loadEnvFiles();
  const statusOnly = process.argv.includes('--status');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set (checked process env, .env.local, .env)');
  }

  const migrations = await readMigrations();
  const client = new pg.Client({ connectionString: databaseUrl, application_name: 'hackstage-migrate' });
  await client.connect();
  console.log(`[migrate] connected to ${redact(databaseUrl)}`);

  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name        text PRIMARY KEY,
        checksum    text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));

    for (const m of migrations) {
      const prior = applied.get(m.name);
      if (prior !== undefined && prior !== m.checksum) {
        throw new Error(
          `Checksum mismatch for applied migration ${m.name}. Do not edit applied migrations; add a new numbered file.`,
        );
      }
    }

    const pending = migrations.filter((m) => !applied.has(m.name));

    if (statusOnly) {
      for (const m of migrations) {
        console.log(`[migrate] ${applied.has(m.name) ? 'applied ' : 'pending '} ${m.name}`);
      }
      return;
    }

    if (pending.length === 0) {
      console.log('[migrate] schema is up to date');
      return;
    }

    for (const m of pending) {
      const started = Date.now();
      try {
        await client.query('BEGIN');
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [m.name, m.checksum]);
        await client.query('COMMIT');
        console.log(`[migrate] applied ${m.name} in ${Date.now() - started} ms`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Migration ${m.name} failed and was rolled back: ${(err as Error).message}`, { cause: err });
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(`[migrate] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
