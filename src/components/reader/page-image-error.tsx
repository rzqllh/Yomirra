import * as React from "react"
import { WarningCircle, Flag } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { cn } from "@/shared/utils/cn"

interface PageImageErrorProps {
  index: number;
  onRetry: () => void;
  offline?: boolean;
  onReport?: (pageIndex: number) => void;
  onSwitchSource?: () => void;
  className?: string;
}

export function PageImageError({ index, onRetry, onReport, onSwitchSource, offline = false, className }: PageImageErrorProps) {
  return (
    <div className={cn("absolute inset-0 flex flex-col items-center justify-center w-full h-full bg-surface-base/80 backdrop-blur-md p-6 text-center z-10", className)}>
      <div className="bg-surface-overlay/90 backdrop-blur-xl rounded-xl p-6 flex flex-col items-center max-w-70 border border-border-subtle">
        <WarningCircle size={40} className="text-semantic-error mb-3 drop-shadow-md" weight="duotone" />
        <h4 className="text-sm font-bold text-text-primary mb-1 drop-shadow-sm">Halaman {index + 1} gagal dimuat</h4>
        <p className="text-2xs text-text-muted mb-5 leading-tight">{offline ? "Koneksi terputus. Periksa sinyal atau Wi-Fi, lalu coba lagi." : "Coba muat ulang gambar ini. Jika masih gagal, kirim laporan."}</p>

        <div className="flex flex-col gap-2 w-full">
          <div className="flex gap-2 w-full">
            <Button variant="outline" size="sm" onClick={onRetry} className="flex-1 rounded-xl min-h-11 text-xs font-bold border-border-default bg-surface-raised hover:bg-surface-hover text-text-primary shadow-sm">
              Coba lagi
            </Button>
            {onReport && (
              <Button
                onClick={() => onReport(index)}
                aria-label="Laporkan masalah gambar ini"
                variant="ghost"
                size="sm"
                className="rounded-xl size-11 p-0 shrink-0 border border-border-subtle bg-surface-raised hover:bg-surface-hover text-text-secondary hover:text-text-primary shadow-sm"
              >
                <Flag size={16} weight="regular" />
              </Button>
            )}
          </div>
          {onSwitchSource && (
            <Button
              variant="outline"
              size="sm"
              onClick={onSwitchSource}
              className="w-full rounded-xl min-h-11 text-xs font-semibold border-semantic-warning/40 text-semantic-warning bg-semantic-warning/10 hover:bg-semantic-warning/20 shadow-sm"
            >
              Baca dari sumber lain
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
