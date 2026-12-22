import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { isIncognito, setIncognito } from "@/shared/store/incognito-store";
import { useReaderStore } from "@/shared/store/reader-store";
import { ReaderSettingsDrawer } from "../reader-settings-drawer";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  usePathname: vi.fn(() => "/"),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() })),
}));

describe("ReaderSettingsDrawer & Per-Title Scope (P0 Q8/Q86)", () => {
  it("controls device-wide incognito from the reader settings, not per-title preferences", () => {
    setIncognito(false);
    render(<ReaderSettingsDrawer isOpen onClose={vi.fn()} sourceId="shinigami" mangaId="demo" />);
    const toggle = screen.getByRole("switch", { name: "Mode samaran" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(isIncognito()).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(isIncognito()).toBe(false);
    setIncognito(false);
  });

  const defaultPrefs = {
    imageFit: "contained" as const,
    pageGap: "none" as const,
    background: "black" as const,
    toolbarBehavior: "auto-hide" as const,
    preloadIntensity: "balanced" as const,
    showPageProgress: true,
    readingDirection: "ltr" as const,
    readingMode: "vertical" as const,
    keepScreenAwake: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useReaderStore.setState({
      preferences: { ...defaultPrefs },
      perTitlePreferences: {},
      isDesktopPanelOpen: true,
      isOverlayVisible: true,
    });
  });

  it("omits the obsolete custom zoom setting", () => {
    render(<ReaderSettingsDrawer isOpen onClose={vi.fn()} sourceId="mangadex" mangaId="frieren" />);
    expect(screen.queryByRole("checkbox", { name: /zoom/i })).toBeNull();
  });

  it("renders drawer and does NOT recurse or crash when updating global preferences", () => {
    const onClose = vi.fn();
    render(<ReaderSettingsDrawer isOpen={true} onClose={onClose} />);

    // The accessible name matches the visible theme option.
    const systemBgBtn = screen.getByRole("button", { name: "Ikuti tema aplikasi" });
    expect(systemBgBtn).toBeDefined();

    // Trigger setting update: must NOT throw RangeError: Maximum call stack size exceeded
    expect(() => {
      fireEvent.click(systemBgBtn);
    }).not.toThrow();

    // Verify global preference was updated
    expect(useReaderStore.getState().preferences.background).toBe("system");
    expect(systemBgBtn.getAttribute("aria-pressed")).toBe("true");
    // Verify perTitlePreferences remained empty since no title context was provided
    expect(Object.keys(useReaderStore.getState().perTitlePreferences)).toHaveLength(0);
  });

  it("updates per-title preferences when scope is 'Khusus judul ini' without altering global preferences", () => {
    const onClose = vi.fn();
    render(
      <ReaderSettingsDrawer
        isOpen={true}
        onClose={onClose}
        sourceId="shinigami"
        mangaId="solo-leveling"
      />
    );

    // Verify Scope Selector is visible
    expect(screen.getByText("Berlaku untuk")).toBeDefined();
    const titleScopeBtn = screen.getByRole("button", { name: /Khusus judul ini/i });
    const globalScopeBtn = screen.getByRole("button", { name: /Semua komik/i });
    expect(titleScopeBtn).toBeDefined();
    expect(globalScopeBtn).toBeDefined();

    // Switch to 'Khusus judul ini' scope (since default is 'Semua komik' under CHP-08)
    fireEvent.click(titleScopeBtn);

    // Click on 'Penuhi Lebar' image fit
    const widthBtn = screen.getByRole("button", { name: /Penuhi lebar/i });
    fireEvent.click(widthBtn);

    const storeState = useReaderStore.getState();
    const titleKey = "shinigami::solo-leveling";

    // Title override should be stored
    expect(storeState.perTitlePreferences[titleKey]).toBeDefined();
    expect(storeState.perTitlePreferences[titleKey]?.imageFit).toBe("width");

    // Global preference should remain "contained"
    expect(storeState.preferences.imageFit).toBe("contained");
  });

  it("updates global preferences when user switches scope to 'Semua komik'", () => {
    const onClose = vi.fn();
    render(
      <ReaderSettingsDrawer
        isOpen={true}
        onClose={onClose}
        sourceId="shinigami"
        mangaId="solo-leveling"
      />
    );

    // Switch scope to 'Semua komik'
    const globalScopeBtn = screen.getByRole("button", { name: /Semua komik/i });
    fireEvent.click(globalScopeBtn);

    // Click 'Jauh' for page gap
    const comfortableGapBtn = screen.getByRole("button", { name: /Renggang/i });
    fireEvent.click(comfortableGapBtn);

    const storeState = useReaderStore.getState();

    // Global preferences should now be updated to 'comfortable'
    expect(storeState.preferences.pageGap).toBe("comfortable");
  });

  it("resets per-title preferences back to global fallback when 'Atur ulang ke default' is clicked", () => {
    // Seed initial per-title preference
    useReaderStore.setState({
      preferences: { ...defaultPrefs, background: "black" },
      perTitlePreferences: {
        "shinigami::solo-leveling": { background: "mist" },
      },
    });

    const onClose = vi.fn();
    render(
      <ReaderSettingsDrawer
        isOpen={true}
        onClose={onClose}
        sourceId="shinigami"
        mangaId="solo-leveling"
      />
    );

    // 'Atur ulang ke default' button should be displayed because an override exists
    const resetBtn = screen.getByRole("button", { name: /Atur ulang ke default/i });
    expect(resetBtn).toBeDefined();

    fireEvent.click(resetBtn);

    const storeState = useReaderStore.getState();
    expect(storeState.perTitlePreferences["shinigami::solo-leveling"]).toBeUndefined();

    // Effective preferences via getTitlePreferences now returns global background
    const effective = storeState.getTitlePreferences("shinigami", "solo-leveling");
    expect(effective.background).toBe("black");
  });

  it("does not mutate preferences merely by switching scopes", () => {
    const onClose = vi.fn();
    render(
      <ReaderSettingsDrawer
        isOpen={true}
        onClose={onClose}
        sourceId="mangadex"
        mangaId="frieren"
      />
    );

    const initialGlobal = { ...useReaderStore.getState().preferences };
    const globalScopeBtn = screen.getByRole("button", { name: /Semua komik/i });
    const titleScopeBtn = screen.getByRole("button", { name: /Khusus judul ini/i });

    // Toggle scope back and forth
    fireEvent.click(globalScopeBtn);
    fireEvent.click(titleScopeBtn);

    // Preferences should remain unchanged
    expect(useReaderStore.getState().preferences).toEqual(initialGlobal);
    expect(useReaderStore.getState().perTitlePreferences["mangadex::frieren"]).toBeUndefined();
  });
  it("shows the values of the selected scope instead of another title override", () => {
    useReaderStore.setState({
      preferences: { ...defaultPrefs, background: "black" },
      perTitlePreferences: {
        "shinigami::solo-leveling": { background: "mist" },
      },
    });

    render(<ReaderSettingsDrawer isOpen onClose={vi.fn()} sourceId="shinigami" mangaId="solo-leveling" />);

    const dark = screen.getByRole("button", { name: "Hitam OLED" });
    const light = screen.getByRole("button", { name: "Terang (Mist)" });
    expect(light.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: /Semua komik/i }));
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(light.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: /Khusus judul ini/i }));
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(useReaderStore.getState().preferences.background).toBe("black");
  });

  it("omits aria-modal and avoids trapping Tab when docked as desktop side panel", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("768px"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    try {
      render(<ReaderSettingsDrawer isOpen={false} onClose={vi.fn()} />);
      const panel = screen.getByRole("dialog", { name: /Pengaturan pembaca/i });
      expect(panel.getAttribute("aria-modal")).toBeNull();

      const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      window.dispatchEvent(tabEvent);
      expect(tabEvent.defaultPrevented).toBe(false);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

});
