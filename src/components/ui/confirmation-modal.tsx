"use client";

import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/ui/choice";
import { Trash, Warning, Info } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

export interface ConfirmationModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "warning" | "info" | "default";
  icon?: React.ReactNode;
  onConfirm: () => void | Promise<void>;
  isLoading?: boolean;
  /**
   * When set, renders an explicit checkbox the user must tick before
   * the confirm button becomes active. Use for high-stakes destructive
   * actions with cascading side-effects (e.g. clearing all local data).
   */
  requireCheckbox?: string;
}

export function ConfirmationModal({
  isOpen,
  onOpenChange,
  title,
  description,
  confirmLabel = "Konfirmasi",
  cancelLabel = "Batal",
  variant = "danger",
  icon,
  onConfirm,
  isLoading = false,
  requireCheckbox,
}: ConfirmationModalProps) {
  const [internalLoading, setInternalLoading] = React.useState(false);
  const [checked, setChecked] = React.useState(false);

  // Reset checkbox each time modal opens
  React.useEffect(() => {
    if (isOpen) setChecked(false);
  }, [isOpen]);

  const handleConfirm = async () => {
    try {
      setInternalLoading(true);
      await onConfirm();
    } finally {
      setInternalLoading(false);
    }
  };

  const isBusy = isLoading || internalLoading;
  const isConfirmBlocked = !!requireCheckbox && !checked;

  const defaultIcon = React.useMemo(() => {
    if (icon) return icon;
    switch (variant) {
      case "danger":
        return <Trash size={28} weight="regular" />;
      case "warning":
        return <Warning size={28} weight="regular" />;
      case "info":
      default:
        return <Info size={28} weight="regular" />;
    }
  }, [icon, variant]);

  const iconContainerStyle = React.useMemo(() => {
    switch (variant) {
      case "danger":
        return "bg-danger-paper border-danger-border text-danger-text";
      case "warning":
        return "bg-warn-paper border-warn-border text-warn-text";
      case "info":
      default:
        return "bg-accent-dim border-ink-primary text-accent";
    }
  }, [variant]);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !isBusy && onOpenChange(open)}>
      <DialogContent
        overlayClassName="z-[var(--z-modal)]"
        className="z-[var(--z-modal)] max-w-sm sm:max-w-md p-0"
      >
        <div className="halftone-header border-b border-ink-primary px-5 py-3.5 pr-16 flex items-center shrink-0">
          <span className="relative z-10 ink-caption ink-caption-accent">
            {variant === "danger" ? "PERINGATAN" : "KONFIRMASI"}
          </span>
        </div>

        {/* Icon + text — centered focal hierarchy */}
        <div className="flex flex-col items-center pt-6 pb-5 px-6 text-center gap-4">
          <div
            className={cn(
              "flex h-14 w-14 items-center justify-center rounded-sm border-2 shrink-0 select-none shadow-ink-sm",
              iconContainerStyle
            )}
            aria-hidden="true"
          >
            {defaultIcon}
          </div>

          <div className="flex flex-col gap-1.5 items-center">
            <DialogHeader className="gap-0 text-center items-center">
              <DialogTitle className="font-display text-base font-extrabold leading-snug">
                {title}
              </DialogTitle>
            </DialogHeader>
            <DialogDescription className="text-sm text-text-secondary leading-relaxed">
              {description}
            </DialogDescription>
          </div>

          {/* Explicit acknowledgement checkbox for high-stakes actions */}
          {requireCheckbox && (
            <div
              className={cn(
                "w-full mt-1 p-3 rounded-sm border transition-colors text-left",
                checked
                  ? "bg-danger-paper border-danger-border"
                  : "koma-inset"
              )}
            >
              <Choice checked={checked} onChange={(e) => setChecked(e.target.checked)} id="confirmation-checkbox" label={requireCheckbox} />
            </div>
          )}
        </div>

        {/* Divider + action row */}
        <div className="border-t border-ink-hairline bg-surface-muted px-6 py-4">
          <DialogFooter className="flex-row gap-2.5 sm:justify-end pt-0">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={isBusy}
              className="flex-1 sm:flex-none"
            >
              {cancelLabel}
            </Button>
            <Button
              type="button"
              variant={variant === "danger" ? "destructive" : "primary"}
              onClick={handleConfirm}
              disabled={isBusy || isConfirmBlocked}
              className={cn(
                "flex-1 sm:flex-none",
                isConfirmBlocked && "opacity-40 cursor-not-allowed"
              )}
            >
              {variant === "danger" && <Trash size={15} weight="bold" aria-hidden="true" />}
              {isBusy ? "Memproses..." : confirmLabel}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
