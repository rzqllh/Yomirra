"use client";

import * as React from "react";
import { SearchTagInput } from "@/features/search/components/search-tag-input";
import type { MergedFilterList } from "@/shared/utils/filter-helpers";
import { SearchFilterDrawer } from "@/features/search/components/search-filter-drawer";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import type { CatalogFacets } from "@/shared/catalog/catalog-query-engine";

export interface SearchToolbarProps {
  localQuery: string;
  onQueryChange: (value: string) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onQueryClear: () => void;
  filters: MergedFilterList;
  committedQuery: string;
  onResetRouteIntent?: () => void;
  catalogFacets?: CatalogFacets | null;
  catalogSnapshotId?: string | null;
  isCatalogFacetsLoading?: boolean;
  allowLegacyFilterFallback?: boolean;
}

export function SearchToolbar({
  localQuery,
  onQueryChange,
  onSearchSubmit,
  onQueryClear,
  filters,
  committedQuery,
  onResetRouteIntent,
  catalogFacets,
  catalogSnapshotId,
  isCatalogFacetsLoading,
  allowLegacyFilterFallback,
}: SearchToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="basis-full min-w-0 sm:basis-auto sm:flex-1">
        <SearchTagInput
          value={localQuery}
          onChange={onQueryChange}
          onSubmit={onSearchSubmit}
          onClear={onQueryClear}
          filters={filters}
        />
      </div>
      <ViewModeToggle className="min-h-11" />
      <SearchFilterDrawer
        committedQuery={committedQuery}
        onResetRouteIntent={onResetRouteIntent}
        catalogFacets={catalogFacets}
        catalogSnapshotId={catalogSnapshotId}
        isCatalogFacetsLoading={isCatalogFacetsLoading}
        allowLegacyFilterFallback={allowLegacyFilterFallback}
      />
    </div>
  );
}
