import type { FilterList, SourceFilter } from "@/shared/sources/source-types";
import {
  DEFAULT_FILTER_SUPPORT,
  getSourceCapabilityProfile,
  type SourceCapabilities,
} from "@/shared/sources/source-capabilities";
import {
  canonicalizeFilterValue,
  type SearchTagCategory,
} from "@/shared/lib/search-intelligence";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import type { GenreFilterMode } from "./genre-filter";

const CATCH_ALL_TOKENS = new Set([
  "all",
  "alltypes",
  "alltype",
  "allstatus",
  "semua",
  "semuatipe",
  "semuastatus",
]);

function isCatchAllOption(id: string, label: string): boolean {
  const normId = normalizeTitle(id).replace(/\s+/g, "");
  const normLabel = normalizeTitle(label).replace(/\s+/g, "");
  return CATCH_ALL_TOKENS.has(normId) || CATCH_ALL_TOKENS.has(normLabel);
}

const SORT_ALIASES = [
  { id: "popular", label: "Populer", terms: ["popular", "populer", "popularity", "followedCount"] },
  { id: "latest", label: "Terbaru", terms: ["latest update", "latest", "update", "terbaru", "latestUploadedChapter"] },
  { id: "rating", label: "Rating Tertinggi", terms: ["highest rating", "rating tertinggi", "rating"] },
  { id: "reverse-alphabetical", label: "Z-A", terms: ["reverse alphabetical", "reverse-alphabetical", "z-a", "za", "title desc"] },
  { id: "alphabetical", label: "A-Z", terms: ["a-z", "az", "alphabetical", "alphabet", "title asc"] },
];

function canonicalizeSortOption(id: string, name: string): { id: string; label: string } {
  // Match complete names or IDs separately. Joining them produces accidental
  // matches (e.g. "az A-Z" contains the normalized token "z a").
  const find = (value: string) => SORT_ALIASES.find(alias =>
    [alias.id, alias.label, ...alias.terms].some(term => normalizeTitle(term) === normalizeTitle(value))
  );
  const match = find(name) ?? find(id);
  if (match) return { id: match.id, label: match.label };
  return { id, label: name };
}

export interface MergedFilter {
  id: string;
  label: string;
  supportedBy: string[];
  sourceValues: Record<string, string>;
  sourceValueAliases?: Record<string, string[]>;
}

export interface MergedFilterList {
  genres: MergedFilter[];
  formats: MergedFilter[];
  statuses: MergedFilter[];
  sorts: MergedFilter[];
}

export type SourceFilterSupportLevel = "supported" | "partial" | "unsupported";
export type SourceFilterExecutionMode = "native" | "local-filtered" | "mixed" | "none";

export interface SourceFilterSupportInput {
  sourceId: string;
  capabilities?: Partial<SourceCapabilities>;
  mergedFilters?: MergedFilterList;
  query?: string;
  activeFilters?: {
    genres?: string[];
    excludedGenres?: string[];
    formats?: string[];
    status?: string | string[];
    sort?: string;
  };
  filterMetadataAvailable?: boolean;
  filterMetadataError?: boolean;
}

export interface SourceFilterSupportResult {
  sourceId: string;
  status: SourceFilterSupportLevel;
  mode: SourceFilterExecutionMode;
  hasQuery: boolean;
  hasActiveFilters: boolean;
  nativeSupported: boolean;
  localFiltered: boolean;
  unsupportedSelections: string[];
  localFilteredSelections: string[];
  reasons: string[];
}

/**
 * Merges filters from multiple sources, deduplicating by ID (canonical value).
 * Tracks which sources support each filter.
 */
export function mergeFilters(sourceFilters: { sourceId: string; filters: FilterList }[]): MergedFilterList {
  const genresMap = new Map<string, MergedFilter>();
  const formatsMap = new Map<string, MergedFilter>();
  const statusesMap = new Map<string, MergedFilter>();
  const sortsMap = new Map<string, MergedFilter>();

  const processCategory = (
    map: Map<string, MergedFilter>,
    items: SourceFilter[] | undefined,
    sourceId: string,
    category?: SearchTagCategory | "sort"
  ) => {
    if (!items) return;
    for (const item of items) {
      if (isCatchAllOption(item.id, item.name)) continue;
      const canonical =
        category === "sort"
          ? canonicalizeSortOption(item.id, item.name)
          : category
            ? canonicalizeFilterValue(category, item.id, item.name)
            : { id: item.id, label: item.name };
      const canonicalId = canonical.id.toLowerCase();
      if (map.has(canonicalId)) {
        const existing = map.get(canonicalId)!;
        if (!existing.supportedBy.includes(sourceId)) {
          existing.supportedBy.push(sourceId);
        }
        existing.sourceValues[sourceId] = item.id;
        existing.sourceValueAliases ??= {};
        const aliases = existing.sourceValueAliases[sourceId] ?? [];
        if (!aliases.includes(item.id)) {
          existing.sourceValueAliases[sourceId] = [...aliases, item.id];
        }
      } else {
        map.set(canonicalId, {
          id: canonical.id,
          label: canonical.label,
          supportedBy: [sourceId],
          sourceValues: { [sourceId]: item.id },
          sourceValueAliases: { [sourceId]: [item.id] },
        });
      }
    }
  };

  for (const { sourceId, filters } of sourceFilters) {
    processCategory(genresMap, filters.genres, sourceId, "genre");
    processCategory(formatsMap, filters.formats, sourceId, "format");
    processCategory(statusesMap, filters.statuses, sourceId, "status");
    processCategory(sortsMap, filters.sorts, sourceId, "sort");
  }

  const toArray = (map: Map<string, MergedFilter>) => Array.from(map.values());

  // A provider-published compound tag is a distinct facet unless an explicit
  // alias proves equivalence. Never infer that it is a boolean expression.
  const genres = toArray(genresMap).sort((a, b) => a.label.localeCompare(b.label));
  const formats = toArray(formatsMap);
  const statuses = toArray(statusesMap);
  const sorts = toArray(sortsMap);

  return { genres, formats, statuses, sorts };
}

/**
 * Given current selected filters and the newly merged filter capabilities,
 * return a new set of selected filters containing ONLY those supported by at least one active source.
 */
export function pruneUnsupportedFilters(
  currentSelected: string[],
  mergedAvailable: MergedFilter[]
): string[] {
  const availableIds = new Set(mergedAvailable.map(f => f.id.toLowerCase()));
  return currentSelected.filter(id => availableIds.has(id.toLowerCase()));
}

export interface ActiveProviderFilters {
  excludedGenres?: string[];
  genres: string[];
  formats: string[];
  status: string | string[];
  sort: string;
  genreIncludeMode?: GenreFilterMode;
  genreExcludeMode?: GenreFilterMode;
}

export function supportsGenreSelection(sourceId: string, options: MergedFilter[], values: string[], includeMode: GenreFilterMode = "AND"): boolean {
  const supported = (value: string) => options.some(item => item.id.toLowerCase() === value.toLowerCase() && item.supportedBy.includes(sourceId));
  const include = values.filter(value => !value.startsWith("-"));
  const exclude = values.filter(value => value.startsWith("-")).map(value => value.slice(1));
  return (include.length === 0 || (includeMode === "OR" ? include.some(supported) : include.every(supported))) && exclude.every(supported);
}

/** Format and release-status selections are alternatives within their facet. */
export function supportsAnyFacetSelection(sourceId: string, options: MergedFilter[], values: string[]): boolean {
  return values.length === 0 || values.some(value => options.some(item =>
    item.id.toLowerCase() === value.toLowerCase() && item.supportedBy.includes(sourceId)
  ));
}

/**
 * Filter payload builder.
 * Returns only filters supported by the specific source.
 */
export function buildPayloadForSource(
  sourceId: string,
  mergedFilters: MergedFilterList,
  activeFilters: ActiveProviderFilters
): Record<string, string | string[]> {
  const payload: Record<string, string | string[]> = {};

  // Helper to check if a filter value is supported by this source
  const isSupported = (category: MergedFilter[], value: string) => {
    if (!value) return false;
    const lowerVal = value.toLowerCase();
    const found = category.find((c) => c.id.toLowerCase() === lowerVal);
    return found ? found.supportedBy.includes(sourceId) : false;
  };

  const sourceValue = (category: MergedFilter[], value: string) => {
    const found = category.find((item) => item.id.toLowerCase() === value.toLowerCase());
    return found?.sourceValues[sourceId] ?? value;
  };

  const combinedGenres = Array.from(
    new Set([
      ...activeFilters.genres,
      ...(activeFilters.excludedGenres ?? []).map((genre) =>
        genre.startsWith("-") ? genre : `-${genre}`
      ),
    ])
  );

  const validGenres = combinedGenres.flatMap((value) => {
    const isExcluded = value.startsWith("-");
    const genre = isExcluded ? value.slice(1) : value;
    if (!isSupported(mergedFilters.genres, genre)) return [];
    const providerGenre = sourceValue(mergedFilters.genres, genre);
    return [isExcluded ? `-${providerGenre}` : providerGenre];
  });
  if (validGenres.length > 0) {
    payload["genre[]"] = validGenres;
    if (activeFilters.genreIncludeMode === "OR" && validGenres.filter(value => !value.startsWith("-")).length > 1) payload.genreIncludeMode = "OR";
    if (activeFilters.genreExcludeMode === "AND" && validGenres.filter(value => value.startsWith("-")).length > 1) payload.genreExcludeMode = "AND";
  }

  const validFormats = activeFilters.formats.filter(f => isSupported(mergedFilters.formats, f));
  if (validFormats.length > 0) {
    payload["format[]"] = validFormats.map((format) => sourceValue(mergedFilters.formats, format));
  }

  const statuses = Array.isArray(activeFilters.status) ? activeFilters.status : [activeFilters.status];
  const validStatuses = statuses.filter((status) => isSupported(mergedFilters.statuses, status));
  if (validStatuses.length === 1) {
    payload.status = sourceValue(mergedFilters.statuses, validStatuses[0]);
  } else if (validStatuses.length > 1) {
    payload.status = validStatuses.map((status) => sourceValue(mergedFilters.statuses, status));
  }

  if (isSupported(mergedFilters.sorts, activeFilters.sort)) {
    payload["sort"] = sourceValue(mergedFilters.sorts, activeFilters.sort);
  }

  return payload;
}

export function buildPayloadsForSources(
  sourceIds: string[],
  mergedFilters: MergedFilterList,
  activeFilters: ActiveProviderFilters,
): Record<string, Record<string, string | string[]>> {
  return sourceIds.reduce<Record<string, Record<string, string | string[]>>>((result, sourceId) => {
    const payload = buildPayloadForSource(sourceId, mergedFilters, activeFilters);
    if (Object.keys(payload).length > 0) result[sourceId] = payload;
    return result;
  }, {});
}

function findSupportedFilter(
  category: MergedFilter[],
  sourceId: string,
  value: string,
): MergedFilter | undefined {
  const needle = value.trim().toLowerCase();
  if (!needle) return undefined;
  return category.find((item) => {
    if (!item.supportedBy.includes(sourceId)) return false;
    if (item.id.toLowerCase() === needle) return true;
    if (item.sourceValues[sourceId]?.toLowerCase() === needle) return true;
    return Boolean(
      item.sourceValueAliases?.[sourceId]?.some((alias) => alias.toLowerCase() === needle)
    );
  });
}

/**
 * Evaluates whether a source natively supports, locally filters, or cannot satisfy
 * the active query and filter selections.
 */
export function evaluateSourceFilterSupport(
  input: SourceFilterSupportInput,
): SourceFilterSupportResult {
  const { sourceId, capabilities, mergedFilters } = input;
  const hasQuery = Boolean(input.query?.trim());

  const rawGenres = input.activeFilters?.genres ?? [];
  const includedGenres = rawGenres.filter((g) => g && !g.startsWith("-"));
  const excludedGenres = Array.from(
    new Set([
      ...rawGenres.filter((g) => g.startsWith("-")).map((g) => g.slice(1)).filter(Boolean),
      ...(input.activeFilters?.excludedGenres ?? []).map((g) =>
        g.startsWith("-") ? g.slice(1) : g
      ).filter(Boolean),
    ])
  );
  const formats = (input.activeFilters?.formats ?? []).filter(Boolean);
  const statuses = (
    Array.isArray(input.activeFilters?.status)
      ? input.activeFilters?.status
      : input.activeFilters?.status
        ? [input.activeFilters.status]
        : []
  ).filter(Boolean);
  const rawSort = input.activeFilters?.sort?.trim() ?? "";
  const activeSort =
    rawSort && !["all", "popular", "popularity", "followedCount"].includes(rawSort)
      ? rawSort
      : "";

  const hasStructuredFilters =
    includedGenres.length > 0 ||
    excludedGenres.length > 0 ||
    formats.length > 0 ||
    statuses.length > 0;
  const hasActiveFilters = hasStructuredFilters || Boolean(activeSort);

  if (!hasActiveFilters) {
    if (hasQuery && capabilities?.search === false) {
      return {
        sourceId,
        status: "unsupported",
        mode: "none",
        hasQuery,
        hasActiveFilters: false,
        nativeSupported: false,
        localFiltered: false,
        unsupportedSelections: ["query"],
        localFilteredSelections: [],
        reasons: ["search-unsupported"],
      };
    }

    return {
      sourceId,
      status: "supported",
      mode: "none",
      hasQuery,
      hasActiveFilters: false,
      nativeSupported: true,
      localFiltered: false,
      unsupportedSelections: [],
      localFilteredSelections: [],
      reasons: [],
    };
  }

  if (hasQuery && capabilities?.search === false) {
    return {
      sourceId,
      status: "unsupported",
      mode: "none",
      hasQuery,
      hasActiveFilters: true,
      nativeSupported: false,
      localFiltered: false,
      unsupportedSelections: ["query"],
      localFilteredSelections: [],
      reasons: ["search-unsupported"],
    };
  }

  if (capabilities?.filters !== true) {
    if (hasStructuredFilters) {
      const unsupportedSelections = [
        ...includedGenres.map((g) => `genre:${g}`),
        ...excludedGenres.map((g) => `genre:-${g}`),
        ...formats.map((f) => `format:${f}`),
        ...statuses.map((s) => `status:${s}`),
      ];
      return {
        sourceId,
        status: "unsupported",
        mode: "none",
        hasQuery,
        hasActiveFilters: true,
        nativeSupported: false,
        localFiltered: false,
        unsupportedSelections,
        localFilteredSelections: [],
        reasons: ["filters-unsupported"],
      };
    }

    const nativeLatest =
      !hasQuery &&
      ["latest", "latestUploadedChapter", "update"].includes(activeSort) &&
      capabilities?.latest === true;
    return {
      sourceId,
      status: nativeLatest ? "supported" : "partial",
      mode: nativeLatest ? "native" : "local-filtered",
      hasQuery,
      hasActiveFilters: true,
      nativeSupported: nativeLatest,
      localFiltered: !nativeLatest,
      unsupportedSelections: [],
      localFilteredSelections: nativeLatest ? [] : [`sort:${activeSort}`],
      reasons: nativeLatest ? [] : ["local-sort-fallback"],
    };
  }

  if (input.filterMetadataError) {
    return {
      sourceId,
      status: "unsupported",
      mode: "none",
      hasQuery,
      hasActiveFilters: true,
      nativeSupported: false,
      localFiltered: false,
      unsupportedSelections: ["metadata"],
      localFilteredSelections: [],
      reasons: ["filter-metadata-error"],
    };
  }

  if (input.filterMetadataAvailable === false && hasStructuredFilters) {
    return {
      sourceId,
      status: "partial",
      mode: "none",
      hasQuery,
      hasActiveFilters: true,
      nativeSupported: false,
      localFiltered: false,
      unsupportedSelections: [],
      localFilteredSelections: [],
      reasons: ["filter-metadata-pending"],
    };
  }

  const unsupportedSelections: string[] = [];
  const localFilteredSelections: string[] = [];
  const reasons = new Set<string>();
  let nativeSupported = false;

  const checkSupported = (
    category: MergedFilter[] | undefined,
    value: string,
    token: string,
  ): boolean => {
    if (!category) return true;
    if (findSupportedFilter(category, sourceId, value)) return true;
    unsupportedSelections.push(token);
    return false;
  };

  const normalizedCapabilities =
    capabilities?.filters === true && capabilities.filterSupport === DEFAULT_FILTER_SUPPORT
      ? { ...capabilities, filterSupport: undefined }
      : capabilities;
  const { filterSupport } = getSourceCapabilityProfile({
    id: sourceId,
    capabilities: normalizedCapabilities,
  });

  for (const genre of includedGenres) {
    const token = `genre:${genre}`;
    if (!checkSupported(mergedFilters?.genres, genre, token)) continue;

    if (filterSupport.genres === "none") {
      unsupportedSelections.push(token);
      reasons.add("genre-filter-unsupported");
    } else if (filterSupport.genres === "local") {
      localFilteredSelections.push(token);
      reasons.add(hasQuery ? "query-filters-local-only" : "bounded-sparse-scan");
    } else if (sourceId === "doujindesu" && includedGenres.indexOf(genre) > 0) {
      // Doujindesu upstream query accepts one native genre param; extra selections filter locally.
      localFilteredSelections.push(token);
      reasons.add("multi-genre-local-filter");
    } else {
      nativeSupported = true;
    }
  }

  for (const genre of excludedGenres) {
    const token = `genre:-${genre}`;
    if (!checkSupported(mergedFilters?.genres, genre, token)) continue;

    if (filterSupport.excludeGenres === "none") {
      unsupportedSelections.push(token);
      reasons.add("exclude-genre-unsupported");
    } else if (filterSupport.excludeGenres === "native") {
      nativeSupported = true;
    } else {
      localFilteredSelections.push(token);
      reasons.add(
        filterSupport.genres === "local"
          ? hasQuery
            ? "query-filters-local-only"
            : "bounded-sparse-scan"
          : "exclude-genre-local-filter"
      );
    }
  }

  for (const format of formats) {
    const token = `format:${format}`;
    if (!checkSupported(mergedFilters?.formats, format, token)) continue;

    if (filterSupport.formats === "none") {
      unsupportedSelections.push(token);
      reasons.add("format-filter-unwired");
    } else if (filterSupport.formats === "local") {
      localFilteredSelections.push(token);
      reasons.add("format-local-filter");
    } else if (sourceId === "komiku-ii" && (hasQuery || formats.length > 1)) {
      localFilteredSelections.push(token);
      reasons.add(hasQuery ? "query-filters-local-only" : "multi-format-local-filter");
    } else if (sourceId === "asurascans" && formats.length > 1) {
      localFilteredSelections.push(token);
      reasons.add("multi-format-local-filter");
    } else {
      nativeSupported = true;
    }
  }

  for (const status of statuses) {
    const token = `status:${status}`;
    if (!checkSupported(mergedFilters?.statuses, status, token)) continue;

    if (filterSupport.statuses === "none") {
      unsupportedSelections.push(token);
      reasons.add("status-filter-unsupported");
    } else if (filterSupport.statuses === "local") {
      localFilteredSelections.push(token);
      reasons.add("status-local-filter");
    } else if (sourceId === "komiku-ii" && hasQuery) {
      localFilteredSelections.push(token);
      reasons.add("query-filters-local-only");
    } else if (!filterSupport.multiStatus && statuses.length > 1) {
      localFilteredSelections.push(token);
      reasons.add("multi-status-local-filter");
    } else {
      nativeSupported = true;
    }
  }

  if (activeSort) {
    const sortSupported = mergedFilters
      ? Boolean(findSupportedFilter(mergedFilters.sorts, sourceId, activeSort))
      : !["komiku-ii"].includes(sourceId);
    const nativeBrowseFallback =
      !hasQuery &&
      !hasStructuredFilters &&
      ["latest", "latestUploadedChapter", "update"].includes(activeSort) &&
      capabilities?.latest === true;

    if (sortSupported || nativeBrowseFallback) {
      nativeSupported = true;
    } else {
      localFilteredSelections.push(`sort:${activeSort}`);
      reasons.add("local-sort-fallback");
    }
  }

  const localFiltered = localFilteredSelections.length > 0;
  const structuredSelectionCount =
    includedGenres.length + excludedGenres.length + formats.length + statuses.length;
  const supportedStructuredCount =
    structuredSelectionCount -
    unsupportedSelections.filter((item) => !item.startsWith("sort:")).length;

  let status: SourceFilterSupportLevel;
  if (hasStructuredFilters && supportedStructuredCount === 0) {
    status = "unsupported";
  } else if (unsupportedSelections.length > 0 || localFiltered) {
    status = "partial";
  } else {
    status = "supported";
  }

  let mode: SourceFilterExecutionMode;
  if (status === "unsupported") {
    mode = "none";
  } else if (nativeSupported && localFiltered) {
    mode = "mixed";
  } else if (localFiltered) {
    mode = "local-filtered";
  } else if (nativeSupported) {
    mode = "native";
  } else {
    mode = "none";
  }

  return {
    sourceId,
    status,
    mode,
    hasQuery,
    hasActiveFilters: true,
    nativeSupported,
    localFiltered,
    unsupportedSelections,
    localFilteredSelections,
    reasons: Array.from(reasons),
  };
}
