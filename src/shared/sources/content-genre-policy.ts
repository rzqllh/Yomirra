/** Shared genre evidence; keep provider normalization and visibility in agreement. */
export function normalizeProviderTagKey(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

const PORNOGRAPHIC_NSFW_TAG_KEYS = new Set<string>([
  "hentai",
  "pornographic",
  "porno",
  "porn",
  "hardcore",
  "r-18",
  "r18",
  "18-plus",
  "21-plus",
  "incest",
  "loli",
  "lolicon",
  "shota",
  "shotacon",
  "doujinshi-18",
  "yaoi-18",
  "yuri-18",
]);

const EROTICA_NSFW_TAG_KEYS = new Set<string>([
  "erotica",
  "erotic",
  "smut",
  "adult",
  "dewasa",
  "nsfw",
  "explicit",
  "sexually-explicit",
  "sexual-violence",
  "nc-17",
  "nc17",
]);

const SUGGESTIVE_NSFW_TAG_KEYS = new Set<string>([
  "ecchi",
  "mature",
  "borderline-h",
]);

export const SHARED_NSFW_TAG_KEYS: readonly string[] = [
  ...PORNOGRAPHIC_NSFW_TAG_KEYS,
  ...EROTICA_NSFW_TAG_KEYS,
  ...SUGGESTIVE_NSFW_TAG_KEYS,
];

const EXPLICIT_AGE_PLUS_TAG_RE = /\b(?:18|21)\s*\+/i;

export type SensitiveGenreRating = "suggestive" | "erotica" | "pornographic";

export function classifySensitiveGenreTag(rawTag: string): SensitiveGenreRating | null {
  const key = normalizeProviderTagKey(rawTag);
  if (PORNOGRAPHIC_NSFW_TAG_KEYS.has(key) || EXPLICIT_AGE_PLUS_TAG_RE.test(rawTag.normalize("NFKC"))) return "pornographic";
  if (EROTICA_NSFW_TAG_KEYS.has(key)) return "erotica";
  if (SUGGESTIVE_NSFW_TAG_KEYS.has(key)) return "suggestive";
  return null;
}

export function hasSensitiveGenre(genres?: readonly string[] | null): boolean {
  return Array.isArray(genres) && genres.some(tag => typeof tag === "string" && classifySensitiveGenreTag(tag) !== null);
}
