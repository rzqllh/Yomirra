export const NAVIGATION_INTENT_EVENT = "yomirra:navigation-intent";

export interface NavigationIntentDetail {
  href: string;
}

let pendingHref: string | null = null;
interface NavigationParent {
  from: string;
  to: string;
}

let pendingParent: NavigationParent | undefined;
let pendingLibraryScroll: { href: string; top: number } | undefined;
type HomeReadingScroll = { href: string; top: number; left: number };
let pendingHomeReadingScroll: HomeReadingScroll | undefined;

// Store only on the originating history entry and only for a shelf-card detail tap.
export function rememberHomeReadingScroll(link: HTMLElement) {
  if (typeof window === "undefined" || window.location.pathname !== "/") return;
  const shelf = link.closest<HTMLElement>("[data-home-reading-rail]");
  if (!shelf) return;
  window.history.replaceState({
    ...window.history.state,
    yomirraHomeReadingScroll: { href: window.location.href, top: window.scrollY, left: shelf.scrollLeft },
  }, "");
}

export function restoreHomeReadingScroll(rail: HTMLElement): boolean {
  if (typeof window === "undefined" || pendingHomeReadingScroll?.href !== window.location.href) return true;
  const saved = pendingHomeReadingScroll;
  const maxTop = (document.scrollingElement ?? document.documentElement).scrollHeight - window.innerHeight;
  const maxLeft = rail.scrollWidth - rail.clientWidth;
  if (maxTop < saved.top - 1 || maxLeft < saved.left - 1) return false;
  pendingHomeReadingScroll = undefined;
  rail.scrollLeft = saved.left;
  window.scrollTo({ top: saved.top, behavior: "instant" });
  return true;
}

export function cancelHomeReadingScroll() {
  pendingHomeReadingScroll = undefined;
}

export function beginNavigationIntent(href: string, mode: "push" | "replace" = "push"): boolean {
  if (typeof window === "undefined" || !href) return true;
  if (pendingHref === href) return false;

  if (mode === "replace") {
    const parent = getNavigationParentHref();
    const target = new URL(href, window.location.href);
    pendingParent = parent && target.origin === window.location.origin
      ? { from: new URL(parent, window.location.href).href, to: target.href }
      : undefined;
  } else {
    rememberNavigationParent(href);
  }
  pendingHref = href;
  window.dispatchEvent(
    new CustomEvent<NavigationIntentDetail>(NAVIGATION_INTENT_EVENT, {
      detail: { href },
    })
  );
  return true;
}

export function rememberNavigationParent(href: string) {
  if (typeof window === "undefined") return;
  const target = new URL(href, window.location.href);
  if (target.origin === window.location.origin && target.href !== window.location.href) {
    pendingParent = { from: window.location.href, to: target.href };
    if (window.location.pathname === "/library" &&
        (target.pathname.startsWith("/manga/") || target.pathname.startsWith("/catalog/"))) {
      window.history.replaceState({ ...window.history.state, yomirraLibraryScroll: {
        href: window.location.href, top: window.scrollY,
      } }, "");
    }
  }
}

export function recordLibraryHistoryTraversal(event: PopStateEvent) {
  if (typeof window === "undefined") return;
  const home = event.state?.yomirraHomeReadingScroll;
  pendingHomeReadingScroll = home?.href === window.location.href && Number.isFinite(home.top) && Number.isFinite(home.left)
    ? home : undefined;
  if (pendingHomeReadingScroll) {
    window.history.replaceState({ ...window.history.state, yomirraHomeReadingScroll: null }, "");
  }
  const saved = event.state?.yomirraLibraryScroll;
  pendingLibraryScroll = saved?.href === window.location.href && Number.isFinite(saved.top)
    ? saved : undefined;
  if (pendingLibraryScroll) {
    window.history.replaceState({ ...window.history.state, yomirraLibraryScroll: null }, "");
  }
}

export function cancelLibraryEntryScroll() {
  pendingLibraryScroll = undefined;
  cancelHomeReadingScroll();
}

export function restoreLibraryEntryScroll(): boolean {
  if (typeof window === "undefined" || pendingLibraryScroll?.href !== window.location.href) return true;
  const saved = pendingLibraryScroll;
  const maxScroll = (document.scrollingElement ?? document.documentElement).scrollHeight - window.innerHeight;
  if (maxScroll < saved.top - 1) return false;

  cancelLibraryEntryScroll();
  if (window.scrollY !== saved.top) window.scrollTo({ top: saved.top, behavior: "instant" });
  return true;
}

export function commitNavigationParent() {
  if (typeof window === "undefined" || pendingParent?.to !== window.location.href) return;

  const parent = pendingParent;
  pendingParent = undefined;
  if (!("navigation" in window)) {
    // Keep the parent on its history entry so nested Back works without the Navigation API.
    window.history.replaceState({ ...window.history.state, yomirraNavigationParent: parent }, "");
  }
}

export function getNavigationParentHref(): string | undefined {
  if (typeof window === "undefined") return undefined;

  const navigation = (window as Window & {
    navigation?: {
      currentEntry: { index: number } | null;
      entries(): { url: string | null }[];
    };
  }).navigation;
  const storedParent: NavigationParent | undefined = window.history.state?.yomirraNavigationParent;
  const parent = pendingParent?.to === window.location.href ? pendingParent : storedParent;
  const previous = navigation?.currentEntry
    ? navigation.entries()[navigation.currentEntry.index - 1]?.url
    : parent?.to === window.location.href ? parent.from : undefined;
  if (!previous) return undefined;
  const url = new URL(previous);
  if (url.origin === window.location.origin) return url.pathname + url.search + url.hash;
}

export function hasNavigationParent(href: string) {
  if (typeof window === "undefined") return false;
  const target = new URL(href, window.location.href);
  return target.origin === window.location.origin &&
    getNavigationParentHref() === target.pathname + target.search + target.hash;
}

export function endNavigationIntent() {
  pendingHref = null;
}

export function getNavigationPathname(href: string): string {
  const path = href.split(/[?#]/, 1)[0];
  return path || "/";
}

export function isNavigationIntentComplete(
  pendingHref: string | null,
  pathname: string | null
): boolean {
  if (!pendingHref || !pathname) return false;
  return getNavigationPathname(pendingHref) === pathname;
}
