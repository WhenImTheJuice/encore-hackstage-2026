# Encore · HACKSTAGE 2026

The HACKSTAGE backend (`hackstage-2026-platform 2`) with an Apple Music-style UI and Atri's sphere
(`hackathon-visualiser`) as the live visualiser. Next.js 15 · React 19 · PostgreSQL 16 · FFmpeg.

## Run it

First time on this laptop (already done once; the database container stays):

```bash
docker run -d --name hackstage-2026-db --restart unless-stopped -e POSTGRES_DB=hackstage_2026 -e POSTGRES_USER=hackstage -e POSTGRES_PASSWORD=hackstage -p 127.0.0.1:5433:5432 -v hackstage_pgdata:/var/lib/postgresql/data postgres:16-alpine
npm install && npm run db:migrate && npm run seed:audio && npm run seed:db
```

Every time:

```bash
colima start            # Docker runtime
npm run db:up           # starts the Postgres container
npm run db:reset-demo   # clean demo data (do this right before the pitch)
npm run demo            # production build + start (use this for the pitch); npm run dev while editing
```

Open http://localhost:3000. Phones on the same Wi-Fi scan the QR on **Live** (`/radar`) or on the stage screen.

`.env.local` holds random secrets, `AI_PROVIDER=mock` (offline, deterministic analysis) and
`UGC_ALLOW_LOCAL_FALLBACK=1` (clips render with local `ffmpeg-full`, no worker needed).
For real Gemini analysis set `AI_PROVIDER=gemini` and `GEMINI_API_KEY`.

## Phones in the room

- Judges open `http://<laptop-ip>:3000` (QR on **Live**, the LED screen, or the DJ's demo ticket).
- Plain http is not a "secure context": there is no AudioWorklet, so the sphere is driven by a regular
  Web Audio analyser instead of Atri's (still reacts to the bass), and the in-app camera scanner is hidden.
  For the full Atri path on phones, serve over https (e.g. a tunnel) — optional.
- **Demo ticket QR** (DJ console): a signed link; every phone that scans it claims its own unused seeded
  ticket (`/api/demo/claim`), so several judges can vote in the same stage break.
- `TRUST_PROXY=true`: Next.js puts each phone's IP in `X-Forwarded-For`, so rate limits are per phone.
- Media links live 1 hour (`MEDIA_URL_TTL_SECONDS`); an expired one refreshes on the feed.

## Roles (small dot in the sidebar's bottom-left corner, laptop only; phones always get the fan app)

| Role | Screens |
| --- | --- |
| Fan | `/vote` blind 15 s feed (heart unlocks when the 15 s end; server still checks 10 s) · `/library` Favorites + playlists, whole songs · `/shortlist` Line-up: your liked artists + their concerts · `/break` stage vote (ticket only) · `/pass` ticket + favourite genres · `/a/[id]` artist page |
| Artist | everything a fan has, plus Studio: `/artist` (photo, banner, name, bio, links, concerts) · `/upload` file or link · `/artist/[id]` notes, listeners, **Adjust live**, 9:16 clip |
| Label | A&R: `/dashboard` Inbox · `/dashboard/compare` · `/dashboard/top` — Admin: `/dashboard/review` (name → every detail) — Festival: `/dj` · `/radar` Stats |

`/break-screen?stage=…` is the 16:9 LED screen (no chrome; open it from the DJ console).

## Gemini key (real analysis + tag suggestions)

In the Terminal panel (or any terminal), from this folder:

```bash
npm run key
```

Paste the key (hidden), Enter. It is tested with a one-word call first; only a working key is saved to
`.env.local` (`GEMINI_API_KEY`, `AI_PROVIDER=gemini`). Restart with `npm run demo`. `npm run key -- --off`
switches back to the offline demo analysis.

## Demo flow (3 minutes)

1. **Fan** · pick genres (top right), tap play: the sphere reacts, the heart unlocks when the 15 s end,
   vote: the artist is revealed and the whole song is saved in Library › Favorites; tap the name → artist page.
2. **Artist** · upload a track: it's checked, analysed and gets 3 studio notes; export the 9:16 clip.
3. **Label** · toggle a catalog gap and watch the list re-score; blind A/B; the new upload sits in Review.
4. **DJ** · propose, launch the vote, show the demo-ticket QR: a judge scans it with the phone camera,
   lands on Stage with a verified ticket and votes; the LED screen updates live; close: winner + sphere.

## What changed in the backend

- `app/api/demo/role` · role switch without login (localhost only; `DEMO_ROLE_SWITCH=0` turns it off).
- `app/api/artist/tracks` · the artist's own tracks (from the upload cookie).
- `server/security/auth.ts` · `getArtistTrackIdsFromCookie` exported.
- `server/ugc/client.ts` · `UGC_ALLOW_LOCAL_FALLBACK=1` allows the local FFmpeg render under `next start`.
- `app/api/dj/claim-token` + `app/api/demo/claim` · one demo QR, a fresh ticket per phone.
- `shared/taxonomy.ts` · `MEDIA_URL_TTL_SECONDS` (1 h) for playback/download links; uploads keep 5 min.
- `migrations/0003_encore.sql` · artist photo/banner, track cover, artist tags, live edits (caption, trim),
  `artist_links` (YouTube / SoundCloud / Spotify / Apple Music, played as embeds), `artist_shows`, `playlists`.
- `server/encore/*` + `app/api/{artist,artists,library,lineup}` · profile, images, live edits, link import,
  concerts, library, Line-up. One artist profile per browser (`hs_artist` cookie); uploads reuse it.
- `app/api/votes` · a like also saves the full song to Favorites. Ticket checks carry the library over.
- `app/api/feed/next?prefer=genre,…` · picked genres come ~3x more often; songs under 5 listens still first.

