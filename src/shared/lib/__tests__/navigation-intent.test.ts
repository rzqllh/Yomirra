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
});
