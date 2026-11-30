import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchManifest: vi.fn(),
  getCustomSourceById: vi.fn(),
}));

vi.mock("../adapters/dynamic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../adapters/dynamic")>();
  return { ...actual, fetchDynamicSourceJson: mocks.fetchManifest };
});

vi.mock("../custom-source-service", () => ({
  getCustomSourceById: mocks.getCustomSourceById,
}));

import { sourceManager } from "../source-manager";

describe("SourceManager external manifest cache", () => {
  beforeEach(() => {
    mocks.fetchManifest.mockReset();
    mocks.getCustomSourceById.mockReset().mockResolvedValue(null);
  });

  it("reuses a validated manifest across endpoint source initialization", async () => {
    const manifest = {
      id: "cache-contract-source",
      name: "Cache contract source",
      baseUrl: "https://source.test",
      lang: "en",
      version: "1",
      capabilities: ["popular"],
    };
    const manifestUrl = "https://source.test/manifest.json";
    mocks.fetchManifest.mockImplementation(async (_url: string, sourceId: string) => ({
      ...manifest,
      id: sourceId,
    }));

    const first = await sourceManager.getSource(manifest.id, manifestUrl);
    const second = await sourceManager.getSource(manifest.id, manifestUrl);

    expect(first.id).toBe(manifest.id);
    expect(second.id).toBe(manifest.id);
    expect(first).not.toBe(second);
    expect(mocks.fetchManifest).toHaveBeenCalledTimes(1);

    await sourceManager.getSource(manifest.id, "https://source.test/manifest-v2.json");
    await sourceManager.getSource("cache-contract-source-2", manifestUrl);
    expect(mocks.fetchManifest).toHaveBeenCalledTimes(3);
  });

  it("does not cache a manifest whose source identity does not match", async () => {
    mocks.fetchManifest.mockResolvedValue({
      id: "unexpected-source",
      name: "Unexpected source",
      baseUrl: "https://source.test",
      lang: "en",
      version: "1",
      capabilities: [],
    });
    const manifestUrl = "https://source.test/identity-mismatch.json";

    await expect(sourceManager.getSource("expected-source", manifestUrl))
      .rejects.toThrow("Manifest identity mismatch");
    await expect(sourceManager.getSource("expected-source", manifestUrl))
      .rejects.toThrow("Manifest identity mismatch");
    expect(mocks.fetchManifest).toHaveBeenCalledTimes(2);
  });
});
