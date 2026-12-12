-- HACKSTAGE 2026 :: 0002_break_polls.sql
-- PostgreSQL 16 deterministic idempotent migration for Break Takeover live polls.
-- Enforces one active poll per stage, verified ticket-only voting, active-window check,
-- option-to-poll integrity, and one vote per voter per poll.

-- ---------------------------------------------------------------------------
-- 1. break_polls
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS break_polls (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage_name             text NOT NULL CHECK (stage_name IN ('Scena Principala', 'Scena Apus', 'Scena Noapte')),
  question               text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 5 AND 140),
  outgoing_vibe          text NOT NULL CHECK (char_length(btrim(outgoing_vibe)) BETWEEN 2 AND 120),
  incoming_vibe          text NOT NULL CHECK (char_length(btrim(incoming_vibe)) BETWEEN 2 AND 120),
  sponsor_label          text CHECK (sponsor_label IS NULL OR char_length(btrim(sponsor_label)) BETWEEN 2 AND 100),
  ai_generated_rationale boolean NOT NULL DEFAULT true,
  ai_provider            text NOT NULL DEFAULT 'gemini',
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'cancelled')),
  duration_s             int NOT NULL CHECK (duration_s BETWEEN 15 AND 600),
  starts_at              timestamptz NOT NULL DEFAULT now(),
  ends_at                timestamptz NOT NULL,
  closed_at              timestamptz,
  winner_track_id        uuid REFERENCES tracks(id) ON DELETE SET NULL,
  created_by             text NOT NULL DEFAULT 'dj-deck',
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT break_polls_ends_after_starts CHECK (ends_at > starts_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS break_polls_one_active_per_stage
  ON break_polls (stage_name)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS break_polls_stage_created_idx
  ON break_polls (stage_name, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. break_poll_options
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS break_poll_options (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id            uuid NOT NULL REFERENCES break_polls(id) ON DELETE CASCADE,
  track_id           uuid NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  slot_order         int NOT NULL CHECK (slot_order BETWEEN 1 AND 4),
  is_wildcard        boolean NOT NULL DEFAULT false,
  ai_transition_note text NOT NULL CHECK (char_length(btrim(ai_transition_note)) BETWEEN 5 AND 220),
  CONSTRAINT break_poll_options_poll_track_unique UNIQUE (poll_id, track_id),
  CONSTRAINT break_poll_options_poll_slot_unique UNIQUE (poll_id, slot_order)
);

CREATE INDEX IF NOT EXISTS break_poll_options_poll_idx
  ON break_poll_options (poll_id);

CREATE INDEX IF NOT EXISTS break_poll_options_track_idx
  ON break_poll_options (track_id);

-- ---------------------------------------------------------------------------
-- 3. break_poll_votes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS break_poll_votes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id    uuid NOT NULL REFERENCES break_polls(id) ON DELETE CASCADE,
  option_id  uuid NOT NULL REFERENCES break_poll_options(id) ON DELETE CASCADE,
  voter_id   uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT break_poll_votes_poll_voter_unique UNIQUE (poll_id, voter_id)
);

CREATE INDEX IF NOT EXISTS break_poll_votes_poll_option_idx
  ON break_poll_votes (poll_id, option_id);

-- ---------------------------------------------------------------------------
-- 4. Trigger: verified ticket holder + active poll window + valid option
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_break_votes_require_ticket_and_active_poll() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_voter_kind   text;
  v_poll_status  text;
  v_poll_ends_at timestamptz;
BEGIN
  SELECT kind INTO v_voter_kind
  FROM voters
  WHERE id = NEW.voter_id;

  IF v_voter_kind IS NULL OR v_voter_kind <> 'ticket' THEN
    RAISE EXCEPTION 'Only verified festival ticket holders can vote in Break Takeover'
      USING ERRCODE = '23514';
  END IF;

  SELECT status, ends_at INTO v_poll_status, v_poll_ends_at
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

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS break_votes_require_ticket_and_active_poll ON break_poll_votes;

CREATE TRIGGER break_votes_require_ticket_and_active_poll
  BEFORE INSERT ON break_poll_votes
  FOR EACH ROW EXECUTE FUNCTION fn_break_votes_require_ticket_and_active_poll();
