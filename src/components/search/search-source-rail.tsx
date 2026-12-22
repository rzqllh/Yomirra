"use client";

import * as React from "react";
import { CheckCircle } from "@phosphor-icons/react";
import { FilterChip } from "@/components/ui/filter-chip";
import { ChipRail } from "@/components/ui/chip-rail";
import type { SourceMetadata } from "@/shared/sources/source-types";

export interface SearchSourceRailProps {
  searchableSources: SourceMetadata[];
  activeSelectedSources: string[];
  onToggleSource: (id: string) => void;
}

export function SearchSourceRail({
  searchableSources,
  activeSelectedSources,
  onToggleSource,
}: SearchSourceRailProps) {
  if (searchableSources.length === 0) return null;
  const selected = new Set(activeSelectedSources);
  const orderedSources = [...searchableSources].sort((a, b) =>
    Number(selected.has(b.id)) - Number(selected.has(a.id))
  );

  return (
    <div id="sumber-pencarian" className="min-w-0 space-y-2 border-t border-border-default pt-3">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-text-secondary">
        <span className="font-semibold text-text-primary">Sumber pencarian</span>
        <span>
          {activeSelectedSources.length === searchableSources.length
            ? "Semua sumber"
            : activeSelectedSources.length === 0 ? "Pilih sumber" : `${activeSelectedSources.length} dipilih`}
        </span>
      </div>
      <ChipRail bleed={false} className="snap-x px-0.5 pt-1 pb-2 md:flex-wrap md:overflow-visible md:touch-auto md:snap-none"
        onClick={event => {
          if (event.detail && event.target !== event.currentTarget) event.currentTarget.scrollLeft = 0;
        }}>
        {orderedSources.map((source) => {
          const isSelected = selected.has(source.id);
          const isOffline = source.status === "unavailable" || source.status === "in-fix";
          return (
            <FilterChip
              key={source.id}
              type="button"
              aria-label={`${source.name}${isOffline ? ", sedang bermasalah" : ""}`}
              onClick={() => onToggleSource(source.id)}
              selected={isSelected}
              variant={isSelected ? "accent-subtle" : "default"}
              className="min-h-11 snap-start px-3 text-xs"
              label={
                <>
                  {isSelected && <CheckCircle weight="fill" size={18} aria-hidden="true" />}
                  <span>{source.name}</span>
                  {isOffline && <span className="rounded-md bg-status-warning-bg px-2 py-1 text-xs font-semibold text-status-warning-fg">Gangguan</span>}
                </>
              }
            />
          );
        })}
      </ChipRail>
    </div>
  );
}
