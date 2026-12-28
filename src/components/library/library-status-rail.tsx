"use client";

import * as React from "react";
import { CustomSelect } from "@/components/ui/custom-select";
import { FilterChip } from "@/components/ui/filter-chip";
import { ChipRail } from "@/components/ui/chip-rail";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";

export interface LibraryStatusRailProps {
  sort: string;
  onTabChange: (newSort: string) => void;
  dynamicSorts: { id: string; name: string }[];
  formats?: readonly { id: string; label: string; count: number }[];
  selectedFormats: string[];
  onPageReset: () => void;
}

const FORMAT_OPTIONS = [
  { id: "", label: "Semua Format" },
  { id: "manhwa", label: "Manhwa" },
  { id: "manga", label: "Manga" },
  { id: "manhua", label: "Manhua" },
];

export function LibraryStatusRail({
  sort,
  onTabChange,
  dynamicSorts,
  formats,
  selectedFormats,
  onPageReset,
}: LibraryStatusRailProps) {
  const filterStore = useLibraryFilterStore();
  const options = formats?.length ? [FORMAT_OPTIONS[0], ...formats.map(format => ({
    id: format.id, label: `${format.label} (${format.count})`,
  }))] : FORMAT_OPTIONS;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex min-w-0 max-w-[48%] shrink-0 items-center">
        <CustomSelect
          value={sort}
          onChange={(v) => onTabChange(v)}
          options={dynamicSorts.map(s => ({ value: s.id, label: s.name }))}
          align="left"
          className="min-w-0 flex-1"
          label="Urutkan Jelajah"
          buttonClassName="min-h-11 px-3 text-sm bg-surface-overlay"
        />
        <div className="w-px h-6 bg-border-subtle shrink-0 mx-1" />
      </div>

      <ChipRail bleed={false} className="min-w-0 flex-1 p-1.5">
        {options.map(fmt => {
          const isSelected =
            fmt.id === ""
              ? selectedFormats.length === 0
              : selectedFormats.includes(fmt.id);

          return (
            <FilterChip
              key={fmt.id}
              onClick={() => {
                onPageReset();
                if (fmt.id === "") {
                  filterStore.setFilters({ selectedFormats: [] });
                } else {
                  filterStore.setFilters({ selectedFormats: isSelected ? selectedFormats.filter(id => id !== fmt.id) : [...selectedFormats, fmt.id] });
                }
              }}
              selected={isSelected}
              variant={isSelected ? "accent-solid" : "default"}
              label={fmt.label}
              className="shrink-0 min-h-11 px-3 text-sm"
            />
          );
        })}
      </ChipRail>
    </div>
  );
}
