import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import * as cheerio from "cheerio";
import { createServer } from "vite";
import { createReadOnlyTursoTransportFromEnv } from "./sync-turso-catalog.mjs";

const execFileAsync = promisify(execFile);

const DEFAULT_PREVIEW_ORIGIN = "https://yomirra-8oh8levp2-rzqllhs-projects.vercel.app";
const DEFAULT_CANONICAL_DB = "data/canonical/candidate-20261127/catalog.sqlite";
const DEFAULT_OUT = "artifacts/assessment-2026-12-01/evidence/final-multi-source-cohort.json";
const DEFAULT_PREVIEW_CACHE = "scratch/mangadex-preview-cohort.json";

const RATING_RANK = {
  unknown: 0,
  safe: 1,
  suggestive: 2,
  erotica: 3,
  pornographic: 4,
};

function mergeConservativeRating(a, b) {
  const ra = RATING_RANK[a] ?? 0;
  const rb = RATING_RANK[b] ?? 0;
  return ra >= rb ? (a ?? "unknown") : (b ?? "unknown");
}

const PLACEHOLDER_METADATA = new Set([
  "-",
  "--",
  "---",
  "?",
  "??",
  "field kosong",
  "kosong",
  "unknown",
  "n/a",
  "na",
  "none",
  "null",
  "tidak ada",
  "belum diketahui",
  "tba",
]);

function isPlaceholderMetadata(value) {
  return PLACEHOLDER_METADATA.has(value.normalize("NFKC").toLowerCase().trim());
}

function uniqueStrings(values, limit = 100) {
  const out = [];
  const seen = new Set();
  for (const v of values) {
    if (typeof v !== "string") continue;
    const t = v.trim();
    if (!t || isPlaceholderMetadata(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

function extractGenreNames(raw) {
  if (!Array.isArray(raw)) return [];
  const names = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) names.push(item.trim());
    else if (item && typeof item === "object") {
      const val = item.name ?? item.slug ?? item.title ?? item.label;
      if (typeof val === "string" && val.trim()) names.push(val.trim());
    }
  }
  return uniqueStrings(names, 50);
}

const PARENTHETICAL_NON_ALT_TAG_RE =
  /^(?:\d{4}|(?:19|20)\d{2}\s+(?:remake|reboot|version|edition)|(?:remake|colou?red?|warna|official(?:\s+(?:colou?red?|version|edition|translation))?|pre-?serialization|promo|pilot|one-?shot|anthology|reboot|raw|indo(?:nesia)?|bahasa\s+indonesia|manga|manhwa|manhua|webtoon|novel|light\s+novel|uncensored)(?:\s+(?:edition|version|ver\.?))?)$/i;

function trimTrailingDelimiters(raw) {
  return String(raw ?? "").trim().replace(/[,;]+$/g, "").trim();
}

export function extractParentheticalAltTitles(rawTitle) {
  if (typeof rawTitle !== "string") return [];
  const trimmed = rawTitle.trim();
  if (!trimmed) return [];

  const extracted = [];
  const seen = new Set();
  let stripped = trimmed;
  for (const match of trimmed.matchAll(/\(([^()]+)\)/g)) {
    const inner = trimTrailingDelimiters(match[1]);
    if (inner.length < 4 || PARENTHETICAL_NON_ALT_TAG_RE.test(inner) || isPlaceholderMetadata(inner)) continue;
    if (!seen.has(inner)) {
      seen.add(inner);
      extracted.push(inner);
    }
    stripped = stripped.replace(match[0], " ");
  }

  const base = trimTrailingDelimiters(stripped.replace(/\s+/g, " "));
  if (extracted.length > 0 && base.length >= 4 && base !== trimmed && !isPlaceholderMetadata(base) && !seen.has(base)) {
    extracted.push(base);
  }
  return extracted;
}

export function splitDelimitedValue(
  text,
  { splitCommas = false, splitLatinAliasCommas = false, includeParentheticals = false } = {},
) {
  const pattern = splitCommas ? /\s*[|;•·]\s*|\s+[\/+]\s+|,\s+/ : /\s*[|;•·]\s*|\s+[\/+]\s+/;
  const baseSegments = String(text ?? "")
    .split(pattern)
    .map(trimTrailingDelimiters)
    .filter((s) => s.length > 0 && !isPlaceholderMetadata(s));

  if (!splitLatinAliasCommas && !includeParentheticals) {
    return baseSegments;
  }

  const out = [];
  for (const seg of baseSegments) {
    out.push(seg);
    if (includeParentheticals) {
      for (const paren of extractParentheticalAltTitles(seg)) {
        out.push(paren);
      }
    }
    if (splitLatinAliasCommas && seg.includes(", ") && !/[^\u0000-\u024F\s.,:;!?'"()\-/]/.test(seg)) {
      const parts = seg
        .split(/,\s+/)
        .map(trimTrailingDelimiters)
        .filter((p) => p.length > 0 && !isPlaceholderMetadata(p));
      if (parts.length >= 2 && parts.every((p) => p.length >= 4)) {
        for (const part of parts) {
          out.push(part);
        }
      }
    }
  }
  return out;
}

export function extractStringList(raw, options = {}) {
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        out.push(...splitDelimitedValue(item, options));
      } else if (item && typeof item === "object") {
        const val = item.title ?? item.name ?? item.value;
        if (typeof val === "string" && val.trim()) out.push(...splitDelimitedValue(val, options));
      }
    }
    return uniqueStrings(out, 100);
  }
  if (typeof raw === "string" && raw.trim()) {
    return uniqueStrings(splitDelimitedValue(raw, options), 100);
  }
  return [];
}

async function fetchJson(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
        Accept: "application/json",
        ...headers,
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP_${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        ...headers,
      },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP_${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function mapConcurrent(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function normalizeShinigamiStatus(raw) {
  if (raw === 1 || raw === "1") return "ongoing";
  if (raw === 2 || raw === "2") return "completed";
  if (raw === 3 || raw === "3") return "hiatus";
  const s = String(raw ?? "").trim().toLowerCase();
  if (s.includes("ongoing")) return "ongoing";
  if (s.includes("completed")) return "completed";
  if (s.includes("hiatus")) return "hiatus";
  if (s.includes("cancel") || s.includes("drop")) return "cancelled";
  return undefined;
}

function normalizeGenericStatus(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return undefined;
  if (s.includes("ongoing") || s.includes("berjalan")) return "ongoing";
  if (s.includes("completed") || s.includes("tamat")) return "completed";
  if (s.includes("hiatus")) return "hiatus";
  if (s.includes("cancel") || s.includes("drop")) return "cancelled";
  return undefined;
}

function normalizeFormat(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "manga" || s === "manhwa" || s === "manhua") return s;
  return undefined;
}

async function resolveOptionalCanonical(helpers, canonicalCtx, payload) {
  if (canonicalCtx?.canonicalDb) {
    return helpers.resolveCanonicalWorkFromSqlite(canonicalCtx.canonicalDb, payload);
  }
  if (canonicalCtx?.tursoTransport && canonicalCtx?.tursoNamespace) {
    return helpers.resolveCanonicalWorkFromTurso(
      canonicalCtx.tursoTransport,
      canonicalCtx.tursoNamespace,
      payload,
    );
  }
  return { matched: false, reason: "canonical-db-unavailable" };
}

async function collectMangadexViaPreview({ previewOrigin, previewCachePath, refreshPreview, skipPreviewIfMissing = false, helpers, canonicalCtx }) {
  const observedAt = new Date().toISOString();
  const hasCache = existsSync(resolve(previewCachePath));
  if (!refreshPreview && skipPreviewIfMissing && !hasCache) {
    return {
      sourceId: "mangadex",
      transport: "skipped-no-preview-cache",
      observedAt,
      items: [],
    };
  }
  let useFresh = refreshPreview;
  if (!useFresh) {
    const info = await stat(previewCachePath).catch(() => null);
    if (!info || Date.now() - info.mtimeMs > 12 * 60 * 60_000) {
      useFresh = true;
    }
  }

  if (useFresh) {
    await mkdir(dirname(previewCachePath), { recursive: true });
    await execFileAsync(
      "pwsh",
      [
        "-NoProfile",
        "-File",
        resolve("scripts/collect-catalog-preview-cohort.ps1"),
        "-Preview",
        previewOrigin,
        "-Out",
        resolve(previewCachePath),
        "-Limit",
        "24",
      ],
      { timeout: 360_000 },
    );
  }

  const rawText = (await readFile(previewCachePath, "utf8")).replace(/^\uFEFF/, "");
  const payload = JSON.parse(rawText);
  const attempts = Array.isArray(payload.attempts) ? payload.attempts : [];
  const records = Array.isArray(payload.records) ? payload.records : [];
  const byId = new Map(records.map((r) => [r.id, r]));
  const items = [];

  for (let i = 0; i < attempts.length; i++) {
    const att = attempts[i];
    const rec = att.id ? byId.get(att.id) : undefined;
    if (!rec) {
      const fallbackId = att.id ?? `unlisted-${att.strand ?? "unknown"}-${i}`;
      items.push({
        sourceId: "mangadex",
        sourceMangaId: fallbackId,
        strand: att.strand === "popular" ? "popular" : "latest",
        observedAt: payload.observedAt ?? observedAt,
        observationOutcome: att.result ?? "unverified-listing",
        canonicalMatch: null,
        canonicalResolutionReason: "skipped-unverified",
        candidate: helpers.buildMultiSourceCandidate({
          sourceId: "mangadex",
          sourceMangaId: fallbackId,
          strand: att.strand === "popular" ? "popular" : "latest",
          observedAt: payload.observedAt ?? observedAt,
          title: `MangaDex ${fallbackId}`,
          rawGenres: [],
          fromDetailEndpoint: false,
          verifiedChapter: null,
        }),
      });
      continue;
    }

    const aliases = uniqueStrings([
      ...extractParentheticalAltTitles(rec.title),
      ...extractStringList(rec.aliases, { splitLatinAliasCommas: true, includeParentheticals: true }),
    ], 100);
    const authors = extractStringList(rec.author);
    const format = normalizeFormat(rec.format);
    const canonical = await resolveOptionalCanonical(helpers, canonicalCtx, {
      sourceId: "mangadex",
      sourceMangaId: rec.id,
      title: rec.title,
      aliases,
      authors,
      format,
    });
    const firstCh = Array.isArray(rec.chapters) && rec.chapters.length > 0 ? rec.chapters[0] : null;
    const verifiedChapter = firstCh && Number(firstCh.pageCount) > 0
      ? {
          sourceChapterId: firstCh.id,
          chapterNumber: firstCh.chapterNumber != null ? Number(firstCh.chapterNumber) : undefined,
          language: firstCh.language ?? "en",
          publishedAt: firstCh.date,
          updatedAt: firstCh.date,
          pageCount: Number(firstCh.pageCount),
        }
      : null;

    const candidate = helpers.buildMultiSourceCandidate({
      sourceId: "mangadex",
      sourceMangaId: rec.id,
      strand: rec.strand === "popular" ? "popular" : "latest",
      observedAt: payload.observedAt ?? observedAt,
      title: rec.title,
      aliases,
      authors,
      format: format ?? null,
      status: normalizeGenericStatus(rec.status) ?? null,
      contentRating: rec.contentRating ?? null,
      rawGenres: extractGenreNames(rec.genres),
      fromDetailEndpoint: true,
      canonicalMatch: canonical.matched
        ? {
            workId: canonical.workId,
            externalId: canonical.externalId,
            title: canonical.canonicalWork.title,
            aliases: canonical.canonicalWork.aliases,
            authors: canonical.canonicalWork.authors,
            format: canonical.canonicalWork.format,
            contentRating: canonical.canonicalWork.contentRating,
          }
        : null,
      verifiedChapter,
    });

    items.push({
      sourceId: "mangadex",
      sourceMangaId: rec.id,
      strand: rec.strand === "popular" ? "popular" : "latest",
      observedAt: payload.observedAt ?? observedAt,
      observationOutcome: att.result ?? (verifiedChapter ? "readable" : "no-verified-pages"),
      canonicalMatch: canonical.matched
        ? { workId: canonical.workId, signals: canonical.matchSignals, formatReconciled: canonical.formatReconciled }
        : null,
      canonicalResolutionReason: canonical.matched ? "matched" : canonical.reason,
      candidate,
    });
  }

  return {
    sourceId: "mangadex",
    transport: "authorized-vercel-preview-adapter",
    observedAt: payload.observedAt ?? observedAt,
    sampledTarget: 24,
    items,
  };
}

export async function isolateCollector(sourceId, transport, fn) {
  try {
    return await fn();
  } catch (err) {
    return {
      sourceId,
      transport,
      observedAt: new Date().toISOString(),
      sampledTarget: 0,
      items: [],
      providerError: err instanceof Error ? err.message : String(err ?? "UPSTREAM_UNAVAILABLE"),
    };
  }
}

async function collectShinigami({ helpers, canonicalCtx }) {
  const base = "https://api.shinigami.io";
  const observedAt = new Date().toISOString();
  const [latestResult, popularResult] = await Promise.allSettled([
    fetchJson(`${base}/v1/manga/list?offset=0&limit=24&sort=latest`),
    fetchJson(`${base}/v1/manga/list?offset=0&limit=24&sort=popularity`),
  ]);
  if (latestResult.status === "rejected" && popularResult.status === "rejected") {
    const errMsg =
      latestResult.reason instanceof Error
        ? latestResult.reason.message
        : String(latestResult.reason ?? "UPSTREAM_UNAVAILABLE");
    return {
      sourceId: "shinigami",
      transport: "direct-https",
      observedAt,
      sampledTarget: 28,
      items: [],
      providerError: errMsg,
    };
  }
  const latestRes = latestResult.status === "fulfilled" ? latestResult.value : null;
  const popularRes = popularResult.status === "fulfilled" ? popularResult.value : null;

  const seen = new Set();
  const cohort = [];
  for (const raw of Array.isArray(latestRes?.data) ? latestRes.data : []) {
    if (!raw?.manga_id || seen.has(raw.manga_id)) continue;
    seen.add(raw.manga_id);
    cohort.push({ raw, strand: "latest" });
    if (cohort.filter((c) => c.strand === "latest").length >= 14) break;
  }
  for (const raw of Array.isArray(popularRes?.data) ? popularRes.data : []) {
    if (!raw?.manga_id || seen.has(raw.manga_id)) continue;
    seen.add(raw.manga_id);
    cohort.push({ raw, strand: "popular" });
    if (cohort.filter((c) => c.strand === "popular").length >= 14) break;
  }

  const items = await mapConcurrent(cohort, 4, async ({ raw, strand }) => {
    const id = String(raw.manga_id);
    let detail = null;
    let outcome = "ok";
    try {
      const detailRes = await fetchJson(`${base}/v1/manga/detail/${encodeURIComponent(id)}`);
      detail = detailRes?.data ?? null;
      if (!detail) outcome = "detail-empty";
    } catch (err) {
      outcome = `detail-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const fromDetail = Boolean(detail);
    const merged = { ...raw, ...(detail ?? {}) };
    const title = String(merged.title ?? id).trim();
    const aliases = uniqueStrings([
      ...extractParentheticalAltTitles(title),
      ...extractStringList([
        ...(Array.isArray(merged.alternative_titles) ? merged.alternative_titles : []),
        merged.alternative_title,
        merged.alt_title,
        ...(Array.isArray(merged.taxonomy?.Alternative) ? merged.taxonomy.Alternative : []),
      ], { splitLatinAliasCommas: true, includeParentheticals: true }),
    ], 100);
    const authors = extractStringList([
      merged.author,
      ...(Array.isArray(merged.taxonomy?.Author) ? merged.taxonomy.Author : []),
    ], { splitCommas: true });
    const format = normalizeFormat(
      merged.taxonomy?.Format?.[0]?.name ??
        merged.taxonomy?.Format?.[0]?.slug ??
        merged.taxonomy?.Type?.[0]?.name ??
        merged.type,
    );
    const rawGenres = extractGenreNames(
      detail?.genres?.length
        ? detail.genres
        : detail?.taxonomy?.Genre?.length
          ? detail.taxonomy.Genre
          : raw.taxonomy?.Genre,
    );
    const canonical = await resolveOptionalCanonical(helpers, canonicalCtx, {
      sourceId: "shinigami",
      sourceMangaId: id,
      title,
      aliases,
      authors,
      format,
    });

    let verifiedChapter = null;
    try {
      const chRes = await fetchJson(`${base}/v1/chapter/${encodeURIComponent(id)}/list?limit=20`);
      const chList = Array.isArray(chRes?.data) ? chRes.data : [];
      const firstCh = chList.find((c) => c?.chapter_id);
      if (firstCh) {
        const pgRes = await fetchJson(`${base}/v1/chapter/detail/${encodeURIComponent(firstCh.chapter_id)}`);
        const pages = pgRes?.data?.chapter?.data;
        if (Array.isArray(pages) && pages.length > 0 && pgRes?.data?.base_url) {
          verifiedChapter = {
            sourceChapterId: String(firstCh.chapter_id),
            chapterNumber:
              firstCh.chapter_number != null && Number.isFinite(Number(firstCh.chapter_number))
                ? Number(firstCh.chapter_number)
                : undefined,
            chapterLabel: firstCh.chapter_title ? String(firstCh.chapter_title) : undefined,
            language: "id",
            publishedAt: firstCh.release_date ?? raw.latest_chapter_time ?? observedAt,
            updatedAt: firstCh.release_date ?? raw.latest_chapter_time ?? observedAt,
            pageCount: pages.length,
          };
          outcome = "readable";
        } else if (outcome === "ok") {
          outcome = "empty-pages";
        }
      } else if (outcome === "ok") {
        outcome = "no-chapters";
      }
    } catch (err) {
      outcome = `chapter-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const coverUrl =
      typeof (merged.cover_portrait_url || merged.cover_image_url) === "string"
        ? merged.cover_portrait_url || merged.cover_image_url
        : undefined;
    const popularScore =
      typeof merged.popularity === "number"
        ? merged.popularity
        : typeof merged.view_count === "number"
          ? merged.view_count
          : undefined;

    const candidate = helpers.buildMultiSourceCandidate({
      sourceId: "shinigami",
      sourceMangaId: id,
      strand,
      observedAt,
      title,
      aliases,
      authors,
      format: format ?? null,
      status: normalizeShinigamiStatus(merged.status) ?? null,
      contentRating: null,
      coverUrl,
      popularScore,
      rawGenres,
      fromDetailEndpoint: fromDetail,
      canonicalMatch: canonical.matched
        ? {
            workId: canonical.workId,
            externalId: canonical.externalId,
            title: canonical.canonicalWork.title,
            aliases: canonical.canonicalWork.aliases,
            authors: canonical.canonicalWork.authors,
            format: canonical.canonicalWork.format,
            contentRating: canonical.canonicalWork.contentRating,
          }
        : null,
      verifiedChapter,
    });

    return {
      sourceId: "shinigami",
      sourceMangaId: id,
      strand,
      observedAt,
      observationOutcome: outcome,
      canonicalMatch: canonical.matched
        ? { workId: canonical.workId, signals: canonical.matchSignals, formatReconciled: canonical.formatReconciled }
        : null,
      canonicalResolutionReason: canonical.matched ? "matched" : canonical.reason,
      candidate,
    };
  });

  return {
    sourceId: "shinigami",
    transport: "direct-https",
    observedAt,
    sampledTarget: 28,
    items,
  };
}

async function collectAsuraScans({ helpers, canonicalCtx }) {
  const base = "https://api.asurascans.com/api";
  const observedAt = new Date().toISOString();
  const [latestResult, popularResult] = await Promise.allSettled([
    fetchJson(`${base}/series?page=1&order=update`),
    fetchJson(`${base}/series?page=1&order=popular`),
  ]);
  if (latestResult.status === "rejected" && popularResult.status === "rejected") {
    const errMsg =
      latestResult.reason instanceof Error
        ? latestResult.reason.message
        : String(latestResult.reason ?? "UPSTREAM_UNAVAILABLE");
    return {
      sourceId: "asurascans",
      transport: "direct-https",
      observedAt,
      sampledTarget: 24,
      items: [],
      providerError: errMsg,
    };
  }
  const latestRes = latestResult.status === "fulfilled" ? latestResult.value : null;
  const popularRes = popularResult.status === "fulfilled" ? popularResult.value : null;

  const seen = new Set();
  const cohort = [];
  for (const raw of Array.isArray(latestRes?.data) ? latestRes.data : []) {
    if (!raw?.slug || seen.has(raw.slug)) continue;
    seen.add(raw.slug);
    cohort.push({ raw, strand: "latest" });
    if (cohort.filter((c) => c.strand === "latest").length >= 12) break;
  }
  for (const raw of Array.isArray(popularRes?.data) ? popularRes.data : []) {
    if (!raw?.slug || seen.has(raw.slug)) continue;
    seen.add(raw.slug);
    cohort.push({ raw, strand: "popular" });
    if (cohort.filter((c) => c.strand === "popular").length >= 12) break;
  }

  const items = await mapConcurrent(cohort, 4, async ({ raw, strand }) => {
    const slug = String(raw.slug);
    let detail = null;
    let outcome = "ok";
    try {
      const detailRes = await fetchJson(`${base}/series/${encodeURIComponent(slug)}`);
      detail = detailRes?.data?.series ?? detailRes?.series ?? null;
      if (!detail) outcome = "detail-empty";
    } catch (err) {
      outcome = `detail-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const fromDetail = Boolean(detail);
    // Preserve listing fields (`author`, `alt_titles`, `rating`, `popularity_rank`) while adding detail genres & `alternative_titles`.
    const merged = { ...raw, ...(detail ?? {}) };
    const title = String(merged.title ?? slug).trim();
    const aliases = uniqueStrings([
      ...extractParentheticalAltTitles(title),
      ...extractStringList([
        ...(Array.isArray(raw.alt_titles) ? raw.alt_titles : []),
        ...(Array.isArray(detail?.alternative_titles) ? detail.alternative_titles : []),
        detail?.alt_titles,
      ], { splitLatinAliasCommas: true, includeParentheticals: true }),
    ], 100);
    const authors = extractStringList([raw.author, detail?.author], { splitCommas: true });
    const format = normalizeFormat(merged.type);
    const rawGenres = extractGenreNames(detail?.genres?.length ? detail.genres : raw.genres);
    const canonical = await resolveOptionalCanonical(helpers, canonicalCtx, {
      sourceId: "asurascans",
      sourceMangaId: slug,
      title,
      aliases,
      authors,
      format,
    });

    let verifiedChapter = null;
    try {
      const chRes = await fetchJson(`${base}/series/${encodeURIComponent(slug)}/chapters`);
      const chList = Array.isArray(chRes?.data) ? chRes.data : [];
      const unlocked = chList.filter((c) => {
        if (!c || c.is_locked || c.is_premium) return false;
        if (c.early_access_until) {
          const t = Date.parse(c.early_access_until);
          if (Number.isFinite(t) && t > Date.now()) return false;
        }
        return true;
      });
      const firstCh = unlocked[0];
      if (firstCh) {
        const chParam = firstCh.slug || (firstCh.number != null ? String(firstCh.number) : String(firstCh.id));
        const pgRes = await fetchJson(
          `${base}/series/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chParam)}`,
        );
        const pages = pgRes?.data?.chapter?.pages;
        if (pgRes?.data?.is_locked !== true && Array.isArray(pages) && pages.length > 0) {
          verifiedChapter = {
            sourceChapterId: `${slug}::${chParam}`,
            chapterNumber:
              firstCh.number != null && Number.isFinite(Number(firstCh.number)) ? Number(firstCh.number) : undefined,
            chapterLabel: firstCh.number != null ? `Chapter ${firstCh.number}` : chParam,
            language: "en",
            publishedAt: firstCh.published_at ?? firstCh.created_at ?? observedAt,
            updatedAt: firstCh.published_at ?? firstCh.created_at ?? observedAt,
            pageCount: pages.length,
          };
          outcome = "readable";
        } else if (outcome === "ok") {
          outcome = pgRes?.data?.is_locked ? "locked-chapter" : "empty-pages";
        }
      } else if (outcome === "ok") {
        outcome = chList.length > 0 ? "all-chapters-locked" : "no-chapters";
      }
    } catch (err) {
      outcome = `chapter-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const popularScore =
      typeof raw.popularity_rank === "number" && raw.popularity_rank > 0
        ? Math.max(0, 10000 - raw.popularity_rank)
        : undefined;

    const candidate = helpers.buildMultiSourceCandidate({
      sourceId: "asurascans",
      sourceMangaId: slug,
      strand,
      observedAt,
      title,
      aliases,
      authors,
      format: format ?? null,
      status: normalizeGenericStatus(merged.status) ?? null,
      contentRating: null,
      coverUrl: typeof merged.cover === "string" ? merged.cover : undefined,
      popularScore,
      rawGenres,
      fromDetailEndpoint: fromDetail,
      canonicalMatch: canonical.matched
        ? {
            workId: canonical.workId,
            externalId: canonical.externalId,
            title: canonical.canonicalWork.title,
            aliases: canonical.canonicalWork.aliases,
            authors: canonical.canonicalWork.authors,
            format: canonical.canonicalWork.format,
            contentRating: canonical.canonicalWork.contentRating,
          }
        : null,
      verifiedChapter,
    });

    return {
      sourceId: "asurascans",
      sourceMangaId: slug,
      strand,
      observedAt,
      observationOutcome: outcome,
      canonicalMatch: canonical.matched
        ? { workId: canonical.workId, signals: canonical.matchSignals, formatReconciled: canonical.formatReconciled }
        : null,
      canonicalResolutionReason: canonical.matched ? "matched" : canonical.reason,
      candidate,
    };
  });

  return {
    sourceId: "asurascans",
    transport: "direct-https",
    observedAt,
    sampledTarget: 24,
    items,
  };
}

async function collectKomikuII({ helpers, canonicalCtx }) {
  const base = "https://01.komiku.asia/api/v2";
  const observedAt = new Date().toISOString();
  const [p1Result, p2Result] = await Promise.allSettled([
    fetchJson(`${base}/comics?page=1`),
    fetchJson(`${base}/comics?page=2`),
  ]);
  if (p1Result.status === "rejected" && p2Result.status === "rejected") {
    const errMsg =
      p1Result.reason instanceof Error
        ? p1Result.reason.message
        : String(p1Result.reason ?? "UPSTREAM_UNAVAILABLE");
    return {
      sourceId: "komiku-ii",
      transport: "direct-https",
      observedAt,
      sampledTarget: 24,
      items: [],
      providerError: errMsg,
    };
  }
  const p1 = p1Result.status === "fulfilled" ? p1Result.value : null;
  const p2 = p2Result.status === "fulfilled" ? p2Result.value : null;

  const seen = new Set();
  const cohort = [];
  for (const raw of [
    ...(Array.isArray(p1?.items) ? p1.items : []),
    ...(Array.isArray(p2?.items) ? p2.items : []),
  ]) {
    if (!raw?.id || !raw?.slug) continue;
    const compoundId = `${raw.id}::${String(raw.slug).trim()}`;
    if (seen.has(compoundId)) continue;
    seen.add(compoundId);
    cohort.push({ raw, compoundId, comicId: Number(raw.id), slug: String(raw.slug).trim(), strand: "latest" });
    if (cohort.length >= 24) break;
  }

  const items = await mapConcurrent(cohort, 4, async ({ raw, compoundId, comicId, slug, strand }) => {
    let detail = null;
    let outcome = "ok";
    try {
      detail = await fetchJson(`${base}/comics/${encodeURIComponent(slug)}`);
      if (!detail || !detail.title) outcome = "detail-empty";
    } catch (err) {
      outcome = `detail-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const fromDetail = Boolean(detail && detail.title);
    const merged = { ...raw, ...(detail ?? {}) };
    const title = String(merged.title ?? slug).trim();
    const aliases = uniqueStrings([
      ...extractParentheticalAltTitles(title),
      ...extractStringList([merged.alt, detail?.alt], { splitLatinAliasCommas: true, includeParentheticals: true }),
    ], 100);
    const authors = extractStringList([merged.author, merged.artist], { splitCommas: true });
    const format = normalizeFormat(merged.type);
    const rawGenres = extractGenreNames(detail?.genres?.length ? detail.genres : raw.genres);
    const canonical = await resolveOptionalCanonical(helpers, canonicalCtx, {
      sourceId: "komiku-ii",
      sourceMangaId: compoundId,
      title,
      aliases,
      authors,
      format,
    });

    let verifiedChapter = null;
    try {
      const chapters = await fetchJson(`${base}/comics/${comicId}/chapters`);
      const chList = Array.isArray(chapters) ? chapters : [];
      const firstCh = chList.find((c) => c?.id);
      if (firstCh) {
        const pgRes = await fetchJson(`${base}/comics/${comicId}/chapters/id/${firstCh.id}`);
        const pages = pgRes?.pages;
        if (Array.isArray(pages) && pages.length > 0) {
          verifiedChapter = {
            sourceChapterId: `${comicId}::${firstCh.id}`,
            chapterNumber:
              firstCh.n != null && Number.isFinite(Number(firstCh.n)) ? Number(firstCh.n) : undefined,
            chapterLabel: firstCh.title ? String(firstCh.title) : `Chapter ${firstCh.n}`,
            language: "id",
            publishedAt: firstCh.releasedAt ? new Date(firstCh.releasedAt).toISOString() : observedAt,
            updatedAt: firstCh.releasedAt ? new Date(firstCh.releasedAt).toISOString() : observedAt,
            pageCount: pages.length,
          };
          outcome = "readable";
        } else if (outcome === "ok") {
          outcome = "empty-pages";
        }
      } else if (outcome === "ok") {
        outcome = "no-chapters";
      }
    } catch (err) {
      outcome = `chapter-error:${err instanceof Error ? err.message : String(err)}`;
    }

    const candidate = helpers.buildMultiSourceCandidate({
      sourceId: "komiku-ii",
      sourceMangaId: compoundId,
      strand,
      observedAt,
      title,
      aliases,
      authors,
      format: format ?? null,
      status: normalizeGenericStatus(merged.status) ?? null,
      contentRating: null,
      coverUrl: typeof merged.coverUrl === "string" ? merged.coverUrl : undefined,
      rawGenres,
      fromDetailEndpoint: fromDetail,
      canonicalMatch: canonical.matched
        ? {
            workId: canonical.workId,
            externalId: canonical.externalId,
            title: canonical.canonicalWork.title,
            aliases: canonical.canonicalWork.aliases,
            authors: canonical.canonicalWork.authors,
            format: canonical.canonicalWork.format,
            contentRating: canonical.canonicalWork.contentRating,
          }
        : null,
      verifiedChapter,
    });

    return {
      sourceId: "komiku-ii",
      sourceMangaId: compoundId,
      strand,
      observedAt,
      observationOutcome: outcome,
      canonicalMatch: canonical.matched
        ? { workId: canonical.workId, signals: canonical.matchSignals, formatReconciled: canonical.formatReconciled }
        : null,
      canonicalResolutionReason: canonical.matched ? "matched" : canonical.reason,
      candidate,
    };
  });

  return {
    sourceId: "komiku-ii",
    transport: "direct-https",
    observedAt,
    sampledTarget: 24,
    items,
  };
}

function extractKomikuCoverUrl($img) {
  if (!$img || !$img.length) return "";
  const rawSrc = $img.attr("src") || "";
  const rawDataSrc =
    $img.attr("data-src") ||
    $img.attr("data-lazy-src") ||
    $img.attr("data-original") ||
    $img.attr("lazy-src") ||
    "";
  const url =
    rawDataSrc && (!rawSrc || rawSrc.includes("lazy.jpg") || rawSrc.includes("placeholder"))
      ? rawDataSrc
      : rawSrc || rawDataSrc;
  return url.startsWith("//") ? `https:${url}` : url;
}

function parseKomikuMangaList(html, baseUrl = "https://komiku.org") {
  const $ = cheerio.load(html);
  const mangas = [];
  const seenIds = new Set();

  $(".bge, .ls4j, .ls12v, .ls4, .ls12, .bmaster, .manga-card, div[class*='ls'], article").each((_, el) => {
    const $el = $(el);
    const title =
      $el.find("h4 a, h3 a").first().text().trim() ||
      $el.find("h4, h3").first().text().trim() ||
      $el.find("a[href*='/manga/'], a[href*='/komik/']").text().trim() ||
      $el.find("img").attr("alt")?.replace(/^baca\s+/i, "").trim() ||
      "";
    const a = $el.find("h4 a, h3 a, .kan a:has(h3), .bgei a, a[href*='/manga/'], a[href*='/komik/']").first();
    const href = a.attr("href") || "";
    const coverUrl = extractKomikuCoverUrl($el.find("img").first());

    if (href && title && (href.includes("/manga/") || href.includes("/komik/"))) {
      let id = "";
      try {
        const link = new URL(href, baseUrl);
        if (["komiku.org", "api.komiku.org"].includes(link.hostname)) {
          id = link.pathname.match(/^\/(?:manga|komik)\/([^/]+)\/?$/i)?.[1] ?? "";
        }
      } catch {
        // Ignore invalid links in upstream HTML.
      }
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        mangas.push({ id, title, coverUrl });
      }
    }
  });

  if (mangas.length === 0) {
    $("h4 a[href*='/manga/'], h4 a[href*='/komik/']").each((_, el) => {
      const href = $(el).attr("href");
      const title = $(el).text().trim() || $(el).attr("title") || "";
      if (href && title) {
        const id = href
          .replace(/https?:\/\/komiku\.org/g, "")
          .replace(/^\/manga\//, "")
          .replace(/^\/komik\//, "")
          .replace(/\//g, "");
        if (id && !seenIds.has(id)) {
          seenIds.add(id);
          mangas.push({ id, title, coverUrl: "" });
        }
      }
    });
  }

  return mangas;
}

function safeKomikuDate(raw, fallbackIso) {
  const text = String(raw ?? "").trim();
  if (!text) return fallbackIso;
  const ddmmyyyy = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (ddmmyyyy) {
    const iso = `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, "0")}-${ddmmyyyy[1].padStart(2, "0")}T00:00:00.000Z`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms <= Date.now()) return new Date(ms).toISOString();
  }
  const ms = Date.parse(text);
  if (Number.isFinite(ms) && ms <= Date.now()) return new Date(ms).toISOString();
  return fallbackIso;
}

async function collectKomiku({ helpers, canonicalCtx }) {
  const catalogOrigin = "https://api.komiku.org";
  const readerOrigin = "https://komiku.org";
  const observedAt = new Date().toISOString();
  const catalogHeaders = { "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7" };
  const readerHeaders = { Referer: "https://komiku.org/" };

  const [latestResult, popularResult] = await Promise.allSettled([
    fetchText(`${catalogOrigin}/manga?orderby=modified`, catalogHeaders),
    fetchText(`${catalogOrigin}/other/hot/?orderby=meta_value_num`, catalogHeaders),
  ]);

  if (latestResult.status === "rejected" && popularResult.status === "rejected") {
    const errMsg =
      latestResult.reason instanceof Error ? latestResult.reason.message : String(latestResult.reason ?? "UPSTREAM_UNAVAILABLE");
    return {
      sourceId: "komiku",
      transport: "direct-https-html",
      observedAt,
      sampledTarget: 20,
      items: [],
      providerError: errMsg,
    };
  }

  const latestList = latestResult.status === "fulfilled" ? parseKomikuMangaList(latestResult.value, readerOrigin) : [];
  const popularList = popularResult.status === "fulfilled" ? parseKomikuMangaList(popularResult.value, readerOrigin) : [];

  const seen = new Set();
  const cohort = [];
  for (const raw of latestList) {
    if (!raw?.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    cohort.push({ raw, strand: "latest" });
    if (cohort.length >= 10) break;
  }
  for (const raw of popularList) {
    if (!raw?.id || seen.has(raw.id)) continue;
    seen.add(raw.id);
    cohort.push({ raw, strand: "popular" });
    if (cohort.length >= 20) break;
  }

  const items = await mapConcurrent(cohort, 4, async ({ raw, strand }) => {
    const slug = String(raw.id);
    let detailHtml = "";
    let outcome = "ok";
    try {
      detailHtml = await fetchText(`${readerOrigin}/manga/${encodeURIComponent(slug)}/`, readerHeaders);
      if (!detailHtml) outcome = "detail-empty";
    } catch (err) {
      outcome = `detail-error:${err instanceof Error ? err.message : String(err)}`;
    }

    let title = String(raw.title ?? slug).trim();
    let coverUrl = raw.coverUrl || undefined;
    let rawAuthors = [];
    let rawAltTitles = [];
    let status;
    let format;
    let rawGenres = [];
    let firstCh = null;
    let fromDetail = false;

    if (detailHtml) {
      const $ = cheerio.load(detailHtml);
      const h1Title = $("h1").first().text().replace(/^Komik\s+/i, "").trim();
      if (h1Title) {
        title = h1Title;
        fromDetail = true;
      }
      const detCover = extractKomikuCoverUrl($(".thumb img, .ims img, img[itemprop='image']").first());
      if (detCover) coverUrl = detCover;

      $(".inftable tr, .table tr, table.tb tr").each((_, el) => {
        const label = $(el).find("td").first().text().trim().toLowerCase();
        const val = $(el).find("td").last().text().trim();
        if (!val) return;
        if (label.includes("pengarang") || label.includes("author")) rawAuthors.push(val);
        if (label.includes("alternatif") || label.includes("alternative") || label.includes("judul indonesia")) {
          rawAltTitles.push(val);
        }
        if (label.includes("judul") && !label.includes("alternatif") && val !== title) {
          rawAltTitles.push(val);
        }
        if (label.includes("status")) status = normalizeGenericStatus(val);
        if (label.includes("jenis") || label.includes("type") || label.includes("tipe")) format = normalizeFormat(val);
      });

      const genreSet = new Set();
      $(".genre li a, .genre a, ul.genre a").each((_, el) => {
        const g = $(el).text().trim();
        if (g && !genreSet.has(g)) genreSet.add(g);
      });
      rawGenres = uniqueStrings([...genreSet], 50);

      const chSeen = new Set();
      $("#Daftar_Chapter td.judulseries a, .ls25 a, a[href*='/ch/']").each((_, el) => {
        if (firstCh) return;
        const $a = $(el);
        const chTitle = $a.text().trim();
        const href = $a.attr("href") || "";
        const chapterId = href
          .replace(/https?:\/\/komiku\.org/g, "")
          .replace(/^\/ch\//, "")
          .replace(/^\/+|\/+$/g, "");
        if (!chapterId || chSeen.has(chapterId)) return;
        chSeen.add(chapterId);
        const date = $a.closest("tr").find(".tgl").text().trim();
        const match = chTitle.match(/Chapter\s*([\d\.]+)/i) || chTitle.match(/Ch\.\s*([\d\.]+)/i);
        firstCh = {
          id: chapterId,
          number: match && Number.isFinite(Number(match[1])) ? Number(match[1]) : undefined,
          title: chTitle || undefined,
          date,
        };
      });
    }

    const aliases = uniqueStrings([
      ...extractParentheticalAltTitles(title),
      ...extractStringList(rawAltTitles, { splitLatinAliasCommas: true, includeParentheticals: true }),
    ], 100);
    const authors = extractStringList(rawAuthors, { splitCommas: true });

    const canonical = await resolveOptionalCanonical(helpers, canonicalCtx, {
      sourceId: "komiku",
      sourceMangaId: slug,
      title,
      aliases,
      authors,
      format,
    });

    let verifiedChapter = null;
    if (firstCh) {
      try {
        const chHtml = await fetchText(`${readerOrigin}/ch/${encodeURIComponent(firstCh.id)}/`, readerHeaders);
        const $ch = cheerio.load(chHtml);
        const pageUrls = new Set();
        $ch("#Baca_Komik img, #baca_komik img, .baca-komik img, #pembaca img").each((_, el) => {
          if ($ch(el).parent().is("a")) return;
          let src = $ch(el).attr("data-src") || $ch(el).attr("lazy-src") || $ch(el).attr("src") || "";
          src = src.trim();
          if (!src || src.includes(".gif")) return;
          if (src.startsWith("//")) src = `https:${src}`;
          pageUrls.add(src);
        });
        if (pageUrls.size > 0) {
          const chDate = safeKomikuDate(firstCh.date, observedAt);
          verifiedChapter = {
            sourceChapterId: firstCh.id,
            chapterNumber: firstCh.number,
            chapterLabel: firstCh.title,
            language: "id",
            publishedAt: chDate,
            updatedAt: chDate,
            pageCount: pageUrls.size,
          };
          outcome = "readable";
        } else if (outcome === "ok") {
          outcome = "empty-pages";
        }
      } catch (err) {
        outcome = `chapter-error:${err instanceof Error ? err.message : String(err)}`;
      }
    } else if (outcome === "ok") {
      outcome = "no-chapters";
    }

    // Never fabricate contentRating; pass null unless canonical match resolves it.
    const candidate = helpers.buildMultiSourceCandidate({
      sourceId: "komiku",
      sourceMangaId: slug,
      strand,
      observedAt,
      title,
      aliases,
      authors,
      format: format ?? null,
      status: status ?? null,
      contentRating: null,
      coverUrl,
      rawGenres,
      fromDetailEndpoint: fromDetail,
      canonicalMatch: canonical.matched
        ? {
            workId: canonical.workId,
            externalId: canonical.externalId,
            title: canonical.canonicalWork.title,
            aliases: canonical.canonicalWork.aliases,
            authors: canonical.canonicalWork.authors,
            format: canonical.canonicalWork.format,
            contentRating: canonical.canonicalWork.contentRating,
          }
        : null,
      verifiedChapter,
    });

    return {
      sourceId: "komiku",
      sourceMangaId: slug,
      strand,
      observedAt,
      observationOutcome: outcome,
      canonicalMatch: canonical.matched
        ? { workId: canonical.workId, signals: canonical.matchSignals, formatReconciled: canonical.formatReconciled }
        : null,
      canonicalResolutionReason: canonical.matched ? "matched" : canonical.reason,
      candidate,
    };
  });

  return {
    sourceId: "komiku",
    transport: "direct-https-html",
    observedAt,
    sampledTarget: 20,
    items,
  };
}

async function probeWestManga() {
  const observedAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch("https://v1.westmanga.my/api/contents?page=1", {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
      },
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 403 || res.status >= 500) {
      return {
        sourceId: "westmanga",
        transport: "direct-https-probe",
        observedAt,
        sampledTarget: 1,
        items: [],
        providerError: "UPSTREAM_BLOCKED_403",
      };
    }
    if (!res.ok) {
      return {
        sourceId: "westmanga",
        transport: "direct-https-probe",
        observedAt,
        sampledTarget: 1,
        items: [],
        providerError: `HTTP_${res.status}`,
      };
    }
    return {
      sourceId: "westmanga",
      transport: "direct-https-probe",
      observedAt,
      sampledTarget: 1,
      items: [],
    };
  } catch (err) {
    return {
      sourceId: "westmanga",
      transport: "direct-https-probe",
      observedAt,
      sampledTarget: 1,
      items: [],
      providerError: err instanceof Error ? err.message : "UPSTREAM_UNAVAILABLE",
    };
  } finally {
    clearTimeout(timer);
  }
}

function mergeCandidates(candidates) {
  const byWorkId = new Map();
  for (const c of candidates) {
    const existing = byWorkId.get(c.work.workId);
    if (!existing) {
      byWorkId.set(c.work.workId, {
        hasNewUpdate: c.hasNewUpdate,
        isHot: c.isHot,
        work: { ...c.work },
        taxonomyTerms: [...c.taxonomyTerms],
        bindings: [...c.bindings],
        chapters: [...c.chapters],
      });
      continue;
    }

    existing.hasNewUpdate ||= c.hasNewUpdate;
    existing.isHot ||= c.isHot;
    existing.work.taxonomyKnown ||= c.work.taxonomyKnown;
    existing.work.contentRating = mergeConservativeRating(existing.work.contentRating, c.work.contentRating);
    if (existing.work.format === "unknown" && c.work.format !== "unknown") {
      existing.work.format = c.work.format;
    }
    existing.work.status ??= c.work.status;
    existing.work.coverUrl ??= c.work.coverUrl;
    if (typeof c.work.popularScore === "number") {
      existing.work.popularScore = Math.max(existing.work.popularScore ?? 0, c.work.popularScore);
    }
    existing.work.aliases = uniqueStrings([...existing.work.aliases, ...c.work.aliases], 100);
    existing.work.authors = uniqueStrings([...existing.work.authors, ...c.work.authors], 20);
    if (c.work.latestChapterAt && (!existing.work.latestChapterAt || c.work.latestChapterAt > existing.work.latestChapterAt)) {
      existing.work.latestChapterAt = c.work.latestChapterAt;
      existing.work.latestChapterNum = c.work.latestChapterNum ?? existing.work.latestChapterNum;
    }

    const termKeys = new Set(existing.taxonomyTerms.map((t) => `${t.termId}::${t.sourceProvenance}`));
    for (const term of c.taxonomyTerms) {
      const k = `${term.termId}::${term.sourceProvenance}`;
      if (!termKeys.has(k)) {
        termKeys.add(k);
        existing.taxonomyTerms.push(term);
      }
    }

    const bindingKeys = new Set(existing.bindings.map((b) => `${b.sourceId}::${b.sourceMangaId}`));
    for (const b of c.bindings) {
      const k = `${b.sourceId}::${b.sourceMangaId}`;
      if (!bindingKeys.has(k)) {
        bindingKeys.add(k);
        existing.bindings.push(b);
      }
    }

    const chapterKeys = new Set(existing.chapters.map((ch) => `${ch.sourceId}::${ch.sourceChapterId}`));
    for (const ch of c.chapters) {
      const k = `${ch.sourceId}::${ch.sourceChapterId}`;
      if (!chapterKeys.has(k)) {
        chapterKeys.add(k);
        existing.chapters.push(ch);
      }
    }
    existing.work.chapterCount = existing.chapters.length;
  }
  return [...byWorkId.values()];
}

function computeCohortMetrics(candidates, { minSampleCount = 48 } = {}) {
  const total = candidates.length;
  const pct = (count) => (total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0);

  let titleKnown = 0;
  let contentRatingKnown = 0;
  let formatKnown = 0;
  let knownTitleContentRatingAndFormat = 0;
  let confirmedBindingWithReadableChapter = 0;
  let verifiedCompleteTaxonomy = 0;
  let observedTagsAny = 0;
  let canonicalMatchCorroborated = 0;

  for (const c of candidates) {
    const hasTitle = typeof c.work.title === "string" && c.work.title.trim().length > 0;
    const hasRating = ["safe", "suggestive", "erotica", "pornographic"].includes(c.work.contentRating);
    const hasFormat = ["manga", "manhwa", "manhua"].includes(c.work.format);
    const hasReadableBinding =
      c.bindings.some((b) => b.confidence === "CONFIRMED" && b.isAvailable !== false) &&
      c.chapters.length > 0;
    const hasCompleteTax = Boolean(c.work.taxonomyKnown);
    const hasObservedTags = c.taxonomyTerms.length > 0;
    const hasCanonical = c.work.provider === "mangabaka" && Number.isSafeInteger(c.work.externalId);

    if (hasTitle) titleKnown += 1;
    if (hasRating) contentRatingKnown += 1;
    if (hasFormat) formatKnown += 1;
    if (hasTitle && hasRating && hasFormat) knownTitleContentRatingAndFormat += 1;
    if (hasReadableBinding) confirmedBindingWithReadableChapter += 1;
    if (hasCompleteTax) verifiedCompleteTaxonomy += 1;
    if (hasObservedTags) observedTagsAny += 1;
    if (hasCanonical) canonicalMatchCorroborated += 1;
  }

  return {
    totalDistinctWorks: total,
    titleKnown: { count: titleKnown, pct: pct(titleKnown) },
    contentRatingKnown: { count: contentRatingKnown, pct: pct(contentRatingKnown) },
    formatKnown: { count: formatKnown, pct: pct(formatKnown) },
    knownTitleContentRatingAndFormat: {
      count: knownTitleContentRatingAndFormat,
      pct: pct(knownTitleContentRatingAndFormat),
      thresholdPct: 95,
      pass: total >= minSampleCount && pct(knownTitleContentRatingAndFormat) >= 95,
    },
    confirmedBindingWithReadableChapter: {
      count: confirmedBindingWithReadableChapter,
      pct: pct(confirmedBindingWithReadableChapter),
      thresholdPct: 80,
      pass: total >= minSampleCount && pct(confirmedBindingWithReadableChapter) >= 80,
    },
    verifiedCompleteTaxonomy: {
      count: verifiedCompleteTaxonomy,
      pct: pct(verifiedCompleteTaxonomy),
      thresholdPct: 80,
      pass: total >= minSampleCount && pct(verifiedCompleteTaxonomy) >= 80,
    },
    observedTagsAny: { count: observedTagsAny, pct: pct(observedTagsAny) },
    canonicalMatchCorroborated: { count: canonicalMatchCorroborated, pct: pct(canonicalMatchCorroborated) },
  };
}

async function run() {
  const { values } = parseArgs({
    options: {
      preview: { type: "string", default: DEFAULT_PREVIEW_ORIGIN },
      "preview-cache": { type: "string", default: DEFAULT_PREVIEW_CACHE },
      "refresh-preview": { type: "boolean", default: false },
      "allow-missing-canonical": { type: "boolean", default: false },
      "skip-preview-if-missing": { type: "boolean", default: false },
      canonical: { type: "string", default: DEFAULT_CANONICAL_DB },
      "turso-namespace": { type: "string", default: "" },
      out: { type: "string", default: DEFAULT_OUT },
    },
  });

  const canonicalPath = resolve(values.canonical);
  const canonicalExists = existsSync(canonicalPath);
  if (!values["allow-missing-canonical"] && !canonicalExists) {
    throw new Error(`Canonical SQLite database not found: ${canonicalPath}`);
  }
  const canonicalDb = canonicalExists ? new DatabaseSync(canonicalPath, { readOnly: true }) : null;
  let tursoFallback = null;
  const requestedTursoNs = values["turso-namespace"].trim() || process.env.YOMIRRA_TURSO_NAMESPACE?.trim() || "";
  if (!canonicalDb && requestedTursoNs) {
    try {
      tursoFallback = createReadOnlyTursoTransportFromEnv({ namespace: requestedTursoNs });
    } catch {
      tursoFallback = null;
    }
  }
  const canonicalCtx = {
    canonicalDb,
    tursoTransport: tursoFallback ? { execute: tursoFallback.execute } : null,
    tursoNamespace: tursoFallback?.namespace ?? "",
  };
  const vite = await createServer({
    configFile: false,
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { "@": resolve("src") } },
  });

  try {
    const [enrichment, registryMod] = await Promise.all([
      vite.ssrLoadModule("/src/server/lib/catalog/source-enrichment.ts"),
      vite.ssrLoadModule("/src/shared/sources/source-registry.ts"),
    ]);
    const helpers = {
      resolveCanonicalWorkFromSqlite: enrichment.resolveCanonicalWorkFromSqlite,
      resolveCanonicalWorkFromTurso: enrichment.resolveCanonicalWorkFromTurso,
      buildMultiSourceCandidate: enrichment.buildMultiSourceCandidate,
    };

    const excludedSources = Object.fromEntries(
      (Array.isArray(registryMod.sourceRegistry) ? registryMod.sourceRegistry : [])
        .filter((s) => s?.isNsfw === true)
        .map((s) => [s.id, { isNsfw: true, reason: "nsfw-source-excluded" }]),
    );

    const [mangadex, shinigami, asurascans, komikuII, komiku, westmanga] = await Promise.all([
      isolateCollector("mangadex", "authorized-vercel-preview-adapter", () =>
        collectMangadexViaPreview({
          previewOrigin: values.preview,
          previewCachePath: values["preview-cache"],
          refreshPreview: values["refresh-preview"],
          skipPreviewIfMissing: values["skip-preview-if-missing"],
          helpers,
          canonicalCtx,
        }),
      ),
      isolateCollector("shinigami", "direct-https", () => collectShinigami({ helpers, canonicalCtx })),
      isolateCollector("asurascans", "direct-https", () => collectAsuraScans({ helpers, canonicalCtx })),
      isolateCollector("komiku-ii", "direct-https", () => collectKomikuII({ helpers, canonicalCtx })),
      isolateCollector("komiku", "direct-https-html", () => collectKomiku({ helpers, canonicalCtx })),
      isolateCollector("westmanga", "direct-https-probe", () => probeWestManga()),
    ]);

    const coreTwoRuns = [mangadex, shinigami];
    const fourSourceRuns = [mangadex, shinigami, asurascans, komikuII];
    const perSourceRuns = [...fourSourceRuns, komiku, westmanga];

    const providerErrors = {};
    for (const runData of perSourceRuns) {
      if (runData.providerError) {
        providerErrors[runData.sourceId] = runData.providerError;
      }
    }

    const perSourceMetrics = Object.fromEntries(
      perSourceRuns.map((runData) => {
        const deduped = mergeCandidates(runData.items.map((item) => item.candidate));
        const outcomes = runData.items.reduce((acc, item) => {
          acc[item.observationOutcome] = (acc[item.observationOutcome] ?? 0) + 1;
          return acc;
        }, {});
        if (runData.items.length === 0 && runData.providerError) {
          outcomes[runData.providerError] = 1;
        }
        return [
          runData.sourceId,
          {
            transport: runData.transport,
            observedAt: runData.observedAt,
            rawSampleCount: runData.items.length,
            ...(runData.providerError ? { providerError: runData.providerError } : {}),
            outcomes,
            canonicalResolutionReasons: runData.items.reduce((acc, item) => {
              acc[item.canonicalResolutionReason] = (acc[item.canonicalResolutionReason] ?? 0) + 1;
              return acc;
            }, {}),
            metrics: computeCohortMetrics(deduped, { minSampleCount: 1 }),
          },
        ];
      }),
    );

    const coreTwoSourceCandidates = mergeCandidates(
      coreTwoRuns.flatMap((r) => r.items.map((i) => i.candidate)),
    );
    const fourSourceCandidates = mergeCandidates(
      fourSourceRuns.flatMap((r) => r.items.map((i) => i.candidate)),
    );
    const allEligibleSourcesCandidates = mergeCandidates(
      perSourceRuns.flatMap((r) => r.items.map((i) => i.candidate)),
    );
    const activeSourceRuns = perSourceRuns.filter((r) => r.transport !== "skipped-no-preview-cache");
    if (
      allEligibleSourcesCandidates.length === 0 &&
      activeSourceRuns.length > 0 &&
      activeSourceRuns.every((r) => Boolean(r.providerError))
    ) {
      throw new Error("All active source collectors failed with zero candidates; aborting cohort generation");
    }

    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      canonicalDbAvailable: Boolean(canonicalDb),
      canonicalTursoAvailable: Boolean(tursoFallback),
      canonicalLookupMode: canonicalDb ? "sqlite" : tursoFallback ? "turso-ro" : "none",
      samplingPlan: {
        mangadex: "24 works via authorized Vercel Preview adapter (12 latest + 12 popular)",
        shinigami: "28 works direct HTTPS (14 latest + 14 popular, deduplicated)",
        asurascans: "24 works direct HTTPS (12 latest + 12 popular, listing+detail merged)",
        "komiku-ii": "24 works direct HTTPS (/comics pages 1-2)",
        komiku: "Up to 20 works direct HTTPS HTML (latest + popular, contentRating never fabricated)",
        westmanga: "1-request reachability probe (zero anti-bot bypass)",
        denominatorRule: "All failed observations remain in denominators; never replaced.",
        synopsisRule: "synopsisVerified excluded; no scraped synopsis saved.",
      },
      excludedSources,
      providerErrors,
      perSource: perSourceMetrics,
      aggregates: {
        coreTwoSource: computeCohortMetrics(coreTwoSourceCandidates, { minSampleCount: 48 }),
        allFourSources: computeCohortMetrics(fourSourceCandidates, { minSampleCount: 48 }),
        allEligibleSources: computeCohortMetrics(allEligibleSourcesCandidates, { minSampleCount: 48 }),
      },
      observations: perSourceRuns.flatMap((r) =>
        r.items.map((item) => ({
          sourceId: item.sourceId,
          sourceMangaId: item.sourceMangaId,
          workId: item.candidate.work.workId,
          title: item.candidate.work.title,
          strand: item.strand,
          observedAt: item.observedAt,
          observationOutcome: item.observationOutcome,
          canonicalMatch: item.canonicalMatch,
          canonicalResolutionReason: item.canonicalResolutionReason,
          format: item.candidate.work.format,
          contentRating: item.candidate.work.contentRating,
          taxonomyKnown: item.candidate.work.taxonomyKnown,
          readableChapterCount: item.candidate.chapters.length,
        })),
      ),
      syncCandidates: allEligibleSourcesCandidates,
    };

    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(resolve(values.out), `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(
      JSON.stringify(
        {
          out: values.out,
          excludedSources,
          providerErrors,
          perSource: Object.fromEntries(
            Object.entries(perSourceMetrics).map(([k, v]) => [k, v.metrics]),
          ),
          aggregates: report.aggregates,
        },
        null,
        2,
      ),
    );
  } finally {
    canonicalDb?.close();
    await vite.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
