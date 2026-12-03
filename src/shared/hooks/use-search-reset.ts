import * as React from "react";

interface UseSearchResetProps {
  genres: string[];
  excludedGenres?: string[];
  formats: string[];
  status: string;
  statuses?: string[];
  sort: string;
  genreIncludeMode?: string;
  genreExcludeMode?: string;
  query: string;
  activeSelectedSources: string[];
  isReady?: boolean;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  ready?: boolean;
}

export function useSearchReset({
  genres,
  excludedGenres = [],
  formats,
  status,
  statuses = [],
  sort,
  genreIncludeMode,
  genreExcludeMode,
  query,
  activeSelectedSources,
  ready = true,
  isReady = ready,
  setPage
}: UseSearchResetProps) {
  const readyMountedRef = React.useRef(false);
  const previousRefs = React.useRef({
    genres,
    excludedGenres,
    formats,
    status,
    statuses,
    genreIncludeMode,
    genreExcludeMode,
    sort,
    query,
    activeSelectedSources,
  });

  React.useEffect(() => {
    if (!isReady || !readyMountedRef.current) {
      readyMountedRef.current = isReady;
      previousRefs.current = {
        genres,
        excludedGenres,
        formats,
        status,
        statuses,
        genreIncludeMode,
        genreExcludeMode,
        sort,
        query,
        activeSelectedSources,
      };
      return;
    }

    const prev = previousRefs.current;

    // Arrays need shallow compare to avoid infinite loops if refs are unstable
    const genresChanged = prev.genres.length !== genres.length || prev.genres.some((g, i) => g !== genres[i]);
    const excludedGenresChanged =
      prev.excludedGenres.length !== excludedGenres.length ||
      prev.excludedGenres.some((g, i) => g !== excludedGenres[i]);
    const formatsChanged = prev.formats.length !== formats.length || prev.formats.some((f, i) => f !== formats[i]);
    const statusesChanged =
      prev.statuses.length !== statuses.length || prev.statuses.some((s, i) => s !== statuses[i]);
    const sourcesChanged = prev.activeSelectedSources.length !== activeSelectedSources.length ||
                           prev.activeSelectedSources.some((s, i) => s !== activeSelectedSources[i]);

    const filterOrSourceChanged =
      genresChanged ||
      excludedGenresChanged ||
      formatsChanged ||
      prev.status !== status ||
      statusesChanged ||
      prev.sort !== sort ||
      prev.genreIncludeMode !== genreIncludeMode ||
      prev.genreExcludeMode !== genreExcludeMode ||
      sourcesChanged;

    const queryChanged = prev.query !== query;

    if (filterOrSourceChanged || queryChanged) {
      setPage((currentPage) => {
        if (currentPage !== 1) return 1;
        return currentPage;
      });
    }

    previousRefs.current = {
      genres,
      excludedGenres,
      formats,
      status,
      statuses,
      genreIncludeMode,
      genreExcludeMode,
      sort,
      query,
      activeSelectedSources,
    };
  }, [genres, excludedGenres, formats, status, statuses, sort, genreIncludeMode, genreExcludeMode, query, activeSelectedSources, isReady, setPage]);
}
