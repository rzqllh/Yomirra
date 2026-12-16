import { afterEach, describe, expect, it, vi } from "vitest";
import { appearanceBoot, pigments, surfaces } from "@/shared/config/appearance";
import { useSettingsStore } from "../settings-store";

const root = document.documentElement;
function boot(dark = false) {
  root.classList.remove("light", "dark");
  vi.stubGlobal("matchMedia", () => ({ matches: dark }));
  new Function(appearanceBoot)();
}

afterEach(() => {
  vi.unstubAllGlobals();
  root.removeAttribute("style");
  root.removeAttribute("class");
  delete root.dataset.surface;
  delete root.dataset.accent;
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

  it("persists the pigment and thumb side together", () => {
    useSettingsStore.getState().setAccentPalette("kitsune-gold");
    useSettingsStore.getState().setSearchDockPosition("left");
    expect(JSON.parse(localStorage.getItem("yomirra-settings")!).state).toMatchObject({
      accentPalette: "kitsune-gold", searchDockPosition: "left",
    });
  });
});
