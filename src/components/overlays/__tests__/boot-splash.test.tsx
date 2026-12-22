import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isQuerySettled } from "@/shared/store/boot-store";
import { BootSplash } from "../boot-splash";

describe("isQuerySettled", () => {
  it.each([
    ["success", "fetching", true],
    ["error", "idle", true],
    ["pending", "paused", true],
    ["pending", "idle", true],
    ["pending", "fetching", false],
  ] as const)("%s / %s", (status, fetchStatus, settled) => {
    expect(isQuerySettled({ status, fetchStatus })).toBe(settled);
  });
});

describe("BootSplash", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("waits for every panel, tolerates cancellation, and ignores child animation events", async () => {
    const done = vi.fn();
    const splash = (ready: boolean) => <StrictMode>
      <BootSplash appHydrated dataReady={ready} onGone={done} />
    </StrictMode>;
    const { rerender } = render(splash(false));
    const root = screen.getByTestId("splash-screen");
    const panels = root.querySelectorAll("svg > g");
    expect(panels).toHaveLength(3);
    const entrances = Array.from(panels, panel => {
      const animation = Promise.withResolvers<void>();
      Object.defineProperty(panel, "getAnimations", { value: () => [{ finished: animation.promise }] });
      return animation;
    });
    rerender(splash(true));
    await act(async () => { entrances[0].resolve(); entrances[1].reject(new Error("cancelled")); });
    expect(root.dataset.phase).toBe("loading");
    await act(async () => { entrances[2].resolve(); });
    expect(root.dataset.phase).toBe("leaving");
    const animationEnd = "AnimationEvent" in window ? "animationend" : "webkitAnimationEnd";
    fireEvent(panels[0], new Event(animationEnd, { bubbles: true }));
    expect(done).not.toHaveBeenCalled();
    fireEvent(root, new Event(animationEnd, { bubbles: true }));
    expect(screen.queryByTestId("splash-screen")).toBeNull();
    act(() => vi.advanceTimersByTime(12_000));
    expect(done).toHaveBeenCalledOnce();
  });

  it("restores overflow, cancels timers and ignores a late entrance after unmount", async () => {
    document.body.style.overflow = "visible";
    const done = vi.fn();
    const { unmount, rerender } = render(<BootSplash appHydrated dataReady={false} onGone={done} />);
    const entrance = Promise.withResolvers<void>();
    Object.defineProperty(document.querySelector("svg > g"), "getAnimations", {
      value: () => [{ finished: entrance.promise }],
    });
    rerender(<BootSplash appHydrated dataReady onGone={done} />);
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("visible");
    document.body.style.overflow = "";
    await act(async () => { entrance.resolve(); vi.advanceTimersByTime(12_000); });
    expect(done).not.toHaveBeenCalled();
  });

  it("recovers from a missing exit event after 600 ms", async () => {
    const done = vi.fn();
    render(<BootSplash appHydrated dataReady onGone={done} />);
    await act(async () => {});
    act(() => vi.advanceTimersByTime(599));
    expect(done).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(done).toHaveBeenCalledOnce();
  });

  it.each([false, true])("bounds a stalled feed or entrance and offers native reload (dataReady=%s)", async dataReady => {
    const done = vi.fn();
    const { rerender } = render(<BootSplash appHydrated dataReady={false} onGone={done} />);
    Object.defineProperty(document.querySelector("svg > g"), "getAnimations", {
      value: () => [{ finished: new Promise(() => {}) }],
    });
    rerender(<BootSplash appHydrated dataReady={dataReady} onGone={done} />);
    expect(screen.getByRole("status").textContent).toBe("Menyiapkan bacaan");
    expect(screen.getByText("Muat ulang").getAttribute("href")).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("leaving");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(done).toHaveBeenCalledOnce();
  });
});
