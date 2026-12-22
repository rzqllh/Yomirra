import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient, type SourceHealthSummary } from "@/shared/api-client";
import type { SourceMetadata } from "@/shared/sources/source-types";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourceHealthStore } from "@/shared/store/source-health-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import {
  isSourceHealthyForDefaultSearch,
  useSearchCatalog,
} from "../use-search-catalog";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("q=solo"),
  usePathname: () => "/search",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn(),
    getHealth: vi.fn(),
    getFilters: vi.fn(async () => ({ genres: [], formats: [], statuses: [], sorts: [] })),
    getPopular: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    getLatest: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    search: vi.fn(async () => ({ results: [], hasNextPage: false })),
    rankSearchIntelligence: vi.fn(async () => ({ scores: {}, catalogMatches: [] })),
  },
}));

vi.mock("@/shared/sources/dynamic-source-registry", () => ({
  dynamicSourceRegistry: { getAll: () => [] },
}));

function makeSource(id: string): SourceMetadata {
  return {
    id,
    name: id,
    baseUrl: `https://${id}.example.test`,
    language: "id",
    isNsfw: false,
    isEnabled: true,
    isInstalled: true,
    isDynamic: false,
    capabilities: {
      popular: true,
      latest: true,
      search: true,
      detail: true,
      chapters: true,
      pages: true,
      filters: false,
      multiLanguage: false,
      auth: false,
      related: false,
      download: false,
    },
  };
}

function makeHealth(
  status: SourceHealthSummary["status"],
  code?: "UPSTREAM_BLOCKED" | "SOURCE_DOWN" | "UPSTREAM_TIMEOUT",
): SourceHealthSummary {
  return {
    status,
    latency: "-",
    uptime: "-",
    message: status,
    evidence: {
      status: status === "unavailable" ? "Unavailable" : "Operational",
      readerFresh: false,
      listingFresh: true,
      origin: "upstream-probe",
      ...(code ? { diagnostic: { code } } : {}),
    },
  };
}

describe("isSourceHealthyForDefaultSearch", () => {
  const now = 1_700_000_000_000;

  it("skips unavailable sources with UPSTREAM_BLOCKED, SOURCE_DOWN, or missing diagnostic code", () => {
    expect(isSourceHealthyForDefaultSearch(makeHealth("unavailable", "UPSTREAM_BLOCKED"), undefined, now)).toBe(false);
    expect(isSourceHealthyForDefaultSearch(makeHealth("unavailable", "SOURCE_DOWN"), undefined, now)).toBe(false);
    expect(isSourceHealthyForDefaultSearch(makeHealth("unavailable"), undefined, now)).toBe(false);
  });

  it("keeps online, degraded, unknown, and transient non-blocked failures", () => {
    expect(isSourceHealthyForDefaultSearch(undefined, undefined, now)).toBe(true);
    expect(isSourceHealthyForDefaultSearch(makeHealth("online"), undefined, now)).toBe(true);
    expect(isSourceHealthyForDefaultSearch(makeHealth("degraded"), undefined, now)).toBe(true);
    expect(isSourceHealthyForDefaultSearch(makeHealth("unknown"), undefined, now)).toBe(true);
    expect(isSourceHealthyForDefaultSearch(makeHealth("unavailable", "UPSTREAM_TIMEOUT"), undefined, now)).toBe(true);
  });

  it("respects fresh client offline failures and ignores stale ones", () => {
    expect(
      isSourceHealthyForDefaultSearch(
        undefined,
        { status: "offline", latencyMs: 0, lastSuccessAt: 0, lastErrorAt: now - 30_000, consecutiveFailures: 2 },
        now,
      ),
    ).toBe(false);
    expect(
      isSourceHealthyForDefaultSearch(
        undefined,
        { status: "offline", latencyMs: 0, lastSuccessAt: 0, lastErrorAt: now - 6 * 60_000, consecutiveFailures: 3 },
        now,
      ),
    ).toBe(true);
  });
});

describe("useSearchCatalog health filtering", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: 0,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
        },
      },
    });
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSourceHealthStore.setState({ healthBySource: {} });
    useSearchFilterStore.setState({
      genres: [],
      excludedGenres: [],
      formats: [],
      status: "",
      statuses: [],
      sort: "popular",
      selectedSources: null,
      hasCustomizedSources: false,
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([makeSource("komiku-ii"), makeSource("kiryuu")]);
  });

  afterEach(() => {
    client.clear();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  it("keeps default search loading until advisory health settles, then proceeds on failure", async () => {
    let rejectHealth!: (reason: Error) => void;
    vi.mocked(apiClient.getHealth).mockReturnValue(new Promise((_, reject) => { rejectHealth = reject; }));
    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.activeSelectedSources).toHaveLength(2));
    expect(result.current.catalogState).toBe("loading");
    expect(result.current.titleSearchSettled).toBe(false);
    expect(apiClient.search).not.toHaveBeenCalled();
    expect(apiClient.rankSearchIntelligence).not.toHaveBeenCalled();

    rejectHealth(new Error("Health unavailable"));
    await waitFor(() => expect(apiClient.search).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.catalogState).toBe("ready"));
  });

  it("skips UPSTREAM_BLOCKED sources in default search without spamming them", async () => {
    vi.mocked(apiClient.getHealth).mockResolvedValue({
      "komiku-ii": makeHealth("online"),
      kiryuu: makeHealth("unavailable", "UPSTREAM_BLOCKED"),
    });

    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.activeSelectedSources).toEqual(["komiku-ii"]));
    await waitFor(() => expect(apiClient.search).toHaveBeenCalledWith("komiku-ii", "solo", 1, expect.anything(), expect.anything(), expect.anything()));
    expect(vi.mocked(apiClient.search).mock.calls.some(([id]) => id === "kiryuu")).toBe(false);
  });

  it("recovers a disabled-only saved selection before searching and allows a fresh manual opt-in", async () => {
    useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] });
    useSearchFilterStore.setState({ selectedSources: ["kiryuu"], hasCustomizedSources: true });
    vi.mocked(apiClient.getHealth).mockResolvedValue({ kiryuu: makeHealth("unavailable", "SOURCE_DOWN") });
    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(apiClient.search).toHaveBeenCalled());
    expect(vi.mocked(apiClient.search).mock.calls.map(([id]) => id)).toEqual(["komiku-ii"]);
    expect(result.current.explicitSearchSourceIds).toBeUndefined();
    expect(useSearchFilterStore.getState()).toMatchObject({ selectedSources: null, hasCustomizedSources: false });

    act(() => result.current.toggleSource("komiku-ii"));
    expect(result.current.activeSelectedSources).toEqual([]);
    act(() => result.current.toggleSource("kiryuu"));
    expect(result.current.explicitSearchSourceIds).toEqual(["kiryuu"]);
    await waitFor(() => expect(vi.mocked(apiClient.search).mock.calls.some(([id]) => id === "kiryuu")).toBe(true));
  });

  it("keeps only the enabled part of a restored mixed selection", async () => {
    useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] });
    useSearchFilterStore.setState({ selectedSources: ["deleted", "komiku-ii", "kiryuu"], hasCustomizedSources: true });
    vi.mocked(apiClient.getHealth).mockResolvedValue({});
    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.explicitSearchSourceIds).toEqual(["komiku-ii"]));
    expect(useSearchFilterStore.getState().selectedSources).toEqual(["komiku-ii"]);
  });

  it("does not silently enable all sources when all preferences are off", async () => {
    useSourcePreferencesStore.setState({ disabledSources: ["kiryuu", "komiku-ii"] });
    vi.mocked(apiClient.getHealth).mockResolvedValue({});
    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.searchableSources).toHaveLength(2));
    expect(result.current.activeSelectedSources).toEqual([]);
    expect(apiClient.search).not.toHaveBeenCalled();
  });

  it("honors explicit user selection of a blocked source", async () => {
    useSearchFilterStore.setState({ selectedSources: ["kiryuu"], hasCustomizedSources: true });
    vi.mocked(apiClient.getHealth).mockResolvedValue({
      "komiku-ii": makeHealth("online"),
      kiryuu: makeHealth("unavailable", "UPSTREAM_BLOCKED"),
    });

    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.activeSelectedSources).toEqual(["kiryuu"]));
    await waitFor(() => expect(apiClient.search).toHaveBeenCalledWith("kiryuu", "solo", 1, expect.anything(), expect.anything(), expect.anything()));
  });

  it("falls back to all non-disabled sources when every source reports unavailable", async () => {
    vi.mocked(apiClient.getHealth).mockResolvedValue({
      "komiku-ii": makeHealth("unavailable", "SOURCE_DOWN"),
      kiryuu: makeHealth("unavailable", "UPSTREAM_BLOCKED"),
    });

    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => expect(result.current.activeSelectedSources).toEqual(["komiku-ii", "kiryuu"]));
  });
});
