"use client";

import * as React from "react";
import { SquaresFour, Rows } from "@phosphor-icons/react";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useMounted } from "@/shared/hooks/use-mounted";
import { cn } from "@/shared/utils/cn";

import { flushSync } from "react-dom";
import { motion, useReducedMotion } from "motion/react";
import { transitions } from "@/shared/lib/motion/tokens";

export interface ViewModeToggleProps {
  className?: string;
  value?: "grid" | "compact";
  onChange?: (mode: "grid" | "compact") => void;
}

export function ViewModeToggle({ className, value, onChange }: ViewModeToggleProps) {
  const mounted = useMounted();
  const storeMode = useSettingsStore((state) => state.listingViewMode);
  const setStoreMode = useSettingsStore((state) => state.setListingViewMode);
  const prefersReducedMotion = useReducedMotion();
  const reducedMotion = mounted ? Boolean(prefersReducedMotion) : false;
  const indicatorId = React.useId();

  const activeMode = value ?? (mounted ? storeMode : "grid");
  const handleToggle = (mode: "grid" | "compact") => {
    if (mode === activeMode) return;
    const apply = () => onChange ? onChange(mode) : setStoreMode(mode);
    if (reducedMotion || document.documentElement.dataset.motion === "calm") {
      apply();
      return;
    }
    // Match only visible cards. A single title can occur on several shelves.
    const visibleCards = () => {
      const cards = new Map<string, { card: HTMLElement; rect: DOMRect }>();
      for (const card of document.querySelectorAll<HTMLElement>('[data-manga-card="grid"], [data-manga-card="list"], [data-manga-card="leaderboard"]')) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= innerHeight || !rect.width) continue;
        const href = card.querySelector("a")?.href ?? "";
        let index = 0;
        while (cards.has(href + "#" + index)) index++;
        cards.set(href + "#" + index, { card, rect });
      }
      return cards;
    };
    const previous = visibleCards();
    flushSync(apply);
    for (const [key, { card, rect }] of visibleCards()) {
      const old = previous.get(key)?.rect;
      const x = old ? old.left - rect.left : 0;
      const y = old ? old.top - rect.top : 8;
      card.animate?.([{ opacity: 0.45, translate: x + "px " + y + "px" }, { opacity: 1, translate: "0 0" }],
        { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
    }
  };

  return (
    <div
      role="group"
      aria-label="Mode Tampilan Listing"
      className={cn(
        "ink-tray min-h-11 shrink-0 p-1",
        className
      )}
    >
      <button
        type="button"
        onClick={() => handleToggle("grid")}
        aria-label="Tampilan Card Grid"
        aria-pressed={activeMode === "grid"}
        className={cn(
          "relative z-10 flex size-11 cursor-pointer items-center justify-center ink-tray-item transition-colors duration-150",
          activeMode === "grid"
            ? "text-accent-on-fill"
            : "text-text-muted hover:text-text-primary hover:bg-surface-hover/50"
        )}
      >
        {activeMode === "grid" && (
          <motion.div
            layoutId={reducedMotion ? undefined : `viewmode-pill-${indicatorId}`}
            className="absolute inset-0 -z-10 ink-tray-item border border-ink-primary bg-accent-fill"
            transition={reducedMotion ? { duration: 0 } : transitions.layout}
          />
        )}
        <SquaresFour size={17} weight={activeMode === "grid" ? "fill" : "regular"} />
      </button>

      <button
        type="button"
        onClick={() => handleToggle("compact")}
        aria-label="Tampilan Kompak"
        aria-pressed={activeMode === "compact"}
        className={cn(
          "relative z-10 flex size-11 cursor-pointer items-center justify-center ink-tray-item transition-colors duration-150",
          activeMode === "compact"
            ? "text-accent-on-fill"
            : "text-text-muted hover:text-text-primary hover:bg-surface-hover/50"
        )}
      >
        {activeMode === "compact" && (
          <motion.div
            layoutId={reducedMotion ? undefined : `viewmode-pill-${indicatorId}`}
            className="absolute inset-0 -z-10 ink-tray-item border border-ink-primary bg-accent-fill"
            transition={reducedMotion ? { duration: 0 } : transitions.layout}
          />
        )}
        <Rows size={17} weight={activeMode === "compact" ? "fill" : "regular"} />
      </button>
    </div>
  );
}
