import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { useUpdateStore } from "@/shared/store/update-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { MangaCard, CollapsibleBadgeRow } from "../manga-card";

vi.mock("next/navigation", () => ({
  usePathname: () => "/search",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("../../bookmark-button", () => ({
  BookmarkButton: ({ manga, sourceId }: { manga: { title: string; id: string }; sourceId: string }) => (
    <button type="button" className="size-11" data-source-id={sourceId} data-manga-id={manga.id} aria-label={`Simpan ${manga.title} ke rak`} />
  ),
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getDetail: vi.fn(),
  },
}));

describe("CollapsibleBadgeRow", () => {
  it("renders up to 2 badges without overflow indicator", () => {
    render(
      <CollapsibleBadgeRow
        badges={[
          <span key="1">ONGOING</span>,
          <span key="2">MANHWA</span>,
        ]}
      />
    );

    expect(screen.getByText("ONGOING")).toBeDefined();
    expect(screen.getByText("MANHWA")).toBeDefined();
    expect(screen.queryByText(/\+/)).toBeNull();
  });

  it("collapses 3 badges into 2 visible badges and a +1 overflow indicator", () => {
    render(
      <CollapsibleBadgeRow
        badges={[
          <span key="1">ONGOING</span>,
          <span key="2">MANHWA</span>,
          <span key="3">DIBACA</span>,
        ]}
      />
    );

    expect(screen.getByText("ONGOING")).toBeDefined();
    expect(screen.getByText("MANHWA")).toBeDefined();
    expect(screen.queryByText("DIBACA")).toBeNull();
    expect(screen.getByText("+1")).toBeDefined();
  });
});

describe("MangaCard", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSettingsStore.setState({ hideNsfw: true });

    class ImmediateIntersectionObserver {
      private callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.callback(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      disconnect() {}
      unobserve() {}
      takeRecords() { return []; }
      root = null;
      rootMargin = "0px";
      thresholds = [0];
    }

    vi.stubGlobal("IntersectionObserver", ImmediateIntersectionObserver);
  });

  it("renders discovery variant with title, cover, and metadata", () => {
    render(
      <MangaCard
        variant="discovery"
        sourceId="shinigami"
        manga={{
          id: "solo-max-level-newbie",
          title: "Solo Max-Level Newbie",
          coverUrl: "https://example.com/cover.jpg",
          latestChapter: "Chapter 150",
          score: 9.2,
          format: "MANHWA",
        }}
      />
    );

    expect(screen.getByRole("heading", { name: "Solo Max-Level Newbie" })).toBeDefined();
    expect(screen.getByText("Chapter 150")).toBeDefined();
    expect(screen.getByText("9.2")).toBeDefined();
  });

  it.each(["grid", "list", "rank"] as const)("keeps source, chapter, rating and verified relative time in shared metadata (%s)", variant => {
    const { container } = render(<MangaCard variant={variant} sourceId="shinigami" allowDetailFetch={false} manga={{
      id: "metadata", title: "A long comic title with many words that should never become a third line", coverUrl: "", description: "A long synopsis.", latestChapter: "Chapter 952", latestChapterTime: new Date(Date.now() - 23 * 3600_000).toISOString(), score: 8.6, format: "MANHWA", contentRating: "safe",
    }} />);
    const title = screen.getByRole("heading", { name: /A long comic title/ });
    expect(title.className).toContain("line-clamp-2");
    const row = container.querySelector('[data-card-slot="release-metadata"]');
    expect(row).toBeTruthy();
    expect(row?.querySelector('[data-card-slot="chapter-rating"]')?.textContent).toContain("8.6");
    expect(row?.querySelector('[data-card-slot="release-time"]')?.getAttribute("aria-label")).toBe("23 jam lalu");
    expect(row?.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
  });

  it("does not borrow a release date from a primary source for its alternate", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["komiku"] });
    const { container } = render(<MangaCard variant="list" sourceId="komiku" allowDetailFetch={false} savedLibraryCard
      sourceBindings={[{ sourceId: "mangadex", mangaId: "other", title: "Alternate" }]} canonicalDetailHref="/catalog/saved/saved-id"
      manga={{ id: "main", title: "Alternate", coverUrl: "", latestChapter: "Chapter 3", latestChapterTime: "2026-01-01T00:00:00Z" }} />);
    expect(container.querySelector('[data-card-slot="release-time"]')).toBeNull();
  });

  it("keeps compact title and metadata full width with the menu on the cover", () => {
    const title = "Sepulang dari Perjalanan Panjang, Aku Membuka Perpustakaan di Kota Lain";
    const { container } = render(<MangaCard variant="list" sourceId="shinigami" allowDetailFetch={false} manga={{
      id:"compact-title", title, coverUrl:"", latestChapter:"Chapter 49", contentRating:"safe",
    }} />);
    const heading = screen.getByRole("heading", {name:title});
    expect(heading.getAttribute("title")).toBe(title);
    expect(heading.className).toContain("line-clamp-2");
    expect(heading.className).not.toContain("me-14");
    expect(heading.className).not.toContain("pr-10");
    expect(container.querySelector('[data-card-slot="release-metadata"]')?.className).not.toContain("me-14");
    const menu = screen.getByRole("button", {name:`Opsi untuk ${title}`});
    expect(menu.closest("div.absolute")?.className).toContain("left-1");
    expect(menu.closest("div.absolute")?.className).toContain("top-1");
  });

  it.each(["grid", "compact"] as const)(
    "opens the only eligible source directly in %s view",
    (viewMode) => {
      render(
        <MangaCard
          variant="discovery"
          viewMode={viewMode}
          sourceId="shinigami"
          sourceBindings={[{ sourceId: "mangadex", mangaId: "verified-alternative", title: "Work" }]}
          manga={{ id: "disabled-primary", title: "Work", coverUrl: "", description: "Sinopsis sampel." }}
        />
      );
      const links = screen.getAllByRole("link", { name: /Lihat Work/ });
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        expect(link.getAttribute("href")).toContain("/manga/mangadex/verified-alternative");
        expect(link.getAttribute("aria-haspopup")).toBeNull();
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      const bookmark = screen.getByRole("button", { name: "Simpan Work ke rak" });
      expect(bookmark.getAttribute("data-source-id")).toBe("mangadex");
      expect(bookmark.getAttribute("data-manga-id")).toBe("verified-alternative");
    }
  );

  it("opens a read-only canonical detail for explicitly safe multi-provider observations", () => {
    render(<MangaCard sourceId="shinigami" sourceBindings={[
      {sourceId:"shinigami",mangaId:"a",title:"Work",contentRating:"safe"},
      {sourceId:"mangadex",mangaId:"b",title:"Work",contentRating:"safe"},
    ]} manga={{id:"a",title:"Work",coverUrl:"",contentRating:"safe"}} />);
    const link = screen.getByRole("link",{name:"Lihat katalog Work"});
    expect(link.getAttribute("href")).toContain("/catalog/observed?");
    expect(link.getAttribute("aria-haspopup")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it.each(["grid", "list", "rank", "discovery"] as const)("opens detail for two eligible sources and reserves the picker for overflow (%s)", variant => {
    render(
      <MangaCard variant={variant}
        sourceId="shinigami"
        sourceBindings={[
          { sourceId: "shinigami", mangaId: "a", title: "Work" },
          { sourceId: "mangadex", mangaId: "b", title: "Work" },
        ]}
        manga={{ id: "a", title: "Work", coverUrl: "", description: "Story" }}
      />
    );
    const link = screen.getByRole("link", { name: "Lihat Work" });
    expect(link.getAttribute("href")).toContain("/shinigami/a");
    expect(link.querySelector("button, a")).toBeNull();
    expect(fireEvent.click(link)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Opsi untuk Work" }).closest("a")).toBeNull();
  });

  it("does not expose an empty collection management action", async () => {
    render(<MangaCard sourceId="shinigami" manga={{ id:"one", title:"Single Work", coverUrl:"" }}
      workIdentityActions={{ sourceBindingsCount:1, canUndoMerge:false }} />);
    const trigger = screen.getByRole("button", {name:"Opsi untuk Single Work"});
    fireEvent.keyDown(trigger, {key:"Enter"});
    await screen.findByRole("menuitem", {name:"Pilih sumber"});
    expect(screen.queryByRole("menuitem", {name:"Kelola koleksi"})).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not navigate to a disabled or missing canonical source", () => {
    render(
      <MangaCard
        sourceId="shinigami"
        sourceBindings={[{ sourceId: "missing-source", mangaId: "a", title: "Work" }]}
        manga={{ id: "a", title: "Work", coverUrl: "" }}
      />
    );
    const link = screen.getByRole("link", { name: "Lihat Work" });
    expect(link.getAttribute("href")).toMatch(/^\/catalog\/saved\//);
    expect(fireEvent.click(link)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("preserves the cover and detail link for a saved card with an unavailable source", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["mangadex"] });
    render(<MangaCard sourceId="mangadex" manga={{ id: "disabled", title: "Saved work", coverUrl: "" }}
      canonicalDetailHref="/catalog/saved/saved-id" showSourceBadge savedLibraryCard />);

    const link = screen.getByRole("link", { name: "Lihat katalog Saved work" });
    expect(link.getAttribute("href")).toBe("/catalog/saved/saved-id");
    expect(link.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByText("Sumber belum tersedia")).toBeTruthy();
    expect(screen.queryByText(/Cari alternatif|Sumber Nonaktif|Chapter terbaru belum tersedia/)).toBeNull();
  });

  it("does not label a saved primary's latest chapter with the active alternate's provider", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["komiku"] });
    render(<MangaCard sourceId="komiku" manga={{ id: "primary", title: "Saved work", coverUrl: "", latestChapter: "Chapter 42" }}
      sourceBindings={[{ sourceId: "mangadex", mangaId: "alternate", title: "Saved work" }]}
      canonicalDetailHref="/catalog/saved/saved-id" showSourceBadge savedLibraryCard />);
    expect(screen.getByText("MangaDex")).toBeTruthy();
    expect(screen.queryByText("Chapter 42")).toBeNull();
  });

  it.each([undefined, "previous-edition", "alternate"])("matches the displayed alternate's exact chapter identity (%s)", (detectedMangaId) => {
    useSourcePreferencesStore.setState({ disabledSources: ["komiku"] });
    render(<MangaCard sourceId="komiku" manga={{ id: "primary", title: "Saved work", coverUrl: "" }}
      sourceBindings={[{ sourceId: "mangadex", mangaId: "alternate", title: "Saved work" }]}
      savedChapterUpdates={[{
        sourceId: "komiku", mangaId: "primary", mangaTitle: "Saved work", latestChapterId: "chapter-55",
        latestChapterTitle: "Chapter 55", detectedSourceId: "mangadex", detectedMangaId, isAlternateSource: true,
      }]}
      canonicalDetailHref="/catalog/saved/saved-id" showSourceBadge savedLibraryCard />);
    expect(Boolean(screen.queryByText("Chapter 55"))).toBe(detectedMangaId === "alternate");
  });

  it.each(["grid", "compact", "rank"] as const)(
    "blocks navigation when the only non-aggregated source is disabled (%s)",
    (mode) => {
      useSourcePreferencesStore.setState({ disabledSources: ["mangadex"] });
      render(
        <MangaCard
          variant={mode === "rank" ? "rank" : "discovery"}
          viewMode={mode === "compact" ? "compact" : "grid"}
          sourceId="mangadex"
          manga={{
            id: "disabled-sole-source",
            title: "Unavailable Solo",
            coverUrl: "",
            description: "A source-specific result.",
          }}
        />
      );
      const link = screen.getByRole("link", { name: "Lihat Unavailable Solo" });
      expect(link.getAttribute("href")).toContain("/catalog/saved/");
      expect(fireEvent.click(link)).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );

  it("keeps compact reading availability and publication status visible with a direct recovery action", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["mangadex"] });
    const title = "A long title that should appear once beside the missing cover";
    render(
      <MangaCard
        viewMode="compact"
        sourceId="mangadex"
        manga={{
          id: "compact-source-recovery",
          title,
          coverUrl: "",
          description: "A source-specific result.",
          status: "ONGOING",
        }}
      />
    );
    expect(screen.getAllByText(title)).toHaveLength(1);
    expect(screen.getByText("Sampul tidak tersedia")).toBeTruthy();
    expect(screen.getByText("Chapter terbaru belum tersedia")).toBeTruthy();
    expect(screen.getByText("Sumber tidak tersedia")).toBeTruthy();
    expect(screen.getByText("Berlanjut")).toBeTruthy();
    expect(screen.getByRole("link", {name: "Lihat " + title}).getAttribute("href")).toContain("/catalog/saved/");
    expect(screen.getByRole("button", {name: "Opsi untuk " + title})).toBeDefined();
  });

  it("lazily hydrates and sanitizes a missing compact-card synopsis", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(apiClient.getDetail).mockResolvedValue({
      id: "missing-synopsis",
      title: "Missing Synopsis",
      coverUrl: "https://example.com/cover.jpg",
      description:
        "&lt;p&gt;&lt;strong&gt;Sinopsis:&lt;/strong&gt;&lt;br /&gt;Cerita bersih dari detail.&lt;/p&gt;&lt;p&gt;&lt;strong&gt;Download Batch&lt;/strong&gt; Chapter 01-10&lt;/p&gt;",
      status: "ONGOING",
      genres: [],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MangaCard
          variant="discovery"
          viewMode="compact"
          sourceId="shinigami"
          manga={{
            id: "missing-synopsis",
            title: "Missing Synopsis",
            coverUrl: "https://example.com/cover.jpg",
            contentRating: "safe",
          }}
        />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Cerita bersih dari detail.")).toBeDefined();
    });
    expect(apiClient.getDetail).toHaveBeenCalledWith(
      "shinigami",
      "missing-synopsis",
      expect.objectContaining({ signal: expect.anything() })
    );

    queryClient.clear();
  });

  it("deduplicates simultaneous synopsis enrichment for the same manga", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(apiClient.getDetail).mockResolvedValue({
      id: "same-manga",
      title: "Same Manga",
      coverUrl: "https://example.com/cover.jpg",
      description: "Sinopsis yang sama.",
      status: "ONGOING",
      genres: [],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <>
          <MangaCard
            variant="discovery"
            viewMode="compact"
            sourceId="shinigami"
            manga={{
              id: "same-manga",
              title: "Same Manga",
              coverUrl: "https://example.com/cover.jpg",
              contentRating: "safe",
            }}
          />
          <MangaCard
            variant="discovery"
            viewMode="compact"
            sourceId="shinigami"
            manga={{
              id: "same-manga",
              title: "Same Manga Copy",
              coverUrl: "https://example.com/cover.jpg",
              contentRating: "safe",
            }}
          />
        </>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(apiClient.getDetail).toHaveBeenCalledTimes(1);
    });

    queryClient.clear();
  });

  it("renders rank variant with ranking number and top-3 visual hierarchy", () => {
    const { rerender } = render(
      <MangaCard
        variant="rank"
        sourceId="shinigami"
        rank={1}
        manga={{
          id: "manga-top-1",
          title: "Top Manga 1",
          coverUrl: "https://example.com/cover1.jpg",
          latestChapter: "Ch. 50",
          latestChapterTime: "2026-09-26T20:00:00.000Z",
          score: 9.8,
        }}
      />
    );

    const rank1Badge = screen.getByText("#01");
    expect(rank1Badge).toBeDefined();
    expect(rank1Badge.className).toContain("ink-caption");
    expect(rank1Badge.className).toContain("ink-caption-accent");

    rerender(
      <MangaCard
        variant="rank"
        sourceId="shinigami"
        rank={2}
        manga={{
          id: "manga-top-2",
          title: "Top Manga 2",
          coverUrl: "https://example.com/cover2.jpg",
          latestChapter: "Ch. 40",
          score: 9.5,
        }}
      />
    );

    const rank2Badge = screen.getByText("#02");
    expect(rank2Badge.className).toContain("ink-caption");
    expect(rank2Badge.className).toContain("ink-caption-accent");

    rerender(
      <MangaCard
        variant="rank"
        sourceId="shinigami"
        rank={3}
        manga={{
          id: "manga-top-3",
          title: "Top Manga 3",
          coverUrl: "https://example.com/cover3.jpg",
          latestChapter: "Ch. 30",
          score: 9.3,
        }}
      />
    );

    const rank3Badge = screen.getByText("#03");
    expect(rank3Badge.className).toContain("ink-caption");
    expect(rank3Badge.className).toContain("ink-caption-accent");

    // Test string rank coercion (e.g. "1" as string)
    rerender(
      <MangaCard
        variant="rank"
        sourceId="shinigami"
        rank={"1" as unknown as number}
        manga={{
          id: "manga-top-1",
          title: "Top Manga 1",
          coverUrl: "https://example.com/cover1.jpg",
        }}
      />
    );
    expect(screen.getByText("#01").className).toContain("ink-caption-accent");

    // Test rank > 3 default badge
    rerender(
      <MangaCard
        variant="rank"
        sourceId="shinigami"
        rank={15}
        manga={{
          id: "manga-top-15",
          title: "Top Manga 15",
          coverUrl: "https://example.com/cover15.jpg",
        }}
      />
    );
    const rank15Badge = screen.getByText("#15");
    expect(rank15Badge.className).toContain("ink-caption");
    expect(rank15Badge.className).not.toContain("ink-caption-accent");
  });

  it("renders progress variant with percentage, Lanjut button, CSS var progress width, and 100% color-coding", () => {
    const { rerender } = render(
      <MangaCard
        variant="progress"
        sourceId="shinigami"
        progressPercent={45}
        chapterTitle="Chapter 45"
        chapterId="ch-45"
        manga={{
          id: "reading-manga",
          title: "Reading Manga",
          coverUrl: "https://example.com/cover.jpg",
        }}
      />
    );

    expect(screen.getByText("45%")).toBeDefined();
    expect(screen.getByText("Lanjut")).toBeDefined();
    expect(screen.getByText("45%").className).toContain("text-accent");
    const progressbar = screen.getByRole("progressbar");
    expect(progressbar.className).toContain("ink-progress-fill");
    expect(progressbar.style.getPropertyValue("--progress-width")).toBe("45%");
    expect(progressbar.style.width).toBe("");

    rerender(
      <MangaCard
        variant="progress"
        sourceId="shinigami"
        progressPercent={100}
        chapterTitle="Chapter 100"
        chapterId="ch-100"
        manga={{
          id: "reading-manga",
          title: "Reading Manga",
          coverUrl: "https://example.com/cover.jpg",
        }}
      />
    );

    expect(screen.getByText("100%")).toBeDefined();
    // 100% should use status success color
    expect(screen.getByText("100%").className).toContain("status-success");
  });

  it("supports animateReveal and index props without throwing", () => {
    const { container } = render(
      <MangaCard
        variant="discovery"
        sourceId="shinigami"
        animateReveal={true}
        index={2}
        manga={{
          id: "manga-reveal",
          title: "Reveal Manga",
          coverUrl: "https://example.com/cover.jpg",
        }}
      />
    );

    expect(screen.getByRole("heading", { name: "Reveal Manga" })).toBeDefined();
    expect(container.firstChild).toBeDefined();
  });

  it("hides the full backlog at the latest series position and shows the next release", async () => {
    const { HistoryCard } = await import("../history-card");
    const work = { sourceId: "shinigami", mangaId: "work", mangaTitle: "Work", savedTitleId: "saved" };
    const item = { ...work, readAt: 1, chapterId: "118", chapterTitle: "Chapter 118", seriesProgressPercent: 100 };
    const release = (n: number) => ({
      ...work, latestChapterId: String(n), latestChapterNumber: n,
      unreadChapters: Array.from({ length: n }, (_, i): [null, number] => [null, i + 1]),
    });
    useHistoryStore.setState({ items: { latest: item } });
    useUpdateStore.setState({ items: { saved: release(118) } });
    render(<HistoryCard item={item} clarifyProgress />);
    expect(screen.getByText("100% judul")).toBeTruthy();
    expect(screen.queryByTestId("unread-chapters")).toBeNull();
    expect(screen.queryByText("Baru")).toBeNull();
    act(() => useUpdateStore.setState({ items: { saved: release(119) } }));
    expect(screen.getByTestId("unread-chapters").textContent).toBe("1");
  });

  it("preserves 100% progress and displays Baru badge when new chapter release exists in updateStore", () => {
    useUpdateStore.setState({
      items: {
        "shinigami::machinaots": {
          sourceId: "shinigami",
          mangaId: "machinaots",
          mangaTitle: "Machinaots",
          latestChapterId: "ch-51",
          seenAt: undefined,
        },
      },
    });

    render(
      <MangaCard
        variant="progress"
        sourceId="shinigami"
        progressPercent={100}
        chapterTitle="Chapter 50"
        chapterId="ch-50"
        manga={{
          id: "machinaots",
          title: "Machinaots",
          coverUrl: "https://example.com/cover.jpg",
        }}
      />
    );

    expect(screen.getByText("Baru")).toBeDefined();
    expect(screen.getByText("100%")).toBeDefined();
    expect(screen.queryByText("95%")).toBeNull();
  });

  it("preserves 100% progress and avoids 100% completed badge when manga status is ongoing", () => {
    render(
      <MangaCard
        variant="progress"
        sourceId="shinigami"
        progressPercent={100}
        chapterTitle="Chapter 50"
        chapterId="ch-50"
        manga={{
          id: "ongoing-series",
          title: "Ongoing Series",
          coverUrl: "https://example.com/cover.jpg",
          status: "ONGOING",
        }}
      />
    );

    expect(screen.getByText("100%")).toBeDefined();
    expect(screen.queryByText("95%")).toBeNull();
  });

  it("hides confirmed restricted cached records and source-only adult cards without rendering a title, cover or link", () => {
    const { container, rerender } = render(
      <MangaCard sourceId="shinigami" manga={{
        id: "restricted", title: "Sensitive title", coverUrl: "https://example.com/sensitive.jpg", contentRating: "erotica",
      }} />
    );
    expect(container.childElementCount).toBe(0);
    expect(screen.queryByText("Sensitive title")).toBeNull();
    expect(screen.queryByRole("link", { name: /Sensitive title/ })).toBeNull();
    expect(screen.queryByTestId("unverified-cover")).toBeNull();

    rerender(<MangaCard sourceId="doujindesu" manga={{
      id: "source-only", title: "Old source-only title", coverUrl: "https://example.com/source.jpg", contentRating: "safe",
    }} />);
    expect(container.childElementCount).toBe(0);
    expect(screen.queryByText("Old source-only title")).toBeNull();
  });

  it.each([
    ["discovery", "grid"],
    ["discovery", "compact"],
    ["rank", "grid"],
    ["progress", "grid"],
  ] as const)("renders normal cover for unrated/missing-rating titles in safe mode (D-01) for %s/%s cards", (variant, viewMode) => {
    const { container } = render(<MangaCard
      variant={variant}
      viewMode={viewMode}
      sourceId="shinigami"
      manga={{ id: "unknown-title", title: "Unknown title", coverUrl: "https://example.com/unverified.jpg", description: "Known fixture text" }}
    />);
    expect(screen.queryByTestId("unverified-cover")).toBeNull();
    expect(container.querySelector("img")).toBeTruthy();
    expect(screen.getByText("Unknown title")).toBeTruthy();
  });

  it("keeps explicit adult titles strictly restricted in safe mode", () => {
    const { container } = render(<MangaCard
      variant="discovery" viewMode="grid" sourceId="shinigami"
      manga={{ id: "adult-title", title: "Adult title", coverUrl: "https://example.com/adult.jpg", contentRating: "erotica" }}
    />);
    expect(container.childElementCount).toBe(0);
    expect(screen.queryByText("Adult title")).toBeNull();
  });

  it("renders Posisi baca belum tersedia when chapter metadata is missing and preserves % judul/% chapter & Chapter 0", async () => {
    const { HistoryCard } = await import("../history-card");

    const { rerender } = render(
      <HistoryCard
        clarifyProgress
        item={{
          sourceId: "komiku-ii",
          mangaId: "515214::solo-leveling",
          chapterId: "515214::565688",
          mangaTitle: "Missing Meta Series",
          totalChapters: 20,
          readAt: 1000,
        }}
      />
    );
    expect(screen.getByText("Posisi baca belum tersedia")).toBeDefined();
    expect(screen.queryByText(/Baru mulai/)).toBeNull();
    expect(screen.queryByText(/515214::565688/)).toBeNull();

    rerender(
      <HistoryCard
        clarifyProgress
        item={{
          sourceId: "komiku-ii",
          mangaId: "515214::solo-leveling",
          chapterId: "515214::100",
          mangaTitle: "Chapter Zero Series",
          chapterNumber: 0,
          readAt: 2000,
        }}
      />
    );
    expect(screen.getByText("Chapter 0")).toBeDefined();
    expect(screen.getByText("Baru mulai")).toBeDefined();

    rerender(
      <HistoryCard
        clarifyProgress
        item={{
          sourceId: "shinigami",
          mangaId: "s-1",
          chapterId: "ch-5",
          mangaTitle: "Series Progress",
          chapterTitle: "Chapter 5",
          seriesProgressPercent: 45,
          readAt: 3000,
        }}
      />
    );
    expect(screen.getByText("45% judul")).toBeDefined();

    rerender(
      <HistoryCard
        clarifyProgress
        item={{
          sourceId: "shinigami",
          mangaId: "s-2",
          chapterId: "ch-5",
          mangaTitle: "Chapter Progress",
          chapterTitle: "Chapter 5",
          progressPercent: 60,
          readAt: 4000,
        }}
      />
    );
    expect(screen.getByText("60% chapter")).toBeDefined();

    rerender(
      <HistoryCard
        clarifyProgress
        item={{
          sourceId: "komiku",
          mangaId: "partial-history",
          chapterId: "current",
          mangaTitle: "Posisi halaman tersimpan",
          chapterTitle: "Chapter 49",
          pageIndex: 9,
          totalPages: 14,
          readAt: 5000,
        }}
      />
    );
    expect(screen.getByText("64% chapter")).toBeDefined();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("64");
  });

});
