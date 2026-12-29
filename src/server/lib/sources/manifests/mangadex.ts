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
  endpointRateLimitRpm: {
    atHome: 40,
  },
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
    chapters: "/manga/{id}/feed",
    pages: "/at-home/server/{id}",
  },
  selectors: {},
  quirks: ["ephemeral-page-urls", "no-egress-relay", "removal-registry"],
} satisfies SourceManifestInput;
