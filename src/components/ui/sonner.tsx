"use client"

import * as React from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner } from "sonner"
import { toast, type YomirraToastOptions } from "@/shared/lib/notify"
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
  const [documentHidden, setDocumentHidden] = React.useState(false)
  React.useEffect(() => {
    const update = () => setDocumentHidden(document.hidden)
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [])
  const resolvedPosition = propPosition ?? autoPosition
  const defaultOffset = {
    top: "calc(var(--safe-top, 0px) + 74px)",
    bottom: "calc(var(--page-bottom-safe, 80px) + 16px)",
  }
  const preventToastSelection = (event: React.PointerEvent | React.MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (!target.closest('[data-sonner-toast][data-visible="true"][data-removed="false"]')) return
    // Keep native focus/click for real controls. WebKit otherwise starts a
    // selection on the page beneath a dragged toast, which also cancels
    // Sonner's swipe because it sees highlighted document text.
    if (target.closest("button, a, input, textarea, select, [contenteditable]")) return
    event.preventDefault()
  }

  return (
    <div className="contents" onPointerDownCapture={preventToastSelection} onMouseDownCapture={preventToastSelection}>
    <Sonner
      theme={resolvedTheme === "dark" || resolvedTheme === "oled" ? "dark" : resolvedTheme === "light" ? "light" : "system"}
      position={resolvedPosition}
      offset={propOffset ?? defaultOffset}
      className={documentHidden ? "toaster group toast-document-hidden" : "toaster group"}
      closeButton
      containerAriaLabel="Notifikasi"
      richColors={false}
      gap={autoPosition === "top-center" ? 8 : 12}
      visibleToasts={autoPosition === "top-center" ? 2 : 4}
      icons={{
        success: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center toast-stamp">
            <Check size={16} weight="regular" />
          </div>
        ),
        error: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center toast-stamp">
            <X size={16} weight="regular" />
          </div>
        ),
        warning: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center toast-stamp">
            <Warning size={16} weight="regular" />
          </div>
        ),
        info: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center toast-stamp">
            <Info size={16} weight="regular" />
          </div>
        ),
        loading: (
          <div className="flex h-8 w-8 shrink-0 items-center justify-center toast-stamp">
            <CircleNotch size={16} weight="regular" className="motion-safe:animate-spin" />
          </div>
        ),
      }}
      toastOptions={{
        duration: 3000,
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
    </div>
  )
}

export type { YomirraToastOptions }
export const yToast = toast
export { Toaster, toast, useResponsiveToastPosition }
