"use client";

import * as React from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useQueries, useQuery } from "@tanstack/react-query";
import { apiClient, ApiRequestError } from "@/shared/api-client";
import { useCatalogBrowserReady } from "@/shared/hooks/use-catalog-browser-ready";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { isDiscoverySourceSystemEligible, resolveDiscoverySourceId, selectDiscoverySources } from "@/shared/sources/discovery-source-policy";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useDiscoveryScopeStore } from "@/shared/store/discovery-scope-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useCollectionStore } from "@/shared/store/collection-store";
import type { MangaKey } from "@/shared/types/collection";
import type { MangaItem } from "@/shared/sources/source-types";
import { canonicalSourceKey, groupVerifiedCatalogEntries, } from "@/shared/lib/canonical-identity";
import { indexDiscoveryCatalog } from "@/shared/lib/reviewed-catalog";
import { clusterCanonicalResults, type SourceBinding } from "@/shared/lib/canonical-search";
import {
  computeCatalogParityReport,
  type CatalogFacets,
  type CatalogParityReport,
  type CatalogQueryItem,
} from "@/shared/catalog/catalog-query-engine";
import {
  adaptSearchFiltersToCatalogQuery,
  canUseLiveCatalog,
  normalizeUnifiedCatalogMode,
} from "@/shared/catalog/discovery-adapter";
import {
  buildCatalogIdentityLookup,
  isCatalogCoveragePartial,
  overlayCatalogIdentityOnManga,
  projectCatalogItemToLegacyShape,
} from "@/shared/catalog/project-catalog-item";
import { CATALOG_LANGUAGE_LABELS, orderCatalogLanguages } from "@/shared/catalog/languages";
import {
  buildPayloadForSource,
  buildPayloadsForSources,
  evaluateSourceFilterSupport,
  supportsGenreSelection,
  supportsAnyFacetSelection,
  mergeFilters,
  type MergedFilter,
  type MergedFilterList,
} from "@/shared/utils/filter-helpers";

export type CatalogState = "ready" | "loading" | "partial" | "unsupported" | "error";

type CatalogManga = MangaItem & {
  sourceId?: string;
  sourceBindings?: SourceBinding[];
  workId?: string;
  bindingConfidence?: CatalogQueryItem["bindingConfidence"];
  bindings?: CatalogQueryItem["bindings"];
  isAvailable?: boolean;
  availability?: CatalogQueryItem["availability"];
};
import { useUrlPagination } from "@/shared/hooks/use-url-pagination";

function isCatalogOutage(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 503 &&
    error.code === "CATALOG_UNAVAILABLE" && canUseLiveCatalog(error.catalogReason);
}

export function useLibraryCatalog() {
  const isMounted = useCatalogBrowserReady();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const isNsfwFiltered = useSettingsStore((state) => state.hideNsfw);
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const preferredLanguages = useSettingsStore((state) => state.preferredLanguages);
  const dataSaver = useSettingsStore((state) => state.dataSaver);
  const { data: runtimeSources, isError: isSourceRegistryError } = useQuery(sourceQueryOptions);
  const [localSources, setLocalSources] = React.useState<ReturnType<typeof dynamicSourceRegistry.getAll>>([]);
  React.useEffect(() => {
    const refresh = () => setLocalSources(dynamicSourceRegistry.getAll());
    refresh();
    window.addEventListener("sources_updated", refresh);
    return () => window.removeEventListener("sources_updated", refresh);
  }, []);
  const sourceCandidates = React.useMemo(() => {
    if (!runtimeSources) return isSourceRegistryError ? localSources : [];
    return [...runtimeSources, ...localSources.filter(source =>
      Boolean(source.manifestUrl) && !runtimeSources.some(runtime => runtime.id === source.id)
    )];
  }, [runtimeSources, isSourceRegistryError, localSources]);

  const sourceParam = searchParams.get("source");
  const genreParams = React.useMemo(
    () => searchParams.getAll("genre").map(g => g.toLowerCase().replace(/\s+/g, "-")),
    [searchParams]
  );
  const eligibleSources = React.useMemo(
    () =>
      selectDiscoverySources(sourceCandidates, disabledSources).filter(
        (source) => !(isNsfwFiltered && source.isNsfw)
      ),
    [sourceCandidates, disabledSources, isNsfwFiltered]
  );
  const rememberedSourceId = useDiscoveryScopeStore((state) => state.sourceId);
  const rememberSource = useDiscoveryScopeStore((state) => state.setSourceId);
  const activeSourceId = resolveDiscoverySourceId(sourceParam ?? rememberedSourceId, eligibleSources);
  React.useEffect(() => {
    if (activeSourceId && rememberedSourceId !== activeSourceId) rememberSource(activeSourceId);
  }, [activeSourceId, rememberedSourceId, rememberSource]);
  const sortParam = searchParams.get("sort");

  const filterStore = useLibraryFilterStore();
  const {
    selectedGenres,
    excludedGenres,
    genreIncludeMode,
    genreExcludeMode,
    selectedFormats,
    selectedLanguages,
    selectedStatuses,
    selectedCollections,
    selectedReadingStatuses,
    sort: storeSort,
    query: storeQuery,
  } = filterStore;
  const setFilters = useLibraryFilterStore((state) => state.setFilters);
  const routeFilterStateRef = React.useRef({ selectedGenres, excludedGenres });
  React.useEffect(() => {
    routeFilterStateRef.current = { selectedGenres, excludedGenres };
  }, [selectedGenres, excludedGenres]);

  const libraryItems = useLibraryStore(state => state.items);
  const verifiedIndex = React.useMemo(() => indexDiscoveryCatalog(groupVerifiedCatalogEntries(Object.values(libraryItems).filter(item => item.isBookmarked !== false))), [libraryItems]);
  const {
    collections,
    membershipsByManga,
    getMemberships,
    getResolvedReadingStatus,
  } = useCollectionStore();

  const initialSort = sortParam || storeSort || "popular";

  const [searchInput, setSearchInput] = React.useState(storeQuery);
  const [query, setQuery] = React.useState(storeQuery);
  const [sort, setSort] = React.useState<string>(initialSort);
  const [page, setPage] = useUrlPagination();
  const [sourceChangeNotice, setSourceChangeNotice] = React.useState("");

  const genreSignature = genreParams.join("|");
  const previousSourceRef = React.useRef(activeSourceId);
  const previousGenreRouteRef = React.useRef<string | null>(null);
  const skipSourceFilterPageReset = React.useRef(false);

  // Provider filter values are source-specific. Clear them when the source changes,
  // then synchronize any genre/tag route coming from the manga detail chips.
  React.useEffect(() => {
    const sourceChanged = previousSourceRef.current !== activeSourceId;
    const nextGenres = genreParams;
    const routeGenreChanged = previousGenreRouteRef.current !== genreSignature;
    previousGenreRouteRef.current = genreSignature;

    if (sourceChanged) {
      previousSourceRef.current = activeSourceId;
      skipSourceFilterPageReset.current = true;
      setFilters({
        selectedGenres: nextGenres,
        excludedGenres: [],
        genreIncludeMode: "AND",
        genreExcludeMode: "OR",
        selectedFormats: [],
        selectedStatuses: [],
        sort: "popular",
      });
      setSort("popular");
      return;
    }

    if (routeGenreChanged && nextGenres.length > 0) {
      const { selectedGenres: currentGenres, excludedGenres: currentExcludedGenres } = routeFilterStateRef.current;
      const current = currentGenres.join("|");
      if (current !== genreSignature || currentExcludedGenres.length > 0) {
        setFilters({
          selectedGenres: nextGenres,
          excludedGenres: [],
        });
        setPage(1);
      }
    }
  }, [activeSourceId, genreSignature, genreParams, setFilters, setPage]);

  const activeSourceMetadata = React.useMemo(
    () =>
      sourceCandidates.find((source) => source.id === activeSourceId) ||
      dynamicSourceRegistry.get(activeSourceId),
    [activeSourceId, sourceCandidates]
  );

  const isAllSources = activeSourceId === "all";
  const hasCatalogFacets =
    selectedGenres.length > 0 || excludedGenres.length > 0 ||
    selectedFormats.length > 0 || selectedStatuses.length > 0;
  const isDisabled = isAllSources
    ? eligibleSources.length === 0
    : !activeSourceId ||
      disabledSources.includes(activeSourceId) ||
      !activeSourceMetadata ||
      !isDiscoverySourceSystemEligible(activeSourceMetadata) ||
      (isNsfwFiltered && activeSourceMetadata.isNsfw);
  const supportsProviderFilters = isAllSources
    ? eligibleSources.some((s) => s.capabilities?.filters === true)
    : activeSourceMetadata?.capabilities?.filters === true;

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
  const [isHybridLiveActive, setIsHybridLiveActive] = React.useState(false);
  const hasLanguageFilter =
    unifiedCatalogMode === "active" && !isHybridLiveActive && selectedLanguages.length > 0;
  const languageKey = selectedLanguages.join(",");

  const deferredSearchInput = React.useDeferredValue(searchInput);

  React.useEffect(() => {
    if (deferredSearchInput === searchInput && deferredSearchInput.trim() !== query) {
      const nextQuery = deferredSearchInput.trim();
      setQuery(nextQuery);
      setFilters({ query: nextQuery });
      setPage(1);
    }
  }, [deferredSearchInput, searchInput, query, setFilters, setPage]);

  const catalogQueryRequest = React.useMemo(
    () =>
      adaptSearchFiltersToCatalogQuery({
        surface: "jelajah",
        genreMode: genreIncludeMode === "OR" ? "or" : "and",
        genreExcludeMode: genreExcludeMode === "AND" ? "and" : "or",
        q: query,
        activeSourceId,
        selectedSources: isAllSources
          ? eligibleSources.map((source) => source.id)
          : activeSourceId
            ? [activeSourceId]
            : [],
        selectedGenres,
        excludedGenres,
        selectedFormats,
        selectedStatuses,
        preferredLanguages,
        ...(hasLanguageFilter ? { languages: orderCatalogLanguages(selectedLanguages, preferredLanguages) } : {}),
        hideNsfw: isNsfwFiltered,
        sort,
        page,
        pageSize: 24,
        preferAvailable: true,
      }),
    [
      query,
      activeSourceId,
      isAllSources,
      eligibleSources,
      genreIncludeMode,
      genreExcludeMode,
      selectedGenres,
      excludedGenres,
      selectedFormats,
      selectedStatuses,
      preferredLanguages,
      hasLanguageFilter,
      selectedLanguages,
      isNsfwFiltered,
      sort,
      page,
    ],
  );

  const activeUnifiedQuery = useQuery({
    queryKey: ["unifiedCatalog", "jelajah", catalogQueryRequest, dataSaver],
    queryFn: ({ signal }) => apiClient.queryUnifiedCatalog(catalogQueryRequest, { signal }),
    staleTime: 60_000,
    retry: (attempt, error) => attempt < 1 && !isCatalogOutage(error),
    refetchOnWindowFocus: false,
    enabled:
      isMounted &&
      !isDisabled &&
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
  const requestedLibrarySourceIds = React.useMemo(
    () => (isAllSources ? eligibleSources.map((source) => source.id) : activeSourceId ? [activeSourceId] : []),
    [isAllSources, eligibleSources, activeSourceId],
  );
  const isHybridCatalogPartial =
    unifiedCatalogReady &&
    isCatalogCoveragePartial(activeUnifiedQuery.data?.coverage, requestedLibrarySourceIds);
  const usePureUnifiedCatalog = unifiedCatalogReady && !isHybridCatalogPartial;
  // Live listings cannot enforce the index's explicit chapter-language filter.
  const useLiveFallback = unifiedCatalogFailed && !unifiedCatalogReady && selectedLanguages.length === 0 &&
    (activeUnifiedQuery.isError
      ? isCatalogOutage(activeUnifiedQuery.error)
      : canUseLiveCatalog(activeUnifiedQuery.data?.reason));
  const isPureUnifiedActive = unifiedCatalogMode === "active" && !isHybridCatalogPartial && !useLiveFallback;
  React.useEffect(() => {
    setIsHybridLiveActive(isHybridCatalogPartial);
  }, [isHybridCatalogPartial]);
  const shouldRunLegacyCatalog =
    (!siteConfigPending && unifiedCatalogMode !== "active") || isHybridCatalogPartial || useLiveFallback;

  const filtersQuery = useQuery({
    queryKey: ["sourceFilters", activeSourceId, isNsfwFiltered],
    queryFn: () => apiClient.getFilters(activeSourceId),
    staleTime: 1000 * 60 * 15,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchOnMount: true,
    enabled:
      shouldRunLegacyCatalog &&
      !isDisabled &&
      !isAllSources &&
      Boolean(activeSourceId) &&
      supportsProviderFilters,
  });
  const {
    data: filtersData,
    isLoading: isFiltersLoading,
    isError: isFiltersError,
    error: filtersError,
  } = filtersQuery;
  const activeSourceMergedFilters = React.useMemo<MergedFilterList>(
    () => filtersData && activeSourceId !== "all"
      ? mergeFilters([{ sourceId: activeSourceId, filters: filtersData }])
      : { genres: [], formats: [], statuses: [], sorts: [] },
    [activeSourceId, filtersData],
  );

  const eligibleFilterSources = React.useMemo(
    () => eligibleSources.filter((source) => source.capabilities?.filters === true),
    [eligibleSources],
  );
  const allSourceFilterQueries = useQueries({
    queries:
      isAllSources && shouldRunLegacyCatalog
        ? eligibleFilterSources.map((source) => ({
            queryKey: ["sourceFilters", source.id, isNsfwFiltered],
            queryFn: () => apiClient.getFilters(source.id),
            staleTime: 1000 * 60 * 15,
            retry: 1,
            refetchOnWindowFocus: false,
          }))
        : [],
  });
  const degradedFilterSources = React.useMemo(
    () =>
      isAllSources
        ? eligibleFilterSources
            .filter((_, index) => Boolean(allSourceFilterQueries[index]?.isError))
            .map((source) => source.id)
        : supportsProviderFilters && isFiltersError && activeSourceId
          ? [activeSourceId]
          : [],
    [
      isAllSources,
      eligibleFilterSources,
      allSourceFilterQueries,
      supportsProviderFilters,
      isFiltersError,
      activeSourceId,
    ],
  );
  const healthyFilterSources = React.useMemo(
    () =>
      isAllSources
        ? eligibleFilterSources.filter((_, index) => {
            const filterQuery = allSourceFilterQueries[index];
            return Boolean(filterQuery?.data && !filterQuery.isError);
          })
        : [],
    [isAllSources, eligibleFilterSources, allSourceFilterQueries],
  );
  const allSourceMergedFilters = React.useMemo<MergedFilterList>(
    () =>
      mergeFilters(
        eligibleFilterSources.flatMap((source, index) => {
          const filterQuery = allSourceFilterQueries[index];
          return filterQuery?.data && !filterQuery.isError
            ? [{ sourceId: source.id, filters: filterQuery.data }]
            : [];
        }),
      ),
    [eligibleFilterSources, allSourceFilterQueries],
  );
  const needsSearchPayload = Boolean(query.trim()) || hasCatalogFacets;
  const allSourceMetadataKey = React.useMemo(
    () =>
      eligibleFilterSources.map((source, index) => {
        // Unfiltered popular/latest pages don't depend on late filter responses.
        const query = needsSearchPayload ? allSourceFilterQueries[index] : undefined;
        return [
          source.id,
          source.adapterVersion ?? source.version ?? "",
          query?.status,
          query?.dataUpdatedAt,
          query?.errorUpdatedAt,
        ];
      }),
    [eligibleFilterSources, allSourceFilterQueries, needsSearchPayload],
  );
  const singleSourceMetadataKey = React.useMemo(
    () => [
      activeSourceMetadata?.adapterVersion ?? activeSourceMetadata?.version ?? "",
      supportsProviderFilters ? filtersQuery.status : "unsupported",
      filtersQuery.dataUpdatedAt,
    ],
    [
      activeSourceMetadata?.adapterVersion,
      activeSourceMetadata?.version,
      supportsProviderFilters,
      filtersQuery.status,
      filtersQuery.dataUpdatedAt,
    ],
  );

  // Preserve a selected facet even when the current source cannot serve it.
  // fetchCatalog reports incomplete coverage rather than showing unfiltered rows.

  const DYNAMIC_SORTS = filtersData?.sorts?.length ? filtersData.sorts : [
    { id: "popular", name: "Populer" },
    { id: "latest", name: "Terbaru" },
    { id: "rating", name: "Rating Tertinggi" },
    { id: "alphabetical", name: "A-Z" },
  ];

  // Fallback to supported sort if current sort is not available in the new source
  const needsSortNormalization = !isAllSources && Boolean(
    filtersData?.sorts?.length && !filtersData.sorts.some((s) => s.id === sort),
  );
  const normalizedSortRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (filtersData?.sorts) {
      const isSupported = filtersData.sorts.some(s => s.id === sort);
      if (!isSupported && filtersData.sorts.length > 0) {
        const aliases = sort === "latest" ? ["latestUploadedChapter"]
          : sort === "popular" || sort === "all" ? ["followedCount", "popularity"] : [];
        const fallback = filtersData.sorts.find((item) => aliases.includes(item.id))?.id ?? filtersData.sorts[0].id;
        // Keep both owners in agreement. Updating only local state lets the
        // store-sync effect restore the unsupported value on every render.
        normalizedSortRef.current = fallback;
        setSort(fallback);
        setFilters({ sort: fallback });
      }
    }
  }, [filtersData?.sorts, sort, setFilters]);

  // Sync local sort state with storeSort
  const previousStoreSortRef = React.useRef(storeSort);
  React.useEffect(() => {
    // A direct URL owns the initial sort; only subsequent drawer/store edits
    // should replace it. Local/provider normalization updates both together.
    if (previousStoreSortRef.current === storeSort) return;
    previousStoreSortRef.current = storeSort;
    if (storeSort && storeSort !== sort) {
      setSort(storeSort);
      const params = new URLSearchParams(searchParams.toString());
      params.delete("page");
      if (storeSort === "all" || storeSort === "popular") {
        params.delete("sort");
      } else {
        params.set("sort", storeSort);
      }
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    }
  }, [storeSort, sort, pathname, router, searchParams]);

  // Reset page to 1 when filters change from drawer
  const previousFiltersRef = React.useRef({ selectedGenres, excludedGenres, genreIncludeMode, genreExcludeMode, selectedFormats, selectedStatuses, selectedCollections, selectedReadingStatuses, storeSort, languageKey });
  const filtersMountedRef = React.useRef(false);
  React.useEffect(() => {
    const current = { selectedGenres, excludedGenres, genreIncludeMode, genreExcludeMode, selectedFormats, selectedStatuses, selectedCollections, selectedReadingStatuses, storeSort, languageKey };
    // Persisted arrays replace the server snapshot during hydration. They are
    // the initial filter state, not an edit that should discard a deep link.
    if (!isMounted || !filtersMountedRef.current) {
      filtersMountedRef.current = isMounted;
      previousFiltersRef.current = current;
      if (normalizedSortRef.current === storeSort) normalizedSortRef.current = null;
      return;
    }
    const prev = previousFiltersRef.current;
    if (
      prev.storeSort !== storeSort ||
      prev.selectedGenres !== selectedGenres ||
      prev.excludedGenres !== excludedGenres ||
      prev.genreIncludeMode !== genreIncludeMode ||
      prev.genreExcludeMode !== genreExcludeMode ||
      prev.selectedFormats !== selectedFormats ||
      prev.selectedStatuses !== selectedStatuses ||
      prev.selectedCollections !== selectedCollections ||
      prev.selectedReadingStatuses !== selectedReadingStatuses
    ) {
      const normalized = normalizedSortRef.current === storeSort;
      if (normalized) normalizedSortRef.current = null;
      if (skipSourceFilterPageReset.current) skipSourceFilterPageReset.current = false;
      else if (!normalized) setPage(1);
    }
    if (prev.languageKey !== languageKey && unifiedCatalogMode === "active") setPage(1);
    previousFiltersRef.current = current;
  }, [isMounted, selectedGenres, excludedGenres, genreIncludeMode, genreExcludeMode, selectedFormats, selectedStatuses, selectedCollections, selectedReadingStatuses, storeSort, languageKey, unifiedCatalogMode, setPage]);

  const fetchCatalog = async (
    currentPage: number,
    signal: AbortSignal,
  ): Promise<{
    mangas: CatalogManga[];
    hasNextPage: boolean;
    degradedCatalogSources?: string[];
    unsupportedCatalog?: boolean;
    partial?: boolean;
  }> => {
    if (activeSourceId === "all") {
      if (hasCatalogFacets && allSourceFilterQueries.some((query) => !query.data && !query.isError)) {
        throw new Error("Metadata filter sumber belum lengkap.");
      }
      if (
        hasCatalogFacets &&
        eligibleFilterSources.length > 0 &&
        healthyFilterSources.length === 0 &&
        degradedFilterSources.length > 0
      ) {
        throw new Error("Filter sumber belum dapat dimuat. Coba lagi setelah koneksi pulih.");
      }
      const canonicalizeSelection = (category: MergedFilter[], value: string) => {
        const normalized = value.startsWith("-") ? value.slice(1) : value;
        // Canonical selections own the all-source drawer; only legacy
        // native values need the fallback lookup.
        const match = category.find(item => item.id.toLowerCase() === normalized.toLowerCase()) ??
          category.find(item => Object.values(item.sourceValues).some(sourceValue =>
            sourceValue.toLowerCase() === normalized.toLowerCase()
          ) ||
          Object.values(item.sourceValueAliases ?? {}).some((aliases) =>
            aliases.some((alias) => alias.toLowerCase() === normalized.toLowerCase())
          )
        );
        if (!match) return value;
        return value.startsWith("-") ? `-${match.id}` : match.id;
      };
      const requestedGenres = [
        ...selectedGenres,
        ...excludedGenres.map((genre) => `-${genre}`),
      ].map((genre) => canonicalizeSelection(allSourceMergedFilters.genres, genre));
      const requestedFormats = selectedFormats.map((format) =>
        canonicalizeSelection(allSourceMergedFilters.formats, format)
      );
      const requestedStatuses = selectedStatuses.map((status) =>
        canonicalizeSelection(allSourceMergedFilters.statuses, status)
      );
      const canonicalSort = canonicalizeSelection(
        allSourceMergedFilters.sorts,
        sort === "all" ? "popular" : sort,
      );
      const activeProviderFilters = {
        genres: requestedGenres,
        genreIncludeMode,
        genreExcludeMode,
        formats: requestedFormats,
        status: requestedStatuses,
        sort: canonicalSort === "latest" ? "latest" : canonicalSort,
      };
      const filtersBySource = buildPayloadsForSources(
        healthyFilterSources.map((source) => source.id),
        allSourceMergedFilters,
        activeProviderFilters,
      );
      const targetSourceIds = hasCatalogFacets
        ? healthyFilterSources
            .filter((source) =>
              supportsGenreSelection(source.id, allSourceMergedFilters.genres, requestedGenres, genreIncludeMode) &&
              supportsAnyFacetSelection(source.id, allSourceMergedFilters.formats, requestedFormats) &&
              supportsAnyFacetSelection(source.id, allSourceMergedFilters.statuses, requestedStatuses)
            )
            .map((source) => source.id)
        : eligibleSources.map((source) => source.id);
      const partial = hasCatalogFacets && (
        targetSourceIds.length < eligibleSources.length ||
        targetSourceIds.some(id => {
          const payload = filtersBySource[id] ?? {};
          const count = (value?: string | string[]) => Array.isArray(value) ? value.length : value ? 1 : 0;
          return count(payload["genre[]"]) < requestedGenres.length ||
            count(payload["format[]"]) < requestedFormats.length ||
            count(payload.status) < requestedStatuses.length;
        })
      );
      if (targetSourceIds.length === 0) return { mangas: [], hasNextPage: false, partial, unsupportedCatalog: degradedFilterSources.length === 0 };

      if (needsSearchPayload) {
        // Browser-only manifests use the existing validated source endpoint.
        const localIds = targetSourceIds.filter(id =>
          !runtimeSources?.some(source => source.id === id) &&
          sourceCandidates.some(source => source.id === id && source.manifestUrl)
        );
        const serverIds = targetSourceIds.filter(id => !localIds.includes(id));
        type Group = import("@/shared/types/search").GlobalSearchResponse["resultsBySource"][string];
        const groups: Record<string, Group> = Object.create(null);
        const failed = (): Group => ({ results: [], error: "Sumber gagal dimuat.", partial: true });
        for (let offset = 0; offset < serverIds.length; offset += 32) {
          if (signal.aborted) throw signal.reason;
          const ids = serverIds.slice(offset, offset + 32);
          try {
            const res = await apiClient.searchGlobal(query.trim(), ids, currentPage, isNsfwFiltered, undefined, {
              filtersBySource: Object.fromEntries(ids.flatMap(id => filtersBySource[id] ? [[id, filtersBySource[id]]] : [])),
              signal,
            });
            for (const id of ids) groups[id] = res.resultsBySource[id] ?? { results: [], partial: true };
          } catch (error) {
            if (signal.aborted) throw error;
            for (const id of ids) groups[id] = failed();
          }
        }
        for (const id of localIds) {
          if (signal.aborted) throw signal.reason;
          try {
            const result = await apiClient.search(id, query.trim(), currentPage, filtersBySource[id] ?? {}, isNsfwFiltered, { signal });
            groups[id] = { results: result.results, hasNextPage: result.hasNextPage, partial: result.partial };
          } catch (error) {
            if (signal.aborted) throw error;
            groups[id] = failed();
          }
        }
        const entries = targetSourceIds.map(id => [id, groups[id] ?? failed()] as const);
        if (entries.length > 0 && entries.every(([, group]) => group.error)) {
          throw new Error("Katalog dari sumber yang dipilih gagal dimuat.");
        }
        const results = entries.flatMap(([sourceId, group]) =>
          group.error ? [] : group.results.map(manga => ({ ...manga, sourceId }))
        );
        return { mangas: results, hasNextPage: entries.some(([, group]) => !group.error && group.hasNextPage === true), partial: partial || entries.some(([, group]) => Boolean(group.error || group.partial)) };
      }

      const latestSort = ["latest", "latestUploadedChapter"].includes(sort);
      const loadListing = async (sid: string) => {
        try {
          const res = latestSort ? await apiClient.getLatest(sid, currentPage) : await apiClient.getPopular(sid, currentPage);
          return { sourceId: sid, mangas: res.mangas.map((m) => ({ ...m, sourceId: sid })), hasNextPage: Boolean(res.hasNextPage), failed: false };
        } catch {
          return { sourceId: sid, mangas: [], hasNextPage: false, failed: true };
        }
      };
      // Limit concurrency, not coverage. The first six sources can all be down.
      const settled = [];
      for (let offset = 0; offset < targetSourceIds.length; offset += 6) {
        signal.throwIfAborted();
        settled.push(...await Promise.all(targetSourceIds.slice(offset, offset + 6).map(loadListing)));
      }
      const degradedCatalogSources = settled.filter((result) => result.failed).map((result) => result.sourceId);
      if (settled.length > 0 && degradedCatalogSources.length === settled.length) {
        throw new Error("Katalog dari sumber yang dipilih gagal dimuat.");
      }
      return {
        mangas: settled.flatMap(result => result.mangas),
        hasNextPage: settled.some(result => result.hasNextPage),
        degradedCatalogSources,
        partial: degradedCatalogSources.length > 0,
      };
    }

    const hasFilters = selectedGenres.length > 0 || excludedGenres.length > 0 || selectedFormats.length > 0 || selectedStatuses.length > 0;
    if (hasFilters && isFiltersError) throw new Error("Metadata filter sumber gagal dimuat.");
    const popularSort = ["popular", "all", "popularity", "followedCount"].includes(sort);
    const latestSort = ["latest", "latestUploadedChapter"].includes(sort);
    const localSort = ["alphabetical", "alphabet", "title"].includes(sort) ||
      (sort === "rating" && !filtersData?.sorts?.some((item) => item.id === "rating"));

    if (!query && !hasFilters) {
      if (latestSort) {
        const res = await apiClient.getLatest(activeSourceId, currentPage);
        return { mangas: res.mangas, hasNextPage: !!res.hasNextPage };
      }

      // Only local fallback sorts reuse the popular page. Provider-native sorts
      // must reach search instead of silently returning the popular catalog.
      if (popularSort || localSort) {
        const res = await apiClient.getPopular(activeSourceId, currentPage);
        return { mangas: res.mangas, hasNextPage: !!res.hasNextPage };
      }
    }

    const canonicalId = (options: MergedFilter[], value: string) =>
      options.find(
        (item) =>
          item.sourceValues[activeSourceId] === value ||
          item.sourceValueAliases?.[activeSourceId]?.includes(value),
      )?.id ?? value;
    const mapGenres = (values: string[]) =>
      values.map((value) => canonicalId(activeSourceMergedFilters.genres, value));
    const requestedGenres = [...mapGenres(selectedGenres), ...mapGenres(excludedGenres).map((genre) => `-${genre}`)];
    const requestedFormats = selectedFormats.map(value => canonicalId(activeSourceMergedFilters.formats, value));
    const requestedStatuses = selectedStatuses.map(value => canonicalId(activeSourceMergedFilters.statuses, value));
    if (!supportsGenreSelection(activeSourceId, activeSourceMergedFilters.genres, requestedGenres, genreIncludeMode) ||
      !supportsAnyFacetSelection(activeSourceId, activeSourceMergedFilters.formats, requestedFormats) ||
      !supportsAnyFacetSelection(activeSourceId, activeSourceMergedFilters.statuses, requestedStatuses)) {
      return { mangas: [], hasNextPage: false, partial: true };
    }
    const filters = buildPayloadForSource(activeSourceId, activeSourceMergedFilters, {
      genres: requestedGenres,
      genreIncludeMode,
      genreExcludeMode,
      formats: requestedFormats,
      status: requestedStatuses,
      sort: canonicalId(activeSourceMergedFilters.sorts, sort === "all" ? "popular" : sort),
    });
    if (localSort) delete filters.sort;
    if (hasFilters && !filters["genre[]"] && !filters["format[]"] && !filters.status) {
      return { mangas: [], hasNextPage: false, partial: true };
    }

    const res = await apiClient.search(activeSourceId, query, currentPage, filters, isNsfwFiltered, { signal });
    const count = (value?: string | string[]) => Array.isArray(value) ? value.length : value ? 1 : 0;
    const partial = count(filters["genre[]"]) < requestedGenres.length ||
      count(filters["format[]"]) < requestedFormats.length ||
      count(filters.status) < requestedStatuses.length;
    return { mangas: res.results, hasNextPage: !!res.hasNextPage, partial: partial || res.partial === true };
  };

  const {
    data,
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: [
      "library-v2", activeSourceId, query, sort, selectedGenres, excludedGenres, genreIncludeMode, genreExcludeMode,
      selectedFormats, selectedStatuses, selectedCollections, selectedReadingStatuses, page,
      isNsfwFiltered, preferredLanguages, dataSaver,
      isAllSources ? eligibleSources.map((source) => source.id) : undefined,
      isAllSources ? allSourceMetadataKey : singleSourceMetadataKey,
    ],
    queryFn: ({ signal }) => fetchCatalog(page, signal),
    staleTime: 1000 * 60 * 5,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchOnMount: true,
    enabled:
      shouldRunLegacyCatalog &&
      Boolean(activeSourceId) &&
      !isDisabled &&
      (isAllSources || ((!supportsProviderFilters || !isFiltersLoading) && !needsSortNormalization)) &&
      (!isAllSources ||
        !hasCatalogFacets ||
        !allSourceFilterQueries.some((query) => query.isFetching)),
    // Exact query-key data remains cached; unrelated query/filter/page results
    // must not masquerade as the requested catalog.
  });

  const shadowCatalogQuery = useQuery({
    queryKey: ["unifiedCatalog", "shadow", "jelajah", catalogQueryRequest],
    queryFn: ({ signal }) => apiClient.queryUnifiedCatalog(catalogQueryRequest, { signal }),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    enabled:
      isMounted &&
      !isDisabled &&
      unifiedCatalogMode === "shadow" &&
      hasUnifiedCatalogClient,
  });

  const effectiveData = React.useMemo(() => {
    if (usePureUnifiedCatalog && activeUnifiedQuery.data) {
      return {
        mangas: activeUnifiedQuery.data.items.map(projectCatalogItemToLegacyShape),
        hasNextPage: Boolean(activeUnifiedQuery.data.hasNextPage),
        degradedCatalogSources: activeUnifiedQuery.data.degradedSources ?? [],
      };
    }
    if (isHybridCatalogPartial && activeUnifiedQuery.data) {
      const identityLookup = buildCatalogIdentityLookup(activeUnifiedQuery.data.items);
      if (data) {
        const enrichedMangas = data.mangas.map((manga) =>
          overlayCatalogIdentityOnManga(manga, manga.sourceId ?? activeSourceId, identityLookup),
        );
        return {
          ...data,
          mangas: enrichedMangas,
        };
      }
      if (isError && activeUnifiedQuery.data.items.length > 0) {
        return {
          mangas: activeUnifiedQuery.data.items.map(projectCatalogItemToLegacyShape),
          hasNextPage: Boolean(activeUnifiedQuery.data.hasNextPage),
          degradedCatalogSources: [],
        };
      }
      return undefined;
    }
    return isPureUnifiedActive ? undefined : data;
  }, [
    usePureUnifiedCatalog,
    isHybridCatalogPartial,
    isPureUnifiedActive,
    activeUnifiedQuery.data,
    data,
    isError,
    activeSourceId,
  ]);

  const catalogFacets: CatalogFacets | null = usePureUnifiedCatalog
    ? activeUnifiedQuery.data?.facets ?? null
    : null;

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const submittedQuery = searchInput.trim();
    setQuery(submittedQuery);
    setFilters({ query: submittedQuery });
    setPage(1);
  };
  const clearSearch = () => {
    setSearchInput("");
    setQuery("");
    setFilters({ query: "" });
    setPage(1);
  };

  const handleTabChange = (newSort: string) => {
    setSort(newSort);
    filterStore.setFilters({ sort: newSort });
    setPage(1);

    const params = new URLSearchParams(searchParams.toString());
    params.delete("page");
    if (newSort === "all" || newSort === "popular") {
      params.delete("sort");
    } else {
      params.set("sort", newSort);
    }

    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  const resetFilterRouteIntent = React.useCallback(() => {
    setSort("popular");
    setPage(1);

    const params = new URLSearchParams(searchParams.toString());
    params.delete("page");
    params.delete("genre");
    params.delete("sort");
    const suffix = params.toString();
    router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
  }, [pathname, router, searchParams, setPage]);

  const resetFilters = () => {
    filterStore.resetFilters();
    setQuery("");
    setSearchInput("");
    setSort("popular");
    setPage(1);

    const params = new URLSearchParams(searchParams.toString());
    params.delete("page");
    params.delete("genre");
    params.delete("sort");
    const suffix = params.toString();
    router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
  };

  const activeFilterCount =
    selectedGenres.length +
    excludedGenres.length +
    selectedFormats.length +
    selectedStatuses.length +
    (hasLanguageFilter ? selectedLanguages.length : 0) +
    selectedCollections.length +
    selectedReadingStatuses.length +
    (!["popular", "all", "popularity", "followedCount"].includes(sort) ? 1 : 0);
  const rawMangas = React.useMemo<CatalogManga[]>(
    () => effectiveData?.mangas || [],
    [effectiveData?.mangas],
  );
  const uniqueMangas = React.useMemo(() => {
    const rows = rawMangas.flatMap(manga => {
      const sourceId = activeSourceId === "all" ? manga.sourceId : activeSourceId;
      return sourceId ? [{ manga, sourceId }] : [];
    });
    if (usePureUnifiedCatalog) {
      return rawMangas.map((manga) => ({
        ...manga,
        sourceId: manga.sourceId ?? activeSourceId,
      }));
    }
    if (activeSourceId === "all") {
      return clusterCanonicalResults(rows, { mergePolicy: "verified-only", verifiedIndex }).map(group => ({
        ...group.primaryResult, sourceBindings: group.sourceBindings,
      }));
    }
    return Array.from(new Map(rows.map(({ manga, sourceId }) => [canonicalSourceKey(sourceId, manga.id), { ...manga, sourceId }])).values());
  }, [rawMangas, activeSourceId, verifiedIndex, usePureUnifiedCatalog]);

  const mangas = React.useMemo(() => {
    let result = uniqueMangas.filter((item) => isPreferenceContentVisible(item, { hideNsfw: isNsfwFiltered, showNonExplicit }));

    const resolveItemKeys = (manga: CatalogManga): MangaKey[] => {
      const primaryKey = `${manga.sourceId ?? activeSourceId}::${manga.id}` as MangaKey;
      const confirmedKeys =
        manga.bindings
          ?.filter((binding) => binding.confidence === "CONFIRMED")
          .map((binding) => `${binding.sourceId}::${binding.sourceMangaId}` as MangaKey) ?? [];
      return Array.from(new Set([primaryKey, ...confirmedKeys]));
    };

    if (selectedCollections.length > 0) {
      result = result.filter((manga) =>
        resolveItemKeys(manga).some((key) => {
          const memberships = getMemberships(key);
          return selectedCollections.some((collectionId) => memberships.includes(collectionId));
        }),
      );
    }

    if (selectedReadingStatuses.length > 0) {
      result = result.filter((manga) =>
        resolveItemKeys(manga).some((key) => {
          const readingStatus = getResolvedReadingStatus(key);
          return Boolean(readingStatus && selectedReadingStatuses.includes(readingStatus));
        }),
      );
    }

    if (sort === "alphabetical" || sort === "alphabet" || sort === "title") {
      return result.sort((a, b) =>
        String(a.title || "").localeCompare(String(b.title || ""), "id", { sensitivity: "base" })
      );
    }

    if (sort !== "rating") return result;

    return result.sort((a, b) => {
      const scoreA = typeof a.score === "number" && !isNaN(a.score) && a.score > 0 ? a.score : -1;
      const scoreB = typeof b.score === "number" && !isNaN(b.score) && b.score > 0 ? b.score : -1;

      if (scoreA === -1 && scoreB === -1) return 0;
      if (scoreA === -1) return 1;
      if (scoreB === -1) return -1;
      if (scoreB !== scoreA) return scoreB - scoreA;

      const rankA = a.rank ?? 0;
      const rankB = b.rank ?? 0;
      return rankB - rankA;
    });
  }, [
    uniqueMangas,
    isNsfwFiltered,
    showNonExplicit,
    sort,
    activeSourceId,
    selectedCollections,
    selectedReadingStatuses,
    getMemberships,
    getResolvedReadingStatus,
  ]);

  const listingViewMode = useSettingsStore(state => state.listingViewMode);
  const setListingViewMode = useSettingsStore(state => state.setListingViewMode);

  const previousPageRef = React.useRef(page);
  React.useEffect(() => {
    if (previousPageRef.current === page) return;
    previousPageRef.current = page;
    const reduceMotion = useSettingsStore.getState().motionMode === "calm" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? "instant" : "smooth" });
  }, [page]);

  const totalLibraryCount = Object.keys(libraryItems).length;
  const labelForFilter = (
    category: "genres" | "formats" | "statuses",
    id: string,
    fallback: string,
  ) => {
    const facetMatch = catalogFacets?.[category].find(
      (item) => item.id.toLowerCase() === id.toLowerCase(),
    )?.label;
    if (facetMatch) return facetMatch;
    const scopedFilters = isAllSources ? allSourceMergedFilters : activeSourceMergedFilters;
    const normalized = id.toLowerCase();
    return scopedFilters[category].find((item) => item.id.toLowerCase() === normalized)?.label ??
      scopedFilters[category].find((item) =>
        Object.values(item.sourceValueAliases ?? {}).some((aliases) =>
          aliases.some((alias) => alias.toLowerCase() === normalized)
        )
      )?.label ?? fallback;
  };
  const appliedFilters = [
    ...(hasLanguageFilter ? selectedLanguages.map((id) => ({ key: `language:${id}`, label: CATALOG_LANGUAGE_LABELS[id],
      remove: () => filterStore.setFilters({ selectedLanguages: selectedLanguages.filter((item) => item !== id) }) })) : []),
    ...selectedGenres.map((id) => ({ key: `genre:${id}`, label: labelForFilter("genres", id, "Genre dipilih"), remove: () => filterStore.setFilters({ selectedGenres: selectedGenres.filter((item) => item !== id) }) })),
    ...excludedGenres.map((id) => ({ key: `exclude:${id}`, label: `Bukan ${labelForFilter("genres", id, "genre terpilih")}`, remove: () => filterStore.setFilters({ excludedGenres: excludedGenres.filter((item) => item !== id) }) })),
    ...selectedFormats.map((id) => ({ key: `format:${id}`, label: labelForFilter("formats", id, "Filter dipilih"), remove: () => filterStore.setFilters({ selectedFormats: selectedFormats.filter((item) => item !== id) }) })),
    ...selectedStatuses.map((id) => ({ key: `status:${id}`, label: labelForFilter("statuses", id, "Filter dipilih"), remove: () => filterStore.setFilters({ selectedStatuses: selectedStatuses.filter((item) => item !== id) }) })),
    ...selectedCollections.map((id) => ({ key: `collection:${id}`, label: collections.find((item) => item.id === id)?.name ?? "Koleksi dipilih", remove: () => filterStore.setFilters({ selectedCollections: selectedCollections.filter((item) => item !== id) }) })),
    ...selectedReadingStatuses.map((id) => ({ key: `reading:${id}`, label: `Status baca: ${{ reading: "Sedang dibaca", completed: "Selesai", "on-hold": "Ditunda", dropped: "Dihentikan", "plan-to-read": "Rencana baca" }[id] ?? "Dipilih"}`, remove: () => filterStore.setFilters({ selectedReadingStatuses: selectedReadingStatuses.filter((item) => item !== id) }) })),
  ];

  const degradedCatalogSources = effectiveData?.degradedCatalogSources ?? [];
  const isWaitingForFilters =
    shouldRunLegacyCatalog &&
    !isDisabled &&
    ((!isAllSources && supportsProviderFilters && isFiltersLoading) ||
      (isAllSources && hasCatalogFacets && allSourceFilterQueries.some((q) => q.isLoading || q.isFetching)));
  const isUsingUnifiedActivePending = isPureUnifiedActive;
  const effectiveIsLoading = siteConfigPending || (
    isUsingUnifiedActivePending
      ? activeUnifiedQuery.isLoading
      : isLoading || isWaitingForFilters
  );
  const effectiveIsError = isUsingUnifiedActivePending
    ? unifiedCatalogFailed && !unifiedCatalogReady
    : isError && !(isHybridCatalogPartial && Boolean(activeUnifiedQuery.data?.items.length));
  const effectiveError = effectiveIsError && isUsingUnifiedActivePending ? new Error("Katalog belum dapat dimuat.") : error;
  const effectiveIsFetching = isUsingUnifiedActivePending
    ? siteConfigQuery.isFetching || activeUnifiedQuery.isFetching
    : isFetching;
  const effectiveRefetch = isUsingUnifiedActivePending
    ? activeUnifiedQuery.refetch
    : refetch;

  const unifiedCatalogShadowReport = React.useMemo<CatalogParityReport | null>(() => {
    if (
      unifiedCatalogMode !== "shadow" ||
      !shadowCatalogQuery.data?.available ||
      !data
    ) {
      return null;
    }
    try {
      return computeCatalogParityReport({
        request: catalogQueryRequest,
        legacyItems: mangas,
        legacyHasNextPage: data.hasNextPage,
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
  }, [unifiedCatalogMode, shadowCatalogQuery.data, data, catalogQueryRequest, mangas, page]);
  const filterSupport = React.useMemo(() => {
    const activeFilters = {
      genres: selectedGenres,
      excludedGenres,
      formats: selectedFormats,
      status: selectedStatuses,
      sort,
    };
    if (!isAllSources) {
      return evaluateSourceFilterSupport({
        sourceId: activeSourceId,
        capabilities: activeSourceMetadata?.capabilities,
        mergedFilters: activeSourceMergedFilters,
        query,
        activeFilters,
        filterMetadataAvailable: !supportsProviderFilters || Boolean(filtersData),
        filterMetadataError: supportsProviderFilters && isFiltersError,
      });
    }
    return eligibleSources.map((source) =>
      evaluateSourceFilterSupport({
        sourceId: source.id,
        capabilities: source.capabilities,
        mergedFilters: allSourceMergedFilters,
        query,
        activeFilters,
        filterMetadataAvailable: !degradedFilterSources.includes(source.id),
        filterMetadataError: degradedFilterSources.includes(source.id),
      })
    );
  }, [
    isAllSources,
    activeSourceId,
    activeSourceMetadata?.capabilities,
    activeSourceMergedFilters,
    allSourceMergedFilters,
    eligibleSources,
    degradedFilterSources,
    filtersData,
    supportsProviderFilters,
    isFiltersError,
    query,
    selectedGenres,
    excludedGenres,
    selectedFormats,
    selectedStatuses,
    sort,
  ]);
  const catalogState: CatalogState =
    !isMounted || effectiveIsLoading
      ? "loading"
      : effectiveIsError
        ? "error"
        : isDisabled ||
            (!usePureUnifiedCatalog &&
              (effectiveData?.unsupportedCatalog ||
                (!isAllSources && hasCatalogFacets && !supportsProviderFilters)))
          ? "unsupported"
          : (!usePureUnifiedCatalog && degradedFilterSources.length > 0) ||
              degradedCatalogSources.length > 0 || Boolean(effectiveData?.partial)
            ? "partial"
            : "ready";

  return {
    sourceOptions: [
      { value: "all", label: "Semua Sumber" },
      ...eligibleSources.map((source) => ({ value: source.id, label: source.name })),
    ],
    sourceChangeNotice: hasCatalogFacets ? "" : sourceChangeNotice,
    changeSource: (sourceId: string) => {
      const isAllowed = sourceId === "all" || eligibleSources.some((source) => source.id === sourceId);
      if (!isAllowed || sourceId === activeSourceId) return;
      const hadSourceFilters =
        selectedGenres.length > 0 || excludedGenres.length > 0 ||
        selectedFormats.length > 0 || selectedStatuses.length > 0 ||
        sort !== "popular";
      setSourceChangeNotice(hadSourceFilters ? "Filter sumber direset." : "");
      const params = new URLSearchParams(searchParams.toString());
      params.set("source", sourceId);
      params.delete("page");
      params.delete("genre");
      params.delete("sort");
      router.push(`${pathname}?${params}`, { scroll: false });
    },
    isMounted,
    appliedFilters,
    hasLanguageFilter,
    activeSourceId,
    searchInput,
    setSearchInput,
    clearSearch,
    query,
    setQuery,
    sort,
    page,
    setPage,
    viewMode: listingViewMode,
    setViewMode: setListingViewMode,
    isDisabled,
    isLoading: effectiveIsLoading,
    isError: effectiveIsError,
    error: effectiveError,
    isFiltersError: usePureUnifiedCatalog
      ? false
      : isAllSources
        ? degradedFilterSources.length > 0
        : isFiltersError,
    filtersError: usePureUnifiedCatalog ? undefined : isAllSources ? undefined : filtersError,
    degradedFilterSources: usePureUnifiedCatalog ? [] : degradedFilterSources,
    degradedCatalogSources,
    catalogState,
    filterSupport,
    isFetching: effectiveIsFetching,
    refetch: effectiveRefetch,
    data: effectiveData,
    mangas,
    unifiedCatalogMode,
    unifiedCatalogShadowReport,
    facets: catalogFacets,
    catalogSnapshotId: usePureUnifiedCatalog ? activeUnifiedQuery.data?.snapshotId ?? null : null,
    isCatalogFacetsLoading:
      siteConfigPending ||
      (isPureUnifiedActive &&
        !unifiedCatalogFailed &&
        !isDisabled &&
        !unifiedCatalogReady),
    allowLegacyFilterFallback: shouldRunLegacyCatalog,
    activeFilterCount,
    totalLibraryCount,
    DYNAMIC_SORTS,
    collections,
    libraryItems,
    membershipsByManga,
    getMemberships,
    selectedReadingStatuses,
    selectedCollections,
    selectedGenres,
    excludedGenres,
    selectedFormats,
    selectedStatuses,
    filterStore,
    handleSearchSubmit,
    handleTabChange,
    resetFilterRouteIntent,
    resetFilters,
  };
}
