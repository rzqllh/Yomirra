import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useReaderScroll } from "./use-reader-scroll";
import { setIncognito } from "@/shared/store/incognito-store";
import { apiClient } from "@/shared/api-client";
import { QueryClient } from "@tanstack/react-query";
import type { StreamItem } from "@/features/reader/components/continuous-vertical-reader";

describe("useReaderScroll - Q80 Durability & Q84 Debounce Throttle", () => {
  let queryClient: QueryClient;
  let saveProgress: Parameters<typeof useReaderScroll>[0]["saveProgress"];

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    saveProgress = vi.fn();

    // Mock window scroll properties
    Object.defineProperty(window, "scrollY", { value: 0, writable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, writable: true });
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 5000, writable: true });
  });

  afterEach(() => {
    setIncognito(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const mockStreamItems: StreamItem[] = [
    { type: "image", index: 0, chapterId: "ch-1", pageIndex: 0, url: "https://example.com/p0.jpg" },
    { type: "image", index: 1, chapterId: "ch-1", pageIndex: 1, url: "https://example.com/p1.jpg" },
    { type: "image", index: 2, chapterId: "ch-1", pageIndex: 2, url: "https://example.com/p2.jpg" },
  ];

  const createMockVirtualizer = () => {
    return {
      getVirtualItems: vi.fn(() => [
        { index: 0, start: 0, end: 1000 },
        { index: 1, start: 1000, end: 2000 },
        { index: 2, start: 2000, end: 3000 },
      ]),
    } as unknown as Parameters<typeof useReaderScroll>[0]["virtualizer"];
  };

  it("discards queued frames, idle anchors and hidden-tab flushes across private sessions", () => {
    const { unmount } = renderHook(() => useReaderScroll({
      streamItems: mockStreamItems, virtualizer: createMockVirtualizer(),
      sourceId: "s", mangaId: "m", chapterId: "ch-1", saveProgress, queryClient,
    }));
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(50);
      setIncognito(true);
      window.scrollY = 1800;
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(2000);
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("scroll"));
      setIncognito(false);
      vi.advanceTimersByTime(2000);
    });
    unmount();
    expect(saveProgress).not.toHaveBeenCalled();
  });

  it("prefetches next chapter metadata without downloading any of its images", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ data: { pages: [{ index: 0, url: "https://example.com/next.jpg" }] } }),
    } as Response);
    const virtualizer = createMockVirtualizer();
    renderHook(() => useReaderScroll({
      streamItems: mockStreamItems,
      virtualizer,
      sourceId: "shinigami",
      mangaId: "title-a",
      chapterId: "ch-1",
      nextChapterId: "ch-2",
      saveProgress,
      queryClient,
    }));

    window.scrollY = 3_359;
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    window.scrollY = 3_360;
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(50);
      await vi.dynamicImportSettled();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining("/chapters/ch-2/pages?"), { signal: expect.any(AbortSignal) });
    expect(queryClient.getQueryData(apiClient.pagesQuery("shinigami", "title-a", "ch-2").queryKey)).toBeDefined();
  });

  it("does not prefetch while restoring, scrolling upward, or after unmount",async()=>{
    const prefetch=vi.spyOn(queryClient,"prefetchQuery").mockResolvedValue(undefined);
    const virtualizer=createMockVirtualizer();
    window.scrollY=4100;
    const {rerender,unmount}=renderHook(({ready})=>useReaderScroll({
      streamItems:mockStreamItems,virtualizer,sourceId:"shinigami",mangaId:"title-a",
      chapterId:"ch-1",nextChapterId:"ch-2",saveProgress,queryClient,isReadyToTrack:ready,
    }),{initialProps:{ready:false}});
    window.scrollY=4150;
    act(()=>{window.dispatchEvent(new Event("scroll"));vi.advanceTimersByTime(50);});
    rerender({ready:true});
    window.scrollY=4000;
    act(()=>{window.dispatchEvent(new Event("scroll"));vi.advanceTimersByTime(50);});
    expect(prefetch).not.toHaveBeenCalled();
    window.scrollY=4100;
    act(()=>{window.dispatchEvent(new Event("scroll"));});
    unmount();
    await act(async()=>{await vi.advanceTimersByTimeAsync(300);});
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("limits sustained scrolling to a 1.5 second write and flushes the final panel on hide", () => {
    const virtualizer = createMockVirtualizer();
    renderHook(() => useReaderScroll({
      streamItems: mockStreamItems, virtualizer, sourceId: "s", mangaId: "m", chapterId: "ch-1",
      saveProgress, queryClient, readAnchor: () => ({ chapterId: "ch-1", imageIndex: 20, offsetRatio: window.scrollY / 5000 }),
    }));
    for (let i = 1; i <= 18; i++) {
      window.scrollY = i * 50;
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        vi.advanceTimersByTime(100);
      });
    }
    expect(saveProgress).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(saveProgress).toHaveBeenCalledTimes(2);
    expect(saveProgress).toHaveBeenLastCalledWith("s", "m", "ch-1", 20, expect.any(Number), 0.18);
  });

  it("registers scroll listener and does not invoke saveProgress before debounce interval (Q84)", () => {
    const virtualizer = createMockVirtualizer();

    renderHook(() =>
      useReaderScroll({
        streamItems: mockStreamItems,
        virtualizer,
        sourceId: "asurascans",
        mangaId: "solo-leveling",
        chapterId: "ch-1",
        saveProgress,
        queryClient,
        isReadyToTrack: true,
      })
    );

    // Simulate scrolling into page index 1 (scrollY = 1200)
    window.scrollY = 1200;
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(50);
    });

    // Q84: Save must be throttled / debounced (250ms idle timer)
    expect(saveProgress).not.toHaveBeenCalled();

    // Advance to the 250ms idle deadline
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(saveProgress).toHaveBeenCalledTimes(1);
    expect(saveProgress).toHaveBeenCalledWith(
      "asurascans",
      "solo-leveling",
      "ch-1",
      expect.any(Number),
      expect.any(Number)
    );
  });

  it("coalesces multiple rapid scroll events into a single flush (Q84)", () => {
    const virtualizer = createMockVirtualizer();

    renderHook(() =>
      useReaderScroll({
        streamItems: mockStreamItems,
        virtualizer,
        sourceId: "asurascans",
        mangaId: "solo-leveling",
        chapterId: "ch-1",
        saveProgress,
        queryClient,
        isReadyToTrack: true,
      })
    );

    // Rapid scrolling
    for (let i = 0; i < 5; i++) {
      window.scrollY = 1000 + i * 50;
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        vi.advanceTimersByTime(100);
      });
    }

    // Still within idle debounce window from last scroll
    expect(saveProgress).not.toHaveBeenCalled();

    // Idle for 250ms
    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(saveProgress).toHaveBeenCalledTimes(1);
  });

  it("Q80: flushes pending progress immediately on unmount to prevent data loss", () => {
    const virtualizer = createMockVirtualizer();

    const { unmount } = renderHook(() =>
      useReaderScroll({
        streamItems: mockStreamItems,
        virtualizer,
        sourceId: "asurascans",
        mangaId: "solo-leveling",
        chapterId: "ch-1",
        saveProgress,
        queryClient,
        isReadyToTrack: true,
      })
    );

    // User scrolls then immediately leaves/unmounts before 250ms debounce completes
    window.scrollY = 1200;
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(16);
    });

    // Unmount hook before timer fires
    act(() => {
      unmount();
    });

    // Must flush immediately without losing position
    expect(saveProgress).toHaveBeenCalledTimes(1);
    expect(saveProgress).toHaveBeenCalledWith(
      "asurascans",
      "solo-leveling",
      "ch-1",
      expect.any(Number),
      expect.any(Number)
    );
  });

  it("reports real activeStreamItem.pageIndex rather than virtualizer slot index via onPageChange and saveProgress", () => {
    const virtualizer = createMockVirtualizer();
    const onPageChange = vi.fn();
    const sparseStreamItems: StreamItem[] = [
      { type: "image", index: 10, chapterId: "ch-1", pageIndex: 10, url: "https://example.com/p10.jpg" },
      { type: "image", index: 20, chapterId: "ch-1", pageIndex: 20, url: "https://example.com/p20.jpg" },
      { type: "image", index: 30, chapterId: "ch-1", pageIndex: 30, url: "https://example.com/p30.jpg" },
    ];

    renderHook(() =>
      useReaderScroll({
        streamItems: sparseStreamItems,
        virtualizer,
        sourceId: "asurascans",
        mangaId: "solo-leveling",
        chapterId: "ch-1",
        saveProgress,
        queryClient,
        isReadyToTrack: true,
        onPageChange,
      })
    );

    // Virtual slot 1 covers y = 1000..2000; window.scrollY = 1200 places midpoint at 1600
    window.scrollY = 1200;
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(50);
    });

    expect(onPageChange).toHaveBeenCalledWith(20);

    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(saveProgress).toHaveBeenCalledWith(
      "asurascans",
      "solo-leveling",
      "ch-1",
      20,
      expect.any(Number)
    );
  });
});
