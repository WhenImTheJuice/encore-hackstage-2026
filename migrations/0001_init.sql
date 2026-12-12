-- HACKSTAGE 2026 :: 0001_init.sql
-- PostgreSQL 16 deterministic initial migration.
-- Exact 10 tables matching specification section 6 + append-only audit trigger and qualified-vote trigger.
-- Privacy: zero raw emails, IPs, or ticket codes; only salted SHA-256 hashes.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. artists
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS artists (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage_name     text NOT NULL CHECK (char_length(btrim(stage_name)) BETWEEN 2 AND 80),
  bio            text CHECK (bio IS NULL OR char_length(bio) <= 500),
  is_signed      boolean NOT NULL DEFAULT false,
  visible_to_ar  boolean NOT NULL DEFAULT true,
  is_seed        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2. tracks
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tracks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id       uuid NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  source_kind     text NOT NULL CHECK (source_kind IN ('demo', 'talent_program', 'pre_release')),
  title           text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  storage_key     text NOT NULL UNIQUE CHECK (char_length(storage_key) BETWEEN 1 AND 512),
  sha256          text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  mime            text NOT NULL CHECK (mime IN (
                    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
                    'audio/wave', 'audio/flac', 'audio/x-flac')),
  size_bytes      bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  duration_s      numeric CHECK (duration_s IS NULL OR (duration_s > 0 AND duration_s <= 600)),
  hook_start_s    numeric NOT NULL DEFAULT 0 CHECK (hook_start_s >= 0),
  hook_end_s      numeric NOT NULL DEFAULT 15 CHECK (hook_end_s > hook_start_s),
  status          text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'analyzing', 'ready', 'failed')),
  moderation      text NOT NULL DEFAULT 'pending' CHECK (moderation IN ('pending', 'approved', 'rejected')),
  rights_declared boolean NOT NULL DEFAULT true,
  is_seed         boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tracks_artist_idx ON tracks (artist_id);
CREATE INDEX IF NOT EXISTS tracks_sha256_idx ON tracks (sha256) WHERE sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS tracks_source_kind_idx ON tracks (source_kind);
CREATE INDEX IF NOT EXISTS tracks_status_moderation_idx ON tracks (status, moderation);
CREATE INDEX IF NOT EXISTS tracks_created_at_idx ON tracks (created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. analyses (SHA-256 content-addressed cache; zero BPM/key)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS analyses (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256                text UNIQUE NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  provider              text NOT NULL,
  model                 text NOT NULL,
  genre                 text NOT NULL CHECK (genre IN (
                          'trap', 'drill', 'hip_hop', 'pop', 'indie_alternativ', 'rnb_soul',
                          'house', 'techno', 'drum_and_bass', 'manele_trap', 'etno_fusion',
                          'rock_metal', 'electronic_experimental', 'altele')),
  secondary_genre       text CHECK (secondary_genre IS NULL OR secondary_genre IN (
                          'trap', 'drill', 'hip_hop', 'pop', 'indie_alternativ', 'rnb_soul',
                          'house', 'techno', 'drum_and_bass', 'manele_trap', 'etno_fusion',
                          'rock_metal', 'electronic_experimental', 'altele')),
  manual_genre_override text CHECK (manual_genre_override IS NULL OR manual_genre_override IN (
                          'trap', 'drill', 'hip_hop', 'pop', 'indie_alternativ', 'rnb_soul',
                          'house', 'techno', 'drum_and_bass', 'manele_trap', 'etno_fusion',
                          'rock_metal', 'electronic_experimental', 'altele')),
  moods                 jsonb NOT NULL CHECK (jsonb_typeof(moods) = 'array'),
  language              text NOT NULL CHECK (language IN ('ro', 'en', 'ro_en', 'instrumental', 'other')),
  vocal                 text NOT NULL CHECK (vocal IN ('male', 'female', 'duet', 'group', 'instrumental')),
  confidence            text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  distinctive           text NOT NULL,
  strengths             jsonb NOT NULL CHECK (jsonb_typeof(strengths) = 'array'),
  gaps                  jsonb NOT NULL CHECK (jsonb_typeof(gaps) = 'array'),
  mentorship_notes      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mentorship_notes) = 'array'),
  content_flags         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(content_flags) = 'array'),
  transcript_excerpt    text,
  candidate_hooks       jsonb NOT NULL CHECK (jsonb_typeof(candidate_hooks) = 'array'),
  ugc_captions          jsonb NOT NULL CHECK (jsonb_typeof(ugc_captions) = 'array'),
  tokens_in             int NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out            int NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  estimated_cost_usd    numeric(10,6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  latency_ms            int NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS analyses_genre_idx ON analyses (COALESCE(manual_genre_override, genre));
CREATE INDEX IF NOT EXISTS analyses_created_at_idx ON analyses (created_at DESC);

-- ---------------------------------------------------------------------------
-- 4. ar_blind_audits (side-by-side blind A&R verdict calibration)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ar_blind_audits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reviewer_label     text NOT NULL CHECK (char_length(btrim(reviewer_label)) BETWEEN 2 AND 64),
  track_a_id         uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  track_b_id         uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  verdict_a          text NOT NULL CHECK (verdict_a IN ('sign', 'studio_session', 'pass')),
  verdict_b          text NOT NULL CHECK (verdict_b IN ('sign', 'studio_session', 'pass')),
  preferred_track_id uuid REFERENCES tracks(id) ON DELETE SET NULL,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ar_blind_audits_distinct_tracks CHECK (track_a_id <> track_b_id),
  CONSTRAINT ar_blind_audits_preferred_valid CHECK (
    preferred_track_id IS NULL OR preferred_track_id IN (track_a_id, track_b_id)
  )
);

CREATE INDEX IF NOT EXISTS ar_blind_audits_created_at_idx ON ar_blind_audits (created_at DESC);

-- ---------------------------------------------------------------------------
-- 5. ticket_codes (salted SHA-256 hashes only; never raw codes)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ticket_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash   text UNIQUE NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  is_active   boolean NOT NULL DEFAULT true,
  imported_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 6. voters (anonymous or ticket-hashed; zero PII)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voters (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash  text UNIQUE NOT NULL CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  kind       text NOT NULL CHECK (kind IN ('ticket', 'live_room', 'seed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voters_kind_idx ON voters (kind);

-- ---------------------------------------------------------------------------
-- 7. listens (unique per voter+track; server-side 10s qualification rule)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS listens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voter_id     uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  track_id     uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  data_origin  text NOT NULL CHECK (data_origin IN ('live_room', 'ticket', 'seed')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  qualified_at timestamptz,
  dropped_at_s numeric NOT NULL DEFAULT 0 CHECK (dropped_at_s >= 0),
  completed    boolean NOT NULL DEFAULT false,
  CONSTRAINT listens_voter_track_unique UNIQUE (voter_id, track_id)
);

CREATE INDEX IF NOT EXISTS listens_track_idx ON listens (track_id);
CREATE INDEX IF NOT EXISTS listens_track_qualified_idx ON listens (track_id, data_origin) WHERE qualified_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 8. votes (unique per voter+track; DB trigger enforces qualified listen)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS votes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voter_id    uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  track_id    uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  data_origin text NOT NULL CHECK (data_origin IN ('live_room', 'ticket', 'seed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT votes_voter_track_unique UNIQUE (voter_id, track_id)
);

CREATE INDEX IF NOT EXISTS votes_track_origin_idx ON votes (track_id, data_origin);

CREATE OR REPLACE FUNCTION hs_votes_require_qualified_listen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_qualified_at timestamptz;
BEGIN
  SELECT qualified_at INTO v_qualified_at
  FROM listens
  WHERE voter_id = NEW.voter_id AND track_id = NEW.track_id;

  IF v_qualified_at IS NULL THEN
    RAISE EXCEPTION 'vote requires a qualified listen (voter_id=%, track_id=%)', NEW.voter_id, NEW.track_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER votes_require_qualified_listen
  BEFORE INSERT ON votes
  FOR EACH ROW EXECUTE FUNCTION hs_votes_require_qualified_listen();

-- ---------------------------------------------------------------------------
-- 9. ugc_exports (vertical 9:16 MP4 exports)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ugc_exports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id     uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  caption      text NOT NULL CHECK (char_length(caption) BETWEEN 1 AND 120),
  hook_start_s numeric NOT NULL CHECK (hook_start_s >= 0),
  hook_end_s   numeric NOT NULL CHECK (hook_end_s > hook_start_s AND hook_end_s - hook_start_s <= 20),
  storage_key  text NOT NULL,
  status       text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed')),
  render_ms    int CHECK (render_ms IS NULL OR render_ms >= 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ugc_exports_track_idx ON ugc_exports (track_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 10. audit_log (strictly append-only: no UPDATE or DELETE routes or triggers)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor       text NOT NULL,
  action      text NOT NULL,
  target_type text NOT NULL,
  target_id   text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_created_at_idx ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_target_idx ON audit_log (target_type, target_id);

CREATE OR REPLACE FUNCTION hs_audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% blocked)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE TRIGGER audit_log_no_update
  BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION hs_audit_log_append_only();
CREATE OR REPLACE TRIGGER audit_log_no_delete
  BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION hs_audit_log_append_only();
