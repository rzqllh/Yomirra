import type { MangaSource } from "@/shared/sources/source-types";
import { sourceManifestRegistry } from "../manifest-registry";
import { ShinigamiSource } from "./shinigami";
import { KomikindoSource } from "./komikindo";
import { MangaDexSource } from "./mangadex";
import { KomikuSource } from "./komiku";
import { KomikuIISource } from "./komiku-ii";
import { AsuraScansSource } from "./asurascans";
import { KomikNesiaSource } from "./komiknesia";
import { DoujinDesuSource } from "./doujindesu";
import { KiryuuSource } from "./kiryuu";
import { WestMangaSource } from "./westmanga";

// Add new sources here
export const sources: MangaSource[] = [
  new ShinigamiSource(),
  new KomikindoSource(),
  new MangaDexSource(),
  new KomikuSource(),
  new KomikuIISource(),
  new AsuraScansSource(),
  new KomikNesiaSource(),
  new DoujinDesuSource(),
  new WestMangaSource(),
  new KiryuuSource(true),
];

export const sourceMap = new Map(sources.map((s) => [s.id, s]));

export const builtInSources: MangaSource[] = sources;

// Importing the registry validates every built-in manifest once at module load.
export const builtInSourceManifests = sourceManifestRegistry.list();
