"use client";

import * as React from "react";
import { cn } from "@/shared/utils/cn";

export interface MangaGridProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
  viewMode?: "grid" | "compact";
}

export const MANGA_GRID_CLASS =
  "grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-6 md:grid-cols-4 md:gap-x-5 md:gap-y-7 xl:grid-cols-5 xl:gap-y-8";

export const MANGA_COMPACT_GRID_CLASS =
  "grid grid-cols-1 gap-4 lg:grid-cols-2";

export const MangaGrid = React.forwardRef<HTMLDivElement, MangaGridProps>(
  ({ children, className, viewMode = "grid", ...props }, ref) => {
    const baseClass = viewMode === "compact" ? MANGA_COMPACT_GRID_CLASS : MANGA_GRID_CLASS;

    return (
      <div
        ref={ref}
        data-listing-motion-scope
        className={cn(baseClass, className)}
        {...props}
      >
        {children}
      </div>
    );
  }
);
MangaGrid.displayName = "MangaGrid";
