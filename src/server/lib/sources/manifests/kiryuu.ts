import { KIRYUU_ORIGIN } from "@/shared/sources/source-origins";
import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const kiryuuManifest = {
  id: "kiryuu",
  name: "Kiryuu",
  description: "Komik terjemahan bahasa Indonesia",
  language: "id",
  baseUrl: KIRYUU_ORIGIN,
  apiBaseUrl: KIRYUU_ORIGIN,
  upstreamDomain: "v8.kiryuu.to",
  allowedHosts: ["v8.kiryuu.to"],
  rateLimitRpm: 30,
  transport: "html",
  healthCheckUrl: `${KIRYUU_ORIGIN}/wp-json/wp/v2/manga?per_page=1`,
  headers: {
    "X-Requested-With": "XMLHttpRequest",
  },
  urlPatterns: {
    popular: "/wp-admin/admin-ajax.php",
    latest: "/wp-admin/admin-ajax.php",
    search: "/wp-admin/admin-ajax.php",
    detail: "/wp-json/wp/v2/manga",
    chapters: "/wp-admin/admin-ajax.php",
    pages: "/{id}/",
  },
  selectors: {
    listAnchor: "a[href*='/manga/']:has(img[alt])",
    listImage: "img[alt]",
    chaptersAnchor: "[data-chapter-number] > a[href]:has(time)",
    chaptersLocked: ".locked, .premium, [data-locked=true]",
    chaptersLockedIcon: ".lock, .premium, .fa-lock, [data-locked=true]",
    pagesImage: "section[data-image-data] img[src]",
  },
  quirks: ["ajax-search-nonce"],
} satisfies SourceManifestInput;
