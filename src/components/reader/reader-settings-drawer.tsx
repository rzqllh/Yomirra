"use client"

import * as React from "react"
import { BookOpen, SlidersHorizontal, Lightning, BoundingBox, ArrowsOutLineVertical } from "@phosphor-icons/react"
import { useReaderStore } from "@/shared/store/reader-store"
import { ReaderCanvasPicker } from "./reader-canvas"
import { ToggleSwitch } from "@/components/ui/toggle-switch"
import { IncognitoToggle } from "@/components/chrome/incognito-toggle"
import { useMediaQuery } from "@/shared/hooks/use-media-query"
import { ReaderPanelShell } from "./reader-panel-shell"

interface ReaderSettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  sourceId?: string;
  mangaId?: string;
}

const READING_MODES = [
  { id: "auto", label: "Otomatis" },
  { id: "vertical", label: "Gulir" },
  { id: "paged", label: "Per halaman" },
] as const;

const IMAGE_FITS = [
  { id: 'contained', label: 'Muat layar' },
  { id: 'width', label: 'Penuhi lebar' },
] as const;

const PAGE_GAPS = [
  { id: 'none', label: 'Tanpa jarak' },
  { id: 'small', label: 'Sedikit' },
  { id: 'comfortable', label: 'Renggang' }
] as const;

const TOOLBAR_BEHAVIORS = [
  { id: 'auto-hide', label: 'Sembunyikan otomatis' },
  { id: 'always-visible', label: 'Selalu tampil' },
] as const;

const PRELOAD_INTENSITIES = [
  { id: 'light', label: 'Hemat (+1)' },
  { id: 'balanced', label: 'Standar (+3)' },
  { id: 'aggressive', label: 'Cepat (+5)' },
] as const;

interface ReaderSettingsOptionProps<T extends string> {
  icon: React.ReactNode;
  title: string;
  options: readonly { id: T, label: string }[];
  value: T;
  onChange: (value: T) => void;
}

function ReaderSettingsOption<T extends string>({
  icon,
  title,
  options,
  value,
  onChange
}: ReaderSettingsOptionProps<T>) {
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="flex items-center gap-2 text-sm font-bold">
        {icon}
        {title}
      </legend>
      <div className="reader-options">
        {options.map(mode => (
          <button
            type="button"
            key={mode.id}
            onClick={() => onChange(mode.id)}
            aria-pressed={value === mode.id}
          >
            {mode.label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

export function ReaderSettingsDrawer({ isOpen, onClose, sourceId, mangaId }: ReaderSettingsDrawerProps) {
  const globalPrefs = useReaderStore((state) => state.preferences);
  const updatePreferences = useReaderStore((state) => state.updatePreferences);
  const titleKey = sourceId && mangaId ? `${sourceId}::${mangaId}` : null;
  const perTitlePrefs = useReaderStore((state) => (titleKey ? state.perTitlePreferences[titleKey] : undefined));
  const updateTitlePreferences = useReaderStore((state) => state.updateTitlePreferences);
  const resetTitlePreferences = useReaderStore((state) => state.resetTitlePreferences);
  const isDesktopPanelOpen = useReaderStore((state) => state.isDesktopPanelOpen);
  const toggleDesktopPanel = useReaderStore((state) => state.toggleDesktopPanel);

  const isPerTitleContext = Boolean(sourceId && mangaId);
  const hasPerTitleOverride = Boolean(perTitlePrefs && Object.keys(perTitlePrefs).length > 0);

  // Scope: 'title' (Khusus judul ini) or 'global' (Semua komik) - Default to 'global'
  const [scope, setScope] = React.useState<"title" | "global">(hasPerTitleOverride ? "title" : "global");

  // Effective preferences:
  const preferences = React.useMemo(() => {
    if (scope === "title" && isPerTitleContext && perTitlePrefs) {
      return { ...globalPrefs, ...perTitlePrefs };
    }
    return globalPrefs;
  }, [scope, isPerTitleContext, globalPrefs, perTitlePrefs]);

  const handleUpdate = React.useCallback(
    (patch: Partial<Parameters<typeof updatePreferences>[0]>) => {
      if (isPerTitleContext && scope === "title" && sourceId && mangaId) {
        updateTitlePreferences(sourceId, mangaId, patch);
      } else {
        updatePreferences(patch);
      }
    },
    [isPerTitleContext, scope, sourceId, mangaId, updateTitlePreferences, updatePreferences]
  );

  const handleResetTitle = React.useCallback(() => {
    if (sourceId && mangaId) {
      resetTitlePreferences(sourceId, mangaId);
    }
  }, [sourceId, mangaId, resetTitlePreferences]);

  const isDesktop = useMediaQuery("(min-width: 768px)");

  // On desktop (>=768px), settings drawer visibility is also driven by store's isDesktopPanelOpen
  const effectiveIsOpen = isOpen || (isDesktop && isDesktopPanelOpen);

  const handleClose = React.useCallback(() => {
    onClose();
    if (isDesktop && isDesktopPanelOpen) {
      toggleDesktopPanel();
    }
  }, [onClose, isDesktop, isDesktopPanelOpen, toggleDesktopPanel]);

  return (
    <ReaderPanelShell
      isOpen={effectiveIsOpen}
      onClose={handleClose}
      title="Pengaturan pembaca"
      icon={<SlidersHorizontal size={20} weight="regular" />}
      desktopMode="side-panel"
      contentClassName="reader-sheet-body space-y-5 px-4 pt-4"
    >
      <div className="min-w-0 border-b border-border-default pb-3">
        <IncognitoToggle className="px-0" />
        <p className="text-xs text-text-secondary">Berlaku untuk semua bacaan di perangkat ini.</p>
      </div>
      {isPerTitleContext && (
        <div className="space-y-2 border-b border-border-default pb-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-bold" id="reader-scope">Berlaku untuk</span>
            {hasPerTitleOverride && (
              <button
                type="button"
                onClick={() => {
                  handleResetTitle();
                  setScope("global");
                }}
                className="min-h-11 text-xs font-semibold text-accent hover:underline"
              >
                Atur ulang ke default
              </button>
            )}
          </div>
          <div role="group" aria-labelledby="reader-scope" className="reader-options">
            <button type="button" aria-pressed={scope === "global"} onClick={() => setScope("global")}>
              Semua komik
            </button>
            <button type="button" aria-pressed={scope === "title"} onClick={() => setScope("title")}>
              Khusus judul ini
            </button>
          </div>
          <p className="text-xs text-text-secondary">
            {scope === "title"
              ? "Berlaku untuk judul ini di sumber yang sedang dibaca."
              : hasPerTitleOverride
                ? "Komik ini tetap memakai pengaturan khusus."
                : "Berlaku untuk semua komik tanpa pengaturan khusus."}
          </p>
        </div>
      )}

      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-bold">Latar bacaan</h3>
        <ReaderCanvasPicker
          value={preferences.background}
          onChange={background => handleUpdate({ background })}
        />
      </div>

      <ReaderSettingsOption
        icon={<BookOpen size={18} className="text-accent" />}
        title="Mode baca"
        options={READING_MODES}
        value={preferences.readingMode}
        onChange={readingMode => handleUpdate({ readingMode })}
      />

      <ReaderSettingsOption
        icon={<BoundingBox size={18} className="text-accent" />}
        title="Ukuran gambar"
        options={IMAGE_FITS}
        value={preferences.imageFit}
        onChange={(val) => handleUpdate({ imageFit: val })}
      />

      {preferences.readingMode !== "paged" && (
        <ReaderSettingsOption
          icon={<ArrowsOutLineVertical size={18} className="text-accent" />}
          title="Jarak antar gambar"
          options={PAGE_GAPS}
          value={preferences.pageGap}
          onChange={(val) => handleUpdate({ pageGap: val })}
        />
      )}

      <ReaderSettingsOption
        icon={<SlidersHorizontal size={18} className="text-accent" />}
        title="Tampilan bilah kontrol"
        options={TOOLBAR_BEHAVIORS}
        value={preferences.toolbarBehavior}
        onChange={(val) => handleUpdate({ toolbarBehavior: val })}
      />
      <details>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">Pengaturan lanjutan</summary>
      <ReaderSettingsOption
        icon={<Lightning size={18} className="text-accent" />}
        title="Gambar berikutnya"
        options={PRELOAD_INTENSITIES}
        value={preferences.preloadIntensity}
        onChange={(val) => handleUpdate({ preloadIntensity: val })}
      />
      </details>
      <div className="flex items-center justify-between gap-3 border-t border-border-default pt-2">
        <label htmlFor="show-page-progress" className="text-sm font-bold">Tampilkan progres baca</label>
        <ToggleSwitch
          id="show-page-progress"
          checked={preferences.showPageProgress}
          onCheckedChange={(checked) => handleUpdate({ showPageProgress: checked })}
          label="Tampilkan progres baca"
        />
      </div>
    </ReaderPanelShell>
  )
}
