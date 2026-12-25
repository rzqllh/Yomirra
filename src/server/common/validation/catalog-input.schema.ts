import { z } from "zod";

export const shelfSourceSchema = z.string().trim().min(1).max(64);
export const malRankingSchema = z.enum(["all", "manga", "manhwa", "manhua", "bypopularity", "favorite"]);
export const coverFallbackSchema = z.string().nullable().transform(value => value === "1");
const safeFilterKey = z.string().refine(key => !["__proto__", "prototype", "constructor"].includes(key));
export const providerFilterSchema = z.record(safeFilterKey, z.union([z.string(), z.array(z.string())]));
export const filtersBySourceSchema = z.record(safeFilterKey, providerFilterSchema);
export const globalSearchPageSchema = z.number().int().min(1);
export const globalSearchSourceIdsSchema = z.array(z.string().min(1)).min(1).max(32);

// Assemble query values without assigning inherited object keys or losing repeat order.
export function providerFiltersFromQuery(params: URLSearchParams, excluded: readonly string[]) {
  const values: Record<string, string | string[]> = Object.create(null);
  params.forEach((value, key) => {
    if (excluded.includes(key)) return;
    const existing = values[key];
    values[key] = existing ? (Array.isArray(existing) ? [...existing, value] : [existing, value])
      : key.endsWith("[]") ? [value] : value;
  });
  return providerFilterSchema.safeParse(values);
}
export const globalSearchQuerySchema = z.string();
