"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Detective, MagnifyingGlass, Sparkle } from "@phosphor-icons/react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DestinationHeader } from "@/components/chrome/header";
import { PageContainer, PageToolbar } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { useSearchCatalog } from "@/features/search/hooks/use-search-catalog";
import { SearchToolbar } from "./search-toolbar";
import { SearchSourceRail } from "./search-source-rail";
import { SearchResults } from "./search-results";
import { AppliedFilters } from "@/components/ui/applied-filters";
import { VibeSearch } from "./vibe-search";
import { AliasRescue } from "./alias-rescue";
import { PlotDetective } from "./plot-detective";

export function SearchPageView() {
  const router = useRouter();
  const params = useSearchParams();
  const [mode, setMode] = React.useState<"title" | "vibe" | "plot">("title");
  const [fallback, setFallback] = React.useState("");
  const query = params?.get("q") ?? "";

  return (
    <Surface variant="base" className="w-full">
      <PageContainer hasMobileHeader>
        <DestinationHeader destination="search" />
        <SegmentedControl
          ariaLabel="Mode pencarian"
          value={mode}
          onChange={(next) => {
            setMode(next as "title" | "vibe" | "plot");
            if (next === "vibe") setFallback("");
          }}
          variant="quick-rail"
          size="sm"
          scrollable
          className="mb-3"
          options={[
            { value: "title", label: "Judul", icon: <MagnifyingGlass size={15} aria-hidden="true" /> },
            { value: "vibe", label: "Vibe", icon: <Sparkle size={15} aria-hidden="true" /> },
            { value: "plot", label: "Lupa Judul", icon: <Detective size={15} aria-hidden="true" /> },
          ]}
        />
        {mode === "plot" ? (
          <PlotDetective onTitle={() => setMode("title")} />
        ) : mode === "vibe" ? (
          <VibeSearch initialQuery={query} onKeyword={(value, unavailable) => {
            const next = new URLSearchParams(params?.toString());
            next.set("q", value);
            next.delete("page");
            setFallback(unavailable ? value : "");
            router.push(`/search?${next}`);
            setMode("title");
          }} />
        ) : (
          <>
            {fallback && query === fallback && (
              <p role="status" className="mb-3 text-xs text-text-secondary">
                Pencarian vibe sedang tidak tersedia. Hasil ditampilkan berdasarkan kata kunci.
              </p>
            )}
            <TitleSearch suppressAutomatic={Boolean(fallback) && query === fallback} />
          </>
        )}
      </PageContainer>
    </Surface>
  );
}

function TitleSearch({ suppressAutomatic }: { suppressAutomatic: boolean }) {
  const search = useSearchCatalog();
  const title = search.query.trim();
  const eligible = Boolean(title) && title.length <= 200 && search.localQuery.trim() === title &&
    search.page === 1 && search.hasSearchIntent && !search.hasActiveFilters &&
    !search.isInitialLoading && !search.allSourcesFailed;
  const empty = !search.searchMangas.length && !search.metadataOnly.length && !search.hasNextPage;
  const automatic = eligible && !suppressAutomatic && empty && search.titleSearchSettled &&
    search.catalogState === "ready" && !search.errorsToDisplay.length;
  return (
    <>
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
            Sebagian metadata filter sumber gagal dimuat. Hasil berasal dari sumber yang tersedia.
          </p>
        )}

        {eligible && (
          <AliasRescue key={JSON.stringify([title, search.activeSelectedSources, automatic])}
            query={title} sourceIds={search.activeSelectedSources} automatic={automatic} />
        )}
        {!automatic && <SearchResults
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
        />}
    </>
  );
}
