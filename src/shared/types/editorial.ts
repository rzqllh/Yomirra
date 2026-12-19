import type { SearchHit } from "./search";

export interface EditorialShelf {
  slug: string;
  title: string;
  subtitle: string;
  items: SearchHit[];
}
