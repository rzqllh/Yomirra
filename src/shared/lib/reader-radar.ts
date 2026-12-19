import type { ReaderRadar } from "@/shared/sources/source-types";
import type { SearchHit } from "@/shared/types/search";

export const radarGroups = {
  mcArchetype: "Tokoh utama",
  tone: "Nuansa",
  pacing: "Tempo",
  flags: "Penanda",
} satisfies Record<keyof ReaderRadar, string>;

export type RadarField = keyof ReaderRadar;
export const radarFields = Object.keys(radarGroups) as RadarField[];

export interface RadarPage {
  facets: Record<RadarField, string[]>;
  items: SearchHit[];
  total: number;
  hasNextPage: boolean;
}

export function radarValues(radar: ReaderRadar, field: RadarField) {
  const values = radar[field];
  return [...new Set((Array.isArray(values) ? values : [values]).map((label) =>
    label.trim().toLowerCase().replace(/[\s_]+/g, "-"),
  ).filter(Boolean))];
}

export function radarLabel(value: string) {
  const labels: Record<string, string> = {
    fast: "Cepat", medium: "Sedang", "slow-burn": "Slow burn", "non-harem": "Non-harem",
  };
  return Object.hasOwn(labels, value) ? labels[value] : value.charAt(0).toUpperCase() + value.slice(1).replaceAll("-", " ");
}
