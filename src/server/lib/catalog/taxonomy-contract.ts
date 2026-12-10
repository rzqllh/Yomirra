/**
 * Documented provider taxonomy contracts and verified canonical mappings (Q4 / Q13).
 *
 * - Closed-vocabulary mapping tables are explicitly scoped per eligible reading source.
 * - Unmapped provider tags are preserved separately with `category: "raw"` and never
 *   promoted to canonical genres/themes without documented verification.
 * - Listing-only cards NEVER establish `taxonomy_known = true`. Complete taxonomy requires
 *   a verified detail payload from a closed-vocabulary provider.
 */

export type CanonicalTaxonomyCategory = "genre" | "theme" | "demographic";

export interface CanonicalTaxonomyTerm {
  id: string;
  label: string;
  category: CanonicalTaxonomyCategory;
}

export interface RawObservedTerm {
  termId: string;
  label: string;
  category: "raw";
  sourceProvenance: string;
}

export interface MappedCanonicalTerm {
  termId: string;
  canonicalId: string;
  label: string;
  category: CanonicalTaxonomyCategory;
  sourceProvenance: string;
}

export interface ProviderTaxonomyResolution {
  sourceId: string;
  taxonomyKnown: boolean;
  canonicalTerms: MappedCanonicalTerm[];
  rawTerms: RawObservedTerm[];
  unmappedRawTags: string[];
  hasAdultWarningTag: boolean;
  recommendedRating: "suggestive" | "erotica" | "pornographic" | null;
}

export type RestrictedContentRating = "suggestive" | "erotica" | "pornographic";
export type ContentRatingValue = "safe" | RestrictedContentRating | "unknown";

export interface GenreNsfwClassification {
  isNsfw: boolean;
  contentRating: RestrictedContentRating | null;
  matchedTags: string[];
}

export interface ProviderTaxonomyContractSpec {
  sourceId: string;
  vocabularyType: "closed-api-detail" | "closed-api-tags";
  requiresDetailPayload: boolean;
  minimumTermsForComplete: number;
  tagMap: Readonly<Record<string, CanonicalTaxonomyTerm>>;
  nsfwIndicatorKeys: readonly string[];
}

function normalizeProviderTagKey(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

const CANONICAL_TERMS: Readonly<Record<string, CanonicalTaxonomyTerm>> = {
  action: { id: "action", label: "Action", category: "genre" },
  adventure: { id: "adventure", label: "Adventure", category: "genre" },
  aliens: { id: "aliens", label: "Aliens", category: "theme" },
  animals: { id: "animals", label: "Animals", category: "theme" },
  "boys-love": { id: "boys-love", label: "Boys' Love", category: "genre" },
  comedy: { id: "comedy", label: "Comedy", category: "genre" },
  cooking: { id: "cooking", label: "Cooking", category: "theme" },
  "crazy-mc": { id: "crazy-mc", label: "Crazy MC", category: "theme" },
  crime: { id: "crime", label: "Crime", category: "genre" },
  crossdressing: { id: "crossdressing", label: "Crossdressing", category: "theme" },
  dark: { id: "dark", label: "Dark", category: "theme" },
  "dark-fantasy": { id: "dark-fantasy", label: "Dark Fantasy", category: "genre" },
  delinquents: { id: "delinquents", label: "Delinquents", category: "theme" },
  demons: { id: "demons", label: "Demons", category: "theme" },
  drama: { id: "drama", label: "Drama", category: "genre" },
  dungeons: { id: "dungeons", label: "Dungeons", category: "theme" },
  ecchi: { id: "ecchi", label: "Ecchi", category: "genre" },
  fantasy: { id: "fantasy", label: "Fantasy", category: "genre" },
  genderswap: { id: "genderswap", label: "Genderswap", category: "theme" },
  "genius-mc": { id: "genius-mc", label: "Genius MC", category: "theme" },
  ghosts: { id: "ghosts", label: "Ghosts", category: "theme" },
  "girls-love": { id: "girls-love", label: "Girls' Love", category: "genre" },
  gore: { id: "gore", label: "Gore", category: "theme" },
  gyaru: { id: "gyaru", label: "Gyaru", category: "theme" },
  harem: { id: "harem", label: "Harem", category: "genre" },
  historical: { id: "historical", label: "Historical", category: "genre" },
  horror: { id: "horror", label: "Horror", category: "genre" },
  isekai: { id: "isekai", label: "Isekai", category: "genre" },
  josei: { id: "josei", label: "Josei", category: "demographic" },
  mafia: { id: "mafia", label: "Mafia", category: "theme" },
  magic: { id: "magic", label: "Magic", category: "theme" },
  "magical-girls": { id: "magical-girls", label: "Magical Girls", category: "theme" },
  mahjong: { id: "mahjong", label: "Mahjong", category: "theme" },
  "martial-arts": { id: "martial-arts", label: "Martial Arts", category: "genre" },
  mecha: { id: "mecha", label: "Mecha", category: "genre" },
  medical: { id: "medical", label: "Medical", category: "genre" },
  military: { id: "military", label: "Military", category: "theme" },
  "monster-girls": { id: "monster-girls", label: "Monster Girls", category: "theme" },
  monsters: { id: "monsters", label: "Monsters", category: "theme" },
  murim: { id: "murim", label: "Murim", category: "theme" },
  music: { id: "music", label: "Music", category: "theme" },
  mystery: { id: "mystery", label: "Mystery", category: "genre" },
  necromancer: { id: "necromancer", label: "Necromancer", category: "theme" },
  ninja: { id: "ninja", label: "Ninja", category: "theme" },
  "office-workers": { id: "office-workers", label: "Office Workers", category: "theme" },
  overpowered: { id: "overpowered", label: "Overpowered", category: "theme" },
  philosophical: { id: "philosophical", label: "Philosophical", category: "genre" },
  police: { id: "police", label: "Police", category: "theme" },
  "post-apocalyptic": { id: "post-apocalyptic", label: "Post-Apocalyptic", category: "theme" },
  psychological: { id: "psychological", label: "Psychological", category: "genre" },
  regression: { id: "regression", label: "Regression", category: "theme" },
  reincarnation: { id: "reincarnation", label: "Reincarnation", category: "genre" },
  revenge: { id: "revenge", label: "Revenge", category: "theme" },
  "reverse-harem": { id: "reverse-harem", label: "Reverse Harem", category: "theme" },
  romance: { id: "romance", label: "Romance", category: "genre" },
  samurai: { id: "samurai", label: "Samurai", category: "theme" },
  school: { id: "school", label: "School", category: "genre" },
  "sci-fi": { id: "sci-fi", label: "Sci-Fi", category: "genre" },
  seinen: { id: "seinen", label: "Seinen", category: "demographic" },
  shoujo: { id: "shoujo", label: "Shoujo", category: "demographic" },
  shounen: { id: "shounen", label: "Shounen", category: "demographic" },
  "slice-of-life": { id: "slice-of-life", label: "Slice of Life", category: "genre" },
  sports: { id: "sports", label: "Sports", category: "genre" },
  "super-power": { id: "super-power", label: "Super Power", category: "theme" },
  superhero: { id: "superhero", label: "Superhero", category: "theme" },
  supernatural: { id: "supernatural", label: "Supernatural", category: "genre" },
  survival: { id: "survival", label: "Survival", category: "theme" },
  system: { id: "system", label: "System", category: "theme" },
  thriller: { id: "thriller", label: "Thriller", category: "genre" },
  "time-travel": { id: "time-travel", label: "Time Travel", category: "theme" },
  tower: { id: "tower", label: "Tower", category: "theme" },
  "traditional-games": { id: "traditional-games", label: "Traditional Games", category: "theme" },
  tragedy: { id: "tragedy", label: "Tragedy", category: "genre" },
  transmigration: { id: "transmigration", label: "Transmigration", category: "theme" },
  vampire: { id: "vampire", label: "Vampire", category: "theme" },
  "video-games": { id: "video-games", label: "Video Games", category: "theme" },
  villain: { id: "villain", label: "Villain", category: "theme" },
  villainess: { id: "villainess", label: "Villainess", category: "theme" },
  violence: { id: "violence", label: "Violence", category: "theme" },
  "virtual-reality": { id: "virtual-reality", label: "Virtual Reality", category: "theme" },
  wuxia: { id: "wuxia", label: "Wuxia", category: "genre" },
  zombies: { id: "zombies", label: "Zombies", category: "theme" },
};

function mapEntries(pairs: ReadonlyArray<[string, keyof typeof CANONICAL_TERMS]>): Readonly<Record<string, CanonicalTaxonomyTerm>> {
  const out: Record<string, CanonicalTaxonomyTerm> = {};
  for (const [providerKey, canonicalKey] of pairs) {
    out[normalizeProviderTagKey(providerKey)] = CANONICAL_TERMS[canonicalKey];
  }
  return out;
}

const MANGADEX_TAG_MAP = mapEntries([
  ["action", "action"],
  ["adventure", "adventure"],
  ["aliens", "aliens"],
  ["animals", "animals"],
  ["boys-love", "boys-love"],
  ["comedy", "comedy"],
  ["cooking", "cooking"],
  ["crime", "crime"],
  ["crossdressing", "crossdressing"],
  ["delinquents", "delinquents"],
  ["demons", "demons"],
  ["drama", "drama"],
  ["fantasy", "fantasy"],
  ["genderswap", "genderswap"],
  ["ghosts", "ghosts"],
  ["girls-love", "girls-love"],
  ["gyaru", "gyaru"],
  ["harem", "harem"],
  ["historical", "historical"],
  ["horror", "horror"],
  ["isekai", "isekai"],
  ["mafia", "mafia"],
  ["magic", "magic"],
  ["magical-girls", "magical-girls"],
  ["mahjong", "mahjong"],
  ["martial-arts", "martial-arts"],
  ["mecha", "mecha"],
  ["medical", "medical"],
  ["military", "military"],
  ["monster-girls", "monster-girls"],
  ["monsters", "monsters"],
  ["music", "music"],
  ["mystery", "mystery"],
  ["ninja", "ninja"],
  ["office-workers", "office-workers"],
  ["philosophical", "philosophical"],
  ["police", "police"],
  ["post-apocalyptic", "post-apocalyptic"],
  ["psychological", "psychological"],
  ["reincarnation", "reincarnation"],
  ["reverse-harem", "reverse-harem"],
  ["romance", "romance"],
  ["samurai", "samurai"],
  ["school-life", "school"],
  ["sci-fi", "sci-fi"],
  ["slice-of-life", "slice-of-life"],
  ["sports", "sports"],
  ["superhero", "superhero"],
  ["supernatural", "supernatural"],
  ["survival", "survival"],
  ["thriller", "thriller"],
  ["time-travel", "time-travel"],
  ["traditional-games", "traditional-games"],
  ["tragedy", "tragedy"],
  ["vampires", "vampire"],
  ["video-games", "video-games"],
  ["villainess", "villainess"],
  ["virtual-reality", "virtual-reality"],
  ["wuxia", "wuxia"],
  ["zombies", "zombies"],
]);

const SHINIGAMI_TAG_MAP = mapEntries([
  ["action", "action"],
  ["adventure", "adventure"],
  ["boys-love", "boys-love"],
  ["comedy", "comedy"],
  ["crime", "crime"],
  ["demon", "demons"],
  ["drama", "drama"],
  ["ecchi", "ecchi"],
  ["fantasy", "fantasy"],
  ["game", "video-games"],
  ["girls-love", "girls-love"],
  ["harem", "harem"],
  ["historical", "historical"],
  ["horror", "horror"],
  ["isekai", "isekai"],
  ["josei-genre", "josei"],
  ["josei", "josei"],
  ["magic", "magic"],
  ["martial-arts", "martial-arts"],
  ["medical", "medical"],
  ["murim", "murim"],
  ["mystery", "mystery"],
  ["philosophical", "philosophical"],
  ["psychological", "psychological"],
  ["romance", "romance"],
  ["school-life", "school"],
  ["sci-fi", "sci-fi"],
  ["seinen", "seinen"],
  ["shoujo", "shoujo"],
  ["shounen", "shounen"],
  ["slice-of-life", "slice-of-life"],
  ["sports", "sports"],
  ["supernatural", "supernatural"],
  ["thriller", "thriller"],
  ["tragedy", "tragedy"],
  ["wuxia", "wuxia"],
  ["reincarnation", "reincarnation"],
  ["regression", "regression"],
  ["revenge", "revenge"],
  ["system", "system"],
  ["monsters", "monsters"],
  ["vampire", "vampire"],
  ["time-travel", "time-travel"],
  ["survival", "survival"],
  ["military", "military"],
  ["villainess", "villainess"],
  ["gore", "gore"],
]);

const ASURASCANS_TAG_MAP = mapEntries([
  ["action", "action"],
  ["adventure", "adventure"],
  ["comedy", "comedy"],
  ["crazy-mc", "crazy-mc"],
  ["dark-fantasy", "dark-fantasy"],
  ["demon", "demons"],
  ["drama", "drama"],
  ["dungeons", "dungeons"],
  ["fantasy", "fantasy"],
  ["game", "video-games"],
  ["genius-mc", "genius-mc"],
  ["isekai", "isekai"],
  ["magic", "magic"],
  ["martial-arts", "martial-arts"],
  ["murim", "murim"],
  ["mystery", "mystery"],
  ["necromancer", "necromancer"],
  ["overpowered", "overpowered"],
  ["psychological", "psychological"],
  ["regression", "regression"],
  ["reincarnation", "reincarnation"],
  ["revenge", "revenge"],
  ["romance", "romance"],
  ["school-life", "school"],
  ["sci-fi", "sci-fi"],
  ["shoujo", "shoujo"],
  ["shounen", "shounen"],
  ["slice-of-life", "slice-of-life"],
  ["supernatural", "supernatural"],
  ["system", "system"],
  ["tower", "tower"],
  ["tragedy", "tragedy"],
  ["transmigration", "transmigration"],
  ["villain", "villain"],
  ["violence", "violence"],
  ["wuxia", "wuxia"],
]);

const KOMIKU_II_TAG_MAP = mapEntries([
  ["action", "action"],
  ["adventure", "adventure"],
  ["apocalypse", "post-apocalyptic"],
  ["comedy", "comedy"],
  ["cooking", "cooking"],
  ["crime", "crime"],
  ["demon", "demons"],
  ["drama", "drama"],
  ["ecchi", "ecchi"],
  ["fantasy", "fantasy"],
  ["game", "video-games"],
  ["gender-bender", "genderswap"],
  ["gore", "gore"],
  ["harem", "harem"],
  ["historical", "historical"],
  ["horror", "horror"],
  ["isekai", "isekai"],
  ["josei", "josei"],
  ["magic", "magic"],
  ["martial-arts", "martial-arts"],
  ["mecha", "mecha"],
  ["medical", "medical"],
  ["military", "military"],
  ["monsters", "monsters"],
  ["murim", "murim"],
  ["music", "music"],
  ["mystery", "mystery"],
  ["police", "police"],
  ["psychological", "psychological"],
  ["regression", "regression"],
  ["reincarnation", "reincarnation"],
  ["revenge", "revenge"],
  ["romance", "romance"],
  ["school", "school"],
  ["school-life", "school"],
  ["sci-fi", "sci-fi"],
  ["seinen", "seinen"],
  ["shoujo", "shoujo"],
  ["shoujo-ai", "girls-love"],
  ["shounen", "shounen"],
  ["shounen-ai", "boys-love"],
  ["slice-of-life", "slice-of-life"],
  ["sports", "sports"],
  ["super-power", "super-power"],
  ["superhero", "superhero"],
  ["supernatural", "supernatural"],
  ["survival", "survival"],
  ["system", "system"],
  ["thriller", "thriller"],
  ["tragedy", "tragedy"],
  ["vampire", "vampire"],
  ["wuxia", "wuxia"],
  ["yuri", "girls-love"],
]);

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

const CONTENT_RATING_RANK: Readonly<Record<ContentRatingValue, number>> = {
  unknown: 0,
  safe: 1,
  suggestive: 2,
  erotica: 3,
  pornographic: 4,
};

export function strictestContentRating(...ratings: (ContentRatingValue | null | undefined)[]): ContentRatingValue {
  let strictest: ContentRatingValue = "unknown";
  for (const rating of ratings) {
    if (rating && CONTENT_RATING_RANK[rating] > CONTENT_RATING_RANK[strictest]) {
      strictest = rating;
    }
  }
  return strictest;
}

function higherRestrictedRating(
  current: RestrictedContentRating | null,
  candidate: RestrictedContentRating,
): RestrictedContentRating {
  if (!current) return candidate;
  return CONTENT_RATING_RANK[candidate] > CONTENT_RATING_RANK[current] ? candidate : current;
}

function classifySingleNsfwTag(
  rawTag: string,
  normalizedKey: string,
  contractKeys?: readonly string[],
): RestrictedContentRating | null {
  if (PORNOGRAPHIC_NSFW_TAG_KEYS.has(normalizedKey) || EXPLICIT_AGE_PLUS_TAG_RE.test(rawTag.normalize("NFKC"))) {
    return "pornographic";
  }
  if (EROTICA_NSFW_TAG_KEYS.has(normalizedKey)) {
    return "erotica";
  }
  if (SUGGESTIVE_NSFW_TAG_KEYS.has(normalizedKey) || contractKeys?.includes(normalizedKey)) {
    return "suggestive";
  }
  return null;
}

/**
 * Classifies explicit adult/NSFW genres or warning tags using the shared Yomirra
 * 3-layer taxonomy contract. Distinguishes `"18+"` / `"21+"` without false-positiving `"18"`.
 */
export function classifyNsfwGenreTags(
  rawTags: readonly string[] | undefined | null,
  sourceId?: string,
): GenreNsfwClassification {
  const sid = typeof sourceId === "string" ? sourceId.trim().toLowerCase() : "";
  const contractKeys = sid ? PROVIDER_TAXONOMY_CONTRACTS[sid]?.nsfwIndicatorKeys : undefined;
  const list = Array.isArray(rawTags) ? rawTags : [];
  const matchedTags: string[] = [];
  const seen = new Set<string>();
  let rating: RestrictedContentRating | null = null;

  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeProviderTagKey(trimmed);
    const tier = classifySingleNsfwTag(trimmed, key, contractKeys);
    if (!tier) continue;
    rating = higherRestrictedRating(rating, tier);
    const dedupeKey = key || trimmed.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      matchedTags.push(trimmed);
    }
  }

  return {
    isNsfw: matchedTags.length > 0,
    contentRating: rating,
    matchedTags,
  };
}

/**
 * Applies Layer 3 genre/tag NSFW classification onto normalized adapter items or details.
 * Returns the original object untouched when unflagged so clean safe fixtures remain unchanged.
 */
export function applyGenreNsfwClassification<
  T extends { genres?: string[]; isNsfw?: boolean; contentRating?: ContentRatingValue },
>(
  sourceId: string,
  item: T,
  rawGenres?: readonly string[],
  explicitUnsafe?: boolean,
): T {
  const classification = classifyNsfwGenreTags(rawGenres ?? item.genres, sourceId);
  const flagged = Boolean(explicitUnsafe || classification.isNsfw || item.isNsfw === true);
  if (!flagged) {
    return item;
  }

  const existing: ContentRatingValue = item.contentRating ?? "unknown";
  let nextRating: RestrictedContentRating =
    existing === "suggestive" || existing === "erotica" || existing === "pornographic"
      ? existing
      : "suggestive";

  if (
    classification.contentRating &&
    CONTENT_RATING_RANK[classification.contentRating] > CONTENT_RATING_RANK[nextRating]
  ) {
    nextRating = classification.contentRating;
  }

  return {
    ...item,
    isNsfw: true,
    contentRating: nextRating,
  };
}

const INDONESIAN_MIXED_TAG_MAP = mapEntries([
  ["action", "action"],
  ["adventure", "adventure"],
  ["apocalypse", "post-apocalyptic"],
  ["boys-love", "boys-love"],
  ["comedy", "comedy"],
  ["cooking", "cooking"],
  ["crime", "crime"],
  ["dark-fantasy", "dark-fantasy"],
  ["demon", "demons"],
  ["demons", "demons"],
  ["drama", "drama"],
  ["dungeons", "dungeons"],
  ["ecchi", "ecchi"],
  ["fantasy", "fantasy"],
  ["game", "video-games"],
  ["gender-bender", "genderswap"],
  ["genderswap", "genderswap"],
  ["girls-love", "girls-love"],
  ["gore", "gore"],
  ["harem", "harem"],
  ["historical", "historical"],
  ["horror", "horror"],
  ["isekai", "isekai"],
  ["josei", "josei"],
  ["magic", "magic"],
  ["martial-arts", "martial-arts"],
  ["mecha", "mecha"],
  ["medical", "medical"],
  ["military", "military"],
  ["monster-girls", "monster-girls"],
  ["monsters", "monsters"],
  ["murim", "murim"],
  ["music", "music"],
  ["mystery", "mystery"],
  ["police", "police"],
  ["post-apocalyptic", "post-apocalyptic"],
  ["psychological", "psychological"],
  ["regression", "regression"],
  ["reincarnation", "reincarnation"],
  ["revenge", "revenge"],
  ["reverse-harem", "reverse-harem"],
  ["romance", "romance"],
  ["samurai", "samurai"],
  ["school", "school"],
  ["school-life", "school"],
  ["sci-fi", "sci-fi"],
  ["seinen", "seinen"],
  ["shoujo", "shoujo"],
  ["shoujo-ai", "girls-love"],
  ["shounen", "shounen"],
  ["shounen-ai", "boys-love"],
  ["slice-of-life", "slice-of-life"],
  ["sports", "sports"],
  ["super-power", "super-power"],
  ["superpower", "super-power"],
  ["superhero", "superhero"],
  ["supernatural", "supernatural"],
  ["survival", "survival"],
  ["system", "system"],
  ["thriller", "thriller"],
  ["time-travel", "time-travel"],
  ["tragedy", "tragedy"],
  ["vampire", "vampire"],
  ["villainess", "villainess"],
  ["violence", "violence"],
  ["wuxia", "wuxia"],
  ["yuri", "girls-love"],
  ["zombies", "zombies"],
]);

export const PROVIDER_TAXONOMY_CONTRACTS: Readonly<Record<string, ProviderTaxonomyContractSpec>> = {
  mangadex: {
    sourceId: "mangadex",
    vocabularyType: "closed-api-tags",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: MANGADEX_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  shinigami: {
    sourceId: "shinigami",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: SHINIGAMI_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  asurascans: {
    sourceId: "asurascans",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: ASURASCANS_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  "komiku-ii": {
    sourceId: "komiku-ii",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: KOMIKU_II_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  komikindo: {
    sourceId: "komikindo",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: INDONESIAN_MIXED_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  komiknesia: {
    sourceId: "komiknesia",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: INDONESIAN_MIXED_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  westmanga: {
    sourceId: "westmanga",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: INDONESIAN_MIXED_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
  komiku: {
    sourceId: "komiku",
    vocabularyType: "closed-api-detail",
    requiresDetailPayload: true,
    minimumTermsForComplete: 1,
    tagMap: INDONESIAN_MIXED_TAG_MAP,
    nsfwIndicatorKeys: [...SHARED_NSFW_TAG_KEYS],
  },
};

export function resolveProviderTaxonomy(input: {
  sourceId: string;
  rawTags: readonly string[] | undefined | null;
  fromDetailEndpoint: boolean;
}): ProviderTaxonomyResolution {
  const sid = input.sourceId.trim().toLowerCase();
  const contract = PROVIDER_TAXONOMY_CONTRACTS[sid];
  const canonicalById = new Map<string, MappedCanonicalTerm>();
  const rawById = new Map<string, RawObservedTerm>();
  const unmappedRawTags: string[] = [];
  let hasAdultWarningTag = false;
  let recommendedRating: RestrictedContentRating | null = null;

  const list = Array.isArray(input.rawTags) ? input.rawTags : [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeProviderTagKey(trimmed);
    if (!key) continue;

    const tagTier = classifySingleNsfwTag(trimmed, key, contract?.nsfwIndicatorKeys);
    if (tagTier) {
      hasAdultWarningTag = true;
      recommendedRating = higherRestrictedRating(recommendedRating, tagTier);
    }

    const mapped = contract?.tagMap[key];
    if (mapped && input.fromDetailEndpoint) {
      const termId = `canonical:${mapped.id}`;
      if (!canonicalById.has(termId)) {
        canonicalById.set(termId, {
          termId,
          canonicalId: mapped.id,
          label: mapped.label,
          category: mapped.category,
          sourceProvenance: sid,
        });
      }
      continue;
    }

    const rawTermId = `${sid}:observed:${key}`;
    if (!rawById.has(rawTermId)) {
      rawById.set(rawTermId, {
        termId: rawTermId,
        label: trimmed,
        category: "raw",
        sourceProvenance: sid,
      });
    }
    if (!mapped) {
      unmappedRawTags.push(trimmed);
    }
  }

  const canonicalTerms = [...canonicalById.values()];
  const rawTerms = [...rawById.values()];
  const taxonomyKnown = Boolean(
    contract &&
      (!contract.requiresDetailPayload || input.fromDetailEndpoint) &&
      canonicalTerms.length >= contract.minimumTermsForComplete,
  );

  return {
    sourceId: sid,
    taxonomyKnown,
    canonicalTerms,
    rawTerms,
    unmappedRawTags,
    hasAdultWarningTag,
    recommendedRating,
  };
}
