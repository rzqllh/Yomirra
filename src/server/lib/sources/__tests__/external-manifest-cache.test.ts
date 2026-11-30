import { afterEach, describe, expect, it, vi } from "vitest";
import { loadExternalManifest } from "../external-manifest-cache";

describe("external manifest cache", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shares an in-flight validated load for the same source and URL", async () => {
    let finishLoad: ((value: { id: string }) => void) | undefined;
    const load = vi.fn(() => new Promise<{ id: string }>((resolve) => {
      finishLoad = resolve;
    }));

    const first = loadExternalManifest("custom", "https://source.test/manifest.json", load);
    const second = loadExternalManifest("custom", "https://source.test/manifest.json", load);
    await Promise.resolve();
    finishLoad?.({ id: "custom" });

    await expect(Promise.all([first, second])).resolves.toEqual([
      { id: "custom" },
      { id: "custom" },
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reuses successful data only until the short TTL expires", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const load = vi.fn(async () => ({ version: 1 }));

    await loadExternalManifest("custom", "https://ttl.source.test/manifest.json", load);
    await loadExternalManifest("custom", "https://ttl.source.test/manifest.json", load);
    expect(load).toHaveBeenCalledTimes(1);

    now += 30_001;
    await loadExternalManifest("custom", "https://ttl.source.test/manifest.json", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not share a manifest between source identities", async () => {
    const load = vi.fn(async (id: string) => ({ id }));

    await loadExternalManifest("source-a", "https://source.test/manifest.json", () => load("source-a"));
    await loadExternalManifest("source-b", "https://source.test/manifest.json", () => load("source-b"));

    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not retain a failed load and allows a later retry", async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error("manifest unavailable"))
      .mockResolvedValueOnce({ id: "custom" });

    await expect(loadExternalManifest("custom", "https://retry.source.test/manifest.json", load))
      .rejects.toThrow("manifest unavailable");
    await expect(loadExternalManifest("custom", "https://retry.source.test/manifest.json", load))
      .resolves.toEqual({ id: "custom" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("evicts the least recently used entry when the cache reaches its bound", async () => {
    const load = vi.fn(async (id: string) => id);

    for (let index = 0; index < 64; index++) {
      await loadExternalManifest(`source-${index}`, "https://source.test/manifest.json", () => load(`source-${index}`));
    }
    await loadExternalManifest("source-64", "https://source.test/manifest.json", () => load("source-64"));
    await loadExternalManifest("source-0", "https://source.test/manifest.json", () => load("source-0"));

    expect(load).toHaveBeenCalledTimes(66);
  });
});
