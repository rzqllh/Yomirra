import * as React from "react"
import Link from "next/link"
import { getReaderHref } from "@/shared/lib/routes"
import { beginNavigationIntent } from "@/shared/lib/navigation-intent"
import { ChapterDownloadButton } from "@/components/komik/chapter-download-button"
import { NoticeBadge } from "./notice-badge"
import { cn } from "@/shared/utils/cn"
import { CaretRight, Lock, Check } from "@phosphor-icons/react"

interface ChapterRowProps {
  sourceId: string
  mangaId: string
  chapterId: string
  chapterTitle: string
  mangaTitle: string
  offlineSafe?: boolean
  date: string | number | Date
  isRead?: boolean
  isLastRead?: boolean
  isLocked?: boolean
  isNotice?: boolean
  returnTo?: string
}

export function ChapterRow({
  sourceId,
  mangaId,
  chapterId,
  chapterTitle,
  mangaTitle,
  offlineSafe,
  date,
  isRead = false,
  isLastRead = false,
  isLocked = false,
  isNotice = false,
  returnTo
}: ChapterRowProps) {

  // Format date safely
  const formattedDate = React.useMemo(() => {
    if (!date) return "";
    const d = new Date(date);
    // If it's not a valid date (like "20 jam lalu"), just return the string
    if (isNaN(d.getTime())) return String(date);
    return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  }, [date]);

  const readerHref = getReaderHref(sourceId, mangaId, chapterId, returnTo);

  const content = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {isRead && !isLastRead && (
            <span className="chapter-check-badge" title="Sudah dibaca">
              <Check aria-hidden="true" size={12} weight="bold" />
            </span>
          )}
          <h4 className={cn(
            "truncate font-display text-sm font-extrabold tracking-tight",
            isLastRead ? "text-accent" : isRead ? "text-text-secondary" : "text-text-primary"
          )}>
            {chapterTitle}
          </h4>
          {isLocked && (
            <span className="ink-caption ink-caption-sm ink-badge-warn flex shrink-0 items-center gap-1">
              <Lock aria-hidden="true" size={11} />
              Terkunci
            </span>
          )}
          {isNotice && <NoticeBadge />}
          {!isNotice && !isRead && !isLastRead && !isLocked && (
            <span className="ink-caption ink-caption-sm ink-caption-accent shrink-0" aria-label="Belum dibaca">
              Baru
            </span>
          )}
          {isLastRead && (
            <span className="ink-caption ink-caption-sm ink-caption-accent shrink-0">
              Terakhir
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate font-mono text-xs font-medium text-text-muted">{formattedDate}</p>
      </div>
    </>
  );

  const rowContentClass = "flex min-h-11 min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2.5 sm:px-3 sm:py-3";

  return (
    <article
      className={cn(
        "chapter-row-ink flex items-center gap-1 border-b border-b-ink-hairline px-1.5",
        isLastRead && "chapter-row-ink-reading",
        isRead && !isLastRead && "chapter-row-ink-read",
        !isNotice && !isRead && !isLastRead && !isLocked && "chapter-row-ink-new",
        !isLocked && "focus-within:bg-surface-hover"
      )}
    >
      {isLocked ? (
        <div className={rowContentClass} aria-disabled="true">{content}</div>
      ) : (
        <>
          <Link
            href={readerHref}
            onClick={() => beginNavigationIntent(readerHref)}
            aria-label={isNotice ? `Baca Info: ${chapterTitle}` : isLastRead ? `Lanjutkan bacaan terakhir: ${chapterTitle}` : isRead ? `Baca ulang ${chapterTitle}` : `Belum dibaca: baca ${chapterTitle}`}
            aria-current={isLastRead || undefined}
            className={cn(rowContentClass, "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent active:bg-accent/10 cursor-pointer select-none")}
          >
            {content}
            <CaretRight aria-hidden="true" size={14} className="shrink-0 text-text-muted/60" />
          </Link>
          <ChapterDownloadButton
            sourceId={sourceId}
            mangaId={mangaId}
            chapterId={chapterId}
            chapterTitle={chapterTitle}
            mangaTitle={mangaTitle}
            offlineSafe={offlineSafe}
          />
        </>
      )}
    </article>
  )
}
