import { chapterBindingKey, type ReviewedChapterGroup } from "./canonical-chapters";

type ChapterRef = ReviewedChapterGroup["bindings"][number];
const key = "yomirra:chapter-fallback-consent";
const maxAge = 30 * 60 * 1000;

export function clearChapterFallbackConsent() {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {}
}

export function withChapterFallbackConsent(href: string, workId: string, binding: ChapterRef): string {
  if (typeof window === "undefined") return href;
  try {
    const launch = window.crypto.randomUUID();
    const url = new URL(href, window.location.origin);
    url.searchParams.set("fallbackLaunch", launch);
    window.sessionStorage.setItem(key, JSON.stringify({ launch, workId, binding: chapterBindingKey(binding), at: Date.now() }));
    return url.pathname + url.search + url.hash;
  } catch {
    return href;
  }
}

export function consumeChapterFallbackConsent(workId: string, binding: ChapterRef): boolean {
  if (typeof window === "undefined") return false;
  try {
    const launch = new URLSearchParams(window.location.search).get("fallbackLaunch");
    if (!launch) return false;
    const consent = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    if (consent?.launch !== launch || consent.workId !== workId || consent.binding !== chapterBindingKey(binding)) return false;
    window.sessionStorage.removeItem(key);
    return Number.isFinite(consent.at) && Date.now() >= consent.at && Date.now() - consent.at <= maxAge;
  } catch {
    return false;
  }
}
