"use client";

import * as React from "react";
import { cn } from "@/shared/utils/cn";

export interface MangaGridProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
  viewMode?: "grid" | "compact";
}

export const MANGA_GRID_CLASS =
  "manga-flow-grid grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-6 md:grid-cols-4 md:gap-x-5 md:gap-y-7 xl:grid-cols-5 xl:gap-y-8";

export const MANGA_COMPACT_GRID_CLASS =
  "grid grid-cols-1 gap-4 lg:grid-cols-2";

export function useMangaGridFlow(ref: React.RefObject<HTMLElement | null>, enabled: boolean) {
  React.useLayoutEffect(() => {
    const grid = ref.current;
    if (!enabled || !grid || typeof ResizeObserver === "undefined") return;
    const media = window.matchMedia("(max-width: 639px)");
    const observed = new Set<HTMLElement>();
    let frame = 0;
    const layout = () => {
      const children = Array.from(grid.children).filter((node): node is HTMLElement => node instanceof HTMLElement);
      for (const child of observed) {
        if (!children.includes(child)) {
          observer.unobserve(child);
          child.style.removeProperty("--manga-row-span");
          observed.delete(child);
        }
      }
      if (!media.matches) {
        grid.removeAttribute("data-manga-flow");
        return;
      }
      for (const child of children) {
        if (!observed.has(child)) {
          observed.add(child);
          observer.observe(child);
        }
        const style = getComputedStyle(child);
        const margins = (parseFloat(style.marginBlockStart) || 0) + (parseFloat(style.marginBlockEnd) || 0);
        const span = String(Math.max(1, Math.ceil((child.offsetHeight + margins + 20) / 4)));
        if (child.style.getPropertyValue("--manga-row-span") !== span) {
          child.style.setProperty("--manga-row-span", span);
        }
      }
      grid.setAttribute("data-manga-flow", "");
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    };
    const observer = new ResizeObserver(schedule);
    const mutations = new MutationObserver(schedule);
    mutations.observe(grid, { childList: true });
    media.addEventListener("change", schedule);
    layout();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      media.removeEventListener("change", schedule);
      grid.removeAttribute("data-manga-flow");
      for (const child of observed) child.style.removeProperty("--manga-row-span");
    };
  }, [ref, enabled]);
}

export const MangaGrid = React.forwardRef<HTMLDivElement, MangaGridProps>(
  ({ children, className, viewMode = "grid", ...props }, ref) => {
    const gridRef = React.useRef<HTMLDivElement>(null);
    React.useImperativeHandle(ref, () => gridRef.current!, []);
    useMangaGridFlow(gridRef, viewMode === "grid");
    const baseClass = viewMode === "compact" ? MANGA_COMPACT_GRID_CLASS : MANGA_GRID_CLASS;

    return (
      <div
        ref={gridRef}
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
