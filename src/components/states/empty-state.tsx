"use client";

import * as React from "react"
import { cn } from "@/shared/utils/cn"
import { motion, useReducedMotion } from "motion/react"

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  icon?: React.ReactNode
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
  variant?: "default" | "compact"
  fullHeight?: boolean
  showThoughtDots?: boolean
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  fullHeight = false,
  showThoughtDots = true,
  className,
  ...props
}: EmptyStateProps) {
  const prefersReducedMotion = useReducedMotion();

  const iconMotion = prefersReducedMotion ? undefined : {
    initial: { opacity: 0, scale: 0.95, y: 4 },
    animate: { opacity: 1, scale: 1, y: 0 },
    transition: { duration: 0.3, ease: [0.16, 1, 0.3, 1] as const }
  };

  return (
    <div 
      className={cn(
        "flex flex-col items-center justify-center px-4 py-12 text-center animate-in fade-in duration-300",
        fullHeight ? "min-h-100 flex-1" : "w-full",
        className
      )}
      {...props}
    >
      <div className="w-full max-w-md mx-auto">
        <div className="thought-bubble halftone-zone p-6 sm:p-8 flex flex-col items-center text-center">
          {icon && (
            <motion.div
              initial={iconMotion?.initial}
              animate={iconMotion?.animate}
              transition={iconMotion?.transition}
              className="thought-stamp mb-5 flex h-14 w-14 items-center justify-center shrink-0"
            >
              {icon}
            </motion.div>
          )}

          <h2 className="font-display mb-2 text-lg font-extrabold text-text-primary tracking-tight">
            {title}
          </h2>

          {description && (
            <div className="mb-6 max-w-xs text-xs sm:text-sm font-medium text-text-secondary leading-relaxed balance-text">
              {description}
            </div>
          )}

          {action && (
            <div className="flex flex-wrap items-center justify-center gap-3">
              {action}
            </div>
          )}
        </div>

        {showThoughtDots && (
          <div className="thought-dots" aria-hidden="true">
            <span className="thought-dot-lg" />
            <span className="thought-dot-md" />
            <span className="thought-dot-sm" />
          </div>
        )}
      </div>
    </div>
  )
}
