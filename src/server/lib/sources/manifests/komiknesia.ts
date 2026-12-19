import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const komiknesiaManifest = {
  id: "komiknesia",
  name: "KomikNesia",
  description: "Baca Komik Bahasa Indonesia (Encrypted API)",
  language: "id",
  baseUrl: "https://komiknesia.site",
  apiBaseUrl: "https://api-be.komiknesia.my.id/api",
  upstreamDomain: "api-be.komiknesia.my.id",
  allowedHosts: ["api-be.komiknesia.my.id"],
  rateLimitRpm: 20,
  transport: "encrypted-json",
  healthCheckUrl: "https://api-be.komiknesia.my.id/api/contents?page=1&limit=1",
  headers: {
    Accept: "application/json",
  },
  urlPatterns: {
    popular: "/contents",
    latest: "/manga",
    search: "/manga",
    detail: "/manga/slug/{id}",
    chapters: "/manga/slug/{id}",
    pages: "/chapters/slug/{id}",
  },
  selectors: {},
  quirks: ["encrypted-api", "mixed-adult-catalog", "separate-catalog-host"],
} satisfies SourceManifestInput;
