import { hasSensitiveGenre } from "@/shared/sources/content-genre-policy";
import {
  canonicalizeFilterValue,
  similarity,
  type SearchTagCategory,
} from "@/shared/lib/search-intelligence";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import type { ExternalWorkIds, MangaItem } from "@/shared/sources/source-types";

export type BindingConfidence = "CONFIRMED" | "HIGH_CONFIDENCE" | "UNVERIFIED";

export type CatalogContentRating = NonNullable<MangaItem["contentRating"]>;

export type CatalogSort = "relevance" | "popular" | "latest" | "title";

export type CatalogSurface = "jelajah" | "cari" | "beranda" | "populer";

export type CatalogEmptyReason =
  | "no-matches"
  | "unsupported-filters"
  | "adult-restricted"
  | "unknown-taxonomy-excluded"
  | "sources-unavailable";

export interface CatalogWorkRecord {
  workId: string;
  title: string;
  aliases: string[];
  authors: string[];
  format?: string;
  status?: string;
  contentRating: CatalogContentRating;
  isNsfw: boolean;
  /** Optional so `undefined` strictly represents unknown taxonomy (Q13). */
  genres?: string[];
  /** Verified synopsis only — never unverified `description`. */
  synopsisVerified?: string;
  popularScore?: number;
  latestChapterAt?: string | number | null;
  chapterCount?: number;
  externalWorkIds?: ExternalWorkIds;
}

export interface CatalogSourceBinding {
  bindingId: string;
  workId: string;
  sourceId: string;
  sourceMangaId: string;
  confidence: BindingConfidence;
  language?: string;
  isAvailable: boolean;
  coverUrl?: string;
  latestChapterLabel?: string;
  updatedAt?: string | number;
  isNsfw?: boolean;
  contentRating?: CatalogContentRating;
}

export interface CatalogSourceStatus {
  status: string;
  degraded?: boolean;
}

export interface CatalogSnapshot {
  snapshotId: string;
  works: readonly CatalogWorkRecord[];
  bindings: readonly CatalogSourceBinding[];
  sourceStatus?: Readonly<Record<string, CatalogSourceStatus>>;
}

export interface CatalogQueryRequest {
  q?: string;
  sources?: readonly string[];
  genres?: readonly string[];
  genreMode?: "and" | "or";
  genreExcludeMode?: "and" | "or";
  excludedGenres?: readonly string[];
  formats?: readonly string[];
  statuses?: readonly string[];
  languages?: readonly string[];
  preferredLanguages?: readonly string[];
  hideNsfw?: boolean;
  sort?: CatalogSort;
  page?: number;
  pageSize?: number;
  surface?: CatalogSurface;
  onlyAvailable?: boolean;
  preferAvailable?: boolean;
  unsupportedFilters?: readonly string[];
  /** Internal-only work ID scope filter (never expose on public HTTP schema). */
  workIds?: readonly string[];
}

export interface CatalogFacetOption {
  id: string;
  label: string;
  count: number;
}

export interface CatalogFacets {
  genres: CatalogFacetOption[];
  formats: CatalogFacetOption[];
  statuses: CatalogFacetOption[];
}

export interface CatalogQueryItem {
  workId: string;
  title: string;
  aliases: string[];
  authors: string[];
  format?: string;
  status?: string;
  contentRating: CatalogContentRating;
  isNsfw: boolean;
  genres?: string[];
  synopsisVerified?: string;
  popularScore?: number;
  latestChapterAt?: string | number | null;
  chapterCount?: number;
  externalWorkIds?: ExternalWorkIds;
  primaryBinding: CatalogSourceBinding | null;
  bindingConfidence: BindingConfidence | null;
  bindings: CatalogSourceBinding[];
  isAvailable: boolean;
  availability: "available" | "unavailable";
  relevanceScore?: number;
}

export interface CatalogQueryResult {
  snapshotId: string;
  items: CatalogQueryItem[];
  facets: CatalogFacets;
  page: number;
  pageSize: number;
  totalMatched: number;
  hasNextPage: boolean;
  degradedSources: string[];
  emptyReason: CatalogEmptyReason | null;
  appliedQuery: {
    q: string;
    sources: string[];
    genres: string[];
    genreMode: "and" | "or";
    excludedGenres: string[];
    formats: string[];
    statuses: string[];
    languages: string[];
    hideNsfw: boolean;
    sort: CatalogSort;
  };
}

export interface CatalogParityReport {
  legacyCount: number;
  catalogCount: number;
  catalogTotalMatched: number;
  topWorkOverlap: number;
  topWorkOverlapCount: number;
  excludedLeaksDetected: number;
  legacyExcludedLeaks: number;
  catalogExcludedLeaks: number;
  unknownTaxonomyLeaksDetected: number;
  legacyUnknownTaxonomyLeaks: number;
  catalogUnknownTaxonomyLeaks: number;
  paginationMismatch: boolean;
  divergenceSummary: string;
  divergences: string[];
}

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;
const CONFIDENCE_WEIGHT: Record<BindingConfidence, number> = {
  CONFIRMED: 3,
  HIGH_CONFIDENCE: 2,
  UNVERIFIED: 1,
};
const RATING_ORDER: Record<CatalogContentRating, number> = {
  unknown: 0,
  safe: 1,
  suggestive: 2,
  erotica: 3,
  pornographic: 4,
};
const UNAVAILABLE_SOURCE_STATUSES = new Set(["unavailable", "offline", "disabled", "down"]);
const DEGRADED_SOURCE_STATUSES = new Set([
  "degraded",
  "slow",
  "partial",
  "unavailable",
  "offline",
  "disabled",
  "down",
  "error",
]);

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!values?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeFacetLabel(category: SearchTagCategory, id: string, raw: string): string {
  const canonical = canonicalizeFilterValue(category, raw, raw);
  const trimmed = raw.trim();
  if (canonical.label !== trimmed && canonical.id === id) {
    return canonical.label;
  }
  if (!trimmed) return id;
  if (trimmed === trimmed.toUpperCase() || trimmed === trimmed.toLowerCase()) {
    return trimmed
      .toLowerCase()
      .replace(/[-_]+/g, " ")
      .replace(/\b([a-z])/g, (char) => char.toUpperCase());
  }
  return trimmed;
}

export function canonicalizeCatalogToken(
  category: SearchTagCategory,
  raw: string | undefined | null,
): { id: string; label: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const norm = normalizeTitle(trimmed);
  if (!norm || norm === "unknown") return null;
  const canonical = canonicalizeFilterValue(category, trimmed, trimmed);
  const id = canonical.id.trim().toLowerCase();
  if (!id || id === "unknown") return null;
  return {
    id,
    label: normalizeFacetLabel(category, id, canonical.label || trimmed),
  };
}

function parseTimestampMs(value: string | number | null | undefined): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : -Infinity;
  }
  if (typeof value === "string" && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+$/.test(value.trim())) return asNumber;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  }
  return -Infinity;
}

function normalizeLanguageCode(lang: string | undefined): string {
  return typeof lang === "string" ? lang.trim().toLowerCase() : "";
}

function matchesRequestedLanguage(bindingLang: string | undefined, requested: readonly string[]): boolean {
  if (requested.length === 0) return true;
  const normBinding = normalizeLanguageCode(bindingLang);
  if (!normBinding || normBinding === "unknown") return false;
  const baseBinding = normBinding.split("-")[0];
  return requested.some((target) => {
    const normTarget = target.toLowerCase();
    const baseTarget = normTarget.split("-")[0];
    return normBinding === normTarget || baseBinding === normTarget || normBinding === baseTarget;
  });
}

function languagePreferenceIndex(bindingLang: string | undefined, prefs: readonly string[]): number {
  if (prefs.length === 0) return 0;
  const normBinding = normalizeLanguageCode(bindingLang);
  if (!normBinding) return Number.POSITIVE_INFINITY;
  const baseBinding = normBinding.split("-")[0];
  for (let i = 0; i < prefs.length; i++) {
    const pref = prefs[i].toLowerCase();
    if (normBinding === pref || baseBinding === pref || normBinding.split("-")[0] === pref.split("-")[0]) {
      return i;
    }
  }
  return Number.POSITIVE_INFINITY;
}

function isSourceDown(statusEntry: CatalogSourceStatus | undefined): boolean {
  if (!statusEntry) return false;
  return UNAVAILABLE_SOURCE_STATUSES.has(statusEntry.status.trim().toLowerCase());
}

function isBindingSafe(binding: CatalogSourceBinding): boolean {
  if (binding.isNsfw === true) return false;
  if (binding.contentRating !== undefined && binding.contentRating !== "safe") return false;
  return true;
}

export function isWorkSafe(work: Pick<CatalogWorkRecord, "contentRating" | "isNsfw" | "genres">): boolean {
  return work.contentRating === "safe" && work.isNsfw !== true && !hasSensitiveGenre(work.genres);
}

export function computeLexicalRelevance(query: string, work: Pick<CatalogWorkRecord, "title" | "aliases" | "authors">): number {
  const nq = normalizeTitle(query);
  if (!nq) return 0;

  const queryTokens = nq.split(" ").filter(Boolean);
  let best = 0;

  const scoreField = (
    raw: string | undefined,
    exactWeight: number,
    prefixWeight: number,
    containsWeight: number,
    tokenWeight: number,
  ) => {
    const norm = normalizeTitle(raw ?? "");
    if (!norm) return;
    if (norm === nq) {
      best = Math.max(best, exactWeight);
      return;
    }
    if (norm.startsWith(nq)) {
      best = Math.max(best, prefixWeight);
      return;
    }
    if (norm.includes(nq)) {
      best = Math.max(best, containsWeight);
      return;
    }
    if (queryTokens.length > 1) {
      const fieldTokens = new Set(norm.split(" ").filter(Boolean));
      if (queryTokens.every((token) => fieldTokens.has(token) || norm.includes(token))) {
        best = Math.max(best, tokenWeight);
        return;
      }
    }
    if (nq.length >= 5 && Math.min(nq.length, norm.length) / Math.max(nq.length, norm.length) >= 0.84) {
      const sim = similarity(nq, norm);
      if (sim >= 0.84) {
        best = Math.max(best, Number((0.65 * sim).toFixed(6)));
      }
    }
  };

  scoreField(work.title, 1.0, 0.92, 0.84, 0.78);
  for (const alias of work.aliases) {
    scoreField(alias, 0.97, 0.89, 0.8, 0.74);
  }
  for (const author of work.authors) {
    scoreField(author, 0.94, 0.87, 0.78, 0.72);
  }

  return best;
}

function mergeDuplicateWorks(existing: CatalogWorkRecord, incoming: CatalogWorkRecord): CatalogWorkRecord {
  const aliases = dedupeStrings([...existing.aliases, ...incoming.aliases]);
  const authors = dedupeStrings([...existing.authors, ...incoming.authors]);
  const isNsfw = existing.isNsfw || incoming.isNsfw;
  const contentRating =
    RATING_ORDER[existing.contentRating] >= RATING_ORDER[incoming.contentRating]
      ? existing.contentRating
      : incoming.contentRating;

  let genres = existing.genres;
  if (!Array.isArray(genres) && Array.isArray(incoming.genres)) {
    genres = [...incoming.genres];
  } else if (Array.isArray(genres) && Array.isArray(incoming.genres)) {
    genres = dedupeStrings([...genres, ...incoming.genres]);
  }

  const popularScore =
    typeof existing.popularScore === "number" && Number.isFinite(existing.popularScore)
      ? typeof incoming.popularScore === "number" && Number.isFinite(incoming.popularScore)
        ? Math.max(existing.popularScore, incoming.popularScore)
        : existing.popularScore
      : incoming.popularScore;

  const existingLatest = parseTimestampMs(existing.latestChapterAt);
  const incomingLatest = parseTimestampMs(incoming.latestChapterAt);
  const latestChapterAt =
    incomingLatest > existingLatest ? incoming.latestChapterAt : existing.latestChapterAt;

  const chapterCount =
    typeof existing.chapterCount === "number" && Number.isFinite(existing.chapterCount)
      ? typeof incoming.chapterCount === "number" && Number.isFinite(incoming.chapterCount)
        ? Math.max(existing.chapterCount, incoming.chapterCount)
        : existing.chapterCount
      : incoming.chapterCount;

  return {
    workId: existing.workId,
    title: existing.title || incoming.title,
    aliases,
    authors,
    format: existing.format ?? incoming.format,
    status: existing.status ?? incoming.status,
    contentRating,
    isNsfw,
    ...(genres !== undefined ? { genres } : {}),
    ...(existing.synopsisVerified ?? incoming.synopsisVerified
      ? { synopsisVerified: existing.synopsisVerified ?? incoming.synopsisVerified }
      : {}),
    ...(popularScore !== undefined ? { popularScore } : {}),
    ...(latestChapterAt !== undefined ? { latestChapterAt } : {}),
    ...(chapterCount !== undefined ? { chapterCount } : {}),
    ...(existing.externalWorkIds || incoming.externalWorkIds
      ? { externalWorkIds: { ...incoming.externalWorkIds, ...existing.externalWorkIds } }
      : {}),
  };
}

function sanitizeWorkRecord(raw: CatalogWorkRecord): CatalogWorkRecord {
  // Never copy unverified `description` properties even if present at runtime.
  return {
    workId: raw.workId,
    title: raw.title,
    aliases: dedupeStrings(raw.aliases),
    authors: dedupeStrings(raw.authors),
    ...(typeof raw.format === "string" && raw.format.trim() ? { format: raw.format.trim() } : {}),
    ...(typeof raw.status === "string" && raw.status.trim() ? { status: raw.status.trim() } : {}),
    contentRating:
      raw.contentRating && Object.hasOwn(RATING_ORDER, raw.contentRating)
        ? raw.contentRating
        : "unknown",
    isNsfw: raw.isNsfw === true,
    ...(Array.isArray(raw.genres)
      ? { genres: dedupeStrings(raw.genres) }
      : {}),
    ...(typeof raw.synopsisVerified === "string" && raw.synopsisVerified.trim()
      ? { synopsisVerified: raw.synopsisVerified.trim() }
      : {}),
    ...(typeof raw.popularScore === "number" && Number.isFinite(raw.popularScore)
      ? { popularScore: raw.popularScore }
      : {}),
    ...(raw.latestChapterAt !== undefined ? { latestChapterAt: raw.latestChapterAt } : {}),
    ...(typeof raw.chapterCount === "number" && Number.isFinite(raw.chapterCount)
      ? { chapterCount: raw.chapterCount }
      : {}),
    ...(raw.externalWorkIds ? { externalWorkIds: raw.externalWorkIds } : {}),
  };
}

export function compareBindings(
  a: CatalogSourceBinding,
  b: CatalogSourceBinding,
  sourceStatus: Readonly<Record<string, CatalogSourceStatus>> | undefined,
  langPrefs: readonly string[],
): number {
  const confDiff = (CONFIDENCE_WEIGHT[b.confidence] ?? 0) - (CONFIDENCE_WEIGHT[a.confidence] ?? 0);
  if (confDiff !== 0) return confDiff;

  const aAvail = a.isAvailable && !isSourceDown(sourceStatus?.[a.sourceId]) ? 1 : 0;
  const bAvail = b.isAvailable && !isSourceDown(sourceStatus?.[b.sourceId]) ? 1 : 0;
  if (bAvail !== aAvail) return bAvail - aAvail;

  const langDiff =
    languagePreferenceIndex(a.language, langPrefs) -
    languagePreferenceIndex(b.language, langPrefs);
  if (langDiff !== 0) return langDiff;

  const updatedDiff = parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt);
  if (updatedDiff !== 0) return updatedDiff;

  const sourceDiff = a.sourceId.localeCompare(b.sourceId);
  if (sourceDiff !== 0) return sourceDiff;

  return a.bindingId.localeCompare(b.bindingId);
}

interface NormalizedWorkTaxonomy {
  genreIds: Set<string>;
  genreOptions: Array<{ id: string; label: string }>;
  genresKnown: boolean;
  formatOption: { id: string; label: string } | null;
  statusOption: { id: string; label: string } | null;
}

function extractWorkTaxonomy(work: CatalogWorkRecord): NormalizedWorkTaxonomy {
  let genresKnown = Array.isArray(work.genres);
  const genreMap = new Map<string, string>();
  if (genresKnown && work.genres) {
    let sawRawNonEmpty = false;
    for (const rawGenre of work.genres) {
      if (typeof rawGenre !== "string" || !rawGenre.trim()) continue;
      sawRawNonEmpty = true;
      const canonical = canonicalizeCatalogToken("genre", rawGenre);
      if (!canonical) continue;
      if (!genreMap.has(canonical.id)) {
        genreMap.set(canonical.id, canonical.label);
      }
    }
    // If an array contained solely an `"unknown"` sentinel, treat genres as unknown.
    if (sawRawNonEmpty && genreMap.size === 0) {
      genresKnown = false;
    }
  }

  return {
    genreIds: new Set(genreMap.keys()),
    genreOptions: Array.from(genreMap.entries(), ([id, label]) => ({ id, label })),
    genresKnown,
    formatOption: canonicalizeCatalogToken("format", work.format),
    statusOption: canonicalizeCatalogToken("status", work.status),
  };
}

export function normalizeQueryTaxonomy(request: CatalogQueryRequest) {
  const includeGenreIds: string[] = [];
  const excludeGenreIds: string[] = [];
  const seenInclude = new Set<string>();
  const seenExclude = new Set<string>();

  for (const raw of request.genres ?? []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const isNegated = trimmed.startsWith("-") || trimmed.startsWith("!");
    const token = isNegated ? trimmed.slice(1) : trimmed;
    const canonical = canonicalizeCatalogToken("genre", token);
    if (!canonical) continue;
    if (isNegated) {
      if (!seenExclude.has(canonical.id)) {
        seenExclude.add(canonical.id);
        excludeGenreIds.push(canonical.id);
      }
    } else if (!seenInclude.has(canonical.id)) {
      seenInclude.add(canonical.id);
      includeGenreIds.push(canonical.id);
    }
  }

  for (const raw of request.excludedGenres ?? []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().replace(/^[-!]+/, "");
    const canonical = canonicalizeCatalogToken("genre", trimmed);
    if (!canonical || seenExclude.has(canonical.id)) continue;
    seenExclude.add(canonical.id);
    excludeGenreIds.push(canonical.id);
  }

  const formatIds: string[] = [];
  const seenFormats = new Set<string>();
  for (const raw of request.formats ?? []) {
    const canonical = canonicalizeCatalogToken("format", raw);
    if (!canonical || seenFormats.has(canonical.id)) continue;
    seenFormats.add(canonical.id);
    formatIds.push(canonical.id);
  }

  const statusIds: string[] = [];
  const seenStatuses = new Set<string>();
  for (const raw of request.statuses ?? []) {
    const canonical = canonicalizeCatalogToken("status", raw);
    if (!canonical || seenStatuses.has(canonical.id)) continue;
    seenStatuses.add(canonical.id);
    statusIds.push(canonical.id);
  }

  return {
    includeGenreIds,
    excludeGenreIds,
    formatIds,
    statusIds,
  };
}

interface EvaluatedWork {
  work: CatalogWorkRecord;
  taxonomy: NormalizedWorkTaxonomy;
  bindings: CatalogSourceBinding[];
  primaryBinding: CatalogSourceBinding | null;
  isAvailable: boolean;
  relevanceScore: number;
  bindingQuality: number;
  latestChapterAtMs: number;
}

function bindingQualityScore(binding: CatalogSourceBinding | null, availableCount: number): number {
  if (!binding) return 0;
  return (
    CONFIDENCE_WEIGHT[binding.confidence] * 100 +
    (binding.isAvailable ? 10 : 0) +
    Math.min(9, availableCount)
  );
}

/**
 * Pure, deterministic, side-effect-free Unified Catalog query engine (Q1-Q15).
 */
export function runCatalogQuery(
  snapshot: CatalogSnapshot,
  request: CatalogQueryRequest = {},
): CatalogQueryResult {
  const hideNsfw = request.hideNsfw !== false;
  const q = typeof request.q === "string" ? request.q.trim() : "";
  const genreMode = request.genreMode === "or" ? "or" : "and";
  const genreExcludeMode = request.genreExcludeMode === "and" ? "and" : "or";
  const sort: CatalogSort = request.sort ?? (q ? "relevance" : "popular");
  const page =
    typeof request.page === "number" && Number.isInteger(request.page) && request.page >= 1
      ? request.page
      : 1;
  const pageSize =
    typeof request.pageSize === "number" && Number.isInteger(request.pageSize) && request.pageSize >= 1
      ? Math.min(MAX_PAGE_SIZE, request.pageSize)
      : DEFAULT_PAGE_SIZE;

  const requestedSources = dedupeStrings(request.sources).map((s) => s.toLowerCase());
  const requestedLanguages = dedupeStrings(request.languages).map((l) => l.toLowerCase());
  const preferredLanguages = dedupeStrings(
    requestedLanguages.length > 0 ? requestedLanguages : request.preferredLanguages,
  ).map((l) => l.toLowerCase());

  const { includeGenreIds, excludeGenreIds, formatIds, statusIds } = normalizeQueryTaxonomy(request);
  const preferAvailable = request.preferAvailable ?? request.surface === "jelajah";
  const onlyAvailable = request.onlyAvailable === true;
  const hasExplicitWorkIds = request.workIds !== undefined;
  const requestedWorkIds = dedupeStrings(request.workIds).slice(0, MAX_PAGE_SIZE);
  const requestedWorkIdSet = hasExplicitWorkIds ? new Set(requestedWorkIds) : null;

  // Deduplicate works by workId without overwriting valid fields with weaker/null data.
  const worksById = new Map<string, CatalogWorkRecord>();
  for (const rawWork of snapshot.works) {
    if (!rawWork || typeof rawWork.workId !== "string" || !rawWork.workId.trim()) continue;
    const clean = sanitizeWorkRecord(rawWork);
    const existing = worksById.get(clean.workId);
    worksById.set(clean.workId, existing ? mergeDuplicateWorks(existing, clean) : clean);
  }

  // Deduplicate bindings per workId + (sourceId, sourceMangaId).
  const bindingsByWork = new Map<string, CatalogSourceBinding[]>();
  const seenBindingKeys = new Map<string, Map<string, CatalogSourceBinding>>();
  for (const rawBinding of snapshot.bindings) {
    if (
      !rawBinding ||
      typeof rawBinding.workId !== "string" ||
      typeof rawBinding.sourceId !== "string" ||
      typeof rawBinding.sourceMangaId !== "string"
    ) {
      continue;
    }
    const workBindings = seenBindingKeys.get(rawBinding.workId) ?? new Map<string, CatalogSourceBinding>();
    const dedupKey = `${rawBinding.sourceId.toLowerCase()}::${rawBinding.sourceMangaId}`;
    const existing = workBindings.get(dedupKey);
    const candidate: CatalogSourceBinding = {
      ...rawBinding,
      sourceId: rawBinding.sourceId.trim().toLowerCase(),
      confidence:
        rawBinding.confidence === "CONFIRMED" ||
        rawBinding.confidence === "HIGH_CONFIDENCE" ||
        rawBinding.confidence === "UNVERIFIED"
          ? rawBinding.confidence
          : "UNVERIFIED",
    };
    if (
      !existing ||
      compareBindings(candidate, existing, snapshot.sourceStatus, preferredLanguages) < 0
    ) {
      workBindings.set(dedupKey, candidate);
    }
    seenBindingKeys.set(rawBinding.workId, workBindings);
  }
  for (const [workId, map] of seenBindingKeys.entries()) {
    bindingsByWork.set(workId, Array.from(map.values()));
  }

  // Track degraded sources in scope.
  const degradedSet = new Set<string>();
  for (const [sourceId, entry] of Object.entries(snapshot.sourceStatus ?? {})) {
    const normSourceId = sourceId.trim().toLowerCase();
    if (requestedSources.length > 0 && !requestedSources.includes(normSourceId)) continue;
    if (
      entry?.degraded === true ||
      (typeof entry?.status === "string" &&
        DEGRADED_SOURCE_STATUSES.has(entry.status.trim().toLowerCase()))
    ) {
      degradedSet.add(normSourceId);
    }
  }
  const degradedSources = Array.from(degradedSet).sort();

  // Evaluate scope and base constraints (sources, languages, q, hideNsfw, onlyAvailable).
  const baseScoped: EvaluatedWork[] = [];
  let hiddenByAdultSafeMode = 0;
  let hiddenByAvailability = 0;

  for (const work of worksById.values()) {
    if (requestedWorkIdSet && !requestedWorkIdSet.has(work.workId)) continue;
    const allWorkBindings = bindingsByWork.get(work.workId) ?? [];

    const scopedBindings = allWorkBindings
      .filter((binding) => {
        if (requestedSources.length > 0 && !requestedSources.includes(binding.sourceId)) {
          return false;
        }
        if (requestedLanguages.length > 0 && !matchesRequestedLanguage(binding.language, requestedLanguages)) {
          return false;
        }
        if (hideNsfw && !isBindingSafe(binding)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareBindings(a, b, snapshot.sourceStatus, preferredLanguages));

    if (requestedSources.length > 0 && scopedBindings.length === 0) {
      // Check if bindings were only dropped due to hideNsfw for adult-restricted detection.
      if (hideNsfw && !isWorkSafe(work)) {
        const unsafeMatchingSource = allWorkBindings.some(
          (b) =>
            requestedSources.includes(b.sourceId) &&
            (requestedLanguages.length === 0 || matchesRequestedLanguage(b.language, requestedLanguages)),
        );
        if (unsafeMatchingSource) {
          // Allow counting under adult-restricted if q & taxonomy would otherwise match.
          const taxonomy = extractWorkTaxonomy(work);
          const relevanceScore = q ? computeLexicalRelevance(q, work) : 0;
          if ((!q || relevanceScore > 0) && matchesTaxonomy(taxonomy, includeGenreIds, genreMode, excludeGenreIds, formatIds, statusIds, genreExcludeMode).matched) {
            hiddenByAdultSafeMode++;
          }
        }
      }
      continue;
    }

    if (requestedLanguages.length > 0 && scopedBindings.length === 0) {
      continue;
    }

    const relevanceScore = q ? computeLexicalRelevance(q, work) : 0;
    if (q && relevanceScore <= 0) {
      continue;
    }

    const taxonomy = extractWorkTaxonomy(work);

    if (hideNsfw && !isWorkSafe(work)) {
      if (matchesTaxonomy(taxonomy, includeGenreIds, genreMode, excludeGenreIds, formatIds, statusIds, genreExcludeMode).matched) {
        hiddenByAdultSafeMode++;
      }
      continue;
    }

    const availableBindings = scopedBindings.filter(
      (b) => b.isAvailable && !isSourceDown(snapshot.sourceStatus?.[b.sourceId]),
    );
    const isAvailable = availableBindings.length > 0;
    if (onlyAvailable && !isAvailable) {
      if (matchesTaxonomy(taxonomy, includeGenreIds, genreMode, excludeGenreIds, formatIds, statusIds, genreExcludeMode).matched) {
        hiddenByAvailability++;
      }
      continue;
    }

    const primaryBinding = scopedBindings[0] ?? null;
    const latestFromWork = parseTimestampMs(work.latestChapterAt);
    const latestFromBindings = scopedBindings.reduce(
      (max, b) => Math.max(max, parseTimestampMs(b.updatedAt)),
      -Infinity,
    );
    const latestChapterAtMs = Number.isFinite(latestFromWork) ? latestFromWork : latestFromBindings;

    baseScoped.push({
      work,
      taxonomy,
      bindings: scopedBindings,
      primaryBinding,
      isAvailable,
      relevanceScore,
      bindingQuality: bindingQualityScore(primaryBinding, availableBindings.length),
      latestChapterAtMs,
    });
  }

  // Compute same-snapshot dynamic facets over base-scoped candidates (after q, hideNsfw, languages, sources).
  const facets = buildFacets(baseScoped);

  // Apply strict taxonomy filtering (Q9, Q13).
  const hasTaxonomyFilters =
    includeGenreIds.length > 0 ||
    excludeGenreIds.length > 0 ||
    formatIds.length > 0 ||
    statusIds.length > 0;

  const matched: EvaluatedWork[] = [];
  let unknownTaxonomyExcludedCount = 0;

  for (const candidate of baseScoped) {
    const check = matchesTaxonomy(
      candidate.taxonomy,
      includeGenreIds,
      genreMode,
      excludeGenreIds,
      formatIds,
      statusIds,
      genreExcludeMode,
    );
    if (check.matched) {
      matched.push(candidate);
    } else if (check.excludedSolelyForUnknown) {
      unknownTaxonomyExcludedCount++;
    }
  }

  // Deterministic ranking before pagination (Q14, Q15).
  matched.sort((a, b) => compareWorks(a, b, sort, preferAvailable));

  const totalMatched = matched.length;
  const start = (page - 1) * pageSize;
  const pageItems = matched.slice(start, start + pageSize);
  const hasNextPage = start + pageItems.length < totalMatched;

  let emptyReason: CatalogEmptyReason | null = null;
  if (totalMatched === 0) {
    if (request.unsupportedFilters && request.unsupportedFilters.length > 0) {
      emptyReason = "unsupported-filters";
    } else if (
      hiddenByAdultSafeMode > 0 &&
      (Boolean(q) || includeGenreIds.length > 0 || unknownTaxonomyExcludedCount === 0)
    ) {
      emptyReason = "adult-restricted";
    } else if (areAllScopedSourcesUnavailable(snapshot.sourceStatus, requestedSources, hiddenByAvailability)) {
      emptyReason = "sources-unavailable";
    } else if (hasTaxonomyFilters && unknownTaxonomyExcludedCount > 0) {
      emptyReason = "unknown-taxonomy-excluded";
    } else {
      emptyReason = "no-matches";
    }
  }

  return {
    snapshotId: snapshot.snapshotId,
    items: pageItems.map((entry) => ({
      ...entry.work,
      primaryBinding: entry.primaryBinding,
      bindingConfidence: entry.primaryBinding?.confidence ?? null,
      bindings: entry.bindings,
      isAvailable: entry.isAvailable,
      availability: entry.isAvailable ? "available" : "unavailable",
      ...(q ? { relevanceScore: entry.relevanceScore } : {}),
    })),
    facets,
    page,
    pageSize,
    totalMatched,
    hasNextPage,
    degradedSources,
    emptyReason,
    appliedQuery: {
      q,
      sources: requestedSources,
      genres: includeGenreIds,
      genreMode,
      excludedGenres: excludeGenreIds,
      formats: formatIds,
      statuses: statusIds,
      languages: requestedLanguages,
      hideNsfw,
      sort,
    },
  };
}

function matchesTaxonomy(
  taxonomy: NormalizedWorkTaxonomy,
  includeGenreIds: readonly string[],
  genreMode: "and" | "or",
  excludeGenreIds: readonly string[],
  formatIds: readonly string[],
  statusIds: readonly string[],
  genreExcludeMode: "and" | "or",
): { matched: boolean; excludedSolelyForUnknown: boolean } {
  let unknownFailure = false;
  let knownMismatch = false;

  if (includeGenreIds.length > 0 || excludeGenreIds.length > 0) {
    if (!taxonomy.genresKnown) {
      unknownFailure = true;
    } else {
      if (includeGenreIds.length > 0) {
        const includeOk =
          genreMode === "or"
            ? includeGenreIds.some((id) => taxonomy.genreIds.has(id))
            : includeGenreIds.every((id) => taxonomy.genreIds.has(id));
        if (!includeOk) knownMismatch = true;
      }
      if (excludeGenreIds.length > 0) {
        const hasGenre = (id: string) => taxonomy.genreIds.has(id);
        if (genreExcludeMode === "and" ? excludeGenreIds.every(hasGenre) : excludeGenreIds.some(hasGenre)) {
          knownMismatch = true;
        }
      }
    }
  }

  if (formatIds.length > 0) {
    if (!taxonomy.formatOption) {
      unknownFailure = true;
    } else if (!formatIds.includes(taxonomy.formatOption.id)) {
      knownMismatch = true;
    }
  }

  if (statusIds.length > 0) {
    if (!taxonomy.statusOption) {
      unknownFailure = true;
    } else if (!statusIds.includes(taxonomy.statusOption.id)) {
      knownMismatch = true;
    }
  }

  return {
    matched: !knownMismatch && !unknownFailure,
    excludedSolelyForUnknown: unknownFailure && !knownMismatch,
  };
}

function buildFacets(candidates: readonly EvaluatedWork[]): CatalogFacets {
  const genreCounts = new Map<string, { label: string; count: number }>();
  const formatCounts = new Map<string, { label: string; count: number }>();
  const statusCounts = new Map<string, { label: string; count: number }>();

  for (const { taxonomy } of candidates) {
    if (taxonomy.genresKnown) {
      for (const opt of taxonomy.genreOptions) {
        const current = genreCounts.get(opt.id);
        if (current) current.count += 1;
        else genreCounts.set(opt.id, { label: opt.label, count: 1 });
      }
    }
    if (taxonomy.formatOption) {
      const current = formatCounts.get(taxonomy.formatOption.id);
      if (current) current.count += 1;
      else formatCounts.set(taxonomy.formatOption.id, { label: taxonomy.formatOption.label, count: 1 });
    }
    if (taxonomy.statusOption) {
      const current = statusCounts.get(taxonomy.statusOption.id);
      if (current) current.count += 1;
      else statusCounts.set(taxonomy.statusOption.id, { label: taxonomy.statusOption.label, count: 1 });
    }
  }

  const sortOptions = (map: Map<string, { label: string; count: number }>): CatalogFacetOption[] =>
    Array.from(map.entries(), ([id, value]) => ({ id, label: value.label, count: value.count })).sort(
      (a, b) =>
        b.count - a.count ||
        a.label.localeCompare(b.label, "en") ||
        a.id.localeCompare(b.id),
    );

  return {
    genres: sortOptions(genreCounts),
    formats: sortOptions(formatCounts),
    statuses: sortOptions(statusCounts),
  };
}

function compareWorks(
  a: EvaluatedWork,
  b: EvaluatedWork,
  sort: CatalogSort,
  preferAvailable: boolean,
): number {
  if (preferAvailable && a.isAvailable !== b.isAvailable) {
    return a.isAvailable ? -1 : 1;
  }

  if (sort === "relevance") {
    const relDiff = b.relevanceScore - a.relevanceScore;
    if (relDiff !== 0) return relDiff;
  } else if (sort === "latest") {
    const latestDiff = b.latestChapterAtMs - a.latestChapterAtMs;
    if (latestDiff !== 0) return latestDiff;
  } else if (sort === "title") {
    const titleDiff = a.work.title.localeCompare(b.work.title, "en", { sensitivity: "base" });
    if (titleDiff !== 0) return titleDiff;
  }

  const popA =
    typeof a.work.popularScore === "number" && Number.isFinite(a.work.popularScore)
      ? a.work.popularScore
      : -Infinity;
  const popB =
    typeof b.work.popularScore === "number" && Number.isFinite(b.work.popularScore)
      ? b.work.popularScore
      : -Infinity;
  if (popB !== popA) return popB - popA;

  if (b.bindingQuality !== a.bindingQuality) {
    return b.bindingQuality - a.bindingQuality;
  }

  if (sort !== "latest" && b.latestChapterAtMs !== a.latestChapterAtMs) {
    return b.latestChapterAtMs - a.latestChapterAtMs;
  }

  return a.work.workId.localeCompare(b.work.workId);
}

export function areAllScopedSourcesUnavailable(
  sourceStatus: Readonly<Record<string, CatalogSourceStatus>> | undefined,
  requestedSources: readonly string[],
  hiddenByAvailability: number,
): boolean {
  if (hiddenByAvailability > 0) return true;
  if (!sourceStatus) return false;
  const entries = Object.entries(sourceStatus).filter(([sourceId]) =>
    requestedSources.length === 0 ? true : requestedSources.includes(sourceId.trim().toLowerCase()),
  );
  if (entries.length === 0) return false;
  if (requestedSources.length > 0 && entries.length < requestedSources.length) {
    return false;
  }
  return entries.every(([, entry]) => isSourceDown(entry));
}

export type LegacyComparisonItem = MangaItem & {
  sourceId?: string;
};

function hasExcludedGenreLeak(
  genres: readonly string[] | undefined,
  excludedGenreIds: readonly string[],
): boolean {
  if (excludedGenreIds.length === 0 || !Array.isArray(genres)) return false;
  const normalized = new Set(
    genres
      .map((g) => canonicalizeCatalogToken("genre", g)?.id)
      .filter((id): id is string => Boolean(id)),
  );
  return excludedGenreIds.some((excludedId) => normalized.has(excludedId));
}

function hasUnknownTaxonomyLeak(
  item: { genres?: readonly string[]; format?: string; status?: string },
  request: CatalogQueryRequest,
): boolean {
  const { includeGenreIds, excludeGenreIds, formatIds, statusIds } = normalizeQueryTaxonomy(request);
  if ((includeGenreIds.length > 0 || excludeGenreIds.length > 0) && !Array.isArray(item.genres)) {
    return true;
  }
  if (formatIds.length > 0 && !canonicalizeCatalogToken("format", item.format)) {
    return true;
  }
  if (statusIds.length > 0 && !canonicalizeCatalogToken("status", item.status)) {
    return true;
  }
  return false;
}

function buildLegacyMatchKeys(item: LegacyComparisonItem): string[] {
  const keys: string[] = [];
  if (item.verifiedCatalogIdentity?.workId) {
    keys.push(`work:${item.verifiedCatalogIdentity.workId}`);
  }
  if (item.sourceId && item.id) {
    keys.push(`binding:${item.sourceId.toLowerCase()}::${item.id}`);
  }
  if (item.id) {
    keys.push(`work:${item.id}`);
  }
  const normTitle = normalizeTitle(item.title);
  if (normTitle) {
    keys.push(`title:${normTitle}`);
  }
  return keys;
}

function buildCatalogMatchKeys(item: CatalogQueryItem): string[] {
  const keys = [`work:${item.workId}`];
  for (const binding of item.bindings) {
    keys.push(`binding:${binding.sourceId.toLowerCase()}::${binding.sourceMangaId}`);
  }
  const normTitle = normalizeTitle(item.title);
  if (normTitle) keys.push(`title:${normTitle}`);
  for (const alias of item.aliases) {
    const normAlias = normalizeTitle(alias);
    if (normAlias) keys.push(`title:${normAlias}`);
  }
  return keys;
}

/**
 * Pure deterministic parity report between legacy discovery results and Unified Catalog results.
 * Never mutates inputs or emits sensitive payload data.
 */
export function computeCatalogParityReport(input: {
  request: CatalogQueryRequest;
  legacyItems: readonly LegacyComparisonItem[];
  legacyHasNextPage?: boolean;
  catalogResult: CatalogQueryResult;
}): CatalogParityReport {
  const { request, legacyItems, legacyHasNextPage, catalogResult } = input;
  const { excludeGenreIds } = normalizeQueryTaxonomy(request);
  const hideNsfw = request.hideNsfw !== false;

  const topK = 10;
  const legacyTop = legacyItems.slice(0, topK);
  const catalogTop = catalogResult.items.slice(0, topK);

  const catalogKeySet = new Set<string>();
  for (const item of catalogTop) {
    for (const key of buildCatalogMatchKeys(item)) {
      catalogKeySet.add(key);
    }
  }

  let topWorkOverlapCount = 0;
  for (const legacyItem of legacyTop) {
    const keys = buildLegacyMatchKeys(legacyItem);
    if (keys.some((k) => catalogKeySet.has(k))) {
      topWorkOverlapCount++;
    }
  }

  const denom = Math.max(legacyTop.length, catalogTop.length);
  const topWorkOverlap =
    denom === 0 ? 1 : Number((topWorkOverlapCount / denom).toFixed(4));

  let legacyExcludedLeaks = 0;
  let legacyUnknownTaxonomyLeaks = 0;
  for (const item of legacyItems) {
    const nsfwLeak =
      hideNsfw &&
      (item.isNsfw === true ||
        (item.contentRating !== undefined && item.contentRating !== "safe"));
    if (nsfwLeak || hasExcludedGenreLeak(item.genres, excludeGenreIds)) {
      legacyExcludedLeaks++;
    }
    if (hasUnknownTaxonomyLeak(item, request)) {
      legacyUnknownTaxonomyLeaks++;
    }
  }

  let catalogExcludedLeaks = 0;
  let catalogUnknownTaxonomyLeaks = 0;
  for (const item of catalogResult.items) {
    const nsfwLeak = hideNsfw && !isWorkSafe(item);
    if (nsfwLeak || hasExcludedGenreLeak(item.genres, excludeGenreIds)) {
      catalogExcludedLeaks++;
    }
    if (hasUnknownTaxonomyLeak(item, request)) {
      catalogUnknownTaxonomyLeaks++;
    }
  }

  const excludedLeaksDetected = legacyExcludedLeaks + catalogExcludedLeaks;
  const unknownTaxonomyLeaksDetected =
    legacyUnknownTaxonomyLeaks + catalogUnknownTaxonomyLeaks;

  const emptyMismatch = (legacyItems.length === 0) !== (catalogResult.items.length === 0);
  const nextPageMismatch =
    legacyHasNextPage !== undefined && legacyHasNextPage !== catalogResult.hasNextPage;
  const paginationMismatch = emptyMismatch || nextPageMismatch;

  const divergences: string[] = [];
  if (legacyItems.length !== catalogResult.items.length) {
    divergences.push(`count:${legacyItems.length}->${catalogResult.items.length}`);
  }
  if (excludedLeaksDetected > 0) {
    divergences.push(`excluded-leaks:${excludedLeaksDetected}`);
  }
  if (unknownTaxonomyLeaksDetected > 0) {
    divergences.push(`unknown-taxonomy-leaks:${unknownTaxonomyLeaksDetected}`);
  }
  if (paginationMismatch) {
    divergences.push("pagination-mismatch");
  }
  if (denom > 0 && topWorkOverlap < 1) {
    divergences.push(`overlap:${topWorkOverlap}`);
  }

  return {
    legacyCount: legacyItems.length,
    catalogCount: catalogResult.items.length,
    catalogTotalMatched: catalogResult.totalMatched,
    topWorkOverlap,
    topWorkOverlapCount,
    excludedLeaksDetected,
    legacyExcludedLeaks,
    catalogExcludedLeaks,
    unknownTaxonomyLeaksDetected,
    legacyUnknownTaxonomyLeaks,
    catalogUnknownTaxonomyLeaks,
    paginationMismatch,
    divergenceSummary: divergences.length > 0 ? divergences.join("; ") : "parity-ok",
    divergences,
  };
}
