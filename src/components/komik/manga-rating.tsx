import { useState } from "react";
import { Star } from "@phosphor-icons/react";
import { useLibraryStore } from "@/shared/store/library-store";
import { useAuth } from "@/shared/hooks/use-auth";
import { GuestActionGateModal } from "@/components/auth/guest-action-gate-modal";
import { cn } from "@/shared/utils/cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMounted } from "@/shared/hooks/use-mounted";
import { toast } from "@/shared/lib/notify";

interface MangaRatingProps {
  sourceId: string;
  mangaId: string;
  variant?: "default" | "action";
  className?: string;
  mangaDetail?: {
    title: string;
    coverUrl?: string;
    author?: string;
    status?: string; isNsfw?: boolean;
  };
}

export function MangaRating({ sourceId, mangaId, className, variant = "default", mangaDetail }: MangaRatingProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isGateOpen, setIsGateOpen] = useState(false);
  const [pendingRating, setPendingRating] = useState<number | null>(null);

  const { user } = useAuth();
  const getLibraryItem = useLibraryStore(state => state.getLibraryItem);
  const updateLibraryItem = useLibraryStore(state => state.updateLibraryItem);

  const libraryItem = getLibraryItem(sourceId, mangaId);
  const mounted = useMounted();
  const userRating = mounted ? libraryItem?.userRating : undefined;

  const onSelectRating = (rating: number) => {
    // If removing rating, proceed without gate
    if (rating === userRating) {
      handleRating(rating);
      return;
    }

    // If guest, trigger soft-nudge modal
    if (!user) {
      setPendingRating(rating);
      setIsOpen(false);
      setIsGateOpen(true);
      return;
    }

    handleRating(rating);
  };

  const handleProceedGuest = () => {
    if (pendingRating !== null) {
      handleRating(pendingRating);
      setPendingRating(null);
    }
  };

  const handleLoginSuccess = () => {
    if (pendingRating !== null) {
      handleRating(pendingRating);
      setPendingRating(null);
    }
  };

  const handleRating = (rating: number) => {
    const libraryStore = useLibraryStore.getState();
    const existing = libraryStore.getLibraryItem(sourceId, mangaId);
    if (!existing) {
      libraryStore._setItemLocal({
        sourceId,
        mangaId,
        title: mangaDetail?.title || "Manga",
        coverUrl: mangaDetail?.coverUrl || "",
        author: mangaDetail?.author,
        status: mangaDetail?.status,
        isNsfw: mangaDetail?.isNsfw,
        addedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isBookmarked: false,
        userRating: rating === userRating ? undefined : rating,
      });
    } else {
      updateLibraryItem(sourceId, mangaId, { userRating: rating === userRating ? undefined : rating });
    }
    if (rating !== userRating) {
      toast.success("Penilaian disimpan", {
        description: `Kamu memberi nilai ${rating}/10 untuk komik ini.`,
      });
    } else {
      toast.info("Penilaian dihapus", {
        description: "Penilaian untuk komik ini telah dibatalkan.",
      });
    }
    setIsOpen(false);
  };

  const triggerButton = variant === "action" ? (
    <Button
      type="button"
      variant={userRating ? "accent" : "secondary"}
      onClick={() => setIsOpen(true)}
      aria-label="Beri nilai"
      className={cn("gap-1.5 px-3", className)}
    >
      <Star size={18} weight={userRating && mounted ? "fill" : "regular"} className="shrink-0" />
      <span className="min-w-0 truncate text-xs font-semibold tracking-tight leading-tight">
        {userRating && mounted ? `${userRating}/10` : "Rating"}
      </span>
    </Button>
  ) : (
    <button
      className={cn(
        "flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors",
        userRating ? "text-accent bg-accent/10 font-bold" : "text-text-muted hover:text-text-primary hover:bg-surface-hover font-medium",
        className
      )}
      title="Beri nilai"
    >
      <Star size={16} weight={userRating ? "fill" : "regular"} />
      <span className="text-sm">{userRating || "Rating"}</span>
    </button>
  );

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        {triggerButton}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-70 p-4">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm text-text-primary">Beri nilai</span>
            {userRating && (
              <button
                onClick={() => handleRating(userRating)}
                className="min-h-11 min-w-11 text-xs font-medium text-status-error-fg hover:underline"
              >
                Hapus
              </button>
            )}
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((rating) => (
              <button
                key={rating}
                aria-pressed={userRating === rating}
                onClick={() => onSelectRating(rating)}
                className="ink-chip min-h-11 justify-center px-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {rating}
              </button>
            ))}
          </div>

          <p className="text-xs text-text-muted text-center mt-1">
            {userRating ? `Kamu memberi rating ${userRating}/10` : "Pilih dari 1 hingga 10"}
          </p>
        </div>
      </DropdownMenuContent>

      <GuestActionGateModal
        isOpen={isGateOpen}
        onOpenChange={setIsGateOpen}
        actionType="rating"
        titleContext={pendingRating ? `${pendingRating}/10` : undefined}
        onProceedAsGuest={handleProceedGuest}
        onLoginSuccess={handleLoginSuccess}
      />
    </DropdownMenu>
  );
}
