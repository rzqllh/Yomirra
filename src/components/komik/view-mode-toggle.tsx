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
  const calmMotion = useSettingsStore((state) => state.motionMode === "calm");
  const reducedMotion = mounted ? Boolean(prefersReducedMotion || calmMotion) : false;
  const indicatorId = React.useId();

  const animations = React.useRef(new Set<Animation>());
  const cancelAnimations = React.useCallback(() => {
    for (const animation of animations.current) animation.cancel();
    animations.current.clear();
  }, []);
  React.useEffect(() => {
    const onVisibilityChange = () => { if (document.hidden) cancelAnimations(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", cancelAnimations);
    if (reducedMotion) cancelAnimations();
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", cancelAnimations);
      cancelAnimations();
    };
  }, [cancelAnimations, reducedMotion]);

  const activeMode = value ?? (mounted ? storeMode : "grid");
  const handleToggle = (mode: "grid" | "compact") => {
    if (mode === activeMode) return;
    const apply = () => onChange ? onChange(mode) : setStoreMode(mode);
    if (reducedMotion || document.hidden || document.documentElement.dataset.motion === "calm") {
      cancelAnimations();
      apply();
      return;
    }
    const visibleCards = () => {
      const cards = new Map<string, { card: HTMLElement; rect: DOMRect }>();
      for (const [scopeIndex, scope] of Array.from(document.querySelectorAll('[data-listing-motion-scope]')).entries()) {
        const scopeRect = scope.getBoundingClientRect();
        if (scopeRect.bottom <= 0 || scopeRect.top >= innerHeight) continue;
        for (const card of scope.querySelectorAll<HTMLElement>('[data-manga-card="grid"], [data-manga-card="list"], [data-manga-card="leaderboard"]')) {
          if (card.closest('[data-listing-motion-scope]') !== scope) continue;
          const rect = card.getBoundingClientRect();
          if (rect.bottom <= 0 || rect.top >= innerHeight || !rect.width) continue;
          const href = card.querySelector("a")?.href ?? "";
          let index = 0;
          while (cards.has(`${scopeIndex}:${href}#${index}`)) index++;
          cards.set(`${scopeIndex}:${href}#${index}`, { card, rect });
        }
      }
      return cards;
    };
    const previous = visibleCards();
    cancelAnimations();
    flushSync(apply);
    for (const [key, { card, rect }] of visibleCards()) {
      const old = previous.get(key)?.rect;
      if (!old || typeof card.animate !== "function") continue;
      const x = old.left - rect.left;
      const y = old.top - rect.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(old.width - rect.width) < 1 && Math.abs(old.height - rect.height) < 1) continue;
      const animation = card.animate([{ opacity: 0.85, translate: `${x}px ${y}px` }, { opacity: 1, translate: "0 0" }],
        { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
      animations.current.add(animation);
      animation.onfinish = animation.oncancel = () => { animations.current.delete(animation); };
    }
  };

  return (
    <div
      role="group"
      aria-label="Tampilan daftar"
      className={cn(
        "ink-tray min-h-11 shrink-0 p-1",
        className
      )}
    >
      <button
        type="button"
        onClick={() => handleToggle("grid")}
        aria-label="Tampilan grid"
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
        aria-label="Tampilan kompak"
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
