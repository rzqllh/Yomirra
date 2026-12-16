"use client";

import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { CircleNotch } from "@phosphor-icons/react"

import { spawnComicBurst, spawnHankoPress } from "@/shared/lib/ink-fx"
import { cn } from "@/shared/utils/cn"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-sm text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none cursor-pointer [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "ink-btn ink-btn-primary bg-accent text-accent-on hover:bg-accent-hover",
        default:
          "ink-btn bg-text-primary text-background hover:bg-text-primary/90",
        accent:
          "ink-btn bg-accent-dim text-accent border-ink-primary",
        secondary:
          "ink-btn ink-btn-secondary bg-surface-raised text-text-primary hover:bg-surface-hover",
        ghost:
          "ink-btn ink-btn-ghost text-text-secondary hover:bg-surface-hover hover:text-text-primary",
        outline:
          "ink-btn bg-surface-raised text-text-primary hover:bg-surface-hover",
        destructive:
          "ink-btn-hazard text-status-error-fg",
        reader:
          "bg-surface-overlay text-text-primary hover:bg-surface-raised border border-border-default",
        washi:
          "ink-btn bg-surface-raised text-text-primary hover:bg-surface-hover",
      },
      size: {
        sm: "ink-btn-sm h-9 min-h-9 px-3 text-xs rounded-sm [&_svg]:size-4 relative after:absolute after:-inset-1 after:content-['']",
        default: "h-11 min-h-11 px-4 text-sm font-bold rounded-sm [&_svg]:size-4.5",
        lg: "h-12 min-h-12 px-6 text-base font-bold rounded-sm [&_svg]:size-5",
        "icon-sm": "ink-btn-icon-sm size-9 rounded-sm shrink-0 p-0 [&_svg]:size-4 relative after:absolute after:top-1/2 after:left-1/2 after:-translate-x-1/2 after:-translate-y-1/2 after:w-11 after:h-11 after:content-['']",
        icon: "ink-btn-icon size-11 rounded-sm shrink-0 p-0 [&_svg]:size-5",
        "icon-lg": "size-12 rounded-sm shrink-0 p-0 [&_svg]:size-6",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
  loading?: boolean
  active?: boolean
  selected?: boolean
  bookmarked?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      loading = false,
      active = false,
      selected,
      bookmarked,
      disabled,
      onClick,
      children,
      ...props
    },
    ref
  ) => {
    const isDisabled = disabled || loading
    const Comp = asChild ? Slot : "button"
    const isSelected = selected !== undefined ? selected : active

    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
      if (!isDisabled && variant !== "reader") {
        if (variant === "primary") {
          spawnComicBurst(event)
        } else if (variant !== "destructive") {
          spawnHankoPress(event)
        }
      }
      onClick?.(event)
    }

    return (
      <Comp
        className={cn(
          buttonVariants({ variant, size, className }),
          isSelected && "bg-accent text-accent-on border-ink-primary",
          bookmarked && "bg-accent-dim text-accent border-accent/40 font-semibold",
          loading && "cursor-wait pointer-events-none"
        )}
        ref={ref}
        disabled={isDisabled}
        aria-disabled={isDisabled || undefined}
        aria-busy={loading || undefined}
        aria-pressed={selected !== undefined ? selected : active || undefined}
        onClick={handleClick}
        {...props}
      >
        {loading ? (
          <>
            <CircleNotch className="motion-safe:animate-spin" size={18} weight="regular" />
            {children}
          </>
        ) : (
          children
        )}
      </Comp>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
