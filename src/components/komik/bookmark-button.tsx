"use client";

import * as React from "react";
import { useMounted } from "@/shared/hooks/use-mounted";
import type { MangaItem } from "@/shared/types/source";
import { useLibraryStore } from "@/shared/store/library-store";
import { getReadingOwnerRevision, getLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { cn } from "@/shared/utils/cn";
import { BookmarkSimple } from "@phosphor-icons/react";
import { toast } from "@/shared/lib/notify";
import { spawnHankoPress } from "@/shared/lib/ink-fx";

import { useReducedMotion } from "motion/react";

export interface BookmarkButtonProps {
  sourceId: string;
  manga: MangaItem & { vibeTags?: string[]; canonicalId?: string };
  className?: string;
  variant?: "button" | "shiori";
}

export function BookmarkButton({
  sourceId,
  manga,
  className,
  variant = "button",
}: BookmarkButtonProps) {
  const isMounted = useMounted();
  const rawIsInLibrary = useLibraryStore((state) => state.isInLibrary(sourceId, manga.id));
  const isInLibrary = isMounted ? rawIsInLibrary : false;
  const toggleLibrary = useLibraryStore((state) => state.toggleLibrary);
  const reducedMotion = useReducedMotion();
  const [slamming, setSlamming] = React.useState(false);
  const slamTimerRef = React.useRef<number | null>(null);
  const identity = manga.verifiedCatalogIdentity;
  const verified = identity?.refs.some(ref => ref.sourceId === sourceId && ref.mangaId === manga.id)
    ? identity : undefined;

  React.useEffect(() => {
    if (isMounted && verified) {
      useLibraryStore.getState().recordVerifiedCatalogIdentity(verified.workId, verified.refs);
    }
  }, [isMounted, verified]);

  React.useEffect(() => {
    return () => {
      if (slamTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(slamTimerRef.current);
      }
    };
  }, []);

  const buildPayload = () => {
    const timestamp = new Date().toISOString();
    return {
      sourceId,
      mangaId: manga.id,
      title: manga.title,
      vibeTags: manga.vibeTags ?? manga.genres,
      canonicalId: manga.canonicalId,
      isNsfw: manga.isNsfw,
      coverUrl: manga.coverUrl,
      author: manga.author,
      status: manga.status,
      format: manga.format,
      canonicalWorkId: verified?.workId,
      linkedSources: verified?.refs
        .filter(ref => ref.sourceId !== sourceId || ref.mangaId !== manga.id)
        .map(ref => ({ ...ref, addedAt: Date.now(), matchConfidence: "CONFIRMED" as const })),
      addedAt: timestamp,
      updatedAt: timestamp,
    };
  };

  const handleBookmarkClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const owner = getLocalDataOwnerUid();
    const revision = getReadingOwnerRevision();
    const library = useLibraryStore.getState();
    const wasSaved = library.isInLibrary(sourceId, manga.id);
    const savedItem = wasSaved ? library.getLibraryItem(sourceId, manga.id) : undefined;
    const payload = buildPayload();
    toggleLibrary(payload);
    const after = useLibraryStore.getState().getLibraryItem(sourceId, manga.id);

    if (variant === "shiori") {
      if (!reducedMotion && typeof window !== "undefined") {
        setSlamming(true);
        if (slamTimerRef.current !== null) {
          window.clearTimeout(slamTimerRef.current);
        }
        slamTimerRef.current = window.setTimeout(() => {
          setSlamming(false);
          slamTimerRef.current = null;
        }, 280);
      }
    } else {
      spawnHankoPress(e);
    }

    (wasSaved ? toast.info : toast.success)(
      wasSaved
        ? "Dihapus dari Library"
        : "Disimpan ke Library",
      {
        description: manga.title,
        action: {
          label: "Urungkan",
          onClick: () => {
            if (owner !== getLocalDataOwnerUid() || revision !== getReadingOwnerRevision()) return;
            const current = useLibraryStore.getState();
            if (current.getLibraryItem(sourceId, manga.id) !== after) return;
            if (savedItem) current.addToLibrary({ ...savedItem, updatedAt: new Date().toISOString() });
            else current.removeFromLibrary(sourceId, manga.id);
          },
        },
      }
    );
  };

  const label = isInLibrary ? `Hapus ${manga.title} dari rak` : `Simpan ${manga.title} ke rak`;

  if (variant === "shiori") {
    return (
      <button
        type="button"
        onClick={handleBookmarkClick}
        className={cn(
          "shiori-btn",
          slamming && !reducedMotion && "shiori-slam",
          className
        )}
        aria-label={label}
        aria-pressed={isInLibrary}
      >
        <svg viewBox="0 0 30 40" className="shiori-svg" aria-hidden="true">
          <path
            d="M2 1 H28 V37 L15 28.5 L2 37 Z"
            fill={isInLibrary ? "var(--accent-fill)" : "var(--bg-paper)"}
            stroke="var(--ink-primary)"
            strokeWidth={2.2}
            strokeLinejoin="round"
          />
          {isInLibrary ? (
            <path
              d="M10 15.5 L13.5 19 L20.5 11.5"
              fill="none"
              stroke="var(--accent-on-fill)"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
        </svg>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleBookmarkClick}
      className={cn(
        "ink-btn ink-btn-icon size-11 group relative",
        isInLibrary && "ink-btn-primary",
        className
      )}
      aria-label={label}
      aria-pressed={isInLibrary}
    >
      <BookmarkSimple
        size={19}
        weight={isInLibrary ? "fill" : "regular"}
        aria-hidden="true"
      />
    </button>
  );
}
