import type { SourceManifestInput } from "@/shared/sources/source-manifest";
import { asurascansManifest } from "./asurascans";
import { doujindesuManifest } from "./doujindesu";
import { kiryuuManifest } from "./kiryuu";
import { komikindoManifest } from "./komikindo";
import { komiknesiaManifest } from "./komiknesia";
import { komikuIIManifest } from "./komiku-ii";
import { komikuManifest } from "./komiku";
import { mangadexManifest } from "./mangadex";
import { shinigamiManifest } from "./shinigami";
import { westmangaManifest } from "./westmanga";

/**
 * One isolated manifest per built-in source. Adding or patching a source
 * domain, URL pattern, header, selector, or parser quirk happens only in the
 * matching file under this directory.
 */
export const BUILT_IN_SOURCE_MANIFESTS: readonly SourceManifestInput[] = [
  shinigamiManifest,
  kiryuuManifest,
  komikindoManifest,
  mangadexManifest,
  komikuManifest,
  komikuIIManifest,
  asurascansManifest,
  komiknesiaManifest,
  doujindesuManifest,
  westmangaManifest,
];

export {
  asurascansManifest,
  doujindesuManifest,
  kiryuuManifest,
  komikindoManifest,
  komiknesiaManifest,
  komikuIIManifest,
  komikuManifest,
  mangadexManifest,
  shinigamiManifest,
  westmangaManifest,
};
