"use client";

import * as React from "react";
import { DestinationHeader } from "@/components/chrome/header";
import { PageContainer, PageToolbar } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { useSearchCatalog } from "@/shared/hooks/use-search-catalog";
import { SearchToolbar } from "./search-toolbar";
import { SearchSourceRail } from "./search-source-rail";
import { SearchResults } from "./search-results";
import { AppliedFilters } from "@/components/ui/applied-filters";

export function SearchPageView() {
  const search = useSearchCatalog();

  return (
    <Surface variant="base" className="w-full">
      <PageContainer hasMobileHeader>
        <DestinationHeader destination="search" />

        <CatalogControls label="Pencarian dan filter" className="p-3 sm:p-4">
          <PageToolbar>
            <SearchToolbar
              localQuery={search.localQuery}
              onQueryChange={search.setLocalQuery}
              onSearchSubmit={search.handleSearchSubmit}
              onQueryClear={() => search.setLocalQuery("")}
              filters={search.dynamicFilters}
              committedQuery={search.query}
              onResetRouteIntent={search.resetFilterRouteIntent}
              catalogFacets={search.facets}
              catalogSnapshotId={search.catalogSnapshotId}
              isCatalogFacetsLoading={search.isCatalogFacetsLoading}
              allowLegacyFilterFallback={search.allowLegacyFilterFallback}
            />
            <SearchSourceRail
              searchableSources={search.searchableSources}
              activeSelectedSources={search.activeSelectedSources}
              onToggleSource={search.toggleSource}
            />
          </PageToolbar>
        </CatalogControls>
        <div id="search-filter-panel" className="hidden lg:block" />
        <AppliedFilters items={search.appliedFilters} onReset={search.resetAppliedFilters} hasLanguageFilter={search.hasLanguageFilter} />
        {search.catalogState === "partial" && search.errorsToDisplay.length === 0 && (
          <p role="status" className="mb-3 text-xs text-text-muted">
            Sebagian metadata filter sumber gagal dimuat; hasil ditampilkan dari sumber yang tersedia.
          </p>
        )}

        {/* Results & Pagination */}
        <SearchResults
          activeSelectedSources={search.activeSelectedSources}
          explicitSearchSourceIds={search.explicitSearchSourceIds}
          searchableSources={search.searchableSources}
          errorsToDisplay={search.errorsToDisplay}
          isInitialLoading={search.isInitialLoading}
          allSourcesFailed={search.allSourcesFailed}
          searchMangas={search.searchMangas}
          metadataOnly={search.metadataOnly}
          query={search.query}
          hasActiveFilters={search.hasActiveFilters}
          filterPartial={search.filterPartial}
          page={search.page}
          setPage={search.setPage}
          hasNextPage={search.hasNextPage}
          queryClient={search.queryClient}
          hasSearchIntent={search.hasSearchIntent}
        />
      </PageContainer>
    </Surface>
  );
}
