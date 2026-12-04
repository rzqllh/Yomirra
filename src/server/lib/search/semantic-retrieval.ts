import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  canonicalizeCatalogToken,
  normalizeQueryTaxonomy,
  type CatalogQueryItem,
  type CatalogQueryRequest,
  type CatalogQueryResult,
} from "@/shared/catalog/catalog-query-engine";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import {
  dotInt8WithFloat,
  embedSemanticQuery,
  isSemanticModelEnabled,
  SEMANTIC_MODEL_DIMS,
  SEMANTIC_MODEL_ID,
} from "./semantic-model";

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
  reason: string;
  modelId: string;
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
let loadingIndexPromise: Promise<CachedPreparedIndex | null> | null = null;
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
  loadingIndexPromise = null;
  testIndexOverride = null;
}

export async function loadSemanticIndex(): Promise<CachedPreparedIndex | null> {
  if (testIndexOverride) return testIndexOverride;
  if (cachedIndex) return cachedIndex;
  if (loadingIndexPromise) return loadingIndexPromise;

  loadingIndexPromise = (async () => {
    try {
      const metaPath =
        process.env.YOMIRRA_SEMANTIC_META_PATH?.trim() ||
        join(process.cwd(), "data", "semantic", "embeddings-v1.json");
      const binPath =
        process.env.YOMIRRA_SEMANTIC_BIN_PATH?.trim() ||
        join(process.cwd(), "data", "semantic", "embeddings-v1.bin");

      const [metaRaw, binBuf] = await Promise.all([readFile(metaPath, "utf8"), readFile(binPath)]);
      const meta = JSON.parse(metaRaw) as Partial<SemanticIndexData>;
      if (
        !meta ||
        meta.dims !== SEMANTIC_MODEL_DIMS ||
        meta.verifiedMetadataOnly !== true ||
        meta.unverifiedSynopsisCount !== 0 ||
        !Array.isArray(meta.entries)
      ) {
        return null;
      }
      if (binBuf.byteLength !== meta.entries.length * SEMANTIC_MODEL_DIMS) {
        return null;
      }
      const vectors = new Int8Array(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength);
      const data: SemanticIndexData = {
        modelId: typeof meta.modelId === "string" ? meta.modelId : SEMANTIC_MODEL_ID,
        dims: SEMANTIC_MODEL_DIMS,
        verifiedMetadataOnly: true,
        unverifiedSynopsisCount: 0,
        safeOnly: meta.safeOnly === true,
        snapshotId: typeof meta.snapshotId === "string" ? meta.snapshotId : "",
        entries: meta.entries,
        vectors,
      };
      cachedIndex = prepareEntries(data);
      return cachedIndex;
    } catch {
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
  return {
    applied: false,
    abstained: false,
    modelId: SEMANTIC_MODEL_ID,
    eligibleCount: 0,
    candidateCount: 0,
    hydratedCount: 0,
    addedCount: 0,
    reordered: false,
    topScore: null,
    zScore: null,
    inferMs: 0,
    totalMs: Number((performance.now() - startMs).toFixed(2)),
    cacheHit: false,
    ...partial,
  };
}

export async function augmentCatalogResultWithSemanticRetrieval(params: {
  rawQuery: string;
  catalogRequest: CatalogQueryRequest;
  hardConstraintRequest?: CatalogQueryRequest;
  softIntentHints?: {
    genres?: readonly string[];
    formats?: readonly string[];
    statuses?: readonly string[];
  };
  baseResult: CatalogQueryResult;
  hydrateWorkIds: HydrateWorkIdsFn;
  timeoutMs?: number;
}): Promise<SemanticAugmentResult> {
  const startMs = performance.now();
  const {
    rawQuery,
    catalogRequest,
    hardConstraintRequest,
    softIntentHints,
    baseResult,
    hydrateWorkIds,
    timeoutMs,
  } = params;
  const constraintRequest = hardConstraintRequest ?? catalogRequest;
  const enabled = isSemanticModelEnabled();

  if (!enabled) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: false, reason: "disabled" }, startMs),
    };
  }

  const trimmedRaw = rawQuery.trim();
  const normalizedQuery = normalizeTitle(trimmedRaw);
  if (normalizedQuery.length < 2) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, abstained: true, reason: "short-query" }, startMs),
    };
  }

  if (isObfuscatedNoiseQuery(normalizedQuery)) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, abstained: true, reason: "abstained-noise" }, startMs),
    };
  }

  if ((catalogRequest.page ?? 1) !== 1 || (catalogRequest.sort && catalogRequest.sort !== "relevance")) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, reason: "skipped-non-relevance-or-page" }, startMs),
    };
  }

  if (baseResult.emptyReason === "unsupported-filters") {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, reason: "unsupported-filters" }, startMs),
    };
  }

  const indexData = await loadSemanticIndex();
  if (!indexData) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, reason: "index-unavailable" }, startMs),
    };
  }

  const eligible = filterEligibleEntries(indexData.prepared, constraintRequest);
  if (eligible.length === 0) {
    return {
      result: baseResult,
      semantic: makeDiag({ enabled: true, reason: "no-eligible-candidates", eligibleCount: 0 }, startMs),
    };
  }

  const embedOutcome = await embedSemanticQuery(trimmedRaw, timeoutMs !== undefined ? { timeoutMs } : {});
  if (!embedOutcome.ok) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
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
  const vectors = indexData.data.vectors;
  const hideNsfw = constraintRequest.hideNsfw !== false;
  const topLexicalScore = baseResult.items.reduce(
    (max, item) => Math.max(max, item.relevanceScore ?? 0),
    0,
  );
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

  const passesAbstention =
    bgCount >= SEMANTIC_MIN_ELIGIBLE_FOR_Z
      ? maxRaw >= SEMANTIC_STRONG_ABS_SCORE ||
        (maxRaw >= SEMANTIC_MIN_ABS_SCORE && (zScore ?? 0) >= SEMANTIC_MIN_Z_SCORE)
      : maxRaw >= SEMANTIC_MIN_ABS_SCORE;

  if (!passesAbstention) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
          abstained: true,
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

  for (const item of baseResult.items) {
    baseLexicalMap.set(item.workId, item);
    if ((item.relevanceScore ?? 0) >= EXACT_LEXICAL_PIN_THRESHOLD) {
      pinnedItems.push(item);
      pinnedIds.add(item.workId);
    } else {
      baseLexicalRank.set(item.workId, unpinnedLexical.length + 1);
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
    };
  });

  scoredUnpinned.sort(
    (a, b) =>
      b.rrf - a.rrf ||
      b.semEff - a.semEff ||
      a.lexRank - b.lexRank ||
      a.item.workId.localeCompare(b.item.workId),
  );

  const mergedAll = [...pinnedItems, ...scoredUnpinned.map((entry) => entry.item)];
  if (mergedAll.length === 0) {
    return {
      result: baseResult,
      semantic: makeDiag(
        {
          enabled: true,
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
