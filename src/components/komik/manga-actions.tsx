"use client";

import * as React from "react";
import { useLibraryStore } from "@/shared/store/library-store";
import { BookmarkSimple } from "@phosphor-icons/react";
import { toast } from "@/shared/lib/notify";
import { MangaRating } from "./manga-rating";
import { Button } from "@/components/ui/button";

interface MangaActionsProps {
  sourceId: string;
  mangaId: string;
  title: string;
  vibeTags?: string[];
  format?: string;
  canonicalId?: string;
  coverUrl: string;
  author?: string;
  status?: string;
  isNsfw?: boolean;
  manifestUrl?: string; // We can use this to open webview
}

export function MangaActions({
  sourceId,
  mangaId,
  title,
  vibeTags,
  format,
  canonicalId,
  coverUrl,
  author,
  status,
  isNsfw,
}: MangaActionsProps) {
  const [isMounted, setIsMounted] = React.useState(false);

  React.useEffect(() => {
    const t = setTimeout(() => setIsMounted(true), 0);
    return () => clearTimeout(t);
  }, []);

  const rawIsInLibrary = useLibraryStore((state) => state.isInLibrary(sourceId, mangaId));
  const isInLibrary = isMounted ? rawIsInLibrary : false;
  const toggleLibrary = useLibraryStore((state) => state.toggleLibrary);

  const handleToggle = () => {
    const wasInLibrary = useLibraryStore.getState().isInLibrary(sourceId, mangaId);
    toggleLibrary({
      sourceId,
      mangaId,
      title,
      vibeTags,
      format,
      canonicalId,
      coverUrl,
      author,
      status,
      isNsfw,
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const toastId = `bookmark-toggle-${sourceId}-${mangaId}`;

    if (wasInLibrary) {
      toast.info("Dihapus dari Library", { id: toastId, description: title });
    } else {
      toast.success("Tersimpan di Library", { id: toastId, description: title });
    }
  };

  return (
    <>
      <Button
        type="button"
        variant={isInLibrary ? "accent" : "secondary"}
        onClick={handleToggle}
        aria-label={isInLibrary ? "Hapus dari Library" : "Simpan ke Library"}
        className="gap-1.5 px-3"
      >
        <BookmarkSimple
          size={18}
          weight={isInLibrary ? "fill" : "regular"}
          className="shrink-0"
        />
        <span className="min-w-0 truncate text-xs font-semibold tracking-tight leading-tight">
          {isInLibrary ? "Tersimpan" : "Simpan"}
        </span>
      </Button>

      <MangaRating
        sourceId={sourceId}
        mangaId={mangaId}
        variant="action"
        mangaDetail={{ title, coverUrl, author, status, isNsfw }}
      />
    </>
  );
}
