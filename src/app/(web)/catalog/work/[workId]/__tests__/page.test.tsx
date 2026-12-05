import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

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

import ReviewedWorkPage from "../page";

describe("/catalog/work/[workId] page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getReviewedCatalogWork.mockReturnValue(undefined);
    mocks.getServerReadOptions.mockResolvedValue({ hideNsfw: true });
    mocks.getRuntimeSources.mockResolvedValue([
      { id: "shinigami", name: "Shinigami", isDynamic: false, isNsfw: false, isInstalled: true, status: "online" },
      { id: "komiku-ii", name: "Komiku II", isDynamic: false, isNsfw: false, isInstalled: true, status: "online" },
      { id: "nsfw-src", name: "NSFW Source", isDynamic: false, isNsfw: true, isInstalled: true, status: "online" },
    ]);
  });

  it("renders a verified dynamic catalog work safely with only confirmed/high-confidence safe bindings", async () => {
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
    });

    const view = await ReviewedWorkPage({
      params: Promise.resolve({ workId: "mangabaka%3A145" }),
    });
    render(view);

    expect(mocks.queryCatalogIndex).toHaveBeenCalledWith({
      workIds: ["mangabaka:145"],
      hideNsfw: true,
      page: 1,
      pageSize: 1,
    });
    expect(screen.getByText("Nano Machine")).toBeTruthy();
    expect(screen.getByText("Sinopsis belum tersedia dari sumber terverifikasi.")).toBeTruthy();
    expect(screen.getByText("Genre: Action · Martial Arts")).toBeTruthy();
    expect(screen.getByText("Shinigami")).toBeTruthy();
    expect(screen.queryByText("Komiku II")).toBeNull();
    expect(screen.queryByText("NSFW Source")).toBeNull();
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
});
