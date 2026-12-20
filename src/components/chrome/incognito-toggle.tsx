"use client";

import { Detective } from "@phosphor-icons/react";
import { toast } from "sonner";
import { IconButton } from "@/components/ui/icon-button";
import { useMounted } from "@/shared/hooks/use-mounted";
import { isIncognito, setIncognito, useIncognitoStore } from "@/shared/store/incognito-store";

export function IncognitoToggle() {
  const mounted = useMounted();
  const active = useIncognitoStore(s => s.incognitoActive) && mounted;
  return (
    <IconButton
      type="button"
      disabled={!mounted}
      aria-label="Mode samaran"
      aria-pressed={active}
      title={active ? "Mode samaran aktif" : "Baca tanpa menyimpan riwayat"}
      variant={active ? "primary" : "ghost"}
      className="shrink-0 rounded-xl"
      onClick={event => {
        event.stopPropagation();
        const enabled = !isIncognito();
        const persisted = setIncognito(enabled);
        toast.info(enabled ? "Mode samaran aktif" : "Mode samaran nonaktif", {
          id: "incognito",
          description: !persisted ? "Perubahan hanya berlaku sampai halaman dimuat ulang."
            : enabled ? "Riwayat, progres, dan statistik baca dijeda." : "Progres baca disimpan kembali.",
        });
      }}
    >
      <Detective size={20} weight={active ? "fill" : "regular"} aria-hidden="true" />
    </IconButton>
  );
}
