import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/server/lib/sources/admin-source-service", () => ({
  getCoreSourceOverrides: vi.fn(),
}));

vi.mock("@/server/lib/sources/custom-source-service", () => ({
  getCustomSourceById: vi.fn(),
}));

vi.mock("@/server/lib/security/outbound-policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/security/outbound-policy")>();
  return {
    ...actual,
    safeFetch: vi.fn(),
  };
});

import { sourceManager } from "../source-manager";
import { sourceMap } from "../adapters";
import { getCoreSourceOverrides } from "../admin-source-service";
import { getCustomSourceById } from "../custom-source-service";
import { domainResolver } from "../domain-resolver";
import { safeFetch } from "@/server/lib/security/outbound-policy";

describe("SourceManager Kill-Switch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the registered Kiryuu adapter and rejects manifest impersonation", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});
    const manifestUrl = "https://fixture.example/manifest.json";
    expect(await sourceManager.getSource("kiryuu")).toMatchObject({ id: "kiryuu", isEnabled: true });
    await expect(sourceManager.getSource("kiryuu", manifestUrl)).rejects.toThrow("SECURITY_REJECTED");
    await expect(sourceManager.getSource(" KIR-YUU ", manifestUrl)).rejects.toThrow("SOURCE_DISABLED");
    expect(getCustomSourceById).not.toHaveBeenCalled();
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("throws error when source is disabled by admin override", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({
      shinigami: { id: "shinigami", isEnabled: false },
    });

    await expect(sourceManager.getSource("shinigami")).rejects.toThrow(
      "SOURCE_DISABLED: Source 'shinigami' is currently disabled by administrator."
    );
  });

  it("allows access to disabled source when allowDisabled option is true (for admin probe)", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({
      shinigami: { id: "shinigami", isEnabled: false },
    });

    const source = await sourceManager.getSource("shinigami", null, { allowDisabled: true });
    expect(source.id).toBe("shinigami");
  });

  it("returns active source normally when isEnabled is true or undefined", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});

    const source = await sourceManager.getSource("shinigami");
    expect(source.id).toBe("shinigami");
  });

  it("falls back to normal behavior if Redis lookup throws an error", async () => {
    vi.mocked(getCoreSourceOverrides).mockRejectedValue(new Error("Redis offline"));

    const source = await sourceManager.getSource("shinigami");
    expect(source.id).toBe("shinigami");
  });

  it("throws error when a custom source is disabled by administrator", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});
    vi.mocked(getCustomSourceById).mockResolvedValue({
      id: "custom-komik",
      name: "Custom Komik",
      baseUrl: "https://custom.example",
      type: "html",
      isEnabled: false,
    } as any);

    await expect(sourceManager.getSource("custom-komik")).rejects.toThrow(
      "SOURCE_DISABLED: Source 'custom-komik' is currently disabled by administrator."
    );

    // Bypassed with allowDisabled
    const bypassed = await sourceManager.getSource("custom-komik", null, { allowDisabled: true });
    expect(bypassed.id).toBe("custom-komik");
  });

  it("isolates concurrent scoped baseUrl overrides without mutating the shared singleton", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});
    const singleton = sourceMap.get("komikindo")!;
    const originalBaseUrl = singleton.baseUrl;

    let releaseFirstRequest!: () => void;
    const firstRequestGate = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    const observedRequests: Array<{ url: string; referer: string }> = [];

    vi.mocked(safeFetch).mockImplementation(async (url, init) => {
      const targetUrl = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      observedRequests.push({ url: targetUrl, referer: headers.Referer || headers.referer || "" });

      if (targetUrl.startsWith("https://mirror-a.example")) {
        await firstRequestGate;
      }

      const html = targetUrl.includes("/ch-1/")
        ? `<div id="chimg-auh"><img src="https://cdn.example/1.jpg" /></div>`
        : `<div class="animepost"><a itemprop="url" href="https://komikindo.ch/komik/work-a/"></a><h3><a href="#">Work</a></h3><img itemprop="image" src="https://img.example/a.jpg" /></div>`;
      return new Response(html, { status: 200 });
    });

    const callA = sourceManager.withScopedSource(
      "komikindo",
      async (scopedSource) => {
        expect(scopedSource.baseUrl).toBe("https://mirror-a.example");
        const catalog = await scopedSource.getPopular(1);
        const pages = await scopedSource.getPages("ch-1");
        return { baseUrl: scopedSource.baseUrl, catalog, pages };
      },
      { baseUrlOverride: "https://mirror-a.example" }
    );

    const callB = sourceManager.withScopedSource(
      "komikindo",
      async (scopedSource) => {
        expect(scopedSource.baseUrl).toBe("https://mirror-b.example");
        const catalog = await scopedSource.getPopular(1);
        const pages = await scopedSource.getPages("ch-1");
        releaseFirstRequest();
        return { baseUrl: scopedSource.baseUrl, catalog, pages };
      },
      { baseUrlOverride: "https://mirror-b.example" }
    );

    const [resA, resB] = await Promise.all([callA, callB]);

    expect(resA.baseUrl).toBe("https://mirror-a.example");
    expect(resB.baseUrl).toBe("https://mirror-b.example");
    expect(resA.catalog.mangas[0]?.id).toBe("work-a");
    expect(resB.catalog.mangas[0]?.id).toBe("work-a");
    expect(resA.pages.pages[0]?.referer).toBe("https://mirror-a.example");
    expect(resB.pages.pages[0]?.referer).toBe("https://mirror-b.example");
    expect(observedRequests).toContainEqual({
      url: "https://mirror-a.example/komik-populer/page/1/",
      referer: "https://mirror-a.example",
    });
    expect(observedRequests).toContainEqual({
      url: "https://mirror-b.example/komik-populer/page/1/",
      referer: "https://mirror-b.example",
    });
    // Shared singleton remains completely untouched
    expect(singleton.baseUrl).toBe(originalBaseUrl);
  });

  it("isolates concurrent getSource domain resolutions without mutating the shared singleton", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});
    const singleton = sourceMap.get("komikindo")!;
    const originalBaseUrl = singleton.baseUrl;

    const resolveSpy = vi
      .spyOn(domainResolver, "resolveBaseUrl")
      .mockResolvedValueOnce("https://mirror-one.example")
      .mockResolvedValueOnce("https://mirror-two.example");

    try {
      const [srcOne, srcTwo] = await Promise.all([
        sourceManager.getSource("komikindo"),
        sourceManager.getSource("komikindo"),
      ]);

      expect(srcOne.baseUrl).toBe("https://mirror-one.example");
      expect(srcTwo.baseUrl).toBe("https://mirror-two.example");
      expect(srcOne).not.toBe(singleton);
      expect(srcTwo).not.toBe(singleton);
      expect(srcOne).not.toBe(srcTwo);
      expect(singleton.baseUrl).toBe(originalBaseUrl);
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it("propagates validated scoped baseUrl overrides across API adapters without mutating singletons", async () => {
    vi.mocked(getCoreSourceOverrides).mockResolvedValue({});

    const westmanga = sourceMap.get("westmanga")!;
    const komiknesia = sourceMap.get("komiknesia")!;
    const asurascans = sourceMap.get("asurascans")!;

    const origWm = westmanga.baseUrl;
    const origKn = komiknesia.baseUrl;
    const origAs = asurascans.baseUrl;

    vi.mocked(safeFetch).mockImplementation(async (url) => {
      const target = String(url);
      if (target === "https://mirror.westmanga.example/api/visit-token") {
        return new Response(
          JSON.stringify({ token: "wm-tok", expires_at: Math.floor(Date.now() / 1000) + 3600 }),
          { status: 200 },
        );
      }
      if (target.startsWith("https://mirror.westmanga.example/api/contents")) {
        return new Response(
          JSON.stringify({
            data: [{ id: 1, title: "Mirror Work", slug: "mirror-work", cover: "/cover.jpg" }],
            paginator: { current_page: 1, last_page: 1 },
          }),
          { status: 200 },
        );
      }
      if (target.startsWith("https://mirror.asura.example/api/series")) {
        return new Response(
          JSON.stringify({ data: [], meta: { total: 0, per_page: 20, has_more: false } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: true, encrypted: false, data: JSON.stringify({ data: [], totalPages: 1 }), time: 1 }), { status: 200 });
    });

    const scopedWm = await sourceManager.getSource("westmanga", null, {
      baseUrlOverride: "https://mirror.westmanga.example",
    });
    expect(scopedWm.baseUrl).toBe("https://mirror.westmanga.example");
    expect(scopedWm).not.toBe(westmanga);
    const wmRes = await scopedWm.getPopular(1);
    expect(wmRes.mangas[0]?.coverUrl).toBe("https://mirror.westmanga.example/cover.jpg");
    expect(westmanga.baseUrl).toBe(origWm);

    const scopedKn = await sourceManager.getSource("komiknesia", null, {
      baseUrlOverride: "https://api-mirror.komiknesia.example/api",
    });
    expect(scopedKn.baseUrl).toBe("https://api-mirror.komiknesia.example/api");
    expect(komiknesia.baseUrl).toBe(origKn);

    const scopedAs = await sourceManager.getSource("asurascans", null, {
      baseUrlOverride: "https://mirror.asura.example/api",
    });
    expect(scopedAs.baseUrl).toBe("https://mirror.asura.example/api");
    await scopedAs.getPopular(1);
    expect(asurascans.baseUrl).toBe(origAs);

    await expect(
      sourceManager.getSource("westmanga", null, { baseUrlOverride: "http://127.0.0.1" }),
    ).rejects.toThrow(/SECURITY_REJECTED/);
    await expect(
      sourceManager.getSource("komiknesia", null, { baseUrlOverride: "https://169.254.169.254/api" }),
    ).rejects.toThrow(/SECURITY_REJECTED/);
    await expect(
      sourceManager.getSource("asurascans", null, { baseUrlOverride: "https://localhost/api" }),
    ).rejects.toThrow(/SECURITY_REJECTED/);
    await expect(
      sourceManager.getSource("asurascans", null, { baseUrlOverride: "malformed-test-secret" }),
    ).rejects.toThrow(/^SECURITY_REJECTED: Invalid base URL override$/);
  });
});
