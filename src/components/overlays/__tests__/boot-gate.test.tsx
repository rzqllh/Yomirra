import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BootGate, shouldOpenOnboardingOnBoot } from "../boot-gate";
import { useOnboardingStore } from "@/shared/store/onboarding-store";

let mockPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({ loading: false, readingScopeInvalidated: false }),
}));

vi.mock("../splash-screen", () => ({
  SplashScreen: ({ onComplete }: { onComplete: () => void }) => (
    <button type="button" onClick={onComplete}>Finish splash</button>
  ),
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

describe("BootGate deep-link onboarding", () => {
  beforeEach(() => {
    mockPathname = "/";
    useOnboardingStore.setState({ hasCompletedOnboarding: false });
  });

  it("opens onboarding on '/' during first visit", () => {
    mockPathname = "/";
    render(<BootGate><div>App content</div></BootGate>);
    fireEvent.click(screen.getByRole("button", { name: "Finish splash" }));
    expect(screen.getByRole("dialog", { name: "Onboarding" })).toBeTruthy();
  });

  it.each([
    "/settings",
    "/search",
    "/manga/komiku-ii/solo",
    "/read/komiku-ii/solo/ch-1",
    "/bookmark",
    "/library",
  ])("bypasses onboarding on deep link %s", (path) => {
    mockPathname = path;
    render(<BootGate><div>App content</div></BootGate>);
    fireEvent.click(screen.getByRole("button", { name: "Finish splash" }));
    expect(screen.queryByRole("dialog", { name: "Onboarding" })).toBeNull();
    expect(screen.getByText("App content")).toBeTruthy();
  });

  it("skips onboarding on '/' once completed", () => {
    mockPathname = "/";
    useOnboardingStore.setState({ hasCompletedOnboarding: true });
    render(<BootGate><div>App content</div></BootGate>);
    fireEvent.click(screen.getByRole("button", { name: "Finish splash" }));
    expect(screen.queryByRole("dialog", { name: "Onboarding" })).toBeNull();
    expect(screen.getByText("App content")).toBeTruthy();
  });
});
