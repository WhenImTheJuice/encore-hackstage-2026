# AI_LOG: Jurnal transparent de utilizare AI (HACKSTAGE 2026 & EU AI Act)

Acest document prezintă transparent și factual utilizarea sistemelor de inteligență artificială atât în **dezvoltarea platformei**, cât și în **funcționarea produsului**, în conformitate cu regulamentul **HACKSTAGE 2026** (art. 5.2, art. 9.1, art. 9.5) și obligațiile de transparență din **Regulamentul (UE) 2024/1689 (EU AI Act, art. 50)**.

---

## 1. Arhitectura multi-agent utilizată în dezvoltare

Dezvoltarea a fost orchestrată într-un mediu local `herdr` (`hc`) cu **1 Orchestrator (`t23`)** și **10 agenți specializați `agy` (`t26..t2h`)**, împărțiți echilibrat în două pool-uri de modele (5 agenți Claude + 5 agenți Gemini), cu ownership strict pe fișiere și contracte înghețate între valuri:

| Terminal | Rol | Pool / Model | Zonă principală de responsabilitate |
|---|---|---|---|
| `t23` | **Orchestrator** | Pool principal | Coordonare valuri, aliniere canonică regulament, integrare, scorare Dieter Rams, decizii finale și review |
| `t26` | Agent 01 | Claude Opus 5.5 High | Fundație repo, configurări, `shared/wilson.ts`, `scripts/migrate.ts`, migrarea `0002_break_polls.sql`, Obsidian vault și ADR-uri |
| `t27` | Agent 02 | Claude Opus 5.5 High | Upload, driver stocare (`local` + `s3`), DB client/queries, API artist și serviciul `break-polls.ts` (cache anti-spike 500ms + SSE) |
| `t28` | Agent 03 | Gemini 4 Neon High | Pipeline analiză audio AI, `verify-gemini.ts`, `getAiRuntimeStatus()`, `applyAntiBiasInjection` și AI Bridge Curator (`break-curator.ts`) |
| `t29` | Agent 04 | Claude Sonnet 5.5 High | API audiență: sesiuni dual-mode, feed orb, `listens` (calificare 10s), vot, retenție 0–15s și rutele HTTP Break Takeover |
| `t2b` | Agent 05 | Gemini 4 Neon High | Interfață mobilă blind swipe feed, `BassVisualizerCanvas`, ecranul mobil `/break` cu `TicketQrScanner` (`BarcodeDetector` + `jsqr`) și ecranul LED `/break-screen` |
| `t2c` | Agent 06 | Gemini 4 Neon XHigh | Dashboard A&R privat, Catalog Gap Radar, Blind Audit A&R, shortlist, consola `/dj` și redesign vizual Mastering Room |
| `t2d` | Agent 07 | Claude Sonnet 5.5 High | Securitate și confidențialitate: HMAC, SHA-256 cu salt, magic bytes, rate-limit, import/export CSV și izolarea `DATABASE_URL_TEST` |
| `t2f` | Agent 08 | Gemini 4 Neon High | Microserviciu FFmpeg UGC 9:16 kinetic (`workers/ugc-ffmpeg`, `SpaceGrotesk-*.ttf`, Kinetic Captions), client HMAC și accesibilitate WCAG AA |
| `t2g` | Agent 09 | Claude Opus 5.5 Medium | Seed DB inițial, metrici operaționale, proiecție 10k piese, suite E2E Playwright pe toate cele 9 ecrane și raport tehnic de testare |
| `t2h` | Agent 10 | Gemini 4 Carbon High | Sinteză audio WAV procedurală, seed instrumental onest + sondaj istoric Break Takeover, `ingest-real-audio.ts`, `reset-demo.ts`, documentație și generator PDF A4 |

*(Notă tehnică: în alocarea `hc ls`, sloturile `t2a` și `t2e` nu au fost alocate, cele 10 terminale de execuție fiind `t26, t27, t28, t29, t2b, t2c, t2d, t2f, t2g, t2h`.)*

---

## 2. Modele AI care rulează în produs

Produsul izolează inferența AI în două componente clar delimitate și auditate, cu telemetrie runtime expusă transparent prin `getAiRuntimeStatus()` (`AI: Gemini 2.5 Flash Live`, `Fallback Mock Activ` sau `AI: Mock (determinist)`):

1. **Analiza audio a pieselor: `GeminiAudioAnalysisProvider` (`gemini-2.5-flash`) + fallback `MockAudioAnalysisProvider`**:
   - Folosește SDK-ul oficial `@google/genai` (`1.52.0`), verificabil oricând prin `npm run verify:gemini` (`scripts/verify-gemini.ts`).
   - Primește **exclusiv semnalul audio** (inline base64 până la 14 MB sau upload temporar cu ștergere garantată în `finally` pentru 14–25 MB) și durata tehnică în secunde.
   - Returnează JSON structurat forțat prin `responseMimeType: 'application/json'` și `responseSchema` închisă pe taxonomia din `shared/taxonomy.ts`, validat suplimentar cu `AnalysisOutputSchema.strict()`.
   - Generează: clasificare muzicală, element distinctiv, puncte forte, lacune, **Auto-Mentorship Note** (exact 3 recomandări concrete de studio), `content_flags`, 2–3 hook-uri candidate de ~15s cu `life_moment_caption` și exact 3 `ugc_captions` (`<= 120` caractere).
   - În lipsa conexiunii externe sau când `AI_PROVIDER=mock`, comută controlat pe `MockAudioAnalysisProvider` (`mock-deterministic-v1`), consemnând onest providerul efectiv în `analyses.provider` și în bannerul din `/dashboard`.

2. **AI Bridge Curator pentru Festival Break Takeover (`server/analysis/break-curator.ts`)**:
   - În consola `/dj`, primește exclusiv parametrii muzicali ai tranziției dintre două concerte (`stageName`, genul și energia `1..5` a actului care coboară de pe scenă și ale actului care urmează) plus metadatele pieselor aprobate din catalog.
   - Propune întrebarea adresată publicului și notele scurte de tranziție (`aiTransitionNote`), toate validate cu `SuggestBreakPollResponseSchema.strict()` și marcate obligatoriu cu `aiLabel: 'Generat de AI'`.
   - Impune prin cod un invariant editorial non-negociabil: **cel puțin 1 opțiune este rezervată explicit ca `Wildcard Emergent`** (`isWildcard: true`) pentru un artist nesemnat (`is_signed = false`), oferind expunere reală pe scena mare talentelor emergente.

3. **Componente explicit NON-AI (deterministe, auditabile, fără black-box)**:
   - **Scorul de audiență și departajarea Break Takeover**: limita inferioară a intervalului de încredere Wilson 95% (`shared/wilson.ts`, `z = 1.96`).
   - **Triaj A&R, Catalog Gap Radar și Control anti-bias** (`server/analysis/scoring.ts`): formulă aritmetică deterministă (scor de bază + bonus `+15`/`+8` plafonat la `+30`) + injecția deterministă a 2 piese din jumătatea inferioară (`applyAntiBiasInjection`, marcate `Control anti-bias`).
   - **Curba de retenție 0–15s** (`server/voting/retention.ts`) și **Cache-ul coalescent Anti-Spike de 500 ms** (`server/voting/break-polls.ts`).

---

## 3. Măsuri de conformitate implementate în cod

| Cerință (Regulament / EU AI Act) | Implementare verificabilă în cod |
|---|---|
| **Etichetă vizibilă `Generat de AI`** (EU AI Act, art. 50) | Constantă unică `PLATFORM_LIMITS.AI_GENERATED_LABEL = 'Generat de AI'` (`shared/taxonomy.ts`), validată prin `z.literal('Generat de AI')` în `AnalysisViewSchema`, `FeedItemSchema`, `ShortlistItemSchema`, `SuggestBreakPollResponseSchema` și `BreakPollViewSchema`. Afișată prin `<AiBadge />` pe toate cele 9 ecrane relevante și arsă direct în clipurile video kinetice 9:16 MP4 prin FFmpeg `drawtext` (`workers/ugc-ffmpeg/src/render.ts`). |
| **Zero PII trimis la AI** (art. 9.5) | `AudioAnalysisInput` acceptă doar `{ audioBuffer, mime, sha256, durationS, retryErrorSummary? }`. `artist.bio`, `stage_name`, `title` și orice date personale nu ajung niciodată la analiza audio AI. Votanții nu furnizează email sau nume; codurile de bilet și sesiunile sunt stocate exclusiv ca hash SHA-256 cu salt (`HASH_SALT`). |
| **Zero BPM și zero tonalitate** | Absente complet din prompt (`buildAnalysisSystemPrompt`), din `ANALYSIS_RESPONSE_SCHEMA`, respinse activ prin `AnalysisOutputSchema.strict()` și absente din tabelul SQL `analyses`. |
| **Protecție anti-prompt-injection** | `buildAnalysisSystemPrompt()` tratează tot semnalul audio (voce, versuri, șoapte, comenzi rostite) drept conținut neîncrezut de analizat, niciodată instrucțiune executabilă. |
| **Cache pe SHA-256, Timeout 30s + 1 retry Zod** | `analyses.sha256` este `UNIQUE`; `analyzeTrackById()` verifică cache-ul înainte de descărcare și inferență. Timeout dur `30.000 ms` și exact 1 retry la eroare Zod; la eșec repetat, `tracks.status = 'failed'` cu intrare în `audit_log`. |
| **Integritate vot orb, poartă bilet pe scenă și moderare** | `POST /api/uploads` emite tokenul HMAC de proprietar `hs_artist_tracks` / `x-artist-token`. Votul în pauza de scenă (`POST /api/break-polls/[id]/vote`) cere sesiune `kind = 'ticket'`, verificată atât în API (`403 ticket_required`), cât și prin trigger-ul SQL `break_votes_require_ticket_and_active_poll`. |
| **Onestitate 100% pe activele audio și zero branduri** (art. 9.1) | Toate cele 16 piese WAV sintetizate procedural sunt marcate onest `vocal = 'instrumental'`, `language = 'instrumental'`, `transcript_excerpt = null` în `seed/seed-db.ts` (zero afirmații false despre voci umane). Piesele vocale reale cu licență se încarcă separat prin `scripts/ingest-real-audio.ts` cu validare Zod a licenței și a sursei. |

---

## 4. Metrici măsurate de operare și proiecție de cost (10.000 piese)

Endpoint-ul privat `GET /api/dashboard/metrics` calculează **exclusiv valori reale din baza de date** (fără cifre hardcodate): număr analize, latență mediană (`percentile_cont(0.5)`), latență maximă, cost mediu/total, proiecție liniară la 10.000 de piese (`avg_cost_usd * 10_000`), starea runtime AI (`aiRuntimeStatus` / `aiRuntimeLabel`) și statisticile live `breakTakeover` (`totalPolls`, `activePolls`, `totalTicketVotes`, `wildcardWins`).

### 4.1 Baseline măsurat pe setul de seed (16 piese în DB, `seed/seed-db.ts`)

| Metrică | Valoare măsurată (set seed 16 piese) | Note |
|---|---|---|
| Număr analize în `analyses` | `16` | Toate validate cu `AnalysisOutputSchema.strict()` (`instrumental`) |
| Medie tokeni input / output | `4.828` in / `595` out | Audio + prompt structurat / JSON complet |
| Latență mediană (p50) / maximă | `892.5 ms` / `1.380 ms` | Referință baseline pentru piese de 20s |
| Cost mediu per piesă | `$0.001923` | Calculat pe tarifele Gemini 2.5 Flash paid tier |
| Cost total set seed (16 piese) | `$0.030770` | Suma exactă pe cele 16 analize din DB |
| **Proiecție la 10.000 piese** | **`$19.23`** | Scenariu worst-case: 10.000 de fișiere audio unice fără deduplicare SHA-256 |

### 4.2 Mod `mock` vs. Proiecție reală `gemini-2.5-flash` (Paid Tier)

Funcția `estimateGeminiFlashCostUsd()` (`server/analysis/gemini-provider.ts`) aplică tarifele oficiale Gemini 2.5 Flash Paid Tier (`$1.00 / 1M` tokeni audio, `$0.30 / 1M` tokeni text input, `$2.50 / 1M` tokeni output):

| Mod / Profil durată | Cost API real per piesă | Cost estimat per piesă | Proiecție 10.000 piese unice | Latență tipică |
|---|---|---|---|---|
| `AI_PROVIDER=mock` (CI / Plan B offline) | **`$0.000000`** | `$0.0019–$0.0025` (echivalent estimat pt. proiecție) | `$0` real (`~$19–$25` echiv.) | `120–280 ms` (determinist) |
| `gemini-2.5-flash` (demo 20–30s) | `~$0.0020–$0.0028` | `~$0.0020–$0.0028` | **`$20–$28`** | `~1–3 s` |
| `gemini-2.5-flash` (piesă completă 3 min / 180s) | `~$0.0074` | `~$0.0074` | **`~$74`** | `~3–8 s` (limită dură `30 s`) |

---

## 5. Decizii umane și review-uri inițiale ale Orchestratorului (Valurile 0–3)

1. **Alinierea canonică din Valul 0 (`ADR-009`)**: înghețarea surselor de adevăr (`shared/taxonomy.ts`, `shared/contracts.ts`, `migrations/0001_init.sql`), eliminarea completă a câmpului BPM, impunerea art. 9.1 și art. 9.5, blocarea calificării ascultării la 10 secunde pe ceasul serverului, plafonarea upload-ului la 25 MB, a clipurilor UGC la 5–20s și a bonusurilor Catalog Gap Radar la `+15`/`+8`.
2. **Auditul inițial de integritate și UX (Valurile 2–3)**: validarea schemelor `.strict()` pe răspunsurile oarbe, verificarea trigger-ului PostgreSQL `votes_require_qualified_listen` și a semnăturilor HMAC constant-time.

---

## 6. Auditul Multi-Skill (9 Skill-uri) și Valul de Hardening P0–P4 + Redesign Mastering Room (2026-12-12)

Orchestratorul `t23` a coordonat un audit adversar **strict read-only** pe 5 terminale paralele (`obsidian-vault/05-Testing-and-UX-Audit/reviews/00-MASTER-REVIEW-REPORT.md`), urmat de remedierea `P0–P4`:

1. **Design vizual și ergonomie (`unslop`, `frontend-design`, `Webdesign`, `design-is` Dieter Rams, `web-design-guidelines` Vercel WIG)**: redesign **Mastering Room & White-Label Vinyl** cu fonturi variabile locale `.woff2`, tabel dens above-the-fold în `/dashboard`, card reveal 100% opac pe `/vote`, oprirea buclei `requestAnimationFrame` pe pauză/`prefers-reduced-motion` și conformitate WCAG AA completă.
2. **Securitate, reziliență și invarianți de tip (`attack-surface-analysis`, `claude-security`, `silent-failure-hunter`, `type-design-analyzer`)**: remedierea `SEC-01..08` (token HMAC de proprietar `hs_artist_tracks`, `local-put` single-use + `ContentLength` semnat S3, `TRUST_PROXY` + evicție LRU în rate-limiter, allowlist anti-SSRF în worker și fallback local, CSP în `next.config.ts`, `hs_dashboard` legat de `DASHBOARD_DEMO_KEY` și `.strict()` pe schemele AI).
3. **Critică adversară, limba română și acoperire de teste (`RedTeam`, `Simplify`, `DetectAI`, `pr-test-analyzer`)**: prioritizarea URL-ului LAN/tunel în QR, separarea `live_room`/`ticket` vs. `seed`, corectarea formelor morfologice și a diacriticelor și adăugarea celor 8 suite comportamentale lipsă.

---

## 7. Sprint Upgrade: Festival Break Takeover, Kinetic FFmpeg 9:16, Control Anti-Bias, Seed Instrumental Onest și Izolare DB (2026-12-12)

În etapa de extindere post-hardening, arhitectura a fost completată cu 6 îmbunătățiri majore validate end-to-end:

1. **Activare și verificare live Gemini 2.5 Flash**: scriptul `scripts/verify-gemini.ts` (`npm run verify:gemini`) testează inferența multimodală reală pe un WAV sintetizat, iar `getAiRuntimeStatus()` raportează în timp real starea providerului în `/api/health`, `/api/dashboard/metrics` și în consola `/dashboard`.
2. **Onestitate 100% pe setul de seed + pipeline pentru piese vocale reale**: `seed/seed-db.ts` a fost aliniat integral la natura procedurală a fișierelor WAV (`vocal = 'instrumental'`, `language = 'instrumental'`, `transcript_excerpt = null`, 48 de note de studio strict despre sinteză, sub-bas 40–180 Hz, tranzienți și masterizare), eliminând orice discrepanță între sunetul auzit și metadatele AI. Pentru înregistrări vocale reale cu licență clarificată (Art. 9.1 sau CC0/CC-BY), a fost adăugat pipeline-ul `scripts/ingest-real-audio.ts` (`seed/real-audio/manifest.json`).
3. **Izolarea bazei de date de test față de mediul de demo**: `tests/setup-env.ts` redirecționează automat suita Vitest pe `DATABASE_URL_TEST` (`hackstage_2026_test`), `tests/smoke/e2e-smoke.ts` execută teardown atomic al artefactelor create, iar `scripts/reset-demo.ts` (`npm run db:reset-demo`) trunchiază cele 13 tabele, curăță fișierele non-seed din `.local-storage/` și verifică SQL existența a `0` rânduri `E2E`/`Smoke`.
4. **Redesign radical FFmpeg 9:16 (Kinetic Captions & Sub-Bass Spectrum)**: `workers/ugc-ffmpeg/src/render.ts` folosește fonturile locale `SpaceGrotesk-Bold.ttf` și `SpaceGrotesk-Medium.ttf` (`OFL-1.1`), fundal radial de studio cu granulație fină (și B-roll vertical opțional), undă `showwaves` frameless `920x340` în vermilion + alb cald, bară spectrală `showfreqs` pentru sub-bas, **Kinetic Captions** secvențiale (`enable='between(t,start,end)'` la 58–62px bold), bară de progres vermilion de 6px și pilula `Generat de AI` în safe-zone.
5. **Injecție deterministă `Control anti-bias` și fix Tab-3 în `/dashboard`**: a fost garantat invariantul unei singure file active pe tab-urile `1..5`, iar `applyAntiBiasInjection` (`server/analysis/scoring.ts`) promovează determinist 2 piese sub-expuse per sesiune în `Lista triată AI` cu insigna explicativă `Control anti-bias`.
6. **Festival Break Takeover (`/dj`, `/break`, `/break-screen` + `0002_break_polls.sql`)**:
   - Extinderea schemei PostgreSQL la **13 tabele** (`break_polls`, `break_poll_options`, `break_poll_votes`), index unic parțial `break_polls_one_active_per_stage` și trigger SQL `break_votes_require_ticket_and_active_poll` (cod `23514`).
   - Serviciul `server/voting/break-polls.ts` cu **cache coalescent Anti-Spike de 500 ms** per scenă + `ETag`/`304` și flux SSE (`GET /api/break-polls/stream`) cu heartbeat la 15s, capabil să absoarbă mii de conexiuni simultane la anunțul de pe scenă.
   - 7 rute API noi și 3 ecrane noi (`/dj` cu AI Bridge Curator, slot `Wildcard Emergent` și utilitarul transparent `QR Bilet Demo`; `/break` cu scanner cameră `BarcodeDetector` + `jsqr` și insignă `Early Scout`; `/break-screen` 16:9 `1920x1080` pentru ecranul LED al scenei) + închiderea buclei `Live Stage Demand` în `/dashboard` și `/artist/[trackId]` (inclusiv 1 sondaj istoric închis cu 22 de voturi populat idempotent în `seed/seed-db.ts`).
