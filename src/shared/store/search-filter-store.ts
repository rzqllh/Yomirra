import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { GenreFilterMode } from "@/shared/utils/genre-filter";
import type { CatalogLanguage } from "@/shared/catalog/languages";

export interface SearchFilterState {
  hasCustomizedSources: boolean;
  selectedSources: string[] | null; // null means dynamic all-candidate behavior
  setSelectedSources: (sources: string[]) => void;
  toggleSource: (sourceId: string, candidateSourceIds?: string[]) => void;

  genres: string[];
  genreIncludeMode: GenreFilterMode;
  genreExcludeMode: GenreFilterMode;
  excludedGenres: string[];
  formats: string[];
  selectedLanguages: CatalogLanguage[];
  status: string;
  statuses: string[];
  sort: string;

  applyFilters: (filters: {
    genres: string[];
    excludedGenres?: string[];
    formats?: string[];
    selectedLanguages?: CatalogLanguage[];
    status: string;
    statuses?: string[];
    sort: string;
    genreIncludeMode?: GenreFilterMode;
    genreExcludeMode?: GenreFilterMode;
  }) => void;
  pruneFilters: (
    availableGenres: string[],
    availableFormats: string[],
    availableStatuses: string[],
    availableSorts: string[]
  ) => void;
  resetFilters: () => void;
}

export const useSearchFilterStore = create<SearchFilterState>()(
  persist(
    (set) => ({
      hasCustomizedSources: false,
      selectedSources: null,
      setSelectedSources: (sources) => set({ selectedSources: sources, hasCustomizedSources: true }),
      toggleSource: (sourceId, candidateSourceIds) =>
        set((state) => {
          const current =
            state.selectedSources !== null
              ? state.selectedSources
              : candidateSourceIds || [sourceId];
          const isSelected = current.includes(sourceId);
          if (isSelected) {
            return {
              selectedSources: current.filter((id) => id !== sourceId),
              hasCustomizedSources: true,
            };
          } else {
            return {
              selectedSources: [...current, sourceId],
              hasCustomizedSources: true,
            };
          }
        }),

      genres: [],
      genreIncludeMode: "AND",
      genreExcludeMode: "OR",
      excludedGenres: [],
      formats: [],
      selectedLanguages: [],
      status: "",
      statuses: [],
      sort: "popular",

      applyFilters: (filters) => {
        const nextStatuses = Array.isArray(filters.statuses)
          ? filters.statuses.filter(Boolean)
          : filters.status
            ? [filters.status]
            : [];
        return set({
          genres: filters.genres,
          excludedGenres: filters.excludedGenres ?? [],
          formats: filters.formats || [],
          ...(filters.selectedLanguages ? { selectedLanguages: filters.selectedLanguages } : {}),
          status: nextStatuses[0] ?? "",
          statuses: nextStatuses,
          sort: filters.sort,
          ...(filters.genreIncludeMode ? { genreIncludeMode: filters.genreIncludeMode } : {}),
          ...(filters.genreExcludeMode ? { genreExcludeMode: filters.genreExcludeMode } : {}),
        });
      },
      pruneFilters: (availableGenres, availableFormats, availableStatuses, availableSorts) =>
        set((state) => {
          const currentExcluded = state.excludedGenres ?? [];
          const currentStatuses = state.statuses ?? (state.status ? [state.status] : []);
          const newGenres = state.genres.filter((g) => availableGenres.includes(g.startsWith("-") ? g.slice(1) : g));
          const newExcludedGenres = currentExcluded.filter((g) => availableGenres.includes(g));
          const newFormats = (state.formats || []).filter((f) => availableFormats.includes(f));
          const newStatuses = currentStatuses.filter((s) => availableStatuses.includes(s));
          const newStatus = newStatuses[0] ?? "";
          const newSort = availableSorts.includes(state.sort) ? state.sort : "popular";

          // Only update state if something actually changed
          if (
            newGenres.length !== state.genres.length ||
            newExcludedGenres.length !== currentExcluded.length ||
            newFormats.length !== (state.formats?.length || 0) ||
            newStatuses.length !== currentStatuses.length ||
            newStatus !== state.status ||
            newSort !== state.sort
          ) {
            return {
              genres: newGenres,
              excludedGenres: newExcludedGenres,
              formats: newFormats,
              status: newStatus,
              statuses: newStatuses,
              sort: newSort,
            };
          }
          return state;
        }),
      resetFilters: () =>
        set({
          genres: [],
          excludedGenres: [],
          formats: [],
          selectedLanguages: [],
          status: "",
          statuses: [],
          sort: "popular",
          genreIncludeMode: "AND",
          genreExcludeMode: "OR",
        }),
    }),
    {
      name: "yomirra-search-filters",
      version: 2,
      migrate: (persistedState: any, version: number) => {
        const state = persistedState as any;
        const normalized = {
          ...state,
          excludedGenres: Array.isArray(state?.excludedGenres) ? state.excludedGenres : [],
          statuses: Array.isArray(state?.statuses)
            ? state.statuses
            : state?.status
              ? [state.status]
              : [],
        };
        if (version < 2) {
          if (Array.isArray(state?.selectedSources)) {
            return {
              ...normalized,
              selectedSources: state.selectedSources,
              hasCustomizedSources: true,
            };
          }
          return {
            ...normalized,
            selectedSources: null,
            hasCustomizedSources: false,
          };
        }
        return normalized as SearchFilterState;
      },
    }
  )
);
