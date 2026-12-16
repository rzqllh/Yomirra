import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/shared/utils/cn"

const surfaceVariants = cva(
  "transition-colors",
  {
    variants: {
      variant: {
        default: "bg-surface-base text-text-primary",
        base: "bg-surface-base text-text-primary",
        raised: "bg-surface-raised border border-ink-primary text-text-primary shadow-ink-sm",
        overlay: "bg-surface-overlay border border-ink-primary text-text-primary shadow-ink-sm",
        muted: "koma-inset text-text-secondary",
        glass: "yomirra-glass-foundation text-text-primary",
        glassHeader: "ink-topbar backdrop-blur-[var(--glass-blur-header)] text-text-primary",
        glassChrome: "yomirra-glass-foundation bg-surface-glass/90 border border-border-glass text-text-primary",
        glassPopover: "speech-dropdown text-text-primary",
        glassStatus: "bg-surface-overlay border border-ink-primary text-text-primary",
        glassToast: "bg-surface-overlay border border-ink-primary text-text-primary shadow-ink-md",
        glassBanner: "ink-notice-info",
        editorial: "koma-panel text-text-primary",
      },
      elevation: {
        none: "",
        sm: "shadow-sm",
        md: "shadow-md",
        lg: "shadow-lg",
        popover: "shadow-xl",
        modal: "shadow-2xl",
      },
      rounded: {
        none: "rounded-none",
        control: "rounded-role-control",
        card: "rounded-role-card",
        modal: "rounded-role-modal",
        nav: "rounded-role-nav",
        dock: "rounded-role-dock",
        chip: "rounded-role-chip",
        sm: "rounded-sm",
        md: "rounded-md",
        lg: "rounded-lg",
        xl: "rounded-xl",
        full: "rounded-full",
      },
    },
    defaultVariants: {
      variant: "default",
      elevation: "none",
    },
  }
)

export interface SurfaceProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof surfaceVariants> {
  asChild?: boolean
}

export const Surface = React.forwardRef<HTMLDivElement, SurfaceProps>(
  ({ className, variant, elevation, rounded, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "div"
    return (
      <Comp
        ref={ref}
        className={cn(surfaceVariants({ variant, elevation, rounded }), className)}
        {...props}
      />
    )
  }
)

Surface.displayName = "Surface"
export { surfaceVariants }
