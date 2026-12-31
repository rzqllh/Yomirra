"use client";

import * as React from "react";
import { Funnel } from "@phosphor-icons/react";
import { FilterDrawerShell, FilterSection } from "@/components/ui/filter-drawer-shell";
import { FilterChip } from "@/components/ui/filter-chip";
import { cn } from "@/shared/utils/cn";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useQuery, useQueries } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { mergeFilters, type MergedFilter, type MergedFilterList } from "@/shared/utils/filter-helpers";
import { canonicalizeFilterValue, parseSearchExpression, type SearchTagCategory } from "@/shared/lib/search-intelligence";
import { formatDisplayStatus } from "@/shared/lib/comic-display-labels";
import type { CatalogFacets } from "@/shared/catalog/catalog-query-engine";
import { CATALOG_LANGUAGE_LABELS, type CatalogLanguage } from "@/shared/catalog/languages";
import type { GenreFilterMode } from "@/shared/utils/genre-filter";
import type { FilterList, SourceMetadata } from "@/shared/sources/source-types";
import { isDiscoverySourceSystemEligible, isSearchSourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";

const NSFW_GENRE_IDENTIFIERS = new Set([
  "adult",
  "ecchi",
  "mature",
  "smut",
  "yaoi",
  "yuri",
  "hentai",
  "erotica",
  "gore",
]);

export function isNsfwGenre(genre: { id: string; label?: string; name?: string }): boolean {
  const id = (genre.id || "").toLowerCase().replace(/[^a-z]/g, "");
  const name = (genre.label || genre.name || "").toLowerCase().replace(/[^a-z]/g, "");
  return NSFW_GENRE_IDENTIFIERS.has(id) || NSFW_GENRE_IDENTIFIERS.has(name);
}

const LOCAL_READING_STATUSES = [
  { id: "reading", label: "Sedang Dibaca" },
  { id: "completed", label: "Selesai" },
  { id: "on-hold", label: "Ditunda" },
  { id: "dropped", label: "Dihentikan" },
  { id: "plan-to-read", label: "Akan Dibaca" },
];

const formatFacetCount = new Intl.NumberFormat("id-ID");

export interface UnifiedFilterDrawerProps {
  context: "search" | "library";
  initialSection?: "Genre" | "Status Rilis";
  activeSourceId?: string;
  searchQuery?: string;
  onResetRouteIntent?: () => void;
  trigger?: React.ReactNode;
  children?: React.ReactNode;
  catalogFacets?: CatalogFacets | null;
  catalogSnapshotId?: string | null;
  isCatalogFacetsLoading?: boolean;
  allowLegacyFilterFallback?: boolean;
}

function GenreMode({
  label, value, onChange, description,
}: {
  label: string;
  value: GenreFilterMode;
  onChange: (value: GenreFilterMode) => void;
  description: string;
}) {
  const hint = React.useId();
  return (
    <div role="group" aria-label={`${label} yang dipilih`} aria-describedby={hint} className="min-w-0 space-y-2">
      <span className="text-sm font-extrabold text-text-primary">{label}:</span>
      <div className="flex flex-wrap gap-2">
        {(["AND", "OR"] as const).map((mode) => {
          const choice = mode === "AND" ? "Harus semua" : "Salah satunya";
          return (
            <FilterChip
              key={mode}
              label={choice}
              aria-label={choice}
              selected={value === mode}
              variant={value === mode ? "accent-solid" : "default"}
              onClick={() => onChange(mode)}
            />
          );
        })}
      </div>
      <p id={hint} className="text-xs leading-relaxed text-text-secondary">{description}</p>
    </div>
  );
}

export function UnifiedFilterDrawer({
  context,
  initialSection,
  activeSourceId = "",
  searchQuery = "",
  onResetRouteIntent,
  trigger,
  children,
  catalogFacets = null,
  catalogSnapshotId = null,
  isCatalogFacetsLoading = false,
  allowLegacyFilterFallback = true,
}: UnifiedFilterDrawerProps) {
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const disabledSet = React.useMemo(() => new Set(disabledSources), [disabledSources]);
  const effectiveTrigger = trigger || children;

  // Search stores
  const searchStore = useSearchFilterStore();
  // Library stores
  const libraryStore = useLibraryFilterStore();
  const { collections } = useCollectionStore();

  // Local state for buffered filter edits
  const [selectedGenres, setSelectedGenres] = React.useState<string[]>([]);
  const [excludedGenres, setExcludedGenres] = React.useState<string[]>([]);
  const [genreIncludeMode, setGenreIncludeMode] = React.useState<GenreFilterMode>("AND");
  const [genreExcludeMode, setGenreExcludeMode] = React.useState<GenreFilterMode>("OR");
  const [selectedStatus, setSelectedStatus] = React.useState<string[]>([]);
  const [selectedSort, setSelectedSort] = React.useState<string>("popular");
  const [selectedFormats, setSelectedFormats] = React.useState<string[]>([]);
  const [selectedLanguages, setSelectedLanguages] = React.useState<CatalogLanguage[]>([]);
  const [selectedCollections, setSelectedCollections] = React.useState<string[]>([]);
  const [selectedReadingStatuses, setSelectedReadingStatuses] = React.useState<string[]>([]);
  const [localSources, setLocalSources] = React.useState<SourceMetadata[]>([]);

  const shouldLoadLegacyFilters = allowLegacyFilterFallback;
  const activeFacets = !shouldLoadLegacyFilters && catalogSnapshotId ? catalogFacets : null;
  const languageStore = context === "search" ? searchStore : libraryStore;

  // Dynamic sources and filters for search context
  React.useEffect(() => {
    if (!shouldLoadLegacyFilters || typeof window === "undefined") return;
    const loadLocal = () => setLocalSources(dynamicSourceRegistry.getAll());
    loadLocal();
    const handleUpdate = () => loadLocal();
    window.addEventListener("sources_updated", handleUpdate);
    return () => window.removeEventListener("sources_updated", handleUpdate);
  }, [shouldLoadLegacyFilters]);

  const { data: sourcesData } = useQuery({
    ...sourceQueryOptions,
    enabled: shouldLoadLegacyFilters,
  });

  const allSources = React.useMemo(() => {
    const sources = [...(sourcesData || [])];
    localSources.forEach((localSource) => {
      if (!sources.some((source) => source.id === localSource.id)) {
        sources.push(localSource);
      }
    });
    return sources;
  }, [sourcesData, localSources]);

  const searchableSources = React.useMemo(() => {
    if (context !== "search") return [];

    return allSources.filter((item) => {
      if (item.maintenance || !isSearchSourceSystemEligible(item)) return false;
      if (item.isNsfw && hideNsfw) return false;
      return true;
    });
  }, [context, allSources, hideNsfw]);

  const activeSelectedSources = searchStore.hasCustomizedSources ? searchStore.selectedSources : null;
  const sourcesToFetch = React.useMemo(() => {
    if (activeSelectedSources !== null) {
      return searchableSources.filter((source) => activeSelectedSources.includes(source.id));
    }
    const active = searchableSources.filter((source) => !disabledSet.has(source.id));
    return active.length > 0 ? active : searchableSources;
  }, [activeSelectedSources, searchableSources, disabledSet]);
  const filterSourcesToFetch = sourcesToFetch.filter(
    (source) => source.capabilities?.filters === true
  );

  const searchFiltersQueries = useQueries({
    queries: (context === "search" && shouldLoadLegacyFilters ? filterSourcesToFetch : []).map((source) => ({
      queryKey: ["sourceFilters", source.id],
      queryFn: () => apiClient.getFilters(source.id),
      staleTime: 5 * 60 * 1000,
      retry: false,
    })),
  });

  // Single source or all sources filters for library context
  const isAllLibrary = context === "library" && (activeSourceId === "all" || !activeSourceId);
  const activeLibrarySource = allSources.find((source) => source.id === activeSourceId);
  const supportsLibraryProviderFilters =
    activeLibrarySource?.capabilities?.filters === true;

  const eligibleLibrarySources = React.useMemo(() => {
    return allSources.filter(
      (s) =>
        !s.maintenance &&
        isDiscoverySourceSystemEligible(s) &&
        !disabledSet.has(s.id) &&
        (!hideNsfw || !s.isNsfw) &&
        s.capabilities?.filters
    );
  }, [allSources, disabledSet, hideNsfw]);

  const libraryAllFiltersQueries = useQueries({
    queries: isAllLibrary && shouldLoadLegacyFilters ? eligibleLibrarySources.map((source) => ({
      queryKey: ["sourceFilters", source.id],
      queryFn: () => apiClient.getFilters(source.id),
      staleTime: 15 * 60 * 1000,
    })) : [],
  });

  const libraryFiltersQuery = useQuery({
    queryKey: ["sourceFilters", activeSourceId],
    queryFn: () => apiClient.getFilters(activeSourceId),
    staleTime: 15 * 60 * 1000,
    enabled:
      shouldLoadLegacyFilters &&
      context === "library" &&
      !isAllLibrary &&
      Boolean(activeSourceId) &&
      supportsLibraryProviderFilters,
  });
  const libraryFiltersData = libraryFiltersQuery.isSuccess ? libraryFiltersQuery.data : undefined;
  const providerQueries = context === "search"
    ? searchFiltersQueries
    : isAllLibrary
      ? libraryAllFiltersQueries
      : [libraryFiltersQuery];
  const isLoadingProviderFilters = shouldLoadLegacyFilters
    ? providerQueries.some((query) => query.isLoading || query.isFetching)
    : Boolean(isCatalogFacetsLoading);
  const hasProviderFiltersError = shouldLoadLegacyFilters
    ? providerQueries.some((query) => query.isError)
    : false;

  // Unified dynamic filters with NSFW filtering applied
  const dynamicFilters = React.useMemo<MergedFilterList>(() => {
    if (!shouldLoadLegacyFilters) {
      if (!activeFacets) {
        return { sorts: [], formats: [], statuses: [], genres: [] };
      }
      const mapCatalogFacetOptions = (options: CatalogFacets["genres"]) =>
        options.map((opt) => ({
          id: opt.id,
          label: opt.label,
          supportedBy: [],
          sourceValues: {},
        }));
      const mappedGenres = mapCatalogFacetOptions(activeFacets.genres);
      return {
        genres: hideNsfw ? mappedGenres.filter((g) => !isNsfwGenre(g)) : mappedGenres,
        formats: mapCatalogFacetOptions(activeFacets.formats),
        statuses: mapCatalogFacetOptions(activeFacets.statuses),
        sorts:
          context === "search"
            ? [
                { id: "popular", label: "Populer", supportedBy: [], sourceValues: {} },
                { id: "latest", label: "Terbaru", supportedBy: [], sourceValues: {} },
                { id: "title", label: "A-Z", supportedBy: [], sourceValues: {} },
                { id: "relevance", label: "Relevan", supportedBy: [], sourceValues: {} },
              ]
            : [
                { id: "popular", label: "Populer", supportedBy: [], sourceValues: {} },
                { id: "latest", label: "Terbaru", supportedBy: [], sourceValues: {} },
                { id: "alphabetical", label: "A-Z", supportedBy: [], sourceValues: {} },
              ],
      };
    }

    if (context === "search" || isAllLibrary) {
      const sourcesList = context === "search" ? filterSourcesToFetch : eligibleLibrarySources;
      const queriesList = context === "search" ? searchFiltersQueries : libraryAllFiltersQueries;
      const sourceFilters = sourcesList
        .map((source, idx) => ({
          sourceId: source.id,
          filters: queriesList[idx]?.isSuccess ? queriesList[idx].data : undefined,
        }))
        .filter((x) => x.filters) as { sourceId: string; filters: FilterList }[];

      const merged = mergeFilters(sourceFilters);
      const safeGenres = hideNsfw
        ? merged.genres.filter((g) => !isNsfwGenre(g))
        : merged.genres;

      return {
        sorts: merged.sorts,
        formats: merged.formats,
        statuses: merged.statuses,
        genres: safeGenres,
      };
    }
    const merged = mergeFilters(libraryFiltersData
      ? [{ sourceId: activeSourceId, filters: libraryFiltersData }]
      : []);
    // Single-source Jelajah stores provider IDs so existing selections keep working.
    const withProviderIds = (items: MergedFilterList["genres"]) =>
      items.map((item) => ({ ...item, id: item.sourceValues[activeSourceId] }));

    return {
      genres: withProviderIds(hideNsfw
        ? merged.genres.filter((genre) => !isNsfwGenre(genre))
        : merged.genres),
      statuses: withProviderIds(merged.statuses),
      sorts: withProviderIds(merged.sorts),
      formats: withProviderIds(merged.formats),
    };
  }, [shouldLoadLegacyFilters, activeFacets, context, isAllLibrary, filterSourcesToFetch, searchFiltersQueries, eligibleLibrarySources, libraryAllFiltersQueries, libraryFiltersData, hideNsfw, activeSourceId]);

  const searchTagIntent = React.useMemo(() => {
    if (context !== "search" || !searchQuery.trim()) {
      return {
        genres: [] as string[],
        formats: [] as string[],
        status: "",
        excludedGenres: [] as string[],
        excludedFormats: [] as string[],
        excludedStatuses: [] as string[],
      };
    }

    const tags = parseSearchExpression(searchQuery, dynamicFilters).tags;
    const positiveTags = tags.filter((tag) => tag.operator !== "exclude");
    const excludedTags = tags.filter((tag) => tag.operator === "exclude");

    return {
      genres: positiveTags
        .filter((tag) => tag.category === "genre")
        .map((tag) => tag.id),
      formats: positiveTags
        .filter((tag) => tag.category === "format")
        .map((tag) => tag.id),
      status:
        positiveTags.find((tag) => tag.category === "status")?.id ?? "",
      excludedGenres: excludedTags
        .filter((tag) => tag.category === "genre")
        .map((tag) => tag.id),
      excludedFormats: excludedTags
        .filter((tag) => tag.category === "format")
        .map((tag) => tag.id),
      excludedStatuses: excludedTags
        .filter((tag) => tag.category === "status")
        .map((tag) => tag.id),
    };
  }, [context, searchQuery, dynamicFilters]);

  // Sync state when drawer opens
  const syncFromStore = () => {
    setSelectedLanguages(languageStore.selectedLanguages);
    if (context === "search") {
      setSelectedGenres(
        Array.from(new Set([...searchStore.genres.filter(id => !id.startsWith("-")), ...searchTagIntent.genres])).filter(id => !searchTagIntent.excludedGenres.includes(id))
      );
      setExcludedGenres(Array.from(new Set([
        ...searchStore.genres.filter(id => id.startsWith("-")).map(id => id.slice(1)),
        ...searchStore.excludedGenres, ...searchTagIntent.excludedGenres,
      ])).filter(id => !searchTagIntent.genres.includes(id)));
      setGenreIncludeMode(searchStore.genreIncludeMode);
      setGenreExcludeMode(searchStore.genreExcludeMode);
      setSelectedFormats(
        Array.from(new Set([...(searchStore.formats || []), ...searchTagIntent.formats]))
      );
      setSelectedStatus(
        Array.from(new Set([
          ...(searchStore.statuses.length > 0 ? searchStore.statuses : searchStore.status ? [searchStore.status] : []),
          ...(searchTagIntent.status ? [searchTagIntent.status] : []),
        ]))
      );
      setSelectedSort(searchStore.sort || "popular");
    } else {
      setSelectedGenres(libraryStore.selectedGenres || []);
      setExcludedGenres(libraryStore.excludedGenres || []);
      setGenreIncludeMode(libraryStore.genreIncludeMode);
      setGenreExcludeMode(libraryStore.genreExcludeMode);
      setSelectedFormats(libraryStore.selectedFormats || []);
      setSelectedStatus(libraryStore.selectedStatuses || []);
      setSelectedCollections(libraryStore.selectedCollections || []);
      setSelectedReadingStatuses(libraryStore.selectedReadingStatuses || []);
      setSelectedSort(libraryStore.sort || "popular");
    }
  };

  const toggleGenre = (genreId: string) => {
    if (context === "search" && (searchTagIntent.genres.includes(genreId) || searchTagIntent.excludedGenres.includes(genreId))) return;
    if (selectedGenres.includes(genreId)) {
      setSelectedGenres((prev) => prev.filter((g) => g !== genreId));
      setExcludedGenres((prev) => [...prev, genreId]);
    } else if (excludedGenres.includes(genreId)) {
      setExcludedGenres((prev) => prev.filter((g) => g !== genreId));
    } else {
      setSelectedGenres((prev) => [...prev, genreId]);
    }
  };

  const toggleFormat = (formatId: string) => {
    setSelectedFormats((prev) =>
      prev.includes(formatId) ? prev.filter((f) => f !== formatId) : [...prev, formatId]
    );
  };

  const toggleStatus = (statusId: string) => {
    setSelectedStatus((prev) =>
      prev.includes(statusId) ? prev.filter((s) => s !== statusId) : [...prev, statusId]
    );
  };

  const toggleCollection = (colId: string) => {
    setSelectedCollections((prev) =>
      prev.includes(colId) ? prev.filter((c) => c !== colId) : [...prev, colId]
    );
  };

  const toggleReadingStatus = (statusId: string) => {
    setSelectedReadingStatuses((prev) =>
      prev.includes(statusId) ? prev.filter((s) => s !== statusId) : [...prev, statusId]
    );
  };

  const handleApply = () => {
    if (context === "search") {
      const persistedGenres = selectedGenres.filter(
        (id) => !searchTagIntent.genres.includes(id) || searchStore.genres.includes(id)
      );
      const persistedFormats = selectedFormats.filter(
        (id) =>
          !searchTagIntent.formats.includes(id) ||
          (searchStore.formats || []).includes(id)
      );
      const persistedStatuses = selectedStatus.filter(
        (id) => id !== searchTagIntent.status || searchStore.statuses.includes(id) || searchStore.status === id
      );

      searchStore.applyFilters({
        genres: persistedGenres,
        excludedGenres: excludedGenres.filter((id) =>
          !searchTagIntent.excludedGenres.includes(id) ||
          searchStore.excludedGenres.includes(id) || searchStore.genres.includes(`-${id}`)
        ),
        genreIncludeMode,
        genreExcludeMode,
        formats: persistedFormats,
        ...(activeFacets ? { selectedLanguages } : {}),
        status: persistedStatuses[0] ?? "",
        statuses: persistedStatuses,
        sort: selectedSort,
      });
    } else {
      libraryStore.setFilters({
        selectedGenres,
        excludedGenres,
        genreIncludeMode,
        genreExcludeMode,
        ...(activeFacets ? { selectedLanguages } : {}),
        selectedStatuses: selectedStatus,
        selectedCollections,
        selectedReadingStatuses,
      });
    }
  };

  const handleReset = () => {
    setSelectedGenres([]);
    setExcludedGenres([]);
    setGenreIncludeMode("AND");
    setGenreExcludeMode("OR");
    setSelectedFormats([]);
    setSelectedLanguages([]);
    setSelectedStatus([]);
    setSelectedCollections([]);
    setSelectedReadingStatuses([]);
    setSelectedSort("popular");

    if (context === "search") {
      searchStore.resetFilters();
    } else {
      libraryStore.setFilters({
        selectedGenres: [],
        excludedGenres: [],
        genreIncludeMode: "AND",
        genreExcludeMode: "OR",
        selectedFormats: [],
        selectedLanguages: [],
        selectedStatuses: [],
        selectedCollections: [],
        selectedReadingStatuses: [],
        sort: "popular",
      });
    }

    onResetRouteIntent?.();
  };

  const searchActiveCount = new Set([
    ...searchStore.genres.map((id) => id.startsWith("-") ? `genre:-:${id.slice(1)}` : `genre:+:${id}`),
    ...searchTagIntent.genres.map((id) => `genre:+:${id}`),
    ...searchTagIntent.excludedGenres.map((id) => `genre:-:${id}`),
    ...(searchStore.formats || []).map((id) => `format:+:${id}`),
    ...searchTagIntent.formats.map((id) => `format:+:${id}`),
    ...searchTagIntent.excludedFormats.map((id) => `format:-:${id}`),
    ...(searchTagIntent.status || searchStore.status
      ? [`status:+:${searchTagIntent.status || searchStore.status}`]
      : []),
    ...searchTagIntent.excludedStatuses.map((id) => `status:-:${id}`),
    ...(searchStore.sort !== "popular" && searchStore.sort
      ? [`sort:+:${searchStore.sort}`]
      : []),
  ]).size;

  const activeCount = (shouldLoadLegacyFilters ? 0 : languageStore.selectedLanguages.length) + (
    context === "search"
      ? searchActiveCount
      : (libraryStore.selectedGenres?.length || 0) +
        (libraryStore.excludedGenres?.length || 0) +
        (libraryStore.selectedFormats?.length || 0) +
        (libraryStore.selectedStatuses?.length || 0) +
        (libraryStore.selectedCollections?.length || 0) +
        (libraryStore.selectedReadingStatuses?.length || 0) +
        (libraryStore.sort !== "popular" && libraryStore.sort ? 1 : 0));

  function withSelected(options: MergedFilter[], category: SearchTagCategory, ids: string[]): MergedFilter[] {
    if (!activeFacets) return options;
    const present = new Set(options.map(({ id }) => id));
    return [...options, ...[...new Set(ids)].filter((id) => !present.has(id)).flatMap((id) => {
      const { label } = canonicalizeFilterValue(category, id, id);
      if (category === "genre" && hideNsfw && isNsfwGenre({ id, label })) return [];
      return [{ id, label, sourceValues: {}, supportedBy: [] }];
    })];
  }

  function facetLabel(category: keyof CatalogFacets, option: MergedFilter): string {
    const count = activeFacets?.[category].find(({ id }) => id === option.id)?.count;
    const displayLabel = category === "statuses" ? (formatDisplayStatus(option.label) ?? option.label) : option.label;
    return count === undefined ? displayLabel : `${displayLabel} (${formatFacetCount.format(count)})`;
  }

  const visibleGenres = withSelected(dynamicFilters.genres, "genre", [...selectedGenres, ...excludedGenres, ...searchTagIntent.genres, ...searchTagIntent.excludedGenres]);
  const visibleFormats = withSelected(dynamicFilters.formats, "format", [...selectedFormats, ...searchTagIntent.excludedFormats]);
  const visibleStatuses = withSelected(dynamicFilters.statuses, "status", [...selectedStatus, ...searchTagIntent.excludedStatuses]);
  const hasProviderFilter =
    dynamicFilters.sorts.length > 0 ||
    visibleFormats.length > 0 ||
    visibleStatuses.length > 0 ||
    visibleGenres.length > 0;
  const hasLocalLibraryFilter =
    context === "library" &&
    (collections.length > 0 || LOCAL_READING_STATUSES.length > 0);
  const hasAnyFilter = hasProviderFilter || hasLocalLibraryFilter || Boolean(activeFacets);

  return (
    <FilterDrawerShell
      desktopPortalId={`${context}-filter-panel`}
      initialSection={initialSection}
      title="Saring Bacaan"
      description="Pilih urutan, tipe, status rilis, dan genre komik."
      activeCount={activeCount}
      onApply={handleApply}
      onReset={handleReset}
      onOpen={syncFromStore}
      trigger={effectiveTrigger}
    >
      {isLoadingProviderFilters && (
        <p role="status" className="text-sm text-text-secondary">
          Memuat pilihan filter…
        </p>
      )}
      {hasProviderFiltersError && (
        <p role="status" className="text-sm text-text-secondary">
          Pilihan filter dari sebagian sumber gagal dimuat.
        </p>
      )}
      {!hasAnyFilter && !isLoadingProviderFilters && !hasProviderFiltersError && (
        <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
          <div className="w-12 h-12 rounded-lg bg-surface-raised flex items-center justify-center mb-3 text-text-muted">
            <Funnel size={24} weight="regular" />
          </div>
          <p className="text-sm font-semibold text-text-primary">
            Sumber ini tidak menyediakan filter tambahan
          </p>
          <p className="text-xs text-text-muted mt-1 max-w-70 leading-relaxed">
            Kamu tetap bisa mencari judul lewat kolom di atas.
          </p>
        </div>
      )}
      {hasAnyFilter && (
        <>
          {activeFacets && (
            <FilterSection title="Bahasa komik">
              {(Object.keys(CATALOG_LANGUAGE_LABELS) as CatalogLanguage[]).map((id) => {
                const selected = selectedLanguages.includes(id);
                return (
                  <FilterChip
                    key={id}
                    type="button"
                    label={CATALOG_LANGUAGE_LABELS[id]}
                    aria-label={CATALOG_LANGUAGE_LABELS[id]}
                    selected={selected}
                    variant={selected ? "accent-solid" : "default"}
                    showCheck={selected}
                    onClick={() => setSelectedLanguages((previous) =>
                      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id].sort()
                    )}
                  />
                );
              })}
            </FilterSection>
          )}
          {/* Urutkan — active state uses accent-solid red per 07-component-buttons.md */}
          {context === "search" && dynamicFilters.sorts.length > 0 && (
            <FilterSection title="Urutkan">
              {dynamicFilters.sorts.map((sort) => {
                const isSelected = selectedSort === sort.id;
                return (
                  <FilterChip
                    key={sort.id}
                    onClick={() => setSelectedSort(sort.id)}
                    selected={isSelected}
                    variant={isSelected ? "accent-solid" : "default"}
                    label={sort.label}
                  />
                );
              })}
            </FilterSection>
          )}

          {/* Tipe / Format */}
          {context === "search" && visibleFormats.length > 0 && (
            <FilterSection title="Tipe Komik">
              {visibleFormats.map((format) => {
                const isRouteExcluded =
                  context === "search" &&
                  searchTagIntent.excludedFormats.includes(format.id);
                const isSelected = selectedFormats.includes(format.id);
                return (
                  <FilterChip
                    key={format.id}
                    onClick={() => toggleFormat(format.id)}
                    selected={isSelected || isRouteExcluded}
                    variant={
                      isRouteExcluded
                        ? "error-solid"
                        : isSelected
                          ? "accent-subtle"
                          : "default"
                    }
                    showCheck={isSelected && !isRouteExcluded}
                    showMinus={isRouteExcluded}
                    disabled={isRouteExcluded}
                    title={isRouteExcluded ? "Dari tag pencarian" : undefined}
                    className={isRouteExcluded ? "cursor-not-allowed opacity-80 active:scale-100" : undefined}
                    label={facetLabel("formats", format)}
                  />
                );
              })}
            </FilterSection>
          )}

          {/* Status Rilis — UNIFIED section title for both search and library */}
          {visibleStatuses.length > 0 && (
            <FilterSection title="Status Rilis">
              {visibleStatuses.map((status) => {
                const isRouteExcluded =
                  context === "search" &&
                  searchTagIntent.excludedStatuses.includes(status.id);
                const isSelected = selectedStatus.includes(status.id);
                return (
                  <FilterChip
                    key={status.id}
                    onClick={() => toggleStatus(status.id)}
                    selected={isSelected || isRouteExcluded}
                    variant={
                      isRouteExcluded
                        ? "error-solid"
                        : isSelected
                          ? "accent-subtle"
                          : "default"
                    }
                    showCheck={isSelected && !isRouteExcluded}
                    showMinus={isRouteExcluded}
                    disabled={isRouteExcluded}
                    title={isRouteExcluded ? "Dari tag pencarian" : undefined}
                    className={isRouteExcluded ? "cursor-not-allowed opacity-80 active:scale-100" : undefined}
                    label={facetLabel("statuses", status)}
                  />
                );
              })}
            </FilterSection>
          )}

          {/* Genre — Standardized compact auto-width wrap-chip layout across both contexts */}
          {visibleGenres.length > 0 && (() => {
            const showIncludeMode = selectedGenres.length >= 2;
            const showExcludeMode = excludedGenres.length >= 2;
            return (
            <FilterSection title="Genre" layout="wrap" className="col-span-full">
              {(showIncludeMode || showExcludeMode) && (
                <div className={cn("koma-inset grid min-w-0 basis-full gap-4 p-3.5 sm:p-4", showIncludeMode && showExcludeMode && "sm:grid-cols-2")}>
                  {showIncludeMode && (
                    <GenreMode
                      label="Cocokkan genre"
                      value={genreIncludeMode}
                      onChange={setGenreIncludeMode}
                      description={genreIncludeMode === "AND"
                        ? "Tampilkan komik yang memuat semua genre pilihanmu."
                        : "Tampilkan komik yang memuat setidaknya satu genre pilihanmu."}
                    />
                  )}
                  {showExcludeMode && (
                    <GenreMode
                      label="Kecualikan genre"
                      value={genreExcludeMode}
                      onChange={setGenreExcludeMode}
                      description={genreExcludeMode === "AND"
                        ? "Sembunyikan komik hanya jika semua genre yang kamu kecualikan muncul bersamaan."
                        : "Sembunyikan komik yang memuat salah satu genre yang kamu kecualikan."}
                    />
                  )}
                </div>
              )}
              <div role="region" aria-label="Pilihan genre" tabIndex={0} className="genre-options flex min-w-0 basis-full flex-wrap gap-2 overflow-y-auto p-1.5">
                {visibleGenres.map((genre) => {
                  if (context === "search") {
                    const isRouteExcluded =
                      searchTagIntent.excludedGenres.includes(genre.id);
                    const isSelected = selectedGenres.includes(genre.id);
                    const isExcluded = excludedGenres.includes(genre.id) || isRouteExcluded;
                    const isRouteOwned = isRouteExcluded || searchTagIntent.genres.includes(genre.id);
                    return (
                      <FilterChip
                        key={genre.id}
                        onClick={() => toggleGenre(genre.id)}
                        selected={isSelected || isExcluded}
                        variant={isExcluded ? "error-solid" : isSelected ? "accent-solid" : "default"}
                        showCheck={isSelected && !isExcluded}
                        showMinus={isExcluded}
                        disabled={isRouteOwned}
                        title={isRouteOwned ? "Dari tag pencarian" : undefined}
                        className={isRouteOwned ? "cursor-not-allowed opacity-80 active:scale-100" : undefined}
                        label={facetLabel("genres", genre)}
                      />
                    );
                  } else {
                    const isInc = selectedGenres.includes(genre.id);
                    const isExc = excludedGenres.includes(genre.id);
                    return (
                      <FilterChip
                        key={genre.id}
                        onClick={() => toggleGenre(genre.id)}
                        selected={isInc || isExc}
                        variant={isInc ? "accent-solid" : isExc ? "error-solid" : "default"}
                        showCheck={isInc && !isExc}
                        showMinus={isExc}
                        label={facetLabel("genres", genre)}
                      />
                    );
                  }
                })}
              </div>
            </FilterSection>
            );
          })()}

          {/* Koleksi (Lokal) — Library context only */}
          {context === "library" && collections.length > 0 && (
            <FilterSection title="Koleksi (Lokal)">
              {collections.map((col) => {
                const isSelected = selectedCollections.includes(col.id);
                return (
                  <FilterChip
                    key={col.id}
                    onClick={() => toggleCollection(col.id)}
                    selected={isSelected}
                    variant={isSelected ? "accent-subtle" : "default"}
                    showCheck={isSelected}
                    label={col.name}
                  />
                );
              })}
            </FilterSection>
          )}

          {/* Status Membaca (Lokal) — Library context only */}
          {context === "library" && (
            <FilterSection title="Status baca (lokal)">
              {LOCAL_READING_STATUSES.map((status) => {
                const isSelected = selectedReadingStatuses.includes(status.id);
                return (
                  <FilterChip
                    key={status.id}
                    onClick={() => toggleReadingStatus(status.id)}
                    selected={isSelected}
                    variant={isSelected ? "accent-subtle" : "default"}
                    showCheck={isSelected}
                    label={status.label}
                  />
                );
              })}
            </FilterSection>
          )}
        </>
      )}
    </FilterDrawerShell>
  );
}
