"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useEffect, useRef, useState, type CSSProperties } from "react"
import { useMotionValueEvent, useScroll } from "motion/react"
import { DOCK_NAV_ITEMS, SEARCH_ITEM } from "@/shared/config/nav"
import { cn } from "@/shared/utils/cn"
import { useSearchFilterStore } from "@/shared/store/search-filter-store"
import { useSettingsStore } from "@/shared/store/settings-store"
import { Icon } from "@/components/ui/icon"
import { beginNavigationIntent, getNavigationPathname } from "@/shared/lib/navigation-intent"
import { useDockSpring } from "./use-dock-spring"

export function BottomDock({ pendingHref }: { pendingHref?: string | null }) {
  const pathname = usePathname()
  const path = pendingHref ? getNavigationPathname(pendingHref) : pathname
  const side = useSettingsStore(state => state.searchDockPosition)
  const isCurrent = (href: string) => path === href || path?.startsWith(href + "/")
  const { scrollY } = useScroll()
  const [compact, setCompact] = useState(false)
  const last = useRef(0)
  const frame = useRef<HTMLElement>(null)
  const { rail, pill, handlers, suppressClickRef } = useDockSpring(path, compact)

  useEffect(() => {
    if (typeof window === "undefined") return
    const viewport = window.visualViewport
    if (!viewport) return
    const syncKeyboard = () => {
      const editing = document.activeElement?.matches("input:not([type=range]),textarea,[contenteditable=true]")
      const keyboardOpen = editing && viewport.scale === 1 && viewport.height < window.innerHeight * 0.75
      frame.current?.toggleAttribute("data-keyboard-open", Boolean(keyboardOpen))
    }
    let focusFrame = 0
    const afterFocus = () => {
      cancelAnimationFrame(focusFrame)
      focusFrame = requestAnimationFrame(syncKeyboard)
    }
    syncKeyboard()
    window.addEventListener("resize", syncKeyboard)
    viewport.addEventListener("resize", syncKeyboard)
    viewport.addEventListener("scroll", syncKeyboard)
    window.addEventListener("pageshow", syncKeyboard)
    document.addEventListener("focusin", syncKeyboard)
    document.addEventListener("focusout", afterFocus)
    return () => {
      cancelAnimationFrame(focusFrame)
      window.removeEventListener("resize", syncKeyboard)
      viewport.removeEventListener("resize", syncKeyboard)
      viewport.removeEventListener("scroll", syncKeyboard)
      window.removeEventListener("pageshow", syncKeyboard)
      document.removeEventListener("focusin", syncKeyboard)
      document.removeEventListener("focusout", afterFocus)
    }
  }, [])

  useMotionValueEvent(scrollY, "change", y => {
    if (typeof window === "undefined") return
    const bottom = document.documentElement.scrollHeight - window.innerHeight
    if (y <= 16 || y >= bottom - 16) setCompact(false)
    else if (Math.abs(y - last.current) < 6) return
    else if (y < last.current) setCompact(false)
    else if (y > 72 && y > last.current) setCompact(true)
    last.current = y
  })

  return (
    <nav
      ref={frame}
      aria-label="Navigasi utama"
      className="yomirra-dock-frame pointer-events-none fixed inset-x-0 bottom-0 w-full md:hidden"
      data-compact={compact}
      data-search-side={side}
      onPointerDownCapture={() => { suppressClickRef.current = false }}
      onClickCapture={event => {
        if (compact) setCompact(false)
        if (suppressClickRef.current && event.detail > 0) {
          event.preventDefault()
          event.stopPropagation()
          suppressClickRef.current = false
          setCompact(false)
        }
      }}
    >
      <div className="dock-pair pointer-events-auto mx-auto flex w-fit items-center">
        <div ref={rail} {...handlers} style={{ "--other-tabs": DOCK_NAV_ITEMS.length - 1 } as CSSProperties} className="yomirra-dock-surface dock-rail">
          <span aria-hidden="true" className="yomirra-chrome yomirra-dock-glass" />
          <span ref={pill} aria-hidden="true" className="yomirra-dock-indicator" />
          {DOCK_NAV_ITEMS.map(item => {
            const active = isCurrent(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                draggable={false}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  if (active || !beginNavigationIntent(item.href)) event.preventDefault()
                }}
                className={cn("dock-tab relative z-10 flex shrink-0 items-center justify-center rounded-full",
                  active ? "dock-current h-11" : "size-11")}
              >
                <Icon icon={item.icon} size={21} weight={active ? "fill" : "regular"} className={active ? "text-accent-on" : "text-text-muted"} />
                {active && !compact && <span className="whitespace-nowrap text-xs font-extrabold text-accent-on">{item.label}</span>}
              </Link>
            )
          })}
        </div>
        <Link
          href={SEARCH_ITEM.href}
          title={SEARCH_ITEM.label}
          aria-label={SEARCH_ITEM.label}
          aria-current={isCurrent(SEARCH_ITEM.href) ? "page" : undefined}
          className="yomirra-dock-surface search-orb"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            if (isCurrent(SEARCH_ITEM.href) || !beginNavigationIntent(SEARCH_ITEM.href)) {
              event.preventDefault()
              return
            }
            useSearchFilterStore.getState().resetFilters()
          }}
        >
          <span aria-hidden="true" className="yomirra-chrome yomirra-dock-glass" />
          <Icon icon={SEARCH_ITEM.icon} className="relative z-10" size={23} weight="bold" />
        </Link>
      </div>
    </nav>
  )
}
