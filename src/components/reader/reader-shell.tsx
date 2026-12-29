"use client";
import { BOOKMARK_SUGGESTION_EVENT, bookmarkSuggestionKey, dismissBookmarkSuggestion, takeBookmarkSuggestion } from "@/shared/lib/bookmark-suggestion";
import { ReaderPageScrubber } from "./reader-page-scrubber";

import * as React from "react"
import { useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import { useReaderStore, useEffectiveReaderPreferences } from "@/shared/store/reader-store"
import { CaretDoubleLeft, Gear, CaretDoubleRight, List, CaretUp, BookmarkSimple, ArrowLeft, House, Swap } from "@phosphor-icons/react"
import { useLibraryStore } from "@/shared/store/library-store"
import { useIncognitoStore } from "@/shared/store/incognito-store"
import { cn } from "@/shared/utils/cn"
import { motion, AnimatePresence, useReducedMotion } from "motion/react"
import { transitions } from "@/shared/lib/motion/tokens"

import { getMangaDetailHref } from "@/shared/lib/routes"
import { getReaderChapterHref, getReaderReturnTo, isSavedReaderReturnTo } from "./reader-navigation"
import { Chapter } from "@/shared/types/source"
import type { ChapterIssue } from "@/shared/lib/sources/chapter-validator"
import dynamic from "next/dynamic"

const ReaderSettingsDrawer = dynamic(() => import("./reader-settings-drawer").then(mod => mod.ReaderSettingsDrawer), {
  ssr: false,
})

const ReaderChapterDrawer = dynamic(() => import("./reader-chapter-drawer").then(mod => mod.ReaderChapterDrawer), {
  ssr: false,
})

import { StatusBarBlur } from "@/components/ui/status-bar-blur"
import { toast } from "@/shared/lib/notify"
import { useReaderGesture } from "@/shared/hooks/use-reader-gesture"
import { useReaderDockGate } from "@/shared/hooks/use-reader-dock-gate"
import { useMounted } from "@/shared/hooks/use-mounted"
import { useMediaQuery } from "@/shared/hooks/use-media-query"
import { beginNavigationIntent, hasNavigationParent } from "@/shared/lib/navigation-intent"

interface ReaderShellProps {
  children: React.ReactNode
  isNsfw?: boolean
  mangaTitle?: string
  coverUrl?: string
  chapterTitle?: string
  pageCount?: number
  currentChapterId?: string
  sourceId: string
  mangaId: string
  chapters?: Chapter[]
  issues?: ReadonlyMap<string, ChapterIssue>
  nextWarning?: React.ReactNode
  format?: string
  onOpenMirrors?: () => void
  readingMode?: "vertical" | "paged"
}

export function ReaderShell({
  children,
  mangaTitle,
  coverUrl,
  isNsfw,
  chapterTitle = "Chapter",
  pageCount,
  sourceId,
  mangaId,
  chapters,
  issues,
  nextWarning,
  currentChapterId,
  format,
  onOpenMirrors,
  readingMode,
}: ReaderShellProps) {
  const router = useRouter()
  const isMounted = useMounted()
  const prefersReducedMotion = useReducedMotion()
  const reducedMotion = !isMounted || prefersReducedMotion
  const isOverlayVisible = useReaderStore(state => state.isOverlayVisible);
  const isDesktopPanelOpen = useReaderStore(state => state.isDesktopPanelOpen);
  const toggleDesktopPanel = useReaderStore(state => state.toggleDesktopPanel);
  const toggleOverlay = useReaderStore(state => state.toggleOverlay);
  const setOverlayVisible = useReaderStore(state => state.setOverlayVisible);
  const pageNavigation = useReaderStore(state => state.pageNavigation);
  const preferences = useEffectiveReaderPreferences(sourceId, mangaId);
  const [isDrawerOpen, setIsDrawerOpen] = React.useState(false)
  const [isChapterDrawerOpen, setIsChapterDrawerOpen] = React.useState(false)
  const [showBackToTop, setShowBackToTop] = React.useState(false)
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const readerRoot=React.useRef<HTMLDivElement>(null);
  const {endVisible,dockAwaitingTap}=useReaderDockGate(readerRoot,`${sourceId}::${mangaId}::${currentChapterId??""}`,readingMode ?? preferences.readingMode);
  const dockAllowed=!endVisible&&(!dockAwaitingTap||preferences.toolbarBehavior==="always-visible");
  const showDock=isOverlayVisible&&dockAllowed;
  const warningId = React.useId();
  const atPagedWarning = !!nextWarning && pageNavigation?.mode === "paged" &&
    pageNavigation.key === `${sourceId}::${mangaId}::${currentChapterId}` &&
    pageNavigation.index === pageNavigation.total - 1;
  // Reveal the warning once at the end, leaving the reader free to hide the dock again.
  React.useEffect(() => {
    if (atPagedWarning) setOverlayVisible(true);
  }, [atPagedWarning, setOverlayVisible]);

  const isScrubbingRef = React.useRef(false);
  const scrubbingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleScrubbingChange = React.useCallback((isScrubbing: boolean) => {
    if (scrubbingTimerRef.current) {
      clearTimeout(scrubbingTimerRef.current);
      scrubbingTimerRef.current = null;
    }

    if (isScrubbing) {
      isScrubbingRef.current = true;
    } else {
      // Grace period to allow smooth-scroll inertia and frame settlement
      scrubbingTimerRef.current = setTimeout(() => {
        isScrubbingRef.current = false;
      }, 600);
    }
  }, []);

  React.useEffect(() => {
    return () => {
      if (scrubbingTimerRef.current) {
        clearTimeout(scrubbingTimerRef.current);
      }
    };
  }, []);
  React.useEffect(()=>{
    const release=()=>{if(isScrubbingRef.current)handleScrubbingChange(false);};
    window.addEventListener("pointerup",release);
    window.addEventListener("pointercancel",release);
    window.addEventListener("blur",release);
    return()=>{window.removeEventListener("pointerup",release);window.removeEventListener("pointercancel",release);window.removeEventListener("blur",release);};
  },[handleScrubbingChange]);


  const chapterIndex = chapters?.findIndex(c => c.id === currentChapterId) ?? -1;
  let prevChapterId: string | undefined;
  let nextChapterId: string | undefined;

  if (chapterIndex !== -1 && chapters) {
    if (chapterIndex < chapters.length - 1) {
      prevChapterId = chapters[chapterIndex + 1].id;
    }
    if (chapterIndex > 0) {
      nextChapterId = chapters[chapterIndex - 1].id;
    }
  }

  const incognito = useIncognitoStore(state => state.incognitoActive)
  const rawIsSaved = useLibraryStore((state) => state.isInLibrary(sourceId, mangaId))
  const isSaved = isMounted ? rawIsSaved : false
  const toggleLibrary = useLibraryStore((state) => state.toggleLibrary)

  const handleBack = (e: React.MouseEvent) => {
    e.stopPropagation()
    const returnTo = getReaderReturnTo()
    if (isSavedReaderReturnTo(returnTo) && hasNavigationParent(returnTo)) {
      router.back()
      return
    }
    const href = getMangaDetailHref(sourceId, mangaId, returnTo)
    if (beginNavigationIntent(href, "replace")) router.replace(href)
  }

  const getResolvedCoverUrl = React.useCallback(() => {
    if (coverUrl) return coverUrl;
    const existing = useLibraryStore.getState().items[`${sourceId}::${mangaId}`];
    return existing?.coverUrl || "";
  }, [coverUrl, sourceId, mangaId]);

  const bookmarkToastId = `bookmark-toggle-${sourceId}-${mangaId}`
  const handleToggleBookmark = (e: React.MouseEvent) => {
    e.stopPropagation()
    const wasInLibrary = useLibraryStore.getState().isInLibrary(sourceId, mangaId)
    toggleLibrary({
      sourceId,
      mangaId,
      title: mangaTitle || chapterTitle.split(" - ")[0] || "Komik",
      coverUrl: getResolvedCoverUrl(),
      isNsfw,
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    if (wasInLibrary) {
      toast.info("Dihapus dari Library", { id: bookmarkToastId, description: mangaTitle || "Komik ini", duration: 3000 })
    } else {
      toast.success("Disimpan ke Library", { id: bookmarkToastId, description: mangaTitle || "Komik ini", duration: 3000 })
    }
  }

  const measureReaderDock = React.useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof document === "undefined") return;
    const update = () => {
      const height = node.getBoundingClientRect().height;
      if (height > 0) document.body.style.setProperty("--reader-toast-inset", `${Math.ceil(height + 12)}px`);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      document.body.style.removeProperty("--reader-toast-inset");
    };
  }, []);

  const { resolvedTheme } = useTheme();
  const isLightReader =
    preferences.background === "mist" ||
    (preferences.background === "system" && resolvedTheme === "light");


  React.useEffect(() => {
    const id = bookmarkSuggestionKey(sourceId, mangaId);
    if (!isMounted) return;
    if (incognito) { toast.dismiss?.(id); return; }
    if (isSaved) { dismissBookmarkSuggestion(sourceId, mangaId); toast.dismiss?.(id); return; }
    const showSuggestion = () => {
      if (useLibraryStore.getState().isInLibrary(sourceId, mangaId) || !takeBookmarkSuggestion(sourceId, mangaId)) return;
      toast.info("Simpan bacaan ini ke Library?", {
        id, description: "Kamu sudah membaca lebih dari 3 chapter. Simpan judul ini supaya mudah dilanjutkan.", duration: 8_000,
        action: { label: "Simpan", onClick: () => {
          if (useLibraryStore.getState().isInLibrary(sourceId, mangaId)) return;
          toggleLibrary({ sourceId, mangaId, title: mangaTitle || "Komik", coverUrl: getResolvedCoverUrl(), isNsfw, addedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
          toast.success("Disimpan ke Library", { description: mangaTitle || "Komik ini" });
        } },
      });
    };
    showSuggestion();
    window.addEventListener(BOOKMARK_SUGGESTION_EVENT, showSuggestion);
    return () => window.removeEventListener(BOOKMARK_SUGGESTION_EVENT, showSuggestion);
  }, [isMounted, isSaved, incognito, sourceId, mangaId, mangaTitle, isNsfw, toggleLibrary, getResolvedCoverUrl]);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable=true],[role=dialog]") || document.querySelector("[role=dialog][aria-modal=true]")) return;

      if (e.key === 'Escape' || e.key === 'm' || e.key === 'M') {
        toggleOverlay();
      } else if (e.key === 'f' || e.key === 'F') {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleOverlay]);

  // Wake Lock API
  React.useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;
    let pending = false;
    let disposed = false;

    const requestWakeLock = async () => {
      if (!navigator.wakeLock || preferences.keepScreenAwake === false || document.hidden || pending || (wakeLock && !wakeLock.released)) return;
      pending = true;
      try {
        const requested = await navigator.wakeLock.request('screen');
        if (disposed || document.hidden) {
          await requested.release();
        } else {
          wakeLock = requested;
        }
      } catch (err) {
        console.warn('Wake Lock error:', err);
      } finally {
        pending = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void requestWakeLock();
    };

    void requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      if (wakeLock && !wakeLock.released) wakeLock.release().catch(console.warn);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [preferences.keepScreenAwake]);

  // Actual readers own their horizontal tap zones; shell handles only
  // fallback content. A single physical tap must never toggle twice.
  useReaderGesture(readerRoot);

  React.useEffect(() => {
    let frame:number|null=null;
    let lastScrollY=Math.max(0,window.scrollY);
    let distance=0;
    const handleScroll=()=>{
      if(frame!==null)return;
      frame=window.requestAnimationFrame(()=>{
        frame=null;
        const y=Math.max(0,window.scrollY),delta=y-lastScrollY;
        lastScrollY=y;
        setShowBackToTop(y>1200);
        // Slider focus alone is not an active scrub; programmatic resume also preserves chrome.
        if(isScrubbingRef.current||useReaderStore.getState().isRestoringScroll||preferences.toolbarBehavior==="always-visible"){
          distance=0;return;
        }
        distance+=Math.abs(delta);
        if(distance>=60){setOverlayVisible(false);distance=0;}
      });
    };
    // Explicit show intent wins over scroll events already queued before it.
    // Snapshot the current position synchronously; later genuine movement can
    // still hide the chrome normally.
    const unsubscribe=useReaderStore.subscribe((state,prior)=>{
      if((state.isOverlayVisible&&!prior.isOverlayVisible)||(prior.isRestoringScroll&&!state.isRestoringScroll)){
        if(frame!==null)window.cancelAnimationFrame(frame);
        frame=null;distance=0;lastScrollY=Math.max(0,window.scrollY);
        setShowBackToTop(lastScrollY>1200);
      }
    });
    window.addEventListener("scroll",handleScroll,{passive:true});
    return()=>{unsubscribe();window.removeEventListener("scroll",handleScroll);if(frame!==null)window.cancelAnimationFrame(frame);};
  },[setOverlayVisible,preferences.toolbarBehavior,currentChapterId]);

  return (
    <>
    <div
      ref={readerRoot}
      className={cn(
        "reader-canvas reader-contrast-scope relative min-h-screen w-full duration-150",
        isDesktopPanelOpen && "md:pr-80",
        isLightReader ? "light" : "dark"
      )}
      data-canvas={preferences.background}
    >
      {/* Compact Transparent Status Bar Blur Layer (Locked precisely to safe-top notch with zero bleed) */}
      <StatusBarBlur className={cn(isDesktopPanelOpen && "md:right-80")} />

      {/* Top Overlay (Option A: Back + Info + Bookmark with Spring Animation & High Contrast) */}
      <AnimatePresence>
        {isOverlayVisible && (
          <motion.div
            key="reader-top-overlay"
            initial={reducedMotion ? false : { y: -80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { y: -80, opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : transitions.smooth}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.2, bottom: 0 }}
            onDragEnd={(e, info) => {
              if (info.offset.y < -20 || info.velocity.y < -200) {
                setOverlayVisible(false);
              }
            }}
            className={cn(
              "fixed top-0 left-0 right-0 z-[var(--z-reader-dock)] pointer-events-none touch-none",
              isDesktopPanelOpen ? "md:right-80" : ""
            )}
          >
            <div className="w-full pt-[calc(var(--safe-top)+10px)] pb-3 px-3 flex items-center justify-center pointer-events-none">
              <header
                className={cn(
                  "pointer-events-auto relative overflow-hidden border border-border-glass reader-chrome-surface grid grid-cols-[92px_minmax(0,1fr)_92px] items-center w-full max-w-lg md:max-w-2xl min-h-14 sm:min-h-15 px-1.5 sm:px-3 rounded-2xl transition-colors duration-200 text-text-primary bg-surface-overlay shadow-none"
                )}
              >
                {/* Left Cluster: Back to Detail + Home Navigation */}
                <div className="flex items-center gap-1 shrink-0">
                  <motion.button
                    aria-label="Kembali ke detail komik"
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className="yomirra-chrome-control reader-chrome-control flex size-11 items-center justify-center rounded-xl text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={handleBack}
                  >
                    <ArrowLeft size={18} weight="regular" />
                  </motion.button>

                  <motion.button
                    aria-label="Kembali ke Beranda"
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className="yomirra-chrome-control reader-chrome-control flex size-11 items-center justify-center rounded-xl text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (beginNavigationIntent("/", "replace")) router.replace("/");
                    }}
                  >
                    <House size={18} weight="regular" />
                  </motion.button>
                </div>

                {/* Center Cluster: Mathematically & Visually Centered Manga & Chapter Hierarchy */}
                <div className="flex flex-col items-center justify-center px-1.5 min-w-0 select-none text-center overflow-hidden">
                  <span
                    className="reader-chrome-muted text-xs font-medium text-text-muted truncate w-full max-w-full text-center leading-tight tracking-tight"
                    title={mangaTitle || chapterTitle}
                  >
                    {mangaTitle || chapterTitle}
                  </span>
                  {mangaTitle && chapterTitle ? (
                    <span
                      className="reader-chrome-primary text-xs sm:text-sm font-bold text-text-primary truncate w-full max-w-full text-center mt-0.5 leading-tight tracking-tight"
                      title={chapterTitle}
                    >
                      {chapterTitle}
                    </span>
                  ) : pageCount ? (
                    <span
                      className="reader-chrome-muted text-xs font-semibold text-text-muted truncate w-full max-w-full text-center mt-0.5 leading-tight tracking-tight"
                      title={`${pageCount} halaman`}
                    >
                      {pageCount} halaman
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center justify-end gap-1 shrink-0">
                  {onOpenMirrors && (
                    <button type="button" aria-label="Lihat sumber di detail komik"
                      onClick={onOpenMirrors}
                      className="yomirra-chrome-control reader-chrome-control flex size-11 shrink-0 items-center justify-center rounded-xl text-text-muted hover:text-text-primary hover:bg-surface-hover/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                      <Swap size={18} aria-hidden="true" />
                    </button>
                  )}
                  <motion.button
                    aria-label={isSaved ? "Hapus dari Library" : "Simpan ke Library"}
                    aria-pressed={isSaved}
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className={cn(
                      "yomirra-chrome-control reader-chrome-control flex size-11 items-center justify-center rounded-xl transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      isSaved
                        ? "bg-accent text-accent-on border-accent shadow-xs"
                        : "text-text-muted hover:text-text-primary hover:bg-surface-hover/80 "
                    )}
                    onClick={handleToggleBookmark}
                  >
                    <motion.div
                      key={isSaved ? "saved" : "unsaved"}
                      initial={reducedMotion ? false : { scale: 0.5, opacity: 0, rotate: -30 }}
                      animate={{ scale: 1, opacity: 1, rotate: 0 }}
                      transition={reducedMotion ? { duration: 0 } : transitions.snappy}
                      className="flex items-center justify-center"
                    >
                      <BookmarkSimple size={18} weight={isSaved ? "fill" : "regular"} />
                    </motion.div>
                  </motion.button>
                </div>
              </header>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* End card owns bottom navigation; unmount immediately while visible. */}
      {dockAllowed && <AnimatePresence>
        {showDock && (
          <motion.div
            key="reader-bottom-overlay"
            ref={measureReaderDock}
            initial={reducedMotion ? false : { y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { y: 80, opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : transitions.smooth}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.2 }}
            onDragEnd={(e, info) => {
              if (info.offset.y > 20 || info.velocity.y > 200) {
                setOverlayVisible(false);
              }
            }}
            className={cn(
              "yomirra-dock-frame fixed bottom-0 left-0 right-0 z-[var(--z-reader-dock)] pointer-events-none touch-none",
              isDesktopPanelOpen ? "md:right-[calc(320px)]" : ""
            )}
          >
            <div className="w-full flex flex-col items-center gap-3">
              {/* Floating Back to Top Button */}
              {showBackToTop && (
                <motion.button
                  initial={reducedMotion ? false : { opacity: 0, scale: 0.8, y: 10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8, y: 10 }}
                   transition={reducedMotion ? { duration: 0 } : transitions.gentle}
                  onClick={(e) => {
                    e.stopPropagation();
                    window.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
                  }}
                  className="reader-chrome-surface reader-chrome-control reader-back-to-top pointer-events-auto self-end flex size-11 items-center justify-center rounded-xl text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-all cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  aria-label="Kembali ke atas"
                >
                  <CaretUp size={18} weight="regular" />
                </motion.button>
              )}

              {/* Yomirra Reader Unified Control Dock */}
              <div role="group" aria-label="Kontrol pembaca" className="reader-chrome-surface yomirra-dock-surface yomirra-reader-dock pointer-events-auto flex w-full max-w-md flex-col gap-2 p-2 sm:p-2.5 text-text-primary">
                {/* Embedded Page Scrubber when page navigation is available */}
                {preferences.showPageProgress && pageNavigation?.key === `${sourceId}::${mangaId}::${currentChapterId}` && (
                  <>
                    <ReaderPageScrubber
                      navigation={pageNavigation}
                      direction={preferences.readingDirection}
                      format={format}
                      onScrubbingChange={handleScrubbingChange}
                    />
                    <div className="reader-chrome-divider h-px w-full" />
                  </>
                )}

                {nextWarning && <div id={warningId}>{nextWarning}</div>}
                {/* Chapter Navigation Controls */}
                <div className="flex h-[var(--dock-target)] items-center justify-between gap-1">
                  <motion.button
                    aria-label="Chapter sebelumnya"
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className={cn(
                      "yomirra-chrome-control reader-chrome-control flex size-[var(--dock-target)] items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      !prevChapterId && "cursor-not-allowed"
                    )}
                    disabled={!prevChapterId}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (prevChapterId) {
                        const href = getReaderChapterHref(sourceId, mangaId, prevChapterId);
                        if (beginNavigationIntent(href, "replace")) router.replace(href);
                      }
                    }}
                  >
                    <CaretDoubleLeft size={20} weight="regular" />
                  </motion.button>

                  <motion.button
                    aria-expanded={isChapterDrawerOpen}
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className="reader-chrome-control reader-chapter-control min-w-0 flex-1 h-[var(--dock-target)] rounded-full text-xs font-semibold transition-colors px-2.5 flex items-center justify-center gap-1.5 cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      toast.dismiss?.(bookmarkToastId);
                      setIsChapterDrawerOpen(true);
                    }}
                  >
                    <List size={18} weight="regular" className="shrink-0" />
                    <span className="truncate">Daftar chapter</span>
                  </motion.button>

                  <motion.button
                    aria-label="Chapter berikutnya"
                    aria-describedby={nextWarning ? warningId : undefined}
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className={cn(
                      "yomirra-chrome-control reader-chrome-control flex size-[var(--dock-target)] items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      !nextChapterId && "cursor-not-allowed"
                    )}
                    disabled={!nextChapterId}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (nextChapterId) {
                        const href = getReaderChapterHref(sourceId, mangaId, nextChapterId);
                        if (beginNavigationIntent(href, "replace")) {
                          const completionKey = `${sourceId}::${mangaId}::${currentChapterId ?? ""}`;
                          const chapterCompletionHandler = useReaderStore.getState().chapterCompletionHandler;
                          if (currentChapterId && chapterCompletionHandler?.key === completionKey) {
                            chapterCompletionHandler.tryComplete();
                          }
                          router.replace(href);
                        }
                      }
                    }}
                  >
                    <CaretDoubleRight size={20} weight="regular" />
                  </motion.button>

                  <motion.button
                    aria-label="Pengaturan pembaca"
                    aria-expanded={isDrawerOpen || (isDesktopPanelOpen && isDesktop)}
                    whileTap={reducedMotion ? undefined : { scale: 0.97 }}
                    className="yomirra-chrome-control reader-chrome-control flex size-[var(--dock-target)] items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover/80 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isDesktop) {
                        toggleDesktopPanel();
                      } else {
                        toast.dismiss?.(bookmarkToastId);
                        setIsDrawerOpen(true);
                      }
                    }}
                  >
                    <Gear size={20} weight="regular" />
                  </motion.button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>}

      {isMounted && incognito && !isOverlayVisible && (
        <span className="reader-chrome-surface pointer-events-none fixed bottom-6 left-3 z-30 rounded-full px-2 py-1 text-xs font-medium text-text-primary">
          Samaran
        </span>
      )}

      {/* Unobtrusive Minimal Page Badge while reading (overlay hidden) */}
      {dockAllowed && !isOverlayVisible && preferences.showPageProgress && pageNavigation?.key === `${sourceId}::${mangaId}::${currentChapterId}` && (
        <div
          className={cn(
            "fixed right-3 z-30 pointer-events-none transition-all duration-200",
            isDesktopPanelOpen && "md:right-83"
          )}
          style={{ bottom: "calc(var(--safe-bottom, 0px) + 12px)" }}
        >
          <ReaderPageScrubber
            navigation={pageNavigation}
            direction={preferences.readingDirection}
            format={format}
            minimal
          />
        </div>
      )}

      {children}

    </div>
      {/* Settings Drawer */}
      <ReaderSettingsDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        sourceId={sourceId}
        mangaId={mangaId}
      />

      <ReaderChapterDrawer
        isOpen={isChapterDrawerOpen}
        onClose={() => setIsChapterDrawerOpen(false)}
        chapters={chapters}
        issues={issues}
        currentChapterId={currentChapterId || ""}
        sourceId={sourceId}
        mangaId={mangaId}
      />
    </>
  )
}
