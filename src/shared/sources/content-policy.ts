import type { MangaItem, SourceMetadata, SourceReadOptions } from "./source-types";
import { hasSensitiveGenre } from "./content-genre-policy";

export const CONTENT_PREFERENCE_COOKIE = "yomirra-hide-nsfw";
export const LANGUAGE_PREFERENCE_COOKIE = "yomirra-source-languages";
export const DATA_SAVER_COOKIE = "yomirra-data-saver";

/** Missing/invalid preferences always keep restricted content hidden. */
export function shouldHideNsfw(value?: string | null): boolean {
  return value !== "false";
}

export type ContentClassification = "SAFE" | "NSFW" | "UNKNOWN";

/**
 * A missing provider rating is not evidence that a title is safe.
 * Keep suggestive content restricted in safe mode (existing behavior).
 */
export function classifyContent(item: Pick<MangaItem, "contentRating" | "isNsfw" | "genres">): ContentClassification {
  if (hasSensitiveGenre(item.genres) || item.isNsfw === true || item.contentRating === "suggestive" ||
      item.contentRating === "erotica" || item.contentRating === "pornographic") return "NSFW";
  if (item.contentRating === "safe") return "SAFE";
  return "UNKNOWN";
}

export function isContentVisible(
  item: Pick<MangaItem, "contentRating" | "isNsfw" | "genres">,
  hideNsfw = true,
  sourceId?: string,
): boolean {
  if (!hideNsfw) return true;
  const classification = classifyContent(item);
  if (sourceId === "kiryuu") return classification === "SAFE";
  if (classification === "UNKNOWN" && (sourceId === "komikindo" || sourceId === "komiknesia")) {
    return item.genres?.some((genre) => genre.trim().length > 0) ?? false;
  }
  return classification !== "NSFW";
}

export function isSourceContentVisible(source: Pick<SourceMetadata, "isNsfw">, hideNsfw = true): boolean {
  return !hideNsfw || source.isNsfw !== true;
}

export function sourceReadScope(options: SourceReadOptions = {}): string {
  return JSON.stringify({
    safety: options.hideNsfw !== false ? "safe-v3" : "opt-in-v2",
    languages: options.preferredLanguages ?? ["id", "en"],
    dataSaver: options.dataSaver === true,
  });
}

/** Shared Redis content namespace used by the server and disposable browser fixtures. */
export function sourceContentCacheScope(options: SourceReadOptions = {}): string {
  return `content-v3:${options.allowRestrictedSources === true ? "owner" : "public"}:${sourceReadScope(options)}`;
}
