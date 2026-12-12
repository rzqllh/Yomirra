import type { MetadataWork } from "@/shared/lib/metadata-catalog";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import type { ExternalWorkIds } from "@/shared/sources/source-types";
import { normalizeExternalWorkIds } from "@/shared/lib/external-work-ids";
import { findLocalMetadataWorks } from "./local-catalog-index";

const MAX_MATCHES = 3;

type VerifiedMetadataWork = MetadataWork & { verifiedFirstPartyDescription?: boolean };

function sanitizeMetadataDescription(work: VerifiedMetadataWork): MetadataWork {
  if (work.verifiedFirstPartyDescription === true || !("description" in work)) return work;
  const safeWork = { ...work };
  delete safeWork.description;
  return safeWork;
}

export async function matchMangaBakaWorks(query: string, allRatings = false, externalWorkIds?: ExternalWorkIds): Promise<MetadataWork[]> {
  const title = query.trim().normalize("NFKC");
  if (title.length < 3 || title.length > 160 || !normalizeTitle(title)) return [];
  const works = findLocalMetadataWorks({ titles: [title], externalWorkIds: normalizeExternalWorkIds(externalWorkIds) });
  if (!works || works.length > MAX_MATCHES || (!allRatings && works.some(work => work.contentRating !== "safe"))) return [];
  return works.map(sanitizeMetadataDescription);
}

export async function getPublicMetadataWork(_id: number): Promise<MetadataWork | null> {
  // Raw metadata-only records are outside the readable projection.
  return null;
}
