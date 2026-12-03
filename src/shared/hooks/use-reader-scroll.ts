import * as React from "react";
import { QueryClient } from "@tanstack/react-query";
import type { StreamItem } from "@/components/reader/continuous-vertical-reader";
import { apiClient } from "@/shared/api-client";
import { getReaderHref } from "@/shared/lib/routes";
import { Virtualizer } from "@tanstack/react-virtual";
import { useVisibilityFlush } from "./use-visibility-flush";

interface UseReaderScrollOptions {
  streamItems: StreamItem[];
  virtualizer: Virtualizer<Window, Element>;
  sourceId: string;
  mangaId: string;
  chapterId: string;
  nextChapterId?: string;
  saveProgress: (sourceId: string, mangaId: string, chapterId: string, pageIndex: number, pageOffset?: number) => void;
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
  queryClient,
  isReadyToTrack = true,
  onPageChange,
}: UseReaderScrollOptions) {
  const lastActiveChapter = React.useRef(chapterId);
  const prefetchAttempt = React.useRef<string | null>(null);
  const scrollStopTimer = React.useRef<NodeJS.Timeout>(undefined);
  const pendingProgressSave = React.useRef<{ chapterId: string; pageIndex: number; offset: number } | null>(null);
  
  // Flush progress immediately if there's pending save
  const flushProgress = React.useCallback(() => {
    if (pendingProgressSave.current && isReadyToTrack) {
      const { chapterId: cId, pageIndex, offset } = pendingProgressSave.current;
      saveProgress(sourceId, mangaId, cId, pageIndex, offset);
      pendingProgressSave.current = null;
    }
  }, [saveProgress, sourceId, mangaId, isReadyToTrack]);

  useVisibilityFlush(flushProgress);

  React.useEffect(() => {
    let frame: number | null = null;
    const prefetchKey = JSON.stringify([sourceId,mangaId,chapterId,nextChapterId]);
    let lastScrollY = window.scrollY;
    let lastScrollTime = performance.now();

    const handleScroll = () => {
      if (frame === null) {
        frame=window.requestAnimationFrame(() => {
          frame=null;
          const currentScrollY = window.scrollY;
          const now = performance.now();
          const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
          
          // Calculate velocity (pixels per ms)
          const dt = now - lastScrollTime;
          const delta=currentScrollY-lastScrollY;
          const velocity = dt > 0 ? delta / dt : 0;
          
          lastScrollY = currentScrollY;
          lastScrollTime = now;
          
          // Preload trigger (~2 viewport heights before end AND velocity is positive or already prefetched)
          // We only prefetch if scrolling down reasonably fast (>0.5px/ms) or very close to bottom (< 1 viewport)
          if (prefetchAttempt.current!==prefetchKey && isReadyToTrack && delta>0 && nextChapterId && navigator.onLine) {
            const isVeryClose = currentScrollY >= maxScroll - window.innerHeight;
            const isApproachingFast = currentScrollY >= maxScroll - (window.innerHeight * 2) && velocity > 0.5;
            
            if (maxScroll > 0 && (isVeryClose || isApproachingFast)) {
              prefetchAttempt.current=prefetchKey;
              void queryClient.prefetchQuery(apiClient.pagesQuery(sourceId, mangaId, nextChapterId));
            }
          }

          // Identify active item for URL replacing and progress
          const virtualItems = virtualizer.getVirtualItems();
          if (virtualItems.length > 0) {
            const centerItem = virtualItems.find(
              (item) => item.start <= currentScrollY + window.innerHeight / 2 && item.end >= currentScrollY + window.innerHeight / 2
            ) || virtualItems[0];
            
            const activeStreamItem = streamItems[centerItem.index];
            
            if (activeStreamItem && activeStreamItem.type === 'image') {
              onPageChange?.(activeStreamItem.pageIndex);
              // Update URL if chapter crossed
              if (activeStreamItem.chapterId !== lastActiveChapter.current) {
                lastActiveChapter.current = activeStreamItem.chapterId;
                window.history.replaceState(null, '', getReaderHref(sourceId, mangaId, activeStreamItem.chapterId));
              }

              // Coalesce write progress on scroll stop (250ms idle)
              if (isReadyToTrack) {
                const offset = currentScrollY - centerItem.start;
                pendingProgressSave.current = {
                  chapterId: activeStreamItem.chapterId,
                  pageIndex: activeStreamItem.pageIndex,
                  offset,
                };

                if (scrollStopTimer.current) {
                  clearTimeout(scrollStopTimer.current);
                }
                scrollStopTimer.current = setTimeout(() => {
                  flushProgress();
                }, 250);
              }
            }
          }
          
        });
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    
    return () => {
      window.removeEventListener("scroll", handleScroll);
      if(frame!==null)window.cancelAnimationFrame(frame);
      if (scrollStopTimer.current) {
        clearTimeout(scrollStopTimer.current);
      }
      // Flush immediately on unmount to not lose progress
      flushProgress();
    };
  }, [sourceId, mangaId, chapterId, nextChapterId, queryClient, streamItems, virtualizer, flushProgress, isReadyToTrack, onPageChange]);
}
