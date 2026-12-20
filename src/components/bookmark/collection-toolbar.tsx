"use client";

import * as React from "react";
import { SearchInput } from "@/components/ui/search-input";
import { librarySortOptions, librarySort, type LibrarySort } from "@/shared/lib/library/sorting";
import { CustomSelect } from "@/components/ui/custom-select";
import { Button } from "@/components/ui/button";
import { DotsThreeVertical, CheckCircle, Plus } from "@phosphor-icons/react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

export interface CollectionToolbarProps {
  searchQuery: string;
  onSearchChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSearchClear: () => void;
  sortBy: LibrarySort;
  onSortChange: (v: LibrarySort) => void;
  sourceFilter?: string | null;
  onSourceFilterChange?: (v: string | null) => void;
  availableSources?: { id: string; name: string }[];
  isSelectionMode: boolean;
  onToggleSelectionMode: () => void;
  totalCount: number;
  onCreateCollectionClick?: () => void;
}

export function CollectionToolbar({
  searchQuery,
  onSearchChange,
  onSearchClear,
  sortBy,
  onSortChange,
  sourceFilter = null,
  onSourceFilterChange,
  availableSources = [],
  isSelectionMode,
  onToggleSelectionMode,
  totalCount,
  onCreateCollectionClick,
}: CollectionToolbarProps) {
  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
      <SearchInput
        value={searchQuery}
        onChange={onSearchChange}
        onClear={onSearchClear}
        placeholder="Cari di koleksi tersimpan…"
        variant="raised"
        containerClassName="w-full sm:flex-1 min-w-0 h-11"
      />

      <div className="flex items-center gap-2 w-full sm:w-auto">
        {availableSources.length > 1 && onSourceFilterChange && (
          <CustomSelect
            value={sourceFilter ?? "ALL"}
            onChange={(v) => onSourceFilterChange(v === "ALL" ? null : v)}
            options={[
              { value: "ALL", label: "Semua Sumber" },
              ...availableSources.map((s) => ({ value: s.id, label: s.name })),
            ]}
            align="left"
            className="flex-1 sm:w-44 min-w-0"
          />
        )}

        <CustomSelect
          value={sortBy}
          label="Urutkan koleksi"
          onChange={(v) => onSortChange(librarySort(v))}
          options={[...librarySortOptions]}
          align="right"
          className="flex-1 sm:w-48 min-w-0"
        />

        {totalCount > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={isSelectionMode ? "primary" : "outline"}
                size="icon"
                className="shrink-0"
                aria-label="Opsi lainnya"
                data-folder-trigger
              >
                <DotsThreeVertical size={20} weight="regular" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {onCreateCollectionClick && (
                <DropdownMenuItem onClick={onCreateCollectionClick} className="flex items-center gap-2">
                  <Plus size={16} weight="regular" />
                  <span>Buat koleksi</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onToggleSelectionMode} className="flex items-center gap-2">
                <CheckCircle size={16} weight={isSelectionMode ? "fill" : "regular"} />
                <span>{isSelectionMode ? "Batal memilih" : "Pilih beberapa"}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

    </div>
  );
}
