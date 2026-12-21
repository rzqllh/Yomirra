import { render, renderHook, act } from "@testing-library/react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useUpdateChecker } from "../use-update-checker";
import { useSettingsStore } from "@/shared/store/settings-store";
import * as updateCheckerLib from "@/shared/lib/update-checker";

vi.mock("@/shared/lib/update-checker", () => ({
  scanLibraryUpdates: vi.fn(),
}));

describe("useUpdateChecker Integration with Preferences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      checkOnAppStart: true,
      minimumCheckIntervalMinutes: 360,
    });
  });

  it("app-start scan berjalan saat enabled", async () => {
    const options = { checkOnMount: true };
    renderHook(() => useUpdateChecker(options));
    
    // In React 18 StrictMode or just regular testing, we wait for the effect to settle
    await act(async () => {
      // wait for internal state updates to flush
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalled();
    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledWith(
      expect.objectContaining({
        forceRefresh: false,
        prioritizeRecent: true,
        maxItems: 15,
      })
    );
  });

  it("app-start scan tidak berjalan saat disabled", () => {
    useSettingsStore.setState({ checkOnAppStart: false });
    renderHook(() => useUpdateChecker({ checkOnMount: true }));
    expect(updateCheckerLib.scanLibraryUpdates).not.toHaveBeenCalled();
  });

  it("waits for the initial owner binding and cancels the scan if access changes", async () => {
    const pending = Promise.withResolvers<updateCheckerLib.ScanResult>();
    vi.mocked(updateCheckerLib.scanLibraryUpdates).mockReturnValueOnce(pending.promise);
    const { rerender } = renderHook((ready: boolean) => useUpdateChecker({ checkOnMount: ready }), { initialProps: false });
    expect(updateCheckerLib.scanLibraryUpdates).not.toHaveBeenCalled();
    await act(async () => rerender(true));
    rerender(true);
    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledTimes(1);
    const signal = vi.mocked(updateCheckerLib.scanLibraryUpdates).mock.calls[0][0]?.signal;
    expect(signal?.aborted).toBe(false);
    rerender(false);
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ totalScanned: 0, updatesDetected: 0, errors: [], skippedCooldown: 0 });
      await pending.promise;
    });
  });

  it("honors the persisted startup opt-out during React hydration", async () => {
    function AppStartScan() {
      useUpdateChecker({ checkOnMount: true });
      return null;
    }

    const app = createElement(AppStartScan);
    const container = document.createElement("div");
    container.innerHTML = renderToString(app);
    const { name, version } = useSettingsStore.persist.getOptions();
    localStorage.setItem(name!, JSON.stringify({ state: { checkOnAppStart: false }, version }));
    await useSettingsStore.persist.rehydrate();
    render(app, { container, hydrate: true });

    expect(updateCheckerLib.scanLibraryUpdates).not.toHaveBeenCalled();
  });

  it("manual scan tetap berjalan saat app-start disabled", async () => {
    useSettingsStore.setState({ checkOnAppStart: false });
    const { result } = renderHook(() => useUpdateChecker({ checkOnMount: true }));
    
    expect(updateCheckerLib.scanLibraryUpdates).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.triggerScan();
    });

    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledTimes(1);
  });

  it("custom interval diteruskan ke checker dalam milliseconds", async () => {
    useSettingsStore.setState({ minimumCheckIntervalMinutes: 180 });
    const { result } = renderHook(() => useUpdateChecker());

    await act(async () => {
      await result.current.triggerScan();
    });

    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledWith(
      expect.objectContaining({ cooldownMs: 180 * 60 * 1000 })
    );
  });

  it("invalid interval fallback ke 360 menit (6 jam)", async () => {
    useSettingsStore.setState({ minimumCheckIntervalMinutes: -5 });
    const { result } = renderHook(() => useUpdateChecker());

    await act(async () => {
      await result.current.triggerScan();
    });

    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledWith(
      expect.objectContaining({ cooldownMs: 360 * 60 * 1000 })
    );
  });

  it("forceRefresh diteruskan untuk bypass cooldown", async () => {
    const { result } = renderHook(() => useUpdateChecker());

    await act(async () => {
      await result.current.triggerScan({ forceRefresh: true });
    });

    expect(updateCheckerLib.scanLibraryUpdates).toHaveBeenCalledWith(
      expect.objectContaining({ forceRefresh: true })
    );
  });
});
