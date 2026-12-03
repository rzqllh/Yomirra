// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/lib/cache/redis-cache", () => ({
  withCache: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

describe("komikindo filter-cache", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses genres, formats, statuses, sorts and forwards redirect: 'error'", async () => {
    const html = `
      <html><body>
        <form>
          <label><input type="checkbox" name="genre[]" value="action" /> Action</label>
          <label><input type="checkbox" name="genre[]" value="fantasy" /> Fantasy</label>
          <label><input type="radio" name="status" value="all" /> All</label>
          <label><input type="radio" name="status" value="ongoing" /> Ongoing</label>
          <label><input type="radio" name="type" value="manhwa" /> Manhwa</label>
          <label><input type="radio" name="order" value="popular" /> Populer</label>
        </form>
      </body></html>
    `;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));

    const { getKomikindoFilters } = await import("../filter-cache");
    const filters = await getKomikindoFilters();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://komikindo.ch/daftar-manga/",
      expect.objectContaining({
        redirect: "error",
        cache: "no-store",
      }),
    );
    expect(filters.genres).toEqual([
      { id: "action", name: "Action" },
      { id: "fantasy", name: "Fantasy" },
    ]);
    expect(filters.formats).toEqual([{ id: "manhwa", name: "Manhwa" }]);
    expect(filters.statuses).toEqual([{ id: "ongoing", name: "Ongoing" }]);
    expect(filters.sorts).toEqual([{ id: "popular", name: "Populer" }]);
  });

  it("rejects HTML responses exceeding 2 MiB via streaming limit and Content-Length", async () => {
    const encoder = new TextEncoder();
    const chunk = new Uint8Array(256 * 1024).fill(0x61); // 256 KiB 'a'
    let cancelled = false;
    let emitted = 0;

    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted === 0) {
          controller.enqueue(encoder.encode("<html><body>"));
        }
        emitted++;
        controller.enqueue(chunk);
        if (emitted > 12) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(oversizedStream, { status: 200, headers: { "content-type": "text/html" } }),
    );

    const { getKomikindoFilters } = await import("../filter-cache");
    await expect(getKomikindoFilters()).rejects.toThrow("Response body exceeds limit");
    expect(cancelled).toBe(true);

    // Also reject oversized Content-Length before streaming
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html></html>", {
        status: 200,
        headers: {
          "content-type": "text/html",
          "content-length": String(2 * 1024 * 1024 + 1),
        },
      }),
    );

    await expect(getKomikindoFilters()).rejects.toThrow("Response body exceeds limit");
  });
});
