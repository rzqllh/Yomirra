import { z } from "zod";

/**
 * Declarative per-source quirks. Core app logic reads these flags instead of
 * re-encoding source-specific behavior in routes or shared helpers.
 */
export const SOURCE_MANIFEST_QUIRKS = [
  "ajax-search-nonce",
  "encrypted-api",
  "ephemeral-page-urls",
  "mixed-adult-catalog",
  "referer-required",
  "separate-catalog-host",
] as const;

export type SourceManifestQuirk = (typeof SOURCE_MANIFEST_QUIRKS)[number];

/** Absolute path starting with `/`; `{name}` placeholders are filled by `fillSourcePath`. */
const pathPattern = z
  .string()
  .min(1)
  .regex(/^\/[^\s]*$/, "must be an absolute path starting with '/'");

export const SourceUrlPatternsSchema = z.object({
  popular: pathPattern,
  latest: pathPattern,
  search: pathPattern,
  detail: pathPattern,
  chapters: pathPattern,
  pages: pathPattern,
});

export const SourceManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lowercase slug"),
  name: z.string().min(1),
  description: z.string().min(1),
  language: z.string().min(2),
  /** Public origin shown to users; must match the shared source registry. */
  baseUrl: z.string().url(),
  /** Server-side endpoint origin the adapter actually calls. */
  apiBaseUrl: z.string().url(),
  upstreamDomain: z.string().min(3),
  /** Hosts the adapter HTTP client may talk to for this source. */
  allowedHosts: z.array(z.string().min(3)).min(1),
  rateLimitRpm: z.number().int().min(1).max(600),
  transport: z.enum(["html", "rest-json", "encrypted-json"]),
  healthCheckUrl: z.string().url(),
  headers: z.record(z.string(), z.string()).default({}),
  urlPatterns: SourceUrlPatternsSchema,
  selectors: z.record(z.string(), z.string()).default({}),
  quirks: z.array(z.enum(SOURCE_MANIFEST_QUIRKS)).default([]),
});

export type SourceManifest = z.infer<typeof SourceManifestSchema>;
export type SourceManifestInput = z.input<typeof SourceManifestSchema>;

/**
 * Fill `{name}` placeholders in a manifest URL pattern with the raw value.
 * Values are inserted unencoded to match each adapter's existing request
 * building; callers that need encoding pass an already-encoded segment.
 * Unknown placeholders are left intact so a malformed pattern stays visibly
 * broken upstream instead of silently requesting `/undefined`.
 */
export function fillSourcePath(
  pattern: string,
  params: Record<string, string | number> = {},
): string {
  return pattern.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined || value === null ? match : String(value);
  });
}
