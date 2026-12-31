import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  beginNavigationIntent,
  commitNavigationParent,
  endNavigationIntent,
  getNavigationParentHref,
  getNavigationPathname,
  isNavigationIntentComplete,
  NAVIGATION_INTENT_EVENT,
  recordLibraryHistoryTraversal,
  restoreLibraryEntryScroll,
  rememberHomeReadingScroll,
  restoreHomeReadingScroll,
  cancelHomeReadingScroll,
} from "../navigation-intent";

describe("navigation intent", () => {
  beforeEach(() => {
    endNavigationIntent();
  });

  it("dispatches one intent and suppresses duplicate navigation to the same href", () => {
    const listener = vi.fn();
    window.addEventListener(NAVIGATION_INTENT_EVENT, listener);

    expect(beginNavigationIntent("/library")).toBe(true);
    expect(beginNavigationIntent("/library")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    const event = listener.mock.calls[0][0] as CustomEvent<{ href: string }>;
    expect(event.detail.href).toBe("/library");

    window.removeEventListener(NAVIGATION_INTENT_EVENT, listener);
  });

  it("allows the same href again after the intent is completed", () => {
    expect(beginNavigationIntent("/bookmark")).toBe(true);
    endNavigationIntent();
    expect(beginNavigationIntent("/bookmark")).toBe(true);
  });

  it("extracts the pathname without query or hash", () => {
    expect(getNavigationPathname("/search?q=solo#results")).toBe("/search");
    expect(getNavigationPathname("/")).toBe("/");
  });

  it("cleans pending navigation only after the target pathname is reached", () => {
    expect(isNavigationIntentComplete("/library?source=a", "/search")).toBe(false);
    expect(isNavigationIntentComplete("/library?source=a", "/library")).toBe(true);
    expect(isNavigationIntentComplete(null, "/library")).toBe(false);
  });

  it("retains each parent after returning through nested history entries", () => {
    const startHref = window.location.href;
    const startState = window.history.state;
    const shelf = "/bookmark?tab=collection";
    const saved = "/catalog/saved/saved-title";
    const detail = "/manga/source/title";
    try {
      window.history.replaceState(null, "", shelf);
      beginNavigationIntent(saved);
      window.history.replaceState({ appRouter: true }, "", saved);
      commitNavigationParent();
      const savedState = window.history.state;
      expect(savedState.appRouter).toBe(true);

      beginNavigationIntent(detail);
      window.history.replaceState(null, "", detail);
      commitNavigationParent();
      expect(getNavigationParentHref()).toBe(saved);

      window.history.replaceState(savedState, "", saved);
      expect(getNavigationParentHref()).toBe(shelf);
    } finally {
      window.history.replaceState(startState, "", startHref);
    }
  });

  it("restores Jelajah's stored scroll only on the matching history entry", () => {
    const startHref = window.location.href;
    const startState = window.history.state;
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const position = vi.spyOn(window, "scrollY", "get").mockReturnValue(1800);
    const extent = vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(1000);
    try {
      window.history.replaceState({ routerEntry: true }, "", "/library?source=mangadex");
      beginNavigationIntent("/manga/mangadex/one");
      const entry = window.history.state;
      position.mockReturnValue(500);

      window.history.replaceState(entry, "", "/library?source=other");
      restoreLibraryEntryScroll();
      expect(scroll).not.toHaveBeenCalled();

      window.history.replaceState(entry, "", "/library?source=mangadex");
      restoreLibraryEntryScroll();
      expect(scroll).not.toHaveBeenCalled();

      recordLibraryHistoryTraversal(new PopStateEvent("popstate", { state: entry }));
      expect(restoreLibraryEntryScroll()).toBe(false);
      expect(scroll).not.toHaveBeenCalled();
      extent.mockReturnValue(4000);
      restoreLibraryEntryScroll();
      restoreLibraryEntryScroll();
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 1800, behavior: "instant" });
      expect(window.history.state).toMatchObject({ routerEntry: true, yomirraLibraryScroll: null });
    } finally {
      scroll.mockRestore();
      position.mockRestore();
      extent.mockRestore();
      window.history.replaceState(startState, "", startHref);
    }
  });
  it("restores the Home reading shelf only after traversing its own history entry", () => {
    const startHref = window.location.href;
    const startState = window.history.state;
    const rail = document.createElement("div");
    rail.setAttribute("data-home-reading-rail", "");
    const link = document.createElement("a");
    rail.append(link);
    document.body.append(rail);
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const position = vi.spyOn(window, "scrollY", "get").mockReturnValue(240);
    const extent = vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2000);
    Object.defineProperties(rail, { scrollWidth: { value: 1600 }, clientWidth: { value: 350 } });
    try {
      window.history.replaceState({ appRouter: true }, "", "/");
      rail.scrollLeft = 640;
      rememberHomeReadingScroll(link);
      const entry = window.history.state;
      expect(entry.yomirraHomeReadingScroll).toMatchObject({ left: 640, top: 240 });
      rail.scrollLeft = 0;
      restoreHomeReadingScroll(rail);
      expect(rail.scrollLeft).toBe(0);
      recordLibraryHistoryTraversal(new PopStateEvent("popstate", { state: entry }));
      expect(restoreHomeReadingScroll(rail)).toBe(true);
      expect(rail.scrollLeft).toBe(640);
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 240, behavior: "instant" });
      restoreHomeReadingScroll(rail);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(window.history.state).toMatchObject({ appRouter: true, yomirraHomeReadingScroll: null });
      rail.scrollLeft = 0;
      recordLibraryHistoryTraversal(new PopStateEvent("popstate", { state: entry }));
      cancelHomeReadingScroll();
      restoreHomeReadingScroll(rail);
      expect(rail.scrollLeft).toBe(0);
    } finally {
      cancelHomeReadingScroll();
      rail.remove();
      scroll.mockRestore();
      position.mockRestore();
      extent.mockRestore();
      window.history.replaceState(startState, "", startHref);
    }
  });

});
