"use client";

import { useSettingsStore } from "@/shared/store/settings-store";
import { MangaCardSkeleton } from "./manga-card-skeleton";
import { MANGA_GRID_CLASS, MANGA_COMPACT_GRID_CLASS } from "@/components/komik/manga-grid";
import { cn } from "@/shared/utils/cn";

export interface MangaGridSkeletonProps {
  count?: number;
  className?: string;
  viewMode?: "grid" | "compact";
}

export function MangaGridSkeleton({
  count = 12,
  className,
  viewMode,
}: MangaGridSkeletonProps) {
  const storedView = useSettingsStore((state) => state.listingViewMode);
  const list = (viewMode ?? storedView) === "compact";
  const gridClass = list ? MANGA_COMPACT_GRID_CLASS : MANGA_GRID_CLASS;
  const variant = list ? "list" : "grid";

  return (
    <div className={cn(gridClass, className)}>
      {Array.from({ length: count }).map((_, i) => (
        <MangaCardSkeleton key={i} variant={variant} />
      ))}
    </div>
  );
}
