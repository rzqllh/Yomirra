import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/shared/utils/cn"

const badgeVariants = cva(
  "ink-badge inline-flex items-center gap-1 border font-bold leading-snug transition-colors focus-visible:outline-2 focus-visible:outline-accent",
  {
    variants: {
      variant: {
        default: "border-ink-primary bg-surface-muted text-text-primary",
        source: "border-ink-primary bg-accent-dim text-accent",
        status: "border-ink-primary bg-surface-raised text-text-primary",
        success: "border-ink-primary bg-status-success-bg text-status-success-fg",
        warning: "ink-badge-warn bg-status-warning-bg text-status-warning-fg",
        error: "ink-badge-danger bg-status-error-bg text-status-error-fg",
        muted: "border-ink-hairline bg-surface-raised text-text-muted",
        outline: "border-ink-primary bg-transparent text-text-primary",
        accent: "border-ink-primary bg-accent text-accent-on",
        reader: "border-border-default bg-surface-overlay text-text-primary",
      },
      size: {
        sm: "min-h-5 px-1.5 py-0.5 text-2xs",
        default: "min-h-6 px-2 py-0.5 text-xs",
      },
      shape: {
        rounded: "rounded-xs",
        pill: "rounded-role-chip",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "rounded",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, size, shape, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant, size, shape }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
