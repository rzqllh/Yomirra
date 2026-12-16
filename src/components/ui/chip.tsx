import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { Check, X } from "@phosphor-icons/react"
import { cn } from "@/shared/utils/cn"

const chipVariants = cva(
  "ink-chip inline-flex items-center justify-center gap-1.5 font-bold shrink-0 select-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none",
  {
    variants: {
      variant: {
        default: "",
        accent:
          "bg-accent-dim border-ink-primary text-accent",
        inverted:
          "bg-text-primary text-surface-base",
        solid:
          "bg-accent text-accent-on",
        error:
          "border-danger-border bg-danger-paper text-danger-text",
        offline:
          "border-danger-border bg-danger-paper text-danger-text",
      },
      size: {
        sm: "min-h-9 px-2.5 text-2xs",
        default: "min-h-11 px-3.5 text-xs",
        lg: "min-h-12 px-4 text-sm",
      },
      shape: {
        pill: "rounded-role-chip",
        rounded: "rounded-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "rounded",
    },
  }
)

export interface ChipProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof chipVariants> {
  asChild?: boolean
  selected?: boolean
  showCheck?: boolean
  showMinus?: boolean
  onRemove?: () => void
  removeAriaLabel?: string
}

export const Chip = React.forwardRef<HTMLButtonElement, ChipProps>(
  (
    {
      className,
      variant,
      size,
      shape,
      asChild = false,
      selected,
      showCheck,
      showMinus,
      onRemove,
      removeAriaLabel = "Hapus filter",
      children,
      disabled,
      ...props
    },
    ref
  ) => {
    const Comp = asChild ? Slot : "button"

    const isActive = Boolean(selected || variant === "solid");

    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : "button"}
        disabled={disabled}
        data-state={isActive ? "active" : "inactive"}
        aria-pressed={selected !== undefined ? selected : undefined}
        className={cn(
          chipVariants({ variant, size, shape }),
          selected && variant === "default" && "bg-accent text-accent-on",
          className
        )}
        {...props}
      >
        {showCheck && <Check size={14} weight="regular" className="shrink-0" />}
        {showMinus && <span className="mr-0.5 font-black shrink-0">-</span>}
        <span>{children}</span>
        {onRemove && (
          <span
            role="button"
            tabIndex={0}
            aria-label={removeAriaLabel}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation()
                e.preventDefault()
                onRemove()
              }
            }}
            className="ml-1 inline-flex size-4 items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors"
          >
            <X size={12} weight="bold" />
          </span>
        )}
      </Comp>
    )
  }
)

Chip.displayName = "Chip"
export { chipVariants }
