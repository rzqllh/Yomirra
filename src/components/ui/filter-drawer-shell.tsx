"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Drawer } from "vaul";
import { Funnel } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/shared/utils/cn";
import { getVisualViewportBounds, type DrawerViewportBounds } from "@/shared/lib/visual-viewport-bounds";

// FilterSection


interface FilterSectionProps {
  title: string;
  layout?: "wrap" | "grid";
  className?: string;
  children: React.ReactNode;
}

export function FilterSection({ title, layout = "wrap", className, children }: FilterSectionProps) {
  return (
    <div data-filter-section={title} className={cn("min-w-0 max-w-full", className)}>
      <h3 className="text-xs font-semibold text-text-muted mb-2.5">{title}</h3>
      <div
        className={cn(
          "filter-section-options min-w-0 max-w-full gap-2",
          layout === "grid" ? "grid grid-cols-2 sm:grid-cols-3" : "flex flex-wrap"
        )}
      >
        {children}
      </div>
    </div>
  );
}

// FilterDrawerShell


interface FilterDrawerShellProps {
  /** Drawer title shown in the header */
  title: string;
  /** Accessible description (sr-only) */
  description: string;
  /** Number of currently active filters — drives trigger badge and Reset visibility */
  activeCount: number;
  /** Called when user taps "Terapkan Filter" */
  onApply: () => void;
  /** Called when user taps "Reset" */
  onReset: () => void;
  /** Called when drawer opens — use to sync store→local state */
  onOpen?: () => void;
  /** Override the apply button label. Defaults to "Terapkan Filter" */
  applyLabel?: string;
  /** Override the default trigger button. When provided, `activeCount` badge is consumer's responsibility. */
  trigger?: React.ReactNode;
  desktopPortalId?: string;
  initialSection?: "Genre" | "Status Rilis";
  /** Filter section content */
  children: React.ReactNode;
}

export function FilterDrawerShell({
  title,
  description,
  activeCount,
  onApply,
  onReset,
  onOpen,
  applyLabel = "Tampilkan Komik",
  trigger,
  desktopPortalId,
  initialSection,
  children,
}: FilterDrawerShellProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [desktopTarget, setDesktopTarget] = React.useState<HTMLElement | null>(null);
  const triggerRef = React.useRef<HTMLSpanElement | null>(null);
  const headingId = React.useId();
  const prefersReducedMotion = useReducedMotion();

  React.useEffect(() => {
    if (!desktopTarget || !isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onOpen?.();
      setIsOpen(false);
      triggerRef.current?.querySelector<HTMLElement>("button, [role='button'], a")?.focus();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [desktopTarget, isOpen, onOpen]);
  React.useEffect(() => {
    if (!desktopPortalId || !window.matchMedia) return;
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => {
      setDesktopTarget(media.matches ? document.getElementById(desktopPortalId) : null);
      setIsOpen(false);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [desktopPortalId]);
  const initialSectionHandled = React.useRef<string | undefined>(undefined);
  const onOpenRef = React.useRef(onOpen);
  React.useEffect(() => { onOpenRef.current = onOpen; }, [onOpen]);
  React.useEffect(() => {
    if (!initialSection) { initialSectionHandled.current = undefined; return; }
    if (initialSectionHandled.current === initialSection) return;
    const frame = window.requestAnimationFrame(() => {
      initialSectionHandled.current = initialSection;
      onOpenRef.current?.();
      setIsOpen(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [desktopTarget, initialSection]);
  React.useEffect(() => {
    if (!isOpen || !initialSection) return;
    let observer: MutationObserver | undefined;
    const locate = () => {
      const section = document.querySelector<HTMLElement>(`[data-filter-section="${initialSection}"]`);
      if (!section) return false;
      section.scrollIntoView?.({ block: "start", behavior: "instant" });
      observer?.disconnect();
      return true;
    };
    const frame = window.requestAnimationFrame(() => {
      if (!locate() && typeof MutationObserver !== "undefined") {
        observer = new MutationObserver(locate);
        observer.observe(document.body, { childList: true, subtree: true });
      }
    });
    const timer = window.setTimeout(() => observer?.disconnect(), 3000);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); observer?.disconnect(); };
  }, [isOpen, initialSection]);
  const reducedMotion = useReducedMotion();
  const [viewportBounds, setViewportBounds] = React.useState<DrawerViewportBounds | null>(null);

  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const updateBounds = () => {
      const next = getVisualViewportBounds(window.innerHeight, viewport.height, viewport.offsetTop);
      setViewportBounds((previous) =>
        previous?.height === next.height && previous?.bottom === next.bottom ? previous : next
      );
    };

    updateBounds();
    viewport.addEventListener("resize", updateBounds);
    // iOS Safari can pan the visual viewport without resizing it (keyboard/toolbar).
    viewport.addEventListener("scroll", updateBounds);
    window.addEventListener("resize", updateBounds);
    return () => {
      viewport.removeEventListener("resize", updateBounds);
      viewport.removeEventListener("scroll", updateBounds);
      window.removeEventListener("resize", updateBounds);
    };
  }, []);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) {
      onOpen?.();
    }
  };

  const handleApply = () => {
    onApply();
    if (!desktopTarget) setIsOpen(false);
  };

  if (desktopTarget) {
    const triggerProps = {
      "aria-expanded": isOpen,
      "aria-controls": desktopPortalId,
      onClick: () => handleOpenChange(!isOpen),
    };
    const desktopTrigger = React.isValidElement(trigger)
      ? React.cloneElement(trigger as React.ReactElement<typeof triggerProps>, triggerProps)
      : <Button variant="outline" {...triggerProps}><Funnel size={18} weight="regular" />Saring Bacaan {activeCount > 0 ? `(${activeCount})` : ""}</Button>;
    const closeDesktopPanel = () => {
      onOpen?.();
      setIsOpen(false);
      triggerRef.current?.querySelector<HTMLElement>("button, [role='button'], a")?.focus();
    };
    return (
      <>
        <span ref={triggerRef} className="contents">{desktopTrigger}</span>
        {createPortal(
          <AnimatePresence initial={false}>
            {isOpen && (
              <motion.section
                key={desktopPortalId}
                initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0, marginBottom: 0 }}
                animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, height: "auto", marginBottom: 20 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0, marginBottom: 0 }}
                transition={prefersReducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                aria-labelledby={headingId}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    closeDesktopPanel();
                  }
                }}
                className="koma-panel"
              >
                <div className="koma-clip max-h-full">
                  <div className="halftone-header border-b border-ink-primary px-4 py-3 xl:px-5 flex items-center justify-between gap-3">
                    <h2 id={headingId} className="relative z-10 font-display text-sm font-extrabold text-text-primary">{title}</h2>
                    <Button variant="outline" onClick={onReset} className="relative z-10 shrink-0">Reset filter</Button>
                  </div>
                  <div className="p-4 xl:p-5">
                    <div role="region" tabIndex={0} aria-label="Pilihan filter" className="filter-options grid min-w-0 grid-cols-2 gap-x-6 gap-y-5 overflow-y-auto p-1.5 xl:grid-cols-3">{children}</div>
                    <div className="mt-5 flex justify-end gap-2 border-t border-ink-hairline pt-3">
                      <Button variant="ghost" onClick={closeDesktopPanel}>Batal</Button>
                      <Button variant="primary" onClick={handleApply}>{applyLabel}</Button>
                    </div>
                  </div>
                </div>
              </motion.section>
            )}
          </AnimatePresence>,
          desktopTarget
        )}
      </>
    );
  }

  return (
    <Drawer.Root
      open={isOpen}
      onOpenChange={handleOpenChange}
      dismissible
    >
      <Drawer.Trigger asChild>
        {trigger || (
          <Button
            variant={activeCount > 0 ? "primary" : "outline"}
            className="relative h-11 gap-1.5 px-2.5 text-xs sm:px-4 sm:text-sm"
            aria-label={`Saring bacaan${activeCount > 0 ? ` (${activeCount} aktif)` : ""}`}
          >
            <Funnel size={18} weight={activeCount > 0 ? "fill" : "regular"} />
            <span>Saring<span className={activeCount > 0 ? "hidden sm:inline" : undefined}> Bacaan</span></span>
            {activeCount > 0 && (
              <motion.span
                key={activeCount}
                initial={reducedMotion ? false : { scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.15, ease: "easeOut" }}
                className="ink-caption ink-caption-sm ml-1"
              >
                {activeCount}
              </motion.span>
            )}
          </Button>
        )}
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Overlay className="ink-dialog-overlay fixed inset-0 backdrop-blur-xs z-[var(--z-drawer)]" />
        <Drawer.Content
          className="filter-drawer-sheet ink-drawer-sheet flex flex-col overflow-hidden rounded-t-2xl fixed left-0 right-0 z-overlay outline-none"
          style={viewportBounds ? {
            "--filter-drawer-viewport-height": `${viewportBounds.height}px`,
            "--filter-drawer-viewport-bottom": `${viewportBounds.bottom}px`,
          } as React.CSSProperties : undefined}
        >
          {/* Swipe handle & header */}
          <div className="halftone-header border-b border-ink-primary pt-3 pb-3 px-4 sm:px-6 shrink-0 flex flex-col cursor-grab active:cursor-grabbing select-none">
            <div className="relative z-10 mx-auto w-12 h-1.5 shrink-0 rounded-full bg-ink-primary/40 mb-3" />

            <div className="relative z-10 flex items-center justify-between gap-2">
              <Drawer.Title className="font-display text-lg font-extrabold text-text-primary tracking-tight">{title}</Drawer.Title>
              <Drawer.Description className="sr-only">{description}</Drawer.Description>
              {activeCount > 0 && (
                <button
                  type="button"
                  onClick={onReset}
                  aria-label="Reset filter"
                  className="ink-btn min-h-11 shrink-0 px-3 text-xs font-extrabold"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Smooth scrollable filter options */}
          <div
            data-vaul-no-drag
            className="px-4 sm:px-6 py-3 min-w-0 min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:thin] touch-pan-y relative z-0"
            style={{ WebkitOverflowScrolling: "touch" }}
          >
            <div className="min-w-0 space-y-5 pb-3">
              {children}
            </div>
          </div>

          {/* Sticky action footer with unclipped safe padding */}
          <div
            className="px-4 sm:px-6 pt-3 bg-surface-raised border-t border-ink-primary shrink-0 relative z-10"
            style={{ paddingBottom: "calc(0.75rem + var(--safe-bottom))" }}
          >
            <div className="flex items-center gap-3 w-full">
              <Button
                variant="outline"
                onClick={() => setIsOpen(false)}
                className="min-h-12 px-5 shrink-0"
              >
                Batal
              </Button>
              <Button
                variant="primary"
                onClick={handleApply}
                className="min-w-0 flex-1 min-h-12 whitespace-normal"
              >
                {applyLabel}
              </Button>
            </div>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
