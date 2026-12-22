import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLibraryCatalog } from "../use-library-catalog";
import { DEFAULT_CAPABILITIES } from "@/shared/sources/source-capabilities";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

let params: URLSearchParams;
vi.mock("next/navigation", () => ({
  useSearchParams: () => params,
  usePathname: () => "/library",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const healthy = ["komiku-ii", "shinigami", "mangadex"];
const sources = ["down1", "down2", "down3", "down4", "down5", "down6", ...healthy].map(id => ({
  id, name: id, isEnabled: true, isInstalled: true, isNsfw: false,
  capabilities: { ...DEFAULT_CAPABILITIES, filters: false },
}));
let client: QueryClient;
let reason: string;
let listings: string[];
let filterWait: Promise<void> | undefined;

function mount() {
  return renderHook(() => useLibraryCatalog(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("Jelajah when the active index is unavailable", () => {
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    params = new URLSearchParams("source=all");
    reason = "unverified-snapshot";
    listings = [];
    filterWait = undefined;
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useLibraryFilterStore.getState().resetFilters();
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input, "https://yomirra.test");
      if (url.pathname === "/api/sources") return Response.json({
        data: sources.map(source => source.id === "down6" && filterWait
          ? { ...source, capabilities: { ...source.capabilities, filters: true } } : source),
      });
      if (url.pathname === "/api/sources/down6/filters") {
        await filterWait;
        return Response.json({ error: { code: "SOURCE_DOWN" } }, { status: 525 });
      }
      if (url.pathname === "/api/site/config") return Response.json({ unifiedCatalogMode: "active" });
      if (url.pathname === "/api/catalog/query") {
        return Response.json({
          mode: "active", enabled: true, available: false, reason,
          error: { code: "CATALOG_UNAVAILABLE", message: "Catalog index unavailable" },
        }, { status: 503 });
      }
      const match = url.pathname.match(/^\/api\/sources\/([^/]+)\/(popular|latest)$/);
      if (!match) throw new Error(`Unexpected request ${url.pathname}`);
      const [, id, sort] = match;
      listings.push(`${id}/${sort}/${url.searchParams.get("page")}`);
      if (!healthy.includes(id)) return Response.json({ error: { code: "SOURCE_DOWN" } }, {
        status: id === "down6" ? 525 : 503,
      });
      return Response.json({ data: {
        mangas: [{ id, title: id, coverUrl: "", contentRating: "safe" }], hasNextPage: false,
      } });
    });
  });
  afterEach(() => {
    client.clear();
    vi.unstubAllGlobals();
  });

  it("reaches healthy sources beyond the first six without resurrecting disabled sources", async () => {
    useSourcePreferencesStore.setState({ disabledSources: ["mangadex"] });
    const { result } = mount();
    await waitFor(() => expect(result.current.mangas).toHaveLength(2));
    expect(result.current.mangas.map(item => item.id).sort()).toEqual(["komiku-ii", "shinigami"]);
    expect(result.current.catalogState).toBe("partial");
    expect(result.current.catalogSnapshotId).toBeNull();
    expect(result.current.facets).toBeNull();
    expect(listings).not.toContain("mangadex/popular/1");
  });

  it("keeps the explicit source, sort and page on a provider failure", async () => {
    reason = "provider-error";
    params = new URLSearchParams("source=shinigami&sort=latest&page=2");
    const { result } = mount();
    await waitFor(() => expect(result.current.mangas[0]?.title).toBe("shinigami"));
    expect(listings).toEqual(["shinigami/latest/2"]);
    expect(result.current.isError).toBe(false);
  });

  it("does not replay unfiltered listings as late filter metadata settles", async () => {
    let finish!: () => void;
    filterWait = new Promise(resolve => { finish = resolve; });
    const { result } = mount();
    await waitFor(() => expect(result.current.mangas).toHaveLength(3));
    finish();
    await waitFor(() => expect(result.current.degradedFilterSources).toEqual(["down6"]));
    expect(result.current.degradedCatalogSources).toHaveLength(6);
    expect(listings).toEqual(sources.map(source => `${source.id}/popular/1`));
  });

  it("does not replace an explicitly selected broken source with another source", async () => {
    params = new URLSearchParams("source=down1");
    const { result } = mount();
    await waitFor(() => expect(result.current.catalogState).toBe("error"));
    expect(new Set(listings)).toEqual(new Set(["down1/popular/1"]));
    expect(result.current.mangas).toEqual([]);
  });

  it.each(["unsupported-schema-version", "corrupt-database", "unexpected"])(
    "retains the closed state for %s", async failure => {
      reason = failure;
      const { result } = mount();
      await waitFor(() => expect(result.current.catalogState).toBe("error"));
      expect(listings).toEqual([]);
    },
  );

  it("does not silently drop an explicit catalog language constraint", async () => {
    useLibraryFilterStore.setState({ selectedLanguages: ["en"] });
    const { result } = mount();
    await waitFor(() => expect(result.current.catalogState).toBe("error"));
    expect(listings).toEqual([]);
  });
});
