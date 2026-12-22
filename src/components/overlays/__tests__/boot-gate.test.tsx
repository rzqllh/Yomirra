import React from "react";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BootGate, shouldOpenOnboardingOnBoot } from "../boot-gate";
import { useOnboardingStore } from "@/shared/store/onboarding-store";
import { useBootStore } from "@/shared/store/boot-store";
import { LOCAL_DATA_OWNER_KEY, READING_SCOPE_TRANSITION_KEY } from "@/shared/lib/local-data-owner";

let mockPathname = "/";
const auth = { loading: false, readingScopeInvalidated: false };

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => auth,
}));

vi.mock("@/shared/lib/canonical-migration", () => ({
  runCanonicalMigration: vi.fn(),
}));

vi.mock("../onboarding-overlay", () => ({
  OnboardingOverlay: ({ onComplete }: { onComplete: () => void }) => (
    <div role="dialog" aria-label="Onboarding">
      <button type="button" onClick={onComplete}>Done</button>
    </div>
  ),
}));

describe("shouldOpenOnboardingOnBoot", () => {
  it("opens only on '/' when onboarding is incomplete", () => {
    expect(shouldOpenOnboardingOnBoot("/", false)).toBe(true);
    expect(shouldOpenOnboardingOnBoot("/", true)).toBe(false);
    for (const deepLink of [
      "/settings",
      "/settings#tema-dihindari",
      "/search",
      "/manga/komiku-ii/solo",
      "/read/komiku-ii/solo/ch-1",
      "/bookmark",
      "/library",
    ]) {
      expect(shouldOpenOnboardingOnBoot(deepLink, false)).toBe(false);
    }
  });
});

async function finishSplash() {
  await act(async () => {});
  const splash = screen.getByTestId("splash-screen");
  expect(splash.dataset.phase).toBe("leaving");
  // jsdom exposes WebkitAnimation but no AnimationEvent, so React uses the prefixed event.
  fireEvent(splash, new Event("AnimationEvent" in window ? "animationend" : "webkitAnimationEnd", { bubbles: true }));
  expect(screen.queryByTestId("splash-screen")).toBeNull();
}

describe("BootGate", () => {
  beforeEach(() => {
    mockPathname = "/";
    useOnboardingStore.setState({ hasCompletedOnboarding: false, _hasHydrated: true });
    useBootStore.setState({ homeSettled: false });
    auth.loading = auth.readingScopeInvalidated = false;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.removeItem(LOCAL_DATA_OWNER_KEY);
    localStorage.removeItem(READING_SCOPE_TRANSITION_KEY);
  });

  it("keeps Home inert and starts onboarding only after the feed and exit finish", async () => {
    render(<BootGate><div>App content</div></BootGate>);
    expect(screen.getByText("App content").closest("[inert]")).toBeTruthy();
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
    await act(async () => { useBootStore.getState().markHomeSettled(); });
    expect(screen.queryByRole("dialog")).toBeNull();
    await finishSplash();
    expect(screen.getByRole("dialog", { name: "Onboarding" })).toBeTruthy();
  });

  it.each([
    "/settings",
    "/search",
    "/manga/komiku-ii/solo",
    "/read/komiku-ii/solo/ch-1",
    "/bookmark",
    "/library",
  ])("bypasses onboarding on deep link %s without waiting for Home", async (path) => {
    mockPathname = path;
    const { rerender } = render(<BootGate><div>App content</div></BootGate>);
    await finishSplash();
    mockPathname = "/";
    rerender(<BootGate><div>App content</div></BootGate>);
    expect(screen.queryByTestId("splash-screen")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Onboarding" })).toBeNull();
    expect(screen.getByText("App content")).toBeTruthy();
  });

  it("allows a returning guest through on a settled feed error while auth loads", async () => {
    auth.loading = true;
    useOnboardingStore.setState({ hasCompletedOnboarding: true });
    render(<BootGate><div>Sumber bacaan belum bisa dimuat</div></BootGate>);
    act(() => useBootStore.getState().markHomeSettled());
    await finishSplash();
    expect(screen.queryByRole("dialog", { name: "Onboarding" })).toBeNull();
    expect(screen.getByText("Sumber bacaan belum bisa dimuat").closest("[inert]")).toBeNull();
  });

  it.each([LOCAL_DATA_OWNER_KEY, READING_SCOPE_TRANSITION_KEY, "unreadable"])(
    "keeps a single splash past 10s without mounting private content for %s", async key => {
      vi.useFakeTimers();
      auth.loading = key !== "unreadable";
      useOnboardingStore.setState({ hasCompletedOnboarding: true });
      if (key === "unreadable") {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
      } else localStorage.setItem(key, "saved");
      const Private = vi.fn(() => <div>Private</div>);
      const { rerender } = render(<BootGate><Private /></BootGate>);
      await act(async () => vi.advanceTimersByTimeAsync(12_000));
      expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
      expect(screen.getByText("Muat ulang").getAttribute("href")).toBe("");
      expect(screen.queryByText("Menyiapkan aplikasi")).toBeNull();
      expect(Private).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      auth.loading = false;
      rerender(<BootGate><Private /></BootGate>);
      await finishSplash();
      expect(screen.getByText("Private")).toBeTruthy();
    },
  );

  it("does not time out onboarding hydration or first-visit auth", async () => {
    vi.useFakeTimers();
    auth.loading = true;
    useOnboardingStore.setState({ _hasHydrated: false });
    useBootStore.getState().markHomeSettled();
    const { rerender } = render(<BootGate>Home</BootGate>);
    await act(async () => vi.advanceTimersByTimeAsync(11_000));
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
    act(() => useOnboardingStore.setState({ _hasHydrated: true }));
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
    auth.loading = false;
    rerender(<BootGate>Home</BootGate>);
    await finishSplash();
  });

  it("dismisses the splash immediately on account invalidation", () => {
    const { rerender } = render(<BootGate>Home</BootGate>);
    expect(screen.getByTestId("splash-screen")).toBeTruthy();
    auth.readingScopeInvalidated = true;
    rerender(<BootGate>Home</BootGate>);
    expect(screen.queryByTestId("splash-screen")).toBeNull();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Muat ulang halaman" })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("keeps the reload link if auth invalidates because owner storage is unreadable", async () => {
    vi.useFakeTimers();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    auth.readingScopeInvalidated = true;
    render(<BootGate>Private</BootGate>);
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByTestId("splash-screen").dataset.phase).toBe("loading");
    expect(screen.getByText("Muat ulang").getAttribute("href")).toBe("");
    expect(screen.queryByText("Private")).toBeNull();
  });

  it("keeps the mid-session owner screen separate from cold boot", async () => {
    mockPathname = "/library";
    const { rerender } = render(<BootGate>Private</BootGate>);
    await finishSplash();
    localStorage.setItem(LOCAL_DATA_OWNER_KEY, "owner");
    auth.loading = true;
    rerender(<BootGate>Private</BootGate>);
    expect(screen.queryByTestId("splash-screen")).toBeNull();
    expect(screen.getByText("Menyiapkan aplikasi")).toBeTruthy();
    expect(screen.queryByText("Private")).toBeNull();
  });

  it("bypasses boot on admin routes", () => {
    mockPathname = "/admin";
    render(<BootGate>Admin</BootGate>);
    expect(screen.getByText("Admin")).toBeTruthy();
    expect(screen.queryByTestId("splash-screen")).toBeNull();
  });
});
