"use client";

import * as React from "react"
import { WarningCircle } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { cn } from "@/shared/utils/cn"

interface ErrorStateProps {
  title?: string
  description?: string
  onRetry?: () => void
  retryLabel?: string
  action?: React.ReactNode
  variant?: "default" | "compact" | "inline"
  className?: string
}

export function ErrorState({
  title = "Terjadi kesalahan",
  description = "Tidak dapat memuat data. Coba lagi nanti.",
  onRetry,
  retryLabel = "Coba lagi",
  action,
  variant = "default",
  className,
}: ErrorStateProps) {
  if (variant === "inline") {
    return (
      <div role="alert" className={cn("ink-error-panel flex items-center gap-3 px-4 py-3", className)}>
        <WarningCircle size={20} className="text-danger-text shrink-0" weight="bold" />
        <div className="flex-1 min-w-0">
          <p className="font-display text-sm font-extrabold text-danger-text">{title}</p>
          {description && <p className="text-xs text-danger-text mt-0.5">{description}</p>}
        </div>
        {(onRetry || action) && (
          <div className="flex shrink-0 items-center gap-2">
            {onRetry && (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                {retryLabel}
              </Button>
            )}
            {action}
          </div>
        )}
      </div>
    )
  }

  if (variant === "compact") {
    return (
      <div role="alert" className={cn("ink-error-panel flex flex-col items-center justify-center p-6 text-center", className)}>
        <span className="ink-caption ink-badge-danger mb-2">GAGAL MEMUAT</span>
        <p className="font-display text-sm font-extrabold text-danger-text">{title}</p>
        {description && <p className="text-xs text-danger-text mt-1 max-w-60">{description}</p>}
        {(onRetry || action) && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            {onRetry && (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                {retryLabel}
              </Button>
            )}
            {action}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={cn(
      "flex min-h-60 flex-col items-center justify-center px-4 py-6 text-center",
      className
    )}>
      <div role="alert" className="ink-error-panel w-full max-w-md p-6 flex flex-col items-center gap-3">
        <div className="flex items-center gap-2">
          <WarningCircle size={20} className="text-danger-text shrink-0" weight="bold" />
          <span className="ink-caption ink-badge-danger">GAGAL MEMUAT</span>
        </div>
        <h2 className="font-display text-xl font-extrabold text-danger-text">{title}</h2>
        {description && (
          <p className="max-w-sm text-sm text-danger-text leading-relaxed">{description}</p>
        )}
        {(onRetry || action) && (
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {onRetry && (
              <Button variant="secondary" onClick={onRetry}>
                {retryLabel}
              </Button>
            )}
            {action}
          </div>
        )}
      </div>
    </div>
  )
}
