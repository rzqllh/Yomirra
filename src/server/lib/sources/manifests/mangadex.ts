import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const mangadexManifest = {
  id: "mangadex",
  name: "MangaDex",
  description: "Largest international manga source with multi-language support.",
  language: "multi",
  baseUrl: "https://mangadex.org",
  apiBaseUrl: "https://api.mangadex.org",
  upstreamDomain: "api.mangadex.org",
  allowedHosts: ["api.mangadex.org"],
  rateLimitRpm: 60,
  transport: "rest-json",
  healthCheckUrl: "https://api.mangadex.org/manga?limit=1",
  headers: {
    Accept: "application/json",
  },
  urlPatterns: {
    popular: "/manga",
    latest: "/manga",
    search: "/manga",
    detail: "/manga/{id}",
    chapters: "/chapter",
    pages: "/at-home/{id}",
  },
  selectors: {},
  quirks: ["ephemeral-page-urls"],
} satisfies SourceManifestInput;
