"use client";

import { DownloadSimple, CheckCircle, XCircle, CircleNotch, Pause } from "@phosphor-icons/react";
import { useDownloadStore } from "@/shared/store/download-store";
import { getDownloadChapterId, supportsChapterDownloads } from "@/shared/utils/download-helpers";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { IconButton } from "@/components/ui/icon-button";
import { downloadChapterAsZip } from "@/shared/utils/zip-downloader";
import { useState, useEffect } from "react";
import { toast } from "@/shared/lib/notify";
import { cn } from "@/shared/utils/cn";

import { ConfirmationModal } from "@/components/ui/confirmation-modal";

interface ChapterDownloadButtonProps {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  chapterTitle: string;
  mangaTitle: string;
  offlineSafe?: boolean;
}

export function ChapterDownloadButton({
  sourceId,
  mangaId,
  chapterId,
  chapterTitle,
  mangaTitle,
  offlineSafe,
}: ChapterDownloadButtonProps) {
  const reducedMotion = useReducedMotion();
  const id = getDownloadChapterId(sourceId, mangaId, chapterId);
  // Only subscribe to the specific download item to prevent re-rendering the whole list
  const download = useDownloadStore((state) => state.downloads[id]);
  const addDownload = useDownloadStore((state) => state.addDownload);
  const removeDownload = useDownloadStore((state) => state.removeDownload);

  const [isPWA, setIsPWA] = useState(true);
  const [isZipDownloading, setIsZipDownloading] = useState(false);
  const [zipProgress, setZipProgress] = useState(0);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const iconInitial = reducedMotion ? false : { scale: 0.8, opacity: 0 };
  const iconExit = reducedMotion ? { opacity: 0 } : { scale: 0.8, opacity: 0 };
  const iconTransition = { duration: reducedMotion ? 0 : 0.15 };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsPWA(window.matchMedia('(display-mode: standalone)').matches);
  }, []);

  if (!supportsChapterDownloads(sourceId)) return null;

  const handleDownload = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!isPWA) {
      if (isZipDownloading) return;
      const toastId = `zip-dl-${chapterId}`;
      try {
        setIsZipDownloading(true);
        setZipProgress(0);
        toast.loading("Menyiapkan unduhan", { id: toastId, description: chapterTitle });
        
        await downloadChapterAsZip({
          sourceId,
          mangaId,
          chapterId,
          chapterTitle,
          mangaTitle,
          onProgress: (current, total) => {
            const pct = Math.round((current / total) * 100);
            setZipProgress(pct);
            toast.loading(`Mengunduh (${pct}%)`, { id: toastId, description: chapterTitle });
          }
        });
        toast.success("Unduhan selesai", { id: toastId, description: chapterTitle });
      } catch (err: unknown) {
        console.error("Chapter ZIP download failed", err);
        toast.error("Unduhan belum berhasil", {
          id: toastId,
          duration: 5000,
          description: "Coba lagi nanti.",
        });
      } finally {
        setIsZipDownloading(false);
      }
      return;
    }

    if (!download) {
      addDownload({
        sourceId,
        mangaId,
        chapterId,
        chapterTitle,
        mangaTitle,
        offlineSafe,
      });
      toast.success("Masuk antrean unduhan", {
        description: `${chapterTitle} ditambahkan ke antrean unduhan.`,
      });
    } else if (download.status === "downloaded" || download.status === "failed") {
      setIsDeleteDialogOpen(true);
    } else if (download.status === "downloading" || download.status === "queued") {
      const pauseDownload = useDownloadStore.getState().pauseDownload;
      pauseDownload(id);
      toast.info("Unduhan dijeda", {
        description: `${chapterTitle} dijeda.`,
      });
    } else if (download.status === "paused") {
      const resumeDownload = useDownloadStore.getState().resumeDownload;
      resumeDownload(id);
      toast.info("Unduhan dilanjutkan", {
        description: `Mengunduh kembali ${chapterTitle}...`,
      });
    }
  };

  const isDownloaded = isPWA && download?.status === "downloaded";

  return (
    <>
      <IconButton
      variant="ghost"
      className={cn(
        "relative z-20 shrink-0 border-0 shadow-none hover:transform-none hover:shadow-none active:transform-none active:shadow-none",
        isDownloaded ? "bg-status-success-bg text-status-success-fg" : "text-text-muted hover:text-text-primary"
      )}
      onClick={handleDownload}
      aria-label={`${isDownloaded ? "Kelola unduhan" : "Unduh"} ${chapterTitle}`}
    >
      <AnimatePresence mode="wait" initial={false}>
        {!isPWA && isZipDownloading ? (
          <motion.span
            key="zip-downloading"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
            className="text-accent relative flex items-center justify-center"
          >
            <CircleNotch size={20} className="motion-safe:animate-spin" />
            <span className="absolute text-2xs font-bold">
              {zipProgress > 0 ? zipProgress : ""}
            </span>
          </motion.span>
        ) : !isPWA || !download ? (
          <motion.span
            key="idle"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
          >
            <DownloadSimple size={20} />
          </motion.span>
        ) : download.status === "downloaded" ? (
          <motion.span
            key="downloaded"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
          >
            <CheckCircle size={20} weight="fill" />
          </motion.span>
        ) : download.status === "failed" ? (
          <motion.span
            key="failed"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
            className="text-error"
          >
            <XCircle size={20} weight="fill" />
          </motion.span>
        ) : download.status === "paused" ? (
          <motion.span
            key="paused"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
            className="text-text-muted"
          >
            <Pause size={20} weight="fill" />
          </motion.span>
        ) : (
          <motion.span
            key="downloading"
            initial={iconInitial}
            animate={{ scale: 1, opacity: 1 }}
            exit={iconExit}
            transition={iconTransition}
            className="text-accent relative flex items-center justify-center"
          >
            <CircleNotch size={20} className="motion-safe:animate-spin" />
            <span className="absolute text-2xs font-bold">
              {download.progress > 0 ? download.progress : ""}
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </IconButton>

      <ConfirmationModal
        isOpen={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        title="Hapus Unduhan?"
        description={
          <>
            Unduhan chapter <strong>{chapterTitle}</strong> akan dihapus dari perangkat ini.
          </>
        }
        confirmLabel="Hapus"
        cancelLabel="Batal"
        variant="danger"
        onConfirm={() => {
          removeDownload(id);
          toast.info("Unduhan dihapus", { className: "yomirra-toast-destructive",
            description: `${chapterTitle} berhasil dihapus dari perangkat.`,
          });
          setIsDeleteDialogOpen(false);
        }}
      />
    </>
  );
}
