import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const asurascansManifest = {
  id: "asurascans",
  name: "Asura Scans",
  description: "Official Asura Scans English manga/manhwa",
  language: "en",
  baseUrl: "https://asurascans.com",
  apiBaseUrl: "https://api.asurascans.com/api",
  upstreamDomain: "api.asurascans.com",
  allowedHosts: ["api.asurascans.com"],
  rateLimitRpm: 20,
  transport: "rest-json",
  healthCheckUrl: "https://api.asurascans.com/api/series?page=1",
  headers: {
    Accept: "application/json",
  },
  urlPatterns: {
    popular: "/series",
    latest: "/series",
    search: "/series",
    detail: "/series/{id}",
    chapters: "/series/{id}/chapters",
    pages: "/series/{id}/chapters/{chapter}",
  },
  selectors: {},
  quirks: ["separate-catalog-host"],
} satisfies SourceManifestInput;
