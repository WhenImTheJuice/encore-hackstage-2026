/**
 * Shared parameterized queries used across API routes and the analysis pipeline.
 */
import type { QueryResultRow } from 'pg';
import type {
  ConfidenceLevel,
  ContentFlag,
  Genre,
  Language,
  ModerationStatus,
  Mood,
  SourceKind,
  TrackStatus,
  VocalType,
} from '@/shared/taxonomy';
import type { CandidateHook } from '@/shared/contracts';
import { query, type Queryable } from '@/server/db/client';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/* -------------------------------------------------------------------------- */
/* audit_log (append-only)                                                    */
/* -------------------------------------------------------------------------- */

export interface AuditLogEntry {
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  details?: Record<string, unknown>;
}

/** Appends one audit_log row and returns its id. Pass `client` to join an open transaction. */
export async function appendAuditLog(entry: AuditLogEntry, client?: Queryable): Promise<number> {
  const actor = entry.actor.trim().slice(0, 120) || 'system';
  const action = entry.action.trim().slice(0, 80);
  const targetType = entry.targetType.trim().slice(0, 60);
  const targetId = entry.targetId.trim().slice(0, 120);
  if (!action || !targetType || !targetId) {
    throw new Error('appendAuditLog: action, targetType and targetId are required');
  }
  const { rows } = await query<{ id: number }>(
    `INSERT INTO audit_log (actor, action, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id`,
    [actor, action, targetType, targetId, JSON.stringify(entry.details ?? {})],
    client,
  );
  const id = rows[0]?.id;
  if (typeof id !== 'number') throw new Error('appendAuditLog: insert returned no id');
  return id;
}

/* -------------------------------------------------------------------------- */
/* tracks + artists                                                           */
/* -------------------------------------------------------------------------- */

export interface TrackWithArtistRow extends QueryResultRow {
  id: string;
  artist_id: string;
  source_kind: SourceKind;
  title: string;
  storage_key: string;
  sha256: string | null;
  mime: string;
  size_bytes: number;
  duration_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  status: TrackStatus;
  moderation: ModerationStatus;
  rights_declared: boolean;
  is_seed: boolean;
  created_at: Date;
  artist_stage_name: string;
  artist_bio: string | null;
  artist_is_signed: boolean;
  artist_visible_to_ar: boolean;
  artist_is_seed: boolean;
}

export async function getTrackWithArtist(
  trackId: string,
  client?: Queryable,
): Promise<TrackWithArtistRow | null> {
  if (!isUuid(trackId)) return null;
  const { rows } = await query<TrackWithArtistRow>(
    `SELECT t.id, t.artist_id, t.source_kind, t.title, t.storage_key, t.sha256, t.mime,
            t.size_bytes, t.duration_s, t.hook_start_s, t.hook_end_s, t.status, t.moderation,
            t.rights_declared, t.is_seed, t.created_at,
            a.stage_name    AS artist_stage_name,
            a.bio           AS artist_bio,
            a.is_signed     AS artist_is_signed,
            a.visible_to_ar AS artist_visible_to_ar,
            a.is_seed       AS artist_is_seed
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
      WHERE t.id = $1`,
    [trackId],
    client,
  );
  return rows[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/* analyses (SHA-256 content-addressed cache)                                 */
/* -------------------------------------------------------------------------- */

export interface AnalysisRow extends QueryResultRow {
  id: string;
  sha256: string;
  provider: string;
  model: string;
  genre: Genre;
  secondary_genre: Genre | null;
  manual_genre_override: Genre | null;
  moods: Mood[];
  language: Language;
  vocal: VocalType;
  confidence: ConfidenceLevel;
  distinctive: string;
  strengths: string[];
  gaps: string[];
  mentorship_notes: string[];
  content_flags: ContentFlag[];
  transcript_excerpt: string | null;
  candidate_hooks: CandidateHook[];
  ugc_captions: string[];
  tokens_in: number;
  tokens_out: number;
  estimated_cost_usd: number;
  latency_ms: number;
  created_at: Date;
}

export async function getAnalysisBySha256(sha256: string, client?: Queryable): Promise<AnalysisRow | null> {
  if (!SHA256_RE.test(sha256)) return null;
  const { rows } = await query<AnalysisRow>(
    `SELECT id, sha256, provider, model, genre, secondary_genre, manual_genre_override, moods,
            language, vocal, confidence, distinctive, strengths, gaps, mentorship_notes,
            content_flags, transcript_excerpt, candidate_hooks, ugc_captions, tokens_in,
            tokens_out, estimated_cost_usd, latency_ms, created_at
       FROM analyses
      WHERE sha256 = $1`,
    [sha256],
    client,
  );
  return rows[0] ?? null;
}
