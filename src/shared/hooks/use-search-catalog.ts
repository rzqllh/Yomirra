"use client";

import * as React from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  useQuery,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { apiClient, type SourceHealthSummary } from "@/shared/api-client";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSourceHealthStore, type SourceHealth } from "@/shared/store/source-health-store";
import { useSearchReset } from "@/shared/hooks/use-search-reset";
import {
  mergeFilters,
  buildPayloadForSource,
  evaluateSourceFilterSupport,
  type SourceFilterSupportResult,
} from "@/shared/utils/filter-helpers";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";
import { clusterCanonicalResults, filterVerifiedSourceBindings, reconcileCatalogRows, verifiedCatalogKey } from "@/shared/lib/canonical-search";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { useLibraryStore } from "@/shared/store/library-store";
import { groupVerifiedCatalogEntries, } from "@/shared/lib/canonical-identity";
import { indexDiscoveryCatalog } from "@/shared/lib/reviewed-catalog";
import { projectMetadataCatalogRows,metadataOnlyWorks } from "@/shared/lib/metadata-catalog";
import {
  applySearchTagsToFilters,
  buildHardFilterTags,
  canonicalizeFilterValue,
  isSourceCompatibleWithTags,
  parseSearchExpression,
  rankHybridScore,
  type SearchCatalogCandidate,
  boundIntelligenceCandidates,
} from "@/shared/lib/search-intelligence";
import { extractDiscoverySearchIntent } from "@/shared/lib/search/discovery-intent";
import {
  computeCatalogParityReport,
  type CatalogFacets,
  type CatalogParityReport,
} from "@/shared/catalog/catalog-query-engine";
import {
  adaptSearchFiltersToCatalogQuery,
  normalizeUnifiedCatalogMode,
} from "@/shared/catalog/discovery-adapter";
import {
  buildCatalogIdentityLookup,
  isCatalogCoveragePartial,
  overlayCatalogIdentityOnManga,
  projectCatalogItemToLegacyShape,
} from "@/shared/catalog/project-catalog-item";
import { CATALOG_LANGUAGE_LABELS, orderCatalogLanguages } from "@/shared/catalog/languages";
import type { FilterList, MangaItem, SourceMetadata } from "@/shared/sources/source-types";
import { isSearchSourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { isSourceHealthyForDiscovery } from "@/shared/sources/health-evidence";
import { useUrlPagination } from "@/shared/hooks/use-url-pagination";
import { useCatalogBrowserReady } from "@/shared/hooks/use-catalog-browser-ready";

const CLIENT_HEALTH_FRESH_MS = 5 * 60_000;

export function isSourceHealthyForDefaultSearch(
  serverHealth?: SourceHealthSummary,
  clientHealth?: SourceHealth,
  now = Date.now(),
): boolean {
  if (!isSourceHealthyForDiscovery(serverHealth)) return false;
  if (clientHealth) {
    const lastAt = Math.max(clientHealth.lastSuccessAt ?? 0, clientHealth.lastErrorAt ?? 0);
    const isFresh = lastAt > 0 && now >= lastAt && now - lastAt <= CLIENT_HEALTH_FRESH_MS;
    if (isFresh && clientHealth.status === "offline" && clientHealth.consecutiveFailures >= 2) {
      return false;
    }
  }
  return true;
}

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
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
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
      if (!localSource.isNsfw && !sources.find((source) => source.id === localSource.id)) {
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
  const clientHealthBySource = useSourceHealthStore((state) => state.healthBySource);
  const selectedSources = searchFilterStore.hasCustomizedSources ? searchFilterStore.selectedSources : null;
  // Only a tap in this search session can opt a disabled source back in.
  const [manualDisabledIds, setManualDisabledIds] = React.useState<string[]>([]);
  const explicitSources = React.useMemo(() => {
    if (!selectedSources?.length) return selectedSources; // [] deliberately selects nothing.
    const valid = selectedSources.filter(id =>
      searchableSources.some(source => source.id === id) &&
      (!disabledSources.includes(id) || manualDisabledIds.includes(id))
    );
    return valid.length ? valid : null;
  }, [selectedSources, searchableSources, disabledSources, manualDisabledIds]);

  React.useEffect(() => {
    // An empty or still-loading registry cannot establish that a saved ID is gone.
    if (!sourcesData || !searchableSources.length || !selectedSources?.length ||
        explicitSources?.length === selectedSources.length) return;
    useSearchFilterStore.setState({
      selectedSources: explicitSources,
      hasCustomizedSources: explicitSources !== null,
    });
  }, [sourcesData, searchableSources, selectedSources, explicitSources]);
  const hasHealthClient = typeof apiClient.getHealth === "function";
  const sourceHealthQuery = useQuery({
    queryKey: ["sources-health"],
    queryFn: () => apiClient.getHealth(AbortSignal.timeout?.(3_000)),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: isMounted && hasHealthClient,
  });
  const defaultHealthPending =
    explicitSources === null &&
    hasHealthClient &&
    (!isMounted || sourceHealthQuery.isPending);

  const defaultActiveSourceIds = React.useMemo(() => {
    if (!searchableSources.length) return [];
    const disabledSet = new Set(disabledSources);
    const base = searchableSources.filter((source) => !disabledSet.has(source.id));
    const healthy = base.filter((source) =>
      isSourceHealthyForDefaultSearch(
        sourceHealthQuery.data?.[source.id],
        clientHealthBySource[source.id],
      ),
    );
    return (healthy.length > 0 ? healthy : base).map((source) => source.id);
  }, [searchableSources, disabledSources, sourceHealthQuery.data, clientHealthBySource]);

  const activeSelectedSources = explicitSources ?? defaultActiveSourceIds;

  const toggleSource = (id: string) => {
    if (disabledSources.includes(id)) {
      setManualDisabledIds(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
    }
    searchFilterStore.toggleSource(id, defaultActiveSourceIds);
  };

  const genres = searchFilterStore.genres;
  const excludedGenres = searchFilterStore.excludedGenres;
  const formats = searchFilterStore.formats;
  const status = searchFilterStore.status;
  const statuses = React.useMemo(() => {
    const list = searchFilterStore.statuses ?? [];
    if (list.length > 0) return list;
    return status ? [status] : [];
  }, [searchFilterStore.statuses, status]);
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

  const hasSiteConfigClient = typeof apiClient.getSiteConfig === "function";
  const hasUnifiedCatalogClient = typeof apiClient.queryUnifiedCatalog === "function";
  const siteConfigQuery = useQuery({
    queryKey: ["siteConfigCatalogMode"],
    queryFn: ({ signal }) => apiClient.getSiteConfig({ signal }),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: isMounted && hasSiteConfigClient && hasUnifiedCatalogClient,
  });
  const siteConfigPending =
    hasSiteConfigClient && hasUnifiedCatalogClient && (!isMounted || siteConfigQuery.isPending);
  const unifiedCatalogMode = normalizeUnifiedCatalogMode(
    hasSiteConfigClient && hasUnifiedCatalogClient
      ? siteConfigQuery.data?.unifiedCatalogMode
      : "off",
  );
  const shouldRunLegacyCatalogEarly =
    !siteConfigPending && unifiedCatalogMode !== "active";
  const [hybridLiveFiltersEnabled, setHybridLiveFiltersEnabled] = React.useState(false);
  const { selectedLanguages } = searchFilterStore;
  const hasLanguageFilter =
    unifiedCatalogMode === "active" && !hybridLiveFiltersEnabled && selectedLanguages.length > 0;
  const languageKey = selectedLanguages.join(",");
  const previousLanguageKey = React.useRef(languageKey);
  React.useEffect(() => {
    if (previousLanguageKey.current === languageKey) return;
    previousLanguageKey.current = languageKey;
    if (unifiedCatalogMode === "active" && !hybridLiveFiltersEnabled) setPage(1);
  }, [languageKey, unifiedCatalogMode, hybridLiveFiltersEnabled, setPage]);

  const filtersQueries = useQueries({
    queries: filterCapableSourceIds.map((sourceId) => ({
      queryKey: ["sourceFilters", sourceId, hideNsfw],
      queryFn: (): Promise<FilterList> => apiClient.getFilters(sourceId),
      staleTime: 5 * 60 * 1000,
      retry: false,
      enabled: !defaultHealthPending && (shouldRunLegacyCatalogEarly || hybridLiveFiltersEnabled),
    })),
  });

  const isFiltersLoading = filtersQueries.some(
    (filterQuery) => filterQuery.isLoading || filterQuery.isFetching
  );
  const hasFiltersError = filtersQueries.some((filterQuery) => filterQuery.isError);

  const legacyDynamicFilters = React.useMemo(() => {
    const sourceFilters = filterCapableSourceIds.flatMap((sourceId, index) => {
      const provider = filtersQueries[index];
      const filters = provider?.isSuccess ? provider.data : undefined;
      return filters ? [{ sourceId, filters }] : [];
    });
    return mergeFilters(sourceFilters);
  }, [filterCapableSourceIds, filtersQueries]);

  // A missing facet is not consent to broaden the search. Keep explicit
  // selections until the user changes them; the compatibility gate below
  // excludes providers that cannot establish the requested constraint.

  const parsedExpression = React.useMemo(
    () => parseSearchExpression(query, legacyDynamicFilters),
    [query, legacyDynamicFilters]
  );

  const parsedDiscoveryIntent = React.useMemo(
    () => extractDiscoverySearchIntent(parsedExpression.textQuery, { hideNsfw }),
    [parsedExpression.textQuery, hideNsfw]
  );

  const parsedQuery = React.useMemo(
    () =>
      parsedDiscoveryIntent.applied
        ? { ...parsedExpression, textQuery: parsedDiscoveryIntent.textQuery }
        : parsedExpression,
    [parsedExpression, parsedDiscoveryIntent]
  );

  const activeFilters = React.useMemo(() => {
    const merged = applySearchTagsToFilters(
      { genres, excludedGenres, formats, status, statuses, sort },
      parsedExpression.tags
    );
    if (!parsedDiscoveryIntent.applied) return merged;

    const nextGenres = [...merged.genres];
    const nextExcluded = [...merged.excludedGenres];
    const nextFormats = [...merged.formats];
    const nextStatuses = [...merged.statuses];

    for (const rawGenre of parsedDiscoveryIntent.extractedGenres) {
      const id = canonicalizeFilterValue("genre", rawGenre, rawGenre).id;
      if (id && !nextGenres.includes(id) && !nextExcluded.includes(id)) {
        nextGenres.push(id);
      }
    }
    for (const rawExcluded of parsedDiscoveryIntent.excludedGenres) {
      const id = canonicalizeFilterValue("genre", rawExcluded, rawExcluded).id;
      if (id && !nextExcluded.includes(id) && !nextGenres.includes(id)) {
        nextExcluded.push(id);
      }
    }
    for (const rawFormat of parsedDiscoveryIntent.extractedFormats) {
      const id = canonicalizeFilterValue("format", rawFormat, rawFormat).id;
      if (id && !nextFormats.includes(id)) {
        nextFormats.push(id);
      }
    }
    for (const rawStatus of parsedDiscoveryIntent.extractedStatuses) {
      const id = canonicalizeFilterValue("status", rawStatus, rawStatus).id;
      if (id && !nextStatuses.includes(id)) {
        nextStatuses.push(id);
      }
    }

    const hasCustomSort = Boolean(sort) && sort !== "popular";
    const nextSort =
      !hasCustomSort &&
      parsedDiscoveryIntent.sortHint &&
      parsedDiscoveryIntent.sortHint !== "relevance"
        ? parsedDiscoveryIntent.sortHint
        : merged.sort;

    return {
      genres: nextGenres,
      excludedGenres: nextExcluded,
      formats: nextFormats,
      status: nextStatuses[0] ?? "",
      statuses: nextStatuses,
      sort: nextSort,
    };
  }, [
    genres,
    excludedGenres,
    formats,
    status,
    statuses,
    sort,
    parsedExpression.tags,
    parsedDiscoveryIntent,
  ]);

  const hardFilterTags = React.useMemo(() => {
    const built = buildHardFilterTags(activeFilters, legacyDynamicFilters);
    const seen = new Set(
      built.map((tag) => `${tag.operator ?? "include"}:${tag.category}:${tag.id}`)
    );
    const extraExcludes = parsedQuery.tags.filter((tag) => {
      if (tag.operator !== "exclude" || tag.category === "genre") return false;
      const key = `${tag.operator}:${tag.category}:${tag.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [...built, ...extraExcludes];
  }, [activeFilters, legacyDynamicFilters, parsedQuery.tags]);

  const hasIntentFilters =
    parsedDiscoveryIntent.applied &&
    (parsedDiscoveryIntent.extractedGenres.length > 0 ||
      parsedDiscoveryIntent.excludedGenres.length > 0 ||
      parsedDiscoveryIntent.extractedFormats.length > 0 ||
      parsedDiscoveryIntent.extractedStatuses.length > 0);
  const hasStructuredFilters =
    genres.length > 0 ||
    excludedGenres.length > 0 ||
    formats.length > 0 ||
    statuses.length > 0 ||
    Boolean(status) ||
    parsedQuery.tags.length > 0 ||
    hasIntentFilters;
  const hasDrawerFilters =
    hasStructuredFilters || hasLanguageFilter ||
    (Boolean(activeFilters.sort) && activeFilters.sort !== "popular");

  // /search doubles as a discovery catalog. An empty text query is still
  // actionable: the default sort shows the popular catalog, while "latest"
  // switches to each source's latest feed.
  const hasSearchIntent = activeSelectedSources.length > 0;
  const useCatalogEndpoint =
    !parsedQuery.textQuery.trim() && !hasStructuredFilters;
  const catalogMode =
    activeFilters.sort === "latest" || activeFilters.sort === "update" ? "latest" : "popular";

  const catalogQueryRequest = React.useMemo(
    () =>
      adaptSearchFiltersToCatalogQuery({
        surface: "cari",
        genreMode: genreIncludeMode === "OR" ? "or" : "and",
        genreExcludeMode: genreExcludeMode === "AND" ? "and" : "or",
        q: parsedQuery.textQuery,
        parseExpressions: false,
        selectedSources: activeSelectedSources,
        genres: activeFilters.genres,
        excludedGenres: activeFilters.excludedGenres,
        formats: activeFilters.formats,
        statuses: activeFilters.statuses,
        preferredLanguages,
        ...(hasLanguageFilter ? { languages: orderCatalogLanguages(selectedLanguages, preferredLanguages) } : {}),
        hideNsfw,
        sort: activeFilters.sort,
        page,
        pageSize: 24,
        onlyAvailable: false,
      }),
    [
      parsedQuery.textQuery,
      genreIncludeMode,
      genreExcludeMode,
      activeSelectedSources,
      activeFilters,
      preferredLanguages,
      hasLanguageFilter,
      selectedLanguages,
      hideNsfw,
      page,
    ],
  );

  const activeUnifiedQuery = useQuery({
    queryKey: ["unifiedCatalog", "cari", catalogQueryRequest, dataSaver],
    queryFn: ({ signal }) => apiClient.queryUnifiedCatalog(catalogQueryRequest, { signal }),
    staleTime: 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
    enabled:
      isMounted &&
      hasSearchIntent &&
      unifiedCatalogMode === "active" &&
      hasUnifiedCatalogClient,
  });

  const unifiedCatalogReady =
    unifiedCatalogMode === "active" &&
    activeUnifiedQuery.data?.available === true &&
    Array.isArray(activeUnifiedQuery.data.items);
  const unifiedCatalogFailed =
    unifiedCatalogMode === "active" &&
    (activeUnifiedQuery.isError ||
      (activeUnifiedQuery.isSuccess && activeUnifiedQuery.data?.available !== true));
  const isHybridCatalogPartial =
    unifiedCatalogReady &&
    isCatalogCoveragePartial(activeUnifiedQuery.data?.coverage, activeSelectedSources);
  const usePureUnifiedCatalog = unifiedCatalogMode === "active" && !isHybridCatalogPartial;
  React.useEffect(() => {
    setHybridLiveFiltersEnabled(isHybridCatalogPartial);
  }, [isHybridCatalogPartial]);
  const shouldRunLegacySearch = shouldRunLegacyCatalogEarly || isHybridCatalogPartial;

  const dynamicFilters = React.useMemo(() => {
    const facets =
      usePureUnifiedCatalog && unifiedCatalogReady ? activeUnifiedQuery.data?.facets : null;
    if (!facets) {
      if (siteConfigPending || (usePureUnifiedCatalog && !unifiedCatalogFailed)) {
        return {
          genres: [],
          formats: [],
          statuses: [],
          sorts: [
            { id: "popular", label: "Populer", supportedBy: activeSelectedSources, sourceValues: {} },
            { id: "latest", label: "Terbaru", supportedBy: activeSelectedSources, sourceValues: {} },
            { id: "title", label: "A-Z", supportedBy: activeSelectedSources, sourceValues: {} },
            { id: "relevance", label: "Relevan", supportedBy: activeSelectedSources, sourceValues: {} },
          ],
        };
      }
      return legacyDynamicFilters;
    }
    const mapOpts = (opts: CatalogFacets["genres"]) =>
      opts.map((opt) => ({
        id: opt.id,
        label: opt.label,
        supportedBy: activeSelectedSources,
        sourceValues: {},
      }));
    return {
      genres: mapOpts(facets.genres),
      formats: mapOpts(facets.formats),
      statuses: mapOpts(facets.statuses),
      sorts: [
        { id: "popular", label: "Populer", supportedBy: activeSelectedSources, sourceValues: {} },
        { id: "latest", label: "Terbaru", supportedBy: activeSelectedSources, sourceValues: {} },
        { id: "title", label: "A-Z", supportedBy: activeSelectedSources, sourceValues: {} },
        { id: "relevance", label: "Relevan", supportedBy: activeSelectedSources, sourceValues: {} },
      ],
    };
  }, [
    usePureUnifiedCatalog,
    unifiedCatalogReady,
    unifiedCatalogFailed,
    activeUnifiedQuery.data?.facets,
    siteConfigPending,
    legacyDynamicFilters,
    activeSelectedSources,
  ]);

  useSearchReset({
    activeSelectedSources,
    genres,
    excludedGenres,
    formats,
    status,
    statuses,
    sort,
    genreIncludeMode,
    genreExcludeMode,
    query,
    isReady: isMounted && !isSourcesLoading,
    setPage,
    ready: isMounted && !isSourcesLoading,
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
  const [searchCacheRevision, setSearchCacheRevision] = React.useState(0);
  React.useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      const key = event?.query?.queryKey;
      if (!Array.isArray(key) || key[0] !== "searchSource") return;
      const actionType = "action" in event ? event.action?.type : undefined;
      if (
        event.type === "removed" ||
        actionType === "invalidate" ||
        (actionType === "success" && typeof key[6] === "number" && key[6] < page)
      ) {
        setSearchCacheRevision((rev) => rev + 1);
      }
    });
  }, [queryClient, page]);

  const sourceExecutionSpecs = React.useMemo(() => {
    // A previous page can be invalidated without changing the query client.
    void searchCacheRevision;
    const requestMode = useCatalogEndpoint
      ? `catalog:${catalogMode}`
      : "search";
    const languagesKey = JSON.stringify(preferredLanguages ?? null);

    return activeSelectedSources.map((sourceId) => {
      const source = searchableSources.find((item) => item.id === sourceId);
      const isUnreachable =
        !source || !isSearchSourceSystemEligible(source);
      const isTagCompatible = isSourceCompatibleWithTags(
        sourceId,
        hardFilterTags,
        dynamicFilters,
        genreIncludeMode
      );
      const payload = buildPayloadForSource(sourceId, dynamicFilters, {
        genreIncludeMode,
        genreExcludeMode,
        genres: activeFilters.genres,
        excludedGenres: activeFilters.excludedGenres,
        formats: activeFilters.formats,
        status: activeFilters.statuses.length > 0 ? activeFilters.statuses : activeFilters.status,
        sort: activeFilters.sort,
      });

      const isExhausted =
        page > 1 &&
        queryClient
          .getQueryCache()
          .findAll({
            queryKey: [
              "searchSource",
              sourceId,
              requestMode,
              parsedQuery.textQuery,
              hideNsfw,
              payload,
            ],
            exact: false,
          })
          .some((cachedQuery) => {
            const [, , , , , , cachedPage, cachedLangs, cachedDataSaver] = cachedQuery.queryKey;
            return (
              typeof cachedPage === "number" &&
              cachedPage >= 1 &&
              cachedPage < page &&
              JSON.stringify(cachedLangs ?? null) === languagesKey &&
              cachedDataSaver === dataSaver &&
              cachedQuery.state.status === "success" &&
              !cachedQuery.state.isInvalidated &&
              cachedQuery.state.fetchStatus !== "fetching" &&
              (cachedQuery.state.data as { hasNextPage?: boolean } | undefined)?.hasNextPage === false
            );
          });

      return {
        sourceId,
        source,
        isUnreachable,
        isTagCompatible,
        payload,
        requestMode,
        isExhausted,
      };
    });
  }, [
    activeSelectedSources,
    searchableSources,
    hardFilterTags,
    dynamicFilters,
    genreIncludeMode,
    genreExcludeMode,
    activeFilters,
    useCatalogEndpoint,
    catalogMode,
    page,
    queryClient,
    searchCacheRevision,
    parsedQuery.textQuery,
    hideNsfw,
    preferredLanguages,
    dataSaver,
  ]);

  const searchQueries = useQueries({
    queries: sourceExecutionSpecs.map((spec) => ({
      queryKey: [
        "searchSource",
        spec.sourceId,
        spec.requestMode,
        parsedQuery.textQuery,
        hideNsfw,
        spec.payload,
        page,
        preferredLanguages,
        dataSaver,
      ],
      queryFn: async ({ signal }: { signal?: AbortSignal }) => {
        if (useCatalogEndpoint) {
          let catalogResult;
          if (catalogMode === "latest" && spec.source?.capabilities.latest) {
            catalogResult = await apiClient.getLatest(spec.sourceId, page);
          } else if (spec.source?.capabilities.popular) {
            catalogResult = await apiClient.getPopular(spec.sourceId, page);
          } else if (spec.source?.capabilities.latest) {
            catalogResult = await apiClient.getLatest(spec.sourceId, page);
          }

          if (catalogResult) {
            return {
              sourceId: spec.sourceId,
              query: "",
              page,
              results: catalogResult.mangas || [],
              hasNextPage: catalogResult.hasNextPage,
            };
          }
        }

        return apiClient.search(
          spec.sourceId,
          parsedQuery.textQuery,
          page,
          spec.payload,
          hideNsfw,
          { signal }
        );
      },
      enabled:
        !defaultHealthPending &&
        shouldRunLegacySearch &&
        hasSearchIntent &&
        !spec.isExhausted &&
        !spec.isUnreachable &&
        spec.isTagCompatible,
      refetchOnMount: true,
      // Exact-key cached data is retained by React Query. Never show results
      // from a different query, filter or page as if they were current.
    })),
  });

  const shadowCatalogQuery = useQuery({
    queryKey: ["unifiedCatalog", "shadow", "cari", catalogQueryRequest],
    queryFn: ({ signal }) => apiClient.queryUnifiedCatalog(catalogQueryRequest, { signal }),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    enabled:
      isMounted &&
      hasSearchIntent &&
      unifiedCatalogMode === "shadow" &&
      hasUnifiedCatalogClient,
  });

  const resultsBySource = React.useMemo(() => {
    const results: Record<
      string,
      { results: MangaItem[]; hasNextPage?: boolean; error?: string }
    > = {};

    if (!hasSearchIntent) return results;

    sourceExecutionSpecs.forEach((spec, index) => {
      if (!spec.isTagCompatible || spec.isExhausted) {
        results[spec.sourceId] = { results: [], hasNextPage: false };
        return;
      }

      if (spec.isUnreachable) {
        results[spec.sourceId] = {
          error: `Sumber sedang mengalami gangguan (${
            spec.source?.status === "in-fix" ? "dalam perbaikan" : "tidak tersedia"
          })`,
          results: [],
        };
        return;
      }

      const searchQuery = searchQueries[index];
      if (searchQuery?.data) {
        results[spec.sourceId] = {
          results: searchQuery.data.results || [],
          hasNextPage: searchQuery.data.hasNextPage,
        };
      } else if (searchQuery?.error) {
        results[spec.sourceId] = {
          error: (searchQuery.error as Error).message || "Error",
          results: [],
        };
      }
    });

    return results;
  }, [hasSearchIntent, sourceExecutionSpecs, searchQueries]);

  const rawSearchMangas = React.useMemo(() => {
    const flattened: Array<{ manga: MangaItem; sourceId: string }> = [];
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
        genres: item.manga.genres,
        format: item.manga.format,
        status: item.manga.status,
        score: item.manga.score,
        sourceBindings: item.sourceBindings,
        isNsfw: item.manga.isNsfw,
        contentRating: item.manga.contentRating,
      }))),
    [rawSearchMangas]
  );

  const filterPartial = shouldRunLegacySearch && hasStructuredFilters && (
    eligibleSourceIds.length < activeSelectedSources.length ||
    searchQueries.some((result) => result.data?.partial === true || result.isError) ||
    eligibleSourceIds.some(sourceId => {
      const payload = buildPayloadForSource(sourceId, dynamicFilters, { ...activeFilters, status: activeFilters.statuses });
      const count = (value?: string | string[]) => Array.isArray(value) ? value.length : value ? 1 : 0;
      return count(payload["genre[]"]) < activeFilters.genres.length + activeFilters.excludedGenres.length ||
        count(payload["format[]"]) < activeFilters.formats.length ||
        count(payload.status) < activeFilters.statuses.length;
    })
  );
  const sourceSearchSettled = !defaultHealthPending && searchQueries.every(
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
      shouldRunLegacySearch &&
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
      if (!fallbackBinding || (!isPreferenceContentVisible(candidate, { hideNsfw, showNonExplicit }))) return [];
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
  }, [intelligenceQuery.data?.catalogMatches, eligibleSourceIds, verifiedSourceIndex, hideNsfw, showNonExplicit]);

  const combinedResults = React.useMemo(
    () => projectMetadataCatalogRows(
      reconcileCatalogRows(rawSearchMangas, catalogMatches, verifiedSourceIndex),
      intelligenceQuery.data?.metadataWorks ?? [],
    ),
    [rawSearchMangas, catalogMatches, verifiedSourceIndex, intelligenceQuery.data?.metadataWorks]
  );

  const searchMangas = React.useMemo(() => {
    const results = combinedResults.filter(row => isPreferenceContentVisible(row.manga, { hideNsfw, showNonExplicit }));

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
    showNonExplicit,
    sort,
    parsedQuery.textQuery,
    intelligenceQuery.data?.scores,
  ]);

  const unifiedSearchMangas = React.useMemo(() => {
    if (!unifiedCatalogReady || !activeUnifiedQuery.data) return null;
    return activeUnifiedQuery.data.items
      .map((item) => {
        const projected = projectCatalogItemToLegacyShape(item);
        return {
          canonicalKey: item.workId,
          sourceId: projected.sourceId,
          sourceBindings: projected.sourceBindings,
          manga: projected,
        };
      })
      .filter((row) => isPreferenceContentVisible(row.manga, { hideNsfw, showNonExplicit }));
  }, [unifiedCatalogReady, activeUnifiedQuery.data, hideNsfw, showNonExplicit]);

  const hybridSearchData = React.useMemo(() => {
    if (!isHybridCatalogPartial || !activeUnifiedQuery.data) {
      return { rows: searchMangas, rescuedSources: new Set<string>() };
    }
    const identityLookup = buildCatalogIdentityLookup(activeUnifiedQuery.data.items);
    const enrichedRows = searchMangas.map((row) => {
      const nextManga = overlayCatalogIdentityOnManga(row.manga, row.sourceId, identityLookup);
      return {
        ...row,
        ...(nextManga.catalogWorkId ? { canonicalKey: nextManga.catalogWorkId } : {}),
        ...(nextManga.sourceBindings ? { sourceBindings: nextManga.sourceBindings } : {}),
        manga: nextManga,
      };
    });

    const erroredSourceIds = new Set(
      Object.entries(resultsBySource)
        .filter(([sid, res]) => eligibleSourceIds.includes(sid) && Boolean(res.error))
        .map(([sid]) => sid.toLowerCase()),
    );
    const rescuedSources = new Set<string>();

    if (erroredSourceIds.size > 0 && unifiedSearchMangas) {
      for (const fallbackRow of unifiedSearchMangas) {
        const sid = fallbackRow.sourceId.toLowerCase();
        if (!erroredSourceIds.has(sid)) continue;
        rescuedSources.add(sid);
        enrichedRows.push(fallbackRow);
      }
    }

    return { rows: enrichedRows, rescuedSources };
  }, [
    isHybridCatalogPartial,
    activeUnifiedQuery.data,
    searchMangas,
    resultsBySource,
    eligibleSourceIds,
    unifiedSearchMangas,
  ]);

  const effectiveSearchMangas = usePureUnifiedCatalog
    ? unifiedSearchMangas ?? []
    : isHybridCatalogPartial
      ? hybridSearchData.rows
      : searchMangas;

  const hasNextPage = usePureUnifiedCatalog
    ? Boolean(activeUnifiedQuery.data?.hasNextPage)
    : Object.values(resultsBySource).some((result) => result.hasNextPage);

  const errorsToDisplay = usePureUnifiedCatalog && unifiedCatalogReady
    ? (activeUnifiedQuery.data?.degradedSources ?? [])
        .filter((sourceId) => activeSelectedSources.includes(sourceId))
        .map((sourceId) => ({ sourceId, error: "Sumber sedang tidak tersedia" }))
    : (Object.entries(resultsBySource)
        .filter(
          ([sourceId]) =>
            eligibleSourceIds.includes(sourceId) &&
            !hybridSearchData.rescuedSources.has(sourceId.toLowerCase()),
        )
        .map(([sourceId, result]) =>
          result.error ? { sourceId, error: result.error } : null
        )
        .filter(Boolean) as { sourceId: string; error: string }[]);

  const isUsingUnifiedActivePending = usePureUnifiedCatalog;
  const isInitialLoading = isUsingUnifiedActivePending
    ? !isMounted ||
      isSourcesLoading ||
      siteConfigPending ||
      (hasSearchIntent && activeUnifiedQuery.isLoading)
    : !isMounted ||
      isSourcesLoading ||
      siteConfigPending ||
      (hasSearchIntent && defaultHealthPending) ||
      (hasStructuredFilters && isFiltersLoading) ||
      (hasSearchIntent &&
        searchQueries.some(
          (sourceQuery) =>
            sourceQuery.fetchStatus === "fetching" && !sourceQuery.data
        ));
  const allSourcesFailed = isUsingUnifiedActivePending
    ? unifiedCatalogFailed && !unifiedCatalogReady
    : (eligibleSourceIds.length > 0 &&
        errorsToDisplay.length === eligibleSourceIds.length &&
        hybridSearchData.rescuedSources.size === 0) ||
      (hasStructuredFilters &&
        hasFiltersError &&
        filterCapableSourceIds.length > 0 &&
        filtersQueries.every((fq) => fq.isError));
  const hasActiveFilters =
    hasDrawerFilters || parsedQuery.tags.length > 0;

  const unifiedCatalogShadowReport = React.useMemo<CatalogParityReport | null>(() => {
    if (
      unifiedCatalogMode !== "shadow" ||
      !shadowCatalogQuery.data?.available ||
      !sourceSearchSettled
    ) {
      return null;
    }
    try {
      return computeCatalogParityReport({
        request: catalogQueryRequest,
        legacyItems: searchMangas.map((row) => ({ ...row.manga, sourceId: row.sourceId })),
        legacyHasNextPage: Object.values(resultsBySource).some((result) => result.hasNextPage),
        catalogResult: {
          snapshotId: shadowCatalogQuery.data.snapshotId ?? "shadow",
          items: shadowCatalogQuery.data.items,
          facets: shadowCatalogQuery.data.facets,
          page: shadowCatalogQuery.data.page ?? page,
          pageSize: shadowCatalogQuery.data.pageSize ?? 24,
          totalMatched: shadowCatalogQuery.data.totalMatched,
          hasNextPage: shadowCatalogQuery.data.hasNextPage,
          degradedSources: shadowCatalogQuery.data.degradedSources ?? [],
          emptyReason: shadowCatalogQuery.data.emptyReason,
          appliedQuery: shadowCatalogQuery.data.appliedQuery ?? {
            q: catalogQueryRequest.q ?? "",
            sources: catalogQueryRequest.sources ? [...catalogQueryRequest.sources] : [],
            genres: catalogQueryRequest.genres ? [...catalogQueryRequest.genres] : [],
            genreMode: catalogQueryRequest.genreMode ?? "and",
            excludedGenres: catalogQueryRequest.excludedGenres
              ? [...catalogQueryRequest.excludedGenres]
              : [],
            formats: catalogQueryRequest.formats ? [...catalogQueryRequest.formats] : [],
            statuses: catalogQueryRequest.statuses ? [...catalogQueryRequest.statuses] : [],
            languages: catalogQueryRequest.languages ? [...catalogQueryRequest.languages] : [],
            hideNsfw: catalogQueryRequest.hideNsfw !== false,
            sort: catalogQueryRequest.sort ?? "popular",
          },
        },
      });
    } catch {
      return null;
    }
  }, [
    unifiedCatalogMode,
    shadowCatalogQuery.data,
    sourceSearchSettled,
    catalogQueryRequest,
    searchMangas,
    resultsBySource,
    page,
  ]);

  const filterSupportBySource = React.useMemo<Record<string, SourceFilterSupportResult>>(() => {
    const map: Record<string, SourceFilterSupportResult> = {};
    for (const sourceId of activeSelectedSources) {
      const source = searchableSources.find((item) => item.id === sourceId);
      const filterIdx = filterCapableSourceIds.indexOf(sourceId);
      const filterQuery = filterIdx >= 0 ? filtersQueries[filterIdx] : undefined;
      map[sourceId] = evaluateSourceFilterSupport({
        sourceId,
        capabilities: source?.capabilities,
        mergedFilters: dynamicFilters,
        query: parsedQuery.textQuery,
        activeFilters: {
          genres: activeFilters.genres,
          excludedGenres: activeFilters.excludedGenres,
          formats: activeFilters.formats,
          status: activeFilters.statuses.length > 0 ? activeFilters.statuses : activeFilters.status,
          sort: activeFilters.sort,
        },
        filterMetadataAvailable:
          source?.capabilities?.filters !== true || Boolean(filterQuery?.data),
        filterMetadataError: Boolean(filterQuery?.isError),
      });
    }
    return map;
  }, [
    activeSelectedSources,
    searchableSources,
    filterCapableSourceIds,
    filtersQueries,
    dynamicFilters,
    parsedQuery.textQuery,
    activeFilters,
  ]);

  const catalogState: "ready" | "loading" | "partial" | "unsupported" | "error" =
    isInitialLoading
      ? "loading"
      : allSourcesFailed
        ? "error"
        : activeSelectedSources.length === 0 || (!(usePureUnifiedCatalog && unifiedCatalogReady) && eligibleSourceIds.length === 0)
          ? "unsupported"
          : errorsToDisplay.length > 0 || (!(usePureUnifiedCatalog && unifiedCatalogReady) && hasFiltersError)
            ? "partial"
            : "ready";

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
    hasLanguageFilter,
    appliedFilters: [
      ...genres.map((id) => ({ key: `genre:${id}`, label: dynamicFilters.genres.find((item) => item.id === id)?.label ?? id,
        remove: () => searchFilterStore.applyFilters({ genres: genres.filter((item) => item !== id), excludedGenres, formats, statuses, status, sort }) })),
      ...excludedGenres.map((id) => ({ key: `exclude:${id}`, label: `Bukan ${dynamicFilters.genres.find((item) => item.id === id)?.label ?? id}`,
        remove: () => searchFilterStore.applyFilters({ genres, excludedGenres: excludedGenres.filter((item) => item !== id), formats, statuses, status, sort }) })),
      ...formats.map((id) => ({ key: `format:${id}`, label: dynamicFilters.formats.find((item) => item.id === id)?.label ?? id,
        remove: () => searchFilterStore.applyFilters({ genres, excludedGenres, formats: formats.filter((item) => item !== id), statuses, status, sort }) })),
      ...(hasLanguageFilter ? selectedLanguages.map((id) => ({ key: `language:${id}`, label: CATALOG_LANGUAGE_LABELS[id],
        remove: () => searchFilterStore.applyFilters({ genres, excludedGenres, formats, statuses, status, sort, selectedLanguages: selectedLanguages.filter((item) => item !== id) }) })) : []),
      ...statuses.map((id) => ({ key: `status:${id}`, label: dynamicFilters.statuses.find((item) => item.id === id)?.label ?? id,
        remove: () => {
          const nextStatuses = statuses.filter((item) => item !== id);
          searchFilterStore.applyFilters({ genres, excludedGenres, formats, statuses: nextStatuses, status: nextStatuses[0] ?? "", sort });
        } })),
    ],
    resetAppliedFilters: () => { searchFilterStore.resetFilters(); resetFilterRouteIntent(); },
    localQuery,
    setLocalQuery,
    query,
    page,
    setPage,
    searchableSources,
    activeSelectedSources,
    explicitSearchSourceIds: explicitSources ?? undefined,
    toggleSource,
    searchMangas: effectiveSearchMangas,
    titleSearchSettled: usePureUnifiedCatalog
      ? unifiedCatalogReady && !activeUnifiedQuery.isFetching
      : shouldRunLegacySearch && sourceSearchSettled &&
        searchQueries.every((entry) => !entry.isFetching) &&
        intelligenceQuery.isSuccess && !intelligenceQuery.isFetching,
    metadataOnly: usePureUnifiedCatalog
      ? []
      : page === 1 && !hasActiveFilters && Boolean(parsedQuery.textQuery)
        ? metadataOnlyWorks(combinedResults, [
            ...(intelligenceQuery.data?.metadataWorks ?? []),
            ...(intelligenceQuery.data?.metadataDiscovery ?? []),
          ])
        : [],
    hasNextPage,
    errorsToDisplay,
    isInitialLoading,
    allSourcesFailed,
    hasActiveFilters,
    filterPartial,
    hasSearchIntent,
    hasFiltersError: usePureUnifiedCatalog && unifiedCatalogReady ? false : hasFiltersError,
    catalogState,
    excludedGenres: activeFilters.excludedGenres,
    statuses: activeFilters.statuses,
    filterSupportBySource,
    handleSearchSubmit,
    resetFilterRouteIntent,
    queryClient,
    dynamicFilters,
    parsedQuery,
    parsedDiscoveryIntent,
    unifiedCatalogMode,
    unifiedCatalogShadowReport,
    facets: usePureUnifiedCatalog && unifiedCatalogReady ? activeUnifiedQuery.data?.facets ?? null : null,
    catalogSnapshotId: usePureUnifiedCatalog && unifiedCatalogReady ? activeUnifiedQuery.data?.snapshotId ?? null : null,
    isCatalogFacetsLoading:
      siteConfigPending ||
      (usePureUnifiedCatalog &&
        !unifiedCatalogFailed &&
        hasSearchIntent &&
        !unifiedCatalogReady),
    allowLegacyFilterFallback: shouldRunLegacySearch,
    semanticAvailable: Boolean(intelligenceQuery.data?.semanticAvailable),
  };
}
