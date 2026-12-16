import { afterEach, describe, expect, it, vi } from "vitest";
import { appearanceBoot, pigments, surfaces } from "@/shared/config/appearance";
import { useSettingsStore } from "../settings-store";

const root = document.documentElement;
function boot(darkOrOpts: boolean | { dark?: boolean; reducedMotion?: boolean } = false) {
  const opts = typeof darkOrOpts === "boolean" ? { dark: darkOrOpts, reducedMotion: false } : darkOrOpts;
  root.classList.remove("light", "dark");
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") ? Boolean(opts.reducedMotion) : Boolean(opts.dark),
  }));
  new Function(appearanceBoot)();
}

afterEach(() => {
  vi.unstubAllGlobals();
  root.removeAttribute("style");
  root.removeAttribute("class");
  delete root.dataset.surface;
  delete root.dataset.accent;
  delete root.dataset.motion;
  document.querySelector('meta[name="theme-color"]')?.remove();
});

describe("appearance before hydration", () => {
  for (const theme of Object.keys(surfaces)) {
    it.each(Object.keys(pigments))(`${theme} restores %s`, async (accent) => {
      localStorage.setItem("theme", theme);
      localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { accentPalette: accent } }));
      boot();
      expect(root.dataset.surface).toBe(theme);
      expect(root.dataset.accent).toBe(accent);
      expect(root.style.colorScheme).toBe(["oled", "dark"].includes(theme) ? "dark" : "light");
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().accentPalette).toBe(accent);
    });
  }

  it("defaults to the OS, red and right with unknown preferences", async () => {
    localStorage.setItem("theme", "unknown");
    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { accentPalette: "bad", searchDockPosition: "bad" } }));
    boot(true);
    expect(root.dataset.surface).toBe("system");
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.dataset.accent).toBe("aka-shu");
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState()).toMatchObject({ accentPalette: "aka-shu", searchDockPosition: "right" });
  });

  it("keeps OLED when the settings JSON is broken", () => {
    localStorage.setItem("theme", "oled");
    localStorage.setItem("yomirra-settings", "{");
    boot();
    expect(root.dataset.surface).toBe("oled");
    expect(root.dataset.accent).toBe("aka-shu");
  });

  it("keeps the system canvas when storage is blocked before hydration", () => {
    vi.stubGlobal("localStorage", { getItem() { throw new DOMException("Blocked", "SecurityError"); } });
    boot(true);
    expect(root.dataset.surface).toBe("system");
    expect(root.dataset.accent).toBe("aka-shu");
    expect(root.style.colorScheme).toBe("dark");
  });

  it("owns one theme-color tag before hydration and reuses it on a second boot", () => {
    root.style.setProperty("--surface-base", "#000000");
    boot();
    const meta = document.querySelector('meta[name="theme-color"]');
    expect(meta?.getAttribute("content")).toBe("#000000");
    root.style.setProperty("--surface-base", "#f7f2e7");
    boot();
    expect(document.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
    expect(meta?.getAttribute("content")).toBe("#f7f2e7");
  });

  it("persists the pigment, thumb side, and motion mode together", () => {
    useSettingsStore.getState().setAccentPalette("kitsune-gold");
    useSettingsStore.getState().setSearchDockPosition("left");
    useSettingsStore.getState().setMotionMode("calm");
    expect(JSON.parse(localStorage.getItem("yomirra-settings")!).state).toMatchObject({
      accentPalette: "kitsune-gold", searchDockPosition: "left", motionMode: "calm",
    });
  });

  it("sets data-motion to calm when saved calm or OS prefers-reduced-motion matches", () => {
    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { motionMode: "calm" } }));
    boot({ dark: false, reducedMotion: false });
    expect(root.dataset.motion).toBe("calm");

    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { motionMode: "active" } }));
    boot({ dark: true, reducedMotion: true });
    expect(root.dataset.motion).toBe("calm");

    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { motionMode: "invalid" } }));
    boot({ dark: true, reducedMotion: false });
    expect(root.dataset.motion).toBe("active");
  });
});
