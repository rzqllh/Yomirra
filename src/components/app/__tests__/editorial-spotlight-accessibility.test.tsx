import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { EditorialSpotlight } from "@/components/home/editorial-spotlight";

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getDetail: vi.fn(),
  },
}));

const manga = {
  id: "manga-a",
  title: "Manga A",
  contentRating: "safe" as const,
  coverUrl: "/cover.jpg",
  description: "Description",
  format: "Manhwa",
  latestChapter: "Chapter 18",
};

describe("EditorialSpotlight accessibility", () => {
  it("renders synopsis-absent slot with truthful metadata composition and no placeholder text when synopsis is missing", () => {
    const { container } = render(
      <EditorialSpotlight
        manga={{ id: "manga-b", title: "Manga B", contentRating: "safe", coverUrl: "/cover-b.jpg" }}
        sourceId="source-b"
        sourceName="Source B"
      />
    );

    // Per Gate Decision: no fake placeholder string like "Sinopsis belum tersedia"
    expect(screen.queryByText("Sinopsis belum tersedia")).toBeNull();
    // When synopsis is absent, a dedicated slot is rendered with metadata composition
    expect(container.querySelector('[data-spotlight-slot="synopsis-absent"]')).toBeTruthy();
    expect(container.querySelector('[data-spotlight-slot="synopsis"]')).toBeNull();
    expect(container.querySelector('[data-spotlight-slot="metadata"]')).toBeTruthy();
  });

  it("uses truthful semantics, explicit detail targets, display source names, and direct carousel selectors", () => {
    const { container } = render(
      <EditorialSpotlight
        manga={manga}
        sourceId="source-a"
        sourceName="Source A"
        totalCount={3}
        onSelect={() => {}}
      />
    );

    expect(screen.queryByText("SOROTAN TERBARU")).toBeNull();
    expect(screen.getByText("Source A")).toBeTruthy();
    expect(screen.getByText("Manhwa")).toBeTruthy();
    expect(screen.queryByText("source-a")).toBeNull();

    const article = screen.getByRole("article", {
      name: "Sorotan komik: Manga A",
    });
    expect(article.closest("a")).toBeNull();

    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(
      screen.queryByRole("link", { name: "Lihat komik Manga A" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Komik sebelumnya" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Komik berikutnya" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sorotan 1 dari 3" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Sorotan 2 dari 3" }).className).toContain("min-h-11");

    const coverImage = container.querySelector('img[alt=""]');
    expect(coverImage).toBeTruthy();
    expect(coverImage?.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(coverImage?.closest("a")).toBeNull();
    expect(coverImage?.className).not.toContain("group-hover:scale");
    expect(container.querySelector('[data-spotlight-slot="metadata"]')?.tagName).toBe("UL");
  });

  it("keeps source/type under the artwork and title above rating, chapter and genres",()=>{
    const {container}=render(<EditorialSpotlight manga={{...manga,score:8.5,genres:["Action","Fantasy"]}} sourceId="source-a" sourceName="Source A"/>);
    const meta=container.querySelector('[data-spotlight-slot="metadata"]')!;
    const title=screen.getByRole("heading",{name:"Manga A"});
    const synopsis=container.querySelector('[data-spotlight-slot="synopsis"]')!;
    expect(title.compareDocumentPosition(meta)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(synopsis)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(meta as HTMLElement).getByText("8.5")).toBeTruthy();
    expect(within(meta as HTMLElement).getByText("Chapter 18")).toBeTruthy();
    expect(within(meta as HTMLElement).getByText("Action")).toBeTruthy();
    expect(within(meta as HTMLElement).getByText("Fantasy")).toBeTruthy();
    const identity=container.querySelector('[data-spotlight-slot="identity"]')!;
    const cover=container.querySelector('[data-spotlight-slot="cover"]')!;
    expect(cover.parentElement).toBe(identity.parentElement);
    expect(cover.compareDocumentPosition(identity)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(meta.contains(identity)).toBe(false);
    expect(identity.textContent).toContain("Source A");
    expect(identity.textContent).toContain("Manhwa");
    expect(meta.querySelector('[data-spotlight-slot="genres"]')?.className).toContain("spotlight-genres");
    expect(container.querySelector('[data-spotlight-slot="action"] a')?.className).not.toContain("rounded-full");
    expect(synopsis.className).toContain("line-clamp-3");
  });

  it("renders normalized synopsis when alternate fields like synopsis or summary are provided", () => {
    const { container } = render(
      <EditorialSpotlight
        manga={{
          id: "manga-c",
          title: "Manga C",
          contentRating: "safe",
          coverUrl: "/cover-c.jpg",
          synopsis: "  <p>Cerita tentang petualangan &amp; sihir heroik.</p>  ",
        } as any}
        sourceId="source-c"
        sourceName="Source C"
      />
    );

    expect(screen.getByText("Cerita tentang petualangan & sihir heroik.")).toBeTruthy();
    expect(container.querySelector('[data-spotlight-slot="synopsis"]')).toBeTruthy();
    expect(container.querySelector('[data-spotlight-slot="synopsis-absent"]')).toBeNull();
  });

  it("lazily enriches missing synopsis via query client when mounted in app context", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(apiClient.getDetail).mockResolvedValueOnce({
      id: "manga-d",
      title: "Manga D",
      description: "Petualangan seru terisi setelah detail dimuat secara lazy.",
    } as any);

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <EditorialSpotlight
          manga={{ id: "manga-d", title: "Manga D", contentRating: "safe", coverUrl: "/cover-d.jpg" }}
          sourceId="source-d"
          sourceName="Source D"
        />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Petualangan seru terisi setelah detail dimuat secara lazy.")).toBeTruthy();
    });

    expect(container.querySelector('[data-spotlight-slot="synopsis"]')).toBeTruthy();
    expect(container.querySelector('[data-spotlight-slot="synopsis-absent"]')).toBeNull();
  });
});
