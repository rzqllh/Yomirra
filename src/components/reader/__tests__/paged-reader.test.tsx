import { describe, expect, it, vi, beforeEach } from "vitest";
import React, { act } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useReaderStore } from "@/shared/store/reader-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { PagedReader } from "../paged-reader";
import { ReaderShell } from "../reader-shell";
import { ReaderView } from "../reader-view";
import { endNavigationIntent } from "@/shared/lib/navigation-intent";

const routerPrefetch = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(() => "/"),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn(), replace: routerReplace, prefetch: routerPrefetch })),
}));

describe("PagedReader Component & Integration", () => {
  const mockPages = [
    { index: 0, url: "http://example.com/page-0.jpg" },
    { index: 1, url: "http://example.com/page-1.jpg" },
    { index: 2, url: "http://example.com/page-2.jpg" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    endNavigationIntent();
    useReaderStore.setState({
      preferences: {
        imageFit: "width",
        pageGap: "none",
        background: "black",
        toolbarBehavior: "auto-hide",
        preloadIntensity: "balanced",
        showPageProgress: true,
        readingDirection: "ltr",
        readingMode: "paged",
        keepScreenAwake: true,
      },
      isOverlayVisible: true,
      isDesktopPanelOpen: true,
      chapterCompletionHandler: null,
    });
    useSettingsStore.setState({ dataSaver: false });
    useHistoryStore.setState({ items: {} });
    useLibraryStore.setState({ items: {} });
    useDownloadStore.setState({ downloads: {}, queue: [], activeDownloads: [] });

    class MockIntersectionObserver {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    global.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;
  });

  const testQueryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  const renderWithClient = (ui: React.ReactElement) =>
    render(<QueryClientProvider client={testQueryClient}>{ui}</QueryClientProvider>);

  describe("Rendering & Page Counter", () => {
    it("should render page 1 initially and display page counter pill 1 / 3", () => {
      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      expect(screen.getByText("1 / 3")).toBeDefined();
    });
  });

  describe("LTR Navigation", () => {
    it("should advance on next page button click and ArrowRight key", async () => {
      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      expect(screen.getByText("1 / 3")).toBeDefined();

      const nextBtn = screen.getByLabelText("Halaman berikutnya");
      await act(async () => {
        fireEvent.click(nextBtn);
      });

      expect(screen.getByText("2 / 3")).toBeDefined();

      // Keyboard ArrowRight -> 3 / 3
      await act(async () => {
        fireEvent.keyDown(window, { key: "ArrowRight" });
      });

      expect(screen.getByText("3 / 3")).toBeDefined();
    });

    it("should return on previous page button click and ArrowLeft key", async () => {
      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      // Advance to page 2 first
      const nextBtn = screen.getByLabelText("Halaman berikutnya");
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      expect(screen.getByText("2 / 3")).toBeDefined();

      // Keyboard ArrowLeft -> 1 / 3
      await act(async () => {
        fireEvent.keyDown(window, { key: "ArrowLeft" });
      });

      expect(screen.getByText("1 / 3")).toBeDefined();
    });
  });

  describe("RTL Navigation Semantics", () => {
    it("should reverse directional tap & ArrowLeft/ArrowRight controls when readingDirection is rtl", async () => {
      useReaderStore.setState({
        preferences: {
          ...useReaderStore.getState().preferences,
          readingDirection: "rtl",
        },
      });

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      expect(screen.getByText("1 / 3")).toBeDefined();

      // In RTL, ArrowLeft advances to next page
      await act(async () => {
        fireEvent.keyDown(window, { key: "ArrowLeft" });
      });

      expect(screen.getByText("2 / 3")).toBeDefined();

      // In RTL, ArrowRight returns to previous page
      await act(async () => {
        fireEvent.keyDown(window, { key: "ArrowRight" });
      });

      expect(screen.getByText("1 / 3")).toBeDefined();
    });
  });

  describe("Boundaries Clamping", () => {
    it("keeps page controls within this chapter even when adjacent chapters exist", async () => {
      useHistoryStore.setState({ _hasHydrated: true });
      renderWithClient(<PagedReader sourceId="src1" mangaId="manga1" chapterId="ch1"
        prevChapterId="ch0" nextChapterId="ch2" pages={mockPages} />);
      expect(useReaderStore.getState().pageNavigation?.canPrevious).toBe(false);
      await act(async () => { useReaderStore.getState().pageNavigation?.previous?.(); });
      expect(routerReplace).not.toHaveBeenCalled();
      await act(async () => { useReaderStore.getState().pageNavigation?.seek(2); });
      expect(useReaderStore.getState().pageNavigation?.canNext).toBe(false);
      await act(async () => { useReaderStore.getState().pageNavigation?.next?.(); });
      expect(screen.getByText("3 / 3")).toBeDefined();
      expect((screen.getByLabelText("Halaman berikutnya") as HTMLButtonElement).disabled).toBe(true);
      expect(routerReplace).not.toHaveBeenCalled();
      await act(async () => { fireEvent.keyDown(window, { key: "ArrowRight" }); });
      expect(routerReplace).toHaveBeenCalledTimes(1);
    });
    it("should not navigate before page 1 or past final page when no adjacent chapters exist", async () => {
      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      // On page 1, previous should remain on page 1
      const prevBtn = screen.getByLabelText("Halaman sebelumnya");
      await act(async () => {
        fireEvent.click(prevBtn);
      });
      expect(screen.getByText("1 / 3")).toBeDefined();

      // Advance to last page (3 / 3)
      const nextBtn = screen.getByLabelText("Halaman berikutnya");
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      expect(screen.getByText("3 / 3")).toBeDefined();

      // Clicking next again should remain on 3 / 3
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      expect(screen.getByText("3 / 3")).toBeDefined();
    });
  });

  describe("Predictive Preloading & Image Priority", () => {
    it("keeps the next chapter off the network until navigation", () => {
      const prefetch = vi.spyOn(testQueryClient, "prefetchQuery");
      try {
        renderWithClient(
          <PagedReader sourceId="src1" mangaId="manga1" chapterId="ch1" nextChapterId="ch2" pages={mockPages} />
        );

        fireEvent.click(screen.getByLabelText("Halaman berikutnya"));
        expect(screen.getByText("2 / 3")).toBeDefined();
        fireEvent.click(screen.getByLabelText("Halaman berikutnya"));
        expect(screen.getByText("3 / 3")).toBeDefined();
        expect(routerPrefetch).not.toHaveBeenCalled();
        expect(prefetch).not.toHaveBeenCalled();
      } finally {
        prefetch.mockRestore();
      }
    });


    it("should render active page with priority and preload upcoming pages", () => {
      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      // Active image should have fetchpriority="high"
      const activeImage = screen.getByAltText("Page 1");
      expect(activeImage.getAttribute("fetchpriority")).toBe("high");

      // Preload container should render next pages (balanced = 2 ahead: page 1 and page 2)
      const preloadContainer = screen.getByTestId("paged-preload-container");
      expect(preloadContainer).toBeDefined();

      const preloadedImages = preloadContainer.querySelectorAll("img");
      expect(preloadedImages.length).toBe(2);
      expect(preloadedImages[0].getAttribute("src")).toContain("page-1.jpg");
      expect(preloadedImages[1].getAttribute("src")).toContain("page-2.jpg");
    });

    it("should obey preloadIntensity light by only preloading 1 page ahead", () => {
      useReaderStore.setState({
        preferences: {
          ...useReaderStore.getState().preferences,
          preloadIntensity: "light",
        },
      });

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      const preloadContainer = screen.getByTestId("paged-preload-container");
      const preloadedImages = preloadContainer.querySelectorAll("img");
      expect(preloadedImages.length).toBe(1);
      expect(preloadedImages[0].getAttribute("src")).toContain("page-1.jpg");
    });
  });

  describe("Resume & Offline Reader Contract", () => {
    it("Q63: paged progress records the page index without a fabricated offset", async () => {
      useHistoryStore.setState({
        _hasHydrated: true,
        items: {
          "src1::manga1::ch1": {
            sourceId: "src1", mangaId: "manga1", chapterId: "ch1",
            mangaTitle: "Manga 1", pageIndex: 0, pageOffset: 92, readAt: Date.now(),
          },
        },
      });
      renderWithClient(
        <PagedReader sourceId="src1" mangaId="manga1" chapterId="ch1" pages={mockPages} />
      );
      await act(async () => {
        fireEvent.click(screen.getByLabelText("Halaman berikutnya"));
      });
      const current = useHistoryStore.getState().items["src1::manga1::ch1"];
      expect(current.pageIndex).toBe(1);
      expect(current.pageOffset).toBeUndefined();
    });


    it("restores the saved page after history hydration", async () => {
      useHistoryStore.setState({
        _hasHydrated: true,
        items: {
          "src1::manga1::ch1": {
            sourceId: "src1",
            mangaId: "manga1",
            chapterId: "ch1",
            mangaTitle: "Manga 1",
            pageIndex: 2,
            readAt: Date.now(),
          },
        },
      });

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      expect(await screen.findByText("3 / 3")).toBeDefined();
    });

    it("uses the downloaded chapter URL for the active page", () => {
      const downloadId = "src1::manga1::ch1";
      useDownloadStore.setState({
        downloads: {
          [downloadId]: {
            id: downloadId,
            sourceId: "src1",
            mangaId: "manga1",
            mangaTitle: "Manga 1",
            chapterId: "ch1",
            chapterTitle: "Chapter 1",
            status: "downloaded",
            progress: 100,
            totalPages: mockPages.length,
            downloadedPages: mockPages.length,
            pages: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
        queue: [],
        activeDownloads: [],
      });

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      expect(screen.getByAltText("Page 1").getAttribute("src")).toContain(
        "/offline-images/src1::manga1::ch1/0"
      );
    });
  });

  describe("Mode Integration in ReaderView", () => {
    it("Q52: opening a far-ahead chapter never overwrites an existing milestone", () => {
      useLibraryStore.getState().addToLibrary({
        sourceId: "src1", mangaId: "manga1", title: "Manga 1",
        addedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        highestMilestoneChapterId: "ch30", highestMilestoneIndex: 30,
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <ReaderView sourceId="src1" mangaId="manga1" chapterId="ch100"
            initialDetail={{ contentRating: "safe", id: "manga1", title: "Manga 1", coverUrl: "/cover.jpg", description: "", genres: [], status: "ONGOING" }}
            initialChapters={[
              { id: "ch100", mangaId: "manga1", number: 100, title: "Chapter 100", date: "2026-01-02" },
              { id: "ch30", mangaId: "manga1", number: 30, title: "Chapter 30", date: "2026-01-01" },
            ]}
            initialPages={mockPages} />
        </QueryClientProvider>
      );
      expect(useLibraryStore.getState().getLibraryItem("src1", "manga1")?.highestMilestoneChapterId).toBe("ch30");
      expect(useHistoryStore.getState().items["src1::manga1::ch100"]).toBeDefined();
    });

    it("should render PagedReader when readingMode === 'paged'", () => {
      useReaderStore.setState({
        preferences: {
          ...useReaderStore.getState().preferences,
          readingMode: "paged",
        },
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <ReaderView
            sourceId="src1"
            mangaId="manga1"
            chapterId="ch1"
            initialDetail={{ contentRating: "safe", id: "manga1", title: "Manga 1", coverUrl: "/cover.jpg", description: "", genres: [], status: "ONGOING" }}
            initialChapters={[{ id: "ch1", mangaId: "manga1", number: 1, title: "Ch 1", date: "2026-01-01" }]}
            initialPages={mockPages}
          />
        </QueryClientProvider>
      );

      // Should render PagedReader counter pill 1 / 3
      expect(screen.getByText("1 / 3")).toBeDefined();
    });

    it("completes the final chapter with 100% progress when no nextChapterId exists and all pages decoded", async () => {
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, value: 800 });
      Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, value: 1200 });
      Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: vi.fn().mockResolvedValue(undefined) });

      useHistoryStore.setState({
        items: {
          "src1::manga1::ch1": {
            sourceId: "src1",
            mangaId: "manga1",
            chapterId: "ch1",
            mangaTitle: "Manga 1",
            readAt: Date.now(),
            pageIndex: 0,
            totalPages: 3,
            progressPercent: 0,
          },
        },
      });

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={mockPages}
        />
      );

      // Load page 0
      const img0 = screen.getByRole("img");
      await act(async () => {
        fireEvent.load(img0);
      });

      // Advance to page 1 and load it
      const nextBtn = screen.getByLabelText("Halaman berikutnya");
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      const img1 = screen.getByRole("img");
      await act(async () => {
        fireEvent.load(img1);
      });

      // Advance to page 2 and load it
      await act(async () => {
        fireEvent.click(nextBtn);
      });
      expect(screen.getByText("3 / 3")).toBeDefined();
      const img2 = screen.getByRole("img");
      await act(async () => {
        fireEvent.load(img2);
      });

      const historyItem = useHistoryStore.getState().items["src1::manga1::ch1"];
      expect(historyItem?.progressPercent).toBe(100);
    });

    it("ignores ArrowRight/ArrowLeft page shortcuts while a modal dialog is open", () => {
      renderWithClient(
        <>
          <PagedReader sourceId="src1" mangaId="manga1" chapterId="ch1" pages={mockPages} />
          <div role="dialog" aria-modal="true">Modal Terbuka</div>
        </>
      );

      expect(screen.getByText("1 / 3")).toBeDefined();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(screen.getByText("1 / 3")).toBeDefined();
      fireEvent.keyDown(window, { key: "ArrowLeft" });
      expect(screen.getByText("1 / 3")).toBeDefined();
    });
  });

  describe("Dock completion & Data Saver proxy bypass", () => {
    it("D-010: dock next-chapter obeys canCompleteChapter through ReaderShell and PagedReader", async () => {
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, value: 800 });
      Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { configurable: true, value: 1200 });
      Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: vi.fn().mockResolvedValue(undefined) });

      const twoPages = [
        { index: 0, url: "http://example.com/page-0.jpg" },
        { index: 1, url: "http://example.com/page-1.jpg" },
      ];
      const chapters = [
        { id: "ch2", mangaId: "manga1", number: 2, title: "Chapter 2", date: "2026-01-02" },
        { id: "ch1", mangaId: "manga1", number: 1, title: "Chapter 1", date: "2026-01-01" },
      ];

      useHistoryStore.setState({
        _hasHydrated: true,
        items: {
          "src1::manga1::ch1": {
            sourceId: "src1",
            mangaId: "manga1",
            chapterId: "ch1",
            mangaTitle: "Manga 1",
            readAt: Date.now(),
            pageIndex: 0,
            totalPages: 2,
            progressPercent: 0,
          },
        },
      });

      const { unmount } = renderWithClient(
        <ReaderShell
          sourceId="src1"
          mangaId="manga1"
          currentChapterId="ch1"
          chapters={chapters}
          mangaTitle="Manga 1"
          chapterTitle="Chapter 1"
        >
          <PagedReader
            managedChrome
            sourceId="src1"
            mangaId="manga1"
            chapterId="ch1"
            nextChapterId="ch2"
            pages={twoPages}
          />
        </ReaderShell>
      );

      // Load only page 0 (page 1 has not loaded yet)
      await act(async () => {
        fireEvent.load(screen.getByRole("img", { name: "Page 1" }));
      });

      fireEvent.click(screen.getByRole("button", { name: "Chapter berikutnya" }));
      expect(routerReplace).toHaveBeenCalledWith("/manga/src1/manga1/read/ch2");
      expect(useHistoryStore.getState().items["src1::manga1::ch1"]?.progressPercent).toBe(0);

      // Now load page 1 too and retry completion via registered handler
      routerReplace.mockClear();
      endNavigationIntent();
      await act(async () => {
        useReaderStore.getState().pageNavigation?.seek(1);
      });
      await act(async () => {
        fireEvent.load(screen.getByRole("img", { name: "Page 2" }));
      });

      fireEvent.click(screen.getByRole("button", { name: "Chapter berikutnya" }));
      expect(routerReplace).toHaveBeenCalledWith("/manga/src1/manga1/read/ch2");
      expect(useHistoryStore.getState().items["src1::manga1::ch1"]?.progressPercent).toBe(100);

      unmount();
      expect(useReaderStore.getState().chapterCompletionHandler).toBeNull();
    });

    it("keeps /api/proxy/image URLs unoptimized in preload container even when dataSaver is true", () => {
      useSettingsStore.setState({ dataSaver: true });
      const pages = [
        { index: 0, url: "/api/proxy/image?url=https%3A%2F%2Fcdn.example.com%2F0.jpg&sig=a" },
        { index: 1, url: "/api/proxy/image?url=https%3A%2F%2Fcdn.example.com%2F1.jpg&sig=b" },
        { index: 2, url: "https://direct-cdn.example.com/2.jpg" },
      ];

      renderWithClient(
        <PagedReader
          sourceId="src1"
          mangaId="manga1"
          chapterId="ch1"
          pages={pages}
        />
      );

      const preloadContainer = screen.getByTestId("paged-preload-container");
      const preloadedImages = preloadContainer.querySelectorAll("img");
      // dataSaver = true + balanced preload => lookAheadWindow is 1 (only page 1 preloaded)
      expect(preloadedImages).toHaveLength(1);
      expect(preloadedImages[0].getAttribute("src")).toBe(pages[1].url);
      expect(preloadedImages[0].getAttribute("src")).not.toContain("/_next/image");
    });
  });
});
