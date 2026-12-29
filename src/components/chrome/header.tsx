"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Books, CalendarBlank, CaretLeft, Compass, Download, Fire, Gear, HardDrives, House, MagnifyingGlass, Question, UserCircle } from "@phosphor-icons/react"
import { motion, useMotionValueEvent, useReducedMotion, useScroll } from "motion/react"
import { Button } from "@/components/ui/button"
import { navigationLabels } from "./navigation-labels"
import { useSearchAnchorPastHeader } from "./use-search-anchor-past-header"
import { IconButton } from "@/components/ui/icon-button"
import { HeaderActions } from "./header-actions"
import { cn } from "@/shared/utils/cn"
import { transitions } from "@/shared/lib/motion/tokens"
import { hasNavigationParent } from "@/shared/lib/navigation-intent"

export interface PageHeaderProps {
  /** Main section title */
  title: string
  /** Section description or subtitle */
  description?: React.ReactNode
  /** Canonical alias for description */
  subtitle?: React.ReactNode
  /** Section icon element */
  icon?: React.ReactNode
  /** Show back button on mobile header */
  showBack?: boolean
  /** Fallback destination when browser history is unavailable. */
  backHref?: string
  /** Navigate directly to backHref when the page provides a parent control. */
  backBehavior?: "history" | "parent"
  /** Mobile header action elements (buttons, links, triggers; defaults to <HeaderActions />) */
  actions?: React.ReactNode
  /** Optional custom action elements for desktop header banner (e.g. filter buttons, refresh) */
  desktopActions?: React.ReactNode
  /** Compositional meta elements (counters, badges, filters status) */
  meta?: React.ReactNode
  /** Header behavior mode: standard (title always visible) or detail (title collapses on top) */
  mode?: "standard" | "detail"
  /** Mobile header background variant */
  variant?: "transparent" | "glass" | "auto"
  /** Hero-title element observed in detail mode before showing the sticky title */
  detailTitleAnchorId?: string
  /** Hero-search element observed in home mode before morphing the title into sticky search pill */
  heroSearchAnchorId?: string
  mobileTitleAlignment?: "start" | "center"
  /** Hide desktop banner when desktop has separate editorial header (e.g. Beranda) */
  hideDesktop?: boolean
  /** Compact desktop controls and semantic heading for destination layouts. */
  desktopPresentation?: "banner" | "compact"
  /** Use content when the page already supplies its primary heading. */
  headingOwner?: "header" | "content"
  /** Outer wrapper className override */
  className?: string
}

/**
 * Canonical Section / Destination Page Header for Yomirra.
 * Encapsulates responsive mobile navigation bar and desktop hero section title.
 */
export function PageHeader({
  title,
  description,
  subtitle,
  icon,
  showBack = false,
  backHref,
  backBehavior = "history",
  actions = <HeaderActions />,
  desktopActions,
  meta,
  mode = "standard",
  variant = "auto",
  detailTitleAnchorId,
  heroSearchAnchorId,
  mobileTitleAlignment = "start",
  hideDesktop = false,
  desktopPresentation = "banner",
  headingOwner = "header",
  className,
}: PageHeaderProps) {
  const router = useRouter()
  const shouldReduceMotion = useReducedMotion()
  const [isScrolled, setIsScrolled] = React.useState(false)
  const [detailTitleVisible, setDetailTitleVisible] = React.useState(false)
  const headerRef = React.useRef<HTMLElement>(null)
  const heroSearchPast = useSearchAnchorPastHeader(heroSearchAnchorId, 56, headerRef)
  const sub = subtitle ?? description

  const { scrollY } = useScroll()
  useMotionValueEvent(scrollY, "change", (value) => setIsScrolled(value > 12))

  React.useEffect(() => {
    if (mode !== "detail") {
      setDetailTitleVisible(false)
      return
    }

    const desktopAnchor = document.getElementById("manga-detail-title-desktop")
    const mobileAnchor = detailTitleAnchorId
      ? document.getElementById(detailTitleAnchorId)
      : null

    const anchors = [desktopAnchor, mobileAnchor].filter(Boolean) as HTMLElement[]
    if (anchors.length === 0 || typeof IntersectionObserver === "undefined") {
      setDetailTitleVisible(false)
      return
    }

    // A breakpoint can switch the active title before WebKit reports an intersection.
    // Use the current geometry, not a queued entry from the previous layout.
    const updateTitle = () => {
      const anchor = window.innerWidth >= 768 ? desktopAnchor : mobileAnchor
      const rect = anchor?.getBoundingClientRect()
      setDetailTitleVisible(Boolean(rect && rect.height > 0 && rect.bottom <= 56))
    }
    const observer = new IntersectionObserver(updateTitle, {
      threshold: 0,
      rootMargin: "-56px 0px 0px 0px",
    })
    anchors.forEach((a) => observer.observe(a))
    window.addEventListener("resize", updateTitle)
    updateTitle()
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", updateTitle)
    }
  }, [detailTitleAnchorId, mode])

  const handleBack = () => {
    if (backBehavior === "history" && typeof window !== "undefined" && window.history.length > 1 && (!backHref || hasNavigationParent(backHref))) {
      // Prefer the browser history entry so Back/Forward keeps native scroll
      // restoration. Reader routes now replace their detail slot, so the
      // previous entry is the logical parent instead of a stale reader page.
      router.back()
      return
    }

    if (backHref) {
      router.replace(backHref)
      return
    }

    router.replace("/")
  }

  // Glass reacts to scroll, while detail-title visibility is tied to the actual
  // hero title leaving the viewport rather than a viewport-specific magic number.
  const compact = desktopPresentation === "compact"
  const DesktopTitle = headingOwner === "header" ? "h1" : "p"
  const MobileTitle = compact || hideDesktop || headingOwner === "content" ? "p" : "h2"
  const isTitleVisible = mode === "detail" ? detailTitleVisible : true
  const isGlass =
    variant === "glass" ||
    (variant === "auto" && isScrolled)
  const isTransparent = variant === "transparent" || (mode === "detail" && !isGlass)
  const showSearchPill = Boolean(heroSearchAnchorId && heroSearchPast)
  const centerMobileTitle = mobileTitleAlignment === "center" && !showSearchPill

  return (
    <>
      <header
        ref={headerRef}
        className={cn(
          "mobile-page-header md:hidden fixed left-0 right-0 flex w-full flex-col justify-end px-4 pb-2 duration-200 ease-out motion-reduce:transition-none pointer-events-none",
          isGlass && "ink-topbar border-x-0 border-t-0 rounded-none",
          !isGlass && !isTransparent && "bg-surface-base",
          isTransparent && "bg-transparent border-transparent shadow-none backdrop-blur-none",
          className
        )}
      >
        <div className={cn("items-center w-full pointer-events-auto h-11", centerMobileTitle ? "grid grid-cols-3" : "flex justify-between")}>
          <div className={cn("grid flex-1 min-w-0 items-center", centerMobileTitle && "col-start-2")}>
            {showSearchPill ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={
                  shouldReduceMotion
                    ? { duration: 0 }
                    : transitions.layout
                }
                className="col-start-1 row-start-1 min-w-0 pr-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("open-command-menu"))
                  }}
                  className="ink-input-wrap w-full justify-start text-xs font-semibold text-text-muted hover:text-text-primary cursor-pointer outline-none select-none"
                  aria-label="Cari komik"
                >
                  <MagnifyingGlass
                    size={16}
                    weight="regular"
                    className="text-text-muted shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate">Cari komik…</span>
                </button>
              </motion.div>
            ) : (
              <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2.5">
                {showBack ? (
                  <IconButton
                    type="button"
                    onClick={handleBack}
                    variant="surface"
                    className="shrink-0"
                    aria-label="Kembali"
                  >
                    <CaretLeft size={20} weight="regular" />
                  </IconButton>
                ) : (
                  icon && (
                    <div aria-hidden="true" className="thought-stamp flex size-11 items-center justify-center shrink-0 select-none">
                      {icon}
                    </div>
                  )
                )}

                <div
                  aria-hidden={!isTitleVisible || undefined}
                  className={cn(
                    "flex flex-col min-w-0 flex-1 transition duration-200 ease-out motion-reduce:transition-none",
                    !isTitleVisible
                      ? "invisible opacity-0 pointer-events-none -translate-y-1"
                      : "opacity-100 translate-y-0"
                  )}
                >
                  <div className={cn("flex items-center gap-2 min-w-0", centerMobileTitle && "justify-center")}>
                    <MobileTitle title={title} className="text-sm sm:text-base font-bold tracking-tight text-text-primary truncate select-none">
                      {title}
                    </MobileTitle>
                    {meta && (
                      <div className="shrink-0 inline-flex items-center text-xs font-bold text-text-muted">
                        {meta}
                      </div>
                    )}
                  </div>
                  {sub && (
                    <p title={typeof sub === "string" ? sub : undefined} className="text-xs font-medium text-text-secondary truncate leading-snug mt-0.5 select-none">
                      {sub}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {actions && (
            <div
              className={cn(
                "flex items-center gap-2 shrink-0",
                centerMobileTitle ? "col-start-3 justify-self-end" : "ml-2"
              )}
            >
              {actions}
            </div>
          )}
        </div>
      </header>

      {headingOwner === "header" && (hideDesktop || compact) && (
        <h1 className="sr-only text-text-primary">{title}</h1>
      )}

      {(compact || hideDesktop || mode === "detail") && ((compact && showBack) || desktopActions != null) && (
        <div className="hidden w-full items-center gap-3 md:flex">
          {compact && showBack && (
            <Button type="button" variant="ghost" size="sm" onClick={handleBack}>
              <CaretLeft aria-hidden="true" />
              Kembali
            </Button>
          )}
          {desktopActions != null && <div className="ml-auto">{desktopActions}</div>}
        </div>
      )}

      {mode !== "detail" && !hideDesktop && !compact && (
        <div
          className={cn(
            "hidden md:block relative border-b border-ink-primary px-0 pt-1 pb-4 mb-5",
            className
          )}
        >
          <div className="relative flex items-center justify-between gap-6">
            <div className="flex items-center gap-4 flex-1 min-w-0">
              {icon && (
                <div className="thought-stamp shrink-0 p-3">
                  {icon}
                </div>
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-3">
                  <DesktopTitle title={title} className="font-display text-2xl lg:text-3xl font-extrabold tracking-tight text-text-primary truncate">
                    {title}
                  </DesktopTitle>
                  {meta && (
                    <div className="ink-caption shrink-0">
                      {meta}
                    </div>
                  )}
                </div>
                {sub && (
                  <p title={typeof sub === "string" ? sub : undefined} className="text-text-secondary mt-1 text-sm max-w-2xl leading-relaxed">
                    {sub}
                  </p>
                )}
              </div>
            </div>
            {desktopActions && <div className="shrink-0">{desktopActions}</div>}
          </div>
        </div>
      )}
    </>
  )
}


/** Shared destination headers, including loading states. */
const destinationHeaders = {
  home: { title: navigationLabels.home, subtitle: "Bacaan dan sorotan", Icon: House },
  search: { title: navigationLabels.search, subtitle: "Judul dan kreator", Icon: MagnifyingGlass },
  library: { title: navigationLabels.library, subtitle: "Katalog pilihanmu", Icon: Compass },
  bookmark: { title: navigationLabels.bookmark, subtitle: "Bacaan dan koleksi", Icon: Books },
  popular: { title: navigationLabels.popular, subtitle: "Peringkat dan tren", Icon: Fire },
  sources: { title: navigationLabels.sources, subtitle: "Pilihan untuk Jelajah", Icon: HardDrives },
  settings: { title: navigationLabels.settings, subtitle: "Akun dan preferensi", Icon: Gear },
  downloads: { title: navigationLabels.downloads, subtitle: "Bacaan offline", Icon: Download },
  account: { title: navigationLabels.account, subtitle: "Data bacaanmu", Icon: UserCircle, showBack: true, backHref: "/settings" },
  updates: { title: navigationLabels.updates, subtitle: "Perkiraan rilis", Icon: CalendarBlank, showBack: true, backHref: "/bookmark" },
  help: { title: navigationLabels.help, subtitle: "Panduan membaca", Icon: Question, showBack: true, backHref: "/" },
} satisfies Record<string, {
  title: string
  subtitle: string
  Icon: typeof MagnifyingGlass
  showBack?: boolean
  backHref?: string
}>

type Destination = keyof typeof destinationHeaders

export function DestinationHeader({
  destination,
  ...props
}: Omit<PageHeaderProps, "title" | "subtitle" | "description" | "icon" | "hideDesktop"> & {
  destination: Destination
}) {
  const { Icon, ...preset } = destinationHeaders[destination]
  return <PageHeader desktopPresentation="compact" {...preset} {...props} icon={<Icon size={24} weight="regular" />} />
}
