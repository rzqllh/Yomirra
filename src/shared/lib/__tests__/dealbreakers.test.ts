import { afterEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@/shared/store/settings-store";
import { matchesDealbreaker, normalizeBlacklist } from "../dealbreakers";

describe("device-local discovery exclusions", () => {
  afterEach(() => useSettingsStore.getState().setDealbreakerBlacklist(normalizeBlacklist()));

  it("matches exact genres, enriched tags, radar fields and status across separators and casing", () => {
    const { tags } = normalizeBlacklist({ tags: [" Harem ", "ＮＴＲ", "permanent_hiatus", "slow burn", "harem", ""] });
    expect(tags).toEqual(["harem", "ntr", "permanent hiatus", "slow burn"]);
    expect(matchesDealbreaker({ genres: ["HAREM"] }, tags)).toBe(true);
    expect(matchesDealbreaker({ vibeTags: ["ntr"] }, tags)).toBe(true);
    expect(matchesDealbreaker({ status: "Permanent Hiatus" }, tags)).toBe(true);
    const radar = { tone: ["light"], mcArchetype: "underdog", pacing: "slow-burn" as const, flags: ["permanent-hiatus"] };
    for (const tag of ["light", "underdog", "slow burn", "permanent hiatus"]) {
      expect(matchesDealbreaker({ readerRadar: radar }, [tag])).toBe(true);
    }
    expect(matchesDealbreaker({ genres: ["Non-harem"], status: "HIATUS" }, tags)).toBe(false);
    expect(matchesDealbreaker(undefined, tags)).toBe(false);
    expect(matchesDealbreaker({}, tags)).toBe(false);
    expect(matchesDealbreaker({ genres: ["NTR"] }, [])).toBe(false);
  });

  it("restores the setting from the existing store and tolerates missing or corrupt preferences", async () => {
    const store = useSettingsStore;
    store.getState().setDealbreakerBlacklist({ tags: ["Amnesia", "amnesia"], mode: "blur" });
    const saved = localStorage.getItem("yomirra-settings")!;
    store.getState().setDealbreakerBlacklist(normalizeBlacklist());
    localStorage.setItem("yomirra-settings", saved);
    await store.persist.rehydrate();
    expect(store.getState().dealbreakerBlacklist).toEqual({ tags: ["amnesia"], mode: "blur" });
    for (const value of [undefined, { tags: "broken" }, { tags: [1, null, {}, "  "], mode: "invalid" }]) {
      localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { dealbreakerBlacklist: value } }));
      await store.persist.rehydrate();
      expect(store.getState().dealbreakerBlacklist).toEqual({ tags: [], mode: "hide" });
    }
  });
});
