"use client";

import * as React from "react";
import { Funnel } from "@phosphor-icons/react";
import { SearchInput } from "@/components/ui/search-input";
import { Button } from "@/components/ui/button";
import { cn } from "@/shared/utils/cn";
import { LibraryFilterDrawer } from "./library-filter-drawer";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import { CustomSelect } from "@/components/ui/custom-select";
import type { CatalogFacets } from "@/shared/catalog/catalog-query-engine";
import { DotsThreeVertical, CheckCircle } from "@phosphor-icons/react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

import { motion, useReducedMotion } from "motion/react";

export interface LibraryToolbarProps {
  searchInput: string;
  onSearchInputChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onSearchClear: () => void;
  activeSourceId: string;
  sourceOptions?: { value: string; label: string }[];
  onSourceChange?: (value: string) => void;
  activeFilterCount: number;
  onResetRouteIntent?: () => void;
  isSelectionMode?: boolean;
  onToggleSelectionMode?: () => void;
  catalogFacets?: CatalogFacets | null;
  catalogSnapshotId?: string | null;
  isCatalogFacetsLoading?: boolean;
  allowLegacyFilterFallback?: boolean;
}

export function LibraryToolbar({
  searchInput,
  onSearchInputChange,
  onSearchSubmit,
  onSearchClear,
  activeSourceId,
  sourceOptions = [],
  onSourceChange,
  activeFilterCount,
  onResetRouteIntent,
  isSelectionMode,
  onToggleSelectionMode,
  catalogFacets,
  catalogSnapshotId,
  isCatalogFacetsLoading,
  allowLegacyFilterFallback,
}: LibraryToolbarProps) {
  const reducedMotion = useReducedMotion();

  return (
    <div className="flex flex-wrap items-center gap-2 mt-4 md:mt-0">
      <SearchInput
        value={searchInput}
        onChange={onSearchInputChange}
        onSubmitAction={onSearchSubmit}
        onClear={onSearchClear}
        placeholder="Cari di Jelajah…"
        containerClassName="basis-full min-w-0 min-h-11 rounded-sm sm:basis-auto sm:flex-1"
      />

      {onSourceChange && <div className="min-w-0 flex-1 sm:flex-none sm:max-w-56">
        <CustomSelect label="Sumber Jelajah" value={activeSourceId} onChange={onSourceChange}
          className="w-full" options={sourceOptions.some((item) => item.value === activeSourceId) ? sourceOptions : [{ value: activeSourceId, label: "Sumber belum tersedia" }, ...sourceOptions]} />
      </div>}
      <ViewModeToggle className="min-h-11" />

      <LibraryFilterDrawer
        activeSourceId={activeSourceId}
        onResetRouteIntent={onResetRouteIntent}
        catalogFacets={catalogFacets}
        catalogSnapshotId={catalogSnapshotId}
        isCatalogFacetsLoading={isCatalogFacetsLoading}
        allowLegacyFilterFallback={allowLegacyFilterFallback}
      >
        <Button
          variant={activeFilterCount > 0 ? "accent" : "outline"}
          className={cn(
            "relative shrink-0 min-h-11 px-3 rounded-sm gap-1.5",
            activeFilterCount > 0 && "bg-accent text-accent-on border-accent/40 shadow-xs"
          )}
          aria-label={`Filter ${activeFilterCount > 0 ? `(${activeFilterCount} aktif)` : ""}`}
        >
          <Funnel size={17} weight={activeFilterCount > 0 ? "fill" : "regular"} />
          <span className="hidden xs:inline sm:inline">Filter</span>
          {activeFilterCount > 0 && (
            <motion.span
              key={activeFilterCount}
              initial={reducedMotion ? false : { scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-accent-on text-accent px-1 text-2xs font-black shadow-xs"
            >
              {activeFilterCount}
            </motion.span>
          )}
        </Button>
      </LibraryFilterDrawer>

      {onToggleSelectionMode && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant={isSelectionMode ? "accent" : "outline"}
              className="shrink-0 min-h-11 px-2.5 rounded-sm border-dashed"
              aria-label="Opsi lainnya"
            >
              <DotsThreeVertical size={20} weight="regular" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={onToggleSelectionMode} className="flex items-center gap-2">
              <CheckCircle size={16} weight={isSelectionMode ? "fill" : "regular"} />
              <span>{isSelectionMode ? "Selesai memilih" : "Pilih beberapa"}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
