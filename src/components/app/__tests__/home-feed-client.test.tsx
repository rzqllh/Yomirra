import {
  act,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { HomeFeedClient } from "@/components/home/home-feed-client";
import { HomeView } from "@/components/home/home-view";
import { EditorialSpotlight } from "@/components/home/editorial-spotlight";
import { HomeHero, HERO_COLLAGE_CACHE_KEY, isVerifiedSafeHeroCandidate } from "@/components/home/home-hero";
import { HomeLeaderboardPanel } from "@/components/home/home-leaderboard-panel";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useBootStore } from "@/shared/store/boot-store";
import {
  isConfidentHomeDuplicate,
  selectSpotlightItems,
  type HomeFeedManga,
} from "@/components/home/home-feed-selection";

const motionState = vi.hoisted(() => ({ reduced: false }));

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return {
    ...actual,
    useReducedMotion: () => motionState.reduced,
  };
});

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh }),
  useSearchParams: () => new URLSearchParams(),
}));

// Reuse each test's mutable legacy getter for the new per-source selector.
function readMockHistoryBySource() {
  return mockHistoryState.getContinueReading();
}

let mockHistoryState = {
  _hasHydrated: true,
  items: {} as Record<string, unknown>,
  getContinueReading: () => [
    {
      sourceId: "source-a",
      mangaId: "solo-leveling",
      mangaTitle: "Solo Leveling",
      chapterId: "100",
      chapterTitle: "Chapter 100",
      coverUrl: "https://example.com/cover.jpg",
      progressPercent: 50,
    },
  ],
  getContinueReadingBySource: readMockHistoryBySource,
  removeMangaHistory: vi.fn(),
};

vi.mock("@/shared/store/history-store", () => ({
  useHistoryStore: (selector?: (state: typeof mockHistoryState) => unknown) =>
    typeof selector === "function"
      ? selector(mockHistoryState)
      : mockHistoryState,
}));

const mockSettingsState = {
  notifyForAllLibraryItems: true,
  mutedMangaKeys: [],
  hideNsfw: false,
  listingViewMode: "compact",
  perTitleSourcePreferences: {},
};

vi.mock("@/shared/store/settings-store", () => ({
  useSettingsStore: Object.assign(
    (selector?: (state: typeof mockSettingsState) => unknown) =>
      typeof selector === "function"
        ? selector(mockSettingsState)
        : mockSettingsState,
    { getState: () => mockSettingsState }
  ),
}));

vi.mock("@/shared/hooks/use-nsfw-source-ids", () => {
  const ids = new Set<string>();
  return { useNsfwSourceIds: () => ({ status: "KNOWN", ids }) };
});

vi.mock("@/shared/hooks/use-mounted", () => ({
  useMounted: () => true,
}));

vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({ user: null }),
}));

const sources = vi.hoisted(() => ({ status: "success", fetchStatus: "idle" }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: () => ({ data: null, isLoading: false, ...sources }),
  };
});

const samplePopular: HomeFeedManga[] = [
  {
    id: "manga-1",
    title: "Manga Test 1",
    coverUrl: "https://example.com/1.jpg",
    sourceId: "source-a",
    sourceName: "Source A",
    score: 8.5,
    latestChapter: "Ch. 120",
  },
  {
    id: "manga-2",
    title: "Manga Test 2",
    coverUrl: "https://example.com/2.jpg",
    sourceId: "source-a",
    sourceName: "Source A",
    score: 9,
    latestChapter: "Ch. 45",
  },
  {
    id: "manga-b-1",
    title: "Manga Source B",
    coverUrl: "https://example.com/b1.jpg",
    sourceId: "source-b",
    sourceName: "Source B",
    score: 9.5,
    latestChapter: "Ch. 10",
  },
];

const sampleLatest: HomeFeedManga[] = [
  {
    id: "manga-feat-1",
    title: "Featured Manga Alpha",
    coverUrl: "https://example.com/feat1.jpg",
    sourceId: "source-a",
    sourceName: "Source A",
    latestChapter: "Ch. 50",
    description: "Sinopsis petualangan epik komik alpha.",
    contentRating: "safe",
  },
  {
    id: "manga-feat-2",
    title: "Featured Manga Beta",
    coverUrl: "https://example.com/feat2.jpg",
    sourceId: "source-b",
    sourceName: "Source B",
    latestChapter: "Ch. 12",
    description: "Sinopsis komik beta yang mendebarkan.",
    contentRating: "safe",
  },
];

describe("Yomirra Editorial Home Components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    motionState.reduced = false;
    mockSettingsState.hideNsfw = false;
    useSourcePreferencesStore.setState({ disabledSources: [], hiddenFromHomeSources: [] });
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("Spotlight content safety", () => {
    it("renders artwork and synopsis for unrated titles without positive adult signals (D-01)", () => {
      mockSettingsState.hideNsfw = true;
      const { container } = render(<EditorialSpotlight
        sourceId="shinigami" sourceName="Shinigami"
        manga={{ id: "unknown-home", title: "Unknown home", coverUrl: "https://example.com/unverified-spotlight.jpg", description: "Unreviewed synopsis" }}
      />);
      expect(screen.queryByText(/Rating belum terverifikasi/)).toBeNull();
      expect(container.querySelector('img[src*="unverified-spotlight"]')).toBeTruthy();
      expect(screen.getByText("Unreviewed synopsis")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Unknown home" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Lihat komik" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Lihat komik Unknown home" })).toBeNull();
    });

    it("does not render a confirmed adult-only provider or restricted title with NSFW OFF", () => {
      mockSettingsState.hideNsfw = true;
      const view = render(<EditorialSpotlight
        sourceId="doujindesu" sourceName="Doujindesu"
        manga={{ id: "adult-home", title: "Restricted title", coverUrl: "https://example.com/explicit.jpg", contentRating: "safe" }}
      />);
      expect(view.container.childElementCount).toBe(0);
      expect(view.container.querySelector("img")).toBeNull();
      expect(screen.queryByText("Restricted title")).toBeNull();
    });
  });

  describe("Hero cached cover content safety", () => {
    it("never calls an unknown or adult-only source safe", () => {
      expect(isVerifiedSafeHeroCandidate({
        title: "Unknown", coverUrl: "https://example.com/unknown.jpg", sourceId: "shinigami",
      })).toBe(false);
      expect(isVerifiedSafeHeroCandidate({
        title: "Adult source", coverUrl: "https://example.com/adult.jpg", sourceId: "doujindesu", contentRating: "safe",
      })).toBe(false);
      expect(isVerifiedSafeHeroCandidate({
        title: "Unknown provider", coverUrl: "https://example.com/unknown-provider.jpg", sourceId: "not-registered", contentRating: "safe",
      })).toBe(false);
      expect(isVerifiedSafeHeroCandidate({
        title: "Verified safe", coverUrl: "https://example.com/safe.jpg", sourceId: "shinigami", contentRating: "safe",
      })).toBe(true);
    });

    it("ignores legacy and opt-in session covers when NSFW is turned OFF", () => {
      mockHistoryState = { ...mockHistoryState, items: {} };
      mockSettingsState.hideNsfw = true;
      const candidates = [
        { title: "Known safe", coverUrl: "https://example.com/safe-cover.jpg", sourceId: "shinigami", contentRating: "safe" as const },
        { title: "Unknown", coverUrl: "https://example.com/unknown-cover.jpg", sourceId: "shinigami", contentRating: "unknown" as const },
        { title: "Confirmed adult", coverUrl: "https://example.com/adult-cover.jpg", sourceId: "doujindesu", contentRating: "safe" as const },
      ];
      sessionStorage.setItem("yomirra_home_hero_collage_v1", JSON.stringify([candidates[2]]));
      sessionStorage.setItem(`${HERO_COLLAGE_CACHE_KEY}_optin`, JSON.stringify([candidates[2]]));

      const { container, rerender } = render(<HomeHero candidates={candidates} />);
      const srcs = () => Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src"));
      expect(srcs()).toContain("https://example.com/safe-cover.jpg");
      expect(srcs()).toContain("https://example.com/unknown-cover.jpg");
      expect(srcs()).not.toContain("https://example.com/adult-cover.jpg");
      expect(sessionStorage.getItem(`${HERO_COLLAGE_CACHE_KEY}_safe`)).not.toContain("adult-cover.jpg");

      mockSettingsState.hideNsfw = false;
      rerender(<HomeHero candidates={candidates} />);
      expect(srcs()).toContain("https://example.com/adult-cover.jpg");
      mockSettingsState.hideNsfw = true;
      rerender(<HomeHero candidates={candidates} />);
      expect(srcs()).not.toContain("https://example.com/adult-cover.jpg");

      // New provider evidence must invalidate an already-mounted cached cover.
      const reclassified = candidates.map((candidate) =>
        candidate.title === "Known safe"
          ? { ...candidate, contentRating: "erotica" as const }
          : candidate
      );
      rerender(<HomeHero candidates={reclassified} />);
      expect(srcs()).not.toContain("https://example.com/safe-cover.jpg");
      expect(srcs()).toEqual(["https://example.com/unknown-cover.jpg"]);

      // If all candidates are restricted, visible covers collapse to empty.
      const allRestricted = candidates.map((candidate) => ({
        ...candidate,
        contentRating: "erotica" as const,
      }));
      rerender(<HomeHero candidates={allRestricted} />);
      expect(srcs()).toEqual([]);
    });

    it("avoids heavy blur filters, CSS mask compositing, and eager decode on hero collage covers", () => {
      mockHistoryState = { ...mockHistoryState, items: {} };
      mockSettingsState.hideNsfw = true;
      const candidates = [
        { title: "Known safe", coverUrl: "https://example.com/safe-cover.jpg", sourceId: "shinigami", contentRating: "safe" as const },
      ];

      const { container } = render(<HomeHero candidates={candidates} />);
      expect(container.querySelector(".koma-panel.halftone-zone")).toBeTruthy();
      expect(container.querySelector('[class*="rotate-"]')).toBeNull();
      expect(container.querySelector(".blur-3xl")).toBeNull();
      const maskWrapper = container.querySelector('[style*="mask-image"]');
      expect(maskWrapper).toBeNull();
      const collageImg = container.querySelector('img[src="https://example.com/safe-cover.jpg"]');
      expect(collageImg?.getAttribute("loading")).toBe("lazy");
    });
  });

  describe("HomeView & Layout Hierarchy", () => {
    it("renders clean layout with mobile actions and feed content", () => {
      render(
        <HomeView>
          <div data-testid="feed-child">Content</div>
        </HomeView>
      );

      expect(screen.getByTestId("feed-child")).toBeTruthy();
      const bellButtons = screen.getAllByRole("button", {
        name: /pembaruan/i,
      });
      expect(bellButtons.length).toBeGreaterThan(0);
    });
  });

  describe("Spotlight selection", () => {
    it("takes one eligible item per source before filling remaining slots", () => {
      const items: HomeFeedManga[] = [
        {
          id: "a-1",
          title: "A One",
          coverUrl: "/a1.jpg",
          sourceId: "source-a",
          sourceName: "Source A",
        },
        {
          id: "a-2",
          title: "A Two",
          coverUrl: "/a2.jpg",
          sourceId: "source-a",
          sourceName: "Source A",
        },
        {
          id: "b-1",
          title: "B One",
          coverUrl: "/b1.jpg",
          sourceId: "source-b",
          sourceName: "Source B",
        },
        {
          id: "c-1",
          title: "C One",
          coverUrl: "/c1.jpg",
          sourceId: "source-c",
          sourceName: "Source C",
        },
      ];

      expect(selectSpotlightItems(items, 4).map((item) => item.id)).toEqual([
        "a-1",
        "b-1",
        "c-1",
        "a-2",
      ]);
    });

    it("deduplicates only confident matches and keeps title-only uncertainty", () => {
      const confidentA: HomeFeedManga = {
        id: "a",
        title: "Same Work",
        author: "Author One",
        coverUrl: "/a.jpg",
        sourceId: "source-a",
        sourceName: "Source A",
      };
      const confidentB: HomeFeedManga = {
        id: "b",
        title: "Same Work",
        author: "Author One",
        coverUrl: "/b.jpg",
        sourceId: "source-b",
        sourceName: "Source B",
      };
      const uncertain: HomeFeedManga = {
        id: "c",
        title: "Same Work",
        coverUrl: "/c.jpg",
        sourceId: "source-c",
        sourceName: "Source C",
      };

      expect(isConfidentHomeDuplicate(confidentA, confidentB)).toBe(true);
      expect(isConfidentHomeDuplicate(confidentA, uncertain)).toBe(false);
      expect(selectSpotlightItems([confidentA, confidentB, uncertain], 5)).toEqual([
        confidentA,
        uncertain,
      ]);
    });
  });

  describe("Spotlight Carousel & Leaderboard", () => {
    it("renders supplied feed immediately instead of replacing it with a hydration skeleton", () => {
      render(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(
        screen.getByRole("heading", {
          level: 1,
          name: "Mau baca apa hari ini?",
        })
      ).toBeTruthy();
    });

    it("removes disabled-source entries from the mounted discovery feed", async () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} />);
      expect(screen.getAllByRole("heading", { name: "Featured Manga Alpha" })).toHaveLength(2);

      act(() => useSourcePreferencesStore.setState({ disabledSources: ["source-a"] }));

      await waitFor(() => expect(screen.queryAllByRole("heading", { name: "Featured Manga Alpha" })).toHaveLength(0));
    });


    it("uses the Hero as H1 and keeps Sorotan & peringkat as the next heading level", () => {
      render(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(
        screen.getByRole("heading", {
          level: 1,
          name: "Mau baca apa hari ini?",
        })
      ).toBeTruthy();
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: /sorotan & peringkat/i,
        })
      ).toBeTruthy();
      expect(screen.queryByText("SOROTAN TERBARU")).toBeNull();
    });

    it("autoplays each spotlight after five seconds and loops without reloading", () => {
      vi.useFakeTimers();
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} />);
      const alpha=()=>screen.getByRole("heading", {level:2,name:"Featured Manga Alpha"});
      const beta=()=>screen.getByRole("heading", {level:2,name:"Featured Manga Beta"});
      expect(alpha()).toBeTruthy();
      act(()=>vi.advanceTimersByTime(4999));expect(alpha()).toBeTruthy();
      act(()=>vi.advanceTimersByTime(1));expect(beta()).toBeTruthy();
      act(()=>vi.advanceTimersByTime(5000));expect(alpha()).toBeTruthy();
      expect(screen.queryByRole("button",{name:/komik berikutnya|komik sebelumnya/i})).toBeNull();
      expect(screen.getByRole("button",{name:"Jeda sorotan"}).className).toContain("sr-only");
    });

    it("pauses autoplay on request and restarts with a full five-second dwell",()=>{
      vi.useFakeTimers();
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      const alpha=()=>screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"});
      act(()=>vi.advanceTimersByTime(1000));
      fireEvent.click(screen.getByRole("button",{name:"Jeda sorotan"}));
      act(()=>vi.advanceTimersByTime(15000));expect(alpha()).toBeTruthy();
      fireEvent.click(screen.getByRole("button",{name:"Putar sorotan"}));
      act(()=>vi.advanceTimersByTime(4999));expect(alpha()).toBeTruthy();
      act(()=>vi.advanceTimersByTime(1));expect(screen.getByRole("heading",{level:2,name:"Featured Manga Beta"})).toBeTruthy();
    });

    it("respects reduced motion and pauses while the carousel receives focus",()=>{
      vi.useFakeTimers();
      motionState.reduced=true;
      const view=render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      act(()=>vi.advanceTimersByTime(15000));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
      view.unmount();motionState.reduced=false;
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      const carousel=screen.getByTestId("spotlight-carousel");
      fireEvent.focus(carousel);
      act(()=>vi.advanceTimersByTime(15000));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
      fireEvent.blur(carousel,{relatedTarget:null});
      act(()=>vi.advanceTimersByTime(5000));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Beta"})).toBeTruthy();
    });

    it("pauses when the cover is clicked and resumes when focus leaves",()=>{
      vi.useFakeTimers();
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      const carousel=screen.getByTestId("spotlight-carousel");
      fireEvent.click(carousel.querySelector('[data-spotlight-slot="cover"]')!);
      expect(document.activeElement).toBe(carousel);
      act(()=>vi.advanceTimersByTime(10000));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
      act(()=>carousel.blur());
      act(()=>vi.advanceTimersByTime(5000));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Beta"})).toBeTruthy();
    });

    it("gives the manually selected banner a fresh five-second dwell",()=>{
      vi.useFakeTimers();
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      act(()=>vi.advanceTimersByTime(4000));
      fireEvent.click(screen.getByRole("button",{name:"Sorotan 2 dari 2"}));
      act(()=>vi.advanceTimersByTime(4999));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Beta"})).toBeTruthy();
      act(()=>vi.advanceTimersByTime(1));
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
    });

    it("does not rotate an inactive browser tab",()=>{
      vi.useFakeTimers();
      const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(false);
      try {
        render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
        hidden.mockReturnValue(true);
        act(()=>document.dispatchEvent(new Event("visibilitychange")));
        act(()=>vi.advanceTimersByTime(15000));
        expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
        hidden.mockReturnValue(false);
        act(()=>document.dispatchEvent(new Event("visibilitychange")));
        act(()=>vi.advanceTimersByTime(5000));
        expect(screen.getByRole("heading",{level:2,name:"Featured Manga Beta"})).toBeTruthy();
      } finally {hidden.mockRestore();}
    });

    it("links the spotlight heading to the all-popular catalogue",()=>{
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest}/>);
      expect(screen.getByRole("link",{name:"Lihat semua komik populer"}).getAttribute("href")).toBe("/popular");
    });

    it("cycles through carousel items with keyboard and accessible selectors", () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} />);
      const carousel = screen.getByTestId("spotlight-carousel");
      const alpha = () => screen.getByRole("heading", { level: 2, name: "Featured Manga Alpha" });
      const beta = () => screen.getByRole("heading", { level: 2, name: "Featured Manga Beta" });
      fireEvent.keyDown(carousel, { key: "ArrowRight" });
      expect(beta()).toBeTruthy();
      fireEvent.keyDown(carousel, { key: "ArrowRight" });
      expect(alpha()).toBeTruthy();
      fireEvent.keyDown(carousel, { key: "ArrowLeft" });
      expect(beta()).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sorotan 1 dari 2" }));
      expect(alpha()).toBeTruthy();
    }, 15_000);

    it("supports horizontal banner swipes but ignores ordinary vertical scroll and genre drags", () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest.map(item=>({...item,genres:["Action","Fantasy","Adventure"]}))} />);
      const carousel = screen.getByTestId("spotlight-carousel");
      const genreLane=carousel.querySelector('[data-spotlight-slot="genres"]')!;
      fireEvent.touchStart(genreLane,{touches:[{clientX:220,clientY:100}]});
      fireEvent.touchEnd(genreLane,{changedTouches:[{clientX:120,clientY:110}]});
      expect(screen.getByRole("heading",{level:2,name:"Featured Manga Alpha"})).toBeTruthy();
      fireEvent.touchStart(carousel, { touches: [{ clientX: 220, clientY: 100 }] });
      fireEvent.touchEnd(carousel, { changedTouches: [{ clientX: 120, clientY: 250 }] });
      expect(screen.getByRole("heading", { level: 2, name: "Featured Manga Alpha" })).toBeTruthy();
      fireEvent.touchStart(carousel, { touches: [{ clientX: 220, clientY: 100 }] });
      fireEvent.touchEnd(carousel, { changedTouches: [{ clientX: 120, clientY: 110 }] });
      expect(screen.getByRole("heading", { level: 2, name: "Featured Manga Beta" })).toBeTruthy();
    });

    it("keeps ranking source-scoped, uses display names, and preserves source context in Lihat semua", () => {
      render(<HomeLeaderboardPanel items={samplePopular} />);

      expect(screen.getByText("Populer di sumber")).toBeTruthy();
      expect(screen.getByText("Manga Test 1")).toBeTruthy();
      expect(screen.getByText("Manga Test 2")).toBeTruthy();
      expect(screen.queryByText("Manga Source B")).toBeNull();

      const select = screen.getByRole("button", {
        name: /pilih sumber peringkat/i,
      });
      expect(select).toBeTruthy();

      const initialSeeAll = screen.getByRole("link", { name: /lihat semua/i });
      expect(initialSeeAll.getAttribute("href")).toBe(
        "/sources/source-a?sort=popular"
      );

      fireEvent.pointerDown(select, { button: 0, ctrlKey: false });
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Source B" }));

      expect(screen.getByText("Manga Source B")).toBeTruthy();
      expect(screen.queryByText("Manga Test 1")).toBeNull();
      expect(
        screen.getByRole("button", {
          name: "Pilih sumber peringkat: Source B",
        })
      ).toBeTruthy();
      expect(screen.queryByText("source-b")).toBeNull();
      expect(
        screen.getByRole("link", { name: /lihat semua/i }).getAttribute("href")
      ).toBe("/sources/source-b?sort=popular");
    });

    it("gives rank one restrained hierarchy without changing order", () => {
      render(<HomeLeaderboardPanel items={samplePopular} />);

      const first = screen.getByRole("link", { name: /Manga Test 1/i });
      const second = screen.getByRole("link", { name: /Manga Test 2/i });

      expect(first.className).toContain("min-h-19");
      expect(second.className).toContain("min-h-11");
      expect(screen.getByText("01")).toBeTruthy();
      expect(screen.getByText("02")).toBeTruthy();
    });

    it("updates the mounted leaderboard when its selected source is disabled", async () => {
      render(<HomeLeaderboardPanel items={samplePopular} defaultSourceId="source-b" />);
      expect(screen.getByText("Manga Source B")).toBeTruthy();

      act(() => useSourcePreferencesStore.setState({ disabledSources: ["source-b"] }));

      await waitFor(() => expect(screen.queryByText("Manga Source B")).toBeNull());
      expect(screen.getByText("Manga Test 1")).toBeTruthy();
    });

    it("renders empty state when selected source has no ranking items", () => {
      render(
        <HomeLeaderboardPanel items={[]} defaultSourceId="source-empty" />
      );

      expect(
        screen.getByText(/belum ada peringkat dari sumber ini/i)
      ).toBeTruthy();
    });

    it("clamps leaderboard to maximum 5 items on mobile-compatible vertical rows", () => {
      const tenItems: HomeFeedManga[] = Array.from(
        { length: 10 },
        (_, index) => ({
          id: `manga-${index}`,
          title: `Manga ${index}`,
          sourceId: "source-a",
          sourceName: "Source A",
          coverUrl: "https://example.com/cover.jpg",
        })
      );

      render(
        <HomeLeaderboardPanel
          items={tenItems}
          defaultSourceId="source-a"
        />
      );

      expect(screen.getByText("01")).toBeTruthy();
      expect(screen.getByText("05")).toBeTruthy();
      expect(screen.queryByText("06")).toBeNull();
    });
  });

  it("keeps discovery available with real links even when the feed is empty", () => {
    render(<HomeFeedClient unifiedPopular={[]} unifiedLatest={[]} />);
    const panel = screen.getByRole("region", { name: "Temukan bacaan berikutnya" });
    expect(within(panel).getByRole("link", { name: "Genre" }).getAttribute("href")).toBe("/library?discover=genre");
    expect(within(panel).getByRole("link", { name: "Status rilis" }).getAttribute("href")).toBe("/library?discover=status");
    expect(within(panel).getByRole("link", { name: "Peringkat" }).getAttribute("href")).toBe("/popular");
  });

  describe("Continue Reading Shelf", () => {
    it("puts Continue Reading before discovery for returning readers", () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} />);
      const readingSection = document.getElementById("continue-reading-section");
      const heroSection = document.getElementById("hero-section");
      expect(readingSection).not.toBeNull();
      expect(heroSection).not.toBeNull();
      expect(Boolean(readingSection!.compareDocumentPosition(heroSection!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });

    it("keeps discovery first and omits the reading shelf for new guests", () => {
      const originalGetter = mockHistoryState.getContinueReading;
      mockHistoryState.getContinueReading = () => [];
      try {
        render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} />);
        expect(document.getElementById("continue-reading-section")).toBeNull();
        expect(document.getElementById("hero-section")).not.toBeNull();
      } finally {
        mockHistoryState.getContinueReading = originalGetter;
      }
    });

    it("renders Continue Reading with normalized progress and context menu trigger", () => {
      render(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(screen.getByRole("heading", { name: "Lanjut Baca" }).querySelector(".ink-callout")).toBeTruthy();
      expect(screen.getByText("Solo Leveling")).toBeTruthy();
      expect(screen.getByText("50% chapter")).toBeTruthy();
      expect(screen.getByRole("progressbar", { name: "Posisi baca chapter" }).getAttribute("aria-valuenow")).toBe("50");

      const continueLink = screen.getByRole("link", {
        name: /lanjut baca solo leveling/i,
      });
      expect(continueLink).toBeTruthy();
      expect(continueLink.getAttribute("href")).toBe(
        "/manga/source-a/solo-leveling/read/100?returnTo=%2F"
      );

      expect(
        screen.getByRole("button", { name: /opsi untuk solo leveling/i })
      ).toBeTruthy();
    });

    it("retries only the route data without remounting the feed", () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} catalogState="partial" />);
      const retry = screen.getByRole("button", {name: "Coba lagi"});
      fireEvent.click(retry);
      expect(refresh).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", {name: "Coba lagi"})).toBe(retry);
    });

    it("recomputes history items when history store items update, but stays stable without changes", () => {
      const { rerender } = render(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(screen.getByText("Solo Leveling")).toBeTruthy();

      // Update mock history state to new items and new reading list
      mockHistoryState = {
        ...mockHistoryState,
        items: {
          "source-b::tower-of-god::1": {
            sourceId: "source-b",
            mangaId: "tower-of-god",
            chapterId: "1",
            readAt: 2000,
          },
        },
        getContinueReading: () => [
          {
            sourceId: "source-b",
            mangaId: "tower-of-god",
            mangaTitle: "Tower of God",
            chapterId: "1",
            chapterTitle: "Chapter 1",
            coverUrl: "https://example.com/tog.jpg",
            progressPercent: 20,
          },
        ],
      };

      rerender(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(screen.getByText("Tower of God")).toBeTruthy();
    });
  });

  describe("Popularity Deduplication", () => {
    it("ignores the cached fallback, then waits for history hydration and the source query", () => {
      useBootStore.setState({ homeSettled: false });
      const feed = { unifiedPopular: samplePopular, unifiedLatest: sampleLatest };
      const { rerender } = render(<HomeFeedClient {...feed} loadingFallback />);
      expect(useBootStore.getState().homeSettled).toBe(false);
      mockHistoryState._hasHydrated = false;
      rerender(<HomeFeedClient {...feed} />);
      expect(useBootStore.getState().homeSettled).toBe(false);
      mockHistoryState._hasHydrated = true;
      Object.assign(sources, { status: "pending", fetchStatus: "fetching" });
      rerender(<HomeFeedClient {...feed} />);
      expect(useBootStore.getState().homeSettled).toBe(false);
      Object.assign(sources, { status: "error", fetchStatus: "idle" });
      rerender(<HomeFeedClient {...feed} />);
      expect(useBootStore.getState().homeSettled).toBe(true);
      sources.status = "success";
    });

    it("keeps Quick Search available and shows provider failure with empty feeds", () => {
      useBootStore.setState({ homeSettled: false });
      render(<HomeFeedClient unifiedPopular={[]} unifiedLatest={[]} catalogState="unavailable" />);
      expect(useBootStore.getState().homeSettled).toBe(true);
      expect(screen.getByRole("button", { name: "Cari komik (Tekan Ctrl+K)" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Sumber bacaan belum bisa dimuat" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Coba lagi" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Sorotan & peringkat" })).toBeNull();
    });

    it("surfaces the partial failure notice ahead of the catalog feed sections", () => {
      render(<HomeFeedClient unifiedPopular={samplePopular} unifiedLatest={sampleLatest} catalogState="partial" />);

      const notice = screen.getByRole("heading", { name: "Sebagian sumber belum bisa dimuat" });
      const spotlight = screen.getByRole("heading", { name: "Sorotan & peringkat" });
      const latest = screen.getByRole("heading", { name: "Baru diperbarui" });
      expect(notice.compareDocumentPosition(spotlight) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(notice.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByRole("button", { name: "Coba lagi" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Kelola sumber" })).toBeTruthy();
    });

    it("caps Baru diperbarui to 6 items, preserves Lihat semua, and hides synopses in compact mode", () => {
      mockSettingsState.listingViewMode = "compact";
      const eightLatest: HomeFeedManga[] = Array.from({ length: 8 }, (_, idx) => ({
        id: `latest-${idx + 1}`,
        title: `Update Judul ${idx + 1}`,
        coverUrl: `/u-${idx + 1}.jpg`,
        sourceId: "shinigami",
        sourceName: "Shinigami",
        description: `Sinopsis panjang untuk judul ${idx + 1}`,
      }));

      render(<HomeFeedClient unifiedPopular={[]} unifiedLatest={eightLatest} />);

      const recentSection = document.getElementById("recently-updated-section")!;
      expect(within(recentSection).getAllByRole("article")).toHaveLength(6);
      expect(within(recentSection).queryByText("Update Judul 7")).toBeNull();
      expect(within(recentSection).queryByText(/Sinopsis panjang/)).toBeNull();
      expect(within(recentSection).getByRole("link", { name: /Lihat semua/i }).getAttribute("href")).toBe("/library?sort=latest");
    });

    it("labels healthy empty feeds without calling them unreachable", () => {
      render(<HomeFeedClient unifiedPopular={[]} unifiedLatest={[]} catalogState="empty" />);
      expect(screen.getByRole("heading", { name: "Belum ada hasil dari sumber aktif" })).toBeTruthy();
      expect(screen.queryByText("Sumber bacaan belum bisa dimuat")).toBeNull();
    });

    it("keeps only the compact source-scoped ranking panel", () => {
      render(
        <HomeFeedClient
          unifiedPopular={samplePopular}
          unifiedLatest={sampleLatest}
        />
      );

      expect(screen.getByText("Populer di sumber")).toBeTruthy();
      expect(
        screen.queryByRole("heading", { level: 2, name: /populer di sumber/i })
      ).toBeNull();
      expect(document.getElementById("popular-section")).toBeNull();
    });

    it("keeps identical manga titles from different sources without verified provenance in Baru diperbarui", () => {
      const duplicateLatest: HomeFeedManga[] = [
        {
          id: "monarch-1",
          title: "Underworld Monarch: I Am ...",
          coverUrl: "/m1.jpg",
          sourceId: "komiku-2",
          sourceName: "Komiku II",
        },
        {
          id: "monarch-2",
          title: "Underworld Monarch: I Am ...",
          coverUrl: "/m2.jpg",
          sourceId: "shinigami",
          sourceName: "Shinigami",
        },
      ];
      render(
        <HomeFeedClient
          unifiedPopular={[]}
          unifiedLatest={duplicateLatest}
        />
      );

      const recentSection = document.getElementById("recently-updated-section");
      expect(recentSection).not.toBeNull();
      const items = within(recentSection!).getAllByText("Underworld Monarch: I Am ...");
      // A title match alone does not prove the entries represent one work.
      expect(items.length).toBe(2);
    });

    it("renders spotlight titles for coverless items and omits any blank spotlight box when no candidate exists", () => {
      const { container, rerender } = render(
        <HomeFeedClient
          unifiedPopular={samplePopular.map((item) => ({ ...item, coverUrl: "" }))}
          unifiedLatest={[]}
        />
      );

      expect(screen.getByText("Populer di sumber")).toBeTruthy();
      expect(screen.getByTestId("spotlight-carousel")).toBeTruthy();
      expect(container.querySelector('.ink-panel[aria-hidden="true"]')).toBeNull();

      rerender(
        <HomeFeedClient
          unifiedPopular={samplePopular.map((item) => ({ ...item, title: "", coverUrl: "" }))}
          unifiedLatest={[]}
        />
      );

      expect(screen.getByText("Populer di sumber")).toBeTruthy();
      expect(screen.queryByTestId("spotlight-carousel")).toBeNull();
      expect(container.querySelector('.ink-panel[aria-hidden="true"]')).toBeNull();
    });
  });
});
