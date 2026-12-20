import { describe, expect, it } from "vitest";
import {
  advanceReaderReveal,
  estimateVerticalPageSize,
  getReaderLookAheadWindow,
  getReaderPageLoadState,
  preloadTarget,
  releaseReaderImage,
  resolveReadingMode,
  transitionReaderPageQueueState,
} from "../reader-load-order";

describe("reader load order", () => {
  it("honors manual choices, then format and then relative page heights", () => {
    const pages = [150, 360, 420].map((height, index) => ({ index, width: 100, height, url: "/page" }));
    expect(resolveReadingMode("vertical", "manga")).toBe("vertical");
    expect(resolveReadingMode("paged", "manhwa")).toBe("paged");
    expect(resolveReadingMode("auto", "Manga", pages)).toBe("paged");
    for (const kind of ["manhwa", "Manhua", "webtoon"]) {
      expect(resolveReadingMode("auto", kind, pages.slice(0, 1))).toBe("vertical");
    }
    expect(resolveReadingMode("auto", undefined, pages)).toBe("vertical");
    expect(resolveReadingMode("auto", "unknown", pages.slice(0, 1))).toBe("paged");
    expect(resolveReadingMode("auto", undefined, [])).toBe("vertical");
  });

  it("only preloads explicitly available chapters of the same title", () => {
    const row = { id: "2", mangaId: "a", title: "2", number: 2, date: "" };
    expect(preloadTarget([row], "a", "2")).toBeUndefined();
    expect(preloadTarget([{ ...row, isLocked: true }], "a", "2")).toBeUndefined();
    expect(preloadTarget([{ ...row, isLocked: false }], "other", "2")).toBeUndefined();
    expect(preloadTarget([{ ...row, isLocked: false }], "a", "2")).toBe("2");
  });

  it("releases detached pending images and ignores a temporary ref detach", async () => {
    const image = new Image();
    image.src = "/pending";
    image.srcset = "/pending 1x";
    Object.defineProperty(image, "complete", { value: false });
    document.body.appendChild(image);
    releaseReaderImage(image)?.();
    await Promise.resolve();
    expect(image.hasAttribute("src")).toBe(true);
    image.remove();
    releaseReaderImage(image)?.();
    await Promise.resolve();
    expect(image.hasAttribute("src")).toBe(false);
    expect(image.hasAttribute("srcset")).toBe(false);
  });

  it("opens only the first two request slots at chapter start", () => {
    expect(getReaderPageLoadState(0, 0, -1)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(1, 0, -1)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(2, 0, -1)).toEqual({
      shouldLoad: false,
      shouldReveal: false,
    });
  });

  it("does not reveal a later page before every previous page has settled", () => {
    const settled = new Set<number>([1]);
    expect(advanceReaderReveal(settled, -1, 5)).toBe(-1);

    settled.add(0);
    expect(advanceReaderReveal(settled, -1, 5)).toBe(1);
  });

  it("opens the next bounded window only after ordered reveal advances", () => {
    expect(getReaderPageLoadState(2, 0, 1)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(3, 0, 1)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(4, 0, 1)).toEqual({
      shouldLoad: false,
      shouldReveal: false,
    });
  });

  it("lets a resumed reader load pages above its resume point if the user scrolls back", () => {
    expect(getReaderPageLoadState(8, 10, 9)).toEqual({
      shouldLoad: true,
      shouldReveal: true,
    });
    expect(getReaderPageLoadState(10, 10, 9)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
  });

  it("advances reveal past failed/settled pages without deadlocking queue", () => {
    const settled = new Set<number>([0, 1, 2, 3]);
    const revealed = advanceReaderReveal(settled, -1, 10);

    expect(revealed).toBe(3);
    expect(getReaderPageLoadState(4, 0, revealed, 2)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(5, 0, revealed, 2)).toEqual({
      shouldLoad: true,
      shouldReveal: false,
    });
    expect(getReaderPageLoadState(6, 0, revealed, 2)).toEqual({
      shouldLoad: false,
      shouldReveal: false,
    });
  });

  it("models the explicit image job lifecycle and keeps cancelled jobs terminal", () => {
    let state = transitionReaderPageQueueState("idle", "queue");
    expect(state).toBe("queued");

    state = transitionReaderPageQueueState(state, "start");
    expect(state).toBe("loading");

    state = transitionReaderPageQueueState(state, "decode");
    expect(state).toBe("decoded");
    expect(transitionReaderPageQueueState(state, "fail")).toBe("decoded");

    let cancelled = transitionReaderPageQueueState("loading", "cancel");
    expect(cancelled).toBe("cancelled");
    expect(transitionReaderPageQueueState(cancelled, "decode")).toBe("cancelled");

    cancelled = transitionReaderPageQueueState(cancelled, "reset");
    expect(cancelled).toBe("idle");
  });

  it("uses one shared configurable look-ahead policy", () => {
    expect(getReaderLookAheadWindow("light", false)).toBe(1);
    expect(getReaderLookAheadWindow("balanced", false)).toBe(3);
    expect(getReaderLookAheadWindow("aggressive", false)).toBe(5);
    expect(getReaderLookAheadWindow("aggressive", false, 45)).toBe(5);
    expect(getReaderLookAheadWindow("aggressive", false, 3)).toBe(3);
    expect(getReaderLookAheadWindow("aggressive", false, 1000)).toBe(5);
    expect(getReaderLookAheadWindow("aggressive", true)).toBe(1);
  });

  it("keeps a long throttled chapter bounded and prevents later pages from skipping unresolved earlier pages", () => {
    const totalPages = 100;
    const windowSize = 3;
    const settled = new Set<number>();
    let revealedThrough = -1;

    const eligible = () =>
      Array.from({ length: totalPages }, (_, index) => index).filter(
        (index) =>
          !settled.has(index) &&
          index > revealedThrough &&
          getReaderPageLoadState(index, 0, revealedThrough, windowSize).shouldLoad
      );

    expect(eligible()).toEqual([0, 1, 2]);

    settled.add(2);
    revealedThrough = advanceReaderReveal(settled, revealedThrough, totalPages);
    expect(revealedThrough).toBe(-1);
    expect(eligible()).toEqual([0, 1]);

    settled.add(0);
    revealedThrough = advanceReaderReveal(settled, revealedThrough, totalPages);
    expect(revealedThrough).toBe(0);
    expect(eligible()).toEqual([1, 3]);

    settled.add(3);
    revealedThrough = advanceReaderReveal(settled, revealedThrough, totalPages);
    expect(revealedThrough).toBe(0);
    expect(eligible()).toEqual([1]);

    settled.add(1);
    revealedThrough = advanceReaderReveal(settled, revealedThrough, totalPages);
    expect(revealedThrough).toBe(3);
    expect(eligible()).toEqual([4, 5, 6]);
    expect(eligible()).toHaveLength(windowSize);
  });
});

describe("vertical page estimates",()=>{
  it("reserves the decoded aspect ratio at the actual reader width including the gap",()=>{
    expect(estimateVerticalPageSize({width:80,height:120},393,0)).toBe(589.5);
    expect(estimateVerticalPageSize({width:800,height:1200},896,4)).toBe(1348);
    expect(estimateVerticalPageSize({width:80,height:120},320,16)).toBe(496);
  });
  it("preserves the existing fallback for missing, invalid or unreasonable geometry",()=>{
    expect(estimateVerticalPageSize(undefined,393,4)).toBe(1200);
    expect(estimateVerticalPageSize({width:0,height:120},393,0)).toBe(1200);
    expect(estimateVerticalPageSize({width:80,height:Infinity},393,0)).toBe(1200);
    expect(estimateVerticalPageSize({width:1,height:1e9},393,0)).toBe(1200);
    expect(estimateVerticalPageSize({width:80,height:120},0,0)).toBe(1200);
  });
});
