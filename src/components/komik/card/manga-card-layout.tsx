"use client";

import type { ComponentProps, CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { Star } from "@phosphor-icons/react";
import type { ReleaseRelativeTime } from "@/shared/utils/date";
import { cn } from "@/shared/utils/cn";
import {
  MangaCardCoverFrame,
  MangaCardMeta,
  MangaCardTitle,
  mangaCardInteraction,
  mangaCardSurface,
} from "./primitives";

// Every card uses one cover, title and metadata layout. Actions stay outside
// the main link so menus, reading and scheduling have distinct hit targets.
interface MangaCardLayoutProps {
  variant: "grid" | "list" | "progress" | "schedule" | "leaderboard";
  hasMenu?: boolean;
  title: string;
  cover: ReactNode;
  metadata?: ReactNode;
  coverClassName?: string;
  chapter?: ReactNode;
  releaseTime?: ReleaseRelativeTime | null;
  format?: ReactNode;
  score?: number | null;
  rank?: number;
  stamps?: ReactNode;
  details?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  revealIndex?: number;
  link?: Pick<ComponentProps<typeof Link>, "href" | "aria-label" | "aria-description" | "aria-disabled" | "aria-haspopup" | "onClick">;
}

export function MangaCardLayout({
  variant, title, cover, metadata, chapter, releaseTime, format, score, rank, stamps, details,
  actions, children, className, coverClassName, style, revealIndex, link, hasMenu,
}: MangaCardLayoutProps) {
  const grid = variant === "grid";
  const list = variant === "list";
  const row = variant === "leaderboard";
  const personal = variant === "progress" || variant === "schedule";
  const layout = cn(
    "flex min-w-0 gap-3 rounded-md",
    grid ? "flex-col gap-2" : row ? "items-center px-1.5" : "items-start",
    list && "gap-2.5",
    list && "pb-4",
    row && className
  );
  const rankNumber = String(rank).padStart(2, "0");
  const rankStamp = rank !== undefined && (
    <span className={cn(
      "ink-caption",
      row ? "rank-num-pill shrink-0 gap-0 tabular-nums" : "ink-caption-sm absolute top-1.5 left-1.5",
      rank <= 3 && "ink-caption-accent"
    )}>
      {row ? <><span aria-hidden="true">#</span><span>{rankNumber}</span></> : `#${rankNumber}`}
    </span>
  );
  const body = (
    <>
      {row && rankStamp}
      <MangaCardCoverFrame data-card-slot="cover" className={cn(
        "border-ink-hairline",
        !row && "rounded-md",
        (grid || list) && "vt-hover",
        grid ? "w-full" : list ? "w-[var(--manga-list-cover-width)]" : "w-17 sm:w-19",
        coverClassName
      )}>
        {cover}
        {!row && rankStamp}
        {stamps && (
          <div className="absolute inset-x-1.5 bottom-1.5 flex flex-col items-start gap-1">
            {stamps}
          </div>
        )}
      </MangaCardCoverFrame>
      <div data-card-slot="content" className={cn("flex min-w-0 flex-col", grid ? "w-full" : "flex-1", row ? "gap-0.5" : list ? "manga-card-list-content gap-1" : "gap-1.5", grid && "manga-card-grid-content")}>
        <MangaCardTitle
          as={row ? "h4" : "h3"}
          density={row ? "compact" : "default"}
          lines={2}
          className={cn(
            "font-display font-semibold", (grid || list) && "vt-title-hover",
            list && (title.length > 55 ? "text-sm sm:text-sm leading-tight" : "text-base sm:text-base leading-tight"),
            grid && title.length > 55 && "text-sm sm:text-sm",
            !grid && hasMenu && (list ? "me-14" : "pr-10"), mangaCardInteraction.title
          )}
          title={title}
        >
          {title}
        </MangaCardTitle>
        {(grid || list) ? (
          <>
            <div data-card-slot="release-metadata" className={cn("manga-card-release-meta empty:hidden", list && hasMenu && "me-14")}>
              {(metadata || (grid && format)) && <div data-card-slot="source" className="manga-card-release-source">
                {metadata}
                {grid && format && <MangaCardMeta className="shrink-0 text-text-muted leading-4">{format}</MangaCardMeta>}
              </div>}
              {(chapter || Number(score) > 0) && <div data-card-slot="chapter-rating" className="manga-card-chapter-rating">
                {chapter && <MangaCardMeta className="manga-card-release-chapter" title={typeof chapter === "string" ? chapter : undefined}>
                  {list && typeof chapter === "string" && /^Chapter\s+\d/i.test(chapter) ? chapter.replace(/^Chapter\s+/i, "Ch. ") : list && typeof chapter === "string" && /^\d+(?:[.,]\d+)?$/.test(chapter) ? `Ch. ${chapter}` : chapter}
                </MangaCardMeta>}
                {Number(score) > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold tabular-nums text-text-secondary">
                  <span className="sr-only">Nilai </span>
                  <Star weight="fill" size={12} className="text-semantic-warning" aria-hidden="true" />
                  {Number(score).toFixed(1)}
                </span>}
              </div>}
              {releaseTime && <span data-card-slot="release-time" aria-label={releaseTime.label} title={releaseTime.label} className="manga-card-release-time text-xs text-text-muted">
                <span aria-hidden="true" className="manga-card-release-time-full">{releaseTime.label}</span>
                <span aria-hidden="true" className="manga-card-release-time-compact">{releaseTime.compact}</span>
              </span>}
            </div>
            {list && format && <MangaCardMeta className="text-text-muted truncate leading-4">{format}</MangaCardMeta>}
          </>
        ) : <>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 empty:hidden">
          {metadata}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
          {chapter && <MangaCardMeta className={row ? "min-w-0 truncate text-xs text-text-muted" : "line-clamp-2 wrap-anywhere"}>{chapter}</MangaCardMeta>}
          {Number(score) > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold tabular-nums text-text-secondary">
              <span className="sr-only">Nilai </span>
              <Star weight="fill" size={row ? 12 : 14} className="text-semantic-warning" aria-hidden="true" />
              {Number(score).toFixed(1)}
            </span>
          )}
        </div>
        </>}
        {details}
      </div>
    </>
  );
  return (
    <motion.article
      data-manga-card={variant}
      initial={revealIndex !== undefined ? { opacity: 0, y: 8 } : undefined}
      whileInView={revealIndex !== undefined ? { opacity: 1, y: 0 } : undefined}
      viewport={{ once: true, amount: 0.1 }}
      transition={{ ease: "easeOut", duration: 0.25, delay: revealIndex !== undefined && revealIndex < 6 ? revealIndex * 0.04 : 0 }}
      className={cn(
        "group relative flex w-full min-w-0 flex-col",
        row && mangaCardSurface({ kind: "row" }),
        list && "manga-card-list border-b border-ink-hairline",
        personal && "gap-3 rounded-xl border border-ink-hairline bg-surface-raised p-3",
        !row && className
      )}
      style={style}
    >
      {link ? (
        <Link
          {...link}
          prefetch={false}
          transitionTypes={["nav-forward"]}
          className={cn(layout, mangaCardInteraction.link, link["aria-disabled"] && "cursor-not-allowed")}
        >
          {body}
        </Link>
      ) : <div className={layout}>{body}</div>}
      {actions && <div className="mt-auto flex min-w-0 flex-wrap items-center gap-3">{actions}</div>}
      {children}
    </motion.article>
  );
}
