import {
  runCatalogQuery,
  type CatalogQueryItem,
  type CatalogQueryRequest,
  type CatalogQueryResult,
  type CatalogSnapshot,
  type CatalogSort,
} from "@/shared/catalog/catalog-query-engine";
import { similarity } from "@/shared/lib/search-intelligence";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import { predictRecommendationGenre } from "./learned-recommendation";

export type DiscoveryIntentConfidence = "high" | "medium" | "low";

export interface BilingualDiscoveryIntent {
  normalizedQuery: string;
  catalogRequest: Partial<CatalogQueryRequest>;
  extractedGenres: string[];
  excludedGenres: string[];
  extractedFormats: string[];
  extractedStatuses: string[];
  sortHint?: CatalogSort;
  confidence: DiscoveryIntentConfidence;
  matchedSignals: string[];
  groundedOnly: true;
}

export interface ParseDiscoveryIntentOptions {
  hideNsfw?: boolean;
  allowLearnedRecommendation?: boolean;
}

export interface ExtractedDiscoverySearchIntent {
  applied: boolean;
  learnedRecommendation?: true;
  intent: BilingualDiscoveryIntent;
  textQuery: string;
  extractedGenres: string[];
  excludedGenres: string[];
  extractedFormats: string[];
  extractedStatuses: string[];
  sortHint?: CatalogSort;
}

export interface LocalDiscoveryEnhancerScore {
  workId: string;
  score: number;
}

export interface LocalDiscoveryEnhancer {
  id: string;
  license: string;
  rerank?: (
    query: string,
    candidates: readonly CatalogQueryItem[],
  ) =>
    | Promise<
        | readonly LocalDiscoveryEnhancerScore[]
        | readonly CatalogQueryItem[]
        | readonly string[]
      >
    | readonly LocalDiscoveryEnhancerScore[]
    | readonly CatalogQueryItem[]
    | readonly string[];
}

export interface EvaluateDiscoveryOptions {
  hideNsfw?: boolean;
  catalogOverrides?: Omit<Partial<CatalogQueryRequest>, "hideNsfw">;
}

export interface GroundedDiscoveryResult {
  snapshotId: string;
  intent: BilingualDiscoveryIntent;
  items: CatalogQueryItem[];
  facets: CatalogQueryResult["facets"];
  page: number;
  pageSize: number;
  totalMatched: number;
  hasNextPage: boolean;
  degradedSources: string[];
  emptyReason: CatalogQueryResult["emptyReason"];
  appliedQuery: CatalogQueryResult["appliedQuery"];
  result: CatalogQueryResult;
  enhancerUsed: boolean;
  enhancerId: string | null;
  enhancerLicense: string | null;
  fallbackUsed: boolean;
  fallbackError?: string;
  groundedOnly: true;
}

interface TokenInfo {
  raw: string;
  clean: string;
  negated: boolean;
  hashtag: boolean;
  hadCommaAfter: boolean;
  body: string;
  compact: string;
}

interface GenreEntry {
  label: string;
  id: string;
  aliases: readonly string[];
  hashOnlyAliases?: readonly string[];
}

const GENRE_ENTRIES: readonly GenreEntry[] = [
  { label: "Action", id: "action", aliases: ["action", "aksi", "laga"] },
  { label: "Adventure", id: "adventure", aliases: ["adventure", "petualangan"] },
  { label: "Comedy", id: "comedy", aliases: ["comedy", "komedi", "humor"] },
  { label: "Dark", id: "dark", aliases: [], hashOnlyAliases: ["dark", "gelap"] },
  { label: "Drama", id: "drama", aliases: ["drama"] },
  { label: "Ecchi", id: "ecchi", aliases: ["ecchi"] },
  { label: "Fantasy", id: "fantasy", aliases: ["fantasy", "fantasi"] },
  { label: "Harem", id: "harem", aliases: ["harem"] },
  { label: "Historical", id: "historical", aliases: ["historical", "history", "sejarah"] },
  { label: "Horror", id: "horror", aliases: ["horror", "horor"] },
  { label: "Isekai", id: "isekai", aliases: ["isekai"] },
  {
    label: "Martial Arts",
    id: "martial-arts",
    aliases: ["martial-arts", "martialarts", "bela-diri", "beladiri"],
  },
  { label: "Mystery", id: "mystery", aliases: ["mystery", "misteri"] },
  { label: "Psychological", id: "psychological", aliases: ["psychological", "psikologis", "psikologi"] },
  { label: "Reincarnation", id: "reincarnation", aliases: ["reincarnation", "reinkarnasi"] },
  { label: "Romance", id: "romance", aliases: ["romance", "romansa", "romantis"] },
  {
    label: "School",
    id: "school",
    aliases: ["school", "school-life", "schoollife", "sekolah"],
  },
  {
    label: "Sci-Fi",
    id: "sci-fi",
    aliases: ["sci-fi", "scifi", "fiksi-ilmiah"],
  },
  {
    label: "Slice of Life",
    id: "slice-of-life",
    aliases: ["slice-of-life", "sliceoflife", "sehari-hari"],
    hashOnlyAliases: ["sol"],
  },
  { label: "Sports", id: "sports", aliases: ["sports", "sport", "olahraga"] },
  { label: "Supernatural", id: "supernatural", aliases: ["supernatural", "supranatural"] },
  { label: "Thriller", id: "thriller", aliases: ["thriller"] },
  { label: "Seinen", id: "seinen", aliases: ["seinen"] },
  { label: "Shounen", id: "shounen", aliases: ["shounen", "shonen"] },
  { label: "Shoujo", id: "shoujo", aliases: ["shoujo", "shojo"] },
  { label: "Josei", id: "josei", aliases: ["josei"] },
  { label: "Mecha", id: "mecha", aliases: ["mecha"] },
  { label: "Magic", id: "magic", aliases: [], hashOnlyAliases: ["magic", "sihir"] },
  { label: "Demons", id: "demons", aliases: [], hashOnlyAliases: ["demons", "demon"] },
  { label: "Vampire", id: "vampire", aliases: [], hashOnlyAliases: ["vampire"] },
];

const MULTI_WORD_GENRE_PHRASES: ReadonlyArray<{
  tokens: readonly string[];
  genres: readonly string[];
}> = [
  { tokens: ["fantasi", "gelap"], genres: ["Fantasy", "Dark"] },
  { tokens: ["dark", "fantasy"], genres: ["Fantasy", "Dark"] },
  { tokens: ["slice", "of", "life"], genres: ["Slice of Life"] },
  { tokens: ["kehidupan", "sehari", "hari"], genres: ["Slice of Life"] },
  { tokens: ["kehidupan", "sehari-hari"], genres: ["Slice of Life"] },
  { tokens: ["martial", "arts"], genres: ["Martial Arts"] },
  { tokens: ["bela", "diri"], genres: ["Martial Arts"] },
  { tokens: ["school", "life"], genres: ["School"] },
  { tokens: ["kehidupan", "sekolah"], genres: ["School"] },
  { tokens: ["sci", "fi"], genres: ["Sci-Fi"] },
  { tokens: ["science", "fiction"], genres: ["Sci-Fi"] },
  { tokens: ["fiksi", "ilmiah"], genres: ["Sci-Fi"] },
];

const MULTI_WORD_FORMAT_PHRASES: ReadonlyArray<{
  tokens: readonly string[];
  format: "manhwa" | "manhua" | "manga";
}> = [
  { tokens: ["komik", "korea"], format: "manhwa" },
  { tokens: ["korean", "comic"], format: "manhwa" },
  { tokens: ["korean", "comics"], format: "manhwa" },
  { tokens: ["korea", "comic"], format: "manhwa" },
  { tokens: ["komik", "cina"], format: "manhua" },
  { tokens: ["komik", "china"], format: "manhua" },
  { tokens: ["komik", "tiongkok"], format: "manhua" },
  { tokens: ["chinese", "comic"], format: "manhua" },
  { tokens: ["chinese", "comics"], format: "manhua" },
  { tokens: ["komik", "jepang"], format: "manga" },
  { tokens: ["japanese", "comic"], format: "manga" },
  { tokens: ["japanese", "comics"], format: "manga" },
];

const SINGLE_FORMAT_MAP: Readonly<Record<string, "manhwa" | "manhua" | "manga">> = {
  manhwa: "manhwa",
  webtoon: "manhwa",
  webtoons: "manhwa",
  webcomic: "manhwa",
  webcomics: "manhwa",
  manhua: "manhua",
  manga: "manga",
};

const MULTI_WORD_STATUS_PHRASES: ReadonlyArray<{
  tokens: readonly string[];
  status: "ongoing" | "completed" | "hiatus" | "cancelled";
}> = [
  { tokens: ["belum", "tamat"], status: "ongoing" },
  { tokens: ["belum", "selesai"], status: "ongoing" },
  { tokens: ["masih", "berjalan"], status: "ongoing" },
  { tokens: ["masih", "lanjut"], status: "ongoing" },
  { tokens: ["sedang", "berjalan"], status: "ongoing" },
  { tokens: ["on", "going"], status: "ongoing" },
  { tokens: ["sudah", "tamat"], status: "completed" },
  { tokens: ["udah", "tamat"], status: "completed" },
  { tokens: ["sudah", "selesai"], status: "completed" },
  { tokens: ["udah", "selesai"], status: "completed" },
];

const SINGLE_STATUS_MAP: Readonly<Record<string, "ongoing" | "completed" | "hiatus" | "cancelled">> = {
  tamat: "completed",
  selesai: "completed",
  complete: "completed",
  completed: "completed",
  finished: "completed",
  ongoing: "ongoing",
  "on-going": "ongoing",
  lanjut: "ongoing",
  berjalan: "ongoing",
  hiatus: "hiatus",
  jeda: "hiatus",
  dropped: "cancelled",
  batal: "cancelled",
  dibatalkan: "cancelled",
  cancelled: "cancelled",
  canceled: "cancelled",
};

const MULTI_WORD_SORT_PHRASES: ReadonlyArray<{
  tokens: readonly string[];
  sort: CatalogSort;
}> = [
  { tokens: ["paling", "bagus"], sort: "popular" },
  { tokens: ["paling", "populer"], sort: "popular" },
  { tokens: ["paling", "laris"], sort: "popular" },
  { tokens: ["paling", "ramai"], sort: "popular" },
  { tokens: ["most", "popular"], sort: "popular" },
  { tokens: ["update", "terbaru"], sort: "latest" },
  { tokens: ["baru", "update"], sort: "latest" },
  { tokens: ["paling", "baru"], sort: "latest" },
  { tokens: ["most", "recent"], sort: "latest" },
  { tokens: ["recently", "updated"], sort: "latest" },
  { tokens: ["urut", "judul"], sort: "title" },
  { tokens: ["urutan", "judul"], sort: "title" },
  { tokens: ["paling", "relevan"], sort: "relevance" },
];

const SINGLE_SORT_MAP: Readonly<Record<string, CatalogSort>> = {
  terpopuler: "popular",
  populer: "popular",
  popular: "popular",
  popularity: "popular",
  top: "popular",
  terbaru: "latest",
  update: "latest",
  latest: "latest",
  newest: "latest",
  baru: "latest",
  "a-z": "title",
  alphabetical: "title",
};

const MULTI_WORD_SAFETY_PHRASES: ReadonlyArray<readonly string[]> = [
  ["show", "nsfw"],
  ["include", "nsfw"],
  ["enable", "nsfw"],
  ["allow", "nsfw"],
  ["with", "nsfw"],
  ["tampilkan", "nsfw"],
  ["buka", "nsfw"],
  ["pakai", "nsfw"],
  ["mode", "dewasa"],
  ["tanpa", "sensor"],
  ["khusus", "dewasa"],
  ["konten", "dewasa"],
  ["adult", "only"],
  ["adult", "content"],
];

const SINGLE_SAFETY_TOKENS = new Set([
  "nsfw",
  "18+",
  "dewasa",
  "uncensored",
]);

const MULTI_WORD_NEGATION_PHRASES: ReadonlyArray<readonly string[]> = [
  ["tidak", "ada"],
  ["nggak", "ada"],
  ["gak", "ada"],
  ["ga", "ada"],
  ["tanpa", "ada"],
];

const SINGLE_NEGATION_WORDS = new Set([
  "tanpa",
  "bukan",
  "kecuali",
  "selain",
  "hindari",
  "no",
  "without",
  "exclude",
  "excluding",
  "minus",
]);

const CHAIN_CONJUNCTIONS = new Set(["dan", "atau", "and", "or", "&", "+"]);

const DISCOVERY_WRAPPER_WORDS = new Set([
  "cari",
  "carikan",
  "rekomendasi",
  "rekomendasikan",
  "saran",
  "tolong",
  "recommend",
  "find",
  "search",
  "komik",
  "comic",
  "comics",
]);

const DISCOVERY_SCAFFOLD_TOKENS = new Set([
  ...DISCOVERY_WRAPPER_WORDS,
  "manga",
  "manhwa",
  "manhua",
  "webtoon",
  "webtoons",
  "webcomic",
  "webcomics",
]);

const GRAMMAR_CONNECTORS = new Set([
  "yang",
  "yg",
  "sudah",
  "udah",
  "masih",
  "sedang",
  "dengan",
  "bergenre",
  "genre",
  "format",
  "status",
  "berstatus",
  "bertipe",
  "tipe",
  "jenis",
  "with",
]);

function compactTokenText(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, "");
}

function stripOuterPunctuation(raw: string): string {
  // Preserve leading -, !, # and trailing + (e.g. 18+), while trimming wrappers like (, ), quotes, commas.
  let s = raw.trim();
  s = s.replace(/^[("'[\]{},.;:?]+/, "");
  s = s.replace(/[)"'[\]{},.;:?]+$/, "");
  if (s.length > 1 && s.endsWith("!") && !s.startsWith("!")) {
    s = s.slice(0, -1);
  }
  return s;
}

function tokenizeQuery(rawQuery: string): TokenInfo[] {
  const rough = rawQuery
    .trim()
    .split(/[\s;]+/)
    .flatMap((chunk) =>
      chunk
        .split(/(?<=,)|(?=,)/)
        .filter(Boolean),
    );
  const tokens: TokenInfo[] = [];

  for (let idx = 0; idx < rough.length; idx++) {
    const part = rough[idx];
    if (part === ",") {
      if (tokens.length > 0) {
        tokens[tokens.length - 1].hadCommaAfter = true;
      }
      continue;
    }

    const hadCommaAfter =
      part.endsWith(",") ||
      (idx + 1 < rough.length && rough[idx + 1] === ",");
    const clean = stripOuterPunctuation(part);
    if (!clean) continue;

    let rest = clean;
    let negated = false;
    let hashtag = false;

    if (rest.startsWith("-") || rest.startsWith("!")) {
      negated = true;
      rest = rest.slice(1);
    }
    if (rest.startsWith("#")) {
      hashtag = true;
      rest = rest.slice(1);
    }

    const lower = rest.toLowerCase();
    if (!negated && (lower.startsWith("non-") || lower.startsWith("anti-"))) {
      const candidateBody = lower.slice(lower.indexOf("-") + 1);
      if (resolveSingleGenre(candidateBody, false)) {
        negated = true;
        rest = candidateBody;
      }
    }

    const body = rest.toLowerCase();
    if (!body) continue;

    tokens.push({
      raw: part,
      clean,
      negated,
      hashtag,
      hadCommaAfter,
      body,
      compact: compactTokenText(body),
    });
  }

  return tokens;
}

function resolveSingleGenre(body: string, allowHashOnlyOrFuzzy: boolean): string | null {
  const compact = compactTokenText(body);
  if (!compact) return null;

  for (const entry of GENRE_ENTRIES) {
    const exactAliases = allowHashOnlyOrFuzzy
      ? [...entry.aliases, ...(entry.hashOnlyAliases ?? [])]
      : entry.aliases;
    if (exactAliases.some((alias) => compactTokenText(alias) === compact)) {
      return entry.label;
    }
  }

  if (!allowHashOnlyOrFuzzy || compact.length < 5) {
    return null;
  }

  let bestLabel: string | null = null;
  let bestScore = 0;
  let secondScore = 0;
  const threshold = compact.length >= 7 ? 0.84 : compact.length >= 6 ? 0.83 : 0.86;

  for (const entry of GENRE_ENTRIES) {
    const candidates = [
      entry.id,
      entry.label,
      ...entry.aliases,
      ...(entry.hashOnlyAliases ?? []),
    ];
    let entryBest = 0;
    for (const cand of candidates) {
      const score = similarity(compact, compactTokenText(cand));
      if (score > entryBest) entryBest = score;
    }
    if (entryBest > bestScore) {
      secondScore = bestScore;
      bestScore = entryBest;
      bestLabel = entry.label;
    } else if (entryBest > secondScore) {
      secondScore = entryBest;
    }
  }

  if (bestLabel && bestScore >= threshold && bestScore - secondScore >= 0.04) {
    return bestLabel;
  }

  return null;
}

function resolveHashtagFormatOrStatus(
  body: string,
): { kind: "format" | "status"; value: string } | null {
  const fmt = SINGLE_FORMAT_MAP[body];
  if (fmt) return { kind: "format", value: fmt };

  const st = SINGLE_STATUS_MAP[body];
  if (st) return { kind: "status", value: st };

  // Support mild hashtag typos such as #manwha or #complted
  if (body.length < 5) return null;

  let best: { kind: "format" | "status"; value: string; score: number } | null = null;
  for (const [alias, value] of Object.entries(SINGLE_FORMAT_MAP)) {
    const score = similarity(body, alias);
    if (score >= 0.84 && (!best || score > best.score)) {
      best = { kind: "format", value, score };
    }
  }
  for (const [alias, value] of Object.entries(SINGLE_STATUS_MAP)) {
    const score = similarity(body, alias);
    if (score >= 0.84 && (!best || score > best.score)) {
      best = { kind: "status", value, score };
    }
  }
  return best ? { kind: best.kind, value: best.value } : null;
}

function matchPhraseAt(
  tokens: readonly TokenInfo[],
  consumed: readonly boolean[],
  startIdx: number,
  phrase: readonly string[],
): boolean {
  if (startIdx + phrase.length > tokens.length) return false;
  for (let offset = 0; offset < phrase.length; offset++) {
    const tok = tokens[startIdx + offset];
    if (consumed[startIdx + offset] || tok.negated || tok.hashtag) return false;
    if (tok.body !== phrase[offset]) return false;
  }
  return true;
}

function pushUnique(list: string[], value: string): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

function tryConsumeGenreSpan(
  tokens: readonly TokenInfo[],
  consumed: readonly boolean[],
  startIdx: number,
): { spanLength: number; genres: string[] } | null {
  if (startIdx >= tokens.length || consumed[startIdx]) return null;

  for (const phrase of MULTI_WORD_GENRE_PHRASES) {
    if (
      startIdx + phrase.tokens.length <= tokens.length &&
      phrase.tokens.every((part, offset) => {
        const tok = tokens[startIdx + offset];
        return !consumed[startIdx + offset] && !tok.negated && tok.body === part;
      })
    ) {
      return { spanLength: phrase.tokens.length, genres: [...phrase.genres] };
    }
  }

  const tok = tokens[startIdx];
  if (tok.negated) return null;
  const single = resolveSingleGenre(tok.body, tok.hashtag);
  if (single) {
    return { spanLength: 1, genres: [single] };
  }

  return null;
}

/**
 * Pure, zero-network, zero-personal-data-egress bilingual Indonesian + English discovery intent parser.
 * Never fabricates works/synopses/ratings and NEVER enables adult visibility (`hideNsfw: false`) from query text.
 */
export function parseBilingualDiscoveryIntent(
  rawQuery: string,
  opts?: ParseDiscoveryIntentOptions,
): BilingualDiscoveryIntent {
  // Safety invariant: adult visibility stays governed exclusively by verified caller preference/session gate.
  const hideNsfw = opts?.hideNsfw === false ? false : true;

  if (typeof rawQuery !== "string" || !rawQuery.trim()) {
    return {
      normalizedQuery: "",
      catalogRequest: { hideNsfw },
      extractedGenres: [],
      excludedGenres: [],
      extractedFormats: [],
      extractedStatuses: [],
      confidence: "low",
      matchedSignals: [],
      groundedOnly: true,
    };
  }

  const tokens = tokenizeQuery(rawQuery);
  const consumed = new Array<boolean>(tokens.length).fill(false);

  const extractedGenres: string[] = [];
  const excludedGenres: string[] = [];
  const extractedFormats: string[] = [];
  const extractedStatuses: string[] = [];
  const matchedSignals: string[] = [];
  let sortHint: CatalogSort | undefined;
  let sawNsfwQueryAttempt = false;
  let unresolvedHashCount = 0;

  // 1. Safety / NSFW override phrases (never disable hideNsfw, just strip/flag attempt)
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    for (const phrase of MULTI_WORD_SAFETY_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, phrase)) {
        for (let k = 0; k < phrase.length; k++) consumed[i + k] = true;
        sawNsfwQueryAttempt = true;
        break;
      }
    }
    if (!consumed[i] && !tokens[i].negated && SINGLE_SAFETY_TOKENS.has(tokens[i].body)) {
      consumed[i] = true;
      sawNsfwQueryAttempt = true;
    }
  }
  if (sawNsfwQueryAttempt) {
    pushUnique(matchedSignals, "safety:nsfw-query-ignored");
  }

  // 2. Negative exclusion phrases ("tanpa harem", "no harem", "bukan isekai", "exclude romance", "tanpa harem dan ecchi")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;

    let negLen = 0;
    for (const phrase of MULTI_WORD_NEGATION_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, phrase)) {
        negLen = phrase.length;
        break;
      }
    }
    if (negLen === 0 && !tokens[i].negated && !tokens[i].hashtag && SINGLE_NEGATION_WORDS.has(tokens[i].body)) {
      negLen = 1;
    }

    if (negLen > 0) {
      let cursor = i + negLen;
      const firstGenre = tryConsumeGenreSpan(tokens, consumed, cursor);
      if (firstGenre) {
        for (let k = i; k < i + negLen; k++) consumed[k] = true;
        for (let k = cursor; k < cursor + firstGenre.spanLength; k++) consumed[k] = true;
        for (const g of firstGenre.genres) {
          pushUnique(excludedGenres, g);
          pushUnique(matchedSignals, `genre:-${g}`);
        }
        cursor += firstGenre.spanLength;

        // Chain exclusions across commas or "dan" / "atau" / "and" / "or" when followed by a recognized genre
        while (cursor < tokens.length && !consumed[cursor]) {
          const prevToken = tokens[cursor - 1];
          const hasConjunction = CHAIN_CONJUNCTIONS.has(tokens[cursor].body);
          if (!hasConjunction && !prevToken?.hadCommaAfter) break;

          const genreOffset = hasConjunction ? cursor + 1 : cursor;
          const nextGenre = tryConsumeGenreSpan(tokens, consumed, genreOffset);
          if (!nextGenre) break;

          if (hasConjunction) {
            consumed[cursor] = true;
          }
          for (let k = genreOffset; k < genreOffset + nextGenre.spanLength; k++) {
            consumed[k] = true;
          }
          for (const g of nextGenre.genres) {
            pushUnique(excludedGenres, g);
            pushUnique(matchedSignals, `genre:-${g}`);
          }
          cursor = genreOffset + nextGenre.spanLength;
        }
      }
    }
  }

  // 3. Direct negated tokens ("-ecchi", "-#harem", "!ecchi", "!#harem")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    const tok = tokens[i];
    if (!tok.negated) continue;

    const genre = resolveSingleGenre(tok.body, true);
    if (genre) {
      consumed[i] = true;
      pushUnique(excludedGenres, genre);
      pushUnique(matchedSignals, `genre:-${genre}`);
      continue;
    }

    if (tok.hashtag) {
      unresolvedHashCount++;
    }
  }

  // 4. Multi-word formats ("komik korea", "komik cina", "komik jepang")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    for (const entry of MULTI_WORD_FORMAT_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, entry.tokens)) {
        for (let k = 0; k < entry.tokens.length; k++) consumed[i + k] = true;
        pushUnique(extractedFormats, entry.format);
        pushUnique(matchedSignals, `format:${entry.format}`);
        break;
      }
    }
  }

  // 5. Multi-word statuses ("belum tamat", "sudah tamat", "masih berjalan", "on going")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    for (const entry of MULTI_WORD_STATUS_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, entry.tokens)) {
        for (let k = 0; k < entry.tokens.length; k++) consumed[i + k] = true;
        pushUnique(extractedStatuses, entry.status);
        pushUnique(matchedSignals, `status:${entry.status}`);
        break;
      }
    }
  }

  // 6. Multi-word sort hints ("paling bagus", "update terbaru")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    for (const entry of MULTI_WORD_SORT_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, entry.tokens)) {
        for (let k = 0; k < entry.tokens.length; k++) consumed[i + k] = true;
        if (!sortHint) sortHint = entry.sort;
        pushUnique(matchedSignals, `sort:${entry.sort}`);
        break;
      }
    }
  }

  // 7. Multi-word positive genres ("fantasi gelap", "slice of life", "martial arts")
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    for (const entry of MULTI_WORD_GENRE_PHRASES) {
      if (matchPhraseAt(tokens, consumed, i, entry.tokens)) {
        for (let k = 0; k < entry.tokens.length; k++) consumed[i + k] = true;
        for (const genre of entry.genres) {
          if (!excludedGenres.includes(genre)) {
            pushUnique(extractedGenres, genre);
            pushUnique(matchedSignals, `genre:+${genre}`);
          }
        }
        break;
      }
    }
  }

  // 8. Single-token formats, statuses, sorts, positive genres, and #hashtags
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    const tok = tokens[i];
    if (tok.negated) continue;

    const singleFmt = SINGLE_FORMAT_MAP[tok.body];
    if (singleFmt) {
      consumed[i] = true;
      pushUnique(extractedFormats, singleFmt);
      pushUnique(matchedSignals, `format:${singleFmt}`);
      continue;
    }

    const singleStatus = SINGLE_STATUS_MAP[tok.body];
    if (singleStatus) {
      consumed[i] = true;
      pushUnique(extractedStatuses, singleStatus);
      pushUnique(matchedSignals, `status:${singleStatus}`);
      continue;
    }

    const singleSort = SINGLE_SORT_MAP[tok.body];
    if (singleSort) {
      consumed[i] = true;
      if (!sortHint) sortHint = singleSort;
      pushUnique(matchedSignals, `sort:${singleSort}`);
      continue;
    }

    const singleGenre = resolveSingleGenre(tok.body, tok.hashtag);
    if (singleGenre) {
      consumed[i] = true;
      if (!excludedGenres.includes(singleGenre)) {
        pushUnique(extractedGenres, singleGenre);
        pushUnique(matchedSignals, `genre:+${singleGenre}`);
      }
      continue;
    }

    if (tok.hashtag) {
      const hashMeta = resolveHashtagFormatOrStatus(tok.body);
      if (hashMeta?.kind === "format") {
        consumed[i] = true;
        pushUnique(extractedFormats, hashMeta.value);
        pushUnique(matchedSignals, `format:${hashMeta.value}`);
        continue;
      }
      if (hashMeta?.kind === "status") {
        consumed[i] = true;
        pushUnique(extractedStatuses, hashMeta.value);
        pushUnique(matchedSignals, `status:${hashMeta.value}`);
        continue;
      }
      unresolvedHashCount++;
    }
  }

  // 9. Cleanly strip discovery scaffold wrappers / grammar connectors ONLY when constraints exist
  //    (never strip words inside unconsumed title phrases like "No Game No Life" or "Tower of God").
  const constraintCount =
    extractedGenres.length +
    excludedGenres.length +
    extractedFormats.length +
    extractedStatuses.length +
    (sortHint ? 1 : 0) +
    (sawNsfwQueryAttempt ? 1 : 0);

  if (constraintCount > 0) {
    // Leading imperative / generic medium wrappers ("cari komik ...", "recommend ...")
    let lead = 0;
    while (lead < tokens.length) {
      if (consumed[lead]) {
        lead++;
        continue;
      }
      if (DISCOVERY_WRAPPER_WORDS.has(tokens[lead].body)) {
        consumed[lead] = true;
        lead++;
        continue;
      }
      break;
    }

    // Remove grammar connectors & generic wrappers that sit adjacent to consumed discovery tokens
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < tokens.length; i++) {
        if (consumed[i]) continue;
        const body = tokens[i].body;
        const leftConsumed = i === 0 || consumed[i - 1];
        const rightConsumed = i === tokens.length - 1 || consumed[i + 1];

        if (GRAMMAR_CONNECTORS.has(body) && (leftConsumed || rightConsumed)) {
          consumed[i] = true;
          changed = true;
          continue;
        }
        if (DISCOVERY_WRAPPER_WORDS.has(body) && (leftConsumed || rightConsumed)) {
          consumed[i] = true;
          changed = true;
          continue;
        }
        if (CHAIN_CONJUNCTIONS.has(body) && leftConsumed && rightConsumed) {
          consumed[i] = true;
          changed = true;
        }
      }
    }
  }

  // Build residual normalizedQuery from unconsumed tokens (preserving #stripped body on unresolved #tags)
  const residualParts: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    const tok = tokens[i];
    if (tok.hashtag) {
      residualParts.push(tok.negated ? `-${tok.body}` : tok.body);
    } else {
      residualParts.push(tok.clean);
    }
  }

  const normalizedQuery = normalizeTitle(residualParts.join(" "));
  if (normalizedQuery) {
    pushUnique(matchedSignals, "query:residual");
  }

  const catalogRequest: Partial<CatalogQueryRequest> = {
    hideNsfw,
  };
  if (normalizedQuery) {
    catalogRequest.q = normalizedQuery;
  }
  if (extractedGenres.length > 0) {
    catalogRequest.genres = extractedGenres;
  }
  if (excludedGenres.length > 0) {
    catalogRequest.excludedGenres = excludedGenres;
  }
  if (extractedFormats.length > 0) {
    catalogRequest.formats = extractedFormats;
  }
  if (extractedStatuses.length > 0) {
    catalogRequest.statuses = extractedStatuses;
  }
  if (sortHint) {
    catalogRequest.sort = sortHint;
  }

  const filterSignalCount =
    extractedGenres.length +
    excludedGenres.length +
    extractedFormats.length +
    extractedStatuses.length +
    (sortHint ? 1 : 0);

  let confidence: DiscoveryIntentConfidence = "low";
  if (filterSignalCount >= 2 || (filterSignalCount >= 1 && !normalizedQuery)) {
    confidence = "high";
  } else if (filterSignalCount === 1 || (normalizedQuery.length >= 2 && unresolvedHashCount === 0)) {
    confidence = "medium";
  }

  return {
    normalizedQuery,
    catalogRequest,
    extractedGenres,
    excludedGenres,
    extractedFormats,
    extractedStatuses,
    ...(sortHint ? { sortHint } : {}),
    confidence,
    matchedSignals,
    groundedOnly: true,
  };
}

/**
 * Apply learned intent only for the explicit recommendation command.
 * Ordinary title and filter parsing stays on the existing deterministic path.
 */
export function extractDiscoverySearchIntent(
  rawQuery: string,
  options?: ParseDiscoveryIntentOptions,
): ExtractedDiscoverySearchIntent {
  const trimmed = typeof rawQuery === "string" ? rawQuery.trim() : "";
  const recommendation = /^(?:recommend|rekomendasi):\s+(.+)$/i.exec(trimmed);
  if (recommendation) {
    const genre = options?.allowLearnedRecommendation
      ? predictRecommendationGenre(recommendation[1])
      : undefined;
    const intent = parseBilingualDiscoveryIntent("", options);
    return {
      applied: Boolean(genre),
      ...(genre ? { learnedRecommendation: true as const } : {}),
      intent: genre ? {
        ...intent,
        catalogRequest: { ...intent.catalogRequest, genres: [genre] },
        extractedGenres: [genre],
        confidence: "medium",
        matchedSignals: ["learned-recommendation"],
      } : intent,
      textQuery: genre ? "" : trimmed,
      extractedGenres: genre ? [genre] : [],
      excludedGenres: [],
      extractedFormats: [],
      extractedStatuses: [],
    };
  }
  const intent = parseBilingualDiscoveryIntent(trimmed, options);
  if (!trimmed) {
    return {
      applied: false,
      intent,
      textQuery: "",
      extractedGenres: [],
      excludedGenres: [],
      extractedFormats: [],
      extractedStatuses: [],
    };
  }

  const tokens = tokenizeQuery(trimmed);
  const hasHashtagToken = tokens.some((tok) => tok.hashtag);
  const hasScaffoldToken = tokens.some(
    (tok) => !tok.negated && DISCOVERY_SCAFFOLD_TOKENS.has(tok.body),
  );
  const filterSignalCount =
    intent.extractedGenres.length +
    intent.excludedGenres.length +
    intent.extractedFormats.length +
    intent.extractedStatuses.length +
    (intent.sortHint ? 1 : 0);

  const applied =
    filterSignalCount >= 2 ||
    intent.excludedGenres.length > 0 ||
    (hasScaffoldToken && filterSignalCount >= 1) ||
    hasHashtagToken;

  if (!applied) {
    return {
      applied: false,
      intent,
      textQuery: trimmed,
      extractedGenres: [],
      excludedGenres: [],
      extractedFormats: [],
      extractedStatuses: [],
    };
  }

  return {
    applied: true,
    intent,
    textQuery: intent.normalizedQuery,
    extractedGenres: [...intent.extractedGenres],
    excludedGenres: [...intent.excludedGenres],
    extractedFormats: [...intent.extractedFormats],
    extractedStatuses: [...intent.extractedStatuses],
    ...(intent.sortHint ? { sortHint: intent.sortHint } : {}),
  };
}

function applyGroundedRerank(
  authoritativeItems: readonly CatalogQueryItem[],
  rerankOutput: unknown,
): { items: CatalogQueryItem[]; applied: boolean } {
  if (!Array.isArray(rerankOutput) || authoritativeItems.length <= 1) {
    return { items: [...authoritativeItems], applied: false };
  }

  const byId = new Map<string, { item: CatalogQueryItem; originalIndex: number }>();
  authoritativeItems.forEach((item, idx) => {
    byId.set(item.workId, { item, originalIndex: idx });
  });

  // Check if output contains scored entries { workId, score }
  const scoreMap = new Map<string, number>();
  const orderedIds: string[] = [];

  for (const entry of rerankOutput) {
    if (typeof entry === "string") {
      if (byId.has(entry) && !orderedIds.includes(entry)) {
        orderedIds.push(entry);
      }
      continue;
    }
    if (entry && typeof entry === "object" && "workId" in entry) {
      const workId = (entry as { workId?: unknown }).workId;
      if (typeof workId !== "string" || !byId.has(workId)) continue;
      const scoreVal = (entry as { score?: unknown }).score;
      if (typeof scoreVal === "number" && Number.isFinite(scoreVal)) {
        scoreMap.set(workId, scoreVal);
      } else if (!orderedIds.includes(workId)) {
        orderedIds.push(workId);
      }
    }
  }

  if (scoreMap.size > 0) {
    const items = [...authoritativeItems].sort((a, b) => {
      // Exact lexical title/alias matches stay anchored ahead of semantic rerankers.
      const aExact = (a.relevanceScore ?? 0) >= 0.99 ? 1 : 0;
      const bExact = (b.relevanceScore ?? 0) >= 0.99 ? 1 : 0;
      if (bExact !== aExact) return bExact - aExact;

      const scoreA = scoreMap.get(a.workId) ?? Number.NEGATIVE_INFINITY;
      const scoreB = scoreMap.get(b.workId) ?? Number.NEGATIVE_INFINITY;
      if (scoreB !== scoreA) return scoreB - scoreA;

      return (byId.get(a.workId)?.originalIndex ?? 0) - (byId.get(b.workId)?.originalIndex ?? 0);
    });
    return { items, applied: true };
  }

  if (orderedIds.length > 0) {
    const grounded: CatalogQueryItem[] = [];
    const seen = new Set<string>();
    for (const workId of orderedIds) {
      const found = byId.get(workId);
      if (found && !seen.has(workId)) {
        seen.add(workId);
        grounded.push(found.item);
      }
    }
    for (const item of authoritativeItems) {
      if (!seen.has(item.workId)) {
        grounded.push(item);
      }
    }
    return { items: grounded, applied: true };
  }

  return { items: [...authoritativeItems], applied: false };
}

/**
 * Evaluates bilingual discovery strictly grounded in `runCatalogQuery(snapshot, ...)`.
 * Any optional `LocalDiscoveryEnhancer` can only reorder already-grounded candidates and falls back
 * gracefully to deterministic order if unprovided, invalid, or throwing.
 */
export async function evaluateDiscoveryWithOptionalEnhancer(
  rawQuery: string,
  snapshot: CatalogSnapshot,
  enhancer?: LocalDiscoveryEnhancer,
  opts?: EvaluateDiscoveryOptions,
): Promise<GroundedDiscoveryResult> {
  const hideNsfw = opts?.hideNsfw === false ? false : true;
  const intent = parseBilingualDiscoveryIntent(rawQuery, { hideNsfw });

  const authoritativeRequest: CatalogQueryRequest = {
    ...opts?.catalogOverrides,
    ...intent.catalogRequest,
    hideNsfw,
  };

  const baseResult = runCatalogQuery(snapshot, authoritativeRequest);

  let finalItems = baseResult.items;
  let enhancerUsed = false;
  let fallbackUsed = false;
  let fallbackError: string | undefined;

  if (enhancer?.rerank && baseResult.items.length > 1) {
    try {
      const reranked = await enhancer.rerank(
        intent.normalizedQuery || rawQuery.trim(),
        baseResult.items,
      );
      const groundedRerank = applyGroundedRerank(baseResult.items, reranked);
      finalItems = groundedRerank.items;
      enhancerUsed = groundedRerank.applied;
      if (!groundedRerank.applied) {
        fallbackUsed = true;
      }
    } catch (error) {
      fallbackUsed = true;
      fallbackError = error instanceof Error ? error.message : String(error);
      finalItems = baseResult.items;
    }
  }

  const groundedResult: CatalogQueryResult = {
    ...baseResult,
    items: finalItems,
  };

  return {
    snapshotId: groundedResult.snapshotId,
    intent,
    items: finalItems,
    facets: groundedResult.facets,
    page: groundedResult.page,
    pageSize: groundedResult.pageSize,
    totalMatched: groundedResult.totalMatched,
    hasNextPage: groundedResult.hasNextPage,
    degradedSources: groundedResult.degradedSources,
    emptyReason: groundedResult.emptyReason,
    appliedQuery: groundedResult.appliedQuery,
    result: groundedResult,
    enhancerUsed,
    enhancerId: enhancer?.id ?? null,
    enhancerLicense: enhancer?.license ?? null,
    fallbackUsed,
    ...(fallbackError ? { fallbackError } : {}),
    groundedOnly: true,
  };
}
