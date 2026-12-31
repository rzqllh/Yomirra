"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { UnifiedFilterDrawer } from "@/components/shared/unified-filter-drawer";
import type { CatalogFacets } from "@/shared/catalog/catalog-query-engine";

export interface LibraryFilterDrawerProps {
  children?: React.ReactNode;
  activeSourceId: string;
  onResetRouteIntent?: () => void;
  catalogFacets?: CatalogFacets | null;
  catalogSnapshotId?: string | null;
  isCatalogFacetsLoading?: boolean;
  allowLegacyFilterFallback?: boolean;
}

export function LibraryFilterDrawer({
  children,
  activeSourceId,
  onResetRouteIntent,
  catalogFacets,
  catalogSnapshotId,
  isCatalogFacetsLoading,
  allowLegacyFilterFallback,
}: LibraryFilterDrawerProps) {
  const discover = useSearchParams()?.get("discover");
  return (
    <UnifiedFilterDrawer
      initialSection={discover === "genre" ? "Genre" : discover === "status" ? "Status Rilis" : undefined}
      context="library"
      activeSourceId={activeSourceId}
      onResetRouteIntent={onResetRouteIntent}
      trigger={children}
      catalogFacets={catalogFacets}
      catalogSnapshotId={catalogSnapshotId}
      isCatalogFacetsLoading={isCatalogFacetsLoading}
      allowLegacyFilterFallback={allowLegacyFilterFallback}
    />
  );
}
