import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/server/lib/sources/admin-source-service", () => ({
  getCoreSourceOverrides: vi.fn(),
}));

vi.mock("@/server/lib/sources/custom-source-service", () => ({
  getCustomSourceById: vi.fn(),
}));

vi.mock("@/server/lib/security/outbound-policy", () => ({
  safeFetch: vi.fn(),
}));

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
        : `<div class="animepost"><a itemprop="url" href="${targetUrl.startsWith("https://mirror-a.example") ? "https://mirror-a.example" : "https://mirror-b.example"}/komik/work-a/"></a><h3><a href="#">Work</a></h3><img itemprop="image" src="https://img.example/a.jpg" /></div>`;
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
});
