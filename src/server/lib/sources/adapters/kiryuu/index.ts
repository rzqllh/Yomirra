import * as cheerio from "cheerio";
import { fillSourcePath } from "@/shared/sources/source-manifest";
import type { Chapter, ChapterPages, MangaDetail, MangaItem, MangaPageResult, SourceReadOptions } from "@/shared/sources/source-types";
import { readChapterNumberEvidence } from "@/shared/lib/alternate-chapter-mapping";
import { applyGenreNsfwClassification } from "@/server/lib/catalog/taxonomy-contract";
import { kiryuuManifest } from "../../manifests/kiryuu";
import { SourceError } from "../../error";
import { BaseEngine } from "../engines/base-engine";
import { normalizeStagedChapters, normalizeStagedMediaUrl, normalizeStagedPages, sameProviderUrl } from "../engines/normalize-catalog";

const manifest = kiryuuManifest;
const ajaxPath = manifest.urlPatterns.search;
const ajaxHeaders = manifest.headers;
const { selectors } = manifest;

interface KiryuuWork {
  id: number;
  slug: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  metadata?: {
    meta?: { thumbnail?: string };
    tax?: { taxonomy: string; name: string; slug: string }[];
  };
}

export class KiryuuSource extends BaseEngine {
  constructor(enabled = false) {
    super({
      id: "kiryuu",
      name: "Kiryuu",
      description: "Komik terjemahan bahasa Indonesia",
      baseUrl: manifest.baseUrl,
      language: "id",
      category: "MIXED",
      isNsfw: false,
      isEnabled: enabled,
      status: enabled ? "unknown" : "in-dev",
    });
  }

  getPopular(page: number, options?: SourceReadOptions): Promise<MangaPageResult> {
    return this.list("", page, "popular", options);
  }

  getLatest(page: number, options?: SourceReadOptions): Promise<MangaPageResult> {
    return this.list("", page, "updated", options);
  }

  search(query: string, page: number, _filters?: Record<string, string | string[]>, options?: SourceReadOptions): Promise<MangaPageResult> {
    return this.list(query.trim(), page, "updated", options);
  }

  private async list(query: string, page: number, orderby: string, options?: SourceReadOptions): Promise<MangaPageResult> {
    const formHtml = await this.client.getHtml(ajaxPath, { type: "search_form", action: "get_nonce" }, { headers: ajaxHeaders });
    const nonce = cheerio.load(formHtml)("input[name=search_nonce]").val();
    if (typeof nonce !== "string" || !nonce.trim()) {
      throw new SourceError("Search form token missing", { sourceId: this.id, stage: "search", code: "PARSER_BROKEN" });
    }
    const fields = {
      nonce, query, orderby, page: String(Math.max(1, page)), order: "desc", project: "0",
      inclusion: "OR", exclusion: "OR", genre: "[]", genre_exclude: "[]",
      author: "[]", artist: "[]", type: "[]", status: "[]",
    };
    const html = await this.client.getText(ajaxPath, { action: "advanced_search" }, {
      method: "POST",
      body: new URLSearchParams(fields).toString(),
      headers: { ...ajaxHeaders, "Content-Type": "application/x-www-form-urlencoded" },
    });
    const $ = cheerio.load(html);
    const works = new Map<string, MangaItem>();
    $(selectors.listAnchor).each((_, anchor) => {
      const link = sameProviderUrl($(anchor).attr("href"), this.baseUrl);
      const id = link && /^\/manga\/([\w-]+)\/?$/.exec(link.pathname)?.[1];
      const img = $(anchor).find(selectors.listImage).first();
      const title = img.attr("alt")?.trim();
      if (id && title && !works.has(id)) {
        works.set(id, { id, title, coverUrl: normalizeStagedMediaUrl(img.attr("src"), this.baseUrl) });
      }
    });
    return this.filterListingResults({
      mangas: [...works.values()],
      hasNextPage: $("button:has(svg)").length > 0,
    }, options);
  }

  private async detail(mangaId: string, fields: string): Promise<KiryuuWork> {
    if (!/^[\w-]+$/.test(mangaId)) {
      throw new SourceError("Invalid manga ID", { sourceId: this.id, stage: "detail", code: "CONTENT_NOT_FOUND" });
    }
    const result = await this.client.get<KiryuuWork[]>(manifest.urlPatterns.detail, {
      "slug[]": [mangaId], _fields: fields,
    });
    const work = Array.isArray(result) && result.find(row => row?.slug === mangaId);
    if (!work || !Number.isSafeInteger(work.id) || work.id < 1) {
      throw new SourceError("Manga tidak ditemukan", { sourceId: this.id, stage: "detail", code: "CONTENT_NOT_FOUND", statusCode: 404 });
    }
    return work;
  }

  async getDetail(mangaId: string, options?: SourceReadOptions): Promise<MangaDetail> {
    this.enforceContentPolicy("detail", options);
    const work = await this.detail(mangaId, "id,slug,title,content,metadata");
    const title = cheerio.load(work.title?.rendered ?? "")("body").text().trim();
    if (!title) throw new SourceError("Detail title missing", { sourceId: this.id, stage: "detail", code: "PARSER_BROKEN" });
    const terms = Array.isArray(work.metadata?.tax) ? work.metadata.tax : [];
    const genres = terms.filter(term => term?.taxonomy === "genre" && typeof term.name === "string").map(term => term.name);
    const status = terms.find(term => term?.taxonomy === "status")?.slug;
    return applyGenreNsfwClassification<MangaDetail>(this.id, {
      id: mangaId, title,
      coverUrl: normalizeStagedMediaUrl(work.metadata?.meta?.thumbnail, this.baseUrl),
      description: cheerio.load(work.content?.rendered ?? "")("body").text().trim(),
      genres,
      status: status === "ongoing" ? "ONGOING" : status === "completed" ? "COMPLETED" : "UNKNOWN",
    }, genres.length ? genres : undefined);
  }

  async getChapters(mangaId: string, options?: SourceReadOptions): Promise<Chapter[]> {
    this.enforceContentPolicy("chapters", options);
    const work = await this.detail(mangaId, "id,slug");
    const html = await this.client.getHtml(ajaxPath, { manga_id: work.id, page: 1, action: "chapter_list" }, { headers: ajaxHeaders });
    const $ = cheerio.load(html);
    const chapters: Chapter[] = [];
    $(selectors.chaptersAnchor).each((_, anchor) => {
      const a = $(anchor);
      const link = sameProviderUrl(a.attr("href"), this.baseUrl);
      const segments = link?.pathname.split("/");
      if (segments?.[1] !== "manga" || segments[2] !== mangaId || !segments[3] || segments.slice(4).some(Boolean)) return;
      const titleNode = a.find("span").first().clone();
      titleNode.children().remove();
      const title = titleNode.text().trim();
      if (!link || !title) return;
      const number = readChapterNumberEvidence(title)?.number ?? null;
      const locked = a.is(selectors.chaptersLocked) ||
        a.parent().is(selectors.chaptersLocked) ||
        a.find(selectors.chaptersLockedIcon).length > 0;
      chapters.push({
        id: link.pathname, mangaId, number, title, url: link.href,
        date: a.find("time").attr("datetime") ?? "", language: "id", isLocked: locked,
      });
    });
    return normalizeStagedChapters(chapters, mangaId, this.baseUrl, this.id);
  }

  async getPages(chapterId: string, options?: SourceReadOptions): Promise<ChapterPages> {
    this.enforceContentPolicy("pages", options);
    const chapter = /^manga\/([\w-]+)\/chapter-[\w.-]+$/.exec(chapterId);
    if (!chapter || (options?.mangaId && chapter[1] !== options.mangaId)) {
      throw new SourceError("Invalid chapter ID", { sourceId: this.id, stage: "pages", code: "CONTENT_NOT_FOUND" });
    }
    const chapterPath = fillSourcePath(manifest.urlPatterns.pages, { id: chapterId });
    const $ = cheerio.load(await this.client.getHtml(chapterPath));
    const pages = $(selectors.pagesImage).toArray().map((img, index) => ({
      index,
      url: $(img).attr("src") ?? "",
      referer: this.baseUrl + chapterPath,
    }));
    return normalizeStagedPages(chapterId, pages, chapterPath, this.baseUrl, this.id);
  }
}
