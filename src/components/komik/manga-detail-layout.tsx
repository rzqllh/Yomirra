"use client";

import * as React from "react";
import { motion, useScroll, useTransform, useReducedMotion } from "motion/react";
import { cn } from "@/shared/utils/cn";

export interface MangaDetailLayoutProps {
  // Hero background / scrim
  backdrop?: React.ReactNode;
  header: React.ReactNode;

  // Mobile hero elements
  mobileCover: React.ReactNode;
  mobileCoverClassName?: string;
  mobileMeta: React.ReactNode;

  // Desktop hero elements
  desktopCover: React.ReactNode;
  desktopCoverClassName?: string;
  desktopMeta: React.ReactNode;

  // Shared action slots
  mainAction: React.ReactNode;
  actions: React.ReactNode;

  // Mobile tab state
  activeMobileTab?: "chapters" | "info";
  onMobileTabChange?: (tab: "chapters" | "info") => void;
  chapterCount?: number;

  // Body content
  synopsis: React.ReactNode;
  chapters: React.ReactNode;
  recommendations?: React.ReactNode;

  className?: string;
}

export function MangaDetailLayout({
  backdrop,
  header,
  mobileCover,
  mobileCoverClassName,
  mobileMeta,
  desktopCover,
  desktopCoverClassName,
  desktopMeta,
  mainAction,
  actions,
  activeMobileTab = "chapters",
  onMobileTabChange,
  chapterCount,
  synopsis,
  chapters,
  recommendations,
  className,
}: MangaDetailLayoutProps) {
  const { scrollY } = useScroll();
  const shouldReduceMotion = useReducedMotion();
  // Parallax translation: as page scrolls down 0->500px, background glides smoothly down 0->150px
  const rawY = useTransform(scrollY, [-200, 0, 500], [-120, 0, 150], { clamp: true });
  const backdropY = shouldReduceMotion ? 0 : rawY;

  return (
    <div className={cn("flex-1 flex flex-col w-full relative text-text-primary bg-surface-base", className)}>
      <section className="relative w-full overflow-hidden select-none">
        {/* Backdrop Scrim */}
        <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden bg-surface-base">
          {/* Parallax layer with vertical overflow so translation never exposes empty gaps */}
          <motion.div
            style={{ y: backdropY }}
            className="absolute inset-x-0 -top-12 -bottom-24 will-change-transform"
          >
            {backdrop}
          </motion.div>

          {/* Top vignette — keeps header/back button readable without killing the cover */}
          <div className="absolute inset-0 bg-gradient-to-b from-surface-base/85 via-surface-base/40 to-transparent pointer-events-none" />

          {/* Bottom ramp blending seamlessly into page content */}
          <div className="absolute inset-0 bg-gradient-to-t from-surface-base via-surface-base/80 to-transparent" />
        </div>

        <div className="relative mx-auto w-full max-w-7xl md:px-8 md:pt-6">
          {header}
        </div>

        {/* Hero Content Container */}
        <div className="w-full max-w-7xl mx-auto px-4 md:px-8 pt-[calc(var(--safe-top,0px)+72px)] md:pt-4 pb-5 md:pb-8 relative z-10">
          {/* Mobile Hero Flow */}
          <div className="flex flex-col gap-4 md:hidden">
            <div className="flex gap-3.5 relative items-end min-[360px]:gap-5">
              <div
                className={cn(
                  "relative shrink-0 w-32 min-[360px]:w-36 sm:w-44 aspect-[2/3] rounded-2xl overflow-hidden shadow-xl border border-border-default/80 bg-surface-raised z-20",
                  mobileCoverClassName
                )}
              >
                {mobileCover}
              </div>

              <div className="flex min-w-0 flex-1 flex-col pb-1">
                {mobileMeta}
              </div>
            </div>

            {/* Primary CTA */}
            {mainAction}

            <div role="group" aria-label="Aksi komik" className="grid w-full grid-cols-2 sm:grid-cols-4 gap-2 [&>button]:min-w-0">
              {actions}
            </div>
          </div>

          {/* Desktop Hero Flow */}
          <div className="hidden items-start gap-8 md:flex lg:gap-10">
            <div
              className={cn(
                "relative w-40 lg:w-48 shrink-0 aspect-2/3 rounded-xl overflow-hidden shadow-lg border border-border-default/80 bg-surface-raised z-20",
                desktopCoverClassName
              )}
            >
              {desktopCover}
            </div>

            <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
              {desktopMeta}

              <div className="flex w-full flex-wrap items-center gap-2">
                {mainAction}
                <div role="group" aria-label="Aksi komik" className="flex flex-wrap gap-2">
                  {actions}
                </div>
              </div>

              {synopsis && (
                <div className="w-full max-w-prose border-t border-border-default/70 pt-3 text-sm">
                  {synopsis}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Mobile Tab Selector: Chapters vs Synopsis/Info */}
      <div className="md:hidden sticky top-[var(--app-header-stack-height)] z-20 px-4 py-2 bg-surface-base/95 backdrop-blur-md border-b border-border-subtle/80">
        <div role="tablist" aria-label="Navigasi detail komik" className="grid grid-cols-2 p-1 bg-surface-muted rounded-xl gap-1">
          <button
            type="button"
            role="tab"
            id="detail-tab-chapters"
            aria-selected={activeMobileTab === "chapters"}
            aria-controls="detail-panel-chapters"
            onClick={() => onMobileTabChange?.("chapters")}
            className={cn(
              "min-h-11 py-2 text-xs font-bold rounded-lg transition-all text-center select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-accent",
              activeMobileTab === "chapters"
                ? "bg-surface-raised text-text-primary shadow-xs"
                : "text-text-muted hover:text-text-primary"
            )}
          >
            Daftar Chapter {chapterCount !== undefined && `(${chapterCount})`}
          </button>
          <button
            type="button"
            role="tab"
            id="detail-tab-info"
            aria-selected={activeMobileTab === "info"}
            aria-controls="detail-panel-info"
            onClick={() => onMobileTabChange?.("info")}
            className={cn(
              "min-h-11 py-2 text-xs font-bold rounded-lg transition-all text-center select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-accent",
              activeMobileTab === "info"
                ? "bg-surface-raised text-text-primary shadow-xs"
                : "text-text-muted hover:text-text-primary"
            )}
          >
            Sinopsis &amp; Info
          </button>
        </div>
      </div>

      {/* Body Content */}
      <div className="w-full relative z-10 bg-surface-base">
        <div className="w-full max-w-7xl mx-auto px-4 pt-4 pb-[var(--page-bottom-safe)] md:px-8 md:pb-8 space-y-8">
          {/* Mobile view: Info tab displays synopsis */}
          <div
            id="detail-panel-info"
            role="tabpanel"
            aria-labelledby="detail-tab-info"
            hidden={activeMobileTab !== "info"}
            className="md:hidden"
          >
            {activeMobileTab === "info" && (
              <div className="flex flex-col gap-6">
                <div className="rounded-xl border border-border-default/80 bg-surface-raised p-4 sm:p-5 shadow-xs">
                  {synopsis}
                </div>
              </div>
            )}
          </div>

          {/* Chapters List (Visible when mobile tab is chapters, always visible full-width on desktop) */}
          <div
            id="detail-panel-chapters"
            aria-labelledby="detail-tab-chapters"
            className={cn(
              "w-full flex min-w-0 flex-col rounded-xl border border-border-default/80 bg-surface-raised px-3 pb-3 sm:px-5",
              activeMobileTab !== "chapters" && "hidden md:flex"
            )}
          >
            {chapters}
          </div>

          {/* Full-Width Recommendations: generous horizontal breathing room, zero clipping */}
          {recommendations && (
            <div className="w-full pt-4 border-t border-border-subtle/60">
              {recommendations}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
