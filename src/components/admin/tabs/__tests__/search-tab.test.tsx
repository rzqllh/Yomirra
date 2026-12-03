import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { SearchTab } from "../search-tab";

describe("SearchTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("reads direct /api/admin/search/stats payload shape without requiring a nested stats wrapper", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        totalCatalogItems: 42,
        totalCatalogRecords: 42,
        embeddedRecordsCount: 20,
        embeddingsActive: true,
        embeddingCoveragePercent: 48,
        isGeminiConfigured: true,
        model: "text-embedding-004",
        lastWarmedAt: "2026-12-01T10:30:00.000Z",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<SearchTab getToken={async () => "admin-token"} />);

    await waitFor(() => {
      expect(screen.getByText("42")).toBeDefined();
      expect(screen.getByText("Embeddings")).toBeDefined();
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/admin/search/stats", {
      headers: { Authorization: "Bearer admin-token" },
    });
  });

  it("still accepts legacy wrapped { stats } payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          stats: {
            totalCatalogItems: 17,
            totalCatalogRecords: 17,
            embeddedRecordsCount: 0,
            embeddingsActive: false,
            embeddingCoveragePercent: 0,
            isGeminiConfigured: false,
            model: "text-embedding-004",
          },
        }),
      })
    );

    render(<SearchTab getToken={async () => null} />);

    await waitFor(() => {
      expect(screen.getByText("17")).toBeDefined();
      expect(screen.getByText("Hybrid fallback")).toBeDefined();
    });
  });
});
