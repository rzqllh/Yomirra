import * as React from "react";
import { QueryClient } from "@tanstack/react-query";
import type { StreamItem } from "@/components/reader/continuous-vertical-reader";
import { useChapterPreload } from "./use-chapter-preload";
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
  const preload = useChapterPreload(queryClient, sourceId, mangaId, chapterId, nextChapterId);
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
    if (typeof window === "undefined") return;
    let lastScrollY = window.scrollY;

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
  }, [sourceId, mangaId, chapterId, preload, streamItems, virtualizer, flushProgress, isReadyToTrack, onPageChange]);
}
