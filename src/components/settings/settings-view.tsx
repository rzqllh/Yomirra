"use client";

import * as React from "react";
import { useMotionValueEvent, useScroll } from "motion/react";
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
  ArrowRight,
} from "@phosphor-icons/react";
import { BackupRestoreView } from "@/components/settings/backup-restore-modal";
import { DealbreakerSettings } from "./dealbreaker-settings";
import { useAuth } from "@/shared/hooks/use-auth";
import { Button } from "@/components/ui/button";
import Image from "next/image";
import Link from "next/link";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";
import { pigments, type AccentPalette } from "@/shared/config/appearance";
import { useReaderStore } from "@/shared/store/reader-store";
import { ReaderCanvasPicker, ReaderCanvasPreview } from "@/components/reader/reader-canvas";
import { useManualUpdateCheck } from "@/shared/hooks/use-manual-update-check";
import { useOnboardingStore } from "@/shared/store/onboarding-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useTheme } from "next-themes";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { CustomSelect } from "@/components/ui/custom-select";
import { PageContainer, ContentLane } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { PageHeader, DestinationHeader } from "@/components/chrome/header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { toast } from "@/shared/lib/notify";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { SettingsSection, SettingsItem, IconWrapper } from "@/app/(web)/settings/components/settings-ui";
import { clearAutomaticCache } from "@/shared/lib/reading-buffer";
import { clearSharedDeviceData } from "@/shared/lib/local-data-cleanup";
import {
  getYomirraStorageBreakdown,
  clearAllDownloadsCache,
  type YomirraStorageBreakdown,
} from "@/shared/lib/yomirra-storage";

const categories = {
  account: { id: "akun", title: "1. Akun & Sinkronisasi", label: "Akun" },
  appearance: { id: "tampilan", title: "2. Tampilan & Gaya Komik", label: "Tampilan" },
  reading: { id: "membaca", title: "3. Pengalaman Membaca", label: "Membaca" },
  updates: { id: "pembaruan", title: "4. Pembaruan & Konten", label: "Pembaruan" },
  storage: { id: "penyimpanan", title: "5. Penyimpanan & Zona Berbahaya", label: "Penyimpanan" },
};

const syncLabels = {
  idle: "Akun terhubung. Periksa sinkronisasi di halaman akun.",
  syncing: "Menyinkronkan data baca…",
  "successful commit": "Sinkronisasi terakhir berhasil.",
  pending: "Ada perubahan yang belum disinkronkan.",
  failed: "Sinkronisasi gagal. Periksa halaman akun.",
  offline: "Perangkat sedang offline. Sinkronisasi tertunda.",
};

function SettingsNavigation() {
  const navRef = React.useRef<HTMLElement>(null);
  const [current, setCurrent] = React.useState(categories.account.id);
  const { scrollY } = useScroll();
  const syncSection = React.useCallback(() => {
    const nav = navRef.current;
    if (!nav || typeof window === "undefined") return;
    const rect = nav.getBoundingClientRect();
    if (rect.height === 0) return;
    const isSidebar = getComputedStyle(nav).flexDirection === "column";
    const threshold = (isSidebar ? rect.top : rect.bottom) + 20;
    let id = categories.account.id;
    for (const category of Object.values(categories)) {
      const section = document.getElementById(category.id);
      if (section && section.getBoundingClientRect().top <= threshold) id = category.id;
    }
    setCurrent(id);
  }, []);
  useMotionValueEvent(scrollY, "change", syncSection);
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const frame = requestAnimationFrame(syncSection);
    window.addEventListener("resize", syncSection);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", syncSection);
    };
  }, [syncSection]);
  React.useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLAnchorElement>('a[aria-current="location"]');
    if (!nav || !link || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
  }, [current]);

  return (
    <nav
      ref={navRef}
      aria-label="Kategori pengaturan"
      className="sticky top-(--settings-sticky-top) z-30 mx-auto flex w-full min-w-0 max-w-2xl shrink-0 gap-2 overflow-x-auto bg-surface-base px-1 py-2 lg:mx-0 lg:w-55 lg:flex-col lg:self-start lg:overflow-visible"
    >
      {Object.values(categories).map(({ id, label }, index) => (
        <Link
          key={id}
          href={`#${id}`}
          aria-current={current === id ? "location" : undefined}
          className={`flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:justify-start motion-safe:transition-colors ${current === id ? "ink-btn ink-btn-primary" : "border border-border-default bg-surface-raised text-text-secondary hover:bg-surface-hover hover:text-text-primary"}`}
        >
          <span aria-hidden="true" className="hidden font-mono text-xs lg:inline">0{index + 1}</span>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export interface SettingsViewProps {
  isOverlay?: boolean;
  onClose?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = () => {
  const { user, logout } = useAuth();
  const syncState = useSyncDiagnosticsStore((state) =>
    state.currentUid === user?.uid ? state.lifecycleState : "idle"
  );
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
    suppressNoticeUpdates,
    setSuppressNoticeUpdates,
    preferredLanguages,
    setPreferredLanguages,
    accentPalette,
    setAccentPalette,
    searchDockPosition,
    setSearchDockPosition,
    motionMode,
    setMotionMode,
  } = useSettingsStore();

  const { theme: themeSurface, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  const readingPreferenceEnabled = mounted && (showNonExplicit || !hideNsfw);
  const { refresh, isScanning: isCheckingUpdates, waiting, deferred } = useManualUpdateCheck();
  const readerBackground = useReaderStore((state) => mounted ? state.preferences.background : "black");
  const updateReaderPreferences = useReaderStore((state) => state.updatePreferences);
  const canvasSection = React.useRef<HTMLDivElement>(null);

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
        description: "Semua chapter yang diunduh untuk dibaca offline sudah dihapus.",
      });
      await refreshStorage();
    } catch {
      toast.error("Unduhan belum terhapus", { description: "Coba lagi." });
    } finally {
      setIsClearingDownloads(false);
      setIsClearDownloadsDialogOpen(false);
    }
  };

  const confirmClearData = () => {
    clearHistory();
    clearLibrary();
    toast.info("Riwayat & bookmark lokal dihapus", { className: "yomirra-toast-destructive",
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
        description: "Kamu sudah keluar dari akun. Data baca lokal, unduhan, dan cache telah dihapus.",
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
    <div className="settings-layout flex flex-col items-start justify-center gap-3 lg:flex-row lg:gap-6">
      <SettingsNavigation />
      <div data-settings-content className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-6 lg:mx-0">
        <SettingsSection {...categories.account}>
          {user ? (
            <div className="flex flex-col gap-3 p-3">
              <div className="flex items-center gap-4">
                <div className="relative shrink-0">
                  {user.photoURL ? (
                    <Image
                      src={user.photoURL}
                      alt=""
                      width={52}
                      height={52}
                      className="ink-cover-box rounded-xl object-cover"
                      referrerPolicy="no-referrer"
                      unoptimized
                    />
                  ) : (
                    <div className="ink-cover-box flex size-13 items-center justify-center rounded-xl bg-accent-dim text-accent">
                      <UserCircle size={30} weight="regular" />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <h3 className="font-display text-sm font-extrabold text-text-primary truncate leading-tight">
                    {user.displayName || "Akun Yomirra"}
                  </h3>
                  <p className="text-xs text-text-secondary truncate mt-0.5">
                    {user.email}
                  </p>
                  <p role="status" className="mt-1 text-xs font-semibold text-text-primary">
                    {syncLabels[syncState]}
                  </p>
                </div>
              </div>

              <Button asChild variant="secondary" className="h-auto min-h-11 justify-between whitespace-normal px-4 text-xs">
                <Link href="/account">
                  <span>Kelola akun &amp; sinkronisasi</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </Button>
            </div>
          ) : (
            <div className="koma-inset m-2 flex flex-col items-start justify-between gap-3.5 p-3.5 sm:flex-row sm:items-center">
              <div>
                <h3 className="font-display text-sm font-extrabold text-text-primary">Masuk untuk sinkronisasi</h3>
                <p className="text-xs text-text-secondary mt-0.5 max-w-sm leading-relaxed">
                  Masuk untuk melanjutkan bacaan dan membuka bookmark di perangkat lain.
                </p>
              </div>
              <Button asChild variant="primary" className="w-full shrink-0 text-xs sm:w-auto">
                <Link href="/account">
                  <UserCircle size={16} weight="regular" aria-hidden="true" />
                  Buka akun
                </Link>
              </Button>
            </div>
          )}
        </SettingsSection>

        <SettingsSection {...categories.appearance}>
          <div className="space-y-5 p-3 sm:p-4">
            <fieldset className="min-w-0">
              <legend className="text-sm font-bold">Tema aplikasi</legend>
              <p className="mt-1 text-xs text-text-secondary">
                Latar bacaan diatur terpisah di bagian Pembaca.
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {(["system", "light", "dark"] as const).map((surface) => {
                  const selected = surface === (!mounted ? "system" : themeSurface === "oled" ? "dark" : themeSurface);
                  return (
                    <button
                      key={surface}
                      type="button"
                      className="surface-choice flex min-h-11 min-w-0 flex-col sm:flex-row items-center gap-2 rounded-sm px-2 py-2 text-left text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-3"
                      aria-pressed={selected}
                      onClick={() => setTheme(surface)}
                    >
                      <span aria-hidden="true" data-paper={surface} className="paper-sample relative size-6 shrink-0 rounded-xs">
                        {selected && (
                          <span className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full border border-ink-primary bg-accent text-accent-on">
                            <Check size={14} weight="bold" />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">{{ system: "Sistem", light: "Terang", dark: "Gelap" }[surface]}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <fieldset className="min-w-0">
              <legend className="text-sm font-bold">Warna tinta</legend>
              <div className="mt-2 grid grid-cols-5 gap-1 sm:gap-2">
                {(Object.keys(pigments) as AccentPalette[]).map((accent) => (
                  <button
                    key={accent}
                    type="button"
                    className="grid min-h-11 min-w-11 place-items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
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
            <div>
              <p className="text-sm font-bold">Gerak antarmuka</p>
              <p className="mb-2 mt-1 text-xs text-text-secondary">Pilih Tenang untuk mengurangi animasi saat berpindah halaman dan menekan tombol.</p>
              <SegmentedControl
                ariaLabel="Gerak antarmuka"
                options={[{ value: "active", label: "Aktif" }, { value: "calm", label: "Tenang" }]}
                value={mounted ? motionMode : "active"}
                onChange={(mode) => setMotionMode(mode === "calm" ? "calm" : "active")}
                fullWidth
              />
            </div>
          </div>
        </SettingsSection>

        <SettingsSection {...categories.reading}>
          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Globe size={19} weight="regular" /></IconWrapper>}
            title="Bahasa utama"
            description="Utamakan bahasa ini saat memuat chapter dari sumber yang mendukungnya."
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

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><BookOpen size={19} weight="regular" /></IconWrapper>}
            title="Latar bacaan"
            description="Pilih warna di balik halaman komik saat membaca."
          />
          <div ref={canvasSection} className="mx-3 mb-3 grid scroll-mb-(--page-bottom-safe) items-center gap-4 md:scroll-mb-0 lg:grid-cols-2">
            {mounted ? (
              <ReaderCanvasPicker
                value={readerBackground}
                onChange={background => {
                  updateReaderPreferences({ background });
                  canvasSection.current?.scrollIntoView?.({ block: "nearest" });
                }}
              />
            ) : (
              <div className="ink-skel h-24" />
            )}
            <ReaderCanvasPreview value={readerBackground} />
          </div>

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            icon={<IconWrapper><WifiHigh size={19} weight="regular" /></IconWrapper>}
            title="Mode hemat data"
            description="Muat gambar dengan ukuran data yang lebih kecil jika sumber mendukungnya."
            right={
              <ToggleSwitch
                id="data-saver"
                checked={mounted ? dataSaver : false}
                onCheckedChange={setDataSaver}
                label="Hemat data"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            icon={<IconWrapper><DeviceMobile size={19} weight="regular" /></IconWrapper>}
            title="Jaga layar tetap menyala"
            description="Cegah layar mati otomatis saat membaca atau mengunduh chapter komik."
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

        <SettingsSection {...categories.updates}>
          <SettingsItem
            icon={<IconWrapper><ArrowsClockwise size={19} weight="regular" /></IconWrapper>}
            title="Periksa otomatis saat dibuka"
            description="Periksa chapter baru saat aplikasi dibuka dan secara berkala saat aktif di latar depan."
            right={
              <ToggleSwitch
                id="check-on-start"
                checked={mounted ? checkOnAppStart : true}
                onCheckedChange={setCheckOnAppStart}
                label="Periksa otomatis saat dibuka"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Clock size={19} weight="regular" /></IconWrapper>}
            title="Jeda pemeriksaan"
            description="Atur jeda antarpemeriksaan chapter baru saat aplikasi aktif."
            right={
              <CustomSelect
                label="Jeda pemeriksaan"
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

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><ArrowsClockwise size={19} weight="regular" /></IconWrapper>}
            title="Pemeriksaan manual"
            description="Cari chapter baru untuk semua komik di Library sekarang."
            right={
              <Button
                variant="secondary"
                loading={isCheckingUpdates}
                disabled={waiting}
                className="w-full sm:w-auto"
                onClick={async () => {
                  try {
                    const result = await refresh();
                    if (!result) return;
                    if (result.deferred) {
                      toast.warning("Pemeriksaan dijeda", { description: "Lanjutkan saat tombol aktif kembali." });
                    } else if (result.errors.length) {
                      toast.warning("Pemeriksaan belum lengkap", { description: "Sebagian komik belum bisa diperiksa." });
                    } else if (!result.totalScanned) {
                      toast.info("Tidak ada komik untuk diperiksa", { description: "Simpan komik ke Library terlebih dulu." });
                    } else {
                      toast.success("Pemeriksaan chapter selesai", { description: "Buka Library untuk melihat pembaruan." });
                    }
                  } catch {
                    toast.error("Pemeriksaan gagal", { description: "Coba lagi nanti." });
                  }
                }}
              >
                {isCheckingUpdates ? "Memeriksa…" : deferred ? "Lanjutkan pemeriksaan" : "Cek sekarang"}
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            icon={<IconWrapper><Bell size={19} weight="regular" /></IconWrapper>}
            title="Tandai pembaruan baru"
            description="Tampilkan jumlah pembaruan yang belum kamu lihat di menu Library."
            right={
              <ToggleSwitch
                id="notify-all"
                checked={mounted ? notifyForAllLibraryItems : true}
                onCheckedChange={setNotifyForAllLibraryItems}
                label="Tandai pembaruan baru"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            icon={<IconWrapper><Bell size={19} weight="regular" /></IconWrapper>}
            title="Abaikan pengumuman dan promo"
            description="Mulai pemeriksaan berikutnya, chapter berlabel Info tetap bisa dibaca. Chapter Info tidak menambah notifikasi atau jumlah chapter belum dibaca."
            right={
              <ToggleSwitch
                id="suppress-notice-updates"
                checked={mounted ? suppressNoticeUpdates : true}
                onCheckedChange={setSuppressNoticeUpdates}
                label="Abaikan pengumuman dan promo"
              />
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Compass size={19} weight="regular" /></IconWrapper>}
            title="Sumber Jelajah"
            description="Pilih sumber komik untuk Jelajah dan pencarian cepat."
            right={
              <Button asChild variant="secondary" className="w-full sm:w-auto">
                <Link href="/sources"><span>Kelola sumber</span><ArrowRight size={14} aria-hidden="true" /></Link>
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <DealbreakerSettings ready={mounted} />
          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            icon={<IconWrapper><BookOpen size={19} weight="regular" /></IconWrapper>}
            title="Preferensi bacaan"
            description="Tampilkan kategori tambahan jika usiamu sudah 18 tahun atau lebih."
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

        <SettingsSection {...categories.storage}>
          <div className="koma-inset m-3 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold">Penyimpanan terpakai</h3>
              <strong className="font-mono text-base tabular-nums">
                {storageData ? `${storageData.totalYomirraMB} MB` : "Memuat…"}
              </strong>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-text-secondary">
              Perkiraan ruang yang dipakai Yomirra di perangkat ini.
            </p>
            {storageData && (
              <dl className="mt-3 space-y-2 border-t border-ink-hairline pt-3 text-xs">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>Cache gambar ({storageData.entryCounts.readingCache} berkas)</dt>
                  <dd className="font-mono font-bold tabular-nums">{storageData.readingCacheMB} MB</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>Unduhan ({storageData.entryCounts.downloads} halaman)</dt>
                  <dd className="font-mono font-bold tabular-nums">{storageData.downloadsMB} MB</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>Data lokal</dt>
                  <dd className="font-mono font-bold tabular-nums">{storageData.localDataMB} MB</dd>
                </div>
              </dl>
            )}
          </div>

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper><Broom size={19} weight="regular" /></IconWrapper>}
            title="Bersihkan cache gambar"
            description="Hapus gambar sementara chapter. Riwayat baca dan unduhan offline tetap tersimpan."
            right={
              <Button
                onClick={handleClearAutomaticCache}
                variant="secondary"
                disabled={isClearingCache}
                className="w-full sm:w-auto shrink-0"
              >
                {isClearingCache ? "Membersihkan…" : "Bersihkan cache"}
              </Button>
            }
          />

          <div className="mx-3 my-1 border-b border-ink-hairline" />

          <SettingsItem
            wrapOnMobile
            icon={<IconWrapper variant="accent"><FileText size={19} weight="regular" /></IconWrapper>}
            title="Ekspor atau pulihkan cadangan"
            description="Simpan salinan data baca atau pulihkan riwayat, bookmark, dan koleksi."
            right={
              <Button
                ref={backupTriggerRef}
                onClick={() => setSubView("backup")}
                variant="secondary"
                className="w-full sm:w-auto shrink-0"
              >
                Kelola cadangan
              </Button>
            }
          />

          <div className="koma-inset settings-danger m-1 sm:m-3">
            <h3 className="px-3 pt-3 text-sm font-extrabold text-danger-text">Zona Berbahaya</h3>
            <SettingsItem
              wrapOnMobile
              icon={<IconWrapper variant="danger"><DownloadSimple size={19} weight="regular" /></IconWrapper>}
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
                  variant="destructive"
                  disabled={isClearingDownloads || !hasOfflinePages}
                  aria-label={
                    storageData === null
                      ? "Hapus unduhan offline (penyimpanan sedang diperiksa)"
                      : hasOfflinePages
                        ? "Hapus unduhan offline"
                        : "Hapus unduhan offline (tidak ada chapter tersimpan)"
                  }
                  title={storageData === null ? "Memeriksa unduhan offline…" : !hasOfflinePages ? "Tidak ada chapter offline yang tersimpan" : undefined}
                  className="w-full sm:w-auto shrink-0"
                >
                  <Trash size={15} weight="bold" aria-hidden="true" />
                  <span>Hapus unduhan</span>
                </Button>
              }
            />

            <div className="mx-3 my-1 border-b border-ink-hairline" />

            <SettingsItem
              wrapOnMobile
              icon={<IconWrapper variant="danger"><Trash size={19} weight="regular" /></IconWrapper>}
              title="Hapus riwayat dan bookmark lokal"
              description="Hapus riwayat baca dan bookmark lokal di perangkat ini. Unduhan tetap tersimpan."
              right={
                <Button
                  onClick={() => setIsClearDataDialogOpen(true)}
                  variant="destructive"
                  className="w-full sm:w-auto shrink-0"
                >
                  <Trash size={15} weight="bold" aria-hidden="true" />
                  <span>Hapus data</span>
                </Button>
              }
            />

            <div className="mx-3 my-1 border-b border-ink-hairline" />

            <SettingsItem
              wrapOnMobile
              icon={<IconWrapper variant="danger"><DeviceMobile size={19} weight="regular" /></IconWrapper>}
              title="Bersihkan untuk perangkat bersama"
              description="Keluar dari akun dan hapus seluruh data baca lokal, unduhan, dan cache pada perangkat ini."
              right={
                <Button
                  onClick={() => setIsSharedDeviceDialogOpen(true)}
                  variant="destructive"
                  disabled={isClearingDevice}
                  className="w-full sm:w-auto shrink-0"
                >
                  <Trash size={15} weight="bold" aria-hidden="true" />
                  <span>{isClearingDevice ? "Membersihkan…" : "Bersihkan perangkat"}</span>
                </Button>
              }
            />
          </div>
        </SettingsSection>

        <footer className="flex flex-col items-center gap-3 pb-6 sm:flex-row sm:justify-between">
          <Button
            variant="secondary"
            onClick={() => {
              useOnboardingStore.getState().resetOnboarding();
              toast.info("Panduan aplikasi disiapkan", {
                description: "Panduan akan muncul saat kamu kembali ke Beranda.",
              });
            }}
            className="h-auto min-h-11 whitespace-normal px-4 py-2 text-xs"
          >
            <Compass size={16} weight="regular" className="mr-1.5" />
            Tampilkan panduan saat ke Beranda
          </Button>

          <span className="text-xs text-text-muted font-medium select-none">
            Yomirra v{packageInfo.version}
          </span>
        </footer>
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
        description="Semua chapter offline akan dihapus dari perangkat ini. Kamu tetap bisa membacanya secara online."
        confirmLabel={isClearingDownloads ? "Menghapus…" : "Hapus semua unduhan"}
        cancelLabel="Batal"
        variant="danger"
        requireCheckbox="Saya mengerti chapter offline akan dihapus"
        onConfirm={confirmClearDownloads}
      />

      <ConfirmationModal
        isOpen={isClearDataDialogOpen}
        onOpenChange={setIsClearDataDialogOpen}
        title="Hapus riwayat dan bookmark lokal?"
        description={
          user
            ? "Riwayat baca dan bookmark lokal akan dihapus dari browser ini. Unduhan tetap tersimpan. Data cloud dapat muncul lagi setelah sinkronisasi."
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
        description="Kamu akan keluar dari akun. Semua data baca lokal, koleksi, unduhan, dan cache Yomirra di perangkat ini akan dihapus. Data cloud tetap ada."
        confirmLabel={isClearingDevice ? "Membersihkan…" : "Bersihkan perangkat"}
        cancelLabel="Batal"
        variant="danger"
        requireCheckbox="Saya mengerti semua data Yomirra di perangkat ini akan dihapus"
        onConfirm={confirmSharedDeviceCleanup}
      />
    </>
  );
};
