import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { renderToReadableStream } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  getReviewedCatalogWork: vi.fn(),
  queryCatalogIndex: vi.fn(),
  getRuntimeSources: vi.fn(),
  getServerReadOptions: vi.fn(),
  loadSourceDetail: vi.fn(),
  getSource: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
}));

vi.mock("@/shared/lib/reviewed-catalog", () => ({
  getReviewedCatalogWork: mocks.getReviewedCatalogWork,
}));

vi.mock("@/server/lib/catalog/catalog-index", () => ({
  queryCatalogIndex: mocks.queryCatalogIndex,
}));

vi.mock("@/server/lib/sources/runtime-sources", () => ({
  getRuntimeSources: mocks.getRuntimeSources,
}));

vi.mock("@/server/lib/sources/content-access", () => ({
  getServerReadOptions: mocks.getServerReadOptions,
  loadSourceDetail: mocks.loadSourceDetail,
}));

vi.mock("@/server/lib/sources/source-manager", () => ({
  sourceManager: { getSource: mocks.getSource },
}));

vi.mock("@/components/komik/reviewed-work-bookmark", () => ({
  ReviewedWorkBookmark: ({ workId }: { workId: string }) => (
    <div data-testid="reviewed-bookmark">{workId}</div>
  ),
}));

vi.mock("@/components/komik/catalog-back-button", () => ({
  CatalogBackButton: () => <button type="button">Kembali</button>,
}));

vi.mock("@/components/komik/canonical-chapter-list", () => ({
  CanonicalChapterList: ({ sources }: { sources: { sourceId: string; mangaId: string }[] }) => (
    <output data-testid="chapter-sources">{sources.map(source => source.sourceId + "/" + source.mangaId).join(",")}</output>
  ),
}));

vi.mock("@/components/komik/bookmark-button", () => ({ BookmarkButton: () => null }));

import ReviewedWorkPage, { generateMetadata } from "../page";

describe("/catalog/work/[workId] page", () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.clearAllMocks();
    mocks.getReviewedCatalogWork.mockReturnValue(undefined);
    mocks.getServerReadOptions.mockResolvedValue({ hideNsfw: true });
    mocks.getRuntimeSources.mockResolvedValue([
      { id: "shinigami", name: "Shinigami", isDynamic: false, isNsfw: false, isInstalled: true, status: "online" },
      { id: "komiku-ii", name: "Komiku II", isDynamic: false, isNsfw: false, isInstalled: true, status: "online" },
      { id: "nsfw-src", name: "NSFW Source", isDynamic: false, isNsfw: true, isInstalled: true, status: "online" },
    ]);
  });

  it.each(["off", "shadow"])("does not expose indexed details or SEO in %s mode", async mode => {
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", mode);
    const params = Promise.resolve({ workId: "fixture-work" });
    await expect(generateMetadata({ params })).resolves.toMatchObject({ robots: { index: false } });
    await expect(ReviewedWorkPage({ params })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.queryCatalogIndex).not.toHaveBeenCalled();
  });

  it.each(["snap-1", "snap-2"])("streams safe work details before related works from %s resolve", async (relatedSnapshotId) => {
    const relatedResult = {
      available: true,
      snapshotId: relatedSnapshotId,
      result: { items: [{ workId: "mangabaka:146", title: "Related work fixture" }] },
    };
    const related = Promise.withResolvers<typeof relatedResult>();
    mocks.queryCatalogIndex.mockResolvedValueOnce({
      available: true,
      source: "turso-v3",
      snapshotId: "snap-1",
      result: {
        items: [
          {
            workId: "mangabaka:145",
            title: "Nano Machine",
            aliases: [],
            authors: ["Hanjung Wolya"],
            format: "manhwa",
            status: "ongoing",
            contentRating: "safe",
            isNsfw: false,
            genres: ["Action", "Martial Arts"],
            bindings: [
              {
                bindingId: "shinigami:nano-1",
                workId: "mangabaka:145",
                sourceId: "shinigami",
                sourceMangaId: "nano-1",
                confidence: "CONFIRMED",
                language: "id",
                isAvailable: true,
                latestChapterLabel: "Ch. 200",
              },
              {
                bindingId: "komiku-ii:nano-2",
                workId: "mangabaka:145",
                sourceId: "komiku-ii",
                sourceMangaId: "nano-2",
                confidence: "UNVERIFIED",
                isAvailable: true,
              },
              {
                bindingId: "nsfw-src:nano-3",
                workId: "mangabaka:145",
                sourceId: "nsfw-src",
                sourceMangaId: "nano-3",
                confidence: "CONFIRMED",
                isAvailable: true,
              },
            ],
            primaryBinding: null,
            bindingConfidence: "CONFIRMED",
            isAvailable: true,
            availability: "available",
          },
        ],
      },
    }).mockReturnValueOnce(related.promise);

    const view = await ReviewedWorkPage({
      params: Promise.resolve({ workId: "mangabaka%3A145" }),
    });
    const stream = await renderToReadableStream(view);
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    // React can split the initial shell across multiple stream chunks.
    let shell = "";
    while (!shell.includes("</main>")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      shell += decoder.decode(chunk.value, { stream: true });
    }
    related.resolve(relatedResult);
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      rest += decoder.decode(chunk.value, { stream: true });
    }
    rest += decoder.decode();
    const container = document.createElement("div");
    container.innerHTML = shell;
    const detail = within(container);

    expect(mocks.queryCatalogIndex).toHaveBeenCalledWith({
      workIds: ["mangabaka:145"],
      hideNsfw: true,
      page: 1,
      pageSize: 1,
    });
    expect(detail.getByRole("heading", { name: "Nano Machine" })).toBeTruthy();
    expect(detail.getByText("Sinopsis belum tersedia.")).toBeTruthy();
    expect(detail.getByText("Genre: Action · Martial Arts")).toBeTruthy();
    expect(detail.getByRole("button", { name: /Pilih sumber, Shinigami/ })).toBeTruthy();
    expect(detail.queryByText("Komiku II")).toBeNull();
    expect(detail.queryByText("NSFW Source")).toBeNull();
    expect(shell).not.toContain("Related work fixture");
    expect(rest.includes("Related work fixture")).toBe(relatedSnapshotId === "snap-1");
    expect(mocks.loadSourceDetail).not.toHaveBeenCalled();
  });

  it("fails closed with 404 on malformed, nonexistent, or NSFW work when hideNsfw is true", async () => {
    await expect(
      ReviewedWorkPage({ params: Promise.resolve({ workId: "../etc/passwd" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.queryCatalogIndex).not.toHaveBeenCalled();

    mocks.queryCatalogIndex.mockResolvedValueOnce({
      available: true,
      source: "turso-v3",
      snapshotId: "snap-1",
      result: { items: [] },
    });
    await expect(
      ReviewedWorkPage({ params: Promise.resolve({ workId: "nonexistent-work-999" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    mocks.queryCatalogIndex.mockResolvedValueOnce({
      available: true,
      source: "turso-v3",
      snapshotId: "snap-1",
      result: {
        items: [
          {
            workId: "mangabaka:999",
            title: "Adult Work",
            aliases: [],
            authors: [],
            contentRating: "erotica",
            isNsfw: true,
            bindings: [],
          },
        ],
      },
    });
    await expect(
      ReviewedWorkPage({ params: Promise.resolve({ workId: "mangabaka:999" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("preserves static reviewed catalog routes without hitting queryCatalogIndex", async () => {
    mocks.getReviewedCatalogWork.mockReturnValueOnce({
      workId: "reviewed-1",
      bindings: [{ sourceId: "shinigami", mangaId: "sh-rev-1", evidence: "official" }],
    });
    mocks.getSource.mockResolvedValueOnce({ id: "shinigami", name: "Shinigami" });
    mocks.loadSourceDetail.mockResolvedValueOnce({
      id: "sh-rev-1",
      title: "Reviewed Static Title",
      author: "Author R",
      description: "Reviewed desc",
      contentRating: "safe",
      isNsfw: false,
    });

    const view = await ReviewedWorkPage({
      params: Promise.resolve({ workId: "reviewed-1" }),
    });
    render(view);

    expect(mocks.queryCatalogIndex).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Reviewed Static Title" })).toBeTruthy();
    expect(screen.getByTestId("reviewed-bookmark")).toBeTruthy();
  });

  describe("generateMetadata", () => {
    it("returns indexable work-specific metadata with trimmed synopsisVerified when safe and bound", async () => {
      const longSynopsis =
        "  Kisah   pendekar   muda yang menemukan mesin nano dari masa depan untuk bangkit dari klan terlemah dan menaklukkan sekte bela diri di seluruh benua tengah.  ";
      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: true,
        source: "turso-v3",
        snapshotId: "snap-1",
        result: {
          items: [
            {
              workId: "mangabaka:145",
              title: "Nano Machine",
              aliases: [],
              authors: ["Hanjung Wolya"],
              format: "manhwa",
              status: "ongoing",
              contentRating: "safe",
              isNsfw: false,
              synopsisVerified: longSynopsis,
              bindings: [
                {
                  bindingId: "shinigami:nano-1",
                  workId: "mangabaka:145",
                  sourceId: "shinigami",
                  sourceMangaId: "nano-1",
                  confidence: "CONFIRMED",
                  isAvailable: true,
                },
              ],
            },
          ],
        },
      });

      const meta = await generateMetadata({
        params: Promise.resolve({ workId: "mangabaka%3A145" }),
      });

      expect(meta.title).toBe("Nano Machine - Yomirra");
      expect(typeof meta.description).toBe("string");
      expect((meta.description as string).length).toBeLessThanOrEqual(160);
      expect(meta.description).not.toContain("  ");
      expect(meta.description).toContain("Kisah pendekar muda");
      expect(meta.alternates).toEqual({ canonical: "/catalog/work/mangabaka%3A145" });
      expect(meta.robots).toEqual({ index: true, follow: true });
    });

    it("falls back to safe format/status/authors summary when synopsisVerified is absent", async () => {
      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: true,
        source: "turso-v3",
        snapshotId: "snap-1",
        result: {
          items: [
            {
              workId: "mangabaka:200",
              title: "Solo Leveling",
              aliases: [],
              authors: ["Chu-Gong", "DUBU"],
              format: "manhwa",
              status: "completed",
              contentRating: "safe",
              isNsfw: false,
              description: "UNVERIFIED EXTERNAL DESCRIPTION MUST NOT APPEAR",
              bindings: [
                {
                  bindingId: "shinigami:sl-1",
                  workId: "mangabaka:200",
                  sourceId: "shinigami",
                  sourceMangaId: "sl-1",
                  confidence: "HIGH_CONFIDENCE",
                  isAvailable: true,
                },
              ],
            },
          ],
        },
      });

      const meta = await generateMetadata({
        params: Promise.resolve({ workId: "mangabaka:200" }),
      });

      expect(meta.title).toBe("Solo Leveling - Yomirra");
      expect(meta.description).toBe("Solo Leveling (Manhwa · Tamat · Chu-Gong, DUBU) di katalog Yomirra.");
      expect(meta.description).not.toContain("UNVERIFIED EXTERNAL DESCRIPTION");
      expect(meta.alternates).toEqual({ canonical: "/catalog/work/mangabaka%3A200" });
      expect(meta.robots).toEqual({ index: true, follow: true });
    });

    it("returns noindex, follow for safe metadata-only works with zero verified bindings", async () => {
      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: true,
        source: "turso-v3",
        snapshotId: "snap-1",
        result: {
          items: [
            {
              workId: "mangabaka:300",
              title: "Metadata Only Work",
              aliases: [],
              authors: ["Author Three"],
              format: "manga",
              status: "ongoing",
              contentRating: "safe",
              isNsfw: false,
              bindings: [
                {
                  bindingId: "komiku-ii:m-300",
                  workId: "mangabaka:300",
                  sourceId: "komiku-ii",
                  sourceMangaId: "m-300",
                  confidence: "UNVERIFIED",
                  isAvailable: true,
                },
              ],
            },
          ],
        },
      });

      const meta = await generateMetadata({
        params: Promise.resolve({ workId: "mangabaka:300" }),
      });

      expect(meta.title).toBe("Metadata Only Work - Yomirra");
      expect(meta.description).toBe("Metadata Only Work (Manga · Berlanjut · Author Three) di katalog Yomirra.");
      expect(meta.alternates).toEqual({ canonical: "/catalog/work/mangabaka%3A300" });
      expect(meta.robots).toEqual({ index: false, follow: true });
    });

    it("fails closed with noindex, nofollow on malformed, missing, unavailable, reviewed, or NSFW works", async () => {
      const malformedMeta = await generateMetadata({
        params: Promise.resolve({ workId: "../etc/passwd" }),
      });
      expect(malformedMeta).toEqual({
        title: "Katalog karya - Yomirra",
        robots: { index: false, follow: false },
      });
      expect(mocks.queryCatalogIndex).not.toHaveBeenCalled();

      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: false,
        reason: "provider-error",
      });
      expect(
        await generateMetadata({ params: Promise.resolve({ workId: "mangabaka:404" }) }),
      ).toEqual({
        title: "Katalog karya - Yomirra",
        robots: { index: false, follow: false },
      });

      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: true,
        source: "turso-v3",
        snapshotId: "snap-1",
        result: { items: [] },
      });
      expect(
        await generateMetadata({ params: Promise.resolve({ workId: "mangabaka:405" }) }),
      ).toEqual({
        title: "Katalog karya - Yomirra",
        robots: { index: false, follow: false },
      });

      mocks.getServerReadOptions.mockResolvedValueOnce({ hideNsfw: false });
      mocks.queryCatalogIndex.mockResolvedValueOnce({
        available: true,
        source: "turso-v3",
        snapshotId: "snap-1",
        result: {
          items: [
            {
              workId: "mangabaka:999",
              title: "Adult Work",
              aliases: [],
              authors: [],
              contentRating: "erotica",
              isNsfw: true,
              bindings: [],
            },
          ],
        },
      });
      expect(
        await generateMetadata({ params: Promise.resolve({ workId: "mangabaka:999" }) }),
      ).toEqual({
        title: "Katalog karya - Yomirra",
        robots: { index: false, follow: false },
      });

      mocks.getReviewedCatalogWork.mockReturnValueOnce({
        workId: "reviewed-1",
        bindings: [{ sourceId: "shinigami", mangaId: "sh-rev-1", evidence: "official" }],
      });
      expect(
        await generateMetadata({ params: Promise.resolve({ workId: "reviewed-1" }) }),
      ).toEqual({
        title: "Katalog karya - Yomirra",
        robots: { index: false, follow: false },
      });
    });
  });
});
