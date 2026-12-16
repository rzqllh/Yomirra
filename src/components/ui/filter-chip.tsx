import * as React from "react";
import { Check } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

export interface FilterChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "inverted" | "accent-subtle" | "accent-solid" | "error-solid" | "offline";
  label: React.ReactNode;
  showCheck?: boolean;
  showMinus?: boolean;
  showDownBadge?: boolean;
  selected?: boolean;
}

export const FilterChip = React.forwardRef<HTMLButtonElement, FilterChipProps>(
  ({ variant = "default", label, showCheck, showMinus, showDownBadge, selected, className, "aria-label": ariaLabel, ...props }, ref) => {
    const labelText = typeof label === "string" ? label : undefined;
    const computedAriaLabel =
      ariaLabel ||
      (labelText
        ? showMinus
          ? `${labelText}, dikecualikan`
          : showCheck || (selected && variant === "accent-solid")
          ? `${labelText}, disertakan`
          : labelText
        : undefined);

    const isActive = Boolean(selected || variant === "accent-solid");

    return (
      <button
        ref={ref}
        {...props}
        data-state={isActive ? "active" : "inactive"}
        aria-label={computedAriaLabel}
        aria-pressed={selected}
        className={cn(
          "ink-chip min-h-11 px-3.5 rounded-sm text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          variant === "inverted" && "bg-text-primary text-surface-base",
          variant === "accent-subtle" && "bg-accent-dim border-ink-primary text-accent",
          variant === "accent-solid" && "bg-accent-fill text-accent-on-fill",
          variant === "error-solid" && "border-danger-border bg-danger-paper text-danger-text",
          variant === "offline" && "border-danger-border bg-danger-paper text-danger-text",
          variant === "default" && "bg-bg-paper text-text-primary",
          className
        )}
      >
        {showCheck && <Check size={14} weight="regular" />}
        {showMinus && <span className="mr-1 font-black">-</span>}
        {label}
        {showDownBadge && <span className="text-2xs uppercase tracking-wider ml-1 bg-semantic-error text-accent-on px-1.5 py-0.5 rounded-xs">Down</span>}
      </button>
    );
  }
);
FilterChip.displayName = "FilterChip";
export { Chip } from "./chip";
