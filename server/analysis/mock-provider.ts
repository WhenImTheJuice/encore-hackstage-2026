/**
 * Deterministic mock AI audio analysis provider keyed on SHA-256 and simple audio buffer energy.
 *
 * Produces rich, valid AnalysisOutput JSON in Romanian with:
 * - Zero real artist or brand names (art. 9.1).
 * - Zero BPM or musical key.
 * - Zero personal data (art. 9.5).
 * - Exactly 3 concrete studio mentorship notes, 2-3 valid 15s hooks inside durationS,
 *   and exactly 3 short UGC captions (<= 120 chars).
 */
import type { AnalysisOutput, CandidateHook } from '@/shared/contracts';
import {
  GENRES,
  LANGUAGES,
  MOODS,
  PLATFORM_LIMITS,
  VOCAL_TYPES,
  type ConfidenceLevel,
  type ContentFlag,
  type Genre,
  type Language,
  type Mood,
} from '@/shared/taxonomy';
import { estimateGeminiFlashCostUsd } from './gemini-provider';
import type {
  AudioAnalysisInput,
  AudioAnalysisProvider,
  AudioAnalysisResult,
} from './provider';

interface BufferEnergyProfile {
  overallRms: number;
  windowEnergies: number[];
  peakWindowIndex: number;
  secondaryPeakWindowIndex: number;
  tertiaryPeakWindowIndex: number;
}

const ENERGY_WINDOWS = 12;

function parseShaBytes(sha256: string): Uint8Array {
  const clean = sha256.toLowerCase().replace(/[^a-f0-9]/g, '');
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    const hexPair = clean.slice(i * 2, i * 2 + 2);
    bytes[i] = hexPair.length === 2 ? Number.parseInt(hexPair, 16) : (i * 37 + 19) & 0xff;
  }
  return bytes;
}

function pickFrom<T>(items: readonly T[], seed: number): T {
  const idx = Math.abs(seed) % items.length;
  return items[idx]!;
}

/**
 * Simple deterministic RMS/energy scan over WAV PCM samples (or generic audio bytes).
 */
export function analyzeAudioBufferEnergy(audioBuffer: Buffer): BufferEnergyProfile {
  const windowEnergies = new Array<number>(ENERGY_WINDOWS).fill(0.35);

  if (audioBuffer.length === 0) {
    return {
      overallRms: 0.25,
      windowEnergies,
      peakWindowIndex: 3,
      secondaryPeakWindowIndex: 7,
      tertiaryPeakWindowIndex: 1,
    };
  }

  const isWav =
    audioBuffer.length >= 44 &&
    audioBuffer.toString('ascii', 0, 4) === 'RIFF' &&
    audioBuffer.toString('ascii', 8, 12) === 'WAVE';

  let dataStart = 0;
  let dataEnd = audioBuffer.length;
  let bitsPerSample = 16;

  if (isWav) {
    let offset = 12;
    let foundData = false;
    while (offset + 8 <= audioBuffer.length) {
      const chunkId = audioBuffer.toString('ascii', offset, offset + 4);
      const chunkSize = audioBuffer.readUInt32LE(offset + 4);
      const chunkPayload = offset + 8;

      if (chunkId === 'fmt ' && chunkPayload + 16 <= audioBuffer.length) {
        bitsPerSample = audioBuffer.readUInt16LE(chunkPayload + 14);
      } else if (chunkId === 'data') {
        dataStart = chunkPayload;
        dataEnd = Math.min(audioBuffer.length, chunkPayload + chunkSize);
        foundData = true;
        break;
      }

      const paddedSize = chunkSize + (chunkSize % 2);
      offset = chunkPayload + paddedSize;
    }

    if (!foundData) {
      dataStart = 44;
      dataEnd = audioBuffer.length;
    }
  }

  const payloadLength = Math.max(1, dataEnd - dataStart);
  const windowSize = Math.max(1, Math.floor(payloadLength / ENERGY_WINDOWS));
  let totalSumSq = 0;
  let totalCount = 0;

  for (let w = 0; w < ENERGY_WINDOWS; w += 1) {
    const start = dataStart + w * windowSize;
    const end = w === ENERGY_WINDOWS - 1 ? dataEnd : Math.min(dataEnd, start + windowSize);
    if (start >= end) {
      windowEnergies[w] = 0;
      continue;
    }

    let sumSq = 0;
    let count = 0;

    if (isWav && bitsPerSample === 16) {
      const stride = Math.max(2, Math.floor((end - start) / 400) * 2);
      for (let pos = start; pos + 1 < end; pos += stride) {
        const sample = audioBuffer.readInt16LE(pos) / 32768;
        sumSq += sample * sample;
        count += 1;
      }
    } else {
      const stride = Math.max(1, Math.floor((end - start) / 400));
      for (let pos = start; pos < end; pos += stride) {
        const centered = (audioBuffer[pos]! - 128) / 128;
        sumSq += centered * centered;
        count += 1;
      }
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    windowEnergies[w] = Math.min(1, Number(rms.toFixed(4)));
    totalSumSq += sumSq;
    totalCount += count;
  }

  const overallRms = totalCount > 0 ? Math.min(1, Math.sqrt(totalSumSq / totalCount)) : 0.25;

  const rankedIndices = windowEnergies
    .map((energy, index) => ({ energy, index }))
    .sort((a, b) => b.energy - a.energy || a.index - b.index)
    .map((entry) => entry.index);

  return {
    overallRms: Number(overallRms.toFixed(4)),
    windowEnergies,
    peakWindowIndex: rankedIndices[0] ?? 3,
    secondaryPeakWindowIndex: rankedIndices[1] ?? 7,
    tertiaryPeakWindowIndex: rankedIndices[2] ?? 1,
  };
}

const GENRE_DISTINCTIVE_TEMPLATES: Readonly<Record<Genre, readonly string[]>> = {
  trap: [
    'Sub-bas 808 precis, hi-hat-uri cu sincopă aerisită și livrare vocală cu atac tăios în zona refrenului.',
    'Textură modernă de trap urban cu tranziții curate între strofele joase și explozia melodică a hook-ului.',
  ],
  drill: [
    'Bas glisat cu presiune constantă, percuție sincopată și frazare ritmică tensionată pe registrul mediu.',
    'Atmosferă nocturnă de drill cu accente percusive tăioase și o linie de bas care ancorează întregul aranjament.',
  ],
  hip_hop: [
    'Groove clasic bine articulat, dicție clară și spațiere dinamică între tobe și linia melodică principală.',
    'Construcție narativă solidă cu cadență sigură și balans cald între percuția organică și stratul armonic.',
  ],
  pop: [
    'Refren imediat memorabil cu melodie luminoasă, aranjament curat și progresie dinamică ușor de reținut.',
    'Structură radio-friendly cu tranziții fluide, armonii stratificate și o linie vocală foarte prezentă în față.',
  ],
  indie_alternativ: [
    'Chitare texturate cu reverb atmosferic și expresivitate vocală intimă care creează un spațiu sonor autentic.',
    'Identitate alternativă distinctă, cu contraste organice între pasajele reținute și refrenul amplu.',
  ],
  rnb_soul: [
    'Timbru vocal catifelat, inflexiuni expresive și acorduri calde cu spațiu generos în registrul mediu-jos.',
    'Sensibilitate R&B modernă cu armonii bogate, groove elastic și un refren care curge natural.',
  ],
  house: [
    'Puls constant orientat spre ring, progresie de sintetizatoare luminoasă și build-up eficient spre drop.',
    'Aranjament house aerisit cu percuție precisă, groove hipnotic și tranziții curate pentru seturi live.',
  ],
  techno: [
    'Design sonor industrial-minimalist cu impuls hipnotic, texturi sintetice evolutive și presiune controlată.',
    'Construcție techno coerentă, cu stratificare treptată a percuției și tensiune susținută în drop.',
  ],
  drum_and_bass: [
    'Break-uri rapide și curate susținute de o linie de sub-bas profundă și pad-uri atmosferice largi.',
    'Energie cinetică ridicată, cu percuție agilă și contrast clar între secțiunea introductivă și drop.',
  ],
  manele_trap: [
    'Fuziune ritmică între ornamentație orientală și percuție trap contemporană, cu refren instant recognoscibil.',
    'Linie melodică bogată în inflexiuni estice peste un pat ritmic modern de 808 cu impact direct de scenă.',
  ],
  etno_fusion: [
    'Îmbinare inspirată între motive folclorice organice și producție electronică contemporană cu relief dinamic.',
    'Instrumentație cu parfum tradițional reinterpretată printr-un aranjament modern și spațializare clară.',
  ],
  rock_metal: [
    'Riff-uri cu atac agresiv, secție ritmică compactă și refren amplu construit pentru impact live pe scenă mare.',
    'Dinamică chitaristică energică cu percuție percutantă și o prezență vocală care taie bine prin mix.',
  ],
  electronic_experimental: [
    'Sound design curajos cu texturi granulare, aranjament neconvențional și schimbări surprinzătoare de atmosferă.',
    'Estetică electronică exploratorie ce combină sintetizatoare modulare cu contraste de spațialitate bine dozate.',
  ],
  altele: [
    'Abordare hibridă greu de încadrat într-un singur tipar, susținută de un motiv melodic recurent și producție curată.',
    'Aranjament eclectic cu contraste de textură bine controlate și o direcție artistică personală.',
  ],
};

const STRENGTHS_POOL = [
  'Identitate timbrală ușor de recunoscut încă din primele secunde ale fragmentului principal.',
  'Separare clară între elementele ritmice și stratul melodic în secțiunea de vârf.',
  'Construcție eficientă a tensiunii înainte de intrarea refrenului principal.',
  'Frazare sigură și coerență stilistică menținută pe tot parcursul piesei.',
  'Selecție bună de texturi sonore care susțin atmosfera fără să încarce registrul înalt.',
  'Hook-ul principal oferă un punct clar de ancorare pentru ascultare rapidă în feed.',
] as const;

const GAPS_POOL = [
  'Zona de frecvențe joase-medii (200-350 Hz) devine ușor aglomerată în pasajele dense.',
  'Tranziția dintre strofă și refren ar câștiga impact printr-o diferență dinamică mai pronunțată.',
  'Introducerea poate fi condensată cu câteva secunde pentru retenție mai bună la prima ascultare.',
  'Automatizarea efectelor de spațiu pe secțiunile secundare poate fi rafinată pentru claritate.',
  'Atacul tranzienților pe percuția principală își pierde ușor definiția în ultima treime a piesei.',
] as const;

const MENTORSHIP_NOTES_POOL = [
  'Curăță frecvențele de 220-320 Hz de pe pad-uri și sintetizatoare cu un EQ dinamic subtil (-2 dB) pentru a elibera claritatea vocii principale în refren.',
  'Aplică o compresie paralelă ușoară pe magistrala de tobe și scurtează coada de reverb cu 15-20% înainte de intrarea hook-ului pentru un impact mai ferm.',
  'Introdu o automatizare de volum de +1.5 dB pe linia principală din refren și un mic filtru high-pass pe secțiunea de pre-refren ca să creezi un contrast clar de energie.',
  'Controlează sibilanța pe zona 6-8 kHz cu un de-esser blând și lărgește imaginea stereo a backing-urilor doar pe refren pentru o deschidere profesionistă.',
  'Verifică alinierea de fază dintre kick și sub-bas printr-un sidechain scurt (30-45 ms) astfel încât lovitura de joase să rămână curată pe boxe de club și pe telefon.',
  'Compactează primele 4-6 secunde ale introducerii sau adu un motiv melodic teaser din refren încă din start pentru a reduce abandonul în primele 10 secunde.',
] as const;

const LIFE_MOMENT_CAPTIONS_BY_MOOD: Readonly<Record<Mood, readonly string[]>> = {
  energic: [
    'Când semaforul se face verde noaptea și volumul urcă instinctiv la maxim.',
    'Ultimele zece minute înainte să urci pe scenă și adrenalina preia controlul.',
    'Drum spre festival cu geamurile jos și toată gașca pe același ritm.',
  ],
  melancolic: [
    'Ploaie pe parbriz la ora 23:00 și mesajul pe care nu l-ai mai trimis.',
    'Ultimul metrou spre casă, căștile pe urechi și orașul în slow-motion.',
    'Cafeaua de dimineață după o noapte în care ai gândit prea mult.',
  ],
  agresiv: [
    'Intrarea în sală când nu mai asculți nicio scuză și vrei doar rezultat.',
    'Luminile se sting, basul lovește podeaua și tot publicul sare odată.',
    'Momentul în care transformi toată presiunea săptămânii în energie pură.',
  ],
  relaxat: [
    'Apus portocaliu pe acoperiș, vânt cald și zero notificări pe telefon.',
    'Duminică lentă pe balcon cu lumină târzie și mintea complet liniștită.',
    'Plimbare fără destinație prin cartier când orașul își încetinește ritmul.',
  ],
  festiv: [
    'Ora de aur pe scena de vară când toată mulțimea ridică mâinile în aer.',
    'Primele confeti în lumina reflectoarelor și refrenul cântat de mii de voci.',
    'Noaptea de weekend în care nimeni nu se uită la ceas până la răsărit.',
  ],
  intunecat: [
    'Străzi goale sub lumina neoanelor reci la două dimineața.',
    'Ceață pe bulevard, bas adânc în boxe și orașul care nu doarme niciodată.',
    'Atmosferă de club subteran unde doar ritmul dictează direcția.',
  ],
};

const UGC_CAPTIONS_POOL: Readonly<Record<Mood, readonly string[]>> = {
  energic: [
    'Sunetul care îți ridică pulsul din primele 15 secunde.',
    'Pune căștile și lasă refrenul să pornească seara.',
    'Energie de scenă mare dintr-o piesă proaspăt descoperită.',
    'Exact fragmentul pe care îl pui pe repeat înainte să ieși din casă.',
  ],
  melancolic: [
    '15 secunde pentru serile în care orașul pare mai liniștit.',
    'O voce nouă care spune exact ce nu ai reușit să scrii.',
    'Genul de refren pe care îl asculți cu privirea pe geam noaptea.',
    'Melancolie curată, produsă pentru căști la miezul nopții.',
  ],
  agresiv: [
    'Bas care lovește direct și zero compromis pe refren.',
    'Fragmentul care schimbă instant atmosfera în orice cameră.',
    'Presiune maximă și energie brută pentru scena mare.',
    'Ascultă primele 15 secunde și spune dacă merită semnată.',
  ],
  relaxat: [
    'Vibe cald de apus descoperit în feed-ul orb de azi.',
    '15 secunde de respiro între toate luminile orașului.',
    'Sunet aerisit, produs curat și perfect pentru drumul spre casă.',
    'O descoperire liniștită care rămâne în playlist toată săptămâna.',
  ],
  festiv: [
    'Refren construit pentru lumini de festival și seri de vară.',
    'Momentul ăla de golden hour când toată piața cântă la unison.',
    '15 secunde care sună deja a scenă principală.',
    'Dă volumul mai tare și imaginează-ți prima seară de vară.',
  ],
  intunecat: [
    'Atmosferă nocturnă, bas profund și tensiune pură.',
    'Sunet de miez de noapte pentru drumurile prin orașul gol.',
    '15 secunde care te trag instant într-o lume diferită.',
    'Textură densă și refren hipnotic descoperit pe nevăzute.',
  ],
};

const TRANSCRIPT_EXCERPTS: Readonly<Record<Exclude<Language, 'instrumental'>, readonly string[]>> = {
  ro: [
    'Lumini pe asfalt, pași grăbiți spre scenă / Nu mai stăm pe loc, noaptea ne cheamă din nou.',
    'Rămânem treji sub neoane reci / Vocea se aude clar chiar și când orașul tace.',
    'Încă un pas spre răsărit, ritmul ne ține aproape / Tot ce am strâns în tăcere iese acum la lumină.',
  ],
  en: [
    'City lights fading in the rearview glass / Turn the signal up and make this moment last.',
    'Midnight static breaking through the open air / Moving with the rhythm like nobody is there.',
  ],
  ro_en: [
    'Noaptea trece rapid, lights up on the avenue / Încă un refren aprins, same pulse coming through.',
    'Pe bulevard e liniște, heartbeat on the floor / Nu privim în urmă, we are ready for more.',
  ],
  other: [
    'Nuit claire sur la ville, le rythme reste fort / Un écho lumineux jusqu’au lever du jour.',
  ],
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildCandidateHooks(
  durationS: number,
  energy: BufferEnergyProfile,
  primaryMood: Mood,
  bytes: Uint8Array,
): CandidateHook[] {
  const safeDuration = Number.isFinite(durationS) && durationS > 0 ? durationS : 45;
  const hookCount = (bytes[11]! % 2 === 0 ? 3 : 2);
  const captions = LIFE_MOMENT_CAPTIONS_BY_MOOD[primaryMood];

  const reasons = [
    'Vârf clar de energie dinamică și intrare memorabilă a motivului principal.',
    'Secțiune cu contrast bun între groove și linia melodică, potrivită pentru retenție rapidă.',
    'Pasaj expresiv cu tranziție curată spre punctul culminant al piesei.',
  ];

  // Ensure every hook satisfies CandidateHookSchema (5s <= len <= 20s) and fits within durationS when >= 5s.
  if (safeDuration < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS) {
    const fallbackLen = PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS;
    return [0, 1].map((idx) => ({
      start_s: round2(idx * 0.5),
      end_s: round2(idx * 0.5 + fallbackLen),
      reason: reasons[idx]!,
      life_moment_caption: pickFrom(captions, bytes[14 + idx]! + idx),
    }));
  }

  const hookLength = Math.min(PLATFORM_LIMITS.HOOK_DURATION_SECONDS, safeDuration);
  const maxStart = Math.max(0, safeDuration - hookLength);

  const windowToStart = (windowIdx: number): number => {
    const rawStart = (windowIdx / ENERGY_WINDOWS) * safeDuration;
    return round2(Math.min(maxStart, Math.max(0, rawStart)));
  };

  const rawCandidates = [
    windowToStart(energy.peakWindowIndex),
    windowToStart(energy.secondaryPeakWindowIndex),
    windowToStart(energy.tertiaryPeakWindowIndex),
  ];

  const chosenStarts: number[] = [];
  for (const start of rawCandidates) {
    if (chosenStarts.length >= hookCount) break;
    const isTooClose = chosenStarts.some((existing) => Math.abs(existing - start) < 2);
    if (!isTooClose || maxStart < 4) {
      chosenStarts.push(start);
    }
  }

  while (chosenStarts.length < hookCount) {
    const frac = (chosenStarts.length + 1) / (hookCount + 1);
    const candidate = round2(Math.min(maxStart, Math.max(0, maxStart * frac)));
    chosenStarts.push(candidate);
  }

  return chosenStarts.slice(0, hookCount).map((startS, idx) => {
    const endS = round2(Math.min(safeDuration, startS + hookLength));
    const adjustedStart =
      endS - startS < PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS
        ? round2(Math.max(0, endS - PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS))
        : startS;
    return {
      start_s: adjustedStart,
      end_s: Math.max(round2(adjustedStart + PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS), endS),
      reason: reasons[idx % reasons.length]!,
      life_moment_caption: pickFrom(captions, bytes[14 + idx]! + idx),
    };
  });
}

function buildDeterministicOutput(input: AudioAnalysisInput): AnalysisOutput {
  const bytes = parseShaBytes(input.sha256);
  const energy = analyzeAudioBufferEnergy(input.audioBuffer);

  const genre = pickFrom(GENRES, bytes[0]!);
  const hasSecondary = bytes[1]! % 3 !== 0;
  let secondaryGenre: Genre | null = null;
  if (hasSecondary) {
    const candidate = pickFrom(GENRES, bytes[2]! + 1);
    secondaryGenre = candidate === genre ? pickFrom(GENRES, bytes[2]! + 3) : candidate;
  }

  // Energy-aware yet deterministic mood selection
  const highEnergyMoods: readonly Mood[] = ['energic', 'festiv', 'agresiv'];
  const lowEnergyMoods: readonly Mood[] = ['melancolic', 'relaxat', 'intunecat'];
  const primaryPool = energy.overallRms >= 0.22 ? highEnergyMoods : lowEnergyMoods;
  const primaryMood = pickFrom(primaryPool, bytes[3]!);

  const moodSet = new Set<Mood>([primaryMood]);
  const targetMoodCount = 1 + (bytes[4]! % 3); // 1..3
  for (let i = 0; i < MOODS.length && moodSet.size < targetMoodCount; i += 1) {
    moodSet.add(pickFrom(MOODS, bytes[5]! + i * 5));
  }
  const moods = Array.from(moodSet);

  // Language & vocal consistency
  let language = pickFrom(LANGUAGES, bytes[6]!);
  let vocal = pickFrom(VOCAL_TYPES, bytes[7]!);
  if (language === 'instrumental' || vocal === 'instrumental') {
    if (genre === 'techno' || genre === 'electronic_experimental' || bytes[8]! % 5 === 0) {
      language = 'instrumental';
      vocal = 'instrumental';
    } else {
      language = bytes[6]! % 2 === 0 ? 'ro' : 'ro_en';
      vocal = bytes[7]! % 2 === 0 ? 'female' : 'male';
    }
  }

  let confidence: ConfidenceLevel = 'high';
  if (energy.overallRms < 0.015 || bytes[9]! % 11 === 0) {
    confidence = 'low';
  } else if (bytes[9]! % 3 === 0) {
    confidence = 'medium';
  }

  const distinctive = pickFrom(GENRE_DISTINCTIVE_TEMPLATES[genre], bytes[10]!);

  const strengthsCount = 2 + (bytes[12]! % 3); // 2..4
  const strengths: string[] = [];
  for (let i = 0; i < strengthsCount; i += 1) {
    strengths.push(STRENGTHS_POOL[(bytes[13]! + i) % STRENGTHS_POOL.length]!);
  }

  const gapsCount = 1 + (bytes[14]! % 2); // 1..2
  const gaps: string[] = [];
  for (let i = 0; i < gapsCount; i += 1) {
    gaps.push(GAPS_POOL[(bytes[15]! + i) % GAPS_POOL.length]!);
  }

  // Auto-Mentorship Note: EXACTLY 3 concrete studio recommendations
  const mentorshipNotes: string[] = [0, 1, 2].map(
    (offset) => MENTORSHIP_NOTES_POOL[(bytes[16]! + offset * 2) % MENTORSHIP_NOTES_POOL.length]!,
  );

  const contentFlags: ContentFlag[] = [];
  if (energy.overallRms < 0.01 && input.audioBuffer.length > 0) {
    contentFlags.push('low_audio_quality');
  }
  if (bytes[17]! % 19 === 0 && language !== 'instrumental') {
    contentFlags.push('explicit');
  }

  const transcriptExcerpt =
    language === 'instrumental'
      ? null
      : pickFrom(TRANSCRIPT_EXCERPTS[language], bytes[18]!);

  const candidateHooks = buildCandidateHooks(input.durationS, energy, primaryMood, bytes);

  const moodCaptions = UGC_CAPTIONS_POOL[primaryMood];
  const ugcCaptions: string[] = [0, 1, 2].map(
    (offset) => moodCaptions[(bytes[19]! + offset) % moodCaptions.length]!,
  );

  return {
    genre,
    secondary_genre: secondaryGenre,
    moods,
    language,
    vocal,
    confidence,
    distinctive,
    strengths,
    gaps,
    mentorship_notes: mentorshipNotes,
    content_flags: contentFlags,
    transcript_excerpt: transcriptExcerpt,
    candidate_hooks: candidateHooks,
    ugc_captions: ugcCaptions,
  };
}

export class MockAudioAnalysisProvider implements AudioAnalysisProvider {
  readonly name = 'mock' as const;
  readonly model = 'mock-deterministic-v1';

  async analyze(input: AudioAnalysisInput): Promise<AudioAnalysisResult> {
    const bytes = parseShaBytes(input.sha256);
    const output = buildDeterministicOutput(input);

    const safeDuration = Number.isFinite(input.durationS) && input.durationS > 0 ? input.durationS : 45;
    const audioTokensIn = Math.max(128, Math.round(safeDuration * 32));
    const textPromptTokensIn = 420;
    const tokensIn = audioTokensIn + textPromptTokensIn;
    const tokensOut = Math.max(180, Math.round(JSON.stringify(output).length / 4));
    const estimatedCostUsd = estimateGeminiFlashCostUsd({
      tokensIn,
      tokensOut,
      audioTokensIn,
    });
    const latencyMs = 120 + (bytes[20]! % 161); // realistic deterministic 120..280ms

    return {
      rawJson: output,
      tokensIn,
      tokensOut,
      estimatedCostUsd,
      latencyMs,
    };
  }
}
