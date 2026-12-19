import * as cheerio from "cheerio";
import { fillSourcePath } from "@/shared/sources/source-manifest";
import type {
  Chapter,
  ChapterPages,
  MangaDetail,
  MangaItem,
  MangaPageResult,
  MangaSource,
  FilterList,
} from "@/shared/sources/source-types";
import { readChapterNumberEvidence } from "@/shared/lib/alternate-chapter-mapping";
import { komikindoManifest } from "../../manifests/komikindo";
import { HttpClient } from "../base/http-client";
import { validateScopedBaseUrl } from "../base/scoped-base-url";
import { normalizeSynopsis } from "@/shared/utils/normalize";
import { normalizeTitle } from "@/shared/lib/normalize-title.mjs";
import { matchesGenreFilter } from "@/shared/utils/genre-filter";
import { getKomikindoFilters } from "./filter-cache";
import { SourceError } from "@/server/lib/sources/error";
import { applyGenreNsfwClassification } from "@/server/lib/catalog/taxonomy-contract";

const manifest = komikindoManifest;
const { selectors } = manifest;

export class KomikindoSource implements MangaSource {
  id = "komikindo";
  name = "Komikindo";
  description = "Baca Komik Bahasa Indonesia";
  language = "id";
  baseUrl = manifest.baseUrl;
  version = "1.0.0";
  icon = "https://s2.googleusercontent.com/s2/favicons?domain=komikindo.sh&sz=64";
  isEnabled = true;
  isInstalled = true;
  status = "online" as const;
  // Mixed catalog: Layer 3 genre/badge classification filters restricted titles.
  isNsfw = false;
  isDynamic = false;
  capabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: true,
  };

  private getRandomUA() {
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";
  }

  private client: HttpClient;

  constructor(baseUrl?: string) {
    if (baseUrl) {
      this.baseUrl = baseUrl.replace(/\/+$/, "");
    }
    this.client = new HttpClient({
      baseUrl: this.baseUrl,
      sourceId: this.id,
      defaultHeaders: {
        "User-Agent": this.getRandomUA(),
        "Referer": this.baseUrl,
      },
    });
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, "");
    this.client.setBaseUrl(this.baseUrl);
  }

  withBaseUrl(url: string): KomikindoSource {
    const validated = validateScopedBaseUrl(url);
    if (validated.baseUrl === this.baseUrl) return this;
    const scoped = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as KomikindoSource;
    scoped.baseUrl = validated.baseUrl;
    scoped.client = new HttpClient({
      baseUrl: validated.baseUrl,
      sourceId: this.id,
      allowedHosts: [validated.hostname],
      defaultHeaders: {
        "User-Agent": this.getRandomUA(),
        Referer: validated.origin,
      },
    });
    return scoped;
  }


  private parseMangaList(html: string): MangaPageResult {
    const $ = cheerio.load(html);
    const mangas: MangaItem[] = [];

    $(selectors.listItem).each((i, el) => {
      const $el = $(el);
      const href = $el.find(selectors.listLink).first().attr("href");
      if (!href || !URL.canParse(href, this.baseUrl)) return;
      const id = /^\/komik\/([^/]+)\/?$/.exec(new URL(href, this.baseUrl).pathname)?.[1];
      const title = $el.find(selectors.listTitle).text().trim() || $el.find(selectors.listTitleFallback).text().trim();
      const coverUrl = $el.find(selectors.listCover).attr("src") || "";
      const latestChapter = $el.find(selectors.listLatestChapter).text().trim();
      const format = $el.find(selectors.listFormat).attr("class")?.replace("typeflag", "").trim() || "Manga";
      const scoreText = $el.find(selectors.listScore).text().trim();
      const cardTags: string[] = [];
      $el.find(selectors.listGenres).each((_, gEl) => {
        const gText = $(gEl).text().trim();
        if (gText) cardTags.push(gText);
      });
      if ($el.find(selectors.adultWarning).length > 0) {
        cardTags.push("18+");
      }

      if (id && title) {
        mangas.push(
          applyGenreNsfwClassification<MangaItem>(
            "komikindo",
            {
              id,
              title,
              coverUrl,
              latestChapter,
              format,
              score: parseFloat(scoreText) || undefined,
              ...(cardTags.length > 0 ? { genres: cardTags } : {}),
            },
          ),
        );
      }
    });

    const hasNextPage = $(selectors.paginationNext).length > 0 || $(selectors.paginationMore).length > 0;

    return {
      mangas,
      hasNextPage,
    };
  }

  private async parseClassifiedListing(html: string): Promise<MangaPageResult> {
    const result = this.parseMangaList(html);
    const slugs = [...new Set(result.mangas.filter(item => !item.genres?.length).map(item => item.id))].slice(0, 40);
    if (!slugs.length) return result;

    // Public list cards omit genres. Keep safe-mode filtering fail-closed
    // while resolving available taxonomy in one bounded request per page.
    let rows: { slug?: unknown; class_list?: unknown }[];
    try {
      rows = await this.client.get("/wp-json/wp/v2/manga", {
        "slug[]": slugs,
        per_page: slugs.length,
        _fields: "slug,class_list",
      });
    } catch {
      return result;
    }

    if (!Array.isArray(rows)) return result;
    const genresBySlug = new Map<string, string[]>();
    for (const row of rows) {
      if (!row || typeof row.slug !== "string" || !slugs.includes(row.slug) || !Array.isArray(row.class_list)) continue;
      const genres = row.class_list.flatMap(tag =>
        typeof tag === "string" && /^genres-[a-z0-9-]+$/.test(tag)
          ? [tag.slice("genres-".length).replaceAll("-", " ")]
          : []);
      if (genres.length) genresBySlug.set(row.slug, genres);
    }
    return { ...result, mangas: result.mangas.map(item => {
      const genres = genresBySlug.get(item.id);
      return genres ? applyGenreNsfwClassification("komikindo", { ...item, genres }, genres) : item;
    }) };
  }

  async getPopular(page: number): Promise<MangaPageResult> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.popular, { page }));
    return this.parseClassifiedListing(html);
  }

  async getLatest(page: number): Promise<MangaPageResult> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.latest, { page }));
    return this.parseClassifiedListing(html);
  }

  async search(query: string, page: number, filters?: Record<string, string | string[]>): Promise<MangaPageResult> {
    const params: Record<string, string | string[]> = { s: query || "" };
    const genreInput = filters?.["genre[]"];
    const genres = Array.isArray(genreInput) ? genreInput : genreInput ? [genreInput] : [];
    if (genres.some(value => value.startsWith("-")) || (filters?.genreIncludeMode === "OR" && genres.length > 1)) {
      throw new SourceError("Sumber ini belum mendukung operator genre yang dipilih.", { code: "UNKNOWN", sourceId: this.id, stage: "search", statusCode: 422 });
    }

    if (filters && Object.keys(filters).length > 0) {
      Object.entries(filters).forEach(([k, v]) => {
        if (k === "sort") {
          const sortVal = Array.isArray(v) ? v[0] : v;
          if (sortVal === "latest") params["order"] = "update";
          else if (sortVal === "popular") params["order"] = "popular";
          else params["order"] = sortVal;
        } else if (k === "genre[]") {
          // Komikindo uses genre[] as array of strings
          const items = Array.isArray(v) ? v : [v];
          // Use the exact IDs from the provider form, not guessed slugs.
          params["genre[]"] = items;
        } else if (k === "format[]" || k === "format") {
          const items = Array.isArray(v) ? v : [v];
          if (items.length !== 1) throw new SourceError("Sumber ini belum mendukung beberapa tipe sekaligus.", { code: "UNKNOWN", sourceId: this.id, stage: "search", statusCode: 422 });
          params.type = items[0];
        } else if (k === "genreIncludeMode" || k === "genreExcludeMode") {
          return;
        } else {
          params[k] = Array.isArray(v) ? v.join(",") : v;
        }
      });
    }

    // Dedicated listing routes only represent sort, so keep facet-filtered
    // requests on the search endpoint where those filters can be applied.
    const hasNonSortFilters = Object.keys(params).some((key) => key !== "s" && key !== "order");
    if (!query && !hasNonSortFilters) {
       if (params["order"] === "update") return this.getLatest(page);
       if (params["order"] === "popular") return this.getPopular(page);
    }

    // Advanced search endpoint
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.search, { page }), params);
    const result = await this.parseClassifiedListing(html);
    if (genres.length === 0) return result;

    const requiredGenres = genres.map(normalizeTitle);
    const mangas = result.mangas.filter((item) =>
      matchesGenreFilter(item.genres?.map(normalizeTitle), requiredGenres, []),
    );
    // A provider page with unverified or mismatched rows cannot establish complete coverage.
    return mangas.length === result.mangas.length ? result : { ...result, mangas, partial: true };
  }

  async getDetail(mangaId: string): Promise<MangaDetail> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.detail, { id: mangaId }));
    const $ = cheerio.load(html);

    const title = $(selectors.detailTitle).text().replace("Komik", "").trim();
    const coverUrl = $(selectors.detailCover).attr("src") || $(selectors.detailCoverFallback).attr("src") || "";
    const description = $(selectors.detailDescription).text().trim();
    
    let author = "";
    let status: "ONGOING" | "COMPLETED" | "UNKNOWN" = "UNKNOWN";
    let format = "Manga";

    $(selectors.detailInfoRow).each((i, el) => {
      const text = $(el).text();
      if (text.includes("Pengarang")) author = text.replace("Pengarang:", "").trim();
      if (text.includes("Status")) {
        const s = text.replace("Status:", "").trim().toLowerCase();
        if (s.includes("berjalan") || s.includes("ongoing")) status = "ONGOING";
        if (s.includes("tamat") || s.includes("completed")) status = "COMPLETED";
      }
      if (text.includes("Jenis")) format = text.replace("Jenis Komik:", "").trim();
    });

    const genres: string[] = [];
    $(selectors.detailGenres).each((i, el) => {
      const genre = $(el).text().trim();
      if (genre) genres.push(genre);
    });
    const adultWarning = $(selectors.detailAdultWarning).length > 0;

    return applyGenreNsfwClassification(
      "komikindo",
      {
        id: mangaId,
        title,
        coverUrl,
        description: normalizeSynopsis(description),
        author,
        status,
        format,
        genres,
      },
      genres,
      adultWarning,
    );
  }

  async getChapters(mangaId: string): Promise<Chapter[]> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.chapters, { id: mangaId }));
    const $ = cheerio.load(html);

    const chapters: Chapter[] = [];
    const origin = new URL(this.baseUrl);
    const aliasHost = origin.host.startsWith("www.") ? origin.host.slice(4) : `www.${origin.host}`;
    const aliasOrigin = `${origin.protocol}//${aliasHost}`;
    $(selectors.chaptersItem).each((i, el) => {
      const $a = $(el).find(selectors.chaptersLink);
      const title = $a.text().trim();
      const href = $a.attr("href")?.trim();
      const link = href && URL.parse(href, origin.href);
      if (!link || link.username || link.password || (link.origin !== origin.origin && link.origin !== aliasOrigin)) return;
      const chapterId = /^\/([^/]+)\/?$/.exec(link.pathname)?.[1];
      const date = $(el).find(selectors.chaptersDate).text().trim();

      const number = readChapterNumberEvidence(title)?.number ?? null;

      if (chapterId) {
        chapters.push({
          id: chapterId,
          mangaId,
          number,
          title,
          date,
          isLocked: false,
        });
      }
    });

    return chapters;
  }

  async getPages(chapterId: string): Promise<ChapterPages> {
    const path = fillSourcePath(manifest.urlPatterns.pages, { id: chapterId });
    const html = await this.client.getHtml(path);
    const $ = cheerio.load(html);
    const chapterUrl = new URL(path, this.baseUrl);

    const pages: ChapterPages["pages"] = [];
    $(selectors.pagesImage).each((i, el) => {
      // Exclude ads: usually wrapped in <a> tags, or GIF tracking pixels
      if ($(el).parent().is("a")) return;
      
      const url = ($(el).attr("src") || $(el).attr("data-src"))?.trim();
      if (!url || url.includes(".gif")) return;
      const absolute = /^https?:\/\/[^/\\]/i.test(url);
      const image = URL.parse(url, chapterUrl.href);
      if (!image || image.username || image.password || (image.protocol !== "https:" && image.protocol !== "http:")) return;
      if (!absolute && image.origin !== chapterUrl.origin) return;
      
      pages.push({
        index: pages.length,
        url: absolute ? url : image.href,
        referer: this.baseUrl,
      });
    });

    return {
      chapterId,
      pages,
    };
  }

  async getFilters(): Promise<FilterList> {
    return getKomikindoFilters(this.baseUrl);
  }
}
