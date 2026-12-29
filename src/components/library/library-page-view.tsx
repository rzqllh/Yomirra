"use client";

import * as React from "react";
import { PageContainer, PageToolbar } from "@/components/ui/layout";
import { PullToRefresh } from "@/components/ui/pull-to-refresh";
import { Surface } from "@/components/ui/surface";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { LibrarySkeleton } from "@/components/skeletons/library-skeleton";
import { DestinationHeader } from "@/components/chrome/header";
import { useLibraryCatalog } from "@/shared/hooks/use-library-catalog";
import { cancelLibraryEntryScroll, restoreLibraryEntryScroll } from "@/shared/lib/navigation-intent";
import { LibraryToolbar } from "./library-toolbar";
import { LibraryStatusRail } from "./library-status-rail";
import { LibraryResults } from "./library-results";
import { GuestSyncBanner } from "./guest-sync-banner";
import { AppliedFilters } from "@/components/ui/applied-filters";

export function LibraryPageView() {
  const catalog = useLibraryCatalog();
  const hasRenderedResults = catalog.isMounted && !catalog.isLoading && catalog.mangas.length > 0;

  React.useEffect(() => {
    if (!hasRenderedResults || typeof window === "undefined") return;
    let observer: ResizeObserver | undefined;
    let timeout: number | undefined;
    const cancel = () => {
      cancelLibraryEntryScroll();
      observer?.disconnect();
      window.clearTimeout(timeout);
    };
    const frame = window.requestAnimationFrame(() => {
      if (restoreLibraryEntryScroll()) { cancel(); return; }
      observer = new ResizeObserver(() => { if (restoreLibraryEntryScroll()) cancel(); });
      observer.observe(document.body);
      timeout = window.setTimeout(cancel, 1_000);
    });
    return () => { window.cancelAnimationFrame(frame); cancel(); };
  }, [hasRenderedResults]);

  if (!catalog.isMounted) {
    return (
      <Surface variant="base" className="w-full">
        <PageContainer hasMobileHeader>
          <LibrarySkeleton />
        </PageContainer>
      </Surface>
    );
  }

  return (
    <Surface variant="base" className="w-full">
      <PageContainer hasMobileHeader>
        <DestinationHeader destination="library" />
        <PullToRefresh
          disabled={catalog.isDisabled || catalog.isLoading || catalog.isFetching || catalog.catalogState === "unsupported"}
          onRefresh={async () => { await catalog.refetch({ cancelRefetch: false }); }}
        >
          <StandardCatalog catalog={catalog} />
        </PullToRefresh>
      </PageContainer>
    </Surface>
  );
}

function StandardCatalog({ catalog }: { catalog: ReturnType<typeof useLibraryCatalog> }) {
  return (
    <>
        <CatalogControls label="Pencarian dan filter Jelajah" className="p-3 sm:p-4">
          <PageToolbar>
            <LibraryToolbar
              searchInput={catalog.searchInput}
              onSearchInputChange={(e) => catalog.setSearchInput(e.target.value)}
              onSearchSubmit={catalog.handleSearchSubmit}
              onSearchClear={catalog.clearSearch}
              activeSourceId={catalog.activeSourceId}
              sourceOptions={catalog.sourceOptions}
              onSourceChange={catalog.changeSource}
              activeFilterCount={catalog.activeFilterCount}
              onResetRouteIntent={catalog.resetFilterRouteIntent}
              catalogFacets={catalog.facets}
              catalogSnapshotId={catalog.catalogSnapshotId}
              isCatalogFacetsLoading={catalog.isCatalogFacetsLoading}
              allowLegacyFilterFallback={catalog.allowLegacyFilterFallback}
            />

            <LibraryStatusRail
              sort={catalog.sort}
              onTabChange={catalog.handleTabChange}
              dynamicSorts={catalog.DYNAMIC_SORTS}
              formats={catalog.facets?.formats}
              selectedFormats={catalog.selectedFormats}
              onPageReset={() => catalog.setPage(1)}
            />
          </PageToolbar>
        </CatalogControls>
        <div id="library-filter-panel" className="hidden lg:block" />
        <AppliedFilters items={catalog.appliedFilters} onReset={catalog.resetFilters} hasLanguageFilter={catalog.hasLanguageFilter} />
        {catalog.sourceChangeNotice && <p role="status" className="mb-3 text-xs text-text-muted">{catalog.sourceChangeNotice}</p>}
        {catalog.catalogState === "partial" && (
          <p role="status" className="mb-3 text-xs text-text-muted">
            Sebagian metadata filter atau sumber tidak tersedia. Hasil berasal dari sumber yang merespons.
          </p>
        )}

        <GuestSyncBanner />

        <LibraryResults
          isDisabled={catalog.isDisabled}
          isLoading={catalog.isLoading}
          isError={catalog.isError}
          error={catalog.error}
          isFetching={catalog.isFetching}
          refetch={catalog.refetch}
          mangas={catalog.mangas}
          viewMode={catalog.viewMode}
          activeSourceId={catalog.activeSourceId}
          sourceOptions={catalog.sourceOptions}
          onSourceChange={catalog.changeSource}
          libraryItems={catalog.libraryItems}
          selectedCollections={catalog.selectedCollections}
          selectedGenres={catalog.selectedGenres}
          excludedGenres={catalog.excludedGenres}
          selectedFormats={catalog.selectedFormats}
          selectedStatuses={catalog.selectedStatuses}
          selectedReadingStatuses={catalog.selectedReadingStatuses}
          query={catalog.query}
          page={catalog.page}
          setPage={catalog.setPage}
          hasNextPage={catalog.data?.hasNextPage}
          partial={catalog.data?.partial}
          onResetFilters={catalog.resetFilters}
        />
    </>
  );
}
