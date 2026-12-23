"use client"

import * as React from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, toast, type ExternalToast } from "sonner"
import { Check, Info, Warning, X, CircleNotch } from "@phosphor-icons/react"

type ToasterProps = React.ComponentProps<typeof Sonner>
type ToastPosition = "top-right" | "top-center" | "bottom-right"

/**
 * Responsive toast position:
 * - Desktop/Tablet (>= 768px): bottom-right (unobtrusive, standard desktop placement)
 * - Mobile (< 768px): top-center (accessible under status area)
 */
function useResponsiveToastPosition(): ToastPosition {
  const [position, setPosition] = React.useState<ToastPosition>("bottom-right")

  React.useEffect(() => {
    const computePosition = (): ToastPosition => {
      const width = window.innerWidth
      if (width >= 768) return "bottom-right"
      return "top-center"
    }

    const handleUpdate = () => {
      setPosition(computePosition())
    }

    handleUpdate()

    window.addEventListener("resize", handleUpdate)

    let cleanupOrientation: (() => void) | undefined
    if (typeof window.matchMedia === "function") {
      const orientationQuery = window.matchMedia("(orientation: landscape)")
      if (orientationQuery.addEventListener) {
        orientationQuery.addEventListener("change", handleUpdate)
        cleanupOrientation = () => orientationQuery.removeEventListener("change", handleUpdate)
      } else if (orientationQuery.addListener) {
        orientationQuery.addListener(handleUpdate)
        cleanupOrientation = () => orientationQuery.removeListener(handleUpdate)
      }
    }

    return () => {
      window.removeEventListener("resize", handleUpdate)
      cleanupOrientation?.()
    }
  }, [])

  return position
}

const Toaster = ({ position: propPosition, offset: propOffset, ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme()
  const autoPosition = useResponsiveToastPosition()
  const resolvedPosition = propPosition ?? autoPosition
  const defaultOffset = {
    top: "calc(var(--safe-top, 0px) + 74px)",
    bottom: "calc(var(--page-bottom-safe, 80px) + 16px)",
  }

  return (
    <Sonner
      theme={resolvedTheme === "dark" || resolvedTheme === "oled" ? "dark" : resolvedTheme === "light" ? "light" : "system"}
      position={resolvedPosition}
      offset={propOffset ?? defaultOffset}
      className="toaster group"
      closeButton
      containerAriaLabel="Notifikasi"
      richColors={false}
      gap={autoPosition === "top-center" ? 8 : 12}
      visibleToasts={autoPosition === "top-center" ? 2 : 4}
      icons={{
        success: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-status-success-bg text-status-success-fg border border-status-success-fg/30 shadow-xs">
            <Check size={16} weight="regular" />
          </div>
        ),
        error: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-status-error-bg text-status-error-fg border border-status-error-fg/30 shadow-xs">
            <X size={16} weight="regular" />
          </div>
        ),
        warning: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-status-warning-bg text-status-warning-fg border border-status-warning-fg/30 shadow-xs">
            <Warning size={16} weight="regular" />
          </div>
        ),
        info: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-raised border border-border-default text-text-primary shadow-xs">
            <Info size={16} weight="regular" />
          </div>
        ),
        loading: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-on shadow-xs">
            <CircleNotch size={16} weight="regular" className="motion-safe:animate-spin" />
          </div>
        ),
      }}
      toastOptions={{
        duration: 4000,
        closeButtonAriaLabel: "Tutup notifikasi",
        classNames: {
          toast: "yomirra-toast",
          title: "yomirra-toast-title",
          description: "yomirra-toast-description",
          actionButton: "yomirra-toast-action",
          cancelButton: "yomirra-toast-cancel",
          closeButton: "yomirra-toast-close",
        },
      }}
      {...props}
    />
  )
}

export type YomirraToastOptions = ExternalToast

export const yToast = {
  success: (title: React.ReactNode, options?: YomirraToastOptions) => toast.success(title, options),
  info: (title: React.ReactNode, options?: YomirraToastOptions) => toast.info(title, options),
  warning: (title: React.ReactNode, options?: YomirraToastOptions) => toast.warning(title, options),
  error: (title: React.ReactNode, options?: YomirraToastOptions) => toast.error(title, options),
  loading: (title: React.ReactNode, options?: YomirraToastOptions) => toast.loading(title, options),
  dismiss: (id?: string | number) => toast.dismiss(id),
  promise: toast.promise,
  custom: toast.custom,
}

export { Toaster, toast, useResponsiveToastPosition }
