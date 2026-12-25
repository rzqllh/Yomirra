import { z } from "zod";

const truePreference = z.literal("true");
const falsePreference = z.literal("false");
const languageCode = z.string().regex(/^[a-z]{2}(?:-[a-zA-Z]{2})?$/);

/** Invalid preferences always fall back to safe defaults. These are presentation choices, never authentication. */
export function isTruePreference(value: unknown) {
  return truePreference.safeParse(value).success;
}
export function isFalsePreference(value: unknown) {
  return falsePreference.safeParse(value).success;
}
export function allowsOptInQuery(value: unknown, optIn: "true" | "false") {
  return value === null || (optIn === "true" ? isTruePreference(value) : isFalsePreference(value));
}
export function parsePreferredLanguages(value: unknown): string[] | undefined {
  const parsed = z.string().safeParse(value);
  if (!parsed.success || !parsed.data) return undefined;
  try {
    const languages = decodeURIComponent(parsed.data).split(",")
      .filter(lang => languageCode.safeParse(lang).success).slice(0, 5);
    return languages.length ? languages : undefined;
  } catch {
    return undefined;
  }
}
