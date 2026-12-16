"use client";

import * as React from "react";
import packageInfo from "../../../package.json";
import {
  UserCircle,
  Broom,
  Check,
  WifiHigh,
  ArrowsClockwise,
  DeviceMobile,
  FileText,
  Clock,
  Bell,
  Compass,
  Globe,
  Trash,
  CaretLeft,
  DownloadSimple,
  BookOpen,
} from "@phosphor-icons/react";
import { BackupRestoreView } from "@/components/settings/backup-restore-modal";
import { useAuth } from "@/shared/hooks/use-auth";
import { Button } from "@/components/ui/button";
import Image from "next/image";
import Link from "next/link";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { surfaces, pigments, type ThemeSurface, type AccentPalette } from "@/shared/config/appearance";
import { useReaderStore } from "@/shared/store/reader-store";
import { useUpdateChecker } from "@/shared/hooks/use-update-checker";
import { useOnboardingStore } from "@/shared/store/onboarding-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useTheme } from "next-themes";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { CustomSelect } from "@/components/ui/custom-select";
import { PageContainer, ContentLane } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { PageHeader, DestinationHeader } from "@/components/chrome/header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { toast } from "sonner";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { cn } from "@/shared/utils/cn";
import { SettingsSection, SettingsItem, IconWrapper } from "@/app/(web)/settings/components/settings-ui";
import { clearAutomaticCache } from "@/shared/lib/reading-buffer";
import { clearSharedDeviceData } from "@/shared/lib/local-data-cleanup";
import {
  getYomirraStorageBreakdown,
  clearAllDownloadsCache,
  type YomirraStorageBreakdown,
} from "@/shared/lib/yomirra-storage";

export interface SettingsViewProps {
  isOverlay?: boolean;
  onClose?: () => void;
}

export function SettingsView({ isOverlay: _isOverlay = false, onClose: _onClose }: SettingsViewProps) {
  const { user, logout } = useAuth();
  const clearHistory = useHistoryStore((state) => state.clearHistory);
  const clearLibrary = useLibraryStore((state) => state.clearLibrary);
  const clearDownloadsStore = useDownloadStore((state) => state.clearDownloads);

  const {
    dataSaver,
    setDataSaver,
    hideNsfw,
    setHideNsfw,
    showNonExplicit,
    setNonExplicitPreference,
    keepScreenAwake,
    setKeepScreenAwake,
    checkOnAppStart,
    setCheckOnAppStart,
    minimumCheckIntervalMinutes,
    setMinimumCheckIntervalMinutes,
    notifyForAllLibraryItems,
    setNotifyForAllLibraryItems,
    preferredLanguages,
    setPreferredLanguages,
    accentPalette,
    setAccentPalette,
    searchDockPosition,
    setSearchDockPosition,
  } = useSettingsStore();

  const { theme: themeSurface, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  const readingPreferenceEnabled = mounted && (showNonExplicit || !hideNsfw);
  const { triggerScan, isScanning: isCheckingUpdates } = useUpdateChecker();
  const readerBackground = useReaderStore((state) => state.preferences.background);
  const updateReaderPreferences = useReaderStore((state) => state.updatePreferences);

  React.useEffect(() => {
    queueMicrotask(() => setMounted(true));
  }, []);

  const [subView, setSubView] = React.useState<"main" | "backup">("main");
  const backupTriggerRef = React.useRef<HTMLButtonElement>(null);
  const backupBackRef = React.useRef<HTMLButtonElement>(null);
  const hasOpenedBackup = React.useRef(false);

  React.useEffect(() => {
    if (subView === "backup") {
      hasOpenedBackup.current = true;
      backupBackRef.current?.focus();
    } else if (hasOpenedBackup.current) {
      backupTriggerRef.current?.focus();
    }
  }, [subView]);
  const [isClearDataDialogOpen, setIsClearDataDialogOpen] = React.useState(false);
  const [isClearDownloadsDialogOpen, setIsClearDownloadsDialogOpen] = React.useState(false);
  const [isReadingPreferenceDialogOpen, setIsReadingPreferenceDialogOpen] = React.useState(false);
  const [isSharedDeviceDialogOpen, setIsSharedDeviceDialogOpen] = React.useState(false);
  const [isClearingCache, setIsClearingCache] = React.useState(false);
  const [isClearingDownloads, setIsClearingDownloads] = React.useState(false);
  const [isClearingDevice, setIsClearingDevice] = React.useState(false);
  const [storageData, setStorageData] = React.useState<YomirraStorageBreakdown | null>(null);
  const hasOfflinePages = storageData !== null && storageData.entryCounts.downloads > 0;

  // Load real Yomirra storage breakdown
  const refreshStorage = React.useCallback(async () => {
    try {
      const breakdown = await getYomirraStorageBreakdown();
      setStorageData(breakdown);
    } catch {
      // Non-critical
    }
  }, []);

  React.useEffect(() => {
    if (mounted) {
      refreshStorage();
    }
  }, [mounted, refreshStorage]);

  const changeReadingPreference = (enabled: boolean) => {
    if (!enabled) {
      setNonExplicitPreference(false);
      setHideNsfw(true);
      return;
    }
    setIsReadingPreferenceDialogOpen(true);
  };

  const confirmReadingPreference = () => {
    setNonExplicitPreference(true);
    setHideNsfw(false);
    setIsReadingPreferenceDialogOpen(false);
  };

  const handleClearAutomaticCache = async () => {
    setIsClearingCache(true);
    try {
      await clearAutomaticCache();
      toast.success("Cache bacaan dibersihkan", {
        description: "Gambar dan data sementara dihapus dari penyimpanan perangkat.",
      });
      await refreshStorage();
    } catch {
      toast.error("Cache gagal dibersihkan", {
        description: "Penyimpanan sementara tidak dapat dibersihkan saat ini.",
      });
    } finally {
      setIsClearingCache(false);
    }
  };

  const confirmClearDownloads = async () => {
    setIsClearingDownloads(true);
    try {
      await clearAllDownloadsCache();
      await clearDownloadsStore();
      toast.success("Unduhan chapter dihapus", {
        description: "Semua chapter komik yang diunduh untuk dibaca offline telah dibersihkan.",
      });
      await refreshStorage();
    } catch {
      toast.error("Unduhan gagal dibersihkan");
    } finally {
      setIsClearingDownloads(false);
      setIsClearDownloadsDialogOpen(false);
    }
  };

  const confirmClearData = () => {
    clearHistory();
    clearLibrary();
    toast.info("Riwayat & bookmark lokal dihapus", {
      description: "Unduhan dan cache bacaan tetap tersimpan di perangkat ini.",
    });
    setIsClearDataDialogOpen(false);
    refreshStorage();
  };

  const confirmSharedDeviceCleanup = async () => {
    setIsClearingDevice(true);
    try {
      if (user) {
        await logout();
      }
      await clearSharedDeviceData();
      setIsSharedDeviceDialogOpen(false);
      toast.success("Data perangkat dibersihkan", {
        description: "Akun, data baca lokal, unduhan, dan cache telah dibersihkan.",
      });
      window.location.replace("/");
    } catch {
      toast.error("Data perangkat gagal dibersihkan", {
        description: "Sebagian data mungkin masih tersimpan. Coba lagi.",
      });
    } finally {
      setIsClearingDevice(false);
    }
  };

  const settingsContent = (
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      {/* Kolom Kiri: Akun, Preferensi & Tampilan */}
      <div className="flex min-w-0 flex-col gap-6">
        {/* Kategori 1: Akun & Preferensi Membaca */}
        <SettingsSection title="1. Akun & Preferensi Membaca">
          {user ? (
            <div className="flex flex-col gap-3 p-3">
              <div className="flex items-center gap-4">
                <div className="relative shrink-0">
                  {user.photoURL ? (
                    <Image
                      src={user.photoURL}
                      alt={user.displayName || "User"}
                      width={52}
                      height={52}
                      className="rounded-xl border border-border-default shadow-xs object-cover"
                      referrerPolicy="no-referrer"
                      unoptimized
                    />
                  ) : (
                    <div className="size-13 rounded-xl bg-accent/10 text-accent flex items-center justify-center border border-accent/20 shadow-xs">
                      <UserCircle size={30} weight="regular" />
                    </div>
                  )}
                  <div className="absolute -bottom-0.5 -right-0.5 size-3.5 rounded-full bg-surface-overlay flex items-center justify-center border border-border-default">
                    <div className="size-2 rounded-full bg-semantic-success" />
                  </div>
                </div>

                <div className="flex-1 min-w-0">
                  <h3 className="text-sm font-bold text-text-primary truncate leading-tight">
                    {user.displayName}
                  </h3>
                  <p className="text-xs text-text-secondary truncate mt-0.5">
                    {user.email}
                  </p>
                  <span className="mt-1 inline-flex items-center px-2 py-0.5 rounded-md bg-semantic-success/10 text-2xs font-bold uppercase tracking-wider text-semantic-success border border-semantic-success/20">
                    Akun terhubung
                  </span>
                </div>
              </div>

              <Link href="/account" prefetch={true} className="block outline-none pt-1">
                <Button variant="secondary" className="w-full min-h-11 rounded-sm justify-between px-4 text-xs font-bold">
                  <span className="flex items-center gap-2">
                    <UserCircle size={17} weight="regular" className="text-accent" />
                    Kelola akun &amp; sinkronisasi
                  </span>
                  <span>&rarr;</span>
                </Button>
              </Link>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 p-3.5 bg-surface-base/60 rounded-md m-1 border border-border-subtle">
              <div>
                <h3 className="text-sm font-bold text-text-primary">Masuk untuk sinkronisasi</h3>
                <p className="text-xs text-text-secondary mt-0.5 max-w-sm leading-relaxed">
                  Sinkronkan bookmark, riwayat baca, dan preferensi lintas perangkat secara otomatis.
                </p>
              </div>
              <Link href="/account" prefetch={true} className="w-full sm:w-auto shrink-0">
                <Button variant="primary" className="w-full sm:w-auto min-h-11 rounded-sm font-bold shadow-xs text-xs">
                  <UserCircle size={16} className="mr-1.5" weight="regular" />
                  Buka akun
                </Button>
              </Link>
            </div>
          )}

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Bahasa Utama */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Globe size={19} weight="regular" /></IconWrapper>}
            title="Bahasa utama"
            description="Prioritas bahasa saat memuat chapter komik dari sumber yang mendukung."
            right={
              <CustomSelect
                label="Bahasa utama"
                value={mounted ? (preferredLanguages[0] || "id") : "id"}
                onChange={(val) => {
                  const rest = preferredLanguages.filter((l) => l !== val);
                  setPreferredLanguages([val, ...rest]);
                }}
                options={[
                  { value: "id", label: "Bahasa Indonesia" },
                  { value: "en", label: "English" },
                ]}
              />
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Pembaruan Otomatis */}
          <SettingsItem
            icon={<IconWrapper><ArrowsClockwise size={19} weight="regular" /></IconWrapper>}
            title="Cek otomatis saat dibuka"
            description="Periksa ketersediaan chapter baru saat aplikasi dibuka dan secara berkala di latar depan."
            right={
              <ToggleSwitch
                id="check-on-start"
                checked={mounted ? checkOnAppStart : true}
                onCheckedChange={setCheckOnAppStart}
                label="Cek otomatis saat dibuka"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Clock size={19} weight="regular" /></IconWrapper>}
            title="Jeda pengecekan"
            description="Jeda antar pemeriksaan chapter baru saat aplikasi aktif."
            right={
              <CustomSelect
                label="Jeda pengecekan"
                value={String(mounted ? minimumCheckIntervalMinutes : 360)}
                onChange={(val) => setMinimumCheckIntervalMinutes(Number(val))}
                options={[
                  { value: "60", label: "1 Jam" },
                  { value: "180", label: "3 Jam" },
                  { value: "360", label: "6 Jam (Default)" },
                  { value: "720", label: "12 Jam" },
                  { value: "1440", label: "24 Jam" },
                ]}
                disabled={!checkOnAppStart}
              />
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <div className="p-3">
            <div className="flex items-center justify-between p-3 bg-surface-base rounded-xl border border-border-subtle">
              <div className="min-w-0 pr-2">
                <span className="text-xs font-bold text-text-primary block">Pemeriksaan Manual</span>
                <span className="text-2xs text-text-muted block">Periksa chapter baru untuk seluruh komik tersimpan sekarang.</span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await triggerScan({ forceRefresh: true });
                  toast.success("Pemeriksaan chapter selesai");
                }}
                disabled={isCheckingUpdates}
                className="min-h-11 rounded-sm text-xs font-bold shrink-0 gap-1.5"
              >
                <ArrowsClockwise size={15} className={cn(isCheckingUpdates && "animate-spin")} />
                <span>{isCheckingUpdates ? "Memeriksa…" : "Cek Sekarang"}</span>
              </Button>
            </div>
          </div>

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            icon={<IconWrapper><Bell size={19} weight="regular" /></IconWrapper>}
            title="Tandai pembaruan baru"
            description="Tampilkan badge jumlah pembaruan yang belum dilihat di dock navigasi."
            right={
              <ToggleSwitch
                id="notify-all"
                checked={mounted ? notifyForAllLibraryItems : true}
                onCheckedChange={setNotifyForAllLibraryItems}
                label="Tandai pembaruan baru"
              />
            }
          />
        </SettingsSection>

        {/* Kategori 2: Tampilan & Antarmuka */}
        <SettingsSection title="2. Tampilan & Antarmuka">
          <div className="space-y-5 p-3 sm:p-4">
            <fieldset className="min-w-0">
              <legend className="text-sm font-bold">Tema aplikasi</legend>
              <p className="mt-1 text-xs text-text-secondary">
                Tema mengikuti perangkat. Jika layar masih terlalu terang di malam hari, pilih OLED Ink.
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {(Object.keys(surfaces) as ThemeSurface[]).map((surface) => (
                  <button
                    key={surface}
                    type="button"
                    className="surface-choice flex min-h-11 items-center gap-2 rounded-sm px-2 py-2 text-xs font-semibold"
                    aria-pressed={surface === (mounted ? themeSurface : "system")}
                    onClick={() => setTheme(surface)}
                  >
                    <span aria-hidden="true" data-paper={surface} className="paper-sample size-6 shrink-0 rounded-xs" />
                    {surfaces[surface]}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="min-w-0">
              <legend className="text-sm font-bold">Warna tinta</legend>
              <div className="mt-2 grid grid-cols-5 gap-2">
                {(Object.keys(pigments) as AccentPalette[]).map((accent) => (
                  <button
                    key={accent}
                    type="button"
                    className="grid min-h-11 min-w-11 place-items-center rounded-sm"
                    aria-label={pigments[accent]}
                    title={pigments[accent]}
                    aria-pressed={accent === accentPalette}
                    onClick={() => setAccentPalette(accent)}
                  >
                    <span aria-hidden="true" data-accent-preview={accent} className="accent-swatch grid size-10 place-items-center rounded-sm">
                      {accent === accentPalette && <Check size={22} weight="bold" />}
                    </span>
                  </button>
                ))}
              </div>
              <p aria-live="polite" className="mt-2 text-xs font-semibold text-accent">{pigments[accentPalette]}</p>
            </fieldset>
            <div>
              <p className="text-sm font-bold">Posisi Tombol Cari</p>
              <p className="mb-2 mt-1 text-xs text-text-secondary">Pilih sisi yang mudah dijangkau ibu jari saat memakai ponsel.</p>
              <SegmentedControl
                ariaLabel="Posisi Tombol Cari"
                options={[{ value: "right", label: "Kanan" }, { value: "left", label: "Kiri" }]}
                value={searchDockPosition}
                onChange={(side) => setSearchDockPosition(side === "left" ? "left" : "right")}
                fullWidth
              />
            </div>
          </div>

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><BookOpen size={19} weight="regular" /></IconWrapper>}
            title="Latar kanvas Reader"
            description="Warna latar saat membaca, terpisah dari tema aplikasi. Default: hitam OLED."
            right={
              mounted ? (
                <CustomSelect
                  label="Latar kanvas Reader"
                  value={readerBackground}
                  onChange={(val) => updateReaderPreferences({ background: val as any })}
                  options={[
                    { value: "black", label: "Hitam OLED (Default)" },
                    { value: "mist", label: "Terang (Mist)" },
                    { value: "system", label: "Ikuti Tema Aplikasi" },
                  ]}
                  buttonClassName="min-h-11 px-3 text-xs font-semibold bg-surface-overlay"
                />
              ) : (
                <div className="h-11 w-44 rounded-sm bg-surface-muted animate-pulse" />
              )
            }
          />

          <div className="p-3">
            <div className="p-3 bg-surface-base rounded-xl border border-border-subtle flex items-center justify-between text-xs">
              <span className="text-text-muted font-medium">Pratinjau Kanvas Reader:</span>
              <span className="px-3 py-1 rounded-md border border-border-default bg-surface-raised text-text-primary text-2xs font-bold shadow-xs">
                {readerBackground === "black"
                  ? "Hitam OLED (Murni)"
                  : readerBackground === "mist"
                    ? "Terang (Mist)"
                    : "Ikuti Tema Aplikasi"}
              </span>
            </div>
          </div>

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            icon={<IconWrapper><WifiHigh size={19} weight="regular" /></IconWrapper>}
            title="Mode hemat data"
            description="Muat gambar dengan ukuran data lebih kecil jika didukung oleh sumber."
            right={
              <ToggleSwitch
                id="data-saver"
                checked={mounted ? dataSaver : false}
                onCheckedChange={setDataSaver}
                label="Hemat data"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            icon={<IconWrapper><DeviceMobile size={19} weight="regular" /></IconWrapper>}
            title="Jaga layar tetap menyala"
            description="Cegah layar mati otomatis saat membaca di Reader atau mengunduh chapter komik."
            right={
              <ToggleSwitch
                id="keep-awake"
                checked={mounted ? keepScreenAwake : true}
                onCheckedChange={setKeepScreenAwake}
                label="Jaga layar tetap menyala"
              />
            }
          />
        </SettingsSection>
      </div>

      {/* Kolom Kanan: Konten, Privasi & Penyimpanan */}
      <div className="flex min-w-0 flex-col gap-6">
        {/* Kategori 3: Konten & Privasi */}
        <SettingsSection title="3. Konten & Privasi">
          <SettingsItem
            icon={<IconWrapper><Compass size={19} weight="regular" /></IconWrapper>}
            title="Sumber Jelajah"
            description="Kelola sumber yang aktif untuk Jelajah dan Quick Search."
            right={
              <Link
                href="/sources"
                className="inline-flex min-h-11 items-center rounded-sm border border-border-default px-3.5 text-xs font-bold text-accent hover:border-accent/50 transition-colors"
              >
                Kelola sumber &rarr;
              </Link>
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          <SettingsItem
            icon={<IconWrapper><BookOpen size={19} weight="regular" /></IconWrapper>}
            title="Preferensi bacaan"
            description="Konfirmasi mandiri bahwa kamu berusia 18 tahun atau lebih untuk menampilkan kategori bacaan tambahan."
            right={
              <ToggleSwitch
                id="nsfw-toggle"
                checked={readingPreferenceEnabled}
                disabled={!mounted}
                onCheckedChange={changeReadingPreference}
                label="Tampilkan kategori bacaan 18+"
              />
            }
          />
        </SettingsSection>

        {/* Kategori 4: Penyimpanan & Cadangan Data */}
        <SettingsSection title="4. Penyimpanan & Cadangan Data">
          {/* Honest Yomirra Storage Breakdown Card */}
          <div className="p-3">
            <div className="rounded-xl border border-border-subtle bg-surface-base/80 p-3.5 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-2xs font-extrabold uppercase tracking-wider text-text-muted">
                    Penyimpanan Terpakai Yomirra
                  </span>
                  <p className="text-xs text-text-secondary mt-0.5">
                    Hanya menghitung berkas dan data yang disimpan oleh aplikasi ini.
                  </p>
                </div>
                <span className="text-base font-black text-text-primary tabular-nums">
                  {storageData ? `${storageData.totalYomirraMB} MB` : "Memuat…"}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-sm border border-border-subtle bg-surface-raised p-2.5 flex flex-col justify-between">
                  <span className="text-text-muted font-medium">Cache Gambar Bacaan</span>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-sm font-bold text-text-primary tabular-nums">
                      {storageData ? `${storageData.readingCacheMB} MB` : "-"}
                    </span>
                    <span className="text-2xs text-text-muted">
                      {storageData ? `${storageData.entryCounts.readingCache} berkas` : ""}
                    </span>
                  </div>
                </div>

                <div className="rounded-sm border border-border-subtle bg-surface-raised p-2.5 flex flex-col justify-between">
                  <span className="text-text-muted font-medium">Unduhan Bab Offline</span>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-sm font-bold text-text-primary tabular-nums">
                      {storageData ? `${storageData.downloadsMB} MB` : "-"}
                    </span>
                    <span className="text-2xs text-text-muted">
                      {storageData ? `${storageData.entryCounts.downloads} halaman` : ""}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Action 1: Clear Reading Cache */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Broom size={19} weight="regular" /></IconWrapper>}
            title="Bersihkan cache gambar sementara"
            description="Hapus gambar chapter sementara tanpa menghapus riwayat baca maupun unduhan offline."
            right={
              <Button
                onClick={handleClearAutomaticCache}
                variant="outline"
                disabled={isClearingCache}
                className="w-full sm:w-auto shrink-0 min-h-11 rounded-sm font-bold text-xs px-3.5 transition-colors"
              >
                {isClearingCache ? "Membersihkan…" : "Bersihkan cache"}
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Action 2: Clear Offline Downloads */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><DownloadSimple size={19} weight="regular" /></IconWrapper>}
            title="Hapus semua chapter offline"
            description={
              storageData === null
                ? "Memeriksa unduhan offline…"
                : hasOfflinePages
                  ? "Hapus berkas komik yang diunduh untuk dibaca saat offline."
                  : "Tidak ada chapter komik offline yang tersimpan saat ini."
            }
            right={
              <Button
                onClick={() => setIsClearDownloadsDialogOpen(true)}
                variant="outline"
                disabled={isClearingDownloads || !hasOfflinePages}
                aria-label={
                  storageData === null
                    ? "Hapus unduhan offline (menunggu pemeriksaan penyimpanan)"
                    : hasOfflinePages
                      ? "Hapus unduhan offline"
                      : "Hapus unduhan offline (dinonaktifkan karena tidak ada chapter tersimpan)"
                }
                title={storageData === null ? "Memeriksa unduhan offline…" : !hasOfflinePages ? "Tidak ada chapter offline yang tersimpan" : undefined}
                className="w-full sm:w-auto shrink-0 min-h-11 rounded-sm font-bold text-xs px-3.5 text-text-secondary hover:text-semantic-error hover:border-semantic-error/40 transition-colors"
              >
                Hapus unduhan
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Action 3: Backup & Restore */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper variant="accent"><FileText size={19} weight="regular" /></IconWrapper>}
            title="Ekspor / pulihkan cadangan data"
            description="Simpan salinan data komik ke berkas cadangan JSON atau pulihkan riwayat dan koleksi."
            right={
              <Button
                ref={backupTriggerRef}
                onClick={() => setSubView("backup")}
                variant="outline"
                className="w-full sm:w-auto shrink-0 border-accent/40 text-accent hover:bg-accent hover:text-accent-on min-h-11 rounded-sm font-bold text-xs px-3.5 transition-colors"
              >
                Kelola cadangan
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Action 4: Clear Local Data */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper variant="danger"><Trash size={19} weight="regular" /></IconWrapper>}
            title="Hapus riwayat &amp; bookmark lokal"
            description="Hapus riwayat baca dan bookmark lokal di perangkat ini. Berkas unduhan tetap tersimpan."
            right={
              <Button
                onClick={() => setIsClearDataDialogOpen(true)}
                variant="outline"
                className="w-full sm:w-auto shrink-0 text-semantic-error hover:text-accent-on hover:bg-semantic-error border-semantic-error/40 min-h-11 rounded-sm font-bold text-xs px-3.5 transition-colors"
              >
                Hapus data
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-border-subtle/50" />

          {/* Action 5: Shared Device Cleanup */}
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper variant="danger"><DeviceMobile size={19} weight="regular" /></IconWrapper>}
            title="Bersihkan untuk perangkat bersama"
            description="Keluar dari akun dan hapus seluruh data baca lokal, unduhan, dan cache pada perangkat ini."
            right={
              <Button
                onClick={() => setIsSharedDeviceDialogOpen(true)}
                variant="outline"
                disabled={isClearingDevice}
                className="w-full sm:w-auto shrink-0 text-semantic-error hover:text-accent-on hover:bg-semantic-error border-semantic-error/40 min-h-11 rounded-sm font-bold text-xs px-3.5 transition-colors"
              >
                {isClearingDevice ? "Membersihkan…" : "Bersihkan perangkat"}
              </Button>
            }
          />
        </SettingsSection>
      </div>

      {/* Footer Utility Actions */}
      <div className="lg:col-span-2 flex flex-col items-center gap-3 pt-2 pb-6">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            useOnboardingStore.getState().resetOnboarding();
            toast.info("Panduan aplikasi disiapkan", {
              description: "Panduan onboarding akan ditampilkan saat kamu kembali ke Beranda.",
            });
          }}
          className="min-h-11 rounded-sm text-xs font-semibold text-text-secondary hover:text-text-primary px-4"
        >
          <Compass size={16} weight="regular" className="mr-1.5" />
          Tampilkan panduan saat ke Beranda
        </Button>

        <span className="text-xs text-text-muted font-medium select-none">
          Yomirra v{packageInfo.version}
        </span>
      </div>
    </div>
  );

  return (
    <>
      <Surface variant="base" className="min-h-screen">
        <PageContainer variant="management" hasMobileHeader>
          <div className="space-y-6 sm:space-y-8" data-hydrated={mounted}>
            {subView === "backup" ? (
              <>
                <PageHeader
                  title="Cadangan data"
                  subtitle="Ekspor atau pulihkan riwayat baca, bookmark, dan koleksi lokal."
                  icon={<FileText size={24} weight="regular" />}
                  desktopPresentation="compact"
                  actions={null}
                />
                <ContentLane variant="focused" className="flex flex-col gap-4">
                  <Button
                    ref={backupBackRef}
                    variant="secondary"
                    onClick={() => setSubView("main")}
                    className="self-start"
                  >
                    <CaretLeft aria-hidden="true" />
                    Kembali ke pengaturan
                  </Button>
                  <BackupRestoreView onBack={() => setSubView("main")} showIntro={false} />
                </ContentLane>
              </>
            ) : (
              <>
                <DestinationHeader destination="settings" />
                <ContentLane variant="management">
                  {settingsContent}
                </ContentLane>
              </>
            )}
          </div>
        </PageContainer>
      </Surface>

      {/* Confirmation Dialogs */}
      <ConfirmationModal
        isOpen={isReadingPreferenceDialogOpen}
        onOpenChange={setIsReadingPreferenceDialogOpen}
        title="Tampilkan bacaan 18+?"
        description="Aktifkan hanya jika kamu berusia 18 tahun atau lebih. Preferensi ini tersimpan di perangkat dan dapat dimatikan kapan saja."
        confirmLabel="Aktifkan preferensi 18+"
        cancelLabel="Batal"
        variant="warning"
        requireCheckbox="Saya berusia 18 tahun ke atas"
        onConfirm={confirmReadingPreference}
      />
      <ConfirmationModal
        isOpen={isClearDownloadsDialogOpen}
        onOpenChange={setIsClearDownloadsDialogOpen}
        title="Hapus semua unduhan chapter offline?"
        description="Semua chapter komik yang tersimpan untuk dibaca secara offline akan dihapus dari perangkat ini. Kamu tetap dapat membacanya kembali secara online."
        confirmLabel={isClearingDownloads ? "Menghapus…" : "Hapus semua unduhan"}
        cancelLabel="Batal"
        variant="danger"
        requireCheckbox="Saya mengerti chapter offline akan dihapus"
        onConfirm={confirmClearDownloads}
      />

      <ConfirmationModal
        isOpen={isClearDataDialogOpen}
        onOpenChange={setIsClearDataDialogOpen}
        title="Hapus riwayat & bookmark lokal?"
        description={
          user
            ? "Riwayat baca dan bookmark lokal akan dihapus dari browser ini. Unduhan tetap tersimpan, dan data cloud dapat muncul lagi setelah sinkronisasi."
            : "Riwayat baca dan bookmark lokal akan dihapus. Unduhan tetap tersimpan."
        }
        confirmLabel="Hapus data lokal"
        cancelLabel="Batal"
        variant="danger"
        requireCheckbox="Saya mengerti riwayat baca dan bookmark lokal akan dihapus"
        onConfirm={confirmClearData}
      />

      <ConfirmationModal
        isOpen={isSharedDeviceDialogOpen}
        onOpenChange={setIsSharedDeviceDialogOpen}
        title="Bersihkan semua data perangkat?"
        description="Akun akan dikeluarkan dan seluruh data baca lokal, koleksi, unduhan, serta cache Yomirra pada perangkat ini akan dihapus. Data cloud tetap ada."
        confirmLabel={isClearingDevice ? "Membersihkan…" : "Bersihkan perangkat"}
        cancelLabel="Batal"
        variant="danger"
        requireCheckbox="Saya mengerti semua data Yomirra di perangkat ini akan dihapus"
        onConfirm={confirmSharedDeviceCleanup}
      />
    </>
  );
}
