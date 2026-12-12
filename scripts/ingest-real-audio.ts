/**
 * HACKSTAGE 2026: Real Audio Ingestion Pipeline (`npm run ingest:real-audio`).
 *
 * Validates `seed/real-audio/manifest.json` with Zod, verifies real audio binary containers
 * via `verifyAudioBuffer` (MP3/WAV/FLAC magic bytes + duration <= 600s + size <= 25MB),
 * uploads audio through `getStorage().putObjectBuffer(...)`, upserts non-seed artists & tracks
 * (`is_seed = false`), runs `analyzeTrackById()` (using real Gemini 2.5 Flash when
 * `AI_PROVIDER=gemini` and `GEMINI_API_KEY` are configured), optionally auto-approves clean tracks,
 * records provenance in `audit_log`, and prints an ingestion summary table.
 *
 * Exits cleanly with code 0 when `tracks: []` is empty.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { analyzeTrackById } from '../server/analysis/pipeline';
import { closePool, query, withTransaction } from '../server/db/client';
import { appendAuditLog, getAnalysisBySha256 } from '../server/db/queries';
import { sha256Hex } from '../server/security/hash';
import {
  verifyAudioBuffer,
  type DetectedAudioFormat,
} from '../server/security/magic-bytes';
import { buildTrackStorageKey, getStorage } from '../server/storage';
import { SourceKindSchema } from '../shared/contracts';
import {
  PLATFORM_LIMITS,
  type AllowedAudioMimeType,
  type ContentFlag,
  type ModerationStatus,
} from '../shared/taxonomy';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_REAL_AUDIO_DIR = path.join(ROOT, 'seed', 'real-audio');
const DEFAULT_MANIFEST_PATH = path.join(DEFAULT_REAL_AUDIO_DIR, 'manifest.json');

const BLOCKING_AUTO_APPROVE_FLAGS: ReadonlySet<ContentFlag> = new Set([
  'explicit',
  'hate_suspected',
  'copyright_suspected',
]);

const FORMAT_TO_MIME: Readonly<Record<DetectedAudioFormat, AllowedAudioMimeType>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
};

export const RealAudioManifestTrackSchema = z
  .object({
    file: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^/\\\0]+$/, 'file must be a direct filename inside seed/real-audio/ without path separators'),
    stageName: z.string().trim().min(2).max(80),
    title: z.string().trim().min(1).max(120),
    sourceKind: SourceKindSchema.default('demo'),
    /** Provenance source description required for LICENSES.md auditability (falls back to attribution if omitted). */
    source: z.string().trim().min(2).max(300).optional(),
    license: z.string().trim().min(2).max(160),
    licenseUrl: z
      .union([z.string().trim().url().max(400), z.literal('')])
      .optional()
      .default(''),
    attribution: z.string().trim().min(2).max(300).optional(),
    bio: z.string().trim().max(PLATFORM_LIMITS.MAX_BIO_CHARS).optional().default(''),
    isSigned: z.boolean().optional().default(false),
    visibleToAr: z.boolean().optional().default(true),
    autoApprove: z.boolean().optional().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.source && !val.attribution) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source'],
        message: 'Provide explicit "source" or "attribution" provenance for LICENSES.md compliance.',
      });
    }
  });

export type RealAudioManifestTrack = z.infer<typeof RealAudioManifestTrackSchema>;

export const RealAudioManifestSchema = z
  .object({
    $comment: z.string().optional(),
    _example: z.record(z.unknown()).optional(),
    tracks: z.array(RealAudioManifestTrackSchema),
  })
  .strict();

export type RealAudioManifest = z.infer<typeof RealAudioManifestSchema>;

interface CliArgs {
  manifestPath: string;
  dryRun: boolean;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let manifestPath = DEFAULT_MANIFEST_PATH;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--manifest' && typeof argv[i + 1] === 'string') {
      manifestPath = path.resolve(process.cwd(), argv[i + 1]!);
      i++;
    }
  }

  return { manifestPath, dryRun };
}

function resolveSafeAudioPath(audioDir: string, fileName: string): string {
  const root = path.resolve(audioDir);
  const resolved = path.resolve(root, fileName);
  if (resolved === root || !resolved.startsWith(root + path.sep)) {
    throw new Error(`Unsafe file path rejected (path traversal blocked): ${fileName}`);
  }
  return resolved;
}

interface ValidatedLocalTrack {
  entry: RealAudioManifestTrack;
  provenanceSource: string;
  filePath: string;
  buffer: Buffer;
  sha256: string;
  detectedFormat: DetectedAudioFormat;
  mime: AllowedAudioMimeType;
  durationS: number;
}

export interface IngestedTrackSummary {
  file: string;
  trackId: string;
  stageName: string;
  title: string;
  format: DetectedAudioFormat;
  durationS: number;
  genre: string;
  vocal: string;
  language: string;
  moderation: ModerationStatus;
  cached: boolean;
  license: string;
}

export async function runIngestRealAudio(options?: Partial<CliArgs>): Promise<IngestedTrackSummary[]> {
  const manifestPath = options?.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const dryRun = options?.dryRun ?? false;

  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Failed to parse JSON in ${manifestPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const manifest = RealAudioManifestSchema.parse(rawJson);
  const audioDir = path.dirname(path.resolve(manifestPath));

  if (manifest.tracks.length === 0) {
    console.log(
      `[ingest:real-audio] Manifest valid: 0 tracks configured in ${path.relative(ROOT, manifestPath) || manifestPath}.`,
    );
    console.log(
      '[ingest:real-audio] Drop licensed MP3/WAV/FLAC files in seed/real-audio/, register them in manifest.json, and re-run npm run ingest:real-audio.',
    );
    return [];
  }

  // Phase 1: Validate all local files & binary headers before writing to storage or DB
  const validated: ValidatedLocalTrack[] = [];
  for (const entry of manifest.tracks) {
    const filePath = resolveSafeAudioPath(audioDir, entry.file);
    if (!existsSync(filePath)) {
      throw new Error(`Audio file listed in manifest does not exist: ${filePath}`);
    }
    const buffer = readFileSync(filePath);
    const check = await verifyAudioBuffer(buffer);
    if (!check.valid || !check.detectedFormat || !check.durationS) {
      throw new Error(
        `Invalid audio file "${entry.file}" (${check.code ?? 'invalid'}): ${check.reason ?? 'failed magic-bytes check'}`,
      );
    }

    validated.push({
      entry,
      provenanceSource: entry.source ?? entry.attribution ?? 'licensed-audio',
      filePath,
      buffer,
      sha256: sha256Hex(buffer),
      detectedFormat: check.detectedFormat,
      mime: FORMAT_TO_MIME[check.detectedFormat],
      durationS: check.durationS,
    });
  }

  if (dryRun) {
    console.log(
      `[ingest:real-audio] Dry-run OK: validated ${validated.length} audio file(s) (magic bytes + Zod schema).`,
    );
    return [];
  }

  const storage = getStorage();
  const summaries: IngestedTrackSummary[] = [];

  // Phase 2: Upsert storage, artist + track (`is_seed = false`), run AI analysis, and apply moderation
  for (const item of validated) {
    const { entry, buffer, sha256, detectedFormat, mime, durationS, provenanceSource } = item;

    const existingTrackRes = await query<{
      id: string;
      artist_id: string;
      storage_key: string;
    }>(
      `SELECT t.id, t.artist_id, t.storage_key
         FROM tracks t
         JOIN artists a ON a.id = t.artist_id
        WHERE t.is_seed = false
          AND (t.sha256 = $1 OR (lower(btrim(a.stage_name)) = lower(btrim($2)) AND lower(btrim(t.title)) = lower(btrim($3))))
        ORDER BY t.created_at ASC
        LIMIT 1`,
      [sha256, entry.stageName, entry.title],
    );

    const existingTrack = existingTrackRes.rows[0];
    const trackId = existingTrack?.id ?? randomUUID();
    const storageKey =
      existingTrack?.storage_key ?? buildTrackStorageKey(trackId, randomUUID(), detectedFormat);

    await storage.putObjectBuffer(storageKey, buffer, mime);

    await withTransaction(async (client) => {
      let artistId = existingTrack?.artist_id;

      if (!artistId) {
        const artistLookup = await client.query<{ id: string }>(
          `SELECT id
             FROM artists
            WHERE is_seed = false AND lower(btrim(stage_name)) = lower(btrim($1))
            ORDER BY created_at ASC
            LIMIT 1`,
          [entry.stageName],
        );
        artistId = artistLookup.rows[0]?.id;
      }

      if (artistId) {
        await client.query(
          `UPDATE artists
              SET stage_name = $2,
                  bio = $3,
                  is_signed = $4,
                  visible_to_ar = $5
            WHERE id = $1`,
          [artistId, entry.stageName, entry.bio, entry.isSigned, entry.visibleToAr],
        );
      } else {
        const insertedArtist = await client.query<{ id: string }>(
          `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
           VALUES ($1, $2, $3, $4, false)
           RETURNING id`,
          [entry.stageName, entry.bio, entry.isSigned, entry.visibleToAr],
        );
        artistId = insertedArtist.rows[0]?.id;
        if (!artistId) throw new Error(`Failed to upsert artist: ${entry.stageName}`);
      }

      const defaultHookEnd = Math.min(
        durationS,
        PLATFORM_LIMITS.HOOK_DURATION_SECONDS,
      );

      if (existingTrack) {
        await client.query(
          `UPDATE tracks
              SET artist_id = $2,
                  source_kind = $3,
                  title = $4,
                  storage_key = $5,
                  sha256 = $6,
                  mime = $7,
                  size_bytes = $8,
                  duration_s = $9,
                  rights_declared = true,
                  is_seed = false
            WHERE id = $1`,
          [
            trackId,
            artistId,
            entry.sourceKind,
            entry.title,
            storageKey,
            sha256,
            mime,
            buffer.length,
            durationS,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO tracks (
             id, artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
             duration_s, hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, 'uploaded', 'pending', true, false)`,
          [
            trackId,
            artistId,
            entry.sourceKind,
            entry.title,
            storageKey,
            sha256,
            mime,
            buffer.length,
            durationS,
            defaultHookEnd,
          ],
        );
      }
    });

    const analysisOutcome = await analyzeTrackById(trackId);
    const analysisRow = await getAnalysisBySha256(sha256);

    const flags = analysisRow?.content_flags ?? [];
    const hasBlockingFlag = flags.some((flag) => BLOCKING_AUTO_APPROVE_FLAGS.has(flag));
    const finalModeration: ModerationStatus =
      entry.autoApprove && !hasBlockingFlag ? 'approved' : 'pending';

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tracks
            SET moderation = $2
          WHERE id = $1`,
        [trackId, finalModeration],
      );

      await appendAuditLog(
        {
          actor: 'cli:ingest-real-audio',
          action: 'real_audio_ingested',
          targetType: 'track',
          targetId: trackId,
          details: {
            file: entry.file,
            stageName: entry.stageName,
            title: entry.title,
            sourceKind: entry.sourceKind,
            source: provenanceSource,
            license: entry.license,
            licenseUrl: entry.licenseUrl || null,
            attribution: entry.attribution ?? null,
            sha256,
            detectedFormat,
            durationS,
            analysisId: analysisOutcome.analysisId,
            analysisCached: analysisOutcome.cached,
            provider: analysisRow?.provider ?? null,
            model: analysisRow?.model ?? null,
            genre: analysisRow?.genre ?? null,
            vocal: analysisRow?.vocal ?? null,
            language: analysisRow?.language ?? null,
            contentFlags: flags,
            moderation: finalModeration,
          },
        },
        client,
      );
    });

    summaries.push({
      file: entry.file,
      trackId,
      stageName: entry.stageName,
      title: entry.title,
      format: detectedFormat,
      durationS,
      genre: analysisRow?.genre ?? 'altele',
      vocal: analysisRow?.vocal ?? 'unknown',
      language: analysisRow?.language ?? 'other',
      moderation: finalModeration,
      cached: analysisOutcome.cached,
      license: entry.license,
    });
  }

  console.log(`\n[ingest:real-audio] Successfully ingested ${summaries.length} real audio track(s):`);
  console.table(
    summaries.map((s) => ({
      file: s.file,
      artist: s.stageName,
      title: s.title,
      fmt: s.format,
      durS: s.durationS,
      genre: s.genre,
      vocal: s.vocal,
      lang: s.language,
      mod: s.moderation,
      cached: s.cached,
      license: s.license,
    })),
  );

  return summaries;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const args = parseCliArgs(process.argv.slice(2));
  runIngestRealAudio(args)
    .catch((err: unknown) => {
      console.error(
        `[ingest:real-audio] Failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool().catch(() => undefined);
    });
}
