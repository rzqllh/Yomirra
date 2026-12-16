const EMPTY_VALUE_TOKENS = new Set([
  "unknown",
  "n/a",
  "-",
  "undefined",
  "null",
  "?",
]);

const DISPLAY_STATUS_MAP: Record<string, string> = {
  ongoing: "Berlanjut",
  publishing: "Berlanjut",
  berlanjut: "Berlanjut",
  "sedang terbit": "Berlanjut",
  completed: "Tamat",
  finished: "Tamat",
  tamat: "Tamat",
  selesai: "Tamat",
  hiatus: "Jeda",
  "on hiatus": "Jeda",
  jeda: "Jeda",
  cancelled: "Dihentikan",
  canceled: "Dihentikan",
  discontinued: "Dihentikan",
  dihentikan: "Dihentikan",
  dibatalkan: "Dihentikan",
};

/**
 * Formats a comic format enum/string for UI display.
 * Suppresses sentinel values such as "unknown" or "N/A".
 */
export function formatDisplayFormat(value?: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || EMPTY_VALUE_TOKENS.has(trimmed.toLowerCase())) {
    return null;
  }
  return trimmed.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Normalizes a publication status into localized Indonesian UI copy.
 * Suppresses unknown or unrecognized status values instead of rendering raw enums.
 */
export function formatDisplayStatus(value?: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!normalized || EMPTY_VALUE_TOKENS.has(normalized)) {
    return null;
  }
  return DISPLAY_STATUS_MAP[normalized] ?? null;
}
