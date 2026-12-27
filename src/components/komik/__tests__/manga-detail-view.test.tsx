import React from "react";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MangaDetailView } from "../manga-detail-view";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh }),
  usePathname: () => "/manga/shinigami/test-manga",
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getRatingScore: vi.fn().mockResolvedValue({ score: 8.5 }),
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: null }),
}));

vi.mock("@/components/komik/manga-recommendations", () => ({
  MangaRecommendations: () => <div data-testid="manga-recommendations" />,
}));

vi.mock("@/components/chrome/header", () => ({
  PageHeader: (props: { title?: React.ReactNode; backHref?: string; showBack?: boolean }) => (
    <div data-testid="page-header" data-backhref={props.backHref} data-showback={props.showBack}>
      {props.title}
    </div>
  ),
}));

vi.mock("motion/react", () => ({
  motion: {
    div: ({ children, ...props }: React.ComponentPropsWithoutRef<"div">) => (
      <div {...props}>{children}</div>
    ),
    button: ({ children, ...props }: React.ComponentPropsWithoutRef<"button">) => (
      <button {...props}>{children}</button>
    ),
    article: ({ children, ...props }: React.ComponentPropsWithoutRef<"article">) => (
      <article {...props}>{children}</article>
    ),
  },
  useScroll: () => ({ scrollY: { get: () => 0 } }),
  useTransform: () => 0,
  useReducedMotion: () => false,
}));

describe("MangaDetailView - Scroll Position Reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders all four radar groups from stored metadata and omits missing radar", () => {
    const detail = { contentRating: "safe" as const, id: "moon", title: "Moon", coverUrl: "",
      description: "Night", genres: [], status: "ONGOING" as const };
    const view = render(<MangaDetailView sourceId="shinigami" mangaId="moon" detail={detail} chapters={[]} />);
    expect(view.queryByRole("region", { name: "Radar pembaca" })).toBeNull();
    view.rerender(<MangaDetailView sourceId="shinigami" mangaId="moon" detail={{ ...detail,
      readerRadar: { mcArchetype: "anti-hero", tone: ["dark", "Dark"], pacing: "slow-burn", flags: ["non-harem", "hiatus"] },
    }} chapters={[]} />);
    for (const panel of view.getAllByRole("region", { name: "Radar pembaca" })) {
      expect(panel.textContent).toContain("Anti hero");
      expect(panel.textContent?.match(/Dark/g)).toHaveLength(1);
      expect(panel.textContent).toContain("Slow burn");
      expect(panel.textContent).toContain("Non-harem");
      expect(panel.textContent).toContain("Hiatus");
    }
  });

  it("keeps title metadata and offers retry when the chapter request fails", () => {
    const view = render(<MangaDetailView sourceId="shinigami" mangaId="test-manga"
      detail={{ contentRating: "safe", id: "test-manga", title: "Test Manga", coverUrl: "", description: "Synopsis", genres: [], status: "ONGOING" }}
      chapters={[]} chapterLoadError="Daftar chapter tidak dapat dijangkau." />);
    expect(view.getAllByText("Test Manga").length).toBeGreaterThan(0);
    expect(view.getAllByText("Daftar chapter tidak dapat dijangkau.").length).toBeGreaterThan(0);
    expect(view.queryByText("Belum ada chapter dalam bahasa yang dipilih di sumber ini.")).toBeNull();
    expect(view.getAllByRole("button", { name: "Chapter belum bisa dimuat" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    const searchLinks = view.getAllByRole("link", { name: /Cari di sumber lain/i });
    expect(searchLinks.length).toBeGreaterThan(0);
    expect(searchLinks[0].getAttribute("href")).toBe("/search?q=Test%20Manga");
    fireEvent.click(view.getAllByRole("button", { name: "Muat ulang chapter" })[0]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("does not expose a reader link for a disabled direct source without history", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["shinigami"] });
    try {
      const view = render(<MangaDetailView sourceId="shinigami" mangaId="disabled-fresh-work"
        detail={{ contentRating: "safe", id: "disabled-fresh-work", title: "Disabled Work", genres: [], coverUrl: "", description: "", status: "ONGOING" }}
        chapters={[{ id: "first", mangaId: "disabled-fresh-work", number: 1, title: "Chapter 1", date: "2026-12-01" }]} />);
      expect(view.queryAllByRole("link").filter(link => link.getAttribute("href")?.includes("/read/"))).toHaveLength(0);
      expect(view.getAllByText("Sumber ini dinonaktifkan.").length).toBeGreaterThan(0);
    } finally {
      useSourcePreferencesStore.setState({ disabledSources: [] });
    }
  });

  it("preserves a provider's chapter zero in the reading action label and identity", () => {
    const view = render(<MangaDetailView sourceId="mangadex" mangaId="zero-work"
      detail={{ contentRating: "safe", id: "zero-work", title: "Zero Work", coverUrl: "", description: "", genres: [], status: "COMPLETED" }}
      chapters={[{ id: "zero-id", mangaId: "zero-work", number: 0, title: "Oneshot [EN]", date: "2026-10-31" }]} />);
    const actions = view.getAllByRole("link", { name: "Mulai Baca - Chapter 0" });
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((link) => link.getAttribute("href")?.includes("/read/zero-id"))).toBe(true);
    expect(view.queryByRole("link", { name: "Mulai Baca - Chapter 1" })).toBeNull();
  });

  it("resets window scroll to top (0, 0) on render/mount", () => {
    const scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga"
        detail={{
          contentRating: "safe", id: "test-manga",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis text",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[
          { id: "ch-1", mangaId: "test-manga", number: 1, title: "Chapter 1", date: "2026-09-16" },
        ]}
      />
    );

    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, left: 0, behavior: "instant" });
    scrollToSpy.mockRestore();
  });

  it("passes safe backHref to PageHeader", () => {
    const { getByTestId } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga"
        detail={{
          contentRating: "safe", id: "test-manga",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis text",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[
          { id: "ch-1", mangaId: "test-manga", number: 1, title: "Chapter 1", date: "2026-09-16" },
        ]}
      />
    );

    const header = getByTestId("page-header");
    // When no returnTo query is present, backHref is undefined (null in DOM attribute) so PageHeader uses contextual router.back()
    expect(header.getAttribute("data-backhref")).toBeNull();
    expect(header.getAttribute("data-showback")).toBe("true");
  });

  it("renders backdrop with parallax motion wrapper and a dark scrim for the white detail text", () => {
    const { container } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga"
        detail={{
          contentRating: "safe", id: "test-manga",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis text",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[]}
      />
    );

    const bottomGradient = container.querySelector('[class*="bg-gradient-to-t"]');
    expect(bottomGradient).not.toBeNull();
    expect(bottomGradient?.className).toContain("from-surface-base");

    // Verify parallax container overflow positioning
    const parallaxLayer = container.querySelector('[class*="-top-12"]');
    expect(parallaxLayer).not.toBeNull();
    expect(parallaxLayer?.className).toContain("-bottom-24");
  });

  it("sanitizes dirty synopsis on detail view using shared stripHtml", () => {
    const { getByText } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga"
        detail={{
          contentRating: "safe", id: "test-manga",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "<p>Setelah menyelesaikan \\[MENARA UJIAN\\], pahlawan kembali &amp; mendapati dunia &quot;baru&quot;.</p>",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[]}
      />
    );

    expect(
      getByText('Setelah menyelesaikan [MENARA UJIAN], pahlawan kembali & mendapati dunia "baru".')
    ).toBeDefined();
  });

  it("places desktop reading controls between title metadata and synopsis", () => {
    const { container, getByRole } = render(
      <MangaDetailView sourceId="shinigami" mangaId="test-manga" detail={{
        contentRating: "safe", id: "test-manga", title: "Test Manga", description: "Synopsis text",
        coverUrl: "", status: "ONGOING", genres: [],
      }} chapters={[]} />,
    );

    const desktopTitle = container.querySelector("#manga-detail-title-desktop")!;
    const synopsis = getByRole("heading", { name: "Sinopsis" });
    const desktopPrimary = synopsis.parentElement?.parentElement?.parentElement?.querySelector("button[disabled]");
    const chapters = getByRole("heading", { name: /Daftar chapter/i });
    expect(desktopPrimary?.textContent).toBe("Belum ada chapter");
    expect(desktopTitle.compareDocumentPosition(desktopPrimary!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(desktopPrimary?.compareDocumentPosition(synopsis)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(synopsis.compareDocumentPosition(chapters)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("prefixes 'Menyusul' author as 'Penulis: Menyusul' and omits unknown authors", () => {
    const { getAllByText } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga-1"
        detail={{
          contentRating: "safe", id: "test-manga-1",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis",
          author: "Menyusul",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[]}
      />
    );

    // Desktop and mobile both render Penulis: Menyusul
    expect(getAllByText("Penulis: Menyusul", { exact: false })).toHaveLength(2);

    const { queryByText } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga-2"
        detail={{
          contentRating: "safe", id: "test-manga-2",
          title: "Test Manga",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis",
          author: "unknown",
          status: "ONGOING",
          genres: ["Action"],
        }}
        chapters={[]}
      />
    );

    expect(queryByText("unknown")).toBeNull();
    expect(queryByText("Unknown")).toBeNull();
  });

  it("renders a single active h1 and hides unknown format/status enums while localizing ongoing status", () => {
    const { container, getAllByText, queryByText } = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga-single-h1"
        detail={{
          contentRating: "safe",
          id: "test-manga-single-h1",
          title: "Single Heading Work",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis",
          format: "UNKNOWN",
          status: "ONGOING",
          genres: [],
        }}
        chapters={[]}
      />
    );

    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(queryByText("UNKNOWN")).toBeNull();
    expect(queryByText("Unknown")).toBeNull();
    expect(getAllByText("Berlanjut").length).toBeGreaterThanOrEqual(1);
  });

  it("lists all available canonical mirrors with links to other sources", () => {
    useSourcePreferencesStore.setState({ disabledSources: [] });
    const verifiedAt = "2026-12-19T00:00:00.000Z";
    const view = render(
      <MangaDetailView
        sourceId="shinigami"
        mangaId="test-manga"
        detail={{
          contentRating: "safe",
          id: "test-manga",
          title: "Solo Leveling",
          coverUrl: "https://example.com/cover.jpg",
          description: "Synopsis",
          status: "ONGOING",
          genres: [],
          canonicalId: "canon:solo-leveling:abc123",
          mirrors: [
            {
              canonicalId: "canon:solo-leveling:abc123",
              sourceId: "shinigami",
              sourceSlug: "test-manga",
              sourceTitle: "Solo Leveling",
              sourceUrl: "",
              language: "id",
              matchConfidence: 1,
              lastVerifiedAt: verifiedAt,
            },
            {
              canonicalId: "canon:solo-leveling:abc123",
              sourceId: "komikindo",
              sourceSlug: "solo-leveling-id",
              sourceTitle: "Solo Leveling",
              sourceUrl: "",
              language: "id",
              matchConfidence: 0.95,
              lastVerifiedAt: verifiedAt,
            },
          ],
        }}
        chapters={[]}
      />,
    );

    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.click(view.getAllByRole("button", {name: /Pilih sumber/})[0]);
    expect(view.getByRole("dialog")).toBeTruthy();
    const mirrorLinks = view.getAllByRole("link", { name: /Komikindo/i });
    expect(mirrorLinks.length).toBeGreaterThan(0);
    expect(mirrorLinks[0]?.getAttribute("href")).toBe("/manga/komikindo/solo-leveling-id");
    expect(view.getAllByText("Shinigami").length).toBeGreaterThan(0);
  });
});
