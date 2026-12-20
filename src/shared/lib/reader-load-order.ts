import type { Chapter, PageItem } from "@/shared/sources/source-types";
import type { ReaderPreferences } from "@/shared/types/manga";

export function resolveReadingMode(mode: ReaderPreferences["readingMode"], format?: string, pages?: PageItem[]) {
  if (mode !== "auto") return mode;
  const kind = format?.trim().toLowerCase();
  if (kind === "manga") return "paged";
  if (kind === "manhwa" || kind === "manhua" || kind === "webtoon") return "vertical";
  // Use a small sample so a single cover does not dictate the layout of a strip.
  const ratios: number[] = [];
  for (const { width, height } of pages?.slice(0, 5) ?? []) {
    if (width && height && width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)) {
      ratios.push(height / width);
    }
  }
  return ratios.length && ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)] < 2 ? "paged" : "vertical";
}

export function preloadTarget(chapters: Chapter[] | undefined, mangaId: string, nextId?: string) {
  return nextId && chapters?.some(chapter =>
    chapter.id === nextId && chapter.mangaId === mangaId && chapter.isLocked === false) ? nextId : undefined;
}

/** Release image requests when their virtual row or chapter leaves the document.
 * Ignore Strict Mode's temporary detach and images still in use. */
export function releaseReaderImage(image: HTMLImageElement | null) {
  if (!image) return;
  return () => queueMicrotask(() => {
    if (image.isConnected || image.complete) return;
    image.removeAttribute("srcset");
    image.removeAttribute("src");
  });
}

export type ReaderPageQueueState =
  | "idle"
  | "queued"
  | "loading"
  | "decoded"
  | "failed"
  | "cancelled";

export type ReaderPageQueueEvent =
  | "queue"
  | "start"
  | "decode"
  | "fail"
  | "cancel"
  | "reset";

export type ReaderPreloadIntensity = "light" | "balanced" | "aggressive";

export interface ReaderPageLoadState {
  shouldLoad: boolean;
  shouldReveal: boolean;
}

/**
 * Small, explicit lifecycle used by reader image jobs. Invalid/stale events are
 * intentionally ignored so an old async completion cannot revive a cancelled job.
 */
export function transitionReaderPageQueueState(
  state: ReaderPageQueueState,
  event: ReaderPageQueueEvent
): ReaderPageQueueState {
  if (event === "reset") return "idle";

  switch (state) {
    case "idle":
      if (event === "queue") return "queued";
      if (event === "cancel") return "cancelled";
      return state;
    case "queued":
      if (event === "start") return "loading";
      if (event === "fail") return "failed";
      if (event === "cancel") return "cancelled";
      return state;
    case "loading":
      if (event === "decode") return "decoded";
      if (event === "fail") return "failed";
      if (event === "cancel") return "cancelled";
      return state;
    case "decoded":
    case "failed":
      return state;
    case "cancelled":
      return state;
  }
}

export function getReaderLookAheadWindow(
  intensity: ReaderPreloadIntensity,
  dataSaver: boolean,
  totalCount?: number
): number {
  if (dataSaver) return 1;

  switch (intensity) {
    case "light":
      return 1;
    case "aggressive":
      return Math.min(totalCount ?? 5, 5);
    case "balanced":
    default:
      return 3;
  }
}

export function getReaderPageLoadState(
  index: number,
  queueStartIndex: number,
  revealedThrough: number,
  windowSize = 2
): ReaderPageLoadState {
  if (index < queueStartIndex) {
    return { shouldLoad: true, shouldReveal: true };
  }

  return {
    shouldLoad: index <= revealedThrough + windowSize,
    shouldReveal: index <= revealedThrough,
  };
}

export function advanceReaderReveal(
  settledIndices: ReadonlySet<number>,
  revealedThrough: number,
  totalPages: number
): number {
  let next = revealedThrough;
  while (next + 1 < totalPages && settledIndices.has(next + 1)) {
    next += 1;
  }
  return next;
}

/** Match the vertical reader's full-width aspect-ratio box before measuring it.
 * Unknown or implausible metadata keeps the existing loose 1200px estimate. */
export function estimateVerticalPageSize(page:{width?:number;height?:number}|undefined,layoutWidth:number,gap:number):number {
  const w=page?.width,h=page?.height;
  if(typeof w!=="number"||typeof h!=="number"||!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0||!Number.isFinite(layoutWidth)||layoutWidth<=0)return 1200;
  const height=layoutWidth*h/w;
  if(!Number.isFinite(height)||height<1||height>100000)return 1200;
  return height+gap;
}
