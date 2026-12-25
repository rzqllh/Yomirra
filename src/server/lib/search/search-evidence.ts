import { normalizeQuery } from "@/server/lib/cache/normalizer";

const aliases = {
  romance: ["romance", "romansa", "romantis", "romantik"],
  isekai: ["isekai", "other world", "dunia lain", "another world"],
  harem: ["harem"],
  fantasy: ["fantasy", "fantasi"],
  dark: ["dark", "gelap"],
  action: ["action", "aksi", "laga"],
  comedy: ["comedy", "komedi", "lucu"],
  adventure: ["adventure", "petualangan"],
  horror: ["horror", "horor"],
  mystery: ["mystery", "misteri"],
  school: ["school", "school life", "sekolah"],
  drama: ["drama"],
  reincarnation: ["reincarnation", "reinkarnasi"],
  revenge: ["revenge", "balas dendam"],
  "slow burn": ["slow burn", "alur lambat"],
  "slice of life": ["slice of life", "kehidupan sehari hari"],
  "martial arts": ["martial arts", "bela diri"],
  magic: ["magic", "sihir"],
  "sci fi": ["sci fi", "fiksi ilmiah"],
} as const;

const plotAliases = {
  "student council": ["osis", "student council", "dewan siswa", "pengurus siswa"],
  "school president": ["ketua osis", "student council president", "school president"],
} as const;
const allAliases = { ...aliases, ...plotAliases };

const stopWords = new Set(["a", "the", "and", "of", "in", "is", "to", "with", "yang", "di", "ke", "dari", "dan", "atau", "untuk", "dengan", "ada", "itu", "ini", "saya", "aku", "mau", "cari", "komik", "cerita", "judul", "tokoh", "utama", "seorang", "tentang", "seperti", "bercerita", "bagus"]);

export function hasPhrase(text: string, phrase: string): boolean {
  return Boolean(phrase) && ` ${text} `.includes(` ${phrase} `);
}

export function canonicalConcept(value: string): string {
  const normalized = normalizeQuery(value);
  return Object.entries(allAliases).find(([, terms]) => (terms as readonly string[]).includes(normalized))?.[0] ?? normalized;
}

export function conceptEvidence(value: string, tags: Set<string>, text: string): boolean {
  const concept = canonicalConcept(value);
  if (tags.has(concept)) return true;
  const synonyms = allAliases[concept as keyof typeof allAliases] ?? [concept];
  return synonyms.some((alias) => hasPhrase(text, alias) || [...tags].some(tag => hasPhrase(tag, alias)));
}

export function explicitVibeConcepts(query: string) {
  const normalized = normalizeQuery(query);
  const [positive, ...negative] = normalized.split(/\b(?:tanpa|bukan|kecuali|hindari|without|no|exclude)\b/u);
  const find = (text: string) => Object.entries(aliases).filter(([, terms]) => terms.some((term) => hasPhrase(text.trim(), term))).map(([concept]) => concept);
  return { requested: find(positive), excluded: find(negative.join(" ")) };
}

export function clueTerms(query: string): string[] {
  return [...new Set(normalizeQuery(query).split(" ").filter(word => word.length >= 3 && !stopWords.has(word)))].slice(0, 16);
}

export function isGenericClue(term: string): boolean {
  return Object.values(aliases).some(terms => (terms as readonly string[]).includes(term)) || ["manga", "manhwa", "manhua", "mc", "hero", "pahlawan", "dunia", "kekuatan", "karakter", "cewek", "cowok"].includes(term);
}
