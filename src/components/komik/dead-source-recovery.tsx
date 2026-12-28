"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { Warning, BookOpen, ArrowLeft, ArrowRight } from "@phosphor-icons/react";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { MangaSourceSelector } from "./manga-source-selector";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/chrome/header";
import { getReaderHref } from "@/shared/lib/routes";
import type { SourceErrorCode } from "@/shared/sources/source-types";


interface DeadSourceRecoveryProps {
  sourceId: string;
  mangaId: string;
  health?: {
    status: "BROKEN" | "RATE_LIMITED" | "DEGRADED";
    errorCode?: SourceErrorCode;
    message?: string;
  };
}

export function DeadSourceRecovery({ sourceId, mangaId, health = { status: "BROKEN", errorCode: "SOURCE_DOWN" } }: DeadSourceRecoveryProps) {
  const router = useRouter();
  const libraryItem = useLibraryStore((state) =>
    state.resolveBySourceRef(sourceId, mangaId) ?? state.getLibraryItem(sourceId, mangaId)
  );

  const highestMilestone = useHistoryStore((state) =>
    state.getHighestMilestoneForManga(sourceId, mangaId)
  );
  const latestRead = useHistoryStore((state) =>
    state.getLatestForManga(sourceId, mangaId)
  );
  const historyItem = highestMilestone || latestRead;

  const allDownloads = useDownloadStore((state) => state.downloads);
  const offlineChapters = useMemo(() => {
    return Object.values(allDownloads).filter(
      (d) => d.sourceId === sourceId && d.mangaId === mangaId && d.status === "downloaded"
    );
  }, [allDownloads, sourceId, mangaId]);

  const sourceMeta = getSourceMetadata(sourceId);
  const sourceName = sourceMeta?.name ?? "Sumber ini";
  const knownTitle = libraryItem?.title ?? historyItem?.mangaTitle ?? "Komik ini";
  const knownCover = libraryItem?.coverUrl ?? historyItem?.coverUrl;
  const knownAuthor = libraryItem?.author;

  return (
    <div className="min-h-screen flex flex-col w-full relative pb-24">
      <div className="md:hidden">
        <div className="px-4 pt-[calc(var(--mobile-header-height,56px)+var(--safe-top,0px)+16px)] md:px-8 md:pt-8">
          <PageHeader title="Sumber sedang bermasalah" showBack headingOwner="content" />
        </div>
      </div>

      <div className="w-full max-w-2xl mx-auto px-4 pt-12 md:pt-20 flex flex-col items-center">
        {/* Manga Preview Card */}
        <div className="w-full bg-surface-raised border border-border-subtle rounded-xl p-6 shadow-sm flex flex-col items-center text-center">
          {knownCover && (
            <div className="relative w-28 h-40 rounded-md overflow-hidden shadow-md mb-4 border border-border-subtle shrink-0">
              <Image
                src={knownCover}
                alt={knownTitle}
                fill
                className="object-cover"
                unoptimized
              />
            </div>
          )}

          <h1 className="text-xl md:text-2xl font-bold text-text-primary mb-1">
            {knownTitle}
          </h1>
          {knownAuthor && (
            <p className="text-sm text-text-muted mb-3">{knownAuthor}</p>
          )}

          {/* Warning Banner */}
          <div className="w-full mt-2 mb-6 p-4 rounded-md bg-status-warning-bg border border-status-warning-fg/20 text-left flex items-start gap-3">
            <Warning size={24} weight="fill" className="text-status-warning-fg shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-semibold text-status-warning-fg">
                {health.status === "RATE_LIMITED"
                  ? `${sourceName} sedang membatasi permintaan`
                  : health.status === "DEGRADED"
                    ? `${sourceName} sedang bermasalah`
                    : `${sourceName} tidak tersedia`}
              </p>
              <p className="text-text-muted mt-1 leading-relaxed">
                Kamu bisa mencoba lagi atau pindah ke sumber lain tanpa kehilangan data bacaan.
              </p>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-col sm:flex-row gap-3 w-full justify-center">
            {knownTitle !== "Komik ini" && <MangaSourceSelector sourceId={sourceId} mangaId={mangaId} title={knownTitle} />}
            <Button
              variant="outline"
              onClick={() => router.back()}
              className="gap-2 w-full sm:w-auto min-h-11 rounded-sm"
            >
              <ArrowLeft size={18} />
              Kembali
            </Button>
          </div>
        </div>

        {/* Offline Chapters Available */}
        {offlineChapters.length > 0 && (
          <div className="w-full mt-6 bg-surface-raised border border-border-subtle rounded-xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <BookOpen size={20} className="text-accent" />
              <h2 className="text-base font-semibold text-text-primary">
                Tersedia Offline ({offlineChapters.length} chapter)
              </h2>
            </div>
            <p className="text-xs text-text-muted mb-4">
              Chapter berikut telah diunduh dan dapat dibaca meskipun sumber sedang offline.
            </p>
            <div className="divide-y divide-border-subtle">
              {offlineChapters.map((ch) => (
                <Link
                  key={ch.chapterId}
                  href={getReaderHref(sourceId, mangaId, ch.chapterId)}
                  className="flex min-h-11 items-center justify-between py-2.5 hover:text-accent transition-colors"
                >
                  <span className="text-sm font-medium">{ch.chapterTitle}</span>
                  <span className="inline-flex items-center gap-1 text-xs text-accent">
                    <span>Baca Offline</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>

    </div>
  );
}
