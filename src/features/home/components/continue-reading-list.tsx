"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  Play,
} from "@phosphor-icons/react";
import type { ContinueReadingWorkCard } from "@/shared/lib/work-resolution";
import { cn } from "@/shared/utils/cn";

export interface ContinueReadingListProps {
  items: ContinueReadingWorkCard[];
  variant?: string; // Kept for backward compatibility
  className?: string;
}

import { HistoryCard } from "@/components/komik/card/history-card";

/**
 * Editorial Continue Reading shelf with compact cards, clamped progress,
 * and a functional context menu for history management.
 */
export function ContinueReadingList({
  items,
  className,
}: ContinueReadingListProps) {
  if (!items || items.length === 0) {
    // Zero-history users seamlessly enter Discovery without layout-pushing empty cards
    return null;
  }

  return (
    <section aria-labelledby="continue-reading-title" className={cn("w-full flex flex-col gap-3.5", className)}>
      {/* Editorial Header */}
      <div className="flex items-center justify-between gap-3">
        <h2 id="continue-reading-title" className="flex items-center gap-2.5 font-display text-lg font-extrabold tracking-tight text-text-primary sm:text-xl">
          <span aria-hidden="true" className="ink-callout grid size-8 shrink-0 place-items-center rounded-sm">
            <Play size={15} weight="fill" />
          </span>
          Lanjut Baca
        </h2>
        <Link
          href="/bookmark"
          className="group inline-flex min-h-11 shrink-0 items-center gap-1.5 text-xs font-bold text-accent hover:underline"
        >
          <span>{items.length > 6 ? "Lihat semua" : items.length + " judul"}</span>
          <span className="sr-only sm:not-sr-only">di Library</span>
          <ArrowRight size={12} weight="regular" className="transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>

      {/* Responsive Shelf: Snap Rail on Mobile, 2 Cols on Tablet, 3 Cols on Desktop */}
      <div className="flex w-full snap-x snap-mandatory gap-3 overflow-x-auto py-1 scrollbar-thin sm:grid sm:snap-none sm:grid-cols-2 sm:gap-4 sm:overflow-visible lg:grid-cols-3">
        {items.slice(0, 6).map((item) => (
          <HistoryCard
            key={`${item.sourceId}-${item.mangaId}-${item.chapterId}`}
            item={item}
            sourceBindings={item.readingSources}
            clarifyProgress
            canonicalDetailHref={item.canonicalDetailHref}
            resumeHref={item.resumeHref}
            className="shrink-0 snap-start w-10/12 max-w-xs sm:w-auto sm:max-w-none"
          />
        ))}
      </div>
    </section>
  );
}
