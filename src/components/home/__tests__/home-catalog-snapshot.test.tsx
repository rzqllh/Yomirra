import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/" }));
const snapshot = vi.hoisted(() => ({
  data: undefined as { unifiedPopular: []; unifiedLatest: [] } | undefined,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

vi.mock("../home-feed-client", () => ({
  HomeFeedClient: ({ loadingFallback }: { loadingFallback?: boolean }) => <div data-loading-fallback={loadingFallback}>Home snapshot</div>,
}));

vi.mock("../source-feed-skeleton", () => ({
  SourceFeedSkeleton: () => <div>Home loading skeleton</div>,
}));

vi.mock("@/components/providers/catalog-snapshot", () => ({
  useCatalogSnapshot: () => snapshot.data,
  useRememberCatalogSnapshot: vi.fn(),
}));

import { HomeCatalogFallback } from "../home-catalog-snapshot";

describe("HomeCatalogFallback route isolation", () => {
  beforeEach(() => {
    navigation.pathname = "/";
    snapshot.data = { unifiedPopular: [], unifiedLatest: [] };
  });

  it("uses the remembered Home catalog only on the Home route", () => {
    const { rerender } = render(<HomeCatalogFallback />);
    expect(screen.getByText("Home snapshot").getAttribute("data-loading-fallback")).toBe("true");

    navigation.pathname = "/search";
    rerender(<HomeCatalogFallback />);
    expect(screen.queryByText("Home snapshot")).toBeNull();
    expect(screen.queryByText("Home loading skeleton")).toBeNull();
  });

  it("does not render a stale Home snapshot when none is cached", () => {
    snapshot.data = undefined;
    render(<HomeCatalogFallback />);
    expect(screen.getByText("Home loading skeleton")).toBeTruthy();
  });
});
