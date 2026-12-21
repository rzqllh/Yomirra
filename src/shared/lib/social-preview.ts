import type { Metadata } from "next";
import { classifyContent } from "@/shared/sources/content-policy";
import type { MangaItem } from "@/shared/sources/source-types";
import { getMangaDetailHref, getReaderHref } from "./routes";

const site = "https://www.yomirra.web.id";
const brand = {
  title: "Yomirra — Baca Komik",
  description: "Manga, manhwa, dan manhua dari berbagai sumber dalam satu aplikasi.",
  path: "/",
};

function publicCover(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        url.pathname.startsWith("/api/") || url.hostname === "localhost" ||
        /(?:^|\.)(?:local|internal)$|^[\d.]+$|^\[/.test(url.hostname) ||
        [...url.searchParams.keys()].some(key => /token|signature|secret|auth|key|^sig$/i.test(key))) return;
    url.hash = "";
    return url.href;
  } catch {
    return;
  }
}

export function socialPreview({
  title = brand.title, description = brand.description, path = brand.path, coverUrl,
}: { title?: string; description?: string; path?: string; coverUrl?: string } = {}): Pick<Metadata, "openGraph" | "twitter"> {
  const cover = publicCover(coverUrl);
  const popular = path === "/popular";
  const fallback = {
    url: site + (popular ? "/social/popular.jpg" : "/social/yomirra.jpg"),
    width: 1200, height: 630, type: "image/jpeg", alt: popular ? "Komik populer di Yomirra" : brand.title,
  };
  const images = cover ? [{ url: cover, alt: title }, fallback] : [fallback];
  return {
    openGraph: { type: "website", siteName: "Yomirra", locale: "id_ID", url: site + path, title, description, images },
    twitter: { card: cover ? "summary" : "summary_large_image", title, description, images: [images[0]] },
  };
}

export function comicPreview(
  sourceId: string, mangaId: string, detail: MangaItem, description: string,
  chapter?: { id: string; label: string },
) {
  if (classifyContent(detail) !== "SAFE") return socialPreview();
  return socialPreview({
    title: chapter ? `${detail.title} · ${chapter.label} — Yomirra` : `${detail.title} — Yomirra`,
    description,
    path: chapter ? getReaderHref(sourceId, mangaId, chapter.id) : getMangaDetailHref(sourceId, mangaId),
    coverUrl: detail.coverUrl,
  });
}
