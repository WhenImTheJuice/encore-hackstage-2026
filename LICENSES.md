# LICENSES: HACKSTAGE 2026 Platform

Inventar complet și verificat al licențelor pentru toate dependențele software (root + microserviciul video), fonturile variabile locale `.woff2` și `.ttf`, componentele de infrastructură și activele audio/seed ale platformei **HACKSTAGE 2026**.

> **Notă de conformitate Art. 9.1 (Proprietate intelectuală și drepturi de imagine):**
> Platforma, codul sursă, taxonomia, etichetele implicite, datele de seed, exemplele de UI, caption-urile UGC și testele conțin **ZERO** nume de artiști reali, trupe reale, case de discuri reale, festivaluri reale, branduri comerciale reale, voci reale sau imagini ale unor persoane reale. Etichetele de sursă sunt strict generice (`Demo-uri`, `Programe de talente`, `Pre-release Label`), numele de scene pentru Break Takeover sunt generice (`Scena Principală`, `Scena Apus`, `Scena Noapte`), iar partenerii din lista scurtă publică și din pauza de scenă sunt marcați explicit ca fictivi (`Partener fictiv al rundei`, `Break oferit de Scena Sonora Partner (fictiv)`).

---

## 1. Aplicația principală (`package.json` root)

Versiunile declarate provin din `package.json`; versiunile exacte instalate și licențele SPDX au fost verificate direct din `node_modules/<pachet>/package.json`.

### 1.1 `dependencies` (runtime, scanare QR și tipografie locală offline)

| Pachet | Spec (`package.json`) | Versiune instalată | Licență (SPDX) | Rol |
|---|---|---|---|---|
| `@aws-sdk/client-s3` | `^3.700.0` | `3.1189.0` | `Apache-2.0` | Driver stocare obiecte S3-compatibil |
| `@aws-sdk/s3-request-presigner` | `^3.700.0` | `3.1189.0` | `Apache-2.0` | Generare URL-uri S3 pre-semnate (TTL 300s, `ContentLength` semnat) |
| `@fontsource-variable/inter` | `^5.3.1` | `5.3.1` | `OFL-1.1` | Font variabil local UI/corp (`.woff2` `latin` + `latin-ext`, diacritice RO complete, 100% offline) |
| `@fontsource-variable/jetbrains-mono` | `^5.3.1` | `5.3.1` | `OFL-1.1` | Font variabil local monospațiat pentru telemetrie, cronometre, scoruri Wilson și hash-uri (`.woff2` offline) |
| `@fontsource-variable/space-grotesk` | `^5.3.1` | `5.3.1` | `OFL-1.1` | Font variabil local display pentru titluri editoriale Mastering Room și ecranul LED `/break-screen` (`.woff2` `latin` + `latin-ext` offline) |
| `@google/genai` | `^1.0.0` | `1.52.0` | `Apache-2.0` | Client oficial Gemini API (analiză audio AI și AI Bridge Curator pentru Break Takeover) |
| `jsqr` | `^1.4.0` | `1.4.0` | `Apache-2.0` | Decodare locală în browser a codurilor QR de bilet în `TicketQrScanner` (`/break`, fallback universal lângă `BarcodeDetector`) |
| `lucide-react` | `^0.468.0` | `0.468.0` | `ISC` | Iconografie vectorială UI |
| `next` | `~15.3.0` | `15.3.9` | `MIT` | Framework Next.js App Router (9 ecrane UI + 30 route handlers API) |
| `pg` | `^8.13.1` | `8.23.1` | `MIT` | Driver PostgreSQL (interogări parametrizate pe 13 tabele, fără ORM) |
| `qrcode` | `^1.5.4` | `1.5.4` | `MIT` | Generare locală coduri QR pentru accesul din sală (`/`), ecranul LED (`/break-screen`) și biletul demo (`/dj`) |
| `react` | `^19.1.2` | `19.3.1` | `MIT` | Librărie interfață utilizator |
| `react-dom` | `^19.1.2` | `19.3.1` | `MIT` | Randare React DOM |
| `zod` | `^3.24.2` | `3.25.76` | `MIT` | Validare strictă contracte API, output AI, manifest audio și variabile de mediu |

### 1.2 `devDependencies` (build, lint, tipuri, testare și export PDF)

| Pachet | Spec (`package.json`) | Versiune instalată | Licență (SPDX) | Rol |
|---|---|---|---|---|
| `@eslint/eslintrc` | `^3.2.0` | `3.3.7` | `MIT` | Compatibilitate configurație ESLint flat |
| `@playwright/test` | `^1.49.1` | `1.66.0` | `Apache-2.0` | Teste E2E browser multi-profil + randare PDF A4 (`scripts/generate-pdf-report.ts`) |
| `@types/node` | `^22.10.0` | `22.20.8` | `MIT` | Definiții TypeScript pentru Node.js |
| `@types/pg` | `^8.11.10` | `8.23.1` | `MIT` | Definiții TypeScript pentru `pg` |
| `@types/qrcode` | `^1.5.5` | `1.5.6` | `MIT` | Definiții TypeScript pentru `qrcode` |
| `@types/react` | `^19.0.0` | `19.3.3` | `MIT` | Definiții TypeScript pentru React |
| `@types/react-dom` | `^19.0.0` | `19.3.0` | `MIT` | Definiții TypeScript pentru React DOM |
| `autoprefixer` | `^10.4.20` | `10.4.19` | `MIT` | Plugin PostCSS pentru prefixe CSS |
| `eslint` | `^9.17.0` | `9.39.5` | `MIT` | Analiză statică cod JavaScript/TypeScript |
| `eslint-config-next` | `~15.3.0` | `15.3.9` | `MIT` | Reguli ESLint oficiale Next.js |
| `postcss` | `^8.4.49` | `8.5.35` | `MIT` | Procesare CSS |
| `tailwindcss` | `^3.4.17` | `3.4.19` | `MIT` | Framework CSS utility-first |
| `tsx` | `^4.19.2` | `4.23.15` | `MIT` | Execuție scripturi TypeScript (migrări, seed, ingestie, reset-demo, verify-gemini, smoke, PDF) |
| `typescript` | `^5.7.2` | `5.9.3` | `Apache-2.0` | Compilator și verificare strictă tipuri |
| `vitest` | `^3.0.0` | `3.2.7` | `MIT` | Framework teste unitare, de integrare și de contract |

---

## 2. Microserviciul UGC FFmpeg (`workers/ugc-ffmpeg/package.json`)

Versiunile declarate provin din `workers/ugc-ffmpeg/package.json`; versiunile instalate și licențele SPDX au fost verificate din `workers/ugc-ffmpeg/node_modules/<pachet>/package.json`.

### 2.1 `dependencies` (runtime)

| Pachet | Spec (`package.json`) | Versiune instalată | Licență (SPDX) | Rol |
|---|---|---|---|---|
| `fastify` | `^5.2.0` | `5.12.9` | `MIT` | Server HTTP microserviciu randare video kinetică 9:16 |
| `zod` | `^3.24.2` | `3.25.76` | `MIT` | Validare strictă payload randare UGC |

### 2.2 `devDependencies`

| Pachet | Spec (`package.json`) | Versiune instalată | Licență (SPDX) | Rol |
|---|---|---|---|---|
| `@types/node` | `^22.10.0` | `22.20.8` | `MIT` | Definiții TypeScript pentru Node.js |
| `tsx` | `^4.19.2` | `4.23.15` | `MIT` | Rulare dev (`tsx watch`) |
| `typescript` | `^5.7.2` | `5.9.3` | `Apache-2.0` | Compilare TypeScript (`tsc`) |
| `vitest` | `^3.0.0` | `3.2.7` | `MIT` | Teste unitare randare și filtru FFmpeg kinetic |

---

## 3. Infrastructură, runtime, binare de sistem și fonturi

| Componentă | Sursă / Versiune | Licență | Mod de integrare și conformitate |
|---|---|---|---|
| **Node.js** | `>=20.12.0` (Docker: `node:22-slim`) | `MIT` | Runtime JavaScript/TypeScript server-side. |
| **PostgreSQL 16** | `postgres:16-alpine` (cu extensia `pgcrypto`) | `PostgreSQL License` | Licență permisivă tip BSD/MIT; rulare ca serviciu extern separat (port 5433 în `docker-compose.yml` sau 5432 nativ). |
| **FFmpeg & FFprobe** | Binar de sistem (`apt` Debian `ffmpeg` în Docker / Homebrew `ffmpeg-full` local) | `LGPL-2.1-or-later` / `GPL-2.0-or-later` (în funcție de opțiunile de compilare ale distribuției) | **Invocat exclusiv ca proces extern separat** prin `node:child_process` (`execFile()`) în `workers/ugc-ffmpeg/src/render.ts`. **Nu** este linkat static sau dinamic cu codul aplicației; codul proiectului rămâne separat la granița procesului OS. |
| **Fontsource Variable Fonts (`Inter`, `Space Grotesk`, `JetBrains Mono`)** | Pachete npm `@fontsource-variable/*` `5.3.1` (fișiere locale `.woff2` `latin` + `latin-ext`) | `SIL Open Font License 1.1 (OFL-1.1)` (ambalare pachet CSS Fontsource sub `MIT` / date font sub `OFL-1.1`) | Împachetate local în build-ul Next.js și în generatorul PDF, cu zero cereri HTTP către servere externe de fonturi (conform `ADR-010`). |
| **Space Grotesk Static TTF (`SpaceGrotesk-Bold.ttf`, `SpaceGrotesk-Medium.ttf`)** | `workers/ugc-ffmpeg/fonts/` (proiectul open-source Space Grotesk, Florian Karsten) | `SIL Open Font License 1.1 (OFL-1.1)` | Fonturi TrueType incluse local în microserviciul `workers/ugc-ffmpeg` pentru randarea kinetică `drawtext` 9:16 (titlu artist/piesă, Kinetic Captions 58-62px și eticheta `Generat de AI`) cu diacritice românești complete (`ă â î ș ț`). |
| **DejaVu Fonts** | Pachet Debian `fonts-dejavu-core` (`workers/ugc-ffmpeg/Dockerfile`) | `Bitstream Vera / Arev / DejaVu Fonts License` (permisivă) | Fonturi de sistem fallback pentru filtrul FFmpeg `drawtext` în containerul Docker. |
| **Liberation Fonts** | Pachet Debian `fonts-liberation` (`workers/ugc-ffmpeg/Dockerfile`) | `SIL Open Font License 1.1 (OFL-1.1)` | Fonturi de sistem fallback suplimentare pentru `drawtext` cu suport UTF-8 complet. |

---

## 4. Active audio, date de seed și pipeline-ul de ingestie cu licență explicită

- **Audio sintetic procedural (`seed/generate-audio.ts`)**:
  - Generează determinist **16 piese stereo WAV** de câte 20 de secunde (`44.100 Hz`, `16-bit PCM`, normalizate la `-1.0 dBFS`), folosind exclusiv sinteză procedurală matematică în TypeScript (oscilatoare anti-aliased PolyBLEP, filtre SVF, anvelope ADSR, linii de bas sintetice și ecou stereo) cu generator PRNG determinist.
  - **Zero** sample-uri audio externe, **zero** înregistrări protejate de drepturi de autor terțe, **zero** voci umane reale.
- **Date de seed 100% oneste (`seed/seed-db.ts`)**:
  - 16 artiști fictivi și 16 titluri originale (`is_seed = true`), toate etichetate onest cu `vocal = 'instrumental'`, `language = 'instrumental'` și `transcript_excerpt = null`, cu recomandări de studio axate strict pe proprietățile acustice reale ale sintezei.
  - 24 de votanți sintetici de feed, 120 de ascultări și voturi etichetate `data_origin = 'seed'`, 50 de coduri de bilet sintetice stocate exclusiv ca hash SHA-256 cu salt (`HACKSTAGE-2026-0001 .. 0050`) și 1 sondaj istoric închis Break Takeover (`created_by = 'seed-dj'`, 22 de voturi verificate).
- **Pipeline pentru piese vocale reale cu drepturi declarate (`seed/real-audio/manifest.json` + `scripts/ingest-real-audio.ts`)**:
  - Permite ingestia opțională a înregistrărilor vocale furnizate de organizator (Art. 9.1) sau sub licență deschisă verificată (`CC0 1.0`, `CC BY 4.0`). Schema Zod `RealAudioManifestTrackSchema` impune completarea obligatorie a câmpurilor `license` și `source` / `attribution`, consemnând proveniența fiecărui fișier în `audit_log`.

---

## 5. Rezumat de compatibilitate a licențelor

- **100% din dependențele directe npm** (în root și în `workers/ugc-ffmpeg`, inclusiv `jsqr`) folosesc licențe deschise permisive: `MIT`, `Apache-2.0`, `ISC` și `OFL-1.1`.
- **PostgreSQL 16** utilizează `PostgreSQL License` (permisivă).
- **FFmpeg / FFprobe** nu sunt redistribuite în repository și nu sunt linkate în aplicație, fiind executate out-of-process prin `execFile` din sistemul gazdă sau imaginea Docker.
- **Fonturile web, video și de sistem** (`@fontsource-variable/*`, `SpaceGrotesk-Bold.ttf`, `SpaceGrotesk-Medium.ttf`, `DejaVu`, `Liberation`) folosesc licențe deschise permisive (`OFL-1.1` / `DejaVu`) cu suport integral pentru limba română.
