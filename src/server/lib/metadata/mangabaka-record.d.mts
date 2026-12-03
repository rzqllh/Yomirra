import type { MetadataWork } from "@/shared/lib/metadata-catalog";
import type { ExternalWorkIds } from "@/shared/sources/source-types";
export interface ParseCatalogRecordOptions {
  verifiedThirdPartyIdProviders?: ReadonlyArray<keyof ExternalWorkIds>;
  verifiedFirstPartyDescription?: boolean;
}
export function parseCatalogRecord(
  value: unknown,
  allRatings?: boolean,
  options?: ParseCatalogRecordOptions
): (MetadataWork & { verifiedFirstPartyDescription?: boolean }) | null;
