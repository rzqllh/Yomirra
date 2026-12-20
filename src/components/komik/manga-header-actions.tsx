"use client";

import * as React from "react";
import { ShareNetwork, Bell, BellSlash } from "@phosphor-icons/react";
import { toast } from "sonner";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useMounted } from "@/shared/hooks/use-mounted";
import { IncognitoToggle } from "@/components/chrome/incognito-toggle";
import { cn } from "@/shared/utils/cn";

interface MangaHeaderActionsProps {
  sourceId: string;
  mangaId: string;
  title: string;
  manifestUrl?: string;
}

export function MangaHeaderActions({
  sourceId,
  mangaId,
  title,
  manifestUrl,
}: MangaHeaderActionsProps) {
  const isMounted = useMounted();

  const mangaKey = `${sourceId}::${mangaId}`;
  const mutedMangaKeys = useSettingsStore((state) => state.mutedMangaKeys);
  const muteManga = useSettingsStore((state) => state.muteManga);
  const unmuteManga = useSettingsStore((state) => state.unmuteManga);
  const rawIsInLibrary = useLibraryStore((state) => state.isInLibrary(sourceId, mangaId));
  const isInLibrary = isMounted && rawIsInLibrary;
  const isMuted = isMounted && mutedMangaKeys.includes(mangaKey);

  const handleToggleMute = () => {
    if (!rawIsInLibrary) {
      toast.info("Simpan komik ini terlebih dahulu untuk mengaktifkan notifikasi pembaruan");
      return;
    }

    if (isMuted) {
      unmuteManga(mangaKey);
      toast.success("Notifikasi diaktifkan untuk manga ini");
    } else {
      muteManga(mangaKey);
    }
  };

  const handleShare = async () => {
    const url = manifestUrl || window.location.href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url });
      } catch (error) {
        if (
          !error ||
          typeof error !== "object" ||
          !("name" in error) ||
          error.name !== "AbortError"
        ) {
          toast.error("Tautan gagal dibagikan", { description: url });
        }
      }
      return;
    }

    // navigator.clipboard is secure-context only and rejects on older Safari;
    // writeText also needs user activation, so keep the failure path quiet.
    try {
      if (typeof navigator.clipboard?.writeText !== "function") {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(url);
      toast.success("Tautan Disalin", {
        description: "Tautan komik berhasil disalin ke papan klip.",
      });
    } catch {
      toast.error("Tautan gagal disalin", { description: url });
    }
  };

  return (
    <div className="flex items-center gap-2 shrink-0 pointer-events-auto">
      <IncognitoToggle />
      <button
        onClick={handleShare}
        aria-label="Bagikan"
        className="flex size-11 items-center justify-center rounded-xl border border-transparent bg-transparent text-text-primary shadow-none transition-colors hover:bg-surface-hover/60 active:scale-95 shrink-0 select-none outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1"
      >
        <ShareNetwork size={20} weight="regular" />
      </button>

      <button
        onClick={handleToggleMute}
        aria-label={
          !isInLibrary
            ? "Notifikasi pembaruan (simpan komik terlebih dahulu)"
            : isMuted
            ? "Bunyikan notifikasi"
            : "Senyapkan notifikasi"
        }
        className={cn(
          "flex size-11 items-center justify-center rounded-xl border border-transparent bg-transparent shadow-none transition-colors shrink-0 select-none outline-none active:scale-95 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1",
          isMounted && isMuted
            ? "border-accent/30 bg-accent/15 text-accent"
            : "text-text-primary hover:bg-surface-hover/60"
        )}
      >
        {isMounted && isMuted ? (
          <BellSlash size={20} weight="fill" />
        ) : (
          <Bell size={20} weight={isMounted && isInLibrary ? "regular" : "regular"} />
        )}
      </button>
    </div>
  );
}
