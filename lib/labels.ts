// Display labels for the backend taxonomy (shared/taxonomy.ts), Romanian + English.
import {
  GENRE_LABELS,
  LANGUAGE_LABELS,
  MOOD_LABELS,
  type ContentFlag,
  type Genre,
  type Language,
  type Mood,
  type SourceKind,
  type VocalType,
  type BreakStageName,
  type BlindAuditVerdict,
} from "@/shared/taxonomy";
import type { Lang } from "./copy";

const GENRE_EN: Partial<Record<Genre, string>> = {
  indie_alternativ: "Indie / Alternative",
  etno_fusion: "Ethno Fusion",
  altele: "Other",
};
const MOOD_EN: Record<Mood, string> = {
  energic: "Energetic",
  melancolic: "Melancholic",
  agresiv: "Aggressive",
  relaxat: "Relaxed",
  festiv: "Festive",
  intunecat: "Dark",
};
const LANG_EN: Record<Language, string> = { ro: "Romanian", en: "English", ro_en: "Romanian + English", instrumental: "Instrumental", other: "Other" };
const VOCAL: Record<Lang, Record<VocalType, string>> = {
  ro: { male: "Masculină", female: "Feminină", duet: "Duet", group: "Grup", instrumental: "Instrumental" },
  en: { male: "Male", female: "Female", duet: "Duet", group: "Group", instrumental: "Instrumental" },
};
const FLAG: Record<Lang, Record<ContentFlag, string>> = {
  ro: { explicit: "Explicit", hate_suspected: "Ofensator", low_audio_quality: "Calitate slabă", copyright_suspected: "Drepturi neclare" },
  en: { explicit: "Explicit", hate_suspected: "Offensive", low_audio_quality: "Low quality", copyright_suspected: "Rights unclear" },
};
const SOURCE: Record<Lang, Record<SourceKind, string>> = {
  ro: { demo: "Demo", talent_program: "Talente", pre_release: "Pre-release" },
  en: { demo: "Demo", talent_program: "Talent", pre_release: "Pre-release" },
};
const VERDICT: Record<Lang, Record<BlindAuditVerdict, string>> = {
  ro: { sign: "Semnăm", studio_session: "Studio", pass: "Nu acum" },
  en: { sign: "Sign", studio_session: "Studio", pass: "Not now" },
};
const STAGE: Record<Lang, Record<BreakStageName, string>> = {
  ro: { "Scena Principala": "Principală", "Scena Apus": "Apus", "Scena Noapte": "Noapte" },
  en: { "Scena Principala": "Main", "Scena Apus": "Sunset", "Scena Noapte": "Night" },
};

export const L = {
  genre: (g: Genre | string | null | undefined, lang: Lang) =>
    !g ? "—" : (lang === "en" ? GENRE_EN[g as Genre] : undefined) ?? GENRE_LABELS[g as Genre] ?? g,
  mood: (m: Mood | string, lang: Lang) => (lang === "en" ? MOOD_EN[m as Mood] : MOOD_LABELS[m as Mood]) ?? m,
  language: (l: Language | string, lang: Lang) => (lang === "en" ? LANG_EN[l as Language] : LANGUAGE_LABELS[l as Language]) ?? l,
  vocal: (v: VocalType | string, lang: Lang) => VOCAL[lang][v as VocalType] ?? v,
  flag: (f: ContentFlag | string, lang: Lang) => FLAG[lang][f as ContentFlag] ?? f,
  source: (s: SourceKind | string, lang: Lang) => SOURCE[lang][s as SourceKind] ?? s,
  verdict: (v: BlindAuditVerdict, lang: Lang) => VERDICT[lang][v],
  stage: (s: BreakStageName | string, lang: Lang) => STAGE[lang][s as BreakStageName] ?? s,
};

/** Romanian counts: 1 vot, 2 voturi, 20 de voturi (and English singular/plural). */
const NOUNS = {
  votes: { ro: ["vot", "voturi"], en: ["vote", "votes"] },
  listens: { ro: ["ascultare", "ascultări"], en: ["listen", "listens"] },
} as const;
export function count(n: number, noun: keyof typeof NOUNS, lang: Lang) {
  const [one, many] = NOUNS[noun][lang];
  if (n === 1) return `1 ${one}`;
  const de = lang === "ro" && n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? "de " : "";
  return `${new Intl.NumberFormat(lang === "ro" ? "ro-RO" : "en-US").format(n)} ${de}${many}`;
}
export const dec = (n: number, lang: Lang, digits = 1) => n.toFixed(digits).replace(".", lang === "ro" ? "," : ".");
