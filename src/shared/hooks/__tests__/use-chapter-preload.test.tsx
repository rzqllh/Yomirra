import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/shared/api-client";
import { NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useChapterPreload } from "../use-chapter-preload";

describe("chapter manifest preload", () => {
  let client: QueryClient;
  const signals: AbortSignal[] = [];
  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    signals.length = 0;
    useSettingsStore.setState({ dataSaver: false });
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
  });

  afterEach(() => {
    client.clear();
    vi.restoreAllMocks();
    useSettingsStore.setState({ dataSaver: false });
  });

  function mount() {
    return renderHook(({ id }) => useChapterPreload(client, "shinigami", "work", id, id + "-next"),
      { initialProps: { id: "one" } });
  }

  it("starts once at 80%, aborts stale chapters and ignores late scroll after navigation", () => {
    const { result, rerender, unmount } = mount();
    result.current(0.799);
    expect(signals).toHaveLength(0);
    result.current(0.8);
    result.current(0.99);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    rerender({ id: "three" });
    expect(signals[0].aborted).toBe(true);
    result.current(1);
    window.dispatchEvent(new Event(NAVIGATION_INTENT_EVENT));
    expect(signals[1].aborted).toBe(true);
    result.current(1);
    expect(signals).toHaveLength(2);
    rerender({ id: "four" });
    result.current(1);
    unmount();
    expect(signals[2].aborted).toBe(true);
  });

  it("leaves a manifest needed by a mounted reader in flight", () => {
    const { result, unmount } = mount();
    result.current(1);
    const observer = new QueryObserver(client, apiClient.pagesQuery("shinigami", "work", "one-next"));
    const unsubscribe = observer.subscribe(() => undefined);
    unmount();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
    unsubscribe();
  });

  it("skips offline and data saver sessions and aborts on scope changes", () => {
    const { result } = mount();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    result.current(1);
    expect(signals).toHaveLength(0);
    online.mockReturnValue(true);
    result.current(1);
    act(() => useSettingsStore.setState({ dataSaver: true }));
    expect(signals[0].aborted).toBe(true);
    result.current(1);
    expect(signals).toHaveLength(1);
  });
});
