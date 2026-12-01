"use client";

import * as React from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  useQuery,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSearchPruning } from "@/shared/hooks/use-search-pruning";
import { useSearchReset } from "@/shared/hooks/use-search-reset";
import {
  mergeFilters,
  buildPayloadForSource,
} from "@/shared/utils/filter-helpers";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";
import { clusterCanonicalResults, filterVerifiedSourceBindings, reconcileCatalogRows, verifiedCatalogKey } from "@/shared/lib/canonical-search";
import { classifyContent } from "@/shared/sources/content-policy";
import { useLibraryStore } from "@/shared/store/library-store";
import { groupVerifiedCatalogEntries, } from "@/shared/lib/canonical-identity";
import { indexDiscoveryCatalog } from "@/shared/lib/reviewed-catalog";
import { projectMetadataCatalogRows,metadataOnlyWorks } from "@/shared/lib/metadata-catalog";
import {
  applySearchTagsToFilters,
  buildHardFilterTags,
  isSourceCompatibleWithTags,
  parseSearchExpression,
  rankHybridScore,
  type SearchCatalogCandidate,
  boundIntelligenceCandidates,
} from "@/shared/lib/search-intelligence";
import type { FilterList, SourceMetadata } from "@/shared/sources/source-types";
import { isSearchSourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { useUrlPagination } from "@/shared/hooks/use-url-pagination";
import { useCatalogBrowserReady } from "@/shared/hooks/use-catalog-browser-ready";

export function useSearchCatalog() {
  const isMounted = useCatalogBrowserReady();
  const searchParams = useSearchParams();
  const query = searchParams?.get("q") || "";
  const [localQuery, setLocalQuery] = React.useState(query);
  const [page, setPage] = useUrlPagination();
  const router = useRouter();
  const searchParamsString = searchParams?.toString() || "";
  const previousQuery = React.useRef(query);
  const searchTimeout = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingSearch = React.useCallback(() => {
    if (searchTimeout.current !== null) {
      clearTimeout(searchTimeout.current);
      searchTimeout.current = null;
    }
  }, []);

  const navigateToQuery = React.useCallback((value: string) => {
    const nextQuery = value.trim();
    if (nextQuery === query) return;
    const params = new URLSearchParams(searchParamsString);
    params.delete("page");
    if (nextQuery) params.set("q", nextQuery);
    else params.delete("q");
    setPage(1);
    const suffix = params.toString();
    router.push(suffix ? `/search?${suffix}` : "/search");
  }, [query, router, searchParamsString, setPage]);

  React.useEffect(() => {
    cancelPendingSearch();
    // URL navigation (including Back/Forward) wins over a pending input edit.
    // Never submit a stale debounced value when the committed URL changes.
    if (previousQuery.current !== query) {
      previousQuery.current = query;
      setLocalQuery(query);
      return;
    }
    if (localQuery.trim() === query) return;
    searchTimeout.current = setTimeout(() => navigateToQuery(localQuery), 800);
    return cancelPendingSearch;
  }, [localQuery, query, navigateToQuery, cancelPendingSearch]);

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    cancelPendingSearch();
    navigateToQuery(localQuery);
  };

  const [localSources, setLocalSources] = React.useState<SourceMetadata[]>(
    () => isMounted ? dynamicSourceRegistry.getAll() : []
  );

  const loadLocalSources = React.useCallback(() => {
    setLocalSources(dynamicSourceRegistry.getAll());
  }, []);

  React.useEffect(() => {
    loadLocalSources();
    const handleUpdate = () => loadLocalSources();
    window.addEventListener("sources_updated", handleUpdate);
    return () => window.removeEventListener("sources_updated", handleUpdate);
  }, [loadLocalSources]);

  const { data: sourcesData, isLoading: isSourcesLoading } = useQuery(sourceQueryOptions);

  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const preferredLanguages = useSettingsStore((state) => state.preferredLanguages);
  const dataSaver = useSettingsStore((state) => state.dataSaver);
  const savedLibraryMap = useLibraryStore((state) => state.items);
  const verifiedSourceIndex = React.useMemo(() => indexDiscoveryCatalog(
    groupVerifiedCatalogEntries(Object.values(savedLibraryMap).filter(item => item.isBookmarked !== false))
  ), [savedLibraryMap]);

  const searchableSources = React.useMemo(() => {
    // The shell may warm this query before the streamed search route hydrates.
    // Match the server's empty registry until the route has mounted.
    if (!isMounted) return [];
    const sources = [...(sourcesData || [])];
    localSources.forEach((localSource) => {
      if (!sources.find((source) => source.id === localSource.id)) {
        sources.push(localSource);
      }
    });

    return sources.filter((source) => {
      if (source.maintenance || !isSearchSourceSystemEligible(source)) return false;
      if (source.isNsfw && hideNsfw) return false;
      return true;
    });
  }, [isMounted, sourcesData, localSources, hideNsfw]);

  const searchFilterStore = useSearchFilterStore();
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const selectedSources = searchFilterStore.selectedSources;
  const hasCustomizedSources = searchFilterStore.hasCustomizedSources;

  const defaultActiveSourceIds = React.useMemo(() => {
    if (!searchableSources.length) return [];
    const disabledSet = new Set(disabledSources);
    const active = searchableSources
      .filter((source) => !disabledSet.has(source.id))
      .map((source) => source.id);
    return active.length > 0 ? active : searchableSources.map((source) => source.id);
  }, [searchableSources, disabledSources]);

  const activeSelectedSources = React.useMemo(() => {
    if (!searchableSources.length) return [];
    if (!hasCustomizedSources || selectedSources === null) {
      return defaultActiveSourceIds;
    }
    const filtered = selectedSources.filter((id) =>
      searchableSources.some((source) => source.id === id)
    );
    // Explicit zero-selected-source state: user intentionally unchecked all sources
    return filtered;
  }, [hasCustomizedSources, selectedSources, searchableSources, defaultActiveSourceIds]);

  const toggleSource = (id: string) => {
    searchFilterStore.toggleSource(id, defaultActiveSourceIds);
  };

  const genres = searchFilterStore.genres;
  const formats = searchFilterStore.formats;
  const status = searchFilterStore.status;
  const sort = searchFilterStore.sort;
  const genreIncludeMode = searchFilterStore.genreIncludeMode;
  const genreExcludeMode = searchFilterStore.genreExcludeMode;

  const filterCapableSourceIds = React.useMemo(
    () =>
      activeSelectedSources.filter((sourceId) =>
        searchableSources.some(
          (source) => source.id === sourceId && source.capabilities?.filters === true
        )
      ),
    [activeSelectedSources, searchableSources]
  );

  const filtersQueries = useQueries({
    queries: filterCapableSourceIds.map((sourceId) => ({
      queryKey: ["sourceFilters", sourceId],
      queryFn: (): Promise<FilterList> => apiClient.getFilters(sourceId),
      staleTime: 5 * 60 * 1000,
      retry: false,
    })),
  });

  const isFiltersLoading = filtersQueries.some(
    (filterQuery) => filterQuery.isLoading || filterQuery.isFetching
  );
  const hasFiltersError = filtersQueries.some((filterQuery) => filterQuery.isError);
  const isCapabilitiesLoaded =
    filtersQueries.filter((filterQuery) => filterQuery.isSuccess).length ===
    filterCapableSourceIds.length;

  const dynamicFilters = React.useMemo(() => {
    const sourceFilters = filterCapableSourceIds.flatMap((sourceId, index) => {
      const provider = filtersQueries[index];
      const filters = provider?.isSuccess ? provider.data : undefined;
      return filters ? [{ sourceId, filters }] : [];
    });
    return mergeFilters(sourceFilters);
  }, [filterCapableSourceIds, filtersQueries]);

  useSearchPruning({
    activeSelectedSources,
    isStillLoading: isFiltersLoading,
    hasError: hasFiltersError,
    isCapabilitiesLoaded,
    dynamicFilters,
    pruneFilters: searchFilterStore.pruneFilters,
  });

  const parsedQuery = React.useMemo(
    () => parseSearchExpression(query, dynamicFilters),
    [query, dynamicFilters]
  );

  const activeFilters = React.useMemo(
    () =>
      applySearchTagsToFilters(
        { genres, formats, status, sort, genreIncludeMode, genreExcludeMode },
        parsedQuery.tags
      ),
    [genres, formats, status, sort, genreIncludeMode, genreExcludeMode, parsedQuery.tags]
  );

  const hardFilterTags = React.useMemo(
    () => buildHardFilterTags(activeFilters, dynamicFilters),
    [activeFilters, dynamicFilters]
  );

  const hasStructuredFilters =
    genres.length > 0 ||
    formats.length > 0 ||
    Boolean(status) ||
    parsedQuery.tags.length > 0;
  const hasDrawerFilters =
    hasStructuredFilters ||
    (Boolean(sort) && sort !== "popular");

  // /search doubles as a discovery catalog. An empty text query is still
  // actionable: the default sort shows the popular catalog, while "latest"
  // switches to each source's latest feed.
  const hasSearchIntent = activeSelectedSources.length > 0;
  const useCatalogEndpoint =
    !parsedQuery.textQuery.trim() && !hasStructuredFilters;
  const catalogMode =
    sort === "latest" || sort === "update" ? "latest" : "popular";

  useSearchReset({
    activeSelectedSources,
    genres,
    formats,
    status,
    sort,
    genreIncludeMode,
    genreExcludeMode,
    query,
    setPage,
  });

  const eligibleSourceIds = React.useMemo(
    () =>
      activeSelectedSources.filter((sourceId) => {
        const source = searchableSources.find((item) => item.id === sourceId);
        const unavailable =
          !source || !isSearchSourceSystemEligible(source);
        return (
          !unavailable &&
          isSourceCompatibleWithTags(
            sourceId,
            hardFilterTags,
            dynamicFilters,
            genreIncludeMode
          )
        );
      }),
    [activeSelectedSources, searchableSources, hardFilterTags, dynamicFilters, genreIncludeMode]
  );

  const queryClient = useQueryClient();

  const searchQueries = useQueries({
    queries: activeSelectedSources.map((sourceId) => {
      const source = searchableSources.find((item) => item.id === sourceId);
      const isUnreachable =
        !source || !isSearchSourceSystemEligible(source);
      const isTagCompatible = isSourceCompatibleWithTags(
        sourceId,
        hardFilterTags,
        dynamicFilters,
        genreIncludeMode
      );
      const payload = buildPayloadForSource(
        sourceId,
        dynamicFilters,
        activeFilters
      );

      const requestMode = useCatalogEndpoint
        ? `catalog:${catalogMode}`
        : "search";

      let isExhausted = false;
      for (let previousPage = 1; previousPage < page; previousPage++) {
        const previous = queryClient.getQueryData<{ hasNextPage?: boolean }>([
          "searchSource",
          sourceId,
          requestMode,
          parsedQuery.textQuery,
          hideNsfw,
          payload,
          previousPage,
          preferredLanguages,
          dataSaver,
        ]);
        if (previous?.hasNextPage === false) {
          isExhausted = true;
          break;
        }
      }

      return {
        queryKey: [
          "searchSource",
          sourceId,
          requestMode,
          parsedQuery.textQuery,
          hideNsfw,
          payload,
          page,
          preferredLanguages,
          dataSaver,
        ],
        queryFn: async ({ signal }: { signal?: AbortSignal }) => {
          if (useCatalogEndpoint) {
            let catalogResult;
            if (catalogMode === "latest" && source?.capabilities.latest) {
              catalogResult = await apiClient.getLatest(sourceId, page);
            } else if (source?.capabilities.popular) {
              catalogResult = await apiClient.getPopular(sourceId, page);
            } else if (source?.capabilities.latest) {
              catalogResult = await apiClient.getLatest(sourceId, page);
            }

            if (catalogResult) {
              return {
                sourceId,
                query: "",
                page,
                results: catalogResult.mangas || [],
                hasNextPage: catalogResult.hasNextPage,
              };
            }
          }

          return apiClient.search(
            sourceId,
            parsedQuery.textQuery,
            page,
            payload,
            hideNsfw,
            { signal }
          );
        },
        enabled:
          hasSearchIntent &&
          !isExhausted &&
          !isUnreachable &&
          (!hasStructuredFilters || !isFiltersLoading) &&
          isTagCompatible,
        refetchOnMount: true,
        // Exact-key cached data is retained by React Query. Never show results
        // from a different query, filter or page as if they were current.
      };
    }),
  });

  const resultsBySource = React.useMemo(() => {
    const results: Record<
      string,
      { results: any[]; hasNextPage?: boolean; error?: string }
    > = {};

    if (!hasSearchIntent) return results;

    activeSelectedSources.forEach((sourceId, index) => {
      const source = searchableSources.find((item) => item.id === sourceId);
      const isUnreachable =
        !source || !isSearchSourceSystemEligible(source);
      const isTagCompatible = isSourceCompatibleWithTags(
        sourceId,
        hardFilterTags,
        dynamicFilters,
        genreIncludeMode
      );

      if (!isTagCompatible) {
        results[sourceId] = { results: [], hasNextPage: false };
        return;
      }

      if (isUnreachable) {
        results[sourceId] = {
          error: `Sumber sedang mengalami gangguan (${
            source?.status === "in-fix" ? "dalam perbaikan" : "tidak tersedia"
          })`,
          results: [],
        };
        return;
      }

      const searchQuery = searchQueries[index];
      if (searchQuery?.data) {
        results[sourceId] = {
          results: searchQuery.data.results || [],
          hasNextPage: searchQuery.data.hasNextPage,
        };
      } else if (searchQuery?.error) {
        results[sourceId] = {
          error: (searchQuery.error as Error).message || "Error",
          results: [],
        };
      }
    });

    return results;
  }, [
    hasSearchIntent,
    activeSelectedSources,
    searchableSources,
    hardFilterTags,
    dynamicFilters,
    genreIncludeMode,
    searchQueries,
  ]);

  const rawSearchMangas = React.useMemo(() => {
    const flattened: Array<{ manga: any; sourceId: string }> = [];
    const sourceArrays = Object.entries(resultsBySource).map(
      ([sourceId, result]) => ({
        sourceId,
        items: result.results || [],
      })
    );

    let maxLength = 0;
    sourceArrays.forEach((source) => {
      maxLength = Math.max(maxLength, source.items.length);
    });

    for (let index = 0; index < maxLength; index++) {
      for (const source of sourceArrays) {
        if (source.items[index]) {
          flattened.push({
            manga: source.items[index],
            sourceId: source.sourceId,
          });
        }
      }
    }

    return clusterCanonicalResults(flattened, {
      mergePolicy: "verified-only",
      verifiedIndex: verifiedSourceIndex,
    }).map((cluster) => ({
      canonicalKey: cluster.canonicalKey,
      manga: cluster.primaryResult,
      sourceId: cluster.primaryResult.sourceId,
      sourceBindings: cluster.sourceBindings,
    }));
  }, [resultsBySource, verifiedSourceIndex]);

  const intelligenceCandidates = React.useMemo<SearchCatalogCandidate[]>(
    () =>
      boundIntelligenceCandidates(rawSearchMangas.map((item) => ({
        canonicalKey: item.canonicalKey,
        sourceId: item.sourceId,
        mangaId: item.manga.id,
        title: item.manga.title,
        coverUrl: item.manga.coverUrl,
        originalTitle: item.manga.originalTitle,
        alternativeTitles: item.manga.alternativeTitles,
        author: item.manga.author,
        description: item.manga.description,
        format: item.manga.format,
        status: item.manga.status,
        score: item.manga.score,
        sourceBindings: item.sourceBindings,
        isNsfw: item.manga.isNsfw,
        contentRating: item.manga.contentRating,
      }))),
    [rawSearchMangas]
  );

  const filterPartial = hasStructuredFilters && (
    eligibleSourceIds.length < activeSelectedSources.length ||
    searchQueries.some((result) => result.data?.partial === true || result.isError) ||
    eligibleSourceIds.some(sourceId => {
      const payload = buildPayloadForSource(sourceId, dynamicFilters, activeFilters);
      const count = (value?: string | string[]) => Array.isArray(value) ? value.length : value ? 1 : 0;
      return count(payload["genre[]"]) < activeFilters.genres.length ||
        count(payload["format[]"]) < activeFilters.formats.length ||
        count(payload.status) < (activeFilters.status ? 1 : 0);
    })
  );
  const sourceSearchSettled = searchQueries.every(
    (sourceQuery) => sourceQuery.data || sourceQuery.fetchStatus !== "fetching"
  );
  const candidateSignature = intelligenceCandidates
    .map((candidate) => candidate.canonicalKey)
    .join("|");
  const tagSignature = hardFilterTags
    .map((tag) => `${tag.category}:${tag.operator ?? "include"}:${tag.id}`)
    .join("|");

  const intelligenceQuery = useQuery({
    queryKey: [
      "searchIntelligence",
      parsedQuery.textQuery,
      tagSignature,
      genreIncludeMode,
      genreExcludeMode,
      candidateSignature,
      hideNsfw,
    ],
    queryFn: () =>
      apiClient.rankSearchIntelligence(
        parsedQuery.textQuery,
        hardFilterTags,
        intelligenceCandidates
      ),
    enabled:
      hasSearchIntent &&
      sourceSearchSettled &&
      !hasStructuredFilters &&
      (Boolean(parsedQuery.textQuery) || hardFilterTags.length > 0),
    retry: false,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: true,
  });

  const catalogMatches = React.useMemo(() => {
    const matches = intelligenceQuery.data?.catalogMatches ?? [];

    return matches.flatMap((candidate) => {
      const availableBindings = (candidate.sourceBindings ?? []).filter(
        (binding) => eligibleSourceIds.includes(binding.sourceId)
      );
      const fallbackBinding = eligibleSourceIds.includes(candidate.sourceId)
        ? {
            sourceId: candidate.sourceId,
            mangaId: candidate.mangaId,
            title: candidate.title,
            coverUrl: candidate.coverUrl,
          }
        : undefined;
      // Cached metadata belongs to the candidate's own provider reference.
      // Never promote an unrelated cached alternate to primary.
      if (!fallbackBinding || (hideNsfw && classifyContent(candidate) === "NSFW")) return [];
      const primaryBinding = availableBindings.find(binding =>
        binding.sourceId === fallbackBinding.sourceId && binding.mangaId === fallbackBinding.mangaId
      ) ?? fallbackBinding;
      const safeBindings = filterVerifiedSourceBindings(
        availableBindings,
        primaryBinding,
        verifiedSourceIndex,
      );

      return [
        {
          canonicalKey: verifiedCatalogKey(primaryBinding.sourceId, primaryBinding.mangaId, verifiedSourceIndex),
          sourceId: primaryBinding.sourceId,
          sourceBindings: safeBindings,
          manga: {
            id: primaryBinding.mangaId,
            title: candidate.title,
            coverUrl: candidate.coverUrl || primaryBinding.coverUrl || "",
            originalTitle: candidate.originalTitle,
            alternativeTitles: candidate.alternativeTitles,
            externalWorkIds: candidate.externalWorkIds,
            author: candidate.author,
            description: candidate.description,
            format: candidate.format,
            status: candidate.status,
            score: candidate.score,
            isNsfw: candidate.isNsfw,
            contentRating: candidate.contentRating,
            sourceId: primaryBinding.sourceId,
            sourceBindings: safeBindings,
          },
        },
      ];
    });
  }, [intelligenceQuery.data?.catalogMatches, eligibleSourceIds, verifiedSourceIndex, hideNsfw]);

  const combinedResults = React.useMemo(
    () => projectMetadataCatalogRows(
      reconcileCatalogRows(rawSearchMangas, catalogMatches, verifiedSourceIndex),
      intelligenceQuery.data?.metadataWorks ?? [],
    ),
    [rawSearchMangas, catalogMatches, verifiedSourceIndex, intelligenceQuery.data?.metadataWorks]
  );

  const searchMangas = React.useMemo(() => {
    const results = combinedResults.filter(row => !hideNsfw || classifyContent(row.manga) !== "NSFW");

    if (sort === "rating") {
      return results.sort((a, b) => {
        const scoreA =
          typeof a.manga.score === "number" && a.manga.score > 0
            ? a.manga.score
            : -1;
        const scoreB =
          typeof b.manga.score === "number" && b.manga.score > 0
            ? b.manga.score
            : -1;
        if (scoreA === -1 && scoreB === -1) return 0;
        if (scoreA === -1) return 1;
        if (scoreB === -1) return -1;
        return scoreB - scoreA;
      });
    }

    if (!parsedQuery.textQuery) {
      if (sort === "title" || sort === "alphabet" || sort === "alphabetical") {
        return results.sort((a, b) =>
          String(a.manga.title || "").localeCompare(
            String(b.manga.title || ""),
            "id",
            { sensitivity: "base" }
          )
        );
      }
      return results;
    }

    const semanticScores = intelligenceQuery.data?.scores ?? {};
    return results.sort((a, b) => {
      const candidateA: SearchCatalogCandidate = {
        canonicalKey: a.canonicalKey,
        sourceId: a.sourceId,
        mangaId: a.manga.id,
        title: a.manga.title,
        originalTitle: a.manga.originalTitle,
        alternativeTitles: a.manga.alternativeTitles,
        author: a.manga.author,
      };
      const candidateB: SearchCatalogCandidate = {
        canonicalKey: b.canonicalKey,
        sourceId: b.sourceId,
        mangaId: b.manga.id,
        title: b.manga.title,
        originalTitle: b.manga.originalTitle,
        alternativeTitles: b.manga.alternativeTitles,
        author: b.manga.author,
      };
      return (
        rankHybridScore(
          parsedQuery.textQuery,
          candidateB,
          semanticScores[b.canonicalKey]
        ) -
        rankHybridScore(
          parsedQuery.textQuery,
          candidateA,
          semanticScores[a.canonicalKey]
        )
      );
    });
  }, [
    combinedResults,
    hideNsfw,
    sort,
    parsedQuery.textQuery,
    intelligenceQuery.data?.scores,
  ]);

  const hasNextPage = Object.values(resultsBySource).some(
    (result) => result.hasNextPage
  );

  const errorsToDisplay = Object.entries(resultsBySource)
    .filter(([sourceId]) => eligibleSourceIds.includes(sourceId))
    .map(([sourceId, result]) =>
      result.error ? { sourceId, error: result.error } : null
    )
    .filter(Boolean) as { sourceId: string; error: string }[];

  const isInitialLoading =
    !isMounted || isSourcesLoading || (hasStructuredFilters && isFiltersLoading) ||
    (hasSearchIntent && searchQueries.some(
      (sourceQuery) =>
        sourceQuery.fetchStatus === "fetching" && !sourceQuery.data
    ));
  const allSourcesFailed =
    eligibleSourceIds.length > 0 &&
    errorsToDisplay.length === eligibleSourceIds.length;
  const hasActiveFilters =
    hasDrawerFilters || parsedQuery.tags.length > 0;

  const resetFilterRouteIntent = React.useCallback(() => {
    const resolvedTagTokens = new Set(
      parsedQuery.tags.map((tag) => tag.raw.toLowerCase())
    );
    const nextQuery = query
      .split(/\s+/)
      .filter((token) => !resolvedTagTokens.has(token.toLowerCase()))
      .join(" ")
      .trim();

    const params = new URLSearchParams(searchParamsString);
    params.delete("page");
    if (nextQuery) params.set("q", nextQuery);
    else params.delete("q");

    setLocalQuery(nextQuery);
    setPage(1);
    const suffix = params.toString();
    router.replace(suffix ? `/search?${suffix}` : "/search", { scroll: false });
  }, [parsedQuery.tags, query, router, searchParamsString, setPage]);

  return {
    appliedFilters: [
      ...genres.map((id) => ({ key: `genre:${id}`, label: `${id.startsWith("-") ? "Bukan " : ""}${dynamicFilters.genres.find((item) => item.id === (id.startsWith("-") ? id.slice(1) : id))?.label ?? (id.startsWith("-") ? id.slice(1) : id)}`,
        remove: () => searchFilterStore.applyFilters({ genres: genres.filter((item) => item !== id), formats, status, sort }) })),
      ...formats.map((id) => ({ key: `format:${id}`, label: dynamicFilters.formats.find((item) => item.id === id)?.label ?? id,
        remove: () => searchFilterStore.applyFilters({ genres, formats: formats.filter((item) => item !== id), status, sort }) })),
      ...(status ? [{ key: "status", label: dynamicFilters.statuses.find((item) => item.id === status)?.label ?? status,
        remove: () => searchFilterStore.applyFilters({ genres, formats, status: "", sort }) }] : []),
    ],
    resetAppliedFilters: () => { searchFilterStore.resetFilters(); resetFilterRouteIntent(); },
    localQuery,
    setLocalQuery,
    query,
    page,
    setPage,
    searchableSources,
    activeSelectedSources,
    toggleSource,
    searchMangas,
    metadataOnly:page===1&&!hasActiveFilters&&Boolean(parsedQuery.textQuery)?metadataOnlyWorks(combinedResults,[...(intelligenceQuery.data?.metadataWorks??[]),...(intelligenceQuery.data?.metadataDiscovery??[])]):[],
    hasNextPage,
    errorsToDisplay,
    isInitialLoading,
    allSourcesFailed,
    hasActiveFilters,
    filterPartial,
    hasSearchIntent,
    handleSearchSubmit,
    resetFilterRouteIntent,
    queryClient,
    dynamicFilters,
    parsedQuery,
    semanticAvailable: Boolean(intelligenceQuery.data?.semanticAvailable),
  };
}
