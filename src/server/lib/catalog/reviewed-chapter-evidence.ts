import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { createHash } from "node:crypto";
import { z } from "zod";
import { chapterBindingKey, type ReviewedChapterGroup } from "@/shared/lib/canonical-chapters";

const id = z.string().trim().min(1).max(256);
const identifier = id.regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const report = z.object({
  version: z.literal(1),
  groups: z.array(z.object({
    workId: identifier,
    id: identifier,
    language: z.string().regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/),
    evidence: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    bindings: z.array(z.object({ sourceId: identifier, mangaId: id, chapterId: id }).strict()).min(2).max(8),
  }).strict()).max(1000),
}).strict();

export function loadReviewedChapterGroups(
  body = readRuntimeEnv("YOMIRRA_REVIEWED_CHAPTER_EVIDENCE", process.env.YOMIRRA_REVIEWED_CHAPTER_EVIDENCE),
  approvedDigest = readRuntimeEnv("YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256", process.env.YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256),
): readonly ReviewedChapterGroup[] {
  if (!body || !approvedDigest || !/^[a-f0-9]{64}$/.test(approvedDigest) || Buffer.byteLength(body) > 256 * 1024) return [];
  if (createHash("sha256").update(body).digest("hex") !== approvedDigest) return [];
  try {
    const result = report.safeParse(JSON.parse(body));
    if (!result.success) return [];
    const chapterKeys = new Set<string>();
    const groupKeys = new Set<string>();
    for (const group of result.data.groups) {
      const groupKey = JSON.stringify([group.workId, group.id]);
      if (groupKeys.has(groupKey)) return [];
      groupKeys.add(groupKey);
      for (const binding of group.bindings) {
        const key = chapterBindingKey(binding);
        if (chapterKeys.has(key)) return [];
        chapterKeys.add(key);
      }
    }
    return result.data.groups;
  } catch {
    return [];
  }
}
