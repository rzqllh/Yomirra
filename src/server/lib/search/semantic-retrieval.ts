import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import {
  canonicalizeCatalogToken,
  normalizeQueryTaxonomy,
  type CatalogQueryItem,
  type CatalogQueryRequest,
  type CatalogQueryResult,
} from "@/shared/catalog/catalog-query-engine";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import { getWorkersEnv, isCloudflareWorkersRuntime } from "../runtime/cloudflare";
import {
  dotInt8WithFloat,
  embedSemanticQuery,
  isSemanticModelEnabled,
  resolveSemanticModelConfig,
  type SemanticModelProfile,
  type SemanticProvider,
} from "./semantic-model";

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

export const SEMANTIC_RRF_K = 60;
export const EXACT_LEXICAL_PIN_THRESHOLD = 0.94;
export const SEMANTIC_STRONG_ABS_SCORE = 0.828;
export const SEMANTIC_MIN_ABS_SCORE = 0.795;
export const SEMANTIC_MIN_Z_SCORE = 2.7;
export const SEMANTIC_MIN_ELIGIBLE_FOR_Z = 16;
export const SEMANTIC_VERIFIED_TAXONOMY_BOOST = 0.03;
export const SEMANTIC_SOFT_INTENT_MAX_BOOST = 0.06;
export const SEMANTIC_MAX_HYDRATE = 24;

export interface SemanticBindingEntry {
  sourceId: string;
  isAvailable: boolean;
}

export interface SemanticIndexEntry {
  workId: string;
  format: string;
  status: string;
  contentRating: string;
  isNsfw: boolean;
  taxonomyKnown: boolean;
  genreIds: string[];
  hasAvailableBinding: boolean;
  sources: string[];
  bindings?: SemanticBindingEntry[];
  languages?: string[];
}

export interface SemanticIndexData {
  modelId: string;
  dims: number;
  verifiedMetadataOnly: boolean;
  unverifiedSynopsisCount: number;
  safeOnly?: boolean;
  snapshotId: string;
  sourceSha256?: string;
  entries: readonly SemanticIndexEntry[];
  vectors: Int8Array;
}

interface PreparedEntry {
  index: number;
  entry: SemanticIndexEntry;
  canonicalFormat: string | null;
  canonicalStatus: string | null;
  canonicalGenres: Set<string>;
  lowercaseSources: Set<string>;
  bindings: SemanticBindingEntry[];
  lowercaseLanguages: string[];
}

interface CachedPreparedIndex {
  data: SemanticIndexData;
  prepared: PreparedEntry[];
}

export interface SemanticRetrievalDiagnostics {
  enabled: boolean;
  applied: boolean;
  abstained: boolean;
  degraded: boolean;
  reason: string;
  modelId: string;
  provider: SemanticProvider;
  corpusSize: number;
  coverageScope: "bounded-subset";
  corpusSnapshotId: string | null;
  snapshotCompatible: boolean | null;
  eligibleCount: number;
  candidateCount: number;
  hydratedCount: number;
  addedCount: number;
  reordered: boolean;
  topScore: number | null;
  zScore: number | null;
  inferMs: number;
  totalMs: number;
  cacheHit: boolean;
}

export interface SemanticAugmentResult {
  result: CatalogQueryResult;
  semantic: SemanticRetrievalDiagnostics;
}

export type HydrateWorkIdsFn = (
  workIds: readonly string[],
) => Promise<{ available: true; items: CatalogQueryItem[] } | { available: false; reason?: string }>;

let cachedIndex: CachedPreparedIndex | null = null;
let cachedIndexModelId: string | null = null;
let loadingIndexPromise: Promise<CachedPreparedIndex | null> | null = null;
let lastIndexFailureReason: string | null = null;
let testIndexOverride: CachedPreparedIndex | null = null;

function prepareEntries(data: SemanticIndexData): CachedPreparedIndex {
  const prepared: PreparedEntry[] = data.entries.map((entry, index) => {
    const canonicalFormat = canonicalizeCatalogToken("format", entry.format)?.id ?? null;
    const canonicalStatus = canonicalizeCatalogToken("status", entry.status)?.id ?? null;
    const canonicalGenres = new Set<string>();
    for (const rawGenre of entry.genreIds ?? []) {
      const canonical = canonicalizeCatalogToken("genre", rawGenre)?.id ?? rawGenre.trim().toLowerCase();
      if (canonical) canonicalGenres.add(canonical);
    }
    const lowercaseSources = new Set(
      (entry.sources ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
    );
    const bindings: SemanticBindingEntry[] = (entry.bindings ?? []).map((b) => ({
      sourceId: b.sourceId.trim().toLowerCase(),
      isAvailable: b.isAvailable === true,
    }));
    const lowercaseLanguages = (entry.languages ?? [])
      .map((l) => l.trim().toLowerCase())
      .filter((l) => Boolean(l) && l !== "unknown");
    return {
      index,
      entry,
      canonicalFormat,
      canonicalStatus,
      canonicalGenres,
      lowercaseSources,
      bindings,
      lowercaseLanguages,
    };
  });
  return { data, prepared };
}

export function setSemanticIndexForTests(data: SemanticIndexData | null): void {
  testIndexOverride = data ? prepareEntries(data) : null;
}

export function clearSemanticIndexCacheForTests(): void {
  cachedIndex = null;
  cachedIndexModelId = null;
  loadingIndexPromise = null;
  lastIndexFailureReason = null;
  testIndexOverride = null;
}

async function readSemanticAssetPair(
  profile: SemanticModelProfile,
): Promise<{ metaRaw: string; binBuf: Uint8Array } | null> {
  const assets = getWorkersEnv()?.ASSETS;
  if (assets && typeof assets.fetch === "function") {
    const [metaRes, binRes] = await Promise.all([
      assets.fetch(new URL(`/semantic/${profile.metaFilename}`, "https://yomirra.invalid")),
      assets.fetch(new URL(`/semantic/${profile.binFilename}`, "https://yomirra.invalid")),
    ]);
    if (!metaRes.ok || !binRes.ok) {
      return null;
    }
    const [metaRaw, binAb] = await Promise.all([metaRes.text(), binRes.arrayBuffer()]);
    return { metaRaw, binBuf: new Uint8Array(binAb) };
  }

  if (isCloudflareWorkersRuntime()) {
    return null;
  }

  const [{ readFile }, { join }] = await Promise.all([
    import("node:fs/promises"),
    import("node:path"),
  ]);
  const metaPath =
    readRuntimeEnv("YOMIRRA_SEMANTIC_META_PATH", process.env.YOMIRRA_SEMANTIC_META_PATH)?.trim() ||
    join(process.cwd(), "data", "semantic", profile.metaFilename);
  const binPath =
    readRuntimeEnv("YOMIRRA_SEMANTIC_BIN_PATH", process.env.YOMIRRA_SEMANTIC_BIN_PATH)?.trim() ||
    join(process.cwd(), "data", "semantic", profile.binFilename);

  const [metaRaw, binRaw] = await Promise.all([readFile(metaPath, "utf8"), readFile(binPath)]);
  return {
    metaRaw,
    binBuf: new Uint8Array(binRaw.buffer, binRaw.byteOffset, binRaw.byteLength),
  };
}

export async function loadSemanticIndex(): Promise<CachedPreparedIndex | null> {
  if (testIndexOverride) return testIndexOverride;

  const profile = resolveSemanticModelConfig();
  if (cachedIndex && cachedIndexModelId === profile.modelId) {
    return cachedIndex;
  }
  if (cachedIndex && cachedIndexModelId !== profile.modelId) {
    cachedIndex = null;
    cachedIndexModelId = null;
  }
  if (loadingIndexPromise) return loadingIndexPromise;

  lastIndexFailureReason = null;
  loadingIndexPromise = (async () => {
    try {
      if (profile.dims <= 0 || !profile.metaFilename || !profile.binFilename) {
        lastIndexFailureReason = "unsupported-model";
        return null;
      }

      const loaded = await readSemanticAssetPair(profile);
      if (!loaded) {
        lastIndexFailureReason = "index-unavailable";
        return null;
      }

      const meta = JSON.parse(loaded.metaRaw) as Partial<SemanticIndexData>;
      if (
        !meta ||
        meta.verifiedMetadataOnly !== true ||
        meta.unverifiedSynopsisCount !== 0 ||
        !Array.isArray(meta.entries)
      ) {
        lastIndexFailureReason = "invalid-index-metadata";
        return null;
      }

      const metaModelId = typeof meta.modelId === "string" ? meta.modelId.trim() : "";
      if (metaModelId !== profile.modelId || meta.dims !== profile.dims) {
        lastIndexFailureReason = "model-index-mismatch";
        return null;
      }

      if (loaded.binBuf.byteLength !== meta.entries.length * profile.dims) {
        lastIndexFailureReason = "vector-byte-length-mismatch";
        return null;
      }

      const vectors = new Int8Array(
        loaded.binBuf.buffer,
        loaded.binBuf.byteOffset,
        loaded.binBuf.byteLength,
      );
      const rawSourceSha256 =
        typeof meta.sourceSha256 === "string" && meta.sourceSha256.trim()
          ? meta.sourceSha256.trim()
          : undefined;
      const data: SemanticIndexData = {
        modelId: profile.modelId,
        dims: profile.dims,
        verifiedMetadataOnly: true,
        unverifiedSynopsisCount: 0,
        safeOnly: meta.safeOnly === true,
        snapshotId: typeof meta.snapshotId === "string" ? meta.snapshotId : "",
        ...(rawSourceSha256 ? { sourceSha256: rawSourceSha256 } : {}),
        entries: meta.entries,
        vectors,
      };
      cachedIndex = prepareEntries(data);
      cachedIndexModelId = profile.modelId;
      lastIndexFailureReason = null;
      return cachedIndex;
    } catch {
      lastIndexFailureReason = lastIndexFailureReason ?? "index-unavailable";
      return null;
    } finally {
      loadingIndexPromise = null;
    }
  })();

  return loadingIndexPromise;
}

function matchesLanguageList(
  entryLanguages: readonly string[],
  requestedLanguages: readonly string[],
): boolean {
  if (requestedLanguages.length === 0) return true;
  if (entryLanguages.length === 0) return false;
  return entryLanguages.some((entryLang) => {
    const baseEntry = entryLang.split("-")[0];
    return requestedLanguages.some((target) => {
      const normTarget = target.toLowerCase();
      const baseTarget = normTarget.split("-")[0];
      return entryLang === normTarget || baseEntry === normTarget || entryLang === baseTarget;
    });
  });
}

function isObfuscatedNoiseQuery(normalizedQuery: string): boolean {
  if (normalizedQuery.length < 2) return true;
  if (!/[\p{L}\p{N}]/u.test(normalizedQuery)) return true;
  // Catch keyboard smashes and unpronounceable consonant runs (e.g. "zxqvbnm", "zzzzzz")
  return /[bcdfghjklmnpqrstvwxz]{6,}/i.test(normalizedQuery);
}

const DISTILL_MULTI_WORD_NEGATIONS: ReadonlyArray<readonly string[]> = [
  ["tidak", "ada"],
  ["nggak", "ada"],
  ["gak", "ada"],
  ["ga", "ada"],
  ["tanpa", "ada"],
];

const DISTILL_SINGLE_NEGATIONS = new Set([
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

const DISTILL_MULTI_WORD_SAFETY: ReadonlyArray<readonly string[]> = [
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

const DISTILL_SINGLE_SAFETY = new Set(["nsfw", "18+", "dewasa", "uncensored"]);

const DISTILL_MULTI_WORD_GENRES: ReadonlyArray<readonly string[]> = [
  ["fantasi", "gelap"],
  ["dark", "fantasy"],
  ["slice", "of", "life"],
  ["kehidupan", "sehari", "hari"],
  ["kehidupan", "sehari-hari"],
  ["martial", "arts"],
  ["bela", "diri"],
  ["school", "life"],
  ["kehidupan", "sekolah"],
  ["sci", "fi"],
  ["science", "fiction"],
  ["fiksi", "ilmiah"],
];

const DISTILL_GENRE_ALIASES = new Set([
  "action",
  "aksi",
  "laga",
  "adventure",
  "petualangan",
  "comedy",
  "komedi",
  "humor",
  "dark",
  "gelap",
  "drama",
  "ecchi",
  "fantasy",
  "fantasi",
  "harem",
  "historical",
  "history",
  "sejarah",
  "horror",
  "horor",
  "isekai",
  "martial-arts",
  "martialarts",
  "bela-diri",
  "beladiri",
  "mystery",
  "misteri",
  "psychological",
  "psikologis",
  "psikologi",
  "reincarnation",
  "reinkarnasi",
  "romance",
  "romansa",
  "romantis",
  "school",
  "school-life",
  "schoollife",
  "sekolah",
  "sci-fi",
  "scifi",
  "fiksi-ilmiah",
  "slice-of-life",
  "sliceoflife",
  "sehari-hari",
  "sol",
  "sports",
  "sport",
  "olahraga",
  "supernatural",
  "supranatural",
  "thriller",
  "seinen",
  "shounen",
  "shonen",
  "shoujo",
  "shojo",
  "josei",
  "mecha",
  "magic",
  "sihir",
  "demons",
  "demon",
  "vampire",
]);

const DISTILL_MULTI_WORD_STATUSES: ReadonlyArray<readonly string[]> = [
  ["belum", "tamat"],
  ["belum", "selesai"],
  ["masih", "berjalan"],
  ["masih", "lanjut"],
  ["sedang", "berjalan"],
  ["on", "going"],
  ["sudah", "tamat"],
  ["udah", "tamat"],
  ["sudah", "selesai"],
  ["udah", "selesai"],
];

const DISTILL_SINGLE_STATUSES = new Set([
  "tamat",
  "selesai",
  "complete",
  "completed",
  "finished",
  "ongoing",
  "on-going",
  "lanjut",
  "berjalan",
  "hiatus",
  "jeda",
  "dropped",
  "batal",
  "dibatalkan",
  "cancelled",
  "canceled",
]);

const DISTILL_MULTI_WORD_SORTS: ReadonlyArray<readonly string[]> = [
  ["paling", "bagus"],
  ["paling", "populer"],
  ["paling", "laris"],
  ["paling", "ramai"],
  ["most", "popular"],
  ["update", "terbaru"],
  ["baru", "update"],
  ["paling", "baru"],
  ["most", "recent"],
  ["recently", "updated"],
  ["urut", "judul"],
  ["urutan", "judul"],
  ["paling", "relevan"],
];

const DISTILL_SINGLE_SORTS = new Set([
  "terpopuler",
  "populer",
  "popular",
  "popularity",
  "terbaru",
  "latest",
  "newest",
  "a-z",
  "alphabetical",
]);

const DISTILL_CONJUNCTIONS = new Set(["dan", "atau", "and", "or", "&", "+"]);
const DISTILL_BOUNDARY_CONNECTORS = new Set([
  ...DISTILL_CONJUNCTIONS,
  "yang",
  "yg",
  "dengan",
  "with",
]);

interface DistillToken {
  raw: string;
  clean: string;
  body: string;
  negated: boolean;
  hashtag: boolean;
  hadCommaAfter: boolean;
}

function tokenizeForDistillation(rawQuery: string): DistillToken[] {
  const rough = rawQuery
    .trim()
    .split(/[\s;]+/)
    .flatMap((chunk) => chunk.split(/(?<=,)|(?=,)/).filter(Boolean));
  const tokens: DistillToken[] = [];
  for (let idx = 0; idx < rough.length; idx += 1) {
    const part = rough[idx];
    if (part === ",") {
      if (tokens.length > 0) tokens[tokens.length - 1].hadCommaAfter = true;
      continue;
    }
    const hadCommaAfter = part.endsWith(",") || (idx + 1 < rough.length && rough[idx + 1] === ",");
    let clean = part.replace(/^[("'[\]{},.;:?]+/, "").replace(/[)"'[\]{},.;:?]+$/, "");
    if (clean.length > 1 && clean.endsWith("!") && !clean.startsWith("!")) {
      clean = clean.slice(0, -1);
    }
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
      if (DISTILL_GENRE_ALIASES.has(candidateBody) || canonicalizeCatalogToken("genre", candidateBody)) {
        negated = true;
        rest = candidateBody;
      }
    }
    const body = rest.toLowerCase();
    if (!body) continue;
    tokens.push({ raw: part, clean, body, negated, hashtag, hadCommaAfter });
  }
  return tokens;
}

function isDistillGenreToken(body: string, extraExcluded: ReadonlySet<string>): boolean {
  if (DISTILL_GENRE_ALIASES.has(body) || extraExcluded.has(body)) return true;
  const canonical = canonicalizeCatalogToken("genre", body)?.id;
  return Boolean(canonical && (DISTILL_GENRE_ALIASES.has(canonical) || extraExcluded.has(canonical)));
}

function matchDistillPhrase(
  tokens: readonly DistillToken[],
  stripped: readonly boolean[],
  startIdx: number,
  phrase: readonly string[],
): boolean {
  if (startIdx + phrase.length > tokens.length) return false;
  for (let offset = 0; offset < phrase.length; offset += 1) {
    const tok = tokens[startIdx + offset];
    if (stripped[startIdx + offset] || tok.negated || tok.hashtag) return false;
    if (tok.body !== phrase[offset]) return false;
  }
  return true;
}

function matchDistillGenreSpan(
  tokens: readonly DistillToken[],
  stripped: readonly boolean[],
  startIdx: number,
  extraExcluded: ReadonlySet<string>,
): number {
  if (startIdx >= tokens.length || stripped[startIdx]) return 0;
  for (const phrase of DISTILL_MULTI_WORD_GENRES) {
    if (
      startIdx + phrase.length <= tokens.length &&
      phrase.every((part, offset) => {
        const tok = tokens[startIdx + offset];
        return !stripped[startIdx + offset] && !tok.negated && tok.body === part;
      })
    ) {
      return phrase.length;
    }
  }
  const tok = tokens[startIdx];
  if (tok.negated) return 0;
  return isDistillGenreToken(tok.body, extraExcluded) ? 1 : 0;
}

function hasMinPositiveAlnum(text: string): boolean {
  return normalizeTitle(text).replace(/\s+/g, "").length >= 2;
}

/**
 * Distills a natural-language discovery query into positive semantic intent before embedding:
 * strips explicit negation clauses (while keeping `excludedGenres` as a hard pre-filter),
 * NSFW override attempts, and (when already structured) status/sort constraints.
 */
export function distillSemanticQuery(
  rawQuery: string,
  options: {
    excludedGenres?: readonly string[];
    stripStatuses?: boolean;
    stripSorts?: boolean;
  } = {},
): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) return "";

  const tokens = tokenizeForDistillation(trimmed);
  if (tokens.length === 0) return "";

  const extraExcluded = new Set<string>();
  for (const g of options.excludedGenres ?? []) {
    const norm = g.trim().toLowerCase();
    if (norm) extraExcluded.add(norm);
    const canon = canonicalizeCatalogToken("genre", g)?.id;
    if (canon) extraExcluded.add(canon);
  }

  const stripped = new Array<boolean>(tokens.length).fill(false);

  // 1. Strip NSFW override phrases/tokens
  for (let i = 0; i < tokens.length; i += 1) {
    if (stripped[i]) continue;
    for (const phrase of DISTILL_MULTI_WORD_SAFETY) {
      if (matchDistillPhrase(tokens, stripped, i, phrase)) {
        for (let k = 0; k < phrase.length; k += 1) stripped[i + k] = true;
        break;
      }
    }
    if (!stripped[i] && !tokens[i].negated && DISTILL_SINGLE_SAFETY.has(tokens[i].body)) {
      stripped[i] = true;
    }
  }

  // 2. Strip explicit negation clauses ("tanpa harem", "bukan isekai", "without harem", "no harem dan ecchi")
  for (let i = 0; i < tokens.length; i += 1) {
    if (stripped[i]) continue;
    let negLen = 0;
    for (const phrase of DISTILL_MULTI_WORD_NEGATIONS) {
      if (matchDistillPhrase(tokens, stripped, i, phrase)) {
        negLen = phrase.length;
        break;
      }
    }
    if (
      negLen === 0 &&
      !tokens[i].negated &&
      !tokens[i].hashtag &&
      DISTILL_SINGLE_NEGATIONS.has(tokens[i].body)
    ) {
      negLen = 1;
    }
    if (negLen > 0) {
      let cursor = i + negLen;
      const firstSpan = matchDistillGenreSpan(tokens, stripped, cursor, extraExcluded);
      if (firstSpan > 0) {
        for (let k = i; k < i + negLen; k += 1) stripped[k] = true;
        for (let k = cursor; k < cursor + firstSpan; k += 1) stripped[k] = true;
        cursor += firstSpan;

        while (cursor < tokens.length && !stripped[cursor]) {
          const prevToken = tokens[cursor - 1];
          const hasConj = DISTILL_CONJUNCTIONS.has(tokens[cursor].body);
          if (!hasConj && !prevToken?.hadCommaAfter) break;
          const genreOffset = hasConj ? cursor + 1 : cursor;
          const nextSpan = matchDistillGenreSpan(tokens, stripped, genreOffset, extraExcluded);
          if (nextSpan === 0) break;
          if (hasConj) stripped[cursor] = true;
          for (let k = genreOffset; k < genreOffset + nextSpan; k += 1) stripped[k] = true;
          cursor = genreOffset + nextSpan;
        }
      }
    }
  }

  // 3. Strip direct negated genre tokens ("-harem", "!isekai", "non-harem")
  for (let i = 0; i < tokens.length; i += 1) {
    if (stripped[i] || !tokens[i].negated) continue;
    if (isDistillGenreToken(tokens[i].body, extraExcluded) || tokens[i].hashtag) {
      stripped[i] = true;
    }
  }

  // 4. Strip structured status phrases when already captured as filter/soft hint
  if (options.stripStatuses) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (stripped[i]) continue;
      let matched = false;
      for (const phrase of DISTILL_MULTI_WORD_STATUSES) {
        if (matchDistillPhrase(tokens, stripped, i, phrase)) {
          for (let k = 0; k < phrase.length; k += 1) stripped[i + k] = true;
          matched = true;
          break;
        }
      }
      if (!matched && !tokens[i].negated && DISTILL_SINGLE_STATUSES.has(tokens[i].body)) {
        stripped[i] = true;
      }
    }
  }

  // 5. Strip structured sort hints when already captured
  if (options.stripSorts) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (stripped[i]) continue;
      let matched = false;
      for (const phrase of DISTILL_MULTI_WORD_SORTS) {
        if (matchDistillPhrase(tokens, stripped, i, phrase)) {
          for (let k = 0; k < phrase.length; k += 1) stripped[i + k] = true;
          matched = true;
          break;
        }
      }
      if (!matched && !tokens[i].negated && DISTILL_SINGLE_SORTS.has(tokens[i].body)) {
        stripped[i] = true;
      }
    }
  }

  if (!stripped.some(Boolean)) {
    return hasMinPositiveAlnum(trimmed) ? trimmed : "";
  }

  // 6. Trim orphaned connectors left at edges or between stripped spans
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < tokens.length; i += 1) {
      if (stripped[i]) continue;
      if (!DISTILL_BOUNDARY_CONNECTORS.has(tokens[i].body)) continue;
      const prevIdx = (() => {
        for (let p = i - 1; p >= 0; p -= 1) if (!stripped[p]) return p;
        return -1;
      })();
      const nextIdx = (() => {
        for (let n = i + 1; n < tokens.length; n += 1) if (!stripped[n]) return n;
        return -1;
      })();
      const leftStrippedOrEdge = prevIdx === -1 || prevIdx !== i - 1;
      const rightStrippedOrEdge = nextIdx === -1 || nextIdx !== i + 1;
      if (
        prevIdx === -1 ||
        nextIdx === -1 ||
        (leftStrippedOrEdge && rightStrippedOrEdge)
      ) {
        stripped[i] = true;
        changed = true;
      }
    }
  }

  const remaining = tokens
    .filter((_, idx) => !stripped[idx])
    .map((tok) => (tok.hashtag ? tok.body : tok.clean))
    .join(" ")
    .trim();

  return hasMinPositiveAlnum(remaining) ? remaining : "";
}

function filterEligibleEntries(
  prepared: readonly PreparedEntry[],
  request: CatalogQueryRequest,
): PreparedEntry[] {
  const hideNsfw = request.hideNsfw !== false;
  const genreMode = request.genreMode === "or" ? "or" : "and";
  const genreExcludeMode = request.genreExcludeMode === "and" ? "and" : "or";
  const { includeGenreIds, excludeGenreIds, formatIds, statusIds } = normalizeQueryTaxonomy(request);
  const requestedSources = (request.sources ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const requestedLanguages = (request.languages ?? [])
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);
  const onlyAvailable = request.onlyAvailable === true;
  const hasTaxonomyGenreFilter = includeGenreIds.length > 0 || excludeGenreIds.length > 0;

  const eligible: PreparedEntry[] = [];
  for (const item of prepared) {
    const { entry } = item;
    if (hideNsfw && (entry.isNsfw || entry.contentRating.trim().toLowerCase() !== "safe")) {
      continue;
    }
    if (formatIds.length > 0 && (!item.canonicalFormat || !formatIds.includes(item.canonicalFormat))) {
      continue;
    }
    if (statusIds.length > 0 && (!item.canonicalStatus || !statusIds.includes(item.canonicalStatus))) {
      continue;
    }
    if (
      requestedSources.length > 0 &&
      !requestedSources.some((src) => item.lowercaseSources.has(src))
    ) {
      continue;
    }
    if (onlyAvailable) {
      if (requestedSources.length > 0) {
        const hasScopedAvail =
          item.bindings.length > 0
            ? item.bindings.some((b) => requestedSources.includes(b.sourceId) && b.isAvailable)
            : entry.hasAvailableBinding;
        if (!hasScopedAvail) continue;
      } else if (!entry.hasAvailableBinding) {
        continue;
      }
    }
    if (!matchesLanguageList(item.lowercaseLanguages, requestedLanguages)) {
      continue;
    }
    if (hasTaxonomyGenreFilter) {
      // Strict Q13 unknown taxonomy exclusion before any semantic ranking
      if (!entry.taxonomyKnown) continue;
      if (includeGenreIds.length > 0) {
        const matchedInclude =
          genreMode === "or"
            ? includeGenreIds.some((g) => item.canonicalGenres.has(g))
            : includeGenreIds.every((g) => item.canonicalGenres.has(g));
        if (!matchedInclude) continue;
      }
      if (excludeGenreIds.length > 0) {
        const matchedExclude =
          genreExcludeMode === "and"
            ? excludeGenreIds.every((g) => item.canonicalGenres.has(g))
            : excludeGenreIds.some((g) => item.canonicalGenres.has(g));
        if (matchedExclude) continue;
      }
    }
    eligible.push(item);
  }
  return eligible;
}

function makeDiag(
  partial: Partial<SemanticRetrievalDiagnostics> & Pick<SemanticRetrievalDiagnostics, "enabled" | "reason">,
  startMs: number,
): SemanticRetrievalDiagnostics {
  const activeProfile = resolveSemanticModelConfig();
  return {
    applied: false,
    abstained: false,
    degraded: false,
    modelId: activeProfile.modelId,
    provider: activeProfile.provider,
    corpusSize: 0,
    coverageScope: "bounded-subset",
    corpusSnapshotId: null,
    snapshotCompatible: null,
    eligibleCount: 0,
    candidateCount: 0,
    hydratedCount: 0,
    addedCount: 0,
    reordered: false,
    topScore: null,
    zScore: null,
    inferMs: 0,
    totalMs: Number((nowMs() - startMs).toFixed(2)),
    cacheHit: false,
    ...partial,
  };
}

export async function augmentCatalogResultWithSemanticRetrieval(params: {
  enabled?: boolean;
  rawQuery: string;
  catalogRequest: CatalogQueryRequest;
  hardConstraintRequest?: CatalogQueryRequest;
  catalogSnapshotId?: string;
  catalogSourceSha256?: string;
  softIntentHints?: {
    genres?: readonly string[];
    formats?: readonly string[];
    statuses?: readonly string[];
  };
  baseResult: CatalogQueryResult;
  hydrateWorkIds: HydrateWorkIdsFn;
  timeoutMs?: number;
}): Promise<SemanticAugmentResult> {
  const startMs = nowMs();
  const {
    rawQuery,
    catalogRequest,
    hardConstraintRequest,
    catalogSnapshotId,
    catalogSourceSha256,
    softIntentHints,
    baseResult,
    hydrateWorkIds,
    timeoutMs,
  } = params;
  const constraintRequest = hardConstraintRequest ?? catalogRequest;
  const activeProfile = resolveSemanticModelConfig();
  const enabled = params.enabled ?? isSemanticModelEnabled();

  if (!enabled) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: false,
          reason: "disabled",
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
        },
        startMs,
      ),
    };
  }

  const trimmedRaw = rawQuery.trim();
  const normalizedQuery = normalizeTitle(trimmedRaw);
  if (normalizedQuery.length < 2) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          abstained: true,
          reason: "short-query",
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
        },
        startMs,
      ),
    };
  }

  if (isObfuscatedNoiseQuery(normalizedQuery)) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          abstained: true,
          reason: "abstained-noise",
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
        },
        startMs,
      ),
    };
  }

  if ((catalogRequest.page ?? 1) !== 1 || (catalogRequest.sort && catalogRequest.sort !== "relevance")) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          reason: "skipped-non-relevance-or-page",
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
        },
        startMs,
      ),
    };
  }

  if (baseResult.emptyReason === "unsupported-filters") {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          reason: "unsupported-filters",
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
        },
        startMs,
      ),
    };
  }

  const indexData = await loadSemanticIndex();
  if (!indexData) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          degraded: true,
          modelId: activeProfile.modelId,
          provider: activeProfile.provider,
          reason: lastIndexFailureReason ?? "index-unavailable",
        },
        startMs,
      ),
    };
  }

  const corpusSize = indexData.data.entries.length;
  const corpusSnapshotId = indexData.data.snapshotId?.trim() || null;
  const cleanCatalogSha = catalogSourceSha256?.trim() || "";
  const cleanCorpusSha = indexData.data.sourceSha256?.trim() || "";
  const cleanCatalogSnapshotId = catalogSnapshotId?.trim() || "";
  const snapshotCompatible: boolean | null =
    cleanCatalogSha && cleanCorpusSha
      ? cleanCatalogSha === cleanCorpusSha
      : cleanCatalogSnapshotId && corpusSnapshotId && cleanCatalogSnapshotId === corpusSnapshotId
        ? true
        : null;

  const corpusContext = {
    modelId: activeProfile.modelId,
    provider: activeProfile.provider,
    corpusSize,
    corpusSnapshotId,
    snapshotCompatible,
  };

  if (!testIndexOverride && indexData.data.modelId !== activeProfile.modelId) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          degraded: true,
          ...corpusContext,
          reason: "model-index-mismatch",
        },
        startMs,
      ),
    };
  }

  if (snapshotCompatible === false) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          degraded: true,
          ...corpusContext,
          snapshotCompatible: false,
          reason: "snapshot-incompatible",
        },
        startMs,
      ),
    };
  }

  const topLexicalScore = baseResult.items.reduce(
    (max, item) => Math.max(max, item.relevanceScore ?? 0),
    0,
  );
  const distilledQuery = distillSemanticQuery(trimmedRaw, {
    excludedGenres: [
      ...(constraintRequest.excludedGenres ?? []),
      ...(catalogRequest.excludedGenres ?? []),
    ],
    stripStatuses:
      topLexicalScore < EXACT_LEXICAL_PIN_THRESHOLD &&
      ((catalogRequest.statuses?.length ?? 0) > 0 || (softIntentHints?.statuses?.length ?? 0) > 0),
    stripSorts:
      topLexicalScore < EXACT_LEXICAL_PIN_THRESHOLD &&
      Boolean(catalogRequest.sort && catalogRequest.sort !== "relevance"),
  });

  if (!distilledQuery) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          abstained: true,
          degraded: false,
          ...corpusContext,
          reason: "no-positive-query",
        },
        startMs,
      ),
    };
  }

  const eligible = filterEligibleEntries(indexData.prepared, constraintRequest);
  if (eligible.length === 0) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          ...corpusContext,
          reason: "no-eligible-candidates",
          eligibleCount: 0,
        },
        startMs,
      ),
    };
  }

  const embedOutcome = await embedSemanticQuery(
    distilledQuery,
    timeoutMs !== undefined ? { timeoutMs } : {},
  );
  if (!embedOutcome.ok) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          degraded: embedOutcome.reason !== "disabled" && embedOutcome.reason !== "empty-query",
          ...corpusContext,
          reason: embedOutcome.reason,
          eligibleCount: eligible.length,
          inferMs: embedOutcome.inferMs,
        },
        startMs,
      ),
    };
  }

  const qVec = embedOutcome.vector;
  const dims = indexData.data.dims;
  if (qVec.length !== dims) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          degraded: true,
          ...corpusContext,
          reason: "model-index-mismatch",
          eligibleCount: eligible.length,
          inferMs: embedOutcome.inferMs,
          cacheHit: embedOutcome.cacheHit,
        },
        startMs,
      ),
    };
  }
  const vectors = indexData.data.vectors;
  const hideNsfw = constraintRequest.hideNsfw !== false;
  const rawTokenCount = normalizedQuery.split(" ").filter(Boolean).length;
  const applyTaxonomyBoost =
    rawTokenCount >= 2 && topLexicalScore < EXACT_LEXICAL_PIN_THRESHOLD;

  const hintGenres = new Set(
    (softIntentHints?.genres ?? [])
      .map((g) => canonicalizeCatalogToken("genre", g)?.id ?? g.trim().toLowerCase())
      .filter(Boolean),
  );
  const hintFormats = new Set(
    (softIntentHints?.formats ?? [])
      .map((f) => canonicalizeCatalogToken("format", f)?.id ?? f.trim().toLowerCase())
      .filter(Boolean),
  );
  const hintStatuses = new Set(
    (softIntentHints?.statuses ?? [])
      .map((s) => canonicalizeCatalogToken("status", s)?.id ?? s.trim().toLowerCase())
      .filter(Boolean),
  );
  const hintWeightTotal =
    hintGenres.size + (hintFormats.size > 0 ? 1 : 0) + (hintStatuses.size > 0 ? 1 : 0);

  const eligibleIndices = new Set(eligible.map((item) => item.index));
  const scored: Array<{ workId: string; raw: number; eff: number }> = [];
  let bgSumRaw = 0;
  let bgSumSqRaw = 0;
  let bgCount = 0;
  let maxRaw = -Infinity;

  for (const item of indexData.prepared) {
    const isSafeBg = !hideNsfw || (!item.entry.isNsfw && item.entry.contentRating.trim().toLowerCase() === "safe");
    const isElig = eligibleIndices.has(item.index);
    if (!isSafeBg && !isElig) continue;

    const raw = dotInt8WithFloat(qVec, vectors, item.index * dims, dims);
    if (isSafeBg) {
      bgSumRaw += raw;
      bgSumSqRaw += raw * raw;
      bgCount += 1;
    }
    if (isElig) {
      if (raw > maxRaw) maxRaw = raw;
      const boost =
        applyTaxonomyBoost && item.entry.taxonomyKnown && item.canonicalGenres.size > 0
          ? SEMANTIC_VERIFIED_TAXONOMY_BOOST
          : 0;
      let matchedHintWeight = 0;
      if (hintWeightTotal > 0) {
        if (item.entry.taxonomyKnown) {
          for (const hg of hintGenres) {
            if (item.canonicalGenres.has(hg)) matchedHintWeight += 1;
          }
        }
        if (hintFormats.size > 0 && item.canonicalFormat && hintFormats.has(item.canonicalFormat)) {
          matchedHintWeight += 1;
        }
        if (hintStatuses.size > 0 && item.canonicalStatus && hintStatuses.has(item.canonicalStatus)) {
          matchedHintWeight += 1;
        }
      }
      const softIntentBoost =
        hintWeightTotal > 0
          ? SEMANTIC_SOFT_INTENT_MAX_BOOST * (matchedHintWeight / hintWeightTotal)
          : 0;
      scored.push({
        workId: item.entry.workId,
        raw,
        eff: raw + boost + softIntentBoost,
      });
    }
  }

  scored.sort((a, b) => b.eff - a.eff || b.raw - a.raw || a.workId.localeCompare(b.workId));

  const bgMean = bgCount > 0 ? bgSumRaw / bgCount : 0;
  const bgVariance = bgCount > 0 ? Math.max(0, bgSumSqRaw / bgCount - bgMean * bgMean) : 0;
  const bgStd = Math.sqrt(Math.max(1e-9, bgVariance));
  const zScore =
    bgCount >= SEMANTIC_MIN_ELIGIBLE_FOR_Z
      ? (maxRaw - bgMean) / bgStd
      : null;

  const thresholds =
    testIndexOverride && testIndexOverride.data.modelId !== activeProfile.modelId
      ? {
          strongAbs: SEMANTIC_STRONG_ABS_SCORE,
          minAbs: SEMANTIC_MIN_ABS_SCORE,
          minZ: SEMANTIC_MIN_Z_SCORE,
        }
      : activeProfile.thresholds;

  const passesAbstention =
    bgCount >= SEMANTIC_MIN_ELIGIBLE_FOR_Z
      ? maxRaw >= thresholds.strongAbs ||
        (maxRaw >= thresholds.minAbs && (zScore ?? 0) >= thresholds.minZ)
      : maxRaw >= thresholds.minAbs;

  if (!passesAbstention) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          abstained: true,
          degraded: false,
          ...corpusContext,
          reason: "low-confidence",
          eligibleCount: eligible.length,
          topScore: Number(maxRaw.toFixed(4)),
          zScore: zScore !== null ? Number(zScore.toFixed(2)) : null,
          inferMs: embedOutcome.inferMs,
          cacheHit: embedOutcome.cacheHit,
        },
        startMs,
      ),
    };
  }

  const pageSize = baseResult.pageSize || 24;
  const candidateLimit = Math.min(pageSize, SEMANTIC_MAX_HYDRATE);
  const topCandidates = scored.slice(0, candidateLimit);

  const pinnedItems: CatalogQueryItem[] = [];
  const pinnedIds = new Set<string>();
  const unpinnedLexical: CatalogQueryItem[] = [];
  const baseLexicalMap = new Map<string, CatalogQueryItem>();
  const baseLexicalRank = new Map<string, number>();
  const basePopOrder = new Map<string, number>();
  const hasLexicalQuery = Boolean(catalogRequest.q?.trim());

  for (let idx = 0; idx < baseResult.items.length; idx += 1) {
    const item = baseResult.items[idx];
    baseLexicalMap.set(item.workId, item);
    basePopOrder.set(item.workId, idx);
    if ((item.relevanceScore ?? 0) >= EXACT_LEXICAL_PIN_THRESHOLD) {
      pinnedItems.push(item);
      pinnedIds.add(item.workId);
    } else {
      // Only assign lexical RRF rank when an actual lexical query ran; otherwise
      // `baseResult.items` are popularity-sorted filter results and must not drown semantic matches.
      if (hasLexicalQuery && (item.relevanceScore ?? 0) > 0) {
        baseLexicalRank.set(item.workId, unpinnedLexical.length + 1);
      }
      unpinnedLexical.push(item);
    }
  }

  const missingIds: string[] = [];
  const semanticRankMap = new Map<string, { rank: number; eff: number; raw: number }>();
  for (let i = 0; i < scored.length; i += 1) {
    const cand = scored[i];
    if (pinnedIds.has(cand.workId)) continue;
    semanticRankMap.set(cand.workId, { rank: i + 1, eff: cand.eff, raw: cand.raw });
    if (i < topCandidates.length && !baseLexicalMap.has(cand.workId)) {
      missingIds.push(cand.workId);
    }
  }

  const hydratedMap = new Map<string, CatalogQueryItem>();
  if (missingIds.length > 0) {
    try {
      const hydration = await hydrateWorkIds(missingIds);
      if (!hydration.available) {
        return {
          result: baseResult,
          semantic: makeDiag(
            {
              enabled: true,
              degraded: true,
              ...corpusContext,
              reason: `hydration-unavailable:${hydration.reason ?? "error"}`,
              eligibleCount: eligible.length,
              candidateCount: topCandidates.length,
              topScore: Number(maxRaw.toFixed(4)),
              zScore: zScore !== null ? Number(zScore.toFixed(2)) : null,
              inferMs: embedOutcome.inferMs,
              cacheHit: embedOutcome.cacheHit,
            },
            startMs,
          ),
        };
      }
      for (const hItem of hydration.items) {
        hydratedMap.set(hItem.workId, hItem);
      }
    } catch {
      return {
        result: baseResult,
        semantic: makeDiag(
          {
            enabled: true,
            degraded: true,
            ...corpusContext,
            reason: "hydration-error",
            eligibleCount: eligible.length,
            candidateCount: topCandidates.length,
            topScore: Number(maxRaw.toFixed(4)),
            zScore: zScore !== null ? Number(zScore.toFixed(2)) : null,
            inferMs: embedOutcome.inferMs,
            cacheHit: embedOutcome.cacheHit,
          },
          startMs,
        ),
      };
    }
  }

  const unpinnedPool = new Map<string, CatalogQueryItem>();
  for (const lexItem of unpinnedLexical) {
    unpinnedPool.set(lexItem.workId, lexItem);
  }
  for (const [wid, hItem] of hydratedMap.entries()) {
    if (!pinnedIds.has(wid)) {
      unpinnedPool.set(wid, hItem);
    }
  }

  const scoredUnpinned = Array.from(unpinnedPool.values()).map((item) => {
    const lexRank = baseLexicalRank.get(item.workId);
    const semInfo = semanticRankMap.get(item.workId);
    const rrf =
      (lexRank !== undefined ? 1 / (SEMANTIC_RRF_K + lexRank) : 0) +
      (semInfo !== undefined ? 1 / (SEMANTIC_RRF_K + semInfo.rank) : 0);
    return {
      item,
      rrf,
      semEff: semInfo?.eff ?? -Infinity,
      lexRank: lexRank ?? Number.POSITIVE_INFINITY,
      popOrder: basePopOrder.get(item.workId) ?? Number.POSITIVE_INFINITY,
    };
  });

  scoredUnpinned.sort(
    (a, b) =>
      b.rrf - a.rrf ||
      b.semEff - a.semEff ||
      a.lexRank - b.lexRank ||
      a.popOrder - b.popOrder ||
      a.item.workId.localeCompare(b.item.workId),
  );

  const mergedAll = [...pinnedItems, ...scoredUnpinned.map((entry) => entry.item)];
  if (mergedAll.length === 0) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          ...corpusContext,
          reason: "no-hydrated-matches",
          eligibleCount: eligible.length,
          candidateCount: topCandidates.length,
          topScore: Number(maxRaw.toFixed(4)),
          zScore: zScore !== null ? Number(zScore.toFixed(2)) : null,
          inferMs: embedOutcome.inferMs,
          cacheHit: embedOutcome.cacheHit,
        },
        startMs,
      ),
    };
  }

  const finalItems = mergedAll.slice(0, pageSize);
  const addedCount = finalItems.filter((it) => !baseLexicalMap.has(it.workId)).length;
  const reordered =
    finalItems.length !== baseResult.items.length ||
    finalItems.some((it, idx) => it.workId !== baseResult.items[idx]?.workId);

  const addedTotalCount = scoredUnpinned.filter((s) => !baseLexicalMap.has(s.item.workId)).length;
  const totalMatched =
    baseResult.totalMatched === 0
      ? mergedAll.length
      : Math.max(baseResult.totalMatched + addedTotalCount, mergedAll.length);

  const nextResult: CatalogQueryResult = {
    ...baseResult,
    items: finalItems,
    totalMatched,
    hasNextPage: baseResult.hasNextPage || mergedAll.length > pageSize,
    emptyReason: finalItems.length > 0 ? null : baseResult.emptyReason,
  };

  return {
    result: nextResult,
    semantic: makeDiag(
      {
        enabled: true,
        applied: true,
        abstained: false,
        degraded: false,
        ...corpusContext,
        reason: "applied",
        eligibleCount: eligible.length,
        candidateCount: topCandidates.length,
        hydratedCount: hydratedMap.size,
        addedCount,
        reordered,
        topScore: Number(maxRaw.toFixed(4)),
        zScore: zScore !== null ? Number(zScore.toFixed(2)) : null,
        inferMs: embedOutcome.inferMs,
        cacheHit: embedOutcome.cacheHit,
      },
      startMs,
    ),
  };
}
