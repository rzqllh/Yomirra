// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/lib/cache/redis-cache", () => ({
  withCache: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("@/server/lib/security/outbound-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/security/outbound-policy")>();
  return {
    ...actual,
    safeFetch: vi.fn(),
  };
});

describe("komikindo filter-cache", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses genres, formats, statuses, sorts from default and validated override domains", async () => {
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

    const { safeFetch } = await import("@/server/lib/security/outbound-policy");
    const fetchMock = vi.mocked(safeFetch);
    fetchMock
      .mockResolvedValueOnce(new Response(html, { status: 200, headers: { "content-type": "text/html" } }))
      .mockResolvedValueOnce(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));

    const { getKomikindoFilters, resetKomikindoFilterCache } = await import("../filter-cache");
    resetKomikindoFilterCache();

    const defaultFilters = await getKomikindoFilters();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://komikindo.ch/daftar-manga/",
      expect.objectContaining({
        maxRedirects: 0,
        cache: "no-store",
        headers: expect.objectContaining({
          Referer: "https://komikindo.ch/",
        }),
      }),
    );
    expect(defaultFilters.genres).toEqual([
      { id: "action", name: "Action" },
      { id: "fantasy", name: "Fantasy" },
    ]);
    expect(defaultFilters.formats).toEqual([{ id: "manhwa", name: "Manhwa" }]);
    expect(defaultFilters.statuses).toEqual([{ id: "ongoing", name: "Ongoing" }]);
    expect(defaultFilters.sorts).toEqual([{ id: "popular", name: "Populer" }]);

    await getKomikindoFilters("https://mirror-a.example");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://mirror-a.example/daftar-manga/",
      expect.objectContaining({
        maxRedirects: 0,
        headers: expect.objectContaining({
          Referer: "https://mirror-a.example/",
        }),
      }),
    );

    await expect(getKomikindoFilters("http://127.0.0.1")).rejects.toThrow(/SECURITY_REJECTED/);
    await expect(getKomikindoFilters("https://169.254.169.254")).rejects.toThrow(/SECURITY_REJECTED/);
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

    const { safeFetch } = await import("@/server/lib/security/outbound-policy");
    const fetchMock = vi.mocked(safeFetch);
    fetchMock
      .mockResolvedValueOnce(
        new Response(oversizedStream, { status: 200, headers: { "content-type": "text/html" } }),
      )
      .mockResolvedValueOnce(
        new Response("<html></html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-length": String(2 * 1024 * 1024 + 1),
          },
        }),
      );

    const { getKomikindoFilters, resetKomikindoFilterCache } = await import("../filter-cache");
    resetKomikindoFilterCache();

    await expect(getKomikindoFilters()).rejects.toThrow("Response body exceeds limit");
    expect(cancelled).toBe(true);
    await expect(getKomikindoFilters()).rejects.toThrow("Response body exceeds limit");
  });
});
