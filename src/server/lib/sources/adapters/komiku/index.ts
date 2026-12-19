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
import { HttpClient } from "../base/http-client";
import { normalizeSynopsis } from "@/shared/utils/normalize";
import { applyGenreNsfwClassification } from "@/server/lib/catalog/taxonomy-contract";
import { komikuManifest } from "../../manifests/komiku";

const manifest = komikuManifest;
const { selectors } = manifest;

export class KomikuSource implements MangaSource {
  id = "komiku";
  name = "Komiku";
  description = "Baca Komik, Manga, Manhwa, dan Manhua Bahasa Indonesia";
  language = "id";
  baseUrl = manifest.baseUrl;
  icon = "https://s2.googleusercontent.com/s2/favicons?domain=komiku.org&sz=64";
  version = "1.0.0";
  isEnabled = true;
  isInstalled = true;
  status = "online" as const;
  isNsfw = false;
  isDynamic = false;
  capabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: false,
  };

  private client = new HttpClient({
    baseUrl: this.baseUrl,
    sourceId: this.id,
    defaultHeaders: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Referer: manifest.headers.Referer,
    },
  });

  // Catalog endpoints are separate from the reader HTML domain.
  private catalogClient = new HttpClient({
    baseUrl: manifest.apiBaseUrl,
    sourceId: this.id,
    allowedHosts: [new URL(manifest.apiBaseUrl).hostname],
    timeoutMs: 10000,
    defaultHeaders: { "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7" },
  });

  private extractCoverUrl($img: { length: number; attr(name: string): string | undefined }): string {
    if (!$img || !$img.length) return "";
    const rawSrc = $img.attr("src") || "";
    const rawDataSrc =
      $img.attr("data-src") ||
      $img.attr("data-lazy-src") ||
      $img.attr("data-original") ||
      $img.attr("lazy-src") ||
      "";

    const url = (rawDataSrc && (!rawSrc || rawSrc.includes("lazy.jpg") || rawSrc.includes("placeholder")))
      ? rawDataSrc
      : (rawSrc || rawDataSrc);

    return url.startsWith("//") ? `https:${url}` : url;
  }

  private mangaId(href: string): string | undefined {
    const link = URL.parse(href, this.baseUrl);
    if (!link || !["http:", "https:"].includes(link.protocol) ||
        !manifest.allowedHosts.includes(link.host) ||
        link.username || link.password) return undefined;
    return /^\/(?:manga|komik)\/([^/]+)\/?$/i.exec(link.pathname)?.[1];
  }


  private parseMangaList(html: string): MangaPageResult {
    const $ = cheerio.load(html);
    const mangas: MangaItem[] = [];
    const seenIds = new Set<string>();

    $(selectors.listCard).each((_, el) => {
      const $el = $(el);
      const title =
        $el.find(selectors.listTitle).first().text().trim() ||
        $el.find(selectors.listTitleFallback).first().text().trim() ||
        $el.find(selectors.listTitleLink).text().trim() ||
        $el.find("img").attr("alt")?.replace(/^baca\s+/i, "").trim() ||
        "";
      const a = $el.find(selectors.listAnchor).first();
      const href = a.attr("href") || "";
      const coverUrl = this.extractCoverUrl($el.find("img").first());
      const latestChapter = $el.find(selectors.listLatestChapter).first().text().trim();
      const scoreRaw = $el.find(selectors.listScore).first().text().replace(/[^\d.]/g, "").trim();
      const score = parseFloat(scoreRaw) || undefined;

      if (href && title && (href.includes("/manga/") || href.includes("/komik/"))) {
        const id = this.mangaId(href);

        if (id && !seenIds.has(id)) {
          seenIds.add(id);
          const cardGenres: string[] = [];
          $el.find(selectors.listGenres).each((_, gEl) => {
            const gText = $(gEl).text().trim();
            if (gText) cardGenres.push(gText);
          });
          mangas.push(
            applyGenreNsfwClassification<MangaItem>(
              "komiku",
              {
                id,
                title,
                coverUrl: coverUrl.startsWith("//") ? `https:${coverUrl}` : coverUrl,
                latestChapter: latestChapter || undefined,
                format: "Manga",
                score,
              },
              cardGenres.length > 0 ? cardGenres : undefined,
            ),
          );
        }
      }
    });

    if (mangas.length === 0) {
      $(selectors.listFallbackLink).each((_, el) => {
        const href = $(el).attr("href");
        const title = $(el).text().trim() || $(el).attr("title") || "";
        if (href && title) {
          const id = this.mangaId(href);

          if (id && !seenIds.has(id)) {
            seenIds.add(id);
            mangas.push({
              id,
              title,
              coverUrl: "",
              format: "Manga",
            });
          }
        }
      });
    }

    const hasNextPage =
      $(selectors.paginationNext).length > 0 ||
      mangas.length >= 10;

    return { mangas, hasNextPage };
  }

  async getPopular(page: number): Promise<MangaPageResult> {
    const path = page <= 1 ? "/other/hot/?orderby=meta_value_num"
      : fillSourcePath(manifest.urlPatterns.popular, { page });
    const html = await this.catalogClient.getHtml(path);
    return this.parseMangaList(html);
  }

  async getLatest(page: number): Promise<MangaPageResult> {
    const path = page <= 1 ? "/manga?orderby=modified"
      : fillSourcePath(manifest.urlPatterns.latest, { page });
    const html = await this.catalogClient.getHtml(path);
    return this.parseMangaList(html);
  }

  async search(
    query: string,
    page: number,
    _filters?: Record<string, string | string[]>
  ): Promise<MangaPageResult> {
    void _filters;
    if (!query?.trim()) return this.getPopular(page);
    const path = page <= 1 ? "/manga" : fillSourcePath(manifest.urlPatterns.search, { page });
    const html = await this.catalogClient.getHtml(path, { s: query.trim() });
    return this.parseMangaList(html);
  }

  async getDetail(mangaId: string): Promise<MangaDetail> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.detail, { id: mangaId }));
    const $ = cheerio.load(html);

    const title = $(selectors.detailTitle).first().text().replace(/^Komik\s+/i, "").trim();
    const coverUrl = this.extractCoverUrl(
      $(selectors.detailCover).first()
    );
    const description =
      $(selectors.detailDescription).first().text().trim() ||
      "Belum ada sinopsis.";

    let author = "";
    let status: "ONGOING" | "COMPLETED" | "CANCELLED" | "UNKNOWN" = "UNKNOWN";
    let format = "Manga";

    $(selectors.detailInfoRow).each((_, el) => {
      const label = $(el).find("td").first().text().trim().toLowerCase();
      const val = $(el).find("td").last().text().trim();
      if (label.includes("pengarang") || label.includes("author")) author = val;
      if (label.includes("status")) {
        const s = val.toLowerCase();
        if (s.includes("berjalan") || s.includes("ongoing")) status = "ONGOING";
        if (s.includes("tamat") || s.includes("completed")) status = "COMPLETED";
      }
      if (label.includes("jenis") || label.includes("type")) format = val;
    });

    const genres: string[] = [];
    $(selectors.detailGenres).each((_, el) => {
      const g = $(el).text().trim();
      if (g && !genres.includes(g)) genres.push(g);
    });

    return applyGenreNsfwClassification(
      "komiku",
      {
        id: mangaId,
        title: title || mangaId,
        coverUrl: coverUrl.startsWith("//") ? `https:${coverUrl}` : coverUrl,
        description: normalizeSynopsis(description),
        author: author || undefined,
        status,
        format,
        genres,
      },
      genres,
    );
  }

  async getChapters(mangaId: string): Promise<Chapter[]> {
    const html = await this.client.getHtml(fillSourcePath(manifest.urlPatterns.chapters, { id: mangaId }));
    const $ = cheerio.load(html);

    const chapters: Chapter[] = [];
    const seenIds = new Set<string>();
    const origin = new URL(this.baseUrl);
    const wwwOrigin = origin.hostname.startsWith("www.") ? origin.origin : `${origin.protocol}//www.${origin.host}`;

    $(selectors.chaptersAnchor).each((_, el) => {
      const $a = $(el);
      const title = $a.text().trim();
      const href = $a.attr("href")?.trim();
      const link = href && URL.parse(href, origin.href);
      if (!link || link.username || link.password || ![origin.origin, wwwOrigin, "http://komiku.org"].includes(link.origin)) return;
      const slugPath = link.pathname.startsWith("/ch/") ? link.pathname.slice(3) : link.pathname;
      const chapterId = /^\/([^/]+)\/?$/.exec(slugPath)?.[1];
      const date = $a.closest("tr").find(".tgl").text().trim() || "";

      const number = readChapterNumberEvidence(title)?.number ?? null;

      if (chapterId && !seenIds.has(chapterId)) {
        seenIds.add(chapterId);
        chapters.push({
          id: chapterId,
          mangaId,
          number,
          title: title || chapterId,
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

    const pages: { index: number; url: string; referer: string }[] = [];
    const seenUrls = new Set<string>();

    $(selectors.pagesImage).each((_, el) => {
      if ($(el).parent().is("a")) return;
      const src = (
        $(el).attr("data-src") ||
        $(el).attr("lazy-src") ||
        $(el).attr("src") ||
        ""
      ).trim();
      if (!src || src.includes(".gif")) return;
      const upstreamUrl = /^\/\/[^/\\]/.test(src) ? `https:${src}` : src;
      const absolute = /^https?:\/\/[^/\\]/i.test(upstreamUrl);
      const image = URL.parse(upstreamUrl, chapterUrl.href);
      if (!image || image.username || image.password || (image.protocol !== "https:" && image.protocol !== "http:")) return;
      if (!absolute && image.origin !== chapterUrl.origin) return;
      const pageUrl = absolute ? upstreamUrl : image.href;

      if (!seenUrls.has(pageUrl)) {
        seenUrls.add(pageUrl);
        pages.push({
          index: pages.length,
          url: pageUrl,
          referer: this.baseUrl,
        });
      }
    });

    return {
      chapterId,
      pages,
    };
  }

  async getFilters(): Promise<FilterList> {
    return {
      genres: [],
      formats: [],
      statuses: [],
      sorts: [],
    };
  }
}
