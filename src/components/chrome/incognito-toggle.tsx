"use client";

import { Detective } from "@phosphor-icons/react";
import { toast } from "@/shared/lib/notify";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/shared/utils/cn";
import { useMounted } from "@/shared/hooks/use-mounted";
import { isIncognito, setIncognito, useIncognitoStore } from "@/shared/store/incognito-store";

function useIncognitoControl() {
  const mounted = useMounted();
  const active = useIncognitoStore(s => s.incognitoActive) && mounted;

  function toggle(enabled: boolean) {
    if (!mounted || enabled === isIncognito()) return;
    const persisted = setIncognito(enabled);
    toast.info(enabled ? "Mode samaran aktif" : "Mode samaran nonaktif", {
      id: "incognito",
      description: !persisted ? "Perubahan hanya berlaku sampai halaman dimuat ulang."
        : enabled ? "Riwayat, progres, dan statistik baca dijeda." : "Progres baca disimpan kembali.",
    });
  }
  return { mounted, active, toggle };
}

export function IncognitoToggle({ className }: { className?: string } = {}) {
  const { mounted, active, toggle } = useIncognitoControl();
  return (
    <button
      type="button"
      role="switch"
      disabled={!mounted}
      aria-checked={active}
      aria-label="Mode samaran"
      className={cn("flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm font-bold text-text-primary hover:bg-surface-hover outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45", className)}
      onClick={() => toggle(!isIncognito())}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Detective size={18} weight={active ? "fill" : "regular"} className="shrink-0 text-text-muted" aria-hidden="true" />
        <span>Mode samaran</span>
      </span>
      <span aria-hidden className={cn("rounded-full w-10 p-1 shrink-0", active ? "bg-accent" : "bg-text-muted")}>
        <span className={cn("block size-4 rounded-full bg-accent-on motion-safe:transition-transform", active && "translate-x-4")} />
      </span>
    </button>
  );
}

export function IncognitoMenuItem() {
  const { mounted, active, toggle } = useIncognitoControl();
  return (
    <DropdownMenuCheckboxItem
      checked={active}
      disabled={!mounted}
      onCheckedChange={toggle}
      onSelect={event => event.preventDefault()}
      className="gap-2.5 cursor-pointer text-xs font-bold text-text-secondary"
    >
      <Detective size={18} weight={active ? "fill" : "regular"} className="shrink-0" aria-hidden="true" />
      <span>Mode samaran</span>
    </DropdownMenuCheckboxItem>
  );
}
