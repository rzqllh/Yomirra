"use client";

import * as React from "react";
import { cn } from "@/shared/utils/cn";
import { motion } from "motion/react";
import { useMediaQuery } from "@/shared/hooks/use-media-query";
import { transitions } from "@/shared/lib/motion/tokens";

export interface SegmentedControlOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
  badgeVariant?: "accent" | "muted" | "error";
  disabled?: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
}

export interface SegmentedControlProps {
  options: SegmentedControlOption[];
  value: string;
  onChange: (value: string) => void;
  variant?: "quick-rail" | "glass-floating" | "soft-inset";
  shape?: "rounded" | "pill";
  size?: "sm" | "md" | "lg";
  className?: string;
  fullWidth?: boolean;
  layoutId?: string;
  scrollable?: boolean;
  ariaLabel?: string;
}

export function SegmentedControl({
  options,
  value,
  onChange,
  variant = "quick-rail",
  shape = "rounded",
  size = "md",
  className,
  fullWidth = false,
  layoutId = "segmented-pill",
  scrollable = false,
  ariaLabel,
}: SegmentedControlProps) {
  const instanceId = React.useId();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const scopedLayoutId = reducedMotion || scrollable ? undefined : `${layoutId}-${instanceId}`;
  const rail = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const container = rail.current;
    if (!scrollable || !container) return;
    const active = container.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!active) return;
    const reveal = () => {
      const frame = container.getBoundingClientRect();
      const button = active.getBoundingClientRect();
      if (button.left < frame.left || button.right > frame.right) {
        container.scrollLeft += button.left - frame.left - (frame.width - button.width) / 2;
      }
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [scrollable, value, options]);
  const isPill = shape === "pill";
  const isQuickRail = variant === "quick-rail";
  const isGlass = variant === "glass-floating";
  const itemRadiusClass = isPill ? "rounded-full" : "ink-tray-item";

  return (
    <div
      ref={rail}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "ink-tray relative flex-nowrap p-1 select-none",
        isPill && "rounded-full",
        variant === "soft-inset" && "bg-surface-muted",
        fullWidth ? "flex w-full" : "inline-flex",
        scrollable && "min-w-0 max-w-full overflow-x-auto overscroll-x-contain touch-pan-x",
        className
      )}
    >
      {options.map((option) => {
        const isActive = value === option.value;
        const hasBadge = option.badge !== undefined && option.badge !== null && option.badge !== "";

        return (
          <motion.button
            key={option.value}
            ref={option.buttonRef}
            type="button"
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            whileTap={reducedMotion || option.disabled ? undefined : { scale: 0.97 }}
            className={cn(
              "relative z-10 flex min-h-11 items-center justify-center gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 whitespace-nowrap font-bold disabled:pointer-events-none disabled:opacity-50",
              scopedLayoutId && "motion-safe:transition-colors motion-safe:duration-200",
              itemRadiusClass,
              size === "sm" && "py-1.5 px-3 text-xs",
              size === "md" && "py-2 px-3.5 text-xs sm:text-sm",
              size === "lg" && "py-2.5 px-5 text-sm sm:text-base",
              fullWidth ? "flex-1" : "flex-1 sm:flex-none sm:min-w-22.5",
              scrollable && "shrink-0 min-w-max",
              isActive
                ? isQuickRail
                  ? "text-accent-on"
                  : "text-text-primary"
                : "text-text-secondary hover:text-text-primary hover:bg-surface-hover/40"
            )}
            aria-pressed={isActive}
            aria-label={hasBadge ? `${option.label} ${option.badge}` : undefined}
          >
            {isActive && (
              <motion.div
                layoutId={scopedLayoutId}
                className={cn(
                  "absolute inset-0 z-0 border border-ink-primary",
                  itemRadiusClass,
                  isQuickRail && "bg-accent",
                  isGlass && "bg-surface-raised",
                  variant === "soft-inset" && "bg-surface-base"
                )}
                initial={false}
                transition={reducedMotion ? { duration: 0 } : transitions.layout}
              />
            )}
            {option.icon && (
              <span className="relative z-10 shrink-0">{option.icon}</span>
            )}
            <span className="relative z-10">{option.label}</span>
            {hasBadge && (
              <span
                className={cn(
                  "relative z-10 text-2xs px-1.5 py-0.5 rounded-md font-bold transition-colors leading-none",
                  isActive
                    ? isQuickRail
                      ? "bg-accent-on/10 text-accent-on"
                      : "bg-accent/15 text-accent"
                    : option.badgeVariant === "error"
                    ? "bg-status-error-bg text-status-error-fg shadow-xs"
                    : option.badgeVariant === "accent"
                    ? "bg-accent/15 text-accent border border-accent/20"
                    : "bg-surface-muted text-text-muted border border-border-subtle"
                )}
              >
                {option.badge}
              </span>
            )}
          </motion.button>
        );
      })}
    </div>
  );
}

