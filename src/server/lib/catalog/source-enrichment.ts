import { readBoundedResponseJson } from "@/server/lib/security/read-bounded-json";
import { decodeCatalogPayload } from "@/server/lib/metadata/catalog-payload.mjs";
import { VALID_TURSO_NAMESPACE_RE } from "@/server/lib/metadata/catalog-slots.mjs";
import { normalizeTitle } from "@/shared/lib/normalize-title.mjs";
import { comicFormat, type ComicFormat, type MetadataWork } from "@/shared/lib/metadata-catalog";
import type {
  CatalogChapterSyncInput,
  CatalogTaxonomySyncInput,
  ContentRating,
  IncrementalSyncCandidate,
  SqliteDatabaseLike,
} from "./incremental-sync";
import { classifyNsfwGenreTags, resolveProviderTaxonomy } from "./taxonomy-contract";

const origin = "https://api.mangadex.org";
const sourceId = "mangadex";
const idPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const formats: readonly ComicFormat[] = ["manga", "manhwa", "manhua"];
const statuses = new Set(["ongoing", "completed", "hiatus", "cancelled"]);
const languages = new Set(["en", "id"]);
const maxWorks = 24;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 300 ? value.trim() || undefined : undefined;
}

function timestamp(value: unknown): string | undefined {
  const candidate = string(value);
  if (!candidate) return undefined;
  const time = Date.parse(candidate);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && idPattern.test(value) ? value.toLowerCase() : undefined;
}

function strings(values: readonly unknown[], limit: number): string[] {
  return [...new Set(values.map(string).filter((value): value is string => value !== undefined))].slice(0, limit);
}

function rows(payload: unknown, limit: number): unknown[] {
  const result = object(payload);
  if (result.result !== "ok" || !Array.isArray(result.data) || result.data.length > limit) {
    throw new Error("SCHEMA_CHANGED");
  }
  return result.data;
}

function taxonomy(value: unknown): CatalogTaxonomySyncInput[] {
  if (!Array.isArray(value) || value.length > 64) return [];
  const terms = new Map<string, CatalogTaxonomySyncInput>();
  for (const entry of value) {
    const tag = object(entry);
    const tagId = identifier(tag.id);
    const attributes = object(tag.attributes);
    const group = attributes.group;
    const label = string(object(attributes.name).en);
    if (!tagId || !label) continue;
    const termId = `${sourceId}:${tagId}`;
    const category = group === "genre" || group === "theme" || group === "format" ? group : "raw";
    terms.set(termId, { termId, label, category, sourceProvenance: sourceId });
  }
  return [...terms.values()];
}

function readWork(value: unknown, latest: boolean): IncrementalSyncCandidate | undefined {
  const row = object(value);
  const mangaId = identifier(row.id);
  const attributes = object(row.attributes);
  if (row.type !== "manga" || !mangaId || attributes.contentRating !== "safe") return;
  const titles = object(attributes.title);
  const title = strings([titles.en, titles["ja-ro"], titles.ja, ...Object.values(titles)], 1)[0];
  const updatedAt = timestamp(attributes.updatedAt);
  if (!title || !updatedAt) return;
  const terms = taxonomy(attributes.tags);
  const tagClassification = classifyNsfwGenreTags(terms.map((tag) => tag.label), sourceId);
  const resolvedRating: ContentRating = tagClassification.contentRating ?? "safe";
  const explicitFormats = formats.filter((format) => terms.some((tag) => tag.category === "format" && tag.label.toLowerCase() === format));
  const altTitles = Array.isArray(attributes.altTitles) ? attributes.altTitles.slice(0, 100) : [];
  const status = string(attributes.status);
  const relationships = Array.isArray(row.relationships) ? row.relationships : [];
  const authors = strings(relationships.map(object).filter((entry) => entry.type === "author")
    .map((entry) => object(entry.attributes).name), 20);
  return {
    hasNewUpdate: latest,
    isHot: !latest,
    work: {
      workId: `${sourceId}:${mangaId}`, provider: sourceId, title,
      format: explicitFormats.length === 1 ? explicitFormats[0] : "unknown", updatedAt, authors,
      aliases: strings([...Object.values(titles), ...altTitles.flatMap((entry) => Object.values(object(entry)))], 100),
      ...(status && statuses.has(status) ? { status } : {}),
      contentRating: resolvedRating,
      chapterCount: 0,
      // Source tags establish presence, while catalog-wide absence remains unknown.
      taxonomyKnown: false,
    },
    taxonomyTerms: terms,
    bindings: [],
    chapters: [],
  };
}

function readChapter(value: unknown, mangaId: string): CatalogChapterSyncInput | undefined {
  const row = object(value);
  const chapterId = identifier(row.id);
  const attributes = object(row.attributes);
  const language = string(attributes.translatedLanguage);
  const publishedAt = timestamp(attributes.readableAt ?? attributes.publishAt);
  const relationships = Array.isArray(row.relationships) ? row.relationships.map(object) : [];
  const parents = relationships.filter((entry) => entry.type === "manga");
  if (row.type !== "chapter" || !chapterId || parents.length !== 1 || identifier(parents[0].id) !== mangaId ||
      attributes.externalUrl !== null || typeof attributes.pages !== "number" || !Number.isSafeInteger(attributes.pages) || attributes.pages <= 0 ||
      !language || !languages.has(language) || !publishedAt || Date.parse(publishedAt) > Date.now()) return;

  const label = string(attributes.chapter);
  return {
    sourceId, sourceChapterId: chapterId, language, publishedAt,
    updatedAt: timestamp(attributes.updatedAt) ?? publishedAt,
    ...(label ? { chapterLabel: label } : {}),
    ...(label && /^\d+(?:\.\d+)?$/.test(label) && Number.isFinite(Number(label)) ? { chapterNumber: Number(label) } : {}),
  };
}

export async function fetchCatalogObservation(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8_000),
    headers: { Accept: "application/json", "User-Agent": "Yomirra-Catalog-Evidence/1.0 (https://github.com/rzqllh/Yomirra)" },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP_${response.status}`);
  }
  return readBoundedResponseJson(response, 512 * 1024);
}

export async function collectActiveCatalogCandidates(
  request: (url: URL) => Promise<unknown>,
  { limit = maxWorks, offset = 0 }: { limit?: number; offset?: number } = {},
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxWorks ||
      !Number.isInteger(offset) || offset < 0 || offset > 96) throw new Error("INVALID_COHORT_BUDGET");
  const candidates = new Map<string, IncrementalSyncCandidate>();
  let requests = 0;
  let failure: string | undefined;
  const load = async (path: string, params: [string, string][], rowLimit: number) => {
    const url = new URL(path, origin);
    url.search = new URLSearchParams([...params, ["limit", String(rowLimit)]]).toString();
    if (requests > 0 && request === fetchCatalogObservation) await new Promise((resolve) => setTimeout(resolve, 300));
    requests += 1;
    return rows(await request(url), rowLimit);
  };

  try {
    for (const [order, allotment] of [["latestUploadedChapter", Math.ceil(limit / 2)], ["followedCount", limit]] as const) {
      for (const row of await load("/manga", [[`order[${order}]`, "desc"], ["offset", String(offset)],
        ["contentRating[]", "safe"], ["includes[]", "author"]], allotment)) {
        if (candidates.size === limit) break;
        const candidate = readWork(row, order === "latestUploadedChapter");
        if (candidate && !candidates.has(candidate.work.workId)) candidates.set(candidate.work.workId, candidate);
      }
    }
    for (const candidate of candidates.values()) {
      const mangaId = candidate.work.workId.slice(sourceId.length + 1);
      const verified = (await load(`/manga/${mangaId}/feed`, [["order[readableAt]", "desc"],
        ["contentRating[]", "safe"], ...[...languages].map((language): [string, string] => ["translatedLanguage[]", language])], 5))
        .map((row) => readChapter(row, mangaId))
        .find((chapter) => chapter !== undefined);
      if (!verified) continue;
      candidate.work.latestChapterAt = verified.publishedAt;
      candidate.work.latestChapterNum = verified.chapterNumber;
      candidate.bindings = [{ sourceId, sourceMangaId: mangaId, confidence: "CONFIRMED", isAvailable: true,
        lastSyncedAt: verified.updatedAt }];
      candidate.chapters = [verified];
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    failure = /^(?:HTTP_\d{3}|SCHEMA_CHANGED)$/.test(code) ? code : "UPSTREAM_UNAVAILABLE";
  }

  return { candidates: [...candidates.values()], requests, failure };
}

export function readPreviewCatalogObservation(value: unknown, limit = maxWorks) {
  const observation = object(value);
  const observedAt = timestamp(observation.observedAt);
  if (observation.provider !== sourceId || !observedAt || Date.parse(observedAt) > Date.now() ||
      typeof observation.preview !== "string" ||
      !/^https:\/\/yomirra-[a-z0-9]+-rzqllhs-projects\.vercel\.app$/.test(observation.preview) ||
      !Number.isInteger(limit) || limit < 1 || limit > maxWorks ||
      !Array.isArray(observation.records) || observation.records.length > maxWorks) {
    throw new Error("INVALID_PREVIEW_OBSERVATION");
  }

  const candidates = new Map<string, IncrementalSyncCandidate>();
  const usedReleases = new Set<string>();
  for (const entry of observation.records.slice(0, limit)) {
    const row = object(entry);
    const id = identifier(row.id);
    const title = string(row.title);
    if (!id || !title || row.contentRating !== "safe" || candidates.has(id) ||
        (row.strand !== "latest" && row.strand !== "popular")) continue;
    const release = Array.isArray(row.chapters)
      ? row.chapters.slice(0, 2).map(object).find((chapter) => {
        const date = timestamp(chapter.date);
        const releaseId = identifier(chapter.id);
        return releaseId && !usedReleases.has(releaseId) && identifier(chapter.mangaId) === id &&
          typeof chapter.language === "string" && languages.has(chapter.language) &&
          typeof chapter.pageCount === "number" && Number.isSafeInteger(chapter.pageCount) && chapter.pageCount > 0 &&
          date && date <= observedAt;
      })
      : undefined;
    const publishedAt = timestamp(release?.date);
    const chapterId = identifier(release?.id);
    const label = string(release?.chapterNumber);
    const chapterNumber = label && /^\d+(?:\.\d+)?$/.test(label) && Number.isFinite(Number(label)) ? Number(label) : undefined;
    const status = string(row.status)?.toLowerCase();
    const format = string(row.format)?.toLowerCase();
    const labels = Array.isArray(row.genres) ? strings(row.genres.slice(0, 64), 64) : [];
    const tagClassification = classifyNsfwGenreTags(labels, sourceId);
    const terms = new Map<string, CatalogTaxonomySyncInput>();
    for (const name of labels) {
      const termId = `${sourceId}:observed:${name.normalize("NFKC").toLowerCase()}`;
      terms.set(termId, { termId, label: name, category: "raw", sourceProvenance: sourceId });
    }
    const chapter = release && chapterId && publishedAt ? {
      sourceId, sourceChapterId: chapterId, language: string(release.language), publishedAt,
      chapterNumber, chapterLabel: label, updatedAt: publishedAt,
    } : null;
    if (chapter) usedReleases.add(chapter.sourceChapterId);
    candidates.set(id, {
      hasNewUpdate: row.strand === "latest", isHot: row.strand === "popular",
      work: {
        workId: `${sourceId}:${id}`, provider: sourceId, title, updatedAt: observedAt,
        format: formats.find((candidate) => format === candidate) ?? "unknown",
        status: status && statuses.has(status) ? status : undefined,
        aliases: Array.isArray(row.aliases) ? strings(row.aliases.slice(0, 100), 100) : [], authors: strings([row.author], 1),
        contentRating: tagClassification.contentRating ?? "safe", taxonomyKnown: false, latestChapterAt: publishedAt, latestChapterNum: chapterNumber,
      },
      taxonomyTerms: [...terms.values()],
      bindings: chapter ? [{ sourceId, sourceMangaId: id, confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: observedAt }] : [],
      chapters: chapter ? [chapter] : [],
    });
  }
  return { candidates: [...candidates.values()], requests: 0, failure: undefined };
}

export interface CanonicalIdentityCandidateInput {
  title: string;
  aliases?: readonly string[];
  authors?: readonly string[];
  format?: string | null;
}

export interface CanonicalIdentityMatchResult {
  matched: boolean;
  reason?: string;
  workId?: string;
  externalId?: number;
  canonicalWork?: MetadataWork;
  confidence?: "CONFIRMED" | "HIGH_CONFIDENCE";
  matchSignals?: string[];
  formatReconciled?: boolean;
}

const AUTHOR_PLACEHOLDERS = new Set([
  "field kosong",
  "kosong",
  "unknown",
  "n a",
  "na",
  "none",
  "null",
  "tidak ada",
  "belum diketahui",
  "tba",
]);

const AUTHOR_GENERIC_SINGLE_TOKENS = new Set([
  "studio",
  "studios",
  "comics",
  "works",
  "novel",
  "original",
  "author",
  "artist",
  "story",
  "editor",
]);

const PARENTHETICAL_NON_ALT_TAG_RE =
  /^(?:\d{4}|(?:19|20)\d{2}\s+(?:remake|reboot|version|edition)|(?:remake|colou?red?|warna|official(?:\s+(?:colou?red?|version|edition|translation))?|pre-?serialization|promo|pilot|one-?shot|anthology|reboot|raw|indo(?:nesia)?|bahasa\s+indonesia|manga|manhwa|manhua|webtoon|novel|light\s+novel|uncensored)(?:\s+(?:edition|version|ver\.?))?)$/i;

const SINGLE_LATIN_TOKEN_RE = /^[a-z]{5,}$/;
const COMPACT_LATIN_AUTHOR_RE = /^[a-z]{6,}$/;
const DENSHI_GENTEI_LATIN_RE = /(?:\s*[-–—:／/]\s*|\s+)denshi\s+gentei\b.*$/i;
const DENSHI_GENTEI_JP_RE = /(?:\s*[-–—:：／/　]\s*|\s+)電子限定.*$/u;

export function trimTrailingDelimiters(raw: string): string {
  return raw.trim().replace(/[,;]+$/g, "").trim();
}

function cleanEditionStrippedBase(raw: string): string {
  return trimTrailingDelimiters(raw)
    .replace(/[\s,;、:：\-–—／/]+$/gu, "")
    .trim();
}

/**
 * Strips explicit Japanese digital/bonus edition suffixes (`Denshi Gentei` / `電子限定...`)
 * when a meaningful base title remains. Returns `null` if no suffix matched or the stripped
 * base is shorter than the script minimum (`>= 2` with non-Latin text, `>= 4` Latin-only).
 */
export function stripEditionBonusSuffix(rawTitle: string): string | null {
  if (typeof rawTitle !== "string") return null;
  const trimmed = rawTitle.trim();
  if (!trimmed) return null;

  let current = trimmed;
  let matchedLatin = false;
  let matchedJp = false;

  for (;;) {
    const nextJp = current.replace(DENSHI_GENTEI_JP_RE, "");
    if (nextJp !== current) {
      matchedJp = true;
      current = cleanEditionStrippedBase(nextJp);
      continue;
    }
    const nextLatin = current.replace(DENSHI_GENTEI_LATIN_RE, "");
    if (nextLatin !== current) {
      matchedLatin = true;
      current = cleanEditionStrippedBase(nextLatin);
      continue;
    }
    break;
  }

  if (!matchedLatin && !matchedJp) return null;
  const minLength = hasNonLatinText(current) ? 2 : 4;
  return current.length >= minLength ? current : null;
}

/**
 * Extracts valid alternative titles from parenthetical suffixes such as
 * `Lazy Prince Becomes a Genius (Reformation of the Deadbeat Noble)`, ignoring
 * years and edition/format qualifiers.
 */
export function extractParentheticalAltTitles(rawTitle: string): string[] {
  if (typeof rawTitle !== "string") return [];
  const trimmed = rawTitle.trim();
  if (!trimmed) return [];

  const extracted: string[] = [];
  const seen = new Set<string>();
  let stripped = trimmed;

  for (const match of trimmed.matchAll(/\(([^()]+)\)/g)) {
    const inner = trimTrailingDelimiters(match[1]);
    if (inner.length < 4 || PARENTHETICAL_NON_ALT_TAG_RE.test(inner)) continue;
    if (!seen.has(inner)) {
      seen.add(inner);
      extracted.push(inner);
    }
    stripped = stripped.replace(match[0], " ");
  }

  const base = trimTrailingDelimiters(stripped.replace(/\s+/g, " "));
  if (extracted.length > 0 && base.length >= 4 && base !== trimmed && !seen.has(base)) {
    extracted.push(base);
  }
  return extracted;
}

function collectTitleVariants(rawTitle: string): string[] {
  const clean = trimTrailingDelimiters(rawTitle);
  if (!clean) return [];
  const variants: string[] = [];
  const seen = new Set<string>();
  const add = (val: string) => {
    const normalized = trimTrailingDelimiters(val);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    variants.push(normalized);
  };

  add(clean);
  for (const paren of extractParentheticalAltTitles(clean)) {
    add(paren);
    const strippedParen = stripEditionBonusSuffix(paren);
    if (strippedParen) add(strippedParen);
  }
  const stripped = stripEditionBonusSuffix(clean);
  if (stripped) {
    add(stripped);
    for (const paren of extractParentheticalAltTitles(stripped)) {
      add(paren);
    }
  }
  return variants;
}

/**
 * Expands alias strings by preserving the original full string and, for Latin-only
 * comma-delimited lists of >=4-char titles, emitting the split segments as well.
 */
export function expandAliasVariants(rawAliases: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (val: string) => {
    const clean = trimTrailingDelimiters(val);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const raw of rawAliases ?? []) {
    if (typeof raw !== "string") continue;
    const clean = trimTrailingDelimiters(raw);
    if (!clean) continue;
    for (const variant of collectTitleVariants(clean)) {
      push(variant);
    }
    if (clean.includes(", ") && !/[^\u0000-\u024F\s.,:;!?'"()\-/]/.test(clean)) {
      const parts = clean
        .split(/,\s+/)
        .map(trimTrailingDelimiters)
        .filter((p) => p.length > 0);
      if (parts.length >= 2 && parts.every((p) => p.length >= 4)) {
        for (const p of parts) {
          for (const variant of collectTitleVariants(p)) {
            push(variant);
          }
        }
      }
    }
  }
  return out;
}

function normalizeAuthorText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\([^)]{1,32}\)/g, " ")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function extractAuthorSignals(authors: readonly string[] | undefined): {
  tokens: Set<string>;
  compactNames: Set<string>;
  singleLatinTokens: Set<string>;
  hasLatin: boolean;
} {
  const tokens = new Set<string>();
  const compactNames = new Set<string>();
  const singleLatinTokens = new Set<string>();
  let hasLatin = false;
  for (const raw of authors ?? []) {
    if (typeof raw !== "string") continue;
    for (const part of raw.split(/[,/&|;+]+/)) {
      const n = normalizeAuthorText(part);
      if (!n || AUTHOR_PLACEHOLDERS.has(n)) continue;
      if (/[a-z]/.test(n)) hasLatin = true;
      const compact = n.replace(/\s+/g, "");
      if (compact.length >= 3) compactNames.add(compact);
      const parts = n.split(/\s+/).filter((t) => t.length >= 2);
      for (let i = 0; i < parts.length; i += 1) {
        tokens.add(parts[i]);
        if (i + 1 < parts.length) {
          tokens.add(`${parts[i]}${parts[i + 1]}`);
        }
      }
      if (parts.length === 1 && SINGLE_LATIN_TOKEN_RE.test(parts[0]) && !AUTHOR_GENERIC_SINGLE_TOKENS.has(parts[0])) {
        singleLatinTokens.add(parts[0]);
      }
      if (parts.length === 2) {
        // Handle East Asian family/given order reversal (e.g. "Bi Yeon" vs "Yeon-Bi").
        compactNames.add(`${parts[1]}${parts[0]}`);
      }
    }
  }
  return { tokens, compactNames, singleLatinTokens, hasLatin };
}

function levenshteinWithinOne(a: string, b: string): boolean {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits === 1;
}

function isPhoneticLatinTokenMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // Fold hard Latin 'c' -> 'k' (excluding 'ch' and soft 'ce/ci/cy') for romanization pairs like Necoco <-> Nekoko.
  const pa = a.replace(/c(?![eiyh])/g, "k");
  const pb = b.replace(/c(?![eiyh])/g, "k");
  if (pa === pb) return true;
  return levenshteinWithinOne(a, b) || levenshteinWithinOne(pa, pb);
}

function hasNonLatinText(value: string): boolean {
  return /[^\u0000-\u007f]/.test(value);
}

/**
 * Evaluates a candidate against a single canonical MangaBaka work using Q10 identity rules.
 * Never merges solely on single normalized title similarity.
 */
export function evaluateCanonicalCorroboration(
  candidate: CanonicalIdentityCandidateInput,
  canonical: MetadataWork,
  distinctTitleHits: number,
): {
  corroborated: boolean;
  signals: string[];
  formatReconciled: boolean;
  authorConflict: boolean;
} {
  const candFmt = candidate.format ? candidate.format.trim().toLowerCase() : "";
  const formatMatches = !candFmt || candFmt === "unknown" || candFmt === canonical.format;

  const candAuth = extractAuthorSignals(candidate.authors);
  const mbAuth = extractAuthorSignals(canonical.authors);
  const authorTokenOverlap = [...candAuth.tokens].some((t) => mbAuth.tokens.has(t));
  const authorCompactOverlap = [...candAuth.compactNames].some((c) => mbAuth.compactNames.has(c));
  const exactAuthorOverlap = authorTokenOverlap || authorCompactOverlap;

  const candTitleNorms = new Set(collectNormalizedCandidateTitles(candidate));
  const mbTitleNorms = new Set(
    [canonical.title, ...canonical.aliases]
      .map((t) => normalizeTitle(t))
      .filter((t): t is string => Boolean(t)),
  );
  const hasExactNormalizedTitleHit = [...candTitleNorms].some((nt) => mbTitleNorms.has(nt));

  const candCompactLatin = [...candAuth.compactNames].filter(
    (c) => COMPACT_LATIN_AUTHOR_RE.test(c) && !AUTHOR_GENERIC_SINGLE_TOKENS.has(c),
  );
  const mbCompactLatin = [...mbAuth.compactNames].filter(
    (c) => COMPACT_LATIN_AUTHOR_RE.test(c) && !AUTHOR_GENERIC_SINGLE_TOKENS.has(c),
  );

  const authorPhoneticOverlap =
    !exactAuthorOverlap &&
    formatMatches &&
    distinctTitleHits >= 1 &&
    hasExactNormalizedTitleHit &&
    ([...candAuth.singleLatinTokens].some((ct) =>
      [...mbAuth.singleLatinTokens].some((mt) => isPhoneticLatinTokenMatch(ct, mt)),
    ) ||
      candCompactLatin.some((ca) =>
        mbCompactLatin.some((cb) => isPhoneticLatinTokenMatch(ca, cb)),
      ));

  const authorOverlap = exactAuthorOverlap || authorPhoneticOverlap;
  // Compare conflicts when both sides provide Latin author names (CJK vs pinyin lacks overlap without transliteration).
  const authorConflict =
    candAuth.hasLatin &&
    mbAuth.hasLatin &&
    !authorOverlap;

  const candRawNonLatin = new Set(
    [...collectTitleVariants(candidate.title), ...expandAliasVariants(candidate.aliases)]
      .filter((v) => hasNonLatinText(v))
      .map((v) => v.normalize("NFKC").toLowerCase().trim()),
  );
  const mbRawNonLatin = new Set(
    [canonical.title, ...canonical.aliases]
      .filter((v) => hasNonLatinText(v))
      .map((v) => v.normalize("NFKC").toLowerCase().trim()),
  );
  const nonLatinExact = [...candRawNonLatin].some((v) => mbRawNonLatin.has(v));

  const signals: string[] = [];
  if (exactAuthorOverlap) signals.push("author-overlap");
  else if (authorPhoneticOverlap) signals.push("author-phonetic-overlap");
  if (nonLatinExact) signals.push("non-latin-exact-alias");
  if (distinctTitleHits >= 2) signals.push(`multi-title-hits:${distinctTitleHits}`);
  if (formatMatches && candFmt) signals.push("format-match");

  // Require author match unless exact non-Latin title + format + multi-title corroborate (pen-name transliteration / studio variance).
  const transliterationCorroborated = nonLatinExact && formatMatches && distinctTitleHits >= 2;
  if (authorConflict && !transliterationCorroborated) {
    return { corroborated: false, signals, formatReconciled: false, authorConflict: true };
  }

  // Cross-format reconciliation (e.g. scanlator calling a Chinese manhua "manhwa")
  // is allowed only when corroborated by exact author overlap or an exact non-Latin alias.
  const canReconcileFormat = !formatMatches && (exactAuthorOverlap || nonLatinExact);
  if (!formatMatches && !canReconcileFormat) {
    return { corroborated: false, signals, formatReconciled: false, authorConflict: false };
  }

  const corroborated =
    authorOverlap ||
    nonLatinExact ||
    (formatMatches && distinctTitleHits >= 2);

  return {
    corroborated,
    signals,
    formatReconciled: canReconcileFormat,
    authorConflict: false,
  };
}

interface CorroboratedCandidateEntry {
  workId: string;
  externalId: number;
  canonicalWork: MetadataWork;
  signals: string[];
  formatReconciled: boolean;
  dominanceScore: number;
}

const SIDE_PUBLICATION_RE = /\((?:pre-?serialization|pilot|one-?shot|anthology|promo)\)|\bofficial comic anthology\b|\banthology comic\b/i;

function computeDominanceScore(signals: readonly string[], distinctTitleHits: number): number {
  const authorOverlap = signals.includes("author-overlap") || signals.includes("author-phonetic-overlap");
  const nonLatinExact = signals.includes("non-latin-exact-alias");
  return (authorOverlap ? 2 : 0) + (nonLatinExact ? 2 : 0) + distinctTitleHits;
}

function finalizeCorroboratedMatch(
  corroborated: readonly CorroboratedCandidateEntry[],
  candidateTitle?: string,
): CanonicalIdentityMatchResult {
  let pool = corroborated;
  if (pool.length > 1 && !(candidateTitle && SIDE_PUBLICATION_RE.test(candidateTitle))) {
    const primaryPool = pool.filter((entry) => !SIDE_PUBLICATION_RE.test(entry.canonicalWork.title));
    if (primaryPool.length > 0) {
      pool = primaryPool;
    }
  }
  if (pool.length > 1 && candidateTitle) {
    const normCand = normalizeTitle(candidateTitle);
    if (normCand) {
      const exactPrimary = pool.filter((entry) => normalizeTitle(entry.canonicalWork.title) === normCand);
      if (exactPrimary.length === 1) {
        pool = exactPrimary;
      }
    }
  }
  if (pool.length > 1) {
    let bestScore = -Infinity;
    let leaders: CorroboratedCandidateEntry[] = [];
    for (const entry of pool) {
      if (entry.dominanceScore > bestScore) {
        bestScore = entry.dominanceScore;
        leaders = [entry];
      } else if (entry.dominanceScore === bestScore) {
        leaders.push(entry);
      }
    }
    if (leaders.length === 1) {
      pool = leaders;
    }
  }
  if (pool.length === 1) {
    const match = pool[0];
    return {
      matched: true,
      workId: match.workId,
      externalId: match.externalId,
      canonicalWork: match.canonicalWork,
      confidence: "CONFIRMED",
      matchSignals: match.signals,
      formatReconciled: match.formatReconciled,
    };
  }

  return {
    matched: false,
    reason: pool.length > 1 ? "ambiguous-multiple" : "uncorroborated",
  };
}

function collectNormalizedCandidateTitles(candidate: CanonicalIdentityCandidateInput): string[] {
  const titleVariants = collectTitleVariants(candidate.title);
  const expandedAliases = expandAliasVariants(candidate.aliases);
  return [
    ...new Set(
      [...titleVariants, ...expandedAliases]
        .map((t) => normalizeTitle(t))
        .filter((t): t is string => Boolean(t)),
    ),
  ];
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function tursoRowToMetadataWork(
  row: Record<string, unknown>,
): { workId: string; canonicalWork: MetadataWork } | null {
  const workId = typeof row.work_id === "string" ? row.work_id.trim() : "";
  const title = typeof row.title === "string" ? row.title.trim() : "";
  const fmt = typeof row.format === "string" ? comicFormat(row.format) : undefined;
  if (!workId || !title || !fmt) return null;

  const rawExtId =
    row.external_id !== null && row.external_id !== undefined
      ? Number(row.external_id)
      : workId.startsWith("mangabaka:")
        ? Number(workId.slice("mangabaka:".length))
        : NaN;
  if (!Number.isSafeInteger(rawExtId) || rawExtId <= 0) return null;

  const rawRating = typeof row.content_rating === "string" ? row.content_rating.trim().toLowerCase() : "unknown";
  const contentRating = (
    rawRating === "safe" ||
    rawRating === "suggestive" ||
    rawRating === "erotica" ||
    rawRating === "pornographic"
      ? rawRating
      : "unknown"
  ) as MetadataWork["contentRating"];

  return {
    workId,
    canonicalWork: {
      provider: "mangabaka",
      externalId: rawExtId,
      title,
      aliases: parseJsonStringArray(row.aliases_json),
      authors: parseJsonStringArray(row.authors_json),
      format: fmt,
      contentRating,
    },
  };
}

export interface TursoCanonicalTransport {
  execute(
    specs: { sql: string; args?: (string | number | null)[] }[],
  ): Promise<{ rows: Record<string, unknown>[] }[]>;
}

/**
 * Resolves a source work against Schema v3 tables on hosted Turso HTTP v3
 * without downloading the local multi-gigabyte canonical SQLite database.
 */
function buildFtsMatchQuery(normTitle: string): string | null {
  if (normTitle.replace(/\s+/g, "").length < 3) return null;
  const tokens = normTitle
    .split(/\s+/)
    .filter((tok) => tok.length >= 3)
    .slice(0, 6);
  if (tokens.length === 0 || hasNonLatinText(normTitle)) {
    return `"${normTitle.replace(/"/g, "")}"`;
  }
  return tokens.map((tok) => `"${tok.replace(/"/g, "")}"`).join(" AND ");
}

function collectFtsSearchTargets(
  candidate: CanonicalIdentityCandidateInput,
): { norm: string; match: string }[] {
  const targets: { norm: string; match: string }[] = [];
  const seen = new Set<string>();
  const pushPrimaryTarget = (raw: string | null) => {
    if (!raw) return;
    const norm = normalizeTitle(raw);
    if (!norm || seen.has(norm)) return;
    const match = buildFtsMatchQuery(norm);
    if (!match) return;
    seen.add(norm);
    targets.push({ norm, match });
  };

  pushPrimaryTarget(candidate.title);
  pushPrimaryTarget(stripEditionBonusSuffix(candidate.title));

  const expandedAliases = [
    ...collectTitleVariants(candidate.title).slice(1),
    ...expandAliasVariants(candidate.aliases),
  ];
  const aliasCandidates: {
    norm: string;
    match: string;
    nonLatin: boolean;
    hasBonusSuffix: boolean;
  }[] = [];
  for (const raw of expandedAliases) {
    const norm = normalizeTitle(raw);
    if (!norm || seen.has(norm)) continue;
    const match = buildFtsMatchQuery(norm);
    if (!match) continue;
    seen.add(norm);
    aliasCandidates.push({
      norm,
      match,
      nonLatin: hasNonLatinText(raw) || hasNonLatinText(norm),
      hasBonusSuffix: stripEditionBonusSuffix(raw) !== null,
    });
  }

  aliasCandidates.sort((a, b) => {
    if (a.nonLatin !== b.nonLatin) return a.nonLatin ? -1 : 1;
    if (a.hasBonusSuffix !== b.hasBonusSuffix) return a.hasBonusSuffix ? 1 : -1;
    return b.norm.length - a.norm.length;
  });

  for (const entry of aliasCandidates.slice(0, 3)) {
    targets.push({ norm: entry.norm, match: entry.match });
  }
  return targets;
}

function evaluateTursoCandidateRows(
  candidate: CanonicalIdentityCandidateInput,
  candTitleSet: ReadonlySet<string>,
  rows: readonly Record<string, unknown>[],
): CorroboratedCandidateEntry[] {
  const corroborated: CorroboratedCandidateEntry[] = [];
  const seenWorkIds = new Set<string>();
  for (const row of rows) {
    const mapped = tursoRowToMetadataWork(row);
    if (!mapped || seenWorkIds.has(mapped.workId)) continue;
    seenWorkIds.add(mapped.workId);

    const workTitleNorms = new Set(
      [mapped.canonicalWork.title, ...mapped.canonicalWork.aliases]
        .map((t) => normalizeTitle(t))
        .filter((t): t is string => Boolean(t)),
    );
    let distinctTitleHits = 0;
    for (const nt of candTitleSet) {
      if (workTitleNorms.has(nt)) distinctTitleHits += 1;
    }
    if (distinctTitleHits === 0) continue;

    const check = evaluateCanonicalCorroboration(
      candidate,
      mapped.canonicalWork,
      distinctTitleHits,
    );
    if (check.corroborated) {
      corroborated.push({
        workId: mapped.workId,
        externalId: mapped.canonicalWork.externalId,
        canonicalWork: mapped.canonicalWork,
        signals: check.signals,
        formatReconciled: check.formatReconciled,
        dominanceScore: computeDominanceScore(check.signals, distinctTitleHits),
      });
    }
  }
  return corroborated;
}

export async function resolveCanonicalWorkFromTurso(
  transport: TursoCanonicalTransport,
  namespace: string,
  candidate: CanonicalIdentityCandidateInput & { sourceId?: string; sourceMangaId?: string },
): Promise<CanonicalIdentityMatchResult> {
  if (!VALID_TURSO_NAMESPACE_RE.test(namespace)) {
    return { matched: false, reason: "invalid-namespace" };
  }

  const sid = candidate.sourceId?.trim().toLowerCase();
  const smid = candidate.sourceMangaId?.trim();
  if (sid && smid) {
    try {
      const [bindingRes] = await transport.execute([
        {
          sql: `SELECT w.work_id, w.external_id, w.title, w.aliases_json, w.authors_json, w.format, w.content_rating
            FROM "${namespace}source_bindings" b
            JOIN "${namespace}works" w ON w.work_id = b.work_id
            WHERE b.source_id = ? AND b.source_manga_id = ? AND w.provider = 'mangabaka'
            LIMIT 2`,
          args: [sid, smid],
        },
      ]);
      const bindingRows = bindingRes?.rows ?? [];
      if (bindingRows.length === 1) {
        const mapped = tursoRowToMetadataWork(bindingRows[0]);
        if (mapped) {
          return {
            matched: true,
            workId: mapped.workId,
            externalId: mapped.canonicalWork.externalId,
            canonicalWork: mapped.canonicalWork,
            confidence: "CONFIRMED",
            matchSignals: ["existing-source-binding"],
            formatReconciled: false,
          };
        }
      }
    } catch {
      return { matched: false, reason: "turso-lookup-error" };
    }
  }

  const normTitles = collectNormalizedCandidateTitles(candidate);
  if (normTitles.length === 0) {
    return { matched: false, reason: "empty-title" };
  }
  const candTitleSet = new Set(normTitles);

  const queryTitles = normTitles.slice(0, 12);
  const placeholders = queryTitles.map(() => "?").join(", ");
  let step1Rows: Record<string, unknown>[] = [];
  try {
    const [lookupRes] = await transport.execute([
      {
        sql: `SELECT work_id, external_id, title, aliases_json, authors_json, format, content_rating
          FROM "${namespace}works"
          WHERE normalized_title IN (${placeholders}) AND provider = 'mangabaka'
          LIMIT 48`,
        args: queryTitles,
      },
    ]);
    step1Rows = lookupRes?.rows ?? [];
  } catch {
    return { matched: false, reason: "turso-lookup-error" };
  }

  const step1Corroborated = evaluateTursoCandidateRows(candidate, candTitleSet, step1Rows);
  if (step1Corroborated.length > 0) {
    return finalizeCorroboratedMatch(step1Corroborated, candidate.title);
  }

  // Step 2: Run FTS5 across primary title + top 3 distinct aliases when Step 1 yields zero corroborated matches.
  let step2Rows: Record<string, unknown>[] = [];
  const ftsTargets = collectFtsSearchTargets(candidate);
  if (ftsTargets.length > 0) {
    const ftsSql = `SELECT w.work_id, w.external_id, w.title, w.aliases_json, w.authors_json, w.format, w.content_rating
      FROM "${namespace}works_fts" f
      JOIN "${namespace}works" w ON w.rowid = f.rowid
      WHERE "${namespace}works_fts" MATCH ? AND w.provider = 'mangabaka'
      ORDER BY CASE WHEN w.normalized_title = ? OR INSTR(w.norm_aliases_flat, ?) > 0 THEN 0 ELSE 1 END, bm25("${namespace}works_fts")
      LIMIT 64`;
    try {
      const ftsResults = await transport.execute(
        ftsTargets.map(({ norm, match }) => ({
          sql: ftsSql,
          args: [match, norm, `\x1f${norm}\x1f`],
        })),
      );
      step2Rows = ftsResults.flatMap((res) => res?.rows ?? []);
    } catch {
      step2Rows = [];
    }
  }

  if (step1Rows.length === 0 && step2Rows.length === 0) {
    return { matched: false, reason: "no-lookup-hit" };
  }

  const step2Corroborated = evaluateTursoCandidateRows(candidate, candTitleSet, step2Rows);
  return finalizeCorroboratedMatch(step2Corroborated, candidate.title);
}

/**
 * Resolves a source work against a read-only MangaBaka v2 SQLite database under Q10 rules.
 */
export function resolveCanonicalWorkFromSqlite(
  db: SqliteDatabaseLike,
  candidate: CanonicalIdentityCandidateInput,
): CanonicalIdentityMatchResult {
  const normTitles = collectNormalizedCandidateTitles(candidate);
  if (normTitles.length === 0) {
    return { matched: false, reason: "empty-title" };
  }

  const lookupStmt = db.prepare("SELECT work_id FROM lookup WHERE key = ? LIMIT 12");
  const getWorkStmt = db.prepare("SELECT id, payload FROM works WHERE id = ?");

  const hitsByWork = new Map<number, number>();
  for (const nt of normTitles) {
    for (const row of lookupStmt.all(`title:${nt}`)) {
      const wid = Number(row.work_id);
      if (Number.isSafeInteger(wid) && wid > 0) {
        hitsByWork.set(wid, (hitsByWork.get(wid) ?? 0) + 1);
      }
    }
  }

  if (hitsByWork.size === 0) {
    return { matched: false, reason: "no-lookup-hit" };
  }

  const corroborated: CorroboratedCandidateEntry[] = [];

  for (const [wid, hitCount] of hitsByWork.entries()) {
    const row = getWorkStmt.get(wid);
    if (!row) continue;
    let decoded: MetadataWork;
    try {
      const rawPayload =
        typeof row.payload === "string" || Buffer.isBuffer(row.payload)
          ? row.payload
          : ArrayBuffer.isView(row.payload)
            ? Buffer.from(row.payload.buffer, row.payload.byteOffset, row.payload.byteLength)
            : row.payload;
      decoded = decodeCatalogPayload(rawPayload);
    } catch {
      continue;
    }
    const check = evaluateCanonicalCorroboration(candidate, decoded, hitCount);
    if (check.corroborated) {
      corroborated.push({
        workId: `mangabaka:${decoded.externalId}`,
        externalId: decoded.externalId,
        canonicalWork: decoded,
        signals: check.signals,
        formatReconciled: check.formatReconciled,
        dominanceScore: computeDominanceScore(check.signals, hitCount),
      });
    }
  }

  return finalizeCorroboratedMatch(corroborated, candidate.title);
}

export interface MultiSourceCohortRecord {
  sourceId: string;
  sourceMangaId: string;
  strand: "latest" | "popular";
  observedAt: string;
  title: string;
  aliases?: readonly string[];
  authors?: readonly string[];
  format?: string | null;
  status?: string | null;
  contentRating?: ContentRating | null;
  coverUrl?: string | null;
  popularScore?: number | null;
  rawGenres?: readonly string[];
  fromDetailEndpoint: boolean;
  canonicalMatch?: {
    workId: string;
    externalId: number;
    title: string;
    aliases: readonly string[];
    authors: readonly string[];
    format: ComicFormat;
    contentRating: ContentRating;
  } | null;
  verifiedChapter?: {
    sourceChapterId: string;
    chapterNumber?: number | null;
    chapterLabel?: string | null;
    language?: string;
    publishedAt?: string | null;
    updatedAt?: string;
    pageCount: number;
  } | null;
}

/**
 * Converts a verified multi-source observation into a provenance-preserving `IncrementalSyncCandidate`.
 * Never copies unverified descriptions or elevates unproven content ratings.
 */
export function buildMultiSourceCandidate(
  record: MultiSourceCohortRecord,
): IncrementalSyncCandidate {
  const sid = record.sourceId.trim().toLowerCase();
  const taxonomy = resolveProviderTaxonomy({
    sourceId: sid,
    rawTags: record.rawGenres ?? [],
    fromDetailEndpoint: record.fromDetailEndpoint,
  });

  const taxonomyTerms: CatalogTaxonomySyncInput[] = [
    ...taxonomy.canonicalTerms.map((term) => ({
      termId: term.termId,
      label: term.label,
      category: term.category,
      sourceProvenance: sid,
    })),
    ...taxonomy.rawTerms.map((term) => ({
      termId: term.termId,
      label: term.label,
      category: "raw",
      sourceProvenance: sid,
    })),
  ];

  const match = record.canonicalMatch;
  const resolvedFormat: ComicFormat | "unknown" = match?.format
    ? match.format
    : formats.find((f) => f === String(record.format ?? "").trim().toLowerCase()) ?? "unknown";

  let resolvedRating: ContentRating = "unknown";
  if (match?.contentRating && ["safe", "suggestive", "erotica", "pornographic"].includes(match.contentRating)) {
    resolvedRating = match.contentRating;
  } else if (record.contentRating && ["safe", "suggestive", "erotica", "pornographic"].includes(record.contentRating)) {
    resolvedRating = record.contentRating;
  }
  const ratingRank: Record<ContentRating, number> = {
    safe: 0,
    unknown: 0,
    suggestive: 1,
    erotica: 2,
    pornographic: 3,
  };
  if (taxonomy.hasAdultWarningTag) {
    const tagRating: ContentRating = taxonomy.recommendedRating ?? "suggestive";
    if (ratingRank[tagRating] > ratingRank[resolvedRating]) {
      resolvedRating = tagRating;
    }
  }

  const normStatus = String(record.status ?? "").trim().toLowerCase();
  const resolvedStatus = statuses.has(normStatus) ? normStatus : undefined;

  const workId = match ? match.workId : `${sid}:${record.sourceMangaId}`;
  const provider = match ? "mangabaka" : sid;
  const title = match ? match.title : record.title.trim();
  const aliases = strings(
    [
      ...(match?.aliases ?? []),
      ...(record.aliases ?? [])
        .filter((v): v is string => typeof v === "string")
        .map(trimTrailingDelimiters),
    ],
    100,
  );
  const authors = strings(
    [...(match?.authors ?? []), ...(record.authors ?? [])]
      .filter((v): v is string => typeof v === "string")
      .map(trimTrailingDelimiters),
    20,
  );

  const chapter = record.verifiedChapter && record.verifiedChapter.pageCount > 0
    ? {
        sourceId: sid,
        sourceChapterId: record.verifiedChapter.sourceChapterId,
        chapterNumber: record.verifiedChapter.chapterNumber ?? undefined,
        chapterLabel: record.verifiedChapter.chapterLabel ?? undefined,
        language: record.verifiedChapter.language ?? (sid === "shinigami" || sid === "komiku-ii" || sid === "komiku" ? "id" : "en"),
        publishedAt: timestamp(record.verifiedChapter.publishedAt) ?? record.observedAt,
        updatedAt: timestamp(record.verifiedChapter.updatedAt) ?? record.observedAt,
      }
    : null;

  return {
    hasNewUpdate: record.strand === "latest",
    isHot: record.strand === "popular",
    work: {
      workId,
      provider,
      ...(match ? { externalId: match.externalId } : {}),
      title,
      aliases,
      authors,
      format: resolvedFormat,
      ...(resolvedStatus ? { status: resolvedStatus } : {}),
      contentRating: resolvedRating,
      ...(typeof record.coverUrl === "string" && record.coverUrl.startsWith("https://")
        ? { coverUrl: record.coverUrl }
        : {}),
      ...(typeof record.popularScore === "number" && Number.isFinite(record.popularScore)
        ? { popularScore: record.popularScore }
        : {}),
      chapterCount: chapter ? 1 : 0,
      ...(chapter?.publishedAt ? { latestChapterAt: chapter.publishedAt } : {}),
      ...(chapter?.chapterNumber !== undefined ? { latestChapterNum: chapter.chapterNumber } : {}),
      taxonomyKnown: taxonomy.taxonomyKnown,
      updatedAt: record.observedAt,
    },
    taxonomyTerms,
    bindings: chapter
      ? [
          {
            sourceId: sid,
            sourceMangaId: record.sourceMangaId,
            confidence: "CONFIRMED",
            titleMatchScore: match ? 1 : 0,
            lastSyncedAt: record.observedAt,
            isAvailable: true,
          },
        ]
      : [],
    chapters: chapter ? [chapter] : [],
  };
}
