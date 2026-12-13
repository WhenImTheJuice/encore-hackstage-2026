/**
 * AI Bridge Curator for Break Takeover live polls.
 *
 * Selects 2-12 approved tracks that bridge the outgoing stage vibe to the incoming
 * stage vibe, guaranteeing 1 explicit Wildcard Emergent slot (`isWildcard: true`)
 * from unsigned artists (`isUnsigned === true`) when optionCount >= 3 (0-1 when optionCount === 2),
 * excluding tracks played on the same stage within the last 60 minutes when possible,
 * with concise Romanian transition rationales and mandatory EU AI Act label (`Generat de AI`).
 *
 * Compliance invariants:
 * - Zero PII / zero artist bio ever sent to AI (art. 9.5).
 * - Zero real artist or brand names in generated questions or transition notes (art. 9.1).
 * - Automatic deterministic fallback if Gemini is offline or configured in mock mode.
 */
import { GoogleGenAI, Type, type Schema } from '@google/genai';
import {
  SuggestBreakPollResponseSchema,
  type BreakVibeInput,
  type SuggestBreakPollResponse,
  type SuggestedBreakOption,
} from '@/shared/contracts';
import {
  BREAK_POLL_OPTION_MAX,
  BREAK_POLL_OPTION_MIN,
  BREAK_STAGE_LABELS,
  GENRE_LABELS,
  MOOD_LABELS,
  PLATFORM_LIMITS,
  type BreakStageName,
  type EnergyTemplate,
  type Genre,
  type Mood,
} from '@/shared/taxonomy';
import { DEFAULT_GEMINI_MODEL } from './gemini-provider';
import {
  recordGeminiFallback,
  recordGeminiSuccess,
  resolveAiProviderMode,
} from './provider';

export interface BreakCandidateTrack {
  trackId: string;
  title: string;
  artistName: string;
  genre: Genre;
  moods: readonly Mood[];
  wilsonScore: number;
  isUnsigned: boolean;
  catalogGapMatched: boolean;
  distinctive?: string | null;
  storageKey?: string | null;
  durationS?: number | null;
}

export interface SuggestBreakPollInput {
  stageName: BreakStageName;
  outgoingVibe: BreakVibeInput;
  incomingVibe: BreakVibeInput;
  optionCount?: number;
  mode?: 'single' | 'playlist';
  energyTemplate?: EnergyTemplate | null;
  /** Optional explicit track IDs to exclude (e.g. played on this stage in the last 60 min). */
  excludeTrackIds?: readonly string[];
  /** When true (and excludeTrackIds omitted), query DB for tracks played on stageName in last 60m. */
  excludeRecentlyPlayed?: boolean;
  candidates: readonly BreakCandidateTrack[];
}

export type SuggestBreakPoll = SuggestBreakPollResponse;

const CURATOR_TIMEOUT_MS = 15_000;
const MOCK_CURATOR_MODEL = 'mock-bridge-curator-v1';
const RECENT_STAGE_WINDOW_MINUTES = 60;

const GENRE_CLUSTERS: Readonly<Record<Genre, readonly string[]>> = {
  trap: ['urban', 'bass'],
  drill: ['urban', 'dark', 'bass'],
  hip_hop: ['urban', 'groove'],
  pop: ['melodic', 'radio'],
  indie_alternativ: ['melodic', 'organic'],
  rnb_soul: ['melodic', 'urban', 'groove'],
  house: ['club', 'groove', 'electronic'],
  techno: ['club', 'dark', 'electronic'],
  drum_and_bass: ['club', 'bass', 'electronic'],
  manele_trap: ['urban', 'festive', 'bass'],
  etno_fusion: ['organic', 'festive', 'melodic'],
  rock_metal: ['organic', 'high_energy'],
  electronic_experimental: ['electronic', 'dark'],
  altele: ['melodic', 'organic'],
};

export const MOOD_ENERGY_TARGET: Readonly<Record<Mood, number>> = {
  relaxat: 1.8,
  melancolic: 2.2,
  intunecat: 3.3,
  festiv: 4.2,
  energic: 4.5,
  agresiv: 4.8,
};

const CURATOR_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  required: ['question', 'selections'],
  properties: {
    question: {
      type: Type.STRING,
      description: 'Întrebare scurtă, captivantă în română pentru sondajul live dintre seturi (10-120 caractere).',
    },
    selections: {
      type: Type.ARRAY,
      minItems: String(BREAK_POLL_OPTION_MIN),
      maxItems: String(BREAK_POLL_OPTION_MAX),
      items: {
        type: Type.OBJECT,
        required: ['trackId', 'isWildcard', 'aiTransitionNote'],
        properties: {
          trackId: {
            type: Type.STRING,
            description: 'Exact trackId din lista de candidați furnizată.',
          },
          isWildcard: {
            type: Type.BOOLEAN,
            description:
              'Exact un singur candidat trebuie să aibă isWildcard=true (artist emergent nesemnat) când sunt 3+ opțiuni (0-1 când sunt 2 opțiuni).',
          },
          aiTransitionNote: {
            type: Type.STRING,
            description:
              'Exact o propoziție concisă în română (15-200 caractere) explicând cum leagă piesa vibe-ul anterior de cel următor, fără nume de artiști reali sau branduri.',
          },
        },
      },
    },
  },
};

export function formatVibeLabel(vibe: BreakVibeInput): string {
  return `${GENRE_LABELS[vibe.genre]} · Energie ${vibe.energy}/5`;
}

function genreAffinity(candidateGenre: Genre, targetGenre: Genre): number {
  if (candidateGenre === targetGenre) return 1.0;
  const a = GENRE_CLUSTERS[candidateGenre];
  const b = GENRE_CLUSTERS[targetGenre];
  const overlap = a.filter((tag) => b.includes(tag)).length;
  return overlap > 0 ? Math.min(0.7, overlap * 0.35) : 0.1;
}

export function candidateEnergy(moods: readonly Mood[]): number {
  if (moods.length === 0) return 3;
  const sum = moods.reduce((acc, m) => acc + MOOD_ENERGY_TARGET[m], 0);
  return sum / moods.length;
}

/**
 * Deterministically reorders suggested or queued tracks according to an energy profile
 * derived from `MOOD_ENERGY_TARGET`:
 * - `rise`: low -> high energy
 * - `fall`: high -> low energy
 * - `wave`: builds to a mid-break peak and eases back down
 * - `steady`: closest to median energy first to keep energy swings minimal
 */
export function orderByEnergyTemplate<
  T extends { moods: readonly Mood[]; wilsonScore?: number; trackId?: string },
>(options: readonly T[], template: EnergyTemplate): T[] {
  const n = options.length;
  if (n <= 1) return [...options];

  const indexed = options.map((item, originalIndex) => ({
    item,
    energy: candidateEnergy(item.moods),
    wilson: item.wilsonScore ?? 0,
    trackId: item.trackId ?? '',
    originalIndex,
  }));

  const asc = [...indexed].sort(
    (a, b) =>
      a.energy - b.energy ||
      b.wilson - a.wilson ||
      a.trackId.localeCompare(b.trackId) ||
      a.originalIndex - b.originalIndex,
  );

  if (template === 'rise') {
    return asc.map((e) => e.item);
  }

  if (template === 'fall') {
    return [...indexed]
      .sort(
        (a, b) =>
          b.energy - a.energy ||
          b.wilson - a.wilson ||
          a.trackId.localeCompare(b.trackId) ||
          a.originalIndex - b.originalIndex,
      )
      .map((e) => e.item);
  }

  if (template === 'steady') {
    const mid = Math.floor(n / 2);
    const medianEnergy =
      n % 2 === 1 ? asc[mid]!.energy : (asc[mid - 1]!.energy + asc[mid]!.energy) / 2;
    return [...indexed]
      .sort(
        (a, b) =>
          Math.abs(a.energy - medianEnergy) - Math.abs(b.energy - medianEnergy) ||
          a.energy - b.energy ||
          b.wilson - a.wilson ||
          a.trackId.localeCompare(b.trackId) ||
          a.originalIndex - b.originalIndex,
      )
      .map((e) => e.item);
  }

  // 'wave': assign lowest energies to edges and peak energies to the middle crest.
  const slots = Array.from({ length: n }, (_, idx) => ({
    idx,
    target: Math.sin((Math.PI * (idx + 0.5)) / n),
  })).sort((a, b) => a.target - b.target || a.idx - b.idx);

  const out = new Array<T>(n);
  for (let rank = 0; rank < n; rank += 1) {
    out[slots[rank]!.idx] = asc[rank]!.item;
  }
  return out;
}

/**
 * Fetches trackIds played on `stageName` within the last `windowMinutes` minutes.
 * Returns an empty set gracefully if PostgreSQL is unavailable.
 */
export async function fetchRecentlyPlayedTrackIds(
  stageName: BreakStageName,
  windowMinutes = RECENT_STAGE_WINDOW_MINUTES,
): Promise<Set<string>> {
  try {
    const { query } = await import('@/server/db/client');
    const { rows } = await query<{ track_id: string }>(
      `SELECT DISTINCT q.track_id
         FROM break_queue_items q
         JOIN break_polls p ON p.id = q.poll_id
        WHERE p.stage_name = $1
          AND q.started_at > now() - make_interval(mins => $2::int)`,
      [stageName, Math.max(1, Math.floor(windowMinutes))],
    );
    return new Set(rows.map((r) => r.track_id));
  } catch {
    return new Set();
  }
}

function scoreBridgeFit(
  candidate: BreakCandidateTrack,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
): number {
  const outGenreScore = genreAffinity(candidate.genre, outgoingVibe.genre);
  const inGenreScore = genreAffinity(candidate.genre, incomingVibe.genre);
  const bridgeGenreScore = (outGenreScore + inGenreScore) / 2 + Math.max(outGenreScore, inGenreScore) * 0.35;

  const targetEnergy = (outgoingVibe.energy + incomingVibe.energy) / 2;
  const energyDelta = Math.abs(candidateEnergy(candidate.moods) - targetEnergy);
  const energyScore = Math.max(0, 1 - energyDelta / 4);

  const audienceScore = Math.max(0, Math.min(1, candidate.wilsonScore));
  const gapBonus = candidate.catalogGapMatched ? 0.18 : 0;

  return bridgeGenreScore * 0.45 + energyScore * 0.3 + audienceScore * 0.25 + gapBonus;
}

function scoreWildcardCandidate(
  candidate: BreakCandidateTrack,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
): number {
  const bridge = scoreBridgeFit(candidate, outgoingVibe, incomingVibe);
  const wilson = Math.max(0, Math.min(1, candidate.wilsonScore));
  const gapBoost = candidate.catalogGapMatched ? 0.35 : 0;
  return wilson * 0.55 + gapBoost + bridge * 0.25;
}

function normalizeMoods(moods: readonly Mood[]): Mood[] {
  const unique = Array.from(new Set(moods)).slice(0, 3);
  return unique.length > 0 ? unique : ['energic'];
}

function clampNote(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 220) return cleaned;
  return `${cleaned.slice(0, 217).trimEnd()}...`;
}

function buildDeterministicQuestion(
  stageName: BreakStageName,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
  optionCount = 4,
  mode?: 'single' | 'playlist',
): string {
  const stage = BREAK_STAGE_LABELS[stageName];
  if (mode === 'playlist' || optionCount >= 5) {
    if (incomingVibe.energy > outgoingVibe.energy) {
      return `Ce piese vrei să auzi în pauză pe ${stage} spre ${GENRE_LABELS[incomingVibe.genre]}?`;
    }
    if (incomingVibe.energy < outgoingVibe.energy) {
      return `Ce piese vrei să auzi în pauză pe ${stage} pentru trecerea spre ${GENRE_LABELS[incomingVibe.genre]}?`;
    }
    return `Ce piese vrei să auzi în pauză pe ${stage}?`;
  }
  if (incomingVibe.energy > outgoingVibe.energy) {
    return `Ce aprinde ${stage} înainte de urcarea spre ${GENRE_LABELS[incomingVibe.genre]}?`;
  }
  if (incomingVibe.energy < outgoingVibe.energy) {
    return `Ce atmosferă leagă cel mai bine ${stage} spre setul ${GENRE_LABELS[incomingVibe.genre]}?`;
  }
  return `Ce piesă ține pulsul pe ${stage} până la următorul set live?`;
}

function buildDeterministicNote(
  candidate: BreakCandidateTrack,
  isWildcard: boolean,
  slotIndex: number,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
): string {
  const outLabel = GENRE_LABELS[outgoingVibe.genre];
  const inLabel = GENRE_LABELS[incomingVibe.genre];
  const candGenre = GENRE_LABELS[candidate.genre];
  const primaryMood = MOOD_LABELS[normalizeMoods(candidate.moods)[0]!].toLowerCase();

  if (isWildcard) {
    const gapSuffix = candidate.catalogGapMatched
      ? ' și acoperă un gol prioritar de catalog'
      : ' cu susținere solidă din feed-ul orb';
    return clampNote(
      `Wildcard Emergent: aduce o voce nesemnată ${candGenre} (${primaryMood})${gapSuffix}, făcând punte surprinzătoare între ${outLabel} și ${inLabel}.`,
    );
  }

  const energyShift =
    incomingVibe.energy > outgoingVibe.energy
      ? `ridică treptat energia de la ${outgoingVibe.energy}/5 spre ${incomingVibe.energy}/5`
      : incomingVibe.energy < outgoingVibe.energy
        ? `temperează fin pulsul de la ${outgoingVibe.energy}/5 către ${incomingVibe.energy}/5`
        : `menține energia constantă la ${incomingVibe.energy}/5`;

  const templates = [
    `Punte directă ${candGenre} cu vibe ${primaryMood} care ${energyShift} între ${outLabel} și ${inLabel}.`,
    `Textura ${candGenre} (${primaryMood}) preia inerția din ${outLabel} și pregătește intrarea naturală spre ${inLabel}.`,
    `Alegere echilibrată ${candGenre} ce ${energyShift}, păstrând publicul conectat la tranziția spre ${inLabel}.`,
    `Linie ${candGenre} cu caracter ${primaryMood} care leagă fluid dinamica din ${outLabel} către setul ${inLabel}.`,
    `Contrast controlat ${candGenre} (${primaryMood}) menit să mențină atenția scenei pe parcursul pauzei.`,
    `Groove ${candGenre} ce ${energyShift} și deschide terenul sonor pentru intrarea ${inLabel}.`,
    `Atmosferă ${primaryMood} pe structură ${candGenre}, potrivită pentru ritmul dintre ${outLabel} și ${inLabel}.`,
    `Moment ${candGenre} cu puls ${primaryMood} care ancorează sala înainte de schimbarea spre ${inLabel}.`,
    `Selecție ${candGenre} (${primaryMood}) cu tranziție curată din zona ${outLabel} către energia ${inLabel}.`,
    `Varianta ${candGenre} care ${energyShift} fără să rupă coeziunea dintre ${outLabel} și ${inLabel}.`,
    `Accente ${candGenre} cu profil ${primaryMood}, calibrate pentru continuitate între ${outLabel} și ${inLabel}.`,
    `Închidere de pauză ${candGenre} (${primaryMood}) ce pregătește exact intrarea live pentru ${inLabel}.`,
  ] as const;

  return clampNote(templates[slotIndex % templates.length]!);
}

function selectDeterministicOptions(
  candidates: readonly BreakCandidateTrack[],
  targetCount: number,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
): Array<{ candidate: BreakCandidateTrack; isWildcard: boolean }> {
  const byBridgeFit = [...candidates].sort(
    (a, b) =>
      scoreBridgeFit(b, outgoingVibe, incomingVibe) -
        scoreBridgeFit(a, outgoingVibe, incomingVibe) ||
      b.wilsonScore - a.wilsonScore ||
      a.trackId.localeCompare(b.trackId),
  );

  // When targetCount === 2, wildcard is optional (0-1): pick top 2 bridge tracks and flag at most 1 unsigned.
  if (targetCount === 2) {
    const topTwo = byBridgeFit.slice(0, 2);
    let wildcardMarked = false;
    return topTwo.map((candidate) => {
      if (!wildcardMarked && candidate.isUnsigned) {
        wildcardMarked = true;
        return { candidate, isWildcard: true };
      }
      return { candidate, isWildcard: false };
    });
  }

  // When targetCount >= 3: mandatory Wildcard Emergent from unsigned pool (fallback to best overall if none unsigned).
  const unsignedPool = candidates.filter((c) => c.isUnsigned);
  const wildcardPool = unsignedPool.length > 0 ? unsignedPool : candidates;
  const wildcard = [...wildcardPool].sort(
    (a, b) =>
      scoreWildcardCandidate(b, outgoingVibe, incomingVibe) -
        scoreWildcardCandidate(a, outgoingVibe, incomingVibe) ||
      a.trackId.localeCompare(b.trackId),
  )[0]!;

  const bridgeTracks = byBridgeFit
    .filter((c) => c.trackId !== wildcard.trackId)
    .slice(0, targetCount - 1);

  return [
    ...bridgeTracks.map((candidate) => ({ candidate, isWildcard: false })),
    { candidate: wildcard, isWildcard: true },
  ];
}

function buildDeterministicResponse(
  input: SuggestBreakPollInput,
  targetCount: number,
): SuggestBreakPollResponse {
  const chosen = selectDeterministicOptions(
    input.candidates,
    targetCount,
    input.outgoingVibe,
    input.incomingVibe,
  );

  let options: SuggestedBreakOption[] = chosen.map(({ candidate, isWildcard }, idx) => ({
    trackId: candidate.trackId,
    title: candidate.title,
    artistName: candidate.artistName,
    genre: candidate.genre,
    moods: normalizeMoods(candidate.moods),
    wilsonScore: Math.max(0, Math.min(1, Number(candidate.wilsonScore) || 0)),
    isWildcard,
    aiTransitionNote: buildDeterministicNote(
      candidate,
      isWildcard,
      idx,
      input.outgoingVibe,
      input.incomingVibe,
    ),
  }));

  if (input.energyTemplate) {
    options = orderByEnergyTemplate(options, input.energyTemplate);
  }

  return SuggestBreakPollResponseSchema.parse({
    question: buildDeterministicQuestion(
      input.stageName,
      input.outgoingVibe,
      input.incomingVibe,
      targetCount,
      input.mode,
    ),
    outgoingVibeLabel: formatVibeLabel(input.outgoingVibe),
    incomingVibeLabel: formatVibeLabel(input.incomingVibe),
    provider: 'mock',
    model: MOCK_CURATOR_MODEL,
    aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
    options,
  });
}

function parseJsonText(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return JSON.parse(fenced?.[1]?.trim() ?? trimmed);
}

async function curateWithGemini(
  input: SuggestBreakPollInput,
  targetCount: number,
): Promise<SuggestBreakPollResponse> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY lipsește');
  }
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const ai = new GoogleGenAI({ apiKey });
  const controller = new AbortController();

  // Send top scored bridge + wildcard shortlist with ZERO PII (no bio/personal data).
  const shortlistCap = Math.min(input.candidates.length, Math.max(16, targetCount + 4));
  const deterministicRanked = [
    ...input.candidates.filter((c) => c.isUnsigned),
    ...input.candidates.filter((c) => !c.isUnsigned),
  ];
  const uniqueShortlist: BreakCandidateTrack[] = [];
  const seenIds = new Set<string>();
  for (const c of deterministicRanked.sort(
    (a, b) =>
      scoreBridgeFit(b, input.outgoingVibe, input.incomingVibe) -
      scoreBridgeFit(a, input.outgoingVibe, input.incomingVibe),
  )) {
    if (seenIds.has(c.trackId)) continue;
    seenIds.add(c.trackId);
    uniqueShortlist.push(c);
    if (uniqueShortlist.length >= shortlistCap) break;
  }
  // Ensure at least one unsigned wildcard candidate is always in the shortlist sent to Gemini.
  const bestUnsigned = input.candidates
    .filter((c) => c.isUnsigned)
    .sort(
      (a, b) =>
        scoreWildcardCandidate(b, input.outgoingVibe, input.incomingVibe) -
        scoreWildcardCandidate(a, input.outgoingVibe, input.incomingVibe),
    )[0];
  if (bestUnsigned && !seenIds.has(bestUnsigned.trackId) && uniqueShortlist.length > 0) {
    uniqueShortlist[uniqueShortlist.length - 1] = bestUnsigned;
  }

  const candidatePayload = uniqueShortlist.map((c) => ({
    trackId: c.trackId,
    genre: c.genre,
    moods: normalizeMoods(c.moods),
    wilsonScore: Number(c.wilsonScore.toFixed(4)),
    isUnsigned: c.isUnsigned,
    catalogGapMatched: c.catalogGapMatched,
    distinctive: (c.distinctive ?? '').slice(0, 140),
  }));

  const wildcardRule =
    targetCount >= 3
      ? '- EXACT 1 opțiune trebuie să aibă isWildcard=true și să fie aleasă din candidații cu isUnsigned=true (Wildcard Emergent).'
      : '- Poți marca cel mult 1 opțiune cu isWildcard=true din candidații cu isUnsigned=true (0-1 Wildcard pentru 2 opțiuni).';

  const isMultiPick = input.mode === 'playlist' || targetCount >= 5;
  const questionStyleRule = isMultiPick
    ? '- Formulează `question` natural la plural pentru un playlist de pauză (ex. "Ce piese vrei să auzi în pauză..."), nu la singular.'
    : '- Scrie `question` natural și energic în limba română (10-120 caractere).';

  const systemPrompt = [
    'Ești AI Bridge Curator pentru pauzele dintre seturile live ale unui festival.',
    `Scop: selectează EXACT ${targetCount} piese distincte din lista de candidați care fac tranziția optimă între vibe-ul anterior și cel următor.`,
    'REGULI OBLIGATORII:',
    wildcardRule,
    questionStyleRule,
    '- Scrie `question` (10-120 caractere) și fiecare `aiTransitionNote` (1 propoziție, 15-200 caractere) exclusiv în limba română, energic și clar.',
    '- NU menționa NICIODATĂ nume de artiști reali, trupe reale, festivaluri reale sau branduri comerciale (art. 9.1).',
    '- Folosește EXCLUSIV trackId-uri existente din lista primită.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    stageName: BREAK_STAGE_LABELS[input.stageName],
    outgoingVibe: formatVibeLabel(input.outgoingVibe),
    incomingVibe: formatVibeLabel(input.incomingVibe),
    optionCount: targetCount,
    candidates: candidatePayload,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`Gemini break curator timed out after ${CURATOR_TIMEOUT_MS}ms`));
      reject(new Error(`Gemini break curator timed out after ${CURATOR_TIMEOUT_MS}ms`));
    }, CURATOR_TIMEOUT_MS);
  });

  try {
    const response = await Promise.race([
      ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        config: {
          abortSignal: controller.signal,
          systemInstruction: systemPrompt,
          temperature: 0.35,
          responseMimeType: 'application/json',
          responseSchema: CURATOR_RESPONSE_SCHEMA,
        },
      }),
      timeoutPromise,
    ]);

    const parsedRaw = parseJsonText(response.text ?? '') as {
      question?: unknown;
      selections?: Array<{ trackId?: unknown; isWildcard?: unknown; aiTransitionNote?: unknown }>;
    };

    if (typeof parsedRaw.question !== 'string' || !Array.isArray(parsedRaw.selections)) {
      throw new Error('Invalid Gemini curator JSON structure');
    }

    const byId = new Map(input.candidates.map((c) => [c.trackId, c]));
    const picked: Array<{ candidate: BreakCandidateTrack; isWildcard: boolean; note: string }> = [];
    const usedIds = new Set<string>();

    for (const sel of parsedRaw.selections) {
      if (typeof sel.trackId !== 'string' || usedIds.has(sel.trackId)) continue;
      const cand = byId.get(sel.trackId);
      if (!cand) continue;
      usedIds.add(cand.trackId);
      const note =
        typeof sel.aiTransitionNote === 'string' && sel.aiTransitionNote.trim().length >= 5
          ? clampNote(sel.aiTransitionNote)
          : buildDeterministicNote(cand, Boolean(sel.isWildcard), picked.length, input.outgoingVibe, input.incomingVibe);
      picked.push({ candidate: cand, isWildcard: Boolean(sel.isWildcard), note });
      if (picked.length >= targetCount) break;
    }

    // Backfill if Gemini returned fewer than targetCount unique valid IDs.
    if (picked.length < targetCount) {
      const deterministicFill = selectDeterministicOptions(
        input.candidates,
        targetCount,
        input.outgoingVibe,
        input.incomingVibe,
      );
      for (const fill of deterministicFill) {
        if (usedIds.has(fill.candidate.trackId)) continue;
        usedIds.add(fill.candidate.trackId);
        picked.push({
          candidate: fill.candidate,
          isWildcard: fill.isWildcard,
          note: buildDeterministicNote(
            fill.candidate,
            fill.isWildcard,
            picked.length,
            input.outgoingVibe,
            input.incomingVibe,
          ),
        });
        if (picked.length >= targetCount) break;
      }
    }

    // Enforce wildcard invariant: exact 1 unsigned wildcard when targetCount >= 3; 0-1 when targetCount === 2.
    const hasUnsignedInPool = input.candidates.some((c) => c.isUnsigned);
    let wildcardIdx = picked.findIndex(
      (p) => p.isWildcard && (!hasUnsignedInPool || p.candidate.isUnsigned),
    );
    if (targetCount >= 3) {
      if (wildcardIdx === -1) {
        wildcardIdx = picked.findIndex((p) => p.candidate.isUnsigned);
      }
      if (wildcardIdx === -1 && bestUnsigned) {
        picked[picked.length - 1] = {
          candidate: bestUnsigned,
          isWildcard: true,
          note: buildDeterministicNote(bestUnsigned, true, picked.length - 1, input.outgoingVibe, input.incomingVibe),
        };
        wildcardIdx = picked.length - 1;
      } else if (wildcardIdx === -1) {
        wildcardIdx = picked.length - 1;
      }
    } else if (wildcardIdx === -1) {
      // For optionCount === 2, mark an unsigned entry if already selected, otherwise keep 0 wildcards.
      wildcardIdx = picked.findIndex((p) => p.candidate.isUnsigned);
    }

    let options: SuggestedBreakOption[] = picked.map((entry, idx) => ({
      trackId: entry.candidate.trackId,
      title: entry.candidate.title,
      artistName: entry.candidate.artistName,
      genre: entry.candidate.genre,
      moods: normalizeMoods(entry.candidate.moods),
      wilsonScore: Math.max(0, Math.min(1, Number(entry.candidate.wilsonScore) || 0)),
      isWildcard: wildcardIdx >= 0 && idx === wildcardIdx,
      aiTransitionNote: entry.note,
    }));

    if (input.energyTemplate) {
      options = orderByEnergyTemplate(options, input.energyTemplate);
    }

    const validated = SuggestBreakPollResponseSchema.parse({
      question: parsedRaw.question.trim().slice(0, 140),
      outgoingVibeLabel: formatVibeLabel(input.outgoingVibe),
      incomingVibeLabel: formatVibeLabel(input.incomingVibe),
      provider: 'gemini',
      model,
      aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
      options,
    });

    recordGeminiSuccess();
    return validated;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function applyRecentExclusion(
  candidates: readonly BreakCandidateTrack[],
  excludedIds: ReadonlySet<string>,
  targetCount: number,
  outgoingVibe: BreakVibeInput,
  incomingVibe: BreakVibeInput,
): BreakCandidateTrack[] {
  if (excludedIds.size === 0) return [...candidates];
  const fresh = candidates.filter((c) => !excludedIds.has(c.trackId));
  if (fresh.length >= targetCount) return fresh;

  // Fall back gracefully if fewer than targetCount fresh tracks remain.
  const recentlyPlayed = candidates
    .filter((c) => excludedIds.has(c.trackId))
    .sort(
      (a, b) =>
        scoreBridgeFit(b, outgoingVibe, incomingVibe) -
          scoreBridgeFit(a, outgoingVibe, incomingVibe) ||
        a.trackId.localeCompare(b.trackId),
    );
  return [...fresh, ...recentlyPlayed.slice(0, targetCount - fresh.length)];
}

export async function suggestBreakPoll(
  input: SuggestBreakPollInput,
): Promise<SuggestBreakPoll> {
  const uniqueCandidates: BreakCandidateTrack[] = [];
  const seen = new Set<string>();
  for (const c of input.candidates) {
    if (seen.has(c.trackId)) continue;
    seen.add(c.trackId);
    uniqueCandidates.push(c);
  }

  const requestedCount = Math.max(
    BREAK_POLL_OPTION_MIN,
    Math.min(BREAK_POLL_OPTION_MAX, Math.floor(input.optionCount ?? 4)),
  );
  const minRequired = Math.min(requestedCount, 3);

  if (uniqueCandidates.length < minRequired) {
    throw new Error(
      `Break curator necesită minim ${minRequired} piese aprobate (disponibile: ${uniqueCandidates.length}).`,
    );
  }

  const targetCount = Math.min(uniqueCandidates.length, requestedCount);

  let excludedIds: Set<string>;
  if (input.excludeTrackIds !== undefined) {
    excludedIds = new Set(input.excludeTrackIds);
  } else if (input.excludeRecentlyPlayed) {
    excludedIds = await fetchRecentlyPlayedTrackIds(input.stageName, RECENT_STAGE_WINDOW_MINUTES);
  } else {
    excludedIds = new Set();
  }

  const eligibleCandidates = applyRecentExclusion(
    uniqueCandidates,
    excludedIds,
    targetCount,
    input.outgoingVibe,
    input.incomingVibe,
  );
  const cleanInput: SuggestBreakPollInput = { ...input, candidates: eligibleCandidates };

  if (resolveAiProviderMode() === 'gemini') {
    try {
      return await curateWithGemini(cleanInput, targetCount);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordGeminiFallback(`break-curator: ${msg}`);
      console.warn(
        `[analysis:break-curator] Gemini indisponibil (${msg.slice(0, 180)}); folosire curator determinist.`,
      );
    }
  }

  return buildDeterministicResponse(cleanInput, targetCount);
}
