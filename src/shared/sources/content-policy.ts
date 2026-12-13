import type { MangaItem, SourceMetadata, SourceReadOptions } from "./source-types";
import { classifySensitiveGenreTag, hasSensitiveGenre, normalizeProviderTagKey } from "./content-genre-policy";

export const CONTENT_PREFERENCE_COOKIE = "yomirra-hide-nsfw";
/** Presentation preference only, never an authorization token. */
export const NON_EXPLICIT_PREFERENCE_COOKIE = "yomirra-show-nonexplicit";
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

/** Explicit and ambiguous evidence always wins over the ordinary preference. */
export function isNonExplicitSuggestive(item: Pick<MangaItem, "contentRating" | "isNsfw" | "genres">): boolean {
  if (item.contentRating === "erotica" || item.contentRating === "pornographic") return false;
  const tags = (Array.isArray(item.genres) ? item.genres : []).filter(tag => typeof tag === "string" && classifySensitiveGenreTag(tag) !== null);
  if (tags.some(tag => !["ecchi", "mature"].includes(normalizeProviderTagKey(tag)))) return false;
  if (item.isNsfw === true && item.contentRating !== "suggestive") return false;
  return item.contentRating === "suggestive" || tags.length > 0;
}
export function isPreferenceContentVisible(
  item: Pick<MangaItem, "contentRating" | "isNsfw" | "genres">,
  options: Pick<SourceReadOptions, "hideNsfw" | "showNonExplicit"> = {},
  sourceId?: string,
): boolean {
  const hidden = options.hideNsfw !== false;
  return isContentVisible(item, hidden, sourceId) ||
    (hidden && options.showNonExplicit === true && isNonExplicitSuggestive(item));
}

export function isSourceContentVisible(source: Pick<SourceMetadata, "isNsfw">, hideNsfw = true): boolean {
  return !hideNsfw || source.isNsfw !== true;
}

export function sourceReadScope(options: SourceReadOptions = {}): string {
  return JSON.stringify({
    safety: options.hideNsfw === false ? "opt-in-v2" : options.showNonExplicit === true ? "non-explicit-v1" : "safe-v3",
    languages: options.preferredLanguages ?? ["id", "en"],
    dataSaver: options.dataSaver === true,
  });
}

/** Shared Redis content namespace used by the server and disposable browser fixtures. */
export function sourceContentCacheScope(options: SourceReadOptions = {}): string {
  return `content-v3:${options.allowRestrictedSources === true ? "owner" : "public"}:${sourceReadScope(options)}`;
}
