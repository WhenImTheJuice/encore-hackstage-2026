-- Encore v2 :: 0004_encore_v2.sql
-- Additive, idempotent PostgreSQL 16 migration covering Waves 1-4:
--   A. Non-destructive Audio Section Editor + analyzing lock timestamp + trim bounds
--   B. DJ Console v2 (single/playlist polls, 2-12 options, ballots, break queue, stage settings, reactions)
--   C. Label Workspace (server-persisted catalog_needs, QR codes & privacy-safe scans, artist roster & notes)
--   D. Fan & Artist Studio (artist social_links, Art. 9.5 anonymous fan_profiles, artist_follows, play_history)

-- ---------------------------------------------------------------------------
-- A. Tracks: analyzing lock, trim bounds, and non-destructive Audio Editor
-- ---------------------------------------------------------------------------
ALTER TABLE tracks
  ADD COLUMN IF NOT EXISTS analyzing_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS original_storage_key text,
  ADD COLUMN IF NOT EXISTS original_sha256      text,
  ADD COLUMN IF NOT EXISTS original_duration_s  numeric,
  ADD COLUMN IF NOT EXISTS audio_version        int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS audio_replaced_at    timestamptz;

ALTER TABLE tracks DROP CONSTRAINT IF EXISTS tracks_original_sha256_check;
ALTER TABLE tracks
  ADD CONSTRAINT tracks_original_sha256_check
  CHECK (original_sha256 IS NULL OR original_sha256 ~ '^[a-f0-9]{64}$');

ALTER TABLE tracks DROP CONSTRAINT IF EXISTS tracks_audio_version_check;
ALTER TABLE tracks
  ADD CONSTRAINT tracks_audio_version_check
  CHECK (audio_version >= 0);

ALTER TABLE tracks DROP CONSTRAINT IF EXISTS tracks_trim_bounds_check;
ALTER TABLE tracks
  ADD CONSTRAINT tracks_trim_bounds_check
  CHECK (trim_end_s IS NULL OR trim_start_s IS NULL OR trim_end_s > trim_start_s);

CREATE TABLE IF NOT EXISTS track_audio_edits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  track_id           uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  base_version       int  NOT NULL,
  version            int,
  op                 text NOT NULL CHECK (op IN ('cut', 'replace_range', 'replace_all', 'revert')),
  start_s            numeric CHECK (start_s IS NULL OR start_s >= 0),
  end_s              numeric CHECK (end_s IS NULL OR end_s > start_s),
  fade_ms            int  NOT NULL DEFAULT 120 CHECK (fade_ms BETWEEN 0 AND 500),
  replacement_key    text,
  revert_to_edit_id  uuid REFERENCES track_audio_edits(id) ON DELETE SET NULL,
  result_key         text,
  result_sha256      text CHECK (result_sha256 IS NULL OR result_sha256 ~ '^[a-f0-9]{64}$'),
  result_duration_s  numeric CHECK (result_duration_s IS NULL OR (result_duration_s > 0 AND result_duration_s <= 600)),
  result_size_bytes  bigint,
  prev_storage_key   text,
  prev_sha256        text,
  prev_duration_s    numeric,
  prev_hook_start_s  numeric,
  prev_trim_start_s  numeric,
  prev_trim_end_s    numeric,
  status             text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'live', 'superseded', 'discarded', 'failed')),
  error              text,
  render_ms          int,
  created_at         timestamptz NOT NULL DEFAULT now(),
  published_at       timestamptz,
  CONSTRAINT track_audio_edits_range CHECK (
    (op IN ('cut', 'replace_range') AND start_s IS NOT NULL AND end_s IS NOT NULL) OR
    (op IN ('replace_all', 'revert') AND start_s IS NULL AND end_s IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS track_audio_edits_track_idx
  ON track_audio_edits (track_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS track_audio_edits_one_preview
  ON track_audio_edits (track_id) WHERE status = 'preview';
CREATE UNIQUE INDEX IF NOT EXISTS track_audio_edits_one_live
  ON track_audio_edits (track_id) WHERE status = 'live';

ALTER TABLE listens
  ADD COLUMN IF NOT EXISTS audio_version int NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- B. DJ Console v2: single/playlist polls, 2-12 options, ballots, queue, settings, reactions
-- ---------------------------------------------------------------------------
ALTER TABLE break_polls
  ADD COLUMN IF NOT EXISTS mode            text NOT NULL DEFAULT 'single',
  ADD COLUMN IF NOT EXISTS picks_max       int  NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS break_minutes   int  NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS energy_template text,
  ADD COLUMN IF NOT EXISTS queue_locked    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS paused_at       timestamptz,
  ADD COLUMN IF NOT EXISTS relaunched_from uuid REFERENCES break_polls(id) ON DELETE SET NULL;

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_mode_check;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_mode_check CHECK (mode IN ('single', 'playlist'));

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_picks_max_check;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_picks_max_check CHECK (picks_max BETWEEN 1 AND 6);

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_break_minutes_check;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_break_minutes_check CHECK (break_minutes BETWEEN 5 AND 90);

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_energy_template_check;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_energy_template_check
  CHECK (energy_template IS NULL OR energy_template IN ('rise', 'fall', 'wave', 'steady'));

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_single_one_pick;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_single_one_pick CHECK (mode = 'playlist' OR picks_max = 1);

ALTER TABLE break_polls DROP CONSTRAINT IF EXISTS break_polls_duration_s_check;
ALTER TABLE break_polls
  ADD CONSTRAINT break_polls_duration_s_check CHECK (duration_s BETWEEN 15 AND 5400);

ALTER TABLE break_poll_options DROP CONSTRAINT IF EXISTS break_poll_options_slot_order_check;
ALTER TABLE break_poll_options
  ADD CONSTRAINT break_poll_options_slot_order_check CHECK (slot_order BETWEEN 1 AND 12);

CREATE TABLE IF NOT EXISTS break_poll_ballots (
  poll_id    uuid NOT NULL REFERENCES break_polls(id) ON DELETE CASCADE,
  voter_id   uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  picks      int  NOT NULL CHECK (picks BETWEEN 1 AND 6),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, voter_id)
);

INSERT INTO break_poll_ballots (poll_id, voter_id, picks, created_at)
SELECT poll_id, voter_id, LEAST(6, GREATEST(1, count(*)::int)), min(created_at)
  FROM break_poll_votes
 GROUP BY poll_id, voter_id
ON CONFLICT (poll_id, voter_id) DO NOTHING;

ALTER TABLE break_poll_votes DROP CONSTRAINT IF EXISTS break_poll_votes_poll_voter_unique;
ALTER TABLE break_poll_votes DROP CONSTRAINT IF EXISTS break_poll_votes_poll_voter_option_unique;
ALTER TABLE break_poll_votes
  ADD CONSTRAINT break_poll_votes_poll_voter_option_unique UNIQUE (poll_id, voter_id, option_id);

CREATE OR REPLACE FUNCTION fn_break_votes_require_ticket_and_active_poll() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_voter_kind     text;
  v_poll_status    text;
  v_poll_ends_at   timestamptz;
  v_picks_max      int;
  v_existing_votes int;
BEGIN
  SELECT kind INTO v_voter_kind
  FROM voters
  WHERE id = NEW.voter_id;

  IF v_voter_kind IS NULL OR v_voter_kind <> 'ticket' THEN
    RAISE EXCEPTION 'Only verified festival ticket holders can vote in Break Takeover'
      USING ERRCODE = '23514';
  END IF;

  SELECT status, ends_at, picks_max INTO v_poll_status, v_poll_ends_at, v_picks_max
  FROM break_polls
  WHERE id = NEW.poll_id;

  IF v_poll_status IS NULL OR v_poll_status <> 'active' OR now() > v_poll_ends_at THEN
    RAISE EXCEPTION 'Break poll is closed or expired'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM break_poll_options
    WHERE id = NEW.option_id AND poll_id = NEW.poll_id
  ) THEN
    RAISE EXCEPTION 'Poll option does not belong to target poll'
      USING ERRCODE = '23514';
  END IF;

  -- Serialize concurrent votes by the same voter on the same poll so picks_max is race-free.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.poll_id::text || ':' || NEW.voter_id::text));

  SELECT count(*)::int INTO v_existing_votes
  FROM break_poll_votes
  WHERE poll_id = NEW.poll_id AND voter_id = NEW.voter_id;

  IF v_picks_max = 1 AND v_existing_votes >= 1 THEN
    RAISE EXCEPTION 'Voter has already voted in this single-pick break poll'
      USING ERRCODE = '23505';
  END IF;

  IF v_existing_votes >= v_picks_max THEN
    RAISE EXCEPTION 'Voter has reached picks_max (%) for this break poll', v_picks_max
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS break_votes_require_ticket_and_active_poll ON break_poll_votes;
CREATE TRIGGER break_votes_require_ticket_and_active_poll
  BEFORE INSERT ON break_poll_votes
  FOR EACH ROW EXECUTE FUNCTION fn_break_votes_require_ticket_and_active_poll();

CREATE TABLE IF NOT EXISTS break_queue_items (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id    uuid NOT NULL REFERENCES break_polls(id) ON DELETE CASCADE,
  track_id   uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position   int  NOT NULL,
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'playing', 'played', 'skipped')),
  source     text NOT NULL DEFAULT 'vote' CHECK (source IN ('vote', 'dj', 'backup')),
  started_at timestamptz,
  ended_at   timestamptz,
  CONSTRAINT break_queue_items_poll_track_unique UNIQUE (poll_id, track_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS break_queue_one_playing
  ON break_queue_items (poll_id) WHERE status = 'playing';

CREATE TABLE IF NOT EXISTS stage_settings (
  stage_name      text PRIMARY KEY CHECK (stage_name IN ('Scena Principala', 'Scena Apus', 'Scena Noapte')),
  backup_track_id uuid REFERENCES tracks(id) ON DELETE SET NULL,
  sponsor_label   text CHECK (sponsor_label IS NULL OR char_length(btrim(sponsor_label)) BETWEEN 2 AND 100),
  sponsor_on      boolean NOT NULL DEFAULT false,
  screen_mode     text NOT NULL DEFAULT 'auto' CHECK (screen_mode IN ('auto', 'vote', 'queue', 'sponsor', 'qr')),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS break_reactions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  poll_id    uuid NOT NULL REFERENCES break_polls(id) ON DELETE CASCADE,
  voter_id   uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('more_energy', 'calmer', 'love')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS break_reactions_poll_time_idx
  ON break_reactions (poll_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- C. Label Workspace: catalog_needs, qr_codes, qr_scans, artist_roster, artist_notes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS catalog_needs (
  id          text PRIMARY KEY CHECK (id ~ '^[a-z0-9_-]{2,64}$'),
  label       text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 3 AND 140),
  genres      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(genres) = 'array'),
  languages   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(languages) = 'array'),
  vocals      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(vocals) = 'array'),
  moods       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(moods) = 'array'),
  urgent      boolean NOT NULL DEFAULT false,
  hidden      boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL DEFAULT 'label'
);

CREATE TABLE IF NOT EXISTS qr_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9-]{3,32}$'),
  label       text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 2 AND 60),
  target      text NOT NULL CHECK (target IN ('vote', 'break', 'pass', 'demo_claim')),
  stage_name  text CHECK (stage_name IS NULL OR stage_name IN ('Scena Principala', 'Scena Apus', 'Scena Noapte')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS qr_scans (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  qr_id       uuid NOT NULL REFERENCES qr_codes(id) ON DELETE CASCADE,
  device_hash text NOT NULL CHECK (device_hash ~ '^[a-f0-9]{64}$'),
  scanned_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS qr_scans_time_idx
  ON qr_scans (scanned_at DESC);
CREATE INDEX IF NOT EXISTS qr_scans_qr_time_idx
  ON qr_scans (qr_id, scanned_at DESC);

CREATE TABLE IF NOT EXISTS artist_roster (
  artist_id   uuid PRIMARY KEY REFERENCES artists(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'watching', 'talking', 'signed', 'not_now')),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL DEFAULT 'label'
);

CREATE TABLE IF NOT EXISTS artist_notes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  artist_id   uuid NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  body        text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  author      text NOT NULL DEFAULT 'label',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS artist_notes_artist_idx
  ON artist_notes (artist_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- D. Fan & Artist Studio: social_links, fan_profiles (Art. 9.5), artist_follows, play_history
-- ---------------------------------------------------------------------------
ALTER TABLE artists
  ADD COLUMN IF NOT EXISTS social_links jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE artists DROP CONSTRAINT IF EXISTS artists_social_links_check;
ALTER TABLE artists
  ADD CONSTRAINT artists_social_links_check CHECK (jsonb_typeof(social_links) = 'object');

CREATE TABLE IF NOT EXISTS fan_profiles (
  voter_id        uuid PRIMARY KEY REFERENCES voters(id) ON DELETE CASCADE,
  display_name    text CHECK (display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 2 AND 24),
  avatar_color    text NOT NULL DEFAULT 'pink'
                    CHECK (avatar_color IN ('pink', 'green', 'gold', 'cyan', 'violet', 'white')),
  favorite_genres jsonb NOT NULL DEFAULT '[]'::jsonb
                    CHECK (jsonb_typeof(favorite_genres) = 'array' AND jsonb_array_length(favorite_genres) <= 3),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS artist_follows (
  voter_id   uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  artist_id  uuid NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (voter_id, artist_id)
);

CREATE INDEX IF NOT EXISTS artist_follows_artist_idx
  ON artist_follows (artist_id, created_at DESC);
CREATE INDEX IF NOT EXISTS artist_follows_voter_idx
  ON artist_follows (voter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS play_history (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voter_id  uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  track_id  uuid REFERENCES tracks(id) ON DELETE CASCADE,
  link_id   uuid REFERENCES artist_links(id) ON DELETE CASCADE,
  played_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((track_id IS NULL) <> (link_id IS NULL))
);

CREATE INDEX IF NOT EXISTS play_history_voter_recent_idx
  ON play_history (voter_id, played_at DESC);
