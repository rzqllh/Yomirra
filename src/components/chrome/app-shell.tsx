"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { usePathname } from "next/navigation"
import { BottomDock } from "./bottom-dock"
import { NetworkStatus } from "@/components/overlays/network-status"
import { cn } from "@/shared/utils/cn"
import { useSync } from "@/shared/hooks/use-sync"
import { useAuth } from "@/shared/hooks/use-auth"
import { useUpdateChecker } from "@/shared/hooks/use-update-checker"
import { TopNav } from "./top-nav"
import { DesktopRail } from "./desktop-rail"
import { CommandMenu } from "@/components/overlays/command-menu"
import { PageTransition } from "@/components/motion/page-transition"
import { StatusBarBlur } from "@/components/ui/status-bar-blur"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useDelayedFlag } from "@/shared/hooks/use-delayed-flag"
import { useMounted } from "@/shared/hooks/use-mounted"
import { navigationTiming, transitions } from "@/shared/lib/motion/tokens"
import {
  cancelLibraryEntryScroll,
  commitNavigationParent,
  recordLibraryHistoryTraversal,
  endNavigationIntent,
  isNavigationIntentComplete,
  NAVIGATION_INTENT_EVENT,
  rememberNavigationParent,
  type NavigationIntentDetail,
} from "@/shared/lib/navigation-intent"
import { useSidebarStore } from "@/shared/store/sidebar-store"
import { AppInertContext } from "@/shared/store/boot-store"

export function AppShell({ children }: { children: React.ReactNode }) {
  const mounted = useMounted()
  const inert = React.useContext(AppInertContext)
  const pathname = usePathname()
  const reducedMotion = useReducedMotion()
  const isReader = pathname?.includes("/read/")
  const isLab = pathname?.startsWith("/lab")
  const isAdmin = pathname?.startsWith("/admin")
  const isCollapsed = useSidebarStore((state) => state.isCollapsed)
  const [pendingHref, setPendingHref] = React.useState<string | null>(null)
  const showNavigationProgress = useDelayedFlag(
    Boolean(pendingHref),
    navigationTiming.feedbackDelayMs
  )
  
  useSync()
  // A slow chapter or manifest request must not race the initial owner binding.
  const { loading, readingScopeInvalidated } = useAuth()
  useUpdateChecker({ checkOnMount: !loading && !readingScopeInvalidated })

  React.useEffect(() => {
    void useSidebarStore.persist.rehydrate()
  }, [])

  React.useLayoutEffect(() => {
    commitNavigationParent()
  }, [pathname])

  React.useEffect(() => {
    const handleNavigationIntent = (event: Event) => {
      const customEvent = event as CustomEvent<NavigationIntentDetail>
      if (!customEvent.detail?.href) return
      setPendingHref(customEvent.detail.href)
    }

    window.addEventListener(NAVIGATION_INTENT_EVENT, handleNavigationIntent)
    window.addEventListener("popstate", recordLibraryHistoryTraversal)
    window.addEventListener("wheel", cancelLibraryEntryScroll, { passive: true })
    window.addEventListener("touchmove", cancelLibraryEntryScroll, { passive: true })
    window.addEventListener("keydown", cancelLibraryEntryScroll)
    return () => {
      window.removeEventListener(NAVIGATION_INTENT_EVENT, handleNavigationIntent)
      window.removeEventListener("popstate", recordLibraryHistoryTraversal)
      window.removeEventListener("wheel", cancelLibraryEntryScroll)
      window.removeEventListener("touchmove", cancelLibraryEntryScroll)
      window.removeEventListener("keydown", cancelLibraryEntryScroll)
    }
  }, [])

  React.useEffect(() => {
    if (!isNavigationIntentComplete(pendingHref, pathname)) return

    endNavigationIntent()
    setPendingHref(null)
  }, [pathname, pendingHref])

  React.useEffect(() => {
    if (!pendingHref) return
    const timeout = window.setTimeout(() => {
      endNavigationIntent()
      setPendingHref(null)
    }, navigationTiming.recoveryTimeoutMs)
    return () => window.clearTimeout(timeout)
  }, [pendingHref])

  React.useEffect(() => {
    if (isReader) {
      document.body.classList.add("reader-active")
    } else {
      document.body.classList.remove("reader-active")
    }

    return () => {
      document.body.classList.remove("reader-active");
    }
  }, [isReader]);

  if (isAdmin) {
    return <>{children}</>
  }

  return (
    <div
      className="flex min-h-dvh bg-background text-text-primary w-full max-w-full"
      onClickCapture={(event) => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
        if (link instanceof HTMLAnchorElement && (!link.target || link.target === "_self") && !link.hasAttribute("download")) {
          rememberNavigationParent(link.href);
        }
      }}
    >
      {!isReader && <div className="paper-grain-overlay" aria-hidden="true" />}
      {!isReader && <StatusBarBlur />}
      <NetworkStatus />

      <AnimatePresence>
        {showNavigationProgress && pendingHref && (
          <motion.div
            key={pendingHref}
            className="fixed left-0 right-0 z-[var(--z-progress)] h-0.5 overflow-hidden bg-border-subtle"
            style={{ top: "var(--safe-top, 0px)" }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : transitions.gentle}
            role="status"
            aria-label="Memuat halaman"
            data-testid="navigation-progress-bar"
          >
            <motion.div
              aria-hidden="true"
              className="h-full w-1/3 bg-accent"
              initial={false}
              animate={reducedMotion ? { x: "100%" } : { x: ["-100%", "300%"] }}
              transition={reducedMotion ? { duration: 0 } : { duration: 1.2, ease: "linear", repeat: Infinity }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <div className={cn(
        "flex-1 flex flex-col min-h-dvh transition-[padding-left] min-w-0 duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none w-full",
        !isReader && (isCollapsed ? "md:pl-19" : "md:pl-19 xl:pl-60")
      )}>
        {!isReader && <TopNav />}
        {!isReader && <DesktopRail pendingHref={pendingHref} />}
        
        <main
          className={cn(
            "flex-1 flex flex-col w-full min-w-0 overflow-x-clip",
            !isReader && "pb-[var(--page-bottom-safe)] md:pb-0"
          )}
        >
          {isReader ? children : <PageTransition>{children}</PageTransition>}
        </main>
      </div>

      {/* A transformed drawer wrapper must never become the dock's containing block. */}
      {mounted && !inert && !isReader && !isLab && createPortal(<BottomDock pendingHref={pendingHref} />, document.body)}
      {!inert && <CommandMenu />}
    </div>
  )
}
