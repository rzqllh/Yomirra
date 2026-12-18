"use client"

import * as React from "react"
import Link from "next/link"
import { Bell, ArrowRight, BookOpen } from "@phosphor-icons/react"
import { useUpdateStore } from "@/shared/store/update-store"
import { useSettingsStore } from "@/shared/store/settings-store"
import { useMounted } from "@/shared/hooks/use-mounted"
import { useUpdateGroups } from "@/shared/hooks/use-update-groups";
import { useUpdateVisibility } from "@/shared/hooks/use-update-visibility"
import { getRelativeTime } from "@/shared/utils/date"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { MangaCover } from "@/components/komik/manga-cover"
import { cn } from "@/shared/utils/cn"
import { spawnHankoPress } from "@/shared/lib/ink-fx"
import { motion, AnimatePresence, useReducedMotion } from "motion/react"

export function UpdatesBell({ className }: { className?: string } = {}) {
  const mounted = useMounted()
  const itemsMap = useUpdateStore((state) => state.items)
  const groups = useUpdateGroups();
  const isVisible = useUpdateVisibility(Boolean(itemsMap && Object.keys(itemsMap).length))
  const unreadCount = useUpdateStore((state) => state.getUnreadCount(isVisible, groups.key))
  const markAllAsSeen = useUpdateStore((state) => state.markAllAsSeen)
  const reducedMotion = useReducedMotion()

  // Subscribe to settings stores for updates notification preferences
  useSettingsStore((state) => state.notifyForAllLibraryItems)
  useSettingsStore((state) => state.mutedMangaKeys)

  const [isOpen, setIsOpen] = React.useState(false)
  const prevCountRef = React.useRef(unreadCount)
  const [isWiggling, setIsWiggling] = React.useState(false)

  React.useEffect(() => {
    if (mounted && unreadCount > prevCountRef.current && !reducedMotion) {
      setIsWiggling(true)
      const timer = setTimeout(() => setIsWiggling(false), 400)
      prevCountRef.current = unreadCount
      return () => clearTimeout(timer)
    }
    prevCountRef.current = unreadCount
  }, [unreadCount, mounted, reducedMotion])

  // Get recent updates sorted by detectedAt and deduplicated by manga key
  const recentUpdates = React.useMemo(() => {
    if (!itemsMap || typeof itemsMap !== "object") return []
    const list = Object.values(itemsMap).filter(
      (item) => Boolean(item && item.sourceId && item.mangaId && item.latestChapterId && !item.error && isVisible(item))
    )

    const sorted = list.sort((a, b) => {
      const timeA = a.detectedAt ? new Date(a.detectedAt).getTime() : 0
      const timeB = b.detectedAt ? new Date(b.detectedAt).getTime() : 0
      return timeB - timeA
    })

    const seenManga = new Set<string>()
    const seenSaved = new Set<string>()
    const deduped: typeof list = []

    for (const item of sorted) {
      const mangaKey = groups.key(item)
      const savedKey = item.savedTitleId

      if (seenManga.has(mangaKey) || (savedKey && seenSaved.has(savedKey))) {
        continue
      }

      seenManga.add(mangaKey)
      if (savedKey) seenSaved.add(savedKey)
      deduped.push(item)
    }

    return deduped.slice(0, 5)
  }, [itemsMap, isVisible, groups])

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open)
    if (open && typeof markAllAsSeen === "function") {
      markAllAsSeen(item => isVisible(item) && recentUpdates.includes(item))
    }
  }

  const displayCount = unreadCount > 99 ? "99+" : unreadCount
  const showBadge = mounted && unreadCount > 0
  const accessibleLabel = showBadge
    ? `Pembaruan, ${unreadCount} belum dibaca`
    : "Pembaruan"

  return (
    <DropdownMenu open={isOpen} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onClick={(event) => spawnHankoPress(event)}
          className={cn(
            "ink-btn ink-btn-icon relative outline-none select-none shrink-0 cursor-pointer",
            className
          )}
          aria-label={accessibleLabel}
        >
          <motion.span
            animate={isWiggling && !reducedMotion ? { rotate: [0, -8, 8, -6, 6, 0] } : { rotate: 0 }}
            transition={{ duration: 0.4, ease: "easeInOut" }}
            className="flex items-center justify-center shrink-0 origin-top"
          >
            <Bell size={20} weight={showBadge ? "fill" : "regular"} className="shrink-0" />
          </motion.span>
          <AnimatePresence>
            {showBadge && (
              <motion.div
                key="badge"
                data-testid="updates-badge"
                aria-hidden="true"
                initial={reducedMotion ? false : { scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={reducedMotion ? undefined : { scale: 0.5, opacity: 0 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="ink-caption ink-caption-sm ink-caption-accent absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full flex items-center justify-center"
              >
                <motion.span
                  key={displayCount}
                  initial={reducedMotion ? false : { scale: 0.8 }}
                  animate={{ scale: 1 }}
                  transition={{ duration: 0.15 }}
                  className="text-2xs font-extrabold leading-none tracking-tight"
                >
                  {displayCount}
                </motion.span>
              </motion.div>
            )}
          </AnimatePresence>
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className="flex w-72 flex-col p-0 z-overlay"
      >
        <div className="koma-clip flex flex-col">
        <div className="halftone-header flex shrink-0 items-center justify-between gap-2 border-b border-ink-primary px-3 py-3">
          <div className="relative z-10 flex min-w-0 items-center gap-1.5">
            <Bell size={16} weight="bold" className="shrink-0 text-accent" />
            <h3 className="text-xs font-extrabold text-text-primary">
              Notifikasi Pembaruan
            </h3>
          </div>
          {recentUpdates.length > 0 && (
            <span className="relative z-10 ink-caption ink-caption-sm shrink-0 whitespace-nowrap">
              {recentUpdates.length} terbaru
            </span>
          )}
        </div>

        {unreadCount > 0 && <DropdownMenuItem onSelect={() => markAllAsSeen(isVisible)} className="min-h-11 justify-center text-sm font-bold text-accent">Tandai semua sudah dilihat</DropdownMenuItem>}
        <div className="min-h-0 max-h-84 overflow-y-auto divide-y divide-ink-hairline py-1">
          {recentUpdates.length === 0 ? (
            <div className="py-8 px-4 text-center flex flex-col items-center justify-center gap-2">
              <BookOpen size={32} weight="duotone" className="text-text-muted/70" />
              <p className="text-xs font-medium text-text-secondary">
                Bab baru dari komik di koleksimu akan muncul di sini.
              </p>
            </div>
          ) : (
            recentUpdates.map((item) => {
              const chapterLabel =
                item.latestChapterTitle ||
                (item.latestChapterNumber ? `Ch. ${item.latestChapterNumber}` : "Chapter baru")
              const relativeTime = item.detectedAt ? getRelativeTime(item.detectedAt) : "Baru saja"
              const targetHref = item.latestChapterId
                ? `/manga/${item.sourceId}/${item.mangaId}/read/${item.latestChapterId}`
                : `/manga/${item.sourceId}/${item.mangaId}`

              const uniqueKey = item.savedTitleId ? `update-${item.savedTitleId}` : `update-${item.sourceId}::${item.mangaId}`

              return (
                <DropdownMenuItem asChild key={uniqueKey}>
                  <Link
                    href={targetHref}
                    onClick={() => setIsOpen(false)}
                    className="flex items-center gap-3 px-3.5 py-2.5 rounded-md hover:bg-surface-hover focus:bg-surface-hover transition-colors cursor-pointer group outline-none"
                  >
                    <div className="relative w-10 h-14 rounded-sm overflow-hidden bg-surface-base shrink-0 border border-ink-primary shadow-ink-sm">
                      <MangaCover
                        src={item.coverUrl}
                        alt={item.mangaTitle}
                        iconSize={16}
                        imageClassName="object-cover w-full h-full"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-extrabold text-text-primary line-clamp-2 wrap-anywhere group-hover:text-accent transition-colors">
                        {item.mangaTitle || item.mangaId}
                      </p>
                      <p className="text-2xs font-bold text-text-secondary truncate mt-0.5">
                        {chapterLabel}
                      </p>
                      <p className="text-2xs text-text-muted mt-0.5">
                        {relativeTime}
                      </p>
                    </div>
                  </Link>
                </DropdownMenuItem>
              )
            })
          )}
        </div>

        <DropdownMenuSeparator className="m-0 bg-ink-hairline" />

        <div className="shrink-0 p-2 bg-surface-muted">
          <DropdownMenuItem asChild>
            <Link
              href="/updates"
              onClick={() => setIsOpen(false)}
              className="ink-btn ink-btn-sm ink-btn-secondary w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-extrabold cursor-pointer outline-none"
            >
              <span>Tampilkan semua notifikasi</span>
              <ArrowRight size={14} weight="bold" />
            </Link>
          </DropdownMenuItem>
        </div>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
