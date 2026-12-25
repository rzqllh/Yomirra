"use client";

import * as React from "react";
import { motion, useScroll, useTransform, useReducedMotion } from "motion/react";
import { cn } from "@/shared/utils/cn";

export interface MangaDetailLayoutProps {
  // Hero background / scrim
  backdrop?: React.ReactNode;
  header: React.ReactNode;

  // Mobile hero elements
  mobileTitle: React.ReactNode;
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
  mobileTitle,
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
  const tabsRef = React.useRef<HTMLDivElement>(null);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const tabs = tabsRef.current;
    const body = bodyRef.current;
    if (!tabs || !body) return;
    const measure = () => body.style.setProperty("--detail-tabs-height", `${tabs.offsetHeight}px`);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(tabs);
    return () => observer.disconnect();
  }, []);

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
        <div className="relative z-10 mx-auto w-full max-w-7xl px-4 pt-(--detail-content-top) pb-5 md:px-8 md:pt-4 md:pb-8">
          {/* Mobile Hero Flow */}
          <div className="flex flex-col gap-3 md:hidden">
            {mobileTitle}
            <div className="relative flex items-start gap-3.5">
              <div
                className={cn(
                  "ink-cover-box relative aspect-2/3 w-23 shrink-0 overflow-hidden rounded-md bg-surface-raised sm:w-36",
                  mobileCoverClassName
                )}
              >
                {mobileCover}
              </div>

              <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                {mobileMeta}
              </div>
            </div>

            {/* Primary CTA */}
            {mainAction}

            <div role="group" aria-label="Aksi komik" className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
              {actions}
            </div>
          </div>

          {/* Desktop Hero Flow */}
          <div className="hidden items-start gap-8 md:flex lg:gap-10">
            <div
              className={cn(
                "ink-cover-box relative z-20 aspect-2/3 w-40 shrink-0 overflow-hidden rounded-xl bg-surface-raised lg:w-48",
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
      <div ref={tabsRef} className="sticky top-(--secondary-sticky-top) z-20 border-b border-ink-hairline bg-surface-base/95 px-4 py-2 backdrop-blur-md md:hidden">
        <div role="tablist" aria-label="Navigasi detail komik" className="ink-tray grid grid-cols-2 p-1 gap-1">
          <button
            type="button"
            role="tab"
            id="detail-tab-chapters"
            aria-selected={activeMobileTab === "chapters"}
            aria-controls="detail-panel-chapters"
            onClick={() => onMobileTabChange?.("chapters")}
            className={cn(
              "min-h-11 py-2 text-xs font-extrabold ink-tray-item transition-all text-center select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-accent",
              activeMobileTab === "chapters"
                ? "bg-accent-fill text-accent-on-fill border border-ink-primary"
                : "text-text-secondary hover:text-text-primary"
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
              "min-h-11 py-2 text-xs font-extrabold ink-tray-item transition-all text-center select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-accent",
              activeMobileTab === "info"
                ? "bg-accent-fill text-accent-on-fill border border-ink-primary"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            Sinopsis &amp; Info
          </button>
        </div>
      </div>

      {/* Body Content */}
      <div ref={bodyRef} className="detail-body relative z-10 w-full bg-surface-base">
        <div className="mx-auto w-full max-w-7xl space-y-8 px-4 pt-4 pb-(--page-bottom-safe) md:px-8 md:pb-8">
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
                <div className="koma-panel p-4 sm:p-5">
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
              "koma-panel flex w-full min-w-0 flex-col px-3 pb-4 pt-1 sm:px-5",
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
