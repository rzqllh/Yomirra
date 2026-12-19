import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const komikuIIManifest = {
  id: "komiku-ii",
  name: "Komiku II",
  description: "REST API komik Bahasa Indonesia",
  language: "id",
  baseUrl: "https://01.komiku.asia",
  apiBaseUrl: "https://01.komiku.asia/api/v2",
  upstreamDomain: "01.komiku.asia",
  allowedHosts: ["01.komiku.asia"],
  rateLimitRpm: 30,
  transport: "rest-json",
  healthCheckUrl: "https://01.komiku.asia/api/v2/comics?page=1",
  headers: {
    Accept: "application/json",
  },
  urlPatterns: {
    popular: "/comics",
    latest: "/comics",
    search: "/comics/search",
    detail: "/comics/{id}",
    chapters: "/comics/{id}/chapters",
    pages: "/comics/{id}/chapters/id/{chapter}",
  },
  selectors: {},
  quirks: [],
} satisfies SourceManifestInput;
