/**
 * HACKSTAGE 2026: Idempotent Database & Storage Seeder.
 *
 * Populates PostgreSQL 16 + configured storage driver with:
 * - 16 fictional artists (is_seed = true; zero real artist or brand names, art. 9.1)
 * - 16 real synthetic 20-second WAV tracks uploaded to storage across all 3 source kinds
 * - 16 Zod-validated AI analyses with 100% honest instrumental metadata
 *   (vocal = 'instrumental', language = 'instrumental', transcript_excerpt = null)
 *   and exact 3 studio Auto-Mentorship Notes each focused on real audible synthesis/mix properties
 * - 24 seeded blind-feed voters + 120 listens + ~74 qualified votes marked data_origin = 'seed'
 * - 100 salted SHA-256 hashed ticket codes (ENCORE-2026-0001..0050 + HACKSTAGE-2026-0001..0050)
 * - 1 realistic closed historical Break Takeover poll on 'Scena Principala' (created_by = 'seed-dj')
 *   with 4 approved seed tracks, 22 verified ticket votes, and an unsigned Wildcard winner
 *
 * Re-running `npm run seed:db` safely replaces only seed rows while preserving live_room/ticket data.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_SEED_AUDIO_DIR,
  SEED_AUDIO_FILES,
  generateAllSeedAudio,
} from './generate-audio';
import { closePool, withTransaction } from '../server/db/client';
import { appendAuditLog } from '../server/db/queries';
import { hashTicketCode, saltedHash, sha256Hex } from '../server/security/hash';
import { getStorage } from '../server/storage';
import { AnalysisOutputSchema, type AnalysisOutput } from '../shared/contracts';
import { seedEncoreShows } from './seed-encore';
import {
  BREAK_STAGE_NAMES,
  type BreakStageName,
  type ConfidenceLevel,
  type ContentFlag,
  type Genre,
  type Language,
  type ModerationStatus,
  type Mood,
  type SourceKind,
  type VocalType,
} from '../shared/taxonomy';

interface SeedTrackSpec {
  slug: string;
  stageName: string;
  bio: string;
  isSigned: boolean;
  title: string;
  sourceKind: SourceKind;
  moderation: ModerationStatus;
  secondaryGenre: Genre | null;
  moods: Mood[];
  language: Language;
  vocal: VocalType;
  confidence: ConfidenceLevel;
  contentFlags: ContentFlag[];
  distinctive: string;
  strengths: string[];
  gaps: string[];
  mentorshipNotes: [string, string, string];
  hookReasons: [string, string];
  transcriptExcerpt: null;
  captions: [string, string, string];
  lifeMoments: [string, string];
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  latencyMs: number;
  /** Target listen & vote counts for realistic Wilson & retention distribution (sums to 120 listens). */
  targetListens: number;
  targetVotes: number;
}

const SEED_BREAK_VOTER_COUNT = 22;

export const SEED_TRACKS: readonly SeedTrackSpec[] = [
  {
    slug: '01-nocturna-rnb-ro',
    stageName: 'Sora Nocturnă',
    bio: 'Proiect instrumental R&B de studio independent, construit pe pian electric cald și linii minimaliste de sub-bas.',
    isSigned: false,
    title: 'Lumină pe Bulevard',
    sourceKind: 'demo',
    moderation: 'approved',
    secondaryGenre: 'trap',
    moods: ['melancolic', 'relaxat'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Producție instrumentală R&B nocturnă cu sub-bas catifelat în banda 45-120 Hz, acorduri aerisite de pian electric și motiv cristalin de sintetizator FM.',
    strengths: [
      'Deschidere armonică limpede în primele 4 secunde, cu separare curată între sub-bas și acordurile calde',
      'Control bun al dinamicii pe registrul grav, cu pompaj discret între toba mare și linia de bas',
      'Atmosferă intimă coerentă, potrivită ca suport instrumental în selecții editoriale urbane',
    ],
    gaps: [
      'A doua jumătate a buclei câștigă mișcare dacă primește o variație ritmică pe cinelul închis',
      'Pad-ul armonic și pianul electric se suprapun ușor în zona 240-320 Hz pe secțiunea densă',
    ],
    mentorshipNotes: [
      'Pe ultimele patru măsuri din secțiunea principală poți dubla tema de clopot FM la o octavă superioară, panată 20% stânga-dreapta.',
      'Pianul electric încarcă zona 250-310 Hz peste armonicele superioare ale basului; o atenuare dinamică de -2.5 dB curăță imediat centrul mixajului.',
      'O jumătate de măsură fără percuție chiar înainte de revenirea acordului principal păstrează tensiunea peste pragul secundei 10.',
    ],
    hookReasons: [
      'Deschiderea filtrului pe pianul electric coincide aici cu intrarea liniei de sub-bas și a motivului luminos de sintetizator.',
      'Pasaj pregătitor aerisit în care filtrul trece-jos urcă treptat spre tema instrumentală centrală.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Ultimul vagon de metrou, căștile pe urechi și luminile din tunel',
      'Instrumental nocturn de lăsat pe repetare când orașul se golește',
      'Ploaie măruntă pe parbriz la semaforul de pe colț',
    ],
    lifeMoments: [
      'Bulevard liber după ploaie, cu toate semafoarele prinse pe verde',
      'Clipa în care pornești căștile și agitația de pe peron dispare',
    ],
    tokensIn: 4820,
    tokensOut: 610,
    estimatedCostUsd: 0.00192,
    latencyMs: 840,
    targetListens: 14,
    targetVotes: 12,
  },
  {
    slug: '02-asfalt-ud-trap',
    stageName: 'Kardo 04',
    bio: 'Producător de beat-uri urbane construite pe sub-bas 808 saturat, sintetizatoare grave și percuții sincopate.',
    isSigned: false,
    title: 'Asfalt Ud',
    sourceKind: 'demo',
    moderation: 'approved',
    secondaryGenre: 'hip_hop',
    moods: ['intunecat', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Beat trap instrumental cu sub-bas 808 saturat pe 40-150 Hz, rulaje rapide de hi-hat și temă scurtă de sintetizator pluck cu ecou stereo.',
    strengths: [
      'Atac ferm pe toba mare și sub-basul cu portamento, cu impact fizic clar pe sisteme mari',
      'Diviziuni ritmice precise pe cinelul închis care împing groove-ul înainte fără aglomerare',
    ],
    gaps: [
      'Introducerea filtrată poate fi scurtată cu o măsură la varianta destinată fluxului mobil',
      'Contrastul dinamic dintre punte și drop rămâne destul de strâns în limitatorul final',
    ],
    mentorshipNotes: [
      'Scurtează timpul de revenire pe compresia sidechain la 35 ms între kick și sub-bas; tranzientul câștigă definiție la nivel ridicat.',
      'Dacă lași introducerea cu 1.5 dB mai jos înainte de limitator, intrarea secțiunii principale lovește mult mai convingător.',
      'Motivul sintetic pluck câștigă adâncime spațială cu un ecou pe optime cu punct, filtrat sub 380 Hz și peste 6.5 kHz.',
    ],
    hookReasons: [
      'Secțiunea cu rulaje rapide pe hi-hat și coborâre cu portamento pe sub-basul saturat.',
      'Tranziția scurtă în care percuția se rărește înaintea loviturii principale de bas și sintetizator.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Luminile portocalii din pasaj văzute din scaunul din dreapta',
      'Sesiune târzie în studio cu monitoarele date aproape de limită',
      'Ultima serie la sală, cu respirația tăiată și sub-basul în piept',
    ],
    lifeMoments: [
      'Vibrația scurtă din oglinda retrovizoare la prima măsură de bas',
      'Alergare de seară pe trotuarul ud după o furtună de vară',
    ],
    tokensIn: 4950,
    tokensOut: 580,
    estimatedCostUsd: 0.00195,
    latencyMs: 910,
    targetListens: 12,
    targetVotes: 9,
  },
  {
    slug: '03-beton-rece-drill',
    stageName: 'Nordul Gri',
    bio: 'Proiect electronic underground axat pe percuții drill sincopate, coarde sintetice grave și glissando-uri de sub-bas.',
    isSigned: false,
    title: 'Beton Rece',
    sourceKind: 'demo',
    moderation: 'pending',
    secondaryGenre: 'trap',
    moods: ['agresiv', 'intunecat'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: ['copyright_suspected'],
    distinctive:
      'Instrumental drill întunecat cu alunecări abrupte de octavă pe sub-bas, contratimpi tăioși de premier și textură tensionată de coarde sintetice.',
    strengths: [
      'Tipar ritmic tresillo imediat recognoscibil, cu premier percutant și sub-bas fazat corect în mono',
      'Tensiune dramatică susținută de la prima măsură prin contrastul dintre registrul grav și arpegiul rece',
    ],
    gaps: [
      'Motivul repetitiv de coarde sintetice seamănă cu o buclă de librărie comercială și cere confirmarea licenței în moderare',
      'Banda 9-11 kHz pe cinel și percuția metalică devine tăioasă la audiție prelungită în căști in-ear',
    ],
    mentorshipNotes: [
      'Reconstruiește progresia de coarde cu o voicuire proprie pe sintetizator polifonic; elimini orice risc de similitudine cu pachete publice de sample-uri.',
      'Un egalizator dinamic rapid la 9.8 kHz pe bus-ul de cinele îmblânzește asprimea tranzienților fără să stingă energia ritmică.',
      'La măsura a opta urcă glissando-ul de sub-bas la octavă doar pe ultimul timp: variația rupe simetria buclei instrumentale.',
    ],
    hookReasons: [
      'Punctul în care glissando-ul de octavă pe sub-bas răspunde contratimpului de premier și coardelor deschise.',
      'Intrare tensionată pe coarde sintetice grave cu filtrul deschis brusc pe măsura a doua.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Liniștea din vestiar cu două minute înainte de fluierul de start',
      'Scările de beton de la intrarea în club, când sub-basul trece prin pereți',
      'Focus rece pe ultima tură de pistă',
    ],
    lifeMoments: [
      'Secundele de concentrare dinaintea intrării pe teren',
      'Pasajul pietonal pustiu traversat în pas rapid sub lumină rece',
    ],
    tokensIn: 4710,
    tokensOut: 590,
    estimatedCostUsd: 0.00188,
    latencyMs: 960,
    targetListens: 0,
    targetVotes: 0,
  },
  {
    slug: '04-bulevard-clasic-hiphop',
    stageName: 'Vasile Cadru',
    bio: 'Beatmaker orientat spre instrumentaluri boom-bap calde, bas rotund și armonii de pian electric cu swing.',
    isSigned: false,
    title: 'Bulevardul Vechi',
    sourceKind: 'talent_program',
    moderation: 'approved',
    secondaryGenre: 'rnb_soul',
    moods: ['relaxat', 'melancolic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Groove instrumental hip-hop cu swing pronunțat pe tobe, linie caldă de bas ciupit în 55-160 Hz și acorduri sincopate de pian electric.',
    strengths: [
      'Balans organic între basul rotund, toba mare adâncă și acordurile cu atac moale',
      'Motiv melodic de sintetizator cald care ancorează structura instrumentală de la prima audiție',
    ],
    gaps: [
      'Secțiunea mediană păstrează aceeași densitate armonică și ar câștiga din mutarea temporară a pianului cu o octavă mai sus',
    ],
    mentorshipNotes: [
      'Dublează ultimele două note ale motivului melodic cu un timbru filtrat la o octavă inferioară (-6 dB): tema capătă greutate memorabilă.',
      'Premierul stă puțin în spate față de pianul electric; +1.5 dB cu bandă largă la 2 kHz îi aduce prezență fără a strica textura caldă.',
      'Primele două măsuri de intro pot fi decupate mai strâns la exportul scurt, lăsând groove-ul complet să pornească din secunda a doua.',
    ],
    hookReasons: [
      'Dialogul ritmic dintre linia de bas ciupit și acordurile sincopate de pian electric.',
      'Deschidere relaxată pe tobe cu swing, chiar înaintea intrării motivului melodic principal.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Duminică la apus printre blocurile vechi și castanii din cartier',
      'Cafea rece pe bancă și un groove instrumental care nu se grăbește nicăieri',
      'Geamul deschis la tramvai într-o după-amiază liniștită de toamnă',
    ],
    lifeMoments: [
      'Plimbare agale pe străzile cunoscute pe de rost din copilărie',
      'Șinele de tramvai lucind în lumina joasă de octombrie',
    ],
    tokensIn: 4680,
    tokensOut: 575,
    estimatedCostUsd: 0.00184,
    latencyMs: 790,
    targetListens: 9,
    targetVotes: 6,
  },
  {
    slug: '05-neon-de-vara-pop',
    stageName: 'Daria Prisma',
    bio: 'Proiect synth-pop instrumental cu aranjamente luminoase, bas pe octave și teme melodice gândite pentru scene deschise.',
    isSigned: true,
    title: 'Neon de Vară',
    sourceKind: 'pre_release',
    moderation: 'approved',
    secondaryGenre: 'house',
    moods: ['energic', 'festiv'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Producție synth-pop instrumentală strălucitoare, susținută de un bas elastic pe octave în 50-170 Hz și acorduri polifonice largi.',
    strengths: [
      'Temă melodică de sintetizator instalată clar în primele 3 secunde ale secțiunii principale',
      'Echilibru spectral curat și tranziție precisă între rampa de filtru și drop-ul armonic',
      'Contrast stereo convingător între centrul ritmic mono și deschiderea acordurilor sintetice',
    ],
    gaps: [
      'Stratul secundar de pad coboară sub 210 Hz în secțiunea densă și concurează ușor cu octava superioară a basului',
    ],
    mentorshipNotes: [
      'Un filtru trece-sus la 190 Hz pe pad-urile polifonice laterale eliberează imediat pulsul pe octave al basului sintetic.',
      'La exportul vertical de 15 secunde compară atacul direct pe primul acord complet cu varianta care păstrează rampa de 1.5 secunde.',
      'Scurtează coada de reverb sub 1.1 secunde pe sintetizatorul lead la final de frază; reluarea în buclă devine mult mai curată.',
    ],
    hookReasons: [
      'Atacul complet al secțiunii principale cu bas pe octave și temă sintetică luminoasă în prim-plan.',
      'Rampa scurtă de filtru trece-jos care pregătește deschiderea stereo a acordurilor.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Bagajele aruncate în portbagaj vineri la prânz și autostrada liberă',
      'Geamurile lăsate jos la intrarea pe faleză, cu sintetizatoarele date tare',
      'Terasa de pe acoperiș plină de prieteni într-o seară caldă de iulie',
    ],
    lifeMoments: [
      'Primul miros de mare simțit pe geamul deschis al mașinii',
      'Reflectoarele aprinse simultan peste mulțimea din fața scenei',
    ],
    tokensIn: 5120,
    tokensOut: 640,
    estimatedCostUsd: 0.00208,
    latencyMs: 1020,
    targetListens: 13,
    targetVotes: 11,
  },
  {
    slug: '06-ploaie-pe-geam-indie',
    stageName: 'Linia de Nord',
    bio: 'Trio instrumental indie-electronic cu arpegii atmosferice, bas melodic și texturi calde de sintetizator analogic.',
    isSigned: false,
    title: 'Ploaie pe Geam',
    sourceKind: 'demo',
    moderation: 'approved',
    secondaryGenre: 'rock_metal',
    moods: ['melancolic', 'relaxat'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Instrumental indie alternativ construit pe arpegii cristaline cu ecou stereo, linie melodică de bas în optimi și pad-uri calde.',
    strengths: [
      'Amprentă timbrală aerisită, ușor de distins într-un flux dominat de percuții agresive',
      'Progresie armonică expresivă care susține natural curba melancolică pe toată fereastra de 15 secunde',
    ],
    gaps: [
      'Sintetizatorul lead pierde 1.5 dB de prezență în clipa în care pad-ul polifonic se deschide complet',
      'Tranzienții de tobă mare și premier sună ușor moi raportat la energia constantă a liniei de bas',
    ],
    mentorshipNotes: [
      'Ridică automatizarea pe arpegiul principal cu +1.5 dB în a doua jumătate a secțiunii; conturul melodic rămâne limpede peste pad.',
      'Un bus paralel de compresie pe tobe (atac 25 ms, raport 4:1, mixat 20%) adaugă fermitate ritmică pe difuzoare mici.',
      'O oprire scurtă de o pătrime pe percuție înaintea ultimei fraze armonice pune excelent în valoare coada stereo a arpegiului.',
    ],
    hookReasons: [
      'Secvența în care arpegiul cu ecou stereo întâlnește linia de bas în optimi constante.',
      'Deschiderea progresivă a pad-ului cald înainte de schimbarea luminoasă de acord.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Ceai fierbinte lângă fereastra aburită și telefonul uitat pe silențios',
      'Compartiment de tren spre munte, cu pădurea udă fugind pe lângă geam',
      'Librărie mică într-o după-amiază ploioasă fără niciun plan',
    ],
    lifeMoments: [
      'Trenul încetinind în gară pe înserat, cu picături pe fereastră',
      'Seară liniștită în mansardă cu vinilurile întinse pe covor',
    ],
    tokensIn: 4890,
    tokensOut: 605,
    estimatedCostUsd: 0.00196,
    latencyMs: 880,
    targetListens: 11,
    targetVotes: 9,
  },
  {
    slug: '07-rasarit-la-mal-house',
    stageName: 'Marea Electrică',
    bio: 'Duo electronic axat pe house instrumental melodic și seturi estivale pentru scene în aer liber.',
    isSigned: true,
    title: 'Răsărit la Mal',
    sourceKind: 'pre_release',
    moderation: 'approved',
    secondaryGenre: 'electronic_experimental',
    moods: ['festiv', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Groove house instrumental estival cu acorduri staccato de orgă, bas elastic pe contratimp în 50-165 Hz și percuție luminoasă.',
    strengths: [
      'Puls 4/4 antrenant cu pompaj curat între toba mare și basul house pe contratimp',
      'Motiv armonic festiv care captează imediat atenția într-o fereastră scurtă de audiție oarbă',
    ],
    gaps: [
      'Tranziția din filtrul introductiv spre drop ar beneficia de o creștere mai netă de tensiune în ultimul sfert de măsură',
    ],
    mentorshipNotes: [
      'Verifică corelația de fază sub 120 Hz și păstrează fundamentala basului strict mono; sistemele PA de exterior câștigă imediat presiune.',
      'Automatizează un filtru trece-sus până la 280 Hz pe acordurile de orgă în ultimele două măsuri dinaintea revenirii tobei mari.',
      'O optime de pauză totală chiar înaintea primului timp din drop creează un contrast fizic excelent pe ringul de dans.',
    ],
    hookReasons: [
      'Intrarea completă a acordurilor sincopate de orgă peste basul house elastic pe contratimp.',
      'Ultimele măsuri de filtru ascendent urmate direct de revenirea groove-ului 4/4.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Nisipul încă rece sub tălpi și primele raze portocalii peste valuri',
      'Scena de pe plajă plină de oameni care nu vor să se termine vara',
      'Briza sărată și basul cald auzit de pe dig',
    ],
    lifeMoments: [
      'Cerul schimbându-și culoarea deasupra mării în timp ce ringul încă dansează',
      'Mâinile ridicate sincron în fața scenei la revenirea tobei mari',
    ],
    tokensIn: 5040,
    tokensOut: 615,
    estimatedCostUsd: 0.00201,
    latencyMs: 930,
    targetListens: 12,
    targetVotes: 10,
  },
  {
    slug: '08-uzina-subterana-techno',
    stageName: 'Stator IX',
    bio: 'Proiect live techno industrial construit pe sintetizatoare acide rezonante și percuție mecanică.',
    isSigned: false,
    title: 'Uzină Subterană',
    sourceKind: 'talent_program',
    moderation: 'approved',
    secondaryGenre: 'electronic_experimental',
    moods: ['intunecat', 'agresiv'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Puls techno industrial cu toba mare saturată și secvență rulantă de bas rezonant în șaisprezecimi pe registrul 45-175 Hz.',
    strengths: [
      'Arhitectură sonoră disciplinată, cu separare fermă între atacul kick-ului și secvența acidă joasă',
      'Atmosferă de hală industrială convingătoare, cu accente metalice precis dozate în câmpul stereo',
    ],
    gaps: [
      'Caracterul hipnotic repetitiv cere o modulație mai amplă a frecvenței de tăiere în primele 12 secunde',
    ],
    mentorshipNotes: [
      'Deschide rezonanța și filtrul pe secvența acidă o dată la patru măsuri; mișcarea de timbru ține interesul treaz fără a încărca aranjamentul.',
      'Sub 90 Hz e loc de o atenuare sidechain mai rapidă pe coada basului în primele 55 ms ale loviturii de kick.',
      'Un accent scurt de percuție metalică panat larg la jumătatea frazei sparge simetria mecanică pe audiția în căști.',
    ],
    hookReasons: [
      'Secvența acidă rezonantă rulează aici la deschidere maximă de filtru peste kick-ul saturat.',
      'Trecerea de la pulsul filtrat din intro la atacul complet al percuției industriale.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Hala veche de cărămidă vibrând sub stroboscoape albe',
      'Mecanică electronică pură și concentrare totală la birou',
      'Sprint pe cod cu căștile închise ermetic față de restul lumii',
    ],
    lifeMoments: [
      'Fasciculele de lumină tăind fumul dens din mijlocul halei',
      'Două ore de lucru intens trecute pe nesimțite pe același puls',
    ],
    tokensIn: 4590,
    tokensOut: 550,
    estimatedCostUsd: 0.00179,
    latencyMs: 760,
    targetListens: 8,
    targetVotes: 5,
  },
  {
    slug: '09-aur-si-bas-manele-trap',
    stageName: 'Ritm de Cartier',
    bio: 'Producător de fuziune urbană instrumentală între teme modale orientale și ritmică trap de club.',
    isSigned: false,
    title: 'Aur și Bas',
    sourceKind: 'demo',
    moderation: 'pending',
    secondaryGenre: 'trap',
    moods: ['festiv', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'medium',
    contentFlags: ['copyright_suspected'],
    distinctive:
      'Instrumental fusion cu ornamentație modală rapidă pe sintetizator cu timbru de ancie, așezată peste percuție sincopată și sub-bas greu.',
    strengths: [
      'Temă instrumentală cu ornament oriental percutant care rămâne în memorie după o singură măsură',
      'Dialog energic între linia solo din registrul mediu-înalt și loviturile sincopate de sub-bas',
    ],
    gaps: [
      'Fraza melodică principală preia o turnură tradițională foarte cunoscută și intră în moderare pentru verificarea originalității aranjamentului',
      'Sintetizatorul solo și armoniile de suport aglomerează dens banda 2.2-3.8 kHz la volum ridicat',
    ],
    mentorshipNotes: [
      'Un egalizator dinamic de -2.5 dB la 2.8 kHz pe acordurile de suport lasă ornamentul sintetizatorului solo limpede fără asprime.',
      'Adaugă o variație originală de răspuns melodic în a treia măsură a temei, astfel încât compoziția să se detașeze clar de motivele standard.',
      'Lărgește percuțiile secundare pe laterale în secțiunea festivă, păstrând toba mare și sub-basul strict centrate sub 130 Hz.',
    ],
    hookReasons: [
      'Intrarea ornamentului modal sintetic peste tiparul sincopat de tobe și sub-bas.',
      'Scurta pregătire ritmică urmată de deschiderea festivă a temei instrumentale principale.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Boxa scoasă pe terasă la grătar și toată curtea strânsă în jurul mesei',
      'Aniversarea care trebuia să fie doar o cină liniștită',
      'Tema instrumentală la care până și vecinii lasă geamul deschis',
    ],
    lifeMoments: [
      'Toată masa ridicată simultan de pe scaune la primele măsuri din drop',
      'Luminile de ghirlandă aprinse în curte într-o seară lungă de sâmbătă',
    ],
    tokensIn: 4780,
    tokensOut: 595,
    estimatedCostUsd: 0.00191,
    latencyMs: 1120,
    targetListens: 0,
    targetVotes: 0,
  },
  {
    slug: '10-hora-din-nori-etno',
    stageName: 'Zori de Plai',
    bio: 'Proiect instrumental etno-electronic axat pe motive modale carpatice, timbruri sintetice de suflător și sub-bas modern.',
    isSigned: false,
    title: 'Horă din Nori',
    sourceKind: 'talent_program',
    moderation: 'approved',
    secondaryGenre: 'electronic_experimental',
    moods: ['energic', 'festiv'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Motiv instrumental aerisit cu timbru sintetic de fluier modal, susținut de percuție electronică modernă și bas pulsatoriu în 50-150 Hz.',
    strengths: [
      'Identitate melodică distinctă, cu potențial clar pentru seturi live de world-electronic și festival',
      'Contrast timbral reușit între registrul aerisit al temei de suflător și fundația electronică densă',
    ],
    gaps: [
      'Trecerea dintre introducerea atmosferică și intrarea completă a percuției la măsura a patra sună ușor abruptă',
    ],
    mentorshipNotes: [
      'Dublează răspunsul temei de fluier sintetic cu un arpegiu discret panat asimetric (20% stânga-dreapta) ca să adâncești spațiul stereo.',
      'Întărește fundamentala tobei mari cu +2 dB în jur de 62 Hz; groove-ul capătă aceeași autoritate pe subwoofer ca o piesă de club.',
      'Lasă coada de ecou a motivului modal să curgă peste tranziția de la măsura a patra, netezind intrarea sintetizatoarelor ritmice.',
    ],
    hookReasons: [
      'Tema modală cu timbru de suflător intră aici în plin peste basul electronic sincopat.',
      'Rampa percutantă de tobă joasă care pregătește deschiderea completă a motivului folcloric sintetizat.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Scenă montată în poiană, cu munții profilați pe cerul de seară',
      'Motiv arhaic de suflător trecut prin subwoofere de festival',
      'Foc de tabără pe creastă și ecoul văii sub stele',
    ],
    lifeMoments: [
      'Apus roșiatic peste creste în timpul unui set live în aer liber',
      'Fiorul acela scurt când o temă arhaică prinde greutate electronică',
    ],
    tokensIn: 4860,
    tokensOut: 600,
    estimatedCostUsd: 0.00193,
    latencyMs: 850,
    targetListens: 3,
    targetVotes: 2,
  },
  {
    slug: '11-scantei-de-fier-rock',
    stageName: 'Voltaj Brut',
    bio: 'Proiect instrumental de rock electronic și metal industrial cu riff-uri saturate, bas overdrive și tobe percutante.',
    isSigned: false,
    title: 'Scântei de Fier',
    sourceKind: 'demo',
    moderation: 'approved',
    secondaryGenre: 'indie_alternativ',
    moods: ['agresiv', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Riff instrumental în cvinte saturate cu bas overdrive masiv în banda 42-160 Hz și atac strâns de tobă mare dublă.',
    strengths: [
      'Sincronizare tăioasă între acordurile power-chord saturate, basul distorsionat și loviturile rapide de kick',
      'Energie ridicată de concert, cu rezervă sănătoasă de headroom la -1 dBFS fără distorsiune digitală',
    ],
    gaps: [
      'Regiunea 320-480 Hz acumulează rezonanță comună între straturile saturate de acorduri și corpul basului',
    ],
    mentorshipNotes: [
      'O tăietură de -2.5 dB la 380 Hz pe bus-ul acordurilor saturate curăță medii-joasele și lasă premierul să pocnească liber.',
      'Oprește straturile armonice pe ultimul timp dinaintea drop-ului, păstrând doar lovitura de premier: revenirea riff-ului pare dublă ca impact.',
      'Cinelele urcă pronunțat peste 8.5 kHz pe pasajele intense; un compresor multibandă rapid pe înalte previne asprimea la compresia AAC.',
    ],
    hookReasons: [
      'Explozia riff-ului de cvinte saturate sincronizat cu pedala dublă de tobă mare și basul overdrive.',
      'Pasajul pregătitor cu stopuri ritmice scurte înainte de deschiderea completă a temei grele.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Proba de sunet în clubul de rock când primul acord îți mișcă tricoul',
      'Primul rând lângă gardul scenei la piesa instrumentală de deschidere',
      'Energie brută de sală de repetiții cu amplificatoarele încinse',
    ],
    lifeMoments: [
      'Saltul întregii săli pe prima măsură după stopul de tobe',
      'Drum pe șoseaua de munte cu ferestrele întredeschise și riff-uri grele în boxe',
    ],
    tokensIn: 4720,
    tokensOut: 585,
    estimatedCostUsd: 0.00187,
    latencyMs: 820,
    targetListens: 3,
    targetVotes: 2,
  },
  {
    slug: '12-prisma-solara-electronic',
    stageName: 'Helios Modul',
    bio: 'Producție electronică melodică bazată pe arpegii polifonice, sinteză FM și bas Reese luminos.',
    isSigned: true,
    title: 'Prismă Solară',
    sourceKind: 'pre_release',
    moderation: 'approved',
    secondaryGenre: 'house',
    moods: ['festiv', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Arpegii FM cristaline cu ecou ping-pong așezate peste un bas Reese detunat și acorduri polifonice cu deschidere largă de festival.',
    strengths: [
      'Mișcare melodică bogată în registrul înalt, excelentă ca suport sonor pentru clipuri verticale 9:16',
      'Arhitectură dinamică limpede, cu baleiaj progresiv al filtrului și impact plin după secunda a patra',
    ],
    gaps: [
      'Armonicele medii ale basului Reese și pad-ul saw împart aceeași lățime stereo între 250 și 420 Hz',
    ],
    mentorshipNotes: [
      'Îngustează imaginea stereo a basului Reese sub 140 Hz complet în mono, lăsând doar detunarea superioară și arpegiile pe laterale.',
      'Un accent percutant de clopot FM cu reverb lung pe timpul patru al măsurii a patra marchează memorabil tranziția spre drop.',
      'La clipul vertical de 15 secunde, fereastra optimă pornește cu 1.5 secunde înainte de deschiderea completă a filtrului pe acorduri.',
    ],
    hookReasons: [
      'Punctul de strălucire maximă în care arpegiul FM cu ecou ping-pong se deschide peste basul Reese.',
      'Construcția progresivă a acordurilor polifonice dinaintea drop-ului luminos.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Proiecții geometrice pe fațada scenei într-o noapte senină de august',
      'Montaj rapid din vacanță pe un arpegiu care ridică instant starea',
      'Luminile podului văzute din mers pe drumul de întoarcere spre casă',
    ],
    lifeMoments: [
      'Fasciculele colorate deschise deasupra publicului exact pe schimbarea de acord',
      'Șosea liberă sub cerul senin de vară, cu bordul luminat discret',
    ],
    tokensIn: 4650,
    tokensOut: 560,
    estimatedCostUsd: 0.00183,
    latencyMs: 740,
    targetListens: 9,
    targetVotes: 7,
  },
  {
    slug: '13-ceata-violet-altele',
    stageName: 'Orizont Difuz',
    bio: 'Proiect instrumental ambient-downtempo orientat spre texturi dub cinematice, filtre joase și sub-bas lent.',
    isSigned: false,
    title: 'Ceață Violet',
    sourceKind: 'talent_program',
    moderation: 'pending',
    secondaryGenre: 'electronic_experimental',
    moods: ['relaxat', 'melancolic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'low',
    contentFlags: ['low_audio_quality'],
    distinctive:
      'Textură instrumentală downtempo dub cu sub-bas adânc și acorduri puternic filtrate, însă spectrul închis peste 7 kHz scade certitudinea clasificării automate.',
    strengths: [
      'Atmosferă introspectivă coerentă, potrivită pentru sincronizare video ambientală sau generic de documentar',
      'Pulsație gravă rotundă în banda 45-110 Hz care rămâne stabilă și caldă pe căști circumaurale',
    ],
    gaps: [
      'Atenuarea severă a frecvențelor înalte și textura lo-fi dau impresia unui export nefinisat, necesitând validare umană din partea echipei de selecție',
      'Evoluția lentă a aranjamentului amână conturarea motivului melodic principal după secunda a opta',
    ],
    mentorshipNotes: [
      'Deschide filtrul trece-jos pe acordurile dub cu încă 1.8 kHz în secțiunea mediană, astfel încât mixajul să nu pară înfundat pe telefon.',
      'Introdu motivul de clopot sintetic încă din măsura a doua; o piesă ambientală câștigă retenție când oferă un reper melodic timpuriu.',
      'La masterizare păstrează un nivel integrat în jur de -14 LUFS cu vârf real la -1 dBTP, protejând micro-dinamica cozilor de ecou.',
    ],
    hookReasons: [
      'Intrarea acordurilor dub pe contratimp peste linia caldă și adâncă de sub-bas.',
      'Atmosfera aerisită de început, în care ecoul stereo lung pregătește pulsul downtempo.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Aburul primei cafele pe balcon, înainte să înceapă traficul pe bulevard',
      ' Textură ambientală de fundal pentru schițe, citit și gânduri așezate'.trim(),
      'Lumina lăptoasă a dimineții peste acoperișurile ude',
    ],
    lifeMoments: [
      'Strada încă pustie privită de la fereastră cu ceașca fierbinte în mână',
      'Respirație adâncă pe bancă în parc după o săptămână încărcată',
    ],
    tokensIn: 4510,
    tokensOut: 570,
    estimatedCostUsd: 0.00178,
    latencyMs: 1380,
    targetListens: 0,
    targetVotes: 0,
  },
  {
    slug: '14-catifea-tarzie-rnb-trap',
    stageName: 'Mina Velur',
    bio: 'Producătoare de instrumentaluri R&B / Trap nocturne, axate pe armonii bogate de pian electric și glissando-uri adânci de sub-bas.',
    isSigned: true,
    title: 'Catifea Târzie',
    sourceKind: 'pre_release',
    moderation: 'approved',
    secondaryGenre: 'rnb_soul',
    moods: ['melancolic', 'intunecat'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Instrumental R&B-trap catifelat, construit pe alunecări expresive de sub-bas până la 41 Hz, acorduri extinse de pian electric și lead cristalin.',
    strengths: [
      'Îmbinare fluidă între căldura armonică R&B și greutatea ritmică modernă a percuției trap',
      'Motivul melodic sintetic din registrul superior lasă spațiu clar în centru și se reține ușor',
      ' Control curat al sub-basului pe notele joase, cu răspuns vizibil și muzical pe analizorul 20-250 Hz'.trim(),
    ],
    gaps: [
      'Tranziția dintre intro și secțiunea principală suprapune coada lungă a pad-ului peste prima alunecare de sub-bas',
    ],
    mentorshipNotes: [
      'Scurtează cu 80 ms eliberarea pe a treia notă lungă de sub-bas, astfel încât schimbarea de acord să rămână perfect articulată.',
      'Aplică o atenuare M/S de -2 dB la 300 Hz doar pe componenta Mid a pad-ului; spațiul central rămâne aerisit și pregătit și pentru un eventual topliner.',
      'Fereastra de 15 secunde decupată de la secunda 3.0 surprinde atât intrarea motivului melodic, cât și deschiderea armonică luminoasă.',
    ],
    hookReasons: [
      'Coborârea expresivă a sub-basului cu portamento sub acordurile extinse de pian electric și tema FM.',
      'Deschiderea intimă de pian electric filtrat care conduce natural în pulsul complet al secțiunii principale.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Lumina caldă a veiozei din studio după ce s-a închis ultimul canal din consolă',
      'Instrumentalul pe care îl asculți de două ori înainte să cobori din mașină',
      'Vineri seara pe canapea, cu luminile stinse și sub-basul dat încet dar adânc',
    ],
    lifeMoments: [
      'Drumul spre casă după o seară care ți-a schimbat planurile pe tot anul',
      'Pian electric cald și sub-bas adânc într-o cameră luminată doar de ecran',
    ],
    tokensIn: 5180,
    tokensOut: 635,
    estimatedCostUsd: 0.00211,
    latencyMs: 990,
    targetListens: 13,
    targetVotes: 11,
  },
  {
    slug: '15-amurg-magnetic-indie',
    stageName: 'Ecou de Seară',
    bio: 'Proiect synth-indie instrumental cu linii de bas analogic în optimi, pad-uri calde și teme melodice melancolice.',
    isSigned: true,
    title: 'Amurg Magnetic',
    sourceKind: 'pre_release',
    moderation: 'approved',
    secondaryGenre: 'pop',
    moods: ['melancolic', 'energic'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Puls instrumental synth-indie în optimi constante, susținut de acorduri analogice calde și o temă lead nostalgică dar dansabilă.',
    strengths: [
      'Combinație reușită între atmosfera melancolică indie și propulsia ritmică ce prinde rapid la audiția live',
      'Tema de sintetizator lead intrată la secunda 3.5 are contur clar și contrast frumos față de basul ciupit',
    ],
    gaps: [
      'Pad-ul polifonic rămâne la nivel apropiat între intro și secțiunea principală, reducând amplitudinea contrastului dinamic',
    ],
    mentorshipNotes: [
      'Coboară pad-ul de fundal cu 1.5 dB în primele măsuri și lărgește-i imaginea stereo abia la intrarea temei principale de sintetizator.',
      'Un element percutant fin pe șaisprezecimi adăugat în a doua jumătate a secțiunii menține impulsul ritmic până la secunda 15.',
      'O saturație discretă pe armonicele basului între 500 și 750 Hz face pulsul de optimi perfect inteligibil și pe difuzorul telefonului.',
    ],
    hookReasons: [
      'Intrarea temei de sintetizator lead peste basul analogic pulsatoriu în optimi.',
      'Trecerea gradată din acordurile filtrate de intro către secțiunea instrumentală completă.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Lumina chihlimbarie de pe deal, cu prietenii așezați pe iarbă lângă boxe',
      'Melancolie instrumentală cu ritm pe care poți merge kilometri întregi prin oraș',
      'Bicicleta sprijinită de balustradă pe malul râului la asfințit',
    ],
    lifeMoments: [
      'Ultimele minute de lumină caldă înaintea setului de seară',
      'Cerul portocaliu-violet oglindit în parbriz pe drumul de coastă',
    ],
    tokensIn: 4990,
    tokensOut: 620,
    estimatedCostUsd: 0.00202,
    latencyMs: 905,
    targetListens: 10,
    targetVotes: 8,
  },
  {
    slug: '16-frecventa-dnb',
    stageName: 'Puls Rapid',
    bio: 'Producător de Drum & Bass melodic instrumental, axat pe bas Reese modulat, arpegii luminoase și breakbeat precis.',
    isSigned: false,
    title: 'Frecvență Liberă',
    sourceKind: 'talent_program',
    moderation: 'approved',
    secondaryGenre: 'electronic_experimental',
    moods: ['energic', 'festiv'],
    language: 'instrumental',
    vocal: 'instrumental',
    confidence: 'high',
    contentFlags: [],
    distinctive:
      'Drum & Bass instrumental de închidere de set, cu breakbeat two-step tăios, bas Reese bogat în 45-180 Hz și arpegiu luminos în registrul superior.',
    strengths: [
      'Propulsie ritmică imediată și articulare foarte curată a tranzienților de tobă la tempo ridicat',
      'Sub-bas fazat coerent care pune în mișcare precisă vizualizatorul de frecvențe joase',
    ],
    gaps: [
      'Coada lungă de delay a arpegiului sintetic se întinde ușor peste atacul rapid al premierului în finalul măsurii a patra',
    ],
    mentorshipNotes: [
      'O măsură scurtă doar pe pad atmosferic filtrat trece-sus înaintea declanșării breakbeat-ului amplifică impactul fizic al drop-ului.',
      'Păstrează tranzientul premierului ferm la 210 Hz pe corp și 5 kHz pe atac: trece fără efort prin densitatea basului Reese.',
      'Controlează coada de delay a arpegiului cu un sidechain discret din premier, astfel încât subdiviziunile rapide de tobe să rămână uscate.',
    ],
    hookReasons: [
      'Declanșarea breakbeat-ului two-step rapid peste linia completă de bas Reese și arpegiul luminos.',
      'Scurta suspendare atmosferică pe pad-ul filtrat urmată de explozia ritmică a drop-ului.',
    ],
    transcriptExcerpt: null,
    captions: [
      'Ultimul kilometru de alergare în parc, cu pasul sincronizat pe breakbeat',
      'Piesa instrumentală de final de set la care nimeni din cort nu mai stă pe loc',
      'Adrenalină curată pe coborârea cu bicicleta la prima oră',
    ],
    lifeMoments: [
      'Explozia de ritm din căști care îți dă energie pe ultima sută de metri',
      'Cortul de festival luminat din spate în timp ce tot publicul sare pe breakbeat',
    ],
    tokensIn: 4760,
    tokensOut: 585,
    estimatedCostUsd: 0.00189,
    latencyMs: 810,
    targetListens: 3,
    targetVotes: 3,
  },
];

function deterministicFloat(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

export interface RunSeedSummary {
  artists: number;
  tracks: number;
  approvedTracks: number;
  pendingTracks: number;
  totalListens: number;
  totalQualified: number;
  totalVotes: number;
  ticketsInserted: number;
  historicalBreakPolls: number;
  historicalBreakVotes: number;
}

export async function runSeed(): Promise<RunSeedSummary> {
  const missingAudio = SEED_AUDIO_FILES.some(
    (f) => !existsSync(join(DEFAULT_SEED_AUDIO_DIR, f.fileName)),
  );
  if (missingAudio) {
    console.log('[seed] Generating 16 synthetic copyright-free WAV tracks...');
    await generateAllSeedAudio(DEFAULT_SEED_AUDIO_DIR);
  }

  const storage = getStorage();

  // Prepare audio buffers & upload to configured storage driver before transaction
  const preparedTracks = await Promise.all(
    SEED_TRACKS.map(async (spec, index) => {
      const audioMeta = SEED_AUDIO_FILES.find((f) => f.slug === spec.slug);
      if (!audioMeta) {
        throw new Error(`Missing audio manifest entry for slug: ${spec.slug}`);
      }
      const filePath = join(DEFAULT_SEED_AUDIO_DIR, audioMeta.fileName);
      const buffer = readFileSync(filePath);
      const sha256 = sha256Hex(buffer);
      const storageKey = `tracks/seed/${audioMeta.fileName}`;
      await storage.putObjectBuffer(storageKey, buffer, 'audio/wav');

      const analysisOutput: AnalysisOutput = AnalysisOutputSchema.parse({
        genre: audioMeta.genre,
        secondary_genre: spec.secondaryGenre,
        moods: spec.moods,
        language: spec.language,
        vocal: spec.vocal,
        confidence: spec.confidence,
        distinctive: spec.distinctive,
        strengths: spec.strengths,
        gaps: spec.gaps,
        mentorship_notes: spec.mentorshipNotes,
        content_flags: spec.contentFlags,
        transcript_excerpt: spec.transcriptExcerpt,
        candidate_hooks: [
          {
            start_s: audioMeta.hookStartS,
            end_s: audioMeta.hookEndS,
            reason: spec.hookReasons[0].trim(),
            life_moment_caption: spec.lifeMoments[0],
          },
          {
            start_s: Math.max(0, audioMeta.hookStartS - 2),
            end_s: Math.min(20, audioMeta.hookStartS + 13),
            reason: spec.hookReasons[1].trim(),
            life_moment_caption: spec.lifeMoments[1],
          },
        ],
        ugc_captions: spec.captions,
      });

      return {
        index,
        spec,
        audioMeta,
        storageKey,
        sizeBytes: buffer.length,
        sha256,
        analysisOutput,
      };
    }),
  );

  const seedBreakVoterHashes = Array.from({ length: SEED_BREAK_VOTER_COUNT }, (_, idx) =>
    saltedHash(`seed-break-ticket-voter-${String(idx + 1).padStart(3, '0')}`),
  );

  const summary = await withTransaction<RunSeedSummary>(async (client) => {
    // Check whether migration 0002_break_polls.sql is present in target database
    const breakTableRes = await client.query<{ reg: string | null }>(
      `SELECT to_regclass('public.break_polls')::text AS reg`,
    );
    const hasBreakPollsTable = Boolean(breakTableRes.rows[0]?.reg);

    // 1. Idempotent cleanup of previous seed-only rows (preserves real live_room/ticket rows & real DJ polls)
    if (hasBreakPollsTable) {
      await client.query(`DELETE FROM break_polls WHERE created_by = 'seed-dj'`);
    }
    await client.query(
      `DELETE FROM voters WHERE kind = 'ticket' AND code_hash = ANY($1::text[])`,
      [seedBreakVoterHashes],
    );
    await client.query(`DELETE FROM votes WHERE data_origin = 'seed'`);
    await client.query(`DELETE FROM listens WHERE data_origin = 'seed'`);
    await client.query(`DELETE FROM voters WHERE kind = 'seed'`);
    await client.query(`DELETE FROM artists WHERE is_seed = true`);

    // Also remove stale seed analyses matching these exact hashes so re-seed stays clean
    const seedHashes = preparedTracks.map((t) => t.sha256);
    await client.query(`DELETE FROM analyses WHERE sha256 = ANY($1::text[])`, [seedHashes]);

    // 2. Insert 16 fictional artists, 16 tracks, and 16 honest instrumental analyses
    const insertedTracks: Array<{
      id: string;
      slug: string;
      spec: SeedTrackSpec;
    }> = [];

    for (const item of preparedTracks) {
      const artistRes = await client.query<{ id: string }>(
        `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
         VALUES ($1, $2, $3, true, true)
         RETURNING id`,
        [item.spec.stageName, item.spec.bio, item.spec.isSigned],
      );
      const artistId = artistRes.rows[0]?.id;
      if (!artistId) throw new Error(`Failed to insert seed artist ${item.spec.stageName}`);

      const trackRes = await client.query<{ id: string }>(
        `INSERT INTO tracks (
           artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
           duration_s, hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed
         )
         VALUES ($1, $2, $3, $4, $5, 'audio/wav', $6, $7, $8, $9, 'ready', $10, true, true)
         RETURNING id`,
        [
          artistId,
          item.spec.sourceKind,
          item.spec.title,
          item.storageKey,
          item.sha256,
          item.sizeBytes,
          item.audioMeta.durationSec,
          item.audioMeta.hookStartS,
          item.audioMeta.hookEndS,
          item.spec.moderation,
        ],
      );
      const trackId = trackRes.rows[0]?.id;
      if (!trackId) throw new Error(`Failed to insert seed track ${item.spec.title}`);

      const a = item.analysisOutput;
      await client.query(
        `INSERT INTO analyses (
           sha256, provider, model, genre, secondary_genre, manual_genre_override,
           moods, language, vocal, confidence, distinctive, strengths, gaps,
           mentorship_notes, content_flags, transcript_excerpt, candidate_hooks, ugc_captions,
           tokens_in, tokens_out, estimated_cost_usd, latency_ms
         )
         VALUES (
           $1, 'mock', 'seed-deterministic-v2-instrumental', $2, $3, NULL,
           $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb,
           $11::jsonb, $12::jsonb, $13, $14::jsonb, $15::jsonb,
           $16, $17, $18, $19
         )
         ON CONFLICT (sha256) DO NOTHING`,
        [
          item.sha256,
          a.genre,
          a.secondary_genre,
          JSON.stringify(a.moods),
          a.language,
          a.vocal,
          a.confidence,
          a.distinctive,
          JSON.stringify(a.strengths),
          JSON.stringify(a.gaps),
          JSON.stringify(a.mentorship_notes),
          JSON.stringify(a.content_flags),
          a.transcript_excerpt,
          JSON.stringify(a.candidate_hooks),
          JSON.stringify(a.ugc_captions),
          item.spec.tokensIn,
          item.spec.tokensOut,
          item.spec.estimatedCostUsd,
          item.spec.latencyMs,
        ],
      );

      insertedTracks.push({ id: trackId, slug: item.spec.slug, spec: item.spec });
    }

    // 3. Insert 24 seeded blind-feed voters (kind = 'seed')
    const voterIds: string[] = [];
    for (let i = 1; i <= 24; i++) {
      const codeHash = saltedHash(`seed-voter-${String(i).padStart(3, '0')}`);
      const voterRes = await client.query<{ id: string }>(
        `INSERT INTO voters (code_hash, kind) VALUES ($1, 'seed') RETURNING id`,
        [codeHash],
      );
      const vid = voterRes.rows[0]?.id;
      if (vid) voterIds.push(vid);
    }

    // 4. Insert 120 realistic seeded listens + votes (respecting qualified_at trigger)
    let totalListens = 0;
    let totalQualified = 0;
    let totalVotes = 0;

    for (let tIdx = 0; tIdx < insertedTracks.length; tIdx++) {
      const tr = insertedTracks[tIdx];
      if (!tr) continue;
      const { targetListens, targetVotes } = tr.spec;
      if (targetListens <= 0) continue;

      const earlyDrops = Math.max(
        0,
        Math.min(targetListens - targetVotes, Math.floor(targetListens * 0.25)),
      );
      const qualifiedCount = targetListens - earlyDrops;

      for (let j = 0; j < targetListens; j++) {
        const voterId = voterIds[(tIdx * 3 + j) % voterIds.length];
        if (!voterId) continue;

        const isQualified = j < qualifiedCount;
        const willVote = j < targetVotes;
        const r = deterministicFloat((tIdx + 1) * 100 + j + 1);

        let droppedAtS: number;
        let completed = false;
        if (!isQualified) {
          droppedAtS = Number((3 + r * 6).toFixed(1));
        } else if (willVote) {
          droppedAtS = 15;
          completed = true;
        } else {
          droppedAtS = Number((10.5 + r * 4.3).toFixed(1));
          completed = droppedAtS >= 14.5;
        }

        const minutesAgo = 180 - ((tIdx * 7 + j * 5) % 160);
        const startedAt = new Date(Date.now() - minutesAgo * 60_000);
        const qualifiedAt = isQualified ? new Date(startedAt.getTime() + 11_000) : null;

        await client.query(
          `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
           VALUES ($1, $2, 'seed', $3, $4, $5, $6)
           ON CONFLICT (voter_id, track_id) DO NOTHING`,
          [
            voterId,
            tr.id,
            startedAt.toISOString(),
            qualifiedAt?.toISOString() ?? null,
            droppedAtS,
            completed,
          ],
        );
        totalListens++;
        if (isQualified) totalQualified++;

        if (willVote && isQualified) {
          await client.query(
            `INSERT INTO votes (voter_id, track_id, data_origin, created_at)
             VALUES ($1, $2, 'seed', $3)
             ON CONFLICT (voter_id, track_id) DO NOTHING`,
            [voterId, tr.id, new Date(startedAt.getTime() + 13_000).toISOString()],
          );
          totalVotes++;
        }
      }
    }

    // 5. Insert salted SHA-256 hashed ticket codes:
    //    ENCORE-2026-0001..0050 (primary Encore brand) + HACKSTAGE-2026-0001..0050 (legacy compatibility)
    let ticketsInserted = 0;
    for (const prefix of ['ENCORE-2026', 'HACKSTAGE-2026'] as const) {
      for (let i = 1; i <= 50; i++) {
        const rawCode = `${prefix}-${String(i).padStart(4, '0')}`;
        const codeHash = hashTicketCode(rawCode);
        const res = await client.query(
          `INSERT INTO ticket_codes (code_hash, is_active)
           VALUES ($1, true)
           ON CONFLICT (code_hash) DO NOTHING`,
          [codeHash],
        );
        ticketsInserted += res.rowCount ?? 0;
      }
    }

    // 6. Seed 1 realistic closed historical Break Takeover poll on 'Scena Principala'
    //    Complies 100% with `fn_break_votes_require_ticket_and_active_poll` trigger without bypassing SQL invariants:
    //    inserts as 'active' with ends_at in the future, casts 22 verified ticket votes across 4 approved seed options
    //    (with unsigned Wildcard track 16-frecventa-dnb winning), then closes the poll with realistic -25m/-24m timestamps.
    let historicalBreakPolls = 0;
    let historicalBreakVotes = 0;

    if (hasBreakPollsTable) {
      const activeStagesRes = await client.query<{ stage_name: BreakStageName }>(
        `SELECT stage_name FROM break_polls WHERE status = 'active'`,
      );
      const busyStages = new Set(activeStagesRes.rows.map((r) => r.stage_name));
      const targetStage: BreakStageName = 'Scena Principala';
      const stagingStage: BreakStageName | undefined = !busyStages.has(targetStage)
        ? targetStage
        : BREAK_STAGE_NAMES.find((s) => !busyStages.has(s));

      const trackBySlug = new Map(insertedTracks.map((t) => [t.slug, t]));
      const opt1 = trackBySlug.get('07-rasarit-la-mal-house');
      const opt2 = trackBySlug.get('12-prisma-solara-electronic');
      const opt3 = trackBySlug.get('05-neon-de-vara-pop');
      const opt4Wildcard = trackBySlug.get('16-frecventa-dnb');

      if (stagingStage && opt1 && opt2 && opt3 && opt4Wildcard) {
        const breakVoterIds: string[] = [];
        for (const hash of seedBreakVoterHashes) {
          const vRes = await client.query<{ id: string }>(
            `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket') RETURNING id`,
            [hash],
          );
          if (vRes.rows[0]?.id) breakVoterIds.push(vRes.rows[0].id);
        }

        const pollRes = await client.query<{ id: string }>(
          `INSERT INTO break_polls (
             stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
             ai_generated_rationale, ai_provider, status, duration_s,
             starts_at, ends_at, created_by
           )
           VALUES (
             $1,
             'Ce piesă instrumentală deschide pauza de schimbare pe Scena Principală?',
             'House · Energie 4/5',
             'Drum & Bass · Energie 5/5',
             $2,
             true,
             'mock',
             'active',
             60,
             now() - interval '25 minutes',
             now() + interval '5 minutes',
             'seed-dj'
           )
           RETURNING id`,
          [stagingStage, 'Break oferit de Scena Sonora Partner'],
        );
        const pollId = pollRes.rows[0]?.id;
        if (!pollId) throw new Error('Failed to insert seeded Break Takeover poll');

        const optionSpecs: ReadonlyArray<{
          slotOrder: 1 | 2 | 3 | 4;
          trackId: string;
          isWildcard: boolean;
          note: string;
          voteCount: number;
        }> = [
          {
            slotOrder: 1,
            trackId: opt1.id,
            isWildcard: false,
            note: 'Păstrează pulsul house estival al setului precedent și pregătește urcarea de energie.',
            voteCount: 5,
          },
          {
            slotOrder: 2,
            trackId: opt2.id,
            isWildcard: false,
            note: 'Arpegiu FM luminos peste bas Reese care face puntea între groove-ul 4/4 și electronica rapidă.',
            voteCount: 4,
          },
          {
            slotOrder: 3,
            trackId: opt3.id,
            isWildcard: false,
            note: 'Acorduri polifonice largi și bas pe octave potrivite pentru tranziția luminoasă dintre acte.',
            voteCount: 3,
          },
          {
            slotOrder: 4,
            trackId: opt4Wildcard.id,
            isWildcard: true,
            note: 'Wildcard nesemnat cu breakbeat precis și bas Reese masiv care ridică instantaneu platoul.',
            voteCount: 10,
          },
        ];

        let voterCursor = 0;
        for (const opt of optionSpecs) {
          const optRes = await client.query<{ id: string }>(
            `INSERT INTO break_poll_options (
               poll_id, track_id, slot_order, is_wildcard, ai_transition_note
             )
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id`,
            [pollId, opt.trackId, opt.slotOrder, opt.isWildcard, opt.note],
          );
          const optionId = optRes.rows[0]?.id;
          if (!optionId) throw new Error(`Failed to insert break poll option ${opt.slotOrder}`);

          for (let v = 0; v < opt.voteCount; v++) {
            const bVoterId = breakVoterIds[voterCursor];
            voterCursor++;
            if (!bVoterId) continue;
            const voteAt = new Date(Date.now() - 24 * 60_000 - (50 - voterCursor * 2) * 1000);
            await client.query(
              `INSERT INTO break_poll_votes (poll_id, option_id, voter_id, created_at)
               VALUES ($1, $2, $3, $4)`,
              [pollId, optionId, bVoterId, voteAt.toISOString()],
            );
            historicalBreakVotes++;
          }
        }

        await client.query(
          `UPDATE break_polls
              SET stage_name = $2,
                  status = 'closed',
                  starts_at = now() - interval '25 minutes',
                  ends_at = now() - interval '24 minutes',
                  closed_at = now() - interval '24 minutes',
                  winner_track_id = $3
            WHERE id = $1`,
          [pollId, targetStage, opt4Wildcard.id],
        );
        historicalBreakPolls = 1;
      }
    }

    // 6b. Encore: upcoming concerts (fan Line-up)
    await seedEncoreShows(client);

    // 7. Append audit_log event
    await appendAuditLog(
      {
        actor: 'system:seed',
        action: 'seed_populated',
        targetType: 'system',
        targetId: 'hackstage-2026',
        details: {
          artists: insertedTracks.length,
          tracks: insertedTracks.length,
          instrumentalOnly: true,
          listens: totalListens,
          qualifiedListens: totalQualified,
          votes: totalVotes,
          ticketCodesTotal: 100,
          ticketCodesNewlyInserted: ticketsInserted,
          historicalBreakPolls,
          historicalBreakVotes,
        },
      },
      client,
    );

    return {
      artists: insertedTracks.length,
      tracks: insertedTracks.length,
      approvedTracks: insertedTracks.filter((t) => t.spec.moderation === 'approved').length,
      pendingTracks: insertedTracks.filter((t) => t.spec.moderation === 'pending').length,
      totalListens,
      totalQualified,
      totalVotes,
      ticketsInserted,
      historicalBreakPolls,
      historicalBreakVotes,
    };
  });

  console.log('[seed] Completed cleanly:', JSON.stringify(summary, null, 2));
  console.log(
    '[seed] Sample demo ticket codes (hashed in DB): ENCORE-2026-0001 .. ENCORE-2026-0050 (plus HACKSTAGE-2026-0001 .. 0050)',
  );
  return summary;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runSeed()
    .catch((err) => {
      console.error('[seed] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool();
    });
}
