"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Warning } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/shared/api-client";
import { useEligibleMirrors } from "@/shared/hooks/use-eligible-mirrors";
import { useShortChapters } from "@/shared/hooks/use-short-chapters";
import { chapterBindingKey } from "@/shared/lib/canonical-chapters";
import { getReaderHref } from "@/shared/lib/routes";
import { findGapRescue, validateChapter, type ChapterGap, type ChapterIssue } from "@/shared/lib/sources/chapter-validator";
import { updateQueue } from "@/shared/lib/update-queue";
import { sourceReadScope } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import type { MangaDetail } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";

interface MirrorContext {
  detail: MangaDetail;
  sourceId: string;
  returnTo?: string;
  onRescue?: () => void;
}

function GapRescue({ gap, detail, sourceId, returnTo, onRescue }: MirrorContext & { gap: ChapterGap }) {
  const mirrors = useEligibleMirrors(sourceId, detail);
  const scope = useSettingsStore(sourceReadScope);
  const short = useShortChapters();
  // Every gap in a title shares the same scoped chapter lists, even across virtual rows.
  const targets = mirrors.map(mirror => ({ sourceId: mirror.sourceId, mangaId: mirror.sourceSlug }));
  const query = useQuery({
    queryKey: ["chapter-gap-mirrors", detail.canonicalId, targets, scope],
    enabled: targets.length > 0,
    staleTime: 180_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => Promise.allSettled(targets.map(target =>
      updateQueue.run(target.sourceId, async () => {
        const chapters = await apiClient.getChapters(target.sourceId, target.mangaId, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        });
        if (!Array.isArray(chapters) || chapters.some(chapter => !chapter || typeof chapter.id !== "string")) {
          throw new Error("Daftar chapter tidak valid.");
        }
        return { ...target, chapters };
      }, signal))),
  });
  const rescue = useMemo(() => query.data?.flatMap(result => {
    if (result.status !== "fulfilled") return [];
    const { sourceId, mangaId, chapters } = result.value;
    const candidates = chapters.map(chapter => validateChapter(chapter, detail,
      short.has(chapterBindingKey({ sourceId, mangaId, chapterId: chapter.id }))));
    const match = findGapRescue(gap, mangaId, candidates, detail);
    return match ? [{ ...match, sourceId, mangaId }] : [];
  }).sort((a, b) => a.number - b.number)[0], [query.data, gap, detail, short]);
  if (!targets.length) return null;
  if (rescue) {
    const name = getSourceMetadata(rescue.sourceId)?.name ?? rescue.sourceId;
    return (
      <Link className="inline-flex min-h-11 items-center rounded-sm text-sm font-semibold text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
        href={getReaderHref(rescue.sourceId, rescue.mangaId, rescue.chapter.id, returnTo)}
        replace={!!onRescue} onNavigate={onRescue} prefetch={false}>
        Ch. {rescue.number} tersedia di {name}
      </Link>
    );
  }
  if (query.isError || query.data?.some(result => result.status === "rejected")) {
    return (
      <Button variant="ghost" size="sm" className="min-h-11 text-xs" disabled={query.isFetching}
        onClick={() => void query.refetch()}>
        {query.isFetching ? "Memeriksa sumber lain…" : "Cek ulang sumber lain"}
      </Button>
    );
  }
  if (query.isFetching) return <span role="status">Memeriksa sumber lain…</span>;
  return null;
}

export function ChapterSequenceWarning({ issue, context }: { issue: ChapterIssue; context?: MirrorContext }) {
  const { gap, duplicate, number } = issue;
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-lg bg-semantic-warning/10 px-3 py-2 text-xs leading-relaxed text-text-primary">
      <Warning aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" size={16} />
      <div className="flex min-w-0 flex-col items-start">
        {duplicate && <span>Nomor chapter {number} muncul lebih dari sekali.</span>}
        {gap && <span>Chapter {gap.first}{gap.last > gap.first && "–" + gap.last} tidak ada di sumber ini.</span>}
        {gap && context?.detail.mirrors?.length ? <GapRescue {...context} gap={gap} /> : null}
      </div>
    </div>
  );
}
