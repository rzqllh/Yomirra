export const CATALOG_LANGUAGE_LABELS = {
  id: "Bahasa Indonesia",
  en: "English",
} as const;

export type CatalogLanguage = keyof typeof CATALOG_LANGUAGE_LABELS;

export function orderCatalogLanguages(selected: readonly CatalogLanguage[], preferred: readonly string[]) {
  return [...new Set([...preferred, ...selected])].filter((id) => selected.some((choice) => choice === id));
}
