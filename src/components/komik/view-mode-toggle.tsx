"use client";

import * as React from "react";
import { SquaresFour, Rows } from "@phosphor-icons/react";
import { useSettingsStore } from "@/shared/store/settings-store";
import { cn } from "@/shared/utils/cn";

import { motion, useReducedMotion } from "motion/react";
import { transitions } from "@/shared/lib/motion/tokens";

export interface ViewModeToggleProps {
  className?: string;
  value?: "grid" | "compact";
  onChange?: (mode: "grid" | "compact") => void;
}

export function ViewModeToggle({ className, value, onChange }: ViewModeToggleProps) {
  const storeMode = useSettingsStore((state) => state.listingViewMode);
  const setStoreMode = useSettingsStore((state) => state.setListingViewMode);
  const reducedMotion = useReducedMotion();
  const indicatorId = React.useId();

  const activeMode = value ?? storeMode;
  const handleToggle = (mode: "grid" | "compact") => {
    if (onChange) {
      onChange(mode);
    } else {
      setStoreMode(mode);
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
