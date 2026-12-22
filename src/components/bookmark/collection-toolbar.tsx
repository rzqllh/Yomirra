"use client";

import * as React from "react";
import { SearchInput } from "@/components/ui/search-input";
import {
  libraryFilterOptions,
  librarySortOptions,
  type LibraryFilter,
  type LibrarySort,
} from "@/shared/lib/library/sorting";
import type { SmartCollection, SmartCollectionId } from "@/shared/lib/smart-collections";
import { Button } from "@/components/ui/button";
import { FilterChip } from "@/components/ui/filter-chip";
import { FilterDrawerShell, FilterSection } from "@/components/ui/filter-drawer-shell";
import { DotsThreeVertical, CheckCircle, Funnel, Plus } from "@phosphor-icons/react";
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
  filters?: LibraryFilter[];
  onFiltersChange?: (v: LibraryFilter[]) => void;
  sourceFilter?: string | null;
  onSourceFilterChange?: (v: string | null) => void;
  availableSources?: { id: string; name: string }[];
  smartCollections?: SmartCollection[];
  selectedSmartCollectionId?: SmartCollectionId | null;
  onSelectSmartCollectionId?: (id: SmartCollectionId | null) => void;
  isSelectionMode: boolean;
  onToggleSelectionMode: () => void;
  totalCount: number;
  onCreateCollectionClick?: () => void;
}

interface Draft {
  sort: LibrarySort;
  filters: LibraryFilter[];
  smart: SmartCollectionId | null;
  source: string | null;
}

const DEFAULT_SORT: LibrarySort = "updatedAt";

export function CollectionToolbar({
  searchQuery,
  onSearchChange,
  onSearchClear,
  sortBy,
  onSortChange,
  filters = [],
  onFiltersChange,
  sourceFilter = null,
  onSourceFilterChange,
  availableSources = [],
  smartCollections = [],
  selectedSmartCollectionId = null,
  onSelectSmartCollectionId,
  isSelectionMode,
  onToggleSelectionMode,
  totalCount,
  onCreateCollectionClick,
}: CollectionToolbarProps) {
  const applied = React.useMemo<Draft>(
    () => ({ sort: sortBy, filters, smart: selectedSmartCollectionId, source: sourceFilter }),
    [sortBy, filters, selectedSmartCollectionId, sourceFilter],
  );
  const [draft, setDraft] = React.useState<Draft>(applied);
  const activeCount = filters.length + Number(selectedSmartCollectionId !== null) + Number(sourceFilter !== null);

  const commit = (next: Draft) => {
    if (next.sort !== sortBy) onSortChange(next.sort);
    if (next.filters.join() !== filters.join()) onFiltersChange?.(next.filters);
    if (next.smart !== selectedSmartCollectionId) onSelectSmartCollectionId?.(next.smart);
    if (next.source !== sourceFilter) onSourceFilterChange?.(next.source);
  };

  const resetDraft: Draft = { sort: DEFAULT_SORT, filters: [], smart: null, source: null };
  const toggleFilter = (value: LibraryFilter) => setDraft((current) => ({
    ...current,
    filters: current.filters.includes(value)
      ? current.filters.filter((entry) => entry !== value)
      : libraryFilterOptions.map((entry) => entry.value).filter((entry) => entry === value || current.filters.includes(entry)),
  }));

  const chip = (selected: boolean, label: React.ReactNode, onClick: () => void, ariaLabel?: string) => (
    <FilterChip
      label={label}
      aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
      selected={selected}
      variant={selected ? "accent-solid" : "default"}
      onClick={onClick}
    />
  );

  return (
    <div className="flex items-center gap-2">
      <SearchInput
        value={searchQuery}
        onChange={onSearchChange}
        onClear={onSearchClear}
        placeholder="Cari di koleksi tersimpan…"
        variant="raised"
        containerClassName="min-w-0 flex-1 h-11"
      />

      <FilterDrawerShell
        title="Filter dan urutan"
        description="Atur urutan, status bacaan, dan sumber untuk koleksi tersimpan."
        activeCount={activeCount}
        applyLabel="Terapkan"
        onOpen={() => setDraft(applied)}
        onApply={() => commit(draft)}
        onReset={() => {
          setDraft(resetDraft);
          commit(resetDraft);
        }}
        trigger={
          <Button
            variant={activeCount > 0 ? "primary" : "outline"}
            size="icon"
            className="relative shrink-0"
            aria-label={`Filter dan urutan${activeCount > 0 ? `, ${activeCount} aktif` : ""}`}
          >
            <Funnel size={20} weight={activeCount > 0 ? "fill" : "regular"} />
            {activeCount > 0 && (
              <span className="ink-caption ink-caption-sm ink-caption-accent absolute -right-1.5 -top-1.5">
                {activeCount}
              </span>
            )}
          </Button>
        }
      >
        <FilterSection title="Urutkan">
          {librarySortOptions.map((option) => (
            <React.Fragment key={option.value}>
              {chip(draft.sort === option.value, option.label, () => setDraft((c) => ({ ...c, sort: option.value })))}
            </React.Fragment>
          ))}
        </FilterSection>

        <FilterSection title="Tampilkan">
          {libraryFilterOptions.map((option) => (
            <React.Fragment key={option.value}>
              {chip(draft.filters.includes(option.value), option.label, () => toggleFilter(option.value))}
            </React.Fragment>
          ))}
        </FilterSection>

        {smartCollections.length > 0 && (
          <FilterSection title="Dari aktivitas bacamu">
            {chip(draft.smart === null, "Semua", () => setDraft((c) => ({ ...c, smart: null })))}
            {smartCollections.map((collection) => (
              <React.Fragment key={collection.id}>
                {chip(
                  draft.smart === collection.id,
                  `${collection.label} ${collection.items.length}`,
                  () => setDraft((c) => ({ ...c, smart: c.smart === collection.id ? null : collection.id })),
                  `${collection.label}, ${collection.items.length} judul`,
                )}
              </React.Fragment>
            ))}
          </FilterSection>
        )}

        {availableSources.length > 1 && onSourceFilterChange && (
          <FilterSection title="Sumber">
            {chip(draft.source === null, "Semua sumber", () => setDraft((c) => ({ ...c, source: null })))}
            {availableSources.map((source) => (
              <React.Fragment key={source.id}>
                {chip(draft.source === source.id, source.name, () => setDraft((c) => ({ ...c, source: source.id })))}
              </React.Fragment>
            ))}
          </FilterSection>
        )}
      </FilterDrawerShell>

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
  );
}
