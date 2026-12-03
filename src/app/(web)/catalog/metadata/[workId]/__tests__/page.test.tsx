import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const getPublicMetadataWork = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/server/lib/metadata/mangabaka", () => ({
  getPublicMetadataWork,
}));

vi.mock("@/components/komik/catalog-back-button", () => ({
  CatalogBackButton: () => <button type="button">Kembali</button>,
}));

import MetadataWorkPage from "../page";

describe("MetadataWorkPage (G-SEC-05)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("omits unproven description when verifiedFirstPartyDescription provenance is absent", async () => {
    getPublicMetadataWork.mockResolvedValueOnce({
      provider: "mangabaka",
      externalId: 1995,
      title: "Frieren: Beyond Journey's End",
      aliases: ["Sousou no Frieren"],
      format: "manga",
      contentRating: "safe",
      authors: ["Kanehito Yamada"],
      description: "Unverified third-party synopsis that must not be published",
    });

    const view = await MetadataWorkPage({ params: Promise.resolve({ workId: "1995" }) });
    render(view);

    expect(screen.getByText("Frieren: Beyond Journey's End")).toBeTruthy();
    expect(screen.queryByText(/Unverified third-party synopsis/)).toBeNull();
    expect(screen.getByText("Sinopsis belum tersedia dari sumber terverifikasi.")).toBeTruthy();
  });

  it("renders description only when verifiedFirstPartyDescription is explicitly true", async () => {
    getPublicMetadataWork.mockResolvedValueOnce({
      provider: "mangabaka",
      externalId: 1995,
      title: "Frieren: Beyond Journey's End",
      aliases: [],
      format: "manga",
      contentRating: "safe",
      description: "Verified first-party synopsis",
      verifiedFirstPartyDescription: true,
    });

    const view = await MetadataWorkPage({ params: Promise.resolve({ workId: "1995" }) });
    render(view);

    expect(screen.getByText("Verified first-party synopsis")).toBeTruthy();
    expect(screen.queryByText("Sinopsis belum tersedia dari sumber terverifikasi.")).toBeNull();
  });
});
