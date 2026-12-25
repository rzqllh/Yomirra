import * as React from "react";
import { QueryClient } from "@tanstack/react-query";
import type { StreamItem } from "@/features/reader/components/continuous-vertical-reader";
import { useChapterPreload } from "./use-chapter-preload";
import { getReaderHref } from "@/shared/lib/routes";
import { Virtualizer } from "@tanstack/react-virtual";
import { useVisibilityFlush } from "@/shared/hooks/use-visibility-flush";
import { isIncognito, useIncognitoStore } from "@/shared/store/incognito-store";
import { ANCHOR_INTERVAL_MS, type ScrollAnchor } from "@/shared/lib/reader/scroll-anchor";

interface UseReaderScrollOptions {
  streamItems: StreamItem[];
  virtualizer: Virtualizer<Window, Element>;
  sourceId: string;
  mangaId: string;
  chapterId: string;
  nextChapterId?: string;
  saveProgress: (sourceId: string, mangaId: string, chapterId: string, pageIndex: number, pageOffset?: number, offsetRatio?: number) => void;
  readAnchor?: (slot: number) => ScrollAnchor | undefined;
  queryClient: QueryClient;
  isReadyToTrack?: boolean;
  onPageChange?: (index: number) => void;
}

export function useReaderScroll({
  streamItems,
  virtualizer,
  sourceId,
  mangaId,
  chapterId,
  nextChapterId,
  saveProgress,
  readAnchor,
  queryClient,
  isReadyToTrack = true,
  onPageChange,
}: UseReaderScrollOptions) {
  const lastActiveChapter = React.useRef(chapterId);
  const preload = useChapterPreload(queryClient, sourceId, mangaId, chapterId, nextChapterId);
  const scrollStopTimer = React.useRef<NodeJS.Timeout>(undefined);
  const pendingProgressSave = React.useRef<{ chapterId: string; pageIndex: number; offset: number; anchor?: ScrollAnchor } | null>(null);
  const pendingSince = React.useRef<number | null>(null);
  const lastWrite = React.useRef(0);
  
  // Flush progress immediately if there's pending save
  const flushProgress = React.useCallback(() => {
    if (pendingProgressSave.current && isReadyToTrack && !isIncognito()) {
      const { chapterId: cId, pageIndex, offset, anchor } = pendingProgressSave.current;
      if (anchor) saveProgress(sourceId, mangaId, anchor.chapterId, anchor.imageIndex, offset, anchor.offsetRatio);
      else saveProgress(sourceId, mangaId, cId, pageIndex, offset);
      pendingProgressSave.current = null;
      pendingSince.current = null;
      lastWrite.current = Date.now();
    }
  }, [saveProgress, sourceId, mangaId, isReadyToTrack]);

  useVisibilityFlush(flushProgress);

  React.useEffect(() => {
    let frame: number | null = null;
    if (typeof window === "undefined") return;
    let lastScrollY = window.scrollY;
    const unsubscribe = useIncognitoStore.subscribe(() => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      clearTimeout(scrollStopTimer.current);
      pendingProgressSave.current = null;
      pendingSince.current = null;
    });

    const handleScroll = () => {
      if (frame === null) {
        frame=window.requestAnimationFrame(() => {
          frame=null;
          const currentScrollY = window.scrollY;
          const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
          if (isReadyToTrack && currentScrollY > lastScrollY && maxScroll > 0) {
            preload(currentScrollY / maxScroll);
          }
          lastScrollY = currentScrollY;

          // Identify active item for URL replacing and progress
          const virtualItems = virtualizer.getVirtualItems();
          if (virtualItems.length > 0) {
            const center = currentScrollY + window.innerHeight / 2;
            const centerItem = virtualItems.find(item => item.end >= center) ?? virtualItems[virtualItems.length - 1];
            
            const activeStreamItem = streamItems[centerItem.index];
            
            if (activeStreamItem && activeStreamItem.type === 'image') {
              const anchor = isReadyToTrack ? readAnchor?.(centerItem.index) : undefined;
              onPageChange?.(anchor?.imageIndex ?? activeStreamItem.pageIndex);
              // Update URL if chapter crossed
              if (activeStreamItem.chapterId !== lastActiveChapter.current) {
                lastActiveChapter.current = activeStreamItem.chapterId;
                window.history.replaceState(null, '', getReaderHref(sourceId, mangaId, activeStreamItem.chapterId));
              }

              // Retain the idle flush and cap both continuous scroll and repeated stops.
              if (isReadyToTrack && !isIncognito()) {
                const offset = currentScrollY - centerItem.start;
                pendingProgressSave.current = {
                  chapterId: activeStreamItem.chapterId,
                  pageIndex: activeStreamItem.pageIndex,
                  offset,
                  anchor,
                };

                if (scrollStopTimer.current) {
                  clearTimeout(scrollStopTimer.current);
                }
                const now = Date.now();
                pendingSince.current ??= now;
                const due = Math.max(lastWrite.current + ANCHOR_INTERVAL_MS,
                  Math.min(now + 250, pendingSince.current + ANCHOR_INTERVAL_MS));
                scrollStopTimer.current = setTimeout(flushProgress, Math.max(0, due - now));
              }
            }
          }
          
        });
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("pagehide", flushProgress);
    
    return () => {
      unsubscribe();
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("pagehide", flushProgress);
      if(frame!==null)window.cancelAnimationFrame(frame);
      if (scrollStopTimer.current) {
        clearTimeout(scrollStopTimer.current);
      }
      // Flush immediately on unmount to not lose progress
      flushProgress();
    };
  }, [sourceId, mangaId, chapterId, preload, streamItems, virtualizer, flushProgress, isReadyToTrack, onPageChange, readAnchor]);
}
