import { describe, it, expect, vi, afterEach } from "vitest";
import { useSourceHealthStore } from "@/shared/store/source-health-store";
import { useSourceQualityStore } from "@/shared/store/source-quality-store";
import type { GlobalSearchResponse } from "@/shared/types/search";
import { useSettingsStore } from "@/shared/store/settings-store";
import { apiClient, createApiClient, type ApiClientObserver } from "@/shared/api-client";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";

describe("F11: Shared API Client Type Boundary", () => {
  it("exports GlobalSearchResponse from shared types without server route dependencies", () => {
    const mockResponse: GlobalSearchResponse = {
      resultsBySource: {
        komikindo: {
          results: [],
          hasNextPage: false,
        },
      },
      canonicalResults: [],
    };

    expect(mockResponse.resultsBySource.komikindo.results).toEqual([]);
    expect(typeof apiClient.searchGlobal).toBe("function");
  });
});

describe("Reader page query scope", () => {
  it("isolates reused chapter IDs and reader preferences", () => {
    const original = useSettingsStore.getState();
    try {
      useSettingsStore.setState({ hideNsfw: true, dataSaver: false, preferredLanguages: ["id"] });
      const key = apiClient.pagesQuery("shinigami", "title-a", "1").queryKey;
      expect(apiClient.pagesQuery("shinigami", "title-b", "1").queryKey).not.toEqual(key);

      useSettingsStore.setState({ dataSaver: true });
      const lite = apiClient.pagesQuery("shinigami", "title-a", "1").queryKey;
      expect(lite).not.toEqual(key);
      useSettingsStore.setState({ hideNsfw: false });
      expect(apiClient.pagesQuery("shinigami", "title-a", "1").queryKey).not.toEqual(lite);
    } finally {
      useSettingsStore.setState(original);
    }
  });
});

describe("Catalog request provider identity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["getLatest", "latest"],
    ["getPopular", "popular"],
  ] as const)("uses the resolved provider to build the outgoing %s URL", async (method, operation) => {
    const sourceId = "provider";
    const storedManifest = "https://browser.example/manifest.json";
    const resolvedManifest = "https://chosen.example/manifest.json?version=1";
    const getLocalSource = vi.spyOn(dynamicSourceRegistry, "get");
    const originalStorage = localStorage.getItem("yomirra_dynamic_sources");
    localStorage.setItem("yomirra_dynamic_sources", JSON.stringify({
      [sourceId]: { id: sourceId, name: "Browser Provider", manifestUrl: storedManifest, capabilities: [] },
    }));
    const fetchCatalog = vi.fn<(url: string) => Promise<Response>>().mockImplementation(async () =>
      Response.json({ data: { mangas: [], hasNextPage: false } }));
    vi.stubGlobal("fetch", fetchCatalog);

    try {
      await apiClient[method](sourceId, 2, { manifestUrl: null });
      await apiClient[method](sourceId, 2, { manifestUrl: resolvedManifest });
      expect(getLocalSource).not.toHaveBeenCalled();
      await apiClient[method](sourceId, 2);

      const urls = fetchCatalog.mock.calls.map(([url]) => new URL(url, "https://yomirra.example"));
      expect(urls).toHaveLength(3);
      for (const url of urls) {
        expect(url.pathname).toBe(`/api/sources/${sourceId}/${operation}`);
        expect(url.searchParams.get("page")).toBe("2");
        expect(url.searchParams.has("hideNsfw")).toBe(true);
      }
      expect(urls.map((url) => url.searchParams.get("manifestUrl")))
        .toEqual([null, resolvedManifest, storedManifest]);
    } finally {
      if (originalStorage === null) localStorage.removeItem("yomirra_dynamic_sources");
      else localStorage.setItem("yomirra_dynamic_sources", originalStorage);
    }
  });
});

describe("Global search provider-specific filters", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("serializes per-provider facet payloads without mixing provider values", async () => {
    const fetchSearch = vi.fn<(url: string) => Promise<Response>>()
      .mockResolvedValue(Response.json({ data: { resultsBySource: {} } }));
    vi.stubGlobal("fetch", fetchSearch);

    await apiClient.searchGlobal("", ["source-a", "source-b"], 1, true, undefined, {
      filtersBySource: {
        "source-a": { "genre[]": ["action"], "format[]": ["manga"] },
        "source-b": { "genre[]": ["action-adventure"] },
      },
    });

    const requestUrl = new URL(fetchSearch.mock.calls[0][0], "https://yomirra.example");
    expect(JSON.parse(requestUrl.searchParams.get("filtersBySource") ?? "{}")).toEqual({
      "source-a": { "genre[]": ["action"], "format[]": ["manga"] },
      "source-b": { "genre[]": ["action-adventure"] },
    });
  });
});

describe("Source health must not reflect device connectivity failures", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores client network transport failures instead of marking the source down", async () => {
    const recordError = vi.spyOn(useSourceHealthStore.getState(), "recordError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(apiClient.pagesQuery("shinigami", "example", "1").queryFn()).rejects.toThrow("Failed to fetch");

    expect(recordError).not.toHaveBeenCalled();
  });

  it("does not report client-side rate limits as upstream outages", async () => {
    const recordError = vi.spyOn(useSourceHealthStore.getState(), "recordError");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: { code: "RATE_LIMITED", message: "Too many requests" } }),
    }));

    await expect(apiClient.pagesQuery("shinigami", "example", "1").queryFn()).rejects.toMatchObject({ status: 429 });

    expect(recordError).not.toHaveBeenCalled();
  });

  it("keeps the wait period even if a gateway returns a non-JSON 429", async () => {
    const onSourceError = vi.fn();
    const client = createApiClient({ observers: [{ onSourceError }] });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("Slow down", { status: 429, headers: { "Retry-After": "17" } })
    ));
    await expect(client.getChapters("source", "work")).rejects.toMatchObject({
      code: "RATE_LIMITED", status: 429, retryAfterSeconds: 17,
    });
    expect(onSourceError).not.toHaveBeenCalled();
  });
});

describe("ApiClient observer and preferences decoupling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs isolated clients without mutating Zustand stores and dispatches registered observers", async () => {
    const recordSuccess = vi.spyOn(useSourceHealthStore.getState(), "recordSuccess");
    const recordError = vi.spyOn(useSourceHealthStore.getState(), "recordError");
    const recordQuality = vi.spyOn(useSourceQualityStore.getState(), "record");
    const recordChapters = vi.spyOn(useSourceQualityStore.getState(), "recordChapters");

    const observer: ApiClientObserver = {
      onSourceSuccess: vi.fn(),
      onSourceError: vi.fn(),
      onHealthLoaded: vi.fn(),
      onChaptersLoaded: vi.fn(),
    };

    const isolatedClient = createApiClient({
      preferencesProvider: () => ({
        hideNsfw: false,
        preferredLanguages: ["en", "ja"],
        dataSaver: true,
      }),
      manifestUrlProvider: (id) => (id === "custom-src" ? "https://custom.example/manifest.json" : undefined),
    });
    const unsubscribe = isolatedClient.registerObserver(observer);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: "ch-1", mangaId: "m-1", number: 1, title: "Ch 1", date: "2026-01-01" }],
        })
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "SOURCE_DOWN", message: "Upstream down" } },
          { status: 503 }
        )
      )
      .mockResolvedValueOnce(
        Response.json({
          data: {
            shinigami: { status: "online", latency: "100ms", uptime: "99%", message: "OK" },
          },
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const chapters = await isolatedClient.getChapters("custom-src", "m-1");
    expect(chapters).toHaveLength(1);
    const requestUrl = new URL(fetchMock.mock.calls[0][0], "https://yomirra.example");
    expect(requestUrl.searchParams.get("hideNsfw")).toBe("false");
    expect(requestUrl.searchParams.get("languages")).toBe("en,ja");
    expect(requestUrl.searchParams.get("dataSaver")).toBe("true");
    expect(requestUrl.searchParams.get("manifestUrl")).toBe("https://custom.example/manifest.json");

    expect(observer.onSourceSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "custom-src", mangaId: "m-1", aborted: false })
    );
    expect(observer.onChaptersLoaded).toHaveBeenCalledWith({
      sourceId: "custom-src",
      mangaId: "m-1",
      chapters,
      aborted: false,
    });

    await expect(isolatedClient.getDetail("custom-src", "m-1")).rejects.toMatchObject({
      code: "SOURCE_DOWN",
      status: 503,
    });
    expect(observer.onSourceError).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "custom-src",
        mangaId: "m-1",
        error: expect.objectContaining({ code: "SOURCE_DOWN" }),
      })
    );

    unsubscribe();
    await isolatedClient.getHealth();
    expect(observer.onHealthLoaded).not.toHaveBeenCalled();

    // Isolated client never mutated shared Zustand stores
    expect(recordSuccess).not.toHaveBeenCalled();
    expect(recordError).not.toHaveBeenCalled();
    expect(recordQuality).not.toHaveBeenCalled();
    expect(recordChapters).not.toHaveBeenCalled();
  });
});
