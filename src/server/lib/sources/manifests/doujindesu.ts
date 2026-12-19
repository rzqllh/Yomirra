import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const doujindesuManifest = {
  id: "doujindesu",
  name: "Doujindesu",
  description: "Baca Doujinshi, Manga & Manhwa Bahasa Indonesia",
  language: "id",
  baseUrl: "https://doujin.desu.xxx",
  apiBaseUrl: "https://doujin.desu.xxx/api",
  upstreamDomain: "doujin.desu.xxx",
  allowedHosts: ["doujin.desu.xxx"],
  rateLimitRpm: 20,
  transport: "encrypted-json",
  healthCheckUrl: "https://doujin.desu.xxx/api/manga?limit=1",
  headers: {
    Accept: "application/json",
  },
  urlPatterns: {
    popular: "/manga",
    latest: "/manga",
    search: "/manga",
    detail: "/manga/{id}",
    chapters: "/manga/{id}",
    pages: "/chapters/{id}",
  },
  selectors: {},
  quirks: ["encrypted-api", "referer-required", "separate-catalog-host"],
} satisfies SourceManifestInput;
