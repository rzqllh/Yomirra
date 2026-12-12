import { extendCatalogEvidence } from "@/shared/lib/catalog-evidence";
import { compareExternalWorkIds, normalizeExternalWorkIds } from "@/shared/lib/external-work-ids";
import { parseSearchExpression } from "@/shared/lib/search-intelligence";
import { matchAgainstAlternates, matchTitles, normalizeTitle } from "@/shared/lib/title-matcher";
import { classifyContent } from "@/shared/sources/content-policy";
import type { MangaItem } from "@/shared/sources/source-types";
import type { MergedFilterList } from "@/shared/utils/filter-helpers";
import {
  computeCatalogParityReport,
  runCatalogQuery,
  type BindingConfidence,
  type CatalogContentRating,
  type CatalogParityReport,
  type CatalogQueryItem,
  type CatalogQueryRequest,
  type CatalogQueryResult,
  type CatalogSnapshot,
  type CatalogSort,
  type CatalogSourceBinding,
  type CatalogSourceStatus,
  type CatalogSurface,
  type CatalogWorkRecord,
  type LegacyComparisonItem,
} from "./catalog-query-engine";

export type UnifiedCatalogMode = "off" | "shadow" | "active";

export interface DiscoveryAdapterSourceItem {
  sourceId: string;
  manga: MangaItem;
  bindingConfidence?: BindingConfidence;
  language?: string;
  isAvailable?: boolean;
  popularScore?: number;
  updatedAt?: string | number;
  synopsisVerified?: string;
}

export interface AdaptSnapshotInput {
  snapshotId?: string;
  items?: readonly DiscoveryAdapterSourceItem[];
  mangas?: readonly (MangaItem & { sourceId?: string })[];
  defaultSourceId?: string;
  resultsBySource?: Readonly<
    Record<string, { results: readonly MangaItem[]; error?: string; hasNextPage?: boolean }>
  >;
  feeds?: ReadonlyArray<{
    sourceId: string;
    mangas: readonly MangaItem[];
    loadFailed?: boolean;
  }>;
  verifiedIndex?: ReadonlyMap<string, string>;
  sourceStatus?: Readonly<Record<string, CatalogSourceStatus>>;
  allowHeuristicMerge?: boolean;
}

export interface AdaptDiscoveryFiltersInput {
  surface?: CatalogSurface;
  q?: string;
  query?: string;
  parseExpressions?: boolean;
  dynamicFilters?: MergedFilterList;
  genres?: readonly string[];
  selectedGenres?: readonly string[];
  excludedGenres?: readonly string[];
  genreMode?: "and" | "or";
  genreExcludeMode?: "and" | "or";
  formats?: readonly string[];
  selectedFormats?: readonly string[];
  status?: string | readonly string[];
  statuses?: readonly string[];
  selectedStatuses?: readonly string[];
  sources?: readonly string[];
  selectedSources?: readonly string[] | null;
  activeSourceId?: string;
  languages?: readonly string[];
  preferredLanguages?: readonly string[];
  hideNsfw?: boolean;
  sort?: string;
  page?: number;
  pageSize?: number;
  onlyAvailable?: boolean;
  preferAvailable?: boolean;
  unsupportedFilters?: readonly string[];
}

export interface DiscoveryFlagInput {
  mode?: string | null;
  surface?: CatalogSurface;
  snapshot: CatalogSnapshot;
  query: CatalogQueryRequest;
  legacyItems: readonly LegacyComparisonItem[];
  legacyHasNextPage?: boolean;
}

export type AdaptedActiveItem = MangaItem & {
  workId: string;
  sourceId: string;
  bindingConfidence: BindingConfidence | null;
  primaryBinding: CatalogSourceBinding | null;
  bindings: CatalogSourceBinding[];
  isAvailable: boolean;
  availability: "available" | "unavailable";
  synopsisVerified?: string;
};

export interface DiscoveryFlagResolution {
  mode: UnifiedCatalogMode;
  items: ReadonlyArray<LegacyComparisonItem | AdaptedActiveItem>;
  hasNextPage: boolean;
  catalogResult: CatalogQueryResult | null;
  shadowReport: CatalogParityReport | null;
}

const VALID_RATINGS = new Set<CatalogContentRating>([
  "safe",
  "suggestive",
  "erotica",
  "pornographic",
  "unknown",
]);

const SUPPLEMENTAL_GENRE_TAGS = [
  { id: "harem", label: "Harem" },
  { id: "ecchi", label: "Ecchi" },
  { id: "seinen", label: "Seinen" },
  { id: "shounen", label: "Shounen" },
  { id: "shoujo", label: "Shoujo" },
  { id: "josei", label: "Josei" },
  { id: "mecha", label: "Mecha" },
  { id: "demons", label: "Demons" },
  { id: "magic", label: "Magic" },
  { id: "game", label: "Game" },
  { id: "music", label: "Music" },
  { id: "vampire", label: "Vampire" },
  { id: "one-shot", label: "One-Shot" },
  { id: "doujinshi", label: "Doujinshi" },
];

function buildExpressionFilterList(dynamicFilters?: MergedFilterList): MergedFilterList {
  const existingGenres = dynamicFilters?.genres ?? [];
  const existingIds = new Set(existingGenres.map((g) => g.id.toLowerCase()));
  const extraGenres = SUPPLEMENTAL_GENRE_TAGS.filter((g) => !existingIds.has(g.id)).map((g) => ({
    id: g.id,
    label: g.label,
    supportedBy: [],
    sourceValues: {},
  }));
  return {
    genres: [...existingGenres, ...extraGenres],
    formats: dynamicFilters?.formats ?? [],
    statuses: dynamicFilters?.statuses ?? [],
    sorts: dynamicFilters?.sorts ?? [],
  };
}

/**
 * Reads unified catalog rollout mode strictly, defaulting to `"off"` when unset or unknown.
 */
export function normalizeUnifiedCatalogMode(raw?: string | null): UnifiedCatalogMode {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "shadow" || value === "active") return value;
  return "off";
}

function readRuntimeCatalogModeEnv(): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env.YOMIRRA_UNIFIED_CATALOG_MODE;
}

function resolveContentRating(manga: MangaItem): CatalogContentRating {
  if (manga.contentRating && VALID_RATINGS.has(manga.contentRating)) {
    return manga.contentRating;
  }
  if (manga.isNsfw === true) return "suggestive";
  return "unknown";
}

function derivePopularScore(item: DiscoveryAdapterSourceItem): number | undefined {
  if (typeof item.popularScore === "number" && Number.isFinite(item.popularScore)) {
    return item.popularScore;
  }
  if (typeof item.manga.score === "number" && Number.isFinite(item.manga.score)) {
    return item.manga.score;
  }
  if (typeof item.manga.rank === "number" && Number.isFinite(item.manga.rank) && item.manga.rank > 0) {
    return Number((1000 / item.manga.rank).toFixed(4));
  }
  return undefined;
}

function normalizeSortOption(rawSort: string | undefined, hasTextQuery: boolean): CatalogSort {
  const norm = typeof rawSort === "string" ? rawSort.trim().toLowerCase() : "";
  if (norm === "relevance") return "relevance";
  if (norm === "latest" || norm === "latestuploadedchapter" || norm === "update" || norm === "terbaru") {
    return "latest";
  }
  if (norm === "title" || norm === "alphabet" || norm === "alphabetical" || norm === "a-z") {
    return "title";
  }
  if (norm === "popular" || norm === "popularity" || norm === "followedcount" || norm === "all" || norm === "rating") {
    return "popular";
  }
  return hasTextQuery ? "relevance" : "popular";
}

function flattenSnapshotInputs(input: AdaptSnapshotInput): {
  entries: DiscoveryAdapterSourceItem[];
  sourceStatus: Record<string, CatalogSourceStatus>;
} {
  const entries: DiscoveryAdapterSourceItem[] = [];
  const sourceStatus: Record<string, CatalogSourceStatus> = { ...(input.sourceStatus ?? {}) };

  for (const entry of input.items ?? []) {
    if (entry?.sourceId && entry?.manga?.id && entry.manga.title) {
      entries.push(entry);
    }
  }

  for (const manga of input.mangas ?? []) {
    const sourceId = manga.sourceId || input.defaultSourceId;
    if (sourceId && manga.id && manga.title) {
      entries.push({ sourceId, manga });
    }
  }

  for (const [sourceId, group] of Object.entries(input.resultsBySource ?? {})) {
    if (group.error) {
      sourceStatus[sourceId] = { status: "degraded", degraded: true };
      continue;
    }
    for (const manga of group.results ?? []) {
      if (manga?.id && manga.title) {
        entries.push({ sourceId, manga });
      }
    }
  }

  for (const feed of input.feeds ?? []) {
    if (feed.loadFailed) {
      sourceStatus[feed.sourceId] = { status: "degraded", degraded: true };
      continue;
    }
    for (const manga of feed.mangas ?? []) {
      if (manga?.id && manga.title) {
        entries.push({ sourceId: feed.sourceId, manga });
      }
    }
  }

  return { entries, sourceStatus };
}

function canHeuristicallyLink(left: MangaItem, right: MangaItem): boolean {
  if (compareExternalWorkIds(left.externalWorkIds, right.externalWorkIds) === "conflict") {
    return false;
  }
  const leftSafety = classifyContent(left);
  const rightSafety = classifyContent(right);
  if ((leftSafety === "SAFE" && rightSafety === "NSFW") || (leftSafety === "NSFW" && rightSafety === "SAFE")) {
    return false;
  }
  if (
    left.format &&
    right.format &&
    normalizeTitle(left.format) !== normalizeTitle(right.format)
  ) {
    return false;
  }
  if (!left.author?.trim() || !right.author?.trim()) {
    return false;
  }
  const leftAlts = [left.originalTitle, ...(left.alternativeTitles ?? [])].filter(Boolean) as string[];
  const rightAlts = [right.originalTitle, ...(right.alternativeTitles ?? [])].filter(Boolean) as string[];
  const forward = matchTitles(left.title, right.title, left.author, right.author);
  if (forward.confidence === "HIGH_CONFIDENCE") return true;
  if (leftAlts.length > 0 || rightAlts.length > 0) {
    const alt1 = matchAgainstAlternates(
      left.title,
      { sourceId: "a", mangaId: right.id, title: right.title, alternativeTitles: rightAlts, author: right.author },
      left.author,
    );
    const alt2 = matchAgainstAlternates(
      right.title,
      { sourceId: "b", mangaId: left.id, title: left.title, alternativeTitles: leftAlts, author: left.author },
      right.author,
    );
    return alt1.confidence === "HIGH_CONFIDENCE" || alt2.confidence === "HIGH_CONFIDENCE";
  }
  return false;
}

/**
 * Adapts legacy source/feed items (`Jelajah`, `Cari`, `Beranda`, `Populer`) into a clean
 * `CatalogSnapshot` without mutating inputs, preserving `genres: undefined` and excluding
 * unverified `description`.
 */
export function adaptMangaItemsToCatalogSnapshot(input: AdaptSnapshotInput): CatalogSnapshot {
  const { entries, sourceStatus } = flattenSnapshotInputs(input);
  const evidenceMap = extendCatalogEvidence(
    entries.map((entry) => ({ sourceId: entry.sourceId, manga: entry.manga })),
    input.verifiedIndex,
  );

  const worksMap = new Map<string, CatalogWorkRecord>();
  const bindings: CatalogSourceBinding[] = [];
  const heuristicClusters: Array<{ workId: string; representative: MangaItem; sources: Set<string> }> = [];

  for (const entry of entries) {
    const sourceId = entry.sourceId.trim().toLowerCase();
    const { manga } = entry;
    const refKey = JSON.stringify([entry.sourceId, manga.id]);
    const normalizedIds = normalizeExternalWorkIds(manga.externalWorkIds);
    const verifiedEvidenceId =
      manga.verifiedCatalogIdentity?.workId ?? evidenceMap.get(refKey);

    let workId: string;
    let derivedConfidence: BindingConfidence;

    if (verifiedEvidenceId) {
      workId = verifiedEvidenceId;
      derivedConfidence = "CONFIRMED";
    } else if (normalizedIds) {
      const firstNs = (Object.keys(normalizedIds) as Array<keyof typeof normalizedIds>).sort()[0];
      const firstId = firstNs ? normalizedIds[firstNs] : undefined;
      workId = firstNs && firstId ? `ext:${firstNs}:${firstId}` : `source:${sourceId}:${manga.id}`;
      derivedConfidence = "CONFIRMED";
    } else if (input.allowHeuristicMerge) {
      const match = heuristicClusters.find(
        (cluster) => !cluster.sources.has(sourceId) && canHeuristicallyLink(cluster.representative, manga),
      );
      if (match) {
        workId = match.workId;
        match.sources.add(sourceId);
        derivedConfidence = "HIGH_CONFIDENCE";
      } else {
        workId = `source:${sourceId}:${manga.id}`;
        heuristicClusters.push({ workId, representative: manga, sources: new Set([sourceId]) });
        derivedConfidence = "UNVERIFIED";
      }
    } else {
      workId = `source:${sourceId}:${manga.id}`;
      derivedConfidence = "UNVERIFIED";
    }

    const confidence = entry.bindingConfidence ?? derivedConfidence;
    const contentRating = resolveContentRating(manga);
    const isNsfw = manga.isNsfw === true || ["suggestive", "erotica", "pornographic"].includes(contentRating);
    const aliases = Array.from(
      new Set(
        [manga.originalTitle, ...(manga.alternativeTitles ?? [])]
          .filter((v): v is string => typeof v === "string" && Boolean(v.trim())),
      ),
    );
    const authors = manga.author?.trim() ? [manga.author.trim()] : [];
    const popularScore = derivePopularScore(entry);

    const existingWork = worksMap.get(workId);
    if (!existingWork) {
      worksMap.set(workId, {
        workId,
        title: manga.title,
        aliases,
        authors,
        ...(manga.format ? { format: manga.format } : {}),
        ...(manga.status ? { status: manga.status } : {}),
        contentRating,
        isNsfw,
        ...(Array.isArray(manga.genres) ? { genres: [...manga.genres] } : {}),
        ...(entry.synopsisVerified ? { synopsisVerified: entry.synopsisVerified } : {}),
        ...(popularScore !== undefined ? { popularScore } : {}),
        ...(manga.latestChapterTime ? { latestChapterAt: manga.latestChapterTime } : {}),
        ...(normalizedIds ? { externalWorkIds: normalizedIds } : {}),
      });
    } else {
      // Never overwrite known fields with undefined or weaker data; preserve undefined genres if neither known.
      const mergedAliases = Array.from(new Set([...existingWork.aliases, ...aliases]));
      const mergedAuthors = Array.from(new Set([...existingWork.authors, ...authors]));
      const mergedGenres = Array.isArray(existingWork.genres)
        ? Array.isArray(manga.genres)
          ? Array.from(new Set([...existingWork.genres, ...manga.genres]))
          : existingWork.genres
        : Array.isArray(manga.genres)
          ? [...manga.genres]
          : undefined;
      worksMap.set(workId, {
        ...existingWork,
        aliases: mergedAliases,
        authors: mergedAuthors,
        format: existingWork.format ?? manga.format,
        status: existingWork.status ?? manga.status,
        isNsfw: existingWork.isNsfw || isNsfw,
        contentRating:
          existingWork.contentRating === "unknown" && contentRating !== "unknown"
            ? contentRating
            : existingWork.contentRating,
        ...(mergedGenres !== undefined ? { genres: mergedGenres } : {}),
        ...(popularScore !== undefined
          ? {
              popularScore:
                existingWork.popularScore !== undefined
                  ? Math.max(existingWork.popularScore, popularScore)
                  : popularScore,
            }
          : {}),
        ...(existingWork.latestChapterAt ?? manga.latestChapterTime
          ? { latestChapterAt: existingWork.latestChapterAt ?? manga.latestChapterTime }
          : {}),
      });
    }

    bindings.push({
      bindingId: `${sourceId}:${manga.id}`,
      workId,
      sourceId,
      sourceMangaId: manga.id,
      confidence,
      ...(entry.language ?? manga.language ? { language: entry.language ?? manga.language } : {}),
      isAvailable: entry.isAvailable ?? true,
      ...(manga.coverUrl ? { coverUrl: manga.coverUrl } : {}),
      ...(manga.latestChapter ? { latestChapterLabel: manga.latestChapter } : {}),
      ...(entry.updatedAt ?? manga.latestChapterTime
        ? { updatedAt: entry.updatedAt ?? manga.latestChapterTime }
        : {}),
      ...(manga.isNsfw !== undefined ? { isNsfw: manga.isNsfw } : {}),
      ...(manga.contentRating !== undefined ? { contentRating: manga.contentRating } : {}),
    });
  }

  return {
    snapshotId: input.snapshotId ?? `adapted-${entries.length}`,
    works: Array.from(worksMap.values()),
    bindings,
    ...(Object.keys(sourceStatus).length > 0 ? { sourceStatus } : {}),
  };
}

/**
 * Adapts surface filter state (`Jelajah`, `Cari`, `Beranda`, `Populer`) into `CatalogQueryRequest`.
 */
export function adaptSearchFiltersToCatalogQuery(
  input: AdaptDiscoveryFiltersInput,
): CatalogQueryRequest {
  const rawQuery = (input.q ?? input.query ?? "").trim();
  const parsed =
    rawQuery && input.parseExpressions !== false
      ? parseSearchExpression(rawQuery, buildExpressionFilterList(input.dynamicFilters))
      : { textQuery: rawQuery, tags: [] };

  const includeGenres = new Set<string>();
  const excludedGenres = new Set<string>(
    (input.excludedGenres ?? []).map((g) => g.replace(/^[-!]+/, "").trim()).filter(Boolean),
  );
  const formats = new Set<string>([
    ...(input.formats ?? []),
    ...(input.selectedFormats ?? []),
  ].filter(Boolean));
  const statuses = new Set<string>([
    ...(input.statuses ?? []),
    ...(input.selectedStatuses ?? []),
    ...(Array.isArray(input.status) ? input.status : input.status ? [input.status] : []),
  ].filter(Boolean));

  for (const genre of [...(input.genres ?? []), ...(input.selectedGenres ?? [])]) {
    const trimmed = genre.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("-") || trimmed.startsWith("!")) {
      excludedGenres.add(trimmed.slice(1).trim());
    } else {
      includeGenres.add(trimmed);
    }
  }

  for (const tag of parsed.tags) {
    if (tag.operator === "exclude") {
      if (tag.category === "genre") excludedGenres.add(tag.id);
      continue;
    }
    if (tag.category === "genre") includeGenres.add(tag.id);
    if (tag.category === "format") formats.add(tag.id);
    if (tag.category === "status") statuses.add(tag.id);
  }

  const rawSources = [
    ...(input.sources ?? []),
    ...(input.selectedSources ?? []),
    ...(input.activeSourceId && input.activeSourceId !== "all" ? [input.activeSourceId] : []),
  ]
    .map((s) => s.trim())
    .filter((s) => s && s !== "all");

  const effectiveQuery = parsed.textQuery.trim();
  const sort = normalizeSortOption(input.sort, Boolean(effectiveQuery));

  return {
    ...(effectiveQuery ? { q: effectiveQuery } : {}),
    ...(rawSources.length > 0 ? { sources: Array.from(new Set(rawSources)) } : {}),
    ...(includeGenres.size > 0 ? { genres: Array.from(includeGenres) } : {}),
    ...(input.genreMode ? { genreMode: input.genreMode } : {}),
    ...(input.genreExcludeMode ? { genreExcludeMode: input.genreExcludeMode } : {}),
    ...(excludedGenres.size > 0 ? { excludedGenres: Array.from(excludedGenres) } : {}),
    ...(formats.size > 0 ? { formats: Array.from(formats) } : {}),
    ...(statuses.size > 0 ? { statuses: Array.from(statuses) } : {}),
    ...(input.languages?.length ? { languages: [...input.languages] } : {}),
    ...(input.preferredLanguages?.length ? { preferredLanguages: [...input.preferredLanguages] } : {}),
    hideNsfw: input.hideNsfw !== false,
    sort,
    ...(input.page ? { page: input.page } : {}),
    ...(input.pageSize ? { pageSize: input.pageSize } : {}),
    ...(input.surface ? { surface: input.surface } : {}),
    ...(input.onlyAvailable !== undefined ? { onlyAvailable: input.onlyAvailable } : {}),
    ...(input.preferAvailable !== undefined
      ? { preferAvailable: input.preferAvailable }
      : input.surface === "jelajah"
        ? { preferAvailable: true }
        : {}),
    ...(input.unsupportedFilters?.length ? { unsupportedFilters: [...input.unsupportedFilters] } : {}),
  };
}

function projectCatalogItemToLegacyShape(item: CatalogQueryItem): AdaptedActiveItem {
  const sourceId = item.primaryBinding?.sourceId ?? item.bindings[0]?.sourceId ?? "catalog";
  const mangaId = item.primaryBinding?.sourceMangaId ?? item.bindings[0]?.sourceMangaId ?? item.workId;
  return {
    id: mangaId,
    workId: item.workId,
    catalogWorkId: item.workId,
    sourceId,
    title: item.title,
    coverUrl: item.primaryBinding?.coverUrl ?? "",
    ...(item.status ? { status: item.status } : {}),
    ...(item.format ? { format: item.format } : {}),
    ...(Array.isArray(item.genres) ? { genres: item.genres } : {}),
    ...(item.primaryBinding?.latestChapterLabel
      ? { latestChapter: item.primaryBinding.latestChapterLabel }
      : {}),
    ...(item.latestChapterAt !== undefined && item.latestChapterAt !== null
      ? { latestChapterTime: String(item.latestChapterAt) }
      : {}),
    ...(item.popularScore !== undefined ? { score: item.popularScore } : {}),
    ...(item.authors[0] ? { author: item.authors[0] } : {}),
    ...(item.aliases.length > 0 ? { alternativeTitles: item.aliases } : {}),
    ...(item.externalWorkIds ? { externalWorkIds: item.externalWorkIds } : {}),
    ...(item.primaryBinding?.language ? { language: item.primaryBinding.language } : {}),
    contentRating: item.contentRating,
    isNsfw: item.isNsfw,
    ...(item.synopsisVerified ? { synopsisVerified: item.synopsisVerified } : {}),
    primaryBinding: item.primaryBinding,
    bindingConfidence: item.bindingConfidence,
    bindings: item.bindings,
    isAvailable: item.isAvailable,
    availability: item.availability,
    ...(item.bindings.length > 0
      ? {
          verifiedCatalogIdentity: {
            workId: item.workId,
            refs: item.bindings.map((b) => ({ sourceId: b.sourceId, mangaId: b.sourceMangaId })),
          },
        }
      : {}),
  };
}

/**
 * Resolves a discovery request behind `YOMIRRA_UNIFIED_CATALOG_MODE`:
 * - `"off"`: zero behavioral change; returns legacy items/pagination verbatim.
 * - `"shadow"`: returns legacy items/pagination verbatim and runs safe non-mutating shadow parity check.
 * - `"active"`: returns Unified Catalog Engine results projected for discovery surfaces.
 */
export function resolveDiscoveryWithCatalogFlag(input: DiscoveryFlagInput): DiscoveryFlagResolution {
  const mode = normalizeUnifiedCatalogMode(input.mode ?? readRuntimeCatalogModeEnv());
  const legacyHasNextPage = Boolean(input.legacyHasNextPage);

  if (mode === "off") {
    return {
      mode: "off",
      items: input.legacyItems,
      hasNextPage: legacyHasNextPage,
      catalogResult: null,
      shadowReport: null,
    };
  }

  const queryWithSurface: CatalogQueryRequest = input.surface
    ? { ...input.query, surface: input.query.surface ?? input.surface }
    : input.query;

  if (mode === "shadow") {
    let catalogResult: CatalogQueryResult | null = null;
    let shadowReport: CatalogParityReport | null = null;
    try {
      catalogResult = runCatalogQuery(input.snapshot, queryWithSurface);
      shadowReport = computeCatalogParityReport({
        request: queryWithSurface,
        legacyItems: input.legacyItems,
        legacyHasNextPage: input.legacyHasNextPage,
        catalogResult,
      });
    } catch {
      catalogResult = null;
      shadowReport = null;
    }

    return {
      mode: "shadow",
      items: input.legacyItems,
      hasNextPage: legacyHasNextPage,
      catalogResult,
      shadowReport,
    };
  }

  const catalogResult = runCatalogQuery(input.snapshot, queryWithSurface);
  return {
    mode: "active",
    items: catalogResult.items.map(projectCatalogItemToLegacyShape),
    hasNextPage: catalogResult.hasNextPage,
    catalogResult,
    shadowReport: null,
  };
}
