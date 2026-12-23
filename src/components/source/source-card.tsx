"use client"

import * as React from "react"
import {
  ArrowsClockwise,
  Bug,
  DotsThreeVertical,
  Trash,
} from "@phosphor-icons/react"
import { Badge } from "@/components/ui/badge"
import type { SourceMetadata } from "@/shared/sources/source-types"
import { ReportDevSheet } from "./report-dev-sheet"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry"
import { toast } from "@/shared/lib/notify"
import { ToggleSwitch } from "@/components/ui/toggle-switch"
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store"
import { useRouter } from "next/navigation"
import {
  isDiscoverySourceSystemEligible,
} from "@/shared/sources/discovery-source-policy"
import { cn } from "@/shared/utils/cn"
import { spawnComicBurst } from "@/shared/lib/ink-fx"
import { DEFAULT_DISABLED_SOURCE_IDS } from "@/shared/sources/source-defaults"
import { ConfirmationModal } from "@/components/ui/confirmation-modal"

interface SourceCardProps {
  source: SourceMetadata
  onUpdate?: () => void
}

type ReaderHealth = {
  label: string
  variant: "success" | "warning" | "error" | "muted"
}

function getReaderHealth(status: string): ReaderHealth {
  if (status === "online") return { label: "Normal", variant: "success" }
  if (status === "slow") return { label: "Lambat", variant: "warning" }
  if (status === "degraded") return { label: "Pemeriksaan tidak stabil", variant: "warning" }
  if (status === "in-fix") return { label: "Dalam perbaikan", variant: "warning" }
  if (status === "in-dev") return { label: "Dalam pengembangan", variant: "muted" }
  if (status === "disabled") return { label: "Nonaktif oleh pengelola", variant: "warning" }
  if (status === "unknown") return { label: "Belum diperiksa", variant: "muted" }
  return { label: "Pemeriksaan belum berhasil", variant: "warning" }
}

export function SourceCard({ source, onUpdate }: SourceCardProps) {
  const router = useRouter()
  const { isSourceDisabled, toggleSource } = useSourcePreferencesStore()
  const [reportOpen, setReportOpen] = React.useState(false)
  const [deleteOpen, setDeleteOpen] = React.useState(false)
  const [failedIconUrl, setFailedIconUrl] = React.useState<string | undefined>()

  // Trust functional server health, not old browser-local request failures.
  const effectiveStatus = !source.isEnabled
    ? "disabled"
    : source.maintenance ? "in-fix" : source.status || "unknown"
  const evidence = source.healthStats?.evidence
  const evidenceLabels = {
    Operational: { label: "Reader teruji", variant: "success" },
    Degraded: { label: "Pemeriksaan tidak stabil", variant: "warning" },
    Unavailable: { label: "Pemeriksaan belum berhasil", variant: "warning" },
    "Cache-only": { label: "Data pemeriksaan dari cache", variant: "muted" },
    Stale: { label: "Pemeriksaan kedaluwarsa", variant: "muted" },
    Unknown: { label: "Reader belum terverifikasi", variant: "muted" },
    "Not configured": { label: "Belum dikonfigurasi", variant: "muted" },
    Disabled: { label: "Nonaktif oleh pengelola", variant: "warning" },
  } as const
  const readerHealth = effectiveStatus === "disabled" || effectiveStatus === "in-fix" || effectiveStatus === "in-dev" || !evidence
    ? getReaderHealth(effectiveStatus)
    : evidenceLabels[evidence.status]
  const isUnavailable = !isDiscoverySourceSystemEligible(source)
  const hasHealthAlert = !isUnavailable && ["slow", "degraded", "offline", "unavailable"].includes(effectiveStatus)
  const initials = source.name.trim().split(/\s+/).slice(0, 2).map((word) => word.charAt(0)).join("").toUpperCase() || "?"
  // Keep the fallback visible until the real icon has decoded. A new URL
  // receives a new load attempt; stale load/error events cannot affect it.
  const [loadedIconUrl, setLoadedIconUrl] = React.useState<string | undefined>()
  const showIcon = Boolean(source.icon) && source.icon !== failedIconUrl
  const iconReady = showIcon && loadedIconUrl === source.icon
  const coverage = effectiveStatus === "online" ? source.healthStats?.coverage : undefined
  const coverageLabel = coverage === "page-references" ? "Referensi halaman tersedia; gambar belum diuji" :
    coverage === "chapters" ? "Daftar chapter teruji; halaman belum diuji" :
    coverage === "catalog" ? "Katalog teruji; reader belum diuji" :
    coverage === "transport" ? "Koneksi sudah diuji. Fungsi baca belum diuji." :
    effectiveStatus === "online" ? "Cakupan pemeriksaan belum diketahui" : undefined
  const isPreferenceEnabled = !isSourceDisabled(source.id)
  const isCustom = Boolean(source.manifestUrl)

  const handleDelete = async () => {
    await dynamicSourceRegistry.uninstall(source.id)
    setDeleteOpen(false)
    toast.info("Sumber dihapus", {
      description: `${source.name} dihapus dari perangkat ini.`,
    })
    onUpdate?.()
  }

  const handleRefresh = async () => {
    try {
      toast.loading("Memperbarui sumber", {
        id: `update-${source.id}`,
        description: `Memeriksa pembaruan untuk ${source.name}…`,
      })
      await dynamicSourceRegistry.updateSource(source.id, {
        manifestUrl: source.manifestUrl,
      })
      toast.success("Sumber diperbarui", {
        id: `update-${source.id}`,
        description: `${source.name} sudah memakai versi terbaru.`,
      })
      onUpdate?.()
    } catch {
      toast.error("Pembaruan gagal", {
        id: `update-${source.id}`,
        description: "Coba lagi beberapa saat.",
      })
    }
  }

  return (
    <article className="koma-card flex flex-col">
      <div className="koma-clip flex flex-1 flex-col">
        <div className="flex flex-1 items-start gap-3.5 p-4">
          <div className="ink-cover-box relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-base" aria-hidden="true">
            {!iconReady && <span className="flex size-full items-center justify-center bg-accent/10 text-base font-black tracking-tight text-accent">{initials}</span>}
            {showIcon && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={source.icon}
                src={source.icon}
                alt=""
                className={cn("absolute inset-0 size-full object-contain p-1", !iconReady && "opacity-0")}
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                onLoad={(e) => {
                  if (
                    source.icon?.includes("sz=128") &&
                    e.currentTarget.naturalWidth > 0 &&
                    e.currentTarget.naturalWidth <= 16
                  ) {
                    setFailedIconUrl(source.icon)
                    return
                  }
                  setLoadedIconUrl(source.icon)
                }}
                onError={() => setFailedIconUrl(source.icon)}
              />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate font-display text-base font-extrabold tracking-tight text-text-primary">
                  {source.name}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant={readerHealth.variant === "muted" ? "default" : readerHealth.variant} className="ink-metadata">{readerHealth.label}</Badge>
                  {source.language && (
                    <Badge size="sm" variant="default" className="ink-metadata">{source.language.toUpperCase()}</Badge>
                  )}
                  {source.isNsfw && (
                    <Badge size="sm" variant="error" className="ink-metadata" aria-label="Sumber khusus 18 tahun ke atas">
                      18+
                    </Badge>
                  )}
                </div>
              </div>

              {isCustom && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="ink-btn ink-btn-icon size-11"
                      aria-label={`Kelola ${source.name}`}
                    >
                      <DotsThreeVertical size={18} weight="regular" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48 rounded-md">
                    <DropdownMenuItem onClick={handleRefresh}>
                      <ArrowsClockwise size={16} className="mr-2" />
                      Perbarui
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setDeleteOpen(true)}
                      className="text-semantic-error focus:bg-semantic-error/10 focus:text-semantic-error"
                    >
                      <Trash size={16} className="mr-2" />
                      Hapus sumber
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>

            {source.healthStats && (source.healthStats.latency !== "-" || source.healthStats.uptime !== "-") ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs text-text-muted">
                {source.healthStats.latency !== "-" && (
                  <span>Latensi: {source.healthStats.latency}</span>
                )}
                {source.healthStats.uptime !== "-" && (
                  <span>Probe (24 jam): {source.healthStats.uptime}</span>
                )}
              </div>
            ) : null}

            {coverageLabel && <p className="mt-2 text-xs leading-relaxed text-text-secondary">{coverageLabel}</p>}

            {isUnavailable || hasHealthAlert ? (
              <div role="status" className="mt-2.5 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className={cn(
                    "text-xs font-medium",
                    isUnavailable || ["offline", "unavailable"].includes(effectiveStatus)
                      ? "text-semantic-error" : "text-text-secondary"
                  )}>
                    {source.maintenance?.reason || source.healthStats?.message || (isUnavailable
                      ? "Sumber sedang dibatasi pengelola."
                      : "Pemeriksaan gagal, tetapi sumber mungkin masih bisa dibaca.")}
                  </p>
                  {source.healthStats?.lastChecked && source.healthStats.lastChecked !== "Belum diperiksa" && (
                    <p className="mt-1 text-xs text-text-muted">Diperiksa: {source.healthStats.lastChecked}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setReportOpen(true)}
                  className="ink-btn ink-btn-secondary ink-btn-sm shrink-0 gap-1"
                >
                  <Bug size={13} aria-hidden="true" />
                  <span>Laporkan</span>
                </button>
              </div>
            ) : source.description ? (
              <p className="mt-2.5 text-xs leading-relaxed text-text-secondary line-clamp-2">
                {source.description}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-ink-hairline bg-surface-muted/40 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <ToggleSwitch
              checked={isPreferenceEnabled}
              disabled={isUnavailable}
              onCheckedChange={() => {
                toggleSource(source.id)
                window.dispatchEvent(new Event("sources_updated"))
                router.refresh()
              }}
              label={`Tampilkan ${source.name} di Jelajah`}
            />
            <div className="min-w-0">
              <p className="text-xs font-bold text-text-primary">
                {source.maintenance ? "Dijeda" : !source.isEnabled ? "Dinonaktifkan pengelola" : effectiveStatus === "in-fix" ? "Dalam perbaikan" : isUnavailable ? "Belum tersedia" : isPreferenceEnabled ? "Aktif" : "Nonaktif"}
              </p>
              <p className="truncate text-xs text-text-muted">
                {!isPreferenceEnabled && DEFAULT_DISABLED_SOURCE_IDS.some(id => id === source.id)
                  ? "Belum lulus uji baca lengkap"
                  : "Pengaturan sumber untuk Jelajah"}
              </p>
            </div>
          </div>

          {isPreferenceEnabled && !isUnavailable && (
            <button
              type="button"
              onClick={(e) => {
                spawnComicBurst(e)
                router.push(`/library?source=${encodeURIComponent(source.id)}`)
              }}
              className="ink-btn ink-btn-primary ink-btn-sm shrink-0"
            >
              Buka Jelajah
            </button>
          )}
        </div>
      </div>

      <ReportDevSheet
        source={source}
        open={reportOpen}
        onOpenChange={setReportOpen}
      />

      <ConfirmationModal
        isOpen={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Hapus sumber ${source.name}?`}
        description="Sumber kustom ini akan dihapus dari daftar di perangkatmu. Kamu bisa menambahkannya lagi menggunakan URL manifes."
        confirmLabel="Hapus sumber"
        cancelLabel="Batal"
        variant="danger"
        onConfirm={handleDelete}
      />
    </article>
  )
}
