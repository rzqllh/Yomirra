"use client"

import * as React from "react"
import { X } from "@phosphor-icons/react"
import { motion, AnimatePresence, useReducedMotion, useDragControls } from "motion/react"
import { cn } from "@/shared/utils/cn"
import { IconButton } from "@/components/ui/icon-button"
import { useMediaQuery } from "@/shared/hooks/use-media-query"

export interface ReaderPanelShellProps {
  isOpen: boolean
  onClose: () => void
  title: string
  icon?: React.ReactNode
  /** Additional controls inside header (e.g. search bar, sort button) */
  headerControls?: React.ReactNode
  /** Desktop layout variant: 'bottom-dialog' (centered floating modal) or 'side-panel' (slide-out right sidebar) */
  desktopMode?: "bottom-dialog" | "side-panel"
  children: React.ReactNode
  className?: string
  contentClassName?: string
  contentRef?: React.Ref<HTMLDivElement>
}

export function ReaderPanelShell({
  isOpen,
  onClose,
  title,
  icon,
  headerControls,
  desktopMode = "bottom-dialog",
  children,
  className,
  contentClassName,
  contentRef,
}: ReaderPanelShellProps) {
  const reducedMotion = useReducedMotion()
  const isDesktop = useMediaQuery("(min-width: 768px)")
  const isDockedSidePanel = desktopMode === "side-panel" && isDesktop
  const dragControls = useDragControls()
  const canDrag = !isDesktop
  const panelRef = React.useRef<HTMLDivElement>(null)
  const previousFocusRef = React.useRef<HTMLElement | null>(null)
  const titleId = React.useId()

  const restorePreviousFocus = React.useCallback(() => {
    const previous = previousFocusRef.current
    if (previous?.isConnected) previous.focus()
    previousFocusRef.current = null
  }, [])

  React.useLayoutEffect(() => {
    if (!isOpen || isDockedSidePanel) return

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    panelRef.current?.focus({ preventScroll: true })
  }, [isOpen, isDockedSidePanel])

  React.useEffect(() => {
    return () => restorePreviousFocus()
  }, [restorePreviousFocus])

  React.useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      const panel = panelRef.current
      if (event.key === "Escape") {
        if (isDockedSidePanel && (!panel || !panel.contains(document.activeElement))) {
          return
        }
        event.preventDefault()
        onClose()
        return
      }

      if (isDockedSidePanel || event.key !== "Tab") return

      if (!panel) return

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => !element.hasAttribute("aria-hidden"))

      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, isDockedSidePanel, onClose])

  const containerClasses =
    desktopMode === "side-panel"
      ? "md:inset-y-0 md:left-auto md:w-80 md:max-h-dvh md:border-l md:border-t-0 md:rounded-none"
      : "min-h-2/5 md:bottom-6 md:mx-auto md:max-w-lg md:rounded-xl"

  const backdropClasses = cn(
    "fixed inset-0 z-(--z-overlay) bg-scrim backdrop-blur-xs",
    desktopMode === "side-panel" && "md:hidden"
  )

  return (
    <AnimatePresence onExitComplete={restorePreviousFocus}>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div
            aria-hidden="true"
            initial={reducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : { duration: 0.2 }}
            className={backdropClasses}
            onClick={onClose}
          />

          {/* Panel Container */}
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal={isDockedSidePanel ? undefined : true}
            aria-labelledby={titleId}
            tabIndex={-1}
            drag={canDrag ? "y" : false}
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 1 }}
            dragSnapToOrigin
            dragMomentum={false}
            onDragEnd={(_, info) => {
              if (info.offset.y > 100 || (info.offset.y > 24 && info.velocity.y > 650)) onClose()
            }}
            initial={reducedMotion ? false : { y: "100%", opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reducedMotion ? { opacity: 1 } : { y: "100%", opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : { type: "spring", bounce: 0, duration: 0.4 }}
            className={cn(
              "reader-panel fixed inset-x-0 bottom-0 z-(--z-overlay) flex flex-col overflow-hidden rounded-t-xl border-t border-border-subtle bg-surface-base text-text-primary shadow-heavy",
              containerClasses,
              className
            )}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {/* Header */}
            <div className="reader-panel-heading z-10 flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3">
              <div
                aria-hidden="true"
                data-testid="reader-panel-drag-handle"
                className={cn("flex min-h-8 items-center justify-center -mt-2 -mb-2 md:hidden", canDrag && "touch-none cursor-grab active:cursor-grabbing")}
                onPointerDown={(event) => {
                  if (canDrag && event.button === 0) dragControls.start(event)
                }}
              >
                <div className="h-1 w-11 rounded-full bg-border-strong/80" />
              </div>
              <div className="flex items-center justify-between">
                <h2 id={titleId} className="flex items-center gap-2 font-display text-base font-extrabold text-text-primary">
                  {icon && <span className="reader-panel-icon grid size-8 shrink-0 place-items-center">{icon}</span>}
                  {title}
                </h2>
                <IconButton
                  aria-label="Tutup panel"
                  variant="reader"
                  size="default"
                  className="yomirra-chrome-control rounded-xl hover:bg-surface-hover text-text-primary transition-colors"
                  onClick={onClose}
                >
                  <X size={16} weight="regular" />
                </IconButton>
              </div>
              {headerControls}
            </div>

            {/* Content Body */}
            <div ref={contentRef} className={cn("min-h-0 flex-auto overflow-y-auto overscroll-contain custom-scrollbar", contentClassName)}>
              {children}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}
