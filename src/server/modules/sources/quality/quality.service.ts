import { qualityKey, type SharedChapterEvidence } from "@/shared/lib/source-quality";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { QualityRefs } from "./quality.schema";
import { isQualityReadAvailable, prepareQualityCacheRequests, readQualityEvidence, reserveQualityRead } from "./quality.repository";

export async function getSharedQualityEvidence(input: QualityRefs, options: SourceReadOptions): Promise<SharedChapterEvidence> {
  if (!isQualityReadAvailable()) return {};
  // Never admit restricted or dynamic source evidence.
  const refs = [...new Map(input.map(ref => [qualityKey(ref.sourceId, ref.mangaId), ref])).values()];
  const requests = await prepareQualityCacheRequests(refs, options);
  if (new Set(requests.map(r => r.ref.sourceId)).size < 2 || !await reserveQualityRead()) return {};
  const result: SharedChapterEvidence = {};
  let bytes = 0;
  for (const { ref, evidence } of await readQualityEvidence(requests)) {
    if (evidence) {
      const key = qualityKey(ref.sourceId, ref.mangaId);
      bytes += JSON.stringify([key, evidence]).length;
      if (bytes <= 128 * 1024) result[key] = evidence;
    }
  }
  return result;
}
