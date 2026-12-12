-- Encore additions (additive; the original tables keep their meaning):
-- artist photo + banner, track cover, artist's own tags, live studio edits (caption, trim),
-- releases imported from YouTube / SoundCloud / Spotify / Apple Music links (played as embeds),
-- concerts, and fan playlists (Favorites + custom).

ALTER TABLE artists
  ADD COLUMN IF NOT EXISTS avatar_key text,
  ADD COLUMN IF NOT EXISTS banner_key text;

ALTER TABLE tracks
  ADD COLUMN IF NOT EXISTS cover_key text,
  ADD COLUMN IF NOT EXISTS artist_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS caption_override text
    CHECK (caption_override IS NULL OR char_length(btrim(caption_override)) BETWEEN 5 AND 120),
  ADD COLUMN IF NOT EXISTS trim_start_s numeric CHECK (trim_start_s IS NULL OR trim_start_s >= 0),
  ADD COLUMN IF NOT EXISTS trim_end_s numeric CHECK (trim_end_s IS NULL OR trim_end_s > 0),
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

CREATE TABLE IF NOT EXISTS artist_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id   uuid NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  track_id    uuid REFERENCES tracks(id) ON DELETE SET NULL,
  platform    text NOT NULL CHECK (platform IN ('youtube', 'soundcloud', 'spotify', 'apple_music')),
  url         text NOT NULL CHECK (char_length(url) BETWEEN 10 AND 500),
  embed_url   text NOT NULL CHECK (char_length(embed_url) BETWEEN 10 AND 700),
  title       text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  author      text,
  artwork_url text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (artist_id, url)
);

CREATE TABLE IF NOT EXISTS artist_shows (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id  uuid NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  starts_on  date NOT NULL,
  city       text NOT NULL CHECK (char_length(btrim(city)) BETWEEN 2 AND 60),
  venue      text NOT NULL CHECK (char_length(btrim(venue)) BETWEEN 2 AND 80),
  ticket_url text CHECK (ticket_url IS NULL OR ticket_url ~ '^https?://'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS artist_shows_artist_idx ON artist_shows (artist_id, starts_on);

CREATE TABLE IF NOT EXISTS playlists (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  voter_id     uuid NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  is_favorites boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS playlists_one_favorites ON playlists (voter_id) WHERE is_favorites;

CREATE TABLE IF NOT EXISTS playlist_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id uuid NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id    uuid REFERENCES tracks(id) ON DELETE CASCADE,
  link_id     uuid REFERENCES artist_links(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((track_id IS NULL) <> (link_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS playlist_items_track_uq ON playlist_items (playlist_id, track_id) WHERE track_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS playlist_items_link_uq ON playlist_items (playlist_id, link_id) WHERE link_id IS NOT NULL;
