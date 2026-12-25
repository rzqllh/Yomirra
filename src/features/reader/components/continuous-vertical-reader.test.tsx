import React from "react";
import { render, fireEvent } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { ContinuousVerticalReader } from "./continuous-vertical-reader";

// Mock dependencies
vi.mock("@/features/reader/hooks/use-reader-scroll", () => ({
  useReaderScroll: () => ({
    scrollPercent: 0,
    scrollToIndex: vi.fn(),
    scrollTarget: null,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    prefetchQuery: vi.fn(),
  }),
}));

vi.mock("@/shared/store/settings-store", () => ({
  useSettingsStore: () => ({
    display: {
      imageFit: "width",
      dataSaver: false,
    },
  }),
}));

describe("ContinuousVerticalReader - Keyboard Navigation", () => {
  beforeEach(() => {
    vi.stubGlobal("scrollBy", vi.fn());
    vi.stubGlobal("innerHeight", 1000);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const defaultProps = {
    sourceId: "test-source",
    mangaId: "test-manga",
    chapterId: "test-chapter",
    chapterTitle: "Chapter 1",
    pages: [{ index: 0, url: "http://example.com/page1" }],
    chapters: [{ id: "test-chapter", title: "Chapter 1", mangaId: "test-manga", number: 1, date: "2024-01-01T00:00:00.000Z" }],
  };

  it("labels the chapter end without claiming verified completion", () => {
    const { getByText, queryByText } = render(<ContinuousVerticalReader {...defaultProps} />);
    expect(getByText("Akhir Chapter 1")).toBeTruthy();
    expect(queryByText("Chapter 1 selesai")).toBeNull();
  });

  it("should scroll down on Space", () => {
    render(<ContinuousVerticalReader {...defaultProps} />);
    
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    
    expect(window.scrollBy).toHaveBeenCalledWith({
      top: 900, // 1000 * 0.9
      behavior: "smooth"
    });
  });

  it("should scroll up on Shift+Space", () => {
    render(<ContinuousVerticalReader {...defaultProps} />);
    
    fireEvent.keyDown(window, { key: " ", code: "Space", shiftKey: true });
    
    expect(window.scrollBy).toHaveBeenCalledWith({
      top: -900,
      behavior: "smooth"
    });
  });

  it("should ignore Space when target is an input", () => {
    render(
      <div>
        <input data-testid="input" />
        <ContinuousVerticalReader {...defaultProps} />
      </div>
    );
    
    const input = document.querySelector("input")!;
    fireEvent.keyDown(input, { key: " ", code: "Space" });
    
    expect(window.scrollBy).not.toHaveBeenCalled();
  });

  it("should navigate to next chapter directly without pre-navigation smooth scrolling", () => {
    const scrollToMock = vi.fn();
    vi.stubGlobal("scrollTo", scrollToMock);

    render(
      <ContinuousVerticalReader
        {...defaultProps}
        nextChapterId="test-chapter-2"
      />
    );

    // jsdom has no measured layout; a new chapter still starts at top.
    expect(scrollToMock).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    scrollToMock.mockClear();

    const nextBtn = document.querySelector("button[class*='bg-accent']")!;
    expect(nextBtn).toBeTruthy();
    fireEvent.click(nextBtn);

    // Clicking next chapter should NOT trigger smooth scrolling on the old chapter
    expect(scrollToMock).not.toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });
});

describe("ContinuousVerticalReader - Measured Comic End & Single Long Image Completion", () => {
  type ObserverRecord = {
    callback: IntersectionObserverCallback;
    targets: Element[];
    instance: IntersectionObserver;
  };
  let observers: ObserverRecord[];

  const triggerIntersection = (
    selector: string,
    isIntersecting: boolean
  ) => {
    for (const record of observers) {
      const matched = record.targets.filter((el) => el.matches(selector));
      if (matched.length > 0) {
        record.callback(
          matched.map(
            (target) =>
              ({
                target,
                isIntersecting,
                intersectionRatio: isIntersecting ? 1 : 0,
                boundingClientRect: {
                  top: 0,
                  left: 0,
                  bottom: 0,
                  right: 0,
                  width: 0,
                  height: 0,
                  x: 0,
                  y: 0,
                  toJSON: () => {},
                },
                intersectionRect: {} as DOMRectReadOnly,
                rootBounds: null,
                time: Date.now(),
              }) as IntersectionObserverEntry
          ),
          record.instance
        );
      }
    }
  };

  beforeEach(() => {
    observers = [];
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [0];
      private record: ObserverRecord;

      constructor(callback: IntersectionObserverCallback) {
        this.record = {
          callback,
          targets: [],
          instance: this,
        };
        observers.push(this.record);
      }

      observe = (target: Element) => {
        if (!this.record.targets.includes(target)) {
          this.record.targets.push(target);
        }
      };

      unobserve = (target: Element) => {
        this.record.targets = this.record.targets.filter((el) => el !== target);
      };

      disconnect = () => {
        this.record.targets = [];
      };

      takeRecords = () => [];
    }

    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("scrollBy", vi.fn());
    vi.stubGlobal("scrollTo", vi.fn());
    vi.stubGlobal("innerHeight", 1000);
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, value: 800 });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, value: 1200 });
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: vi.fn().mockResolvedValue(undefined) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const singlePageProps = {
    sourceId: "src-webtoon",
    mangaId: "manga-webtoon",
    chapterId: "ch-webtoon-1",
    chapterTitle: "Chapter 1",
    pages: [{ index: 0, url: "http://example.com/long-webtoon-strip.jpg" }],
    chapters: [{ id: "ch-webtoon-1", title: "Chapter 1", mangaId: "manga-webtoon", number: 1, date: "2024-01-01T00:00:00.000Z" }],
  };

  it("does not complete single long image chapter when mounted at top (scrollY = 0) even after decode", async () => {
    const { useHistoryStore } = await import("@/shared/store/history-store");
    useHistoryStore.setState({
      items: {
        "src-webtoon::manga-webtoon::ch-webtoon-1": {
          sourceId: "src-webtoon",
          mangaId: "manga-webtoon",
          chapterId: "ch-webtoon-1",
          mangaTitle: "Manga Webtoon",
          readAt: Date.now(),
          pageIndex: 0,
          totalPages: 1,
          progressPercent: 0,
        },
      },
    });

    const { getByRole } = render(<ContinuousVerticalReader {...singlePageProps} />);

    // End sentinel is below viewport at top of long strip
    await React.act(async () => {
      triggerIntersection("[data-reader-comic-end]", false);
    });

    // Decode image
    const img = getByRole("img");
    await React.act(async () => {
      fireEvent.load(img);
    });

    const historyItem = useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"];
    // MUST NOT be marked 100% because end sentinel has not intersected viewport
    expect(historyItem?.progressPercent).not.toBe(100);
  });

  it("completes single long image chapter when end sentinel intersects viewport and image is decoded", async () => {
    const { useHistoryStore } = await import("@/shared/store/history-store");
    useHistoryStore.setState({
      items: {
        "src-webtoon::manga-webtoon::ch-webtoon-1": {
          sourceId: "src-webtoon",
          mangaId: "manga-webtoon",
          chapterId: "ch-webtoon-1",
          mangaTitle: "Manga Webtoon",
          readAt: Date.now(),
          pageIndex: 0,
          totalPages: 1,
          progressPercent: 0,
        },
      },
    });

    const { getByRole } = render(<ContinuousVerticalReader {...singlePageProps} />);

    // Decode image while end sentinel is still below fold
    const img = getByRole("img");
    await React.act(async () => {
      triggerIntersection("[data-reader-comic-end]", false);
      fireEvent.load(img);
    });

    // Verify still not completed at top
    expect(useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"]?.progressPercent).not.toBe(100);

    // Now user scrolls to bottom so the end sentinel enters the viewport
    await React.act(async () => {
      triggerIntersection("[data-reader-comic-end]", true);
    });

    const historyItem = useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"];
    expect(historyItem?.progressPercent).toBe(100);
  });

  it("completes chapter when clicking explicit Detail Komik button even if user has not reached bottom", async () => {
    const { useHistoryStore } = await import("@/shared/store/history-store");
    useHistoryStore.setState({
      items: {
        "src-webtoon::manga-webtoon::ch-webtoon-1": {
          sourceId: "src-webtoon",
          mangaId: "manga-webtoon",
          chapterId: "ch-webtoon-1",
          mangaTitle: "Manga Webtoon",
          readAt: Date.now(),
          pageIndex: 0,
          totalPages: 1,
          progressPercent: 0,
        },
      },
    });

    const { getByRole, getByText } = render(<ContinuousVerticalReader {...singlePageProps} />);

    // Decode image at top (sentinel not intersecting)
    const img = getByRole("img");
    await React.act(async () => {
      triggerIntersection("[data-reader-comic-end]", false);
      fireEvent.load(img);
    });

    const detailBtn = getByText("Detail Komik").closest("a");
    expect(detailBtn).toBeTruthy();
    await React.act(async () => {
      fireEvent.click(detailBtn!);
    });

    const historyItem = useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"];
    expect(historyItem?.progressPercent).toBe(100);
  });

  it("tracks active page and saves completion using real PageItem.index rather than virtualizer slot index", async () => {
    const { useReaderStore } = await import("@/shared/store/reader-store");
    const { useHistoryStore } = await import("@/shared/store/history-store");

    useHistoryStore.setState({
      _hasHydrated: true,
      items: {
        "src-sparse::manga-sparse::ch-sparse-1": {
          sourceId: "src-sparse",
          mangaId: "manga-sparse",
          chapterId: "ch-sparse-1",
          mangaTitle: "Manga Sparse",
          readAt: Date.now(),
          pageIndex: 10,
          totalPages: 2,
          progressPercent: 0,
        },
      },
    });

    const sparseProps = {
      sourceId: "src-sparse",
      mangaId: "manga-sparse",
      chapterId: "ch-sparse-1",
      chapterTitle: "Chapter 1",
      pages: [
        { index: 10, url: "http://example.com/page-10.jpg" },
        { index: 20, url: "http://example.com/page-20.jpg" },
      ],
      chapters: [{ id: "ch-sparse-1", title: "Chapter 1", mangaId: "manga-sparse", number: 1, date: "2024-01-01T00:00:00.000Z" }],
    };

    const { getAllByRole } = render(<ContinuousVerticalReader {...sparseProps} />);

    // Reveal first image then second image
    await React.act(async () => {
      const imgs = getAllByRole("img");
      for (const img of imgs) {
        fireEvent.load(img);
      }
    });
    await React.act(async () => {
      const imgs = getAllByRole("img");
      for (const img of imgs) {
        fireEvent.load(img);
      }
    });

    // Simulate page 20 intersecting center viewport via IntersectionObserver
    await React.act(async () => {
      triggerIntersection('[data-page-index="20"]', true);
      triggerIntersection("[data-reader-comic-end]", true);
    });

    // Navigation publishes 0-based scrubber slot (1) while persisted history saves real pageIndex (20)
    expect(useReaderStore.getState().pageNavigation?.index).toBe(1);
    const historyItem = useHistoryStore.getState().items["src-sparse::manga-sparse::ch-sparse-1"];
    expect(historyItem?.progressPercent).toBe(100);
    expect(historyItem?.pageIndex).toBe(20);
  });

  it("D-010: registers and cleans up chapterCompletionHandler obeying canCompleteChapter", async () => {
    const { useReaderStore } = await import("@/shared/store/reader-store");
    const { useHistoryStore } = await import("@/shared/store/history-store");

    useHistoryStore.setState({
      items: {
        "src-webtoon::manga-webtoon::ch-webtoon-1": {
          sourceId: "src-webtoon",
          mangaId: "manga-webtoon",
          chapterId: "ch-webtoon-1",
          mangaTitle: "Manga Webtoon",
          readAt: Date.now(),
          pageIndex: 0,
          totalPages: 1,
          progressPercent: 0,
        },
      },
    });

    const { getByRole, unmount } = render(
      <ContinuousVerticalReader {...singlePageProps} nextChapterId="ch-webtoon-2" />
    );

    const handler = useReaderStore.getState().chapterCompletionHandler;
    expect(handler?.key).toBe("src-webtoon::manga-webtoon::ch-webtoon-1");

    // Before decode: calling tryComplete must NOT mark 100%
    await React.act(async () => {
      handler?.tryComplete();
    });
    expect(useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"]?.progressPercent).toBe(0);

    // After decode: calling tryComplete marks 100%
    await React.act(async () => {
      fireEvent.load(getByRole("img"));
    });
    await React.act(async () => {
      useReaderStore.getState().chapterCompletionHandler?.tryComplete();
    });
    expect(useHistoryStore.getState().items["src-webtoon::manga-webtoon::ch-webtoon-1"]?.progressPercent).toBe(100);

    unmount();
    expect(useReaderStore.getState().chapterCompletionHandler).toBeNull();
  });
});
