"use client";

import * as React from "react";
import { useCollectionStore } from "@/shared/store/collection-store";
import { MangaKey, ReadingStatus } from "@/shared/types/collection";
import { BookOpenText } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMounted } from "@/shared/hooks/use-mounted";
import { cn } from "@/shared/utils/cn";
import { Button } from "@/components/ui/button";
import { toast } from "@/shared/lib/notify";

interface MangaStatusButtonProps {
  sourceId: string;
  mangaId: string;
}

const STATUS_OPTIONS: { value: ReadingStatus; label: string; shortLabel: string }[] = [
  { value: "reading", label: "Sedang Dibaca", shortLabel: "Dibaca" },
  { value: "completed", label: "Selesai", shortLabel: "Selesai" },
  { value: "on-hold", label: "Ditunda", shortLabel: "Ditunda" },
  { value: "dropped", label: "Dihentikan", shortLabel: "Batal" },
  { value: "plan-to-read", label: "Akan Dibaca", shortLabel: "Rencana" },
];

export function MangaStatusButton({ sourceId, mangaId }: MangaStatusButtonProps) {
  const mangaKey: MangaKey = `${sourceId}::${mangaId}`;
  const readingStatus = useCollectionStore((state) => state.getResolvedReadingStatus(mangaKey));
  const setReadingStatus = useCollectionStore((state) => state.setReadingStatus);
  const clearReadingStatus = useCollectionStore((state) => state.clearReadingStatus);
  const mounted = useMounted();

  const [isOpen, setIsOpen] = React.useState(false);

  const handleSelect = (status: ReadingStatus) => {
    if (readingStatus === status) {
      clearReadingStatus(mangaKey);
      toast.info("Status baca diatur ulang", {
        description: "Status baca komik ini sudah dikembalikan ke awal.",
      });
    } else {
      setReadingStatus(mangaKey, status);
      const label = STATUS_OPTIONS.find((o) => o.value === status)?.label || status;
      toast.success("Status baca diperbarui", {
        description: `Komik ini ditandai sebagai "${label}".`,
      });
    }
    setIsOpen(false);
  };

  const getLabel = () => {
    if (!mounted || !readingStatus) return "Status baca";
    return STATUS_OPTIONS.find((o) => o.value === readingStatus)?.shortLabel || "Status baca";
  };

  return (
    <>
      <Button
        type="button"
        variant={readingStatus && mounted ? "accent" : "secondary"}
        onClick={() => setIsOpen(true)}
        aria-label="Atur status baca"
        className="gap-1.5 px-3"
      >
        <BookOpenText size={18} weight={readingStatus && mounted ? "fill" : "regular"} className="shrink-0" />
        <span className="min-w-0 whitespace-normal text-xs font-semibold tracking-tight leading-tight">
          {getLabel()}
        </span>
      </Button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-sm sm:max-w-md">
          <DialogHeader className="gap-3">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-lg border border-accent/30 bg-gradient-to-br from-accent/20 via-accent/10 to-transparent text-accent shadow-xs shrink-0 select-none"
              aria-hidden="true"
            >
              <BookOpenText size={22} weight="regular" />
            </div>
            <div>
              <DialogTitle>Status baca</DialogTitle>
              <DialogDescription className="mt-1.5">
                Pilih status baca untuk komik ini. Pilih kembali status aktif untuk menghapusnya.
              </DialogDescription>
            </div>
          </DialogHeader>

          <div className="flex flex-col gap-2 mt-1">
            {STATUS_OPTIONS.map((option) => {
              const isActive = readingStatus === option.value;
              return (
                <button
                  key={option.value}
                  onClick={() => handleSelect(option.value)}
                  aria-pressed={isActive}
                  className={cn(
                    "flex items-center justify-between w-full p-3.5 rounded-xl transition-all border outline-none focus-visible:ring-2 focus-visible:ring-accent font-semibold text-sm select-none active:scale-[0.99]",
                    isActive
                      ? "bg-accent/15 border-accent/30 text-accent font-bold shadow-xs"
                      : "bg-surface-base border-border-default/60 text-text-primary hover:bg-surface-hover hover:border-border-strong"
                  )}
                >
                  <span>{option.label}</span>
                  {isActive && <span className="w-2.5 h-2.5 rounded-full bg-accent shadow-xs" />}
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
