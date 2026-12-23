import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import SettingsPage from "../page";
import { useSettingsStore } from "@/shared/store/settings-store";
import { getReadingOwnerRevision } from "@/shared/lib/local-data-owner";
import * as checker from "@/shared/lib/update-checker";
import { toast } from "@/shared/lib/notify";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(),
}));

const makeUser = () => ({ uid: "test-user-1", email: "test@example.com", displayName: "Tester", getIdToken: vi.fn(async () => "firebase-id-token") });
let mockUser: ReturnType<typeof makeUser> | null = null;
// Mock hooks
vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({ user: mockUser, loginWithGoogle: vi.fn(), logout: vi.fn() }),
}));

vi.mock("@/shared/hooks/use-sync", () => ({
  useSync: () => ({ runFullSync: vi.fn(), isSyncing: false }),
}));

// Mock next-themes
vi.mock("next-themes", () => ({
  ThemeProvider: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light" }),
}));

// We need to bypass directional transition which might cause issues
vi.mock("@/components/ui/directional-transition", () => ({
  DirectionalTransition: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

describe("SettingsPage - Update Checker UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = makeUser();
    vi.stubGlobal("fetch", vi.fn());
    useSettingsStore.getState().setNonExplicitPreference(false);
    useSettingsStore.setState({
      hideNsfw: true,
      checkOnAppStart: true,
      minimumCheckIntervalMinutes: 360,
    });
  });

  const renderWithMount = async () => {
    await act(async () => {
      render(<SettingsPage />);
      // wait for microtask to flush (for queueMicrotask in the component)
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  it("waits for the server and resumes only unfinished manual checks", async () => {
    await renderWithMount();
    vi.useFakeTimers();
    const success = vi.spyOn(toast, "success").mockImplementation(() => 1);
    const warning = vi.spyOn(toast, "warning").mockImplementation(() => 2);
    const result = { errors: [], totalScanned: 3, skippedCooldown: 0, updatesDetected: 0 };
    const keys = ["fixture::remaining"];
    const scan = vi.spyOn(checker, "scanLibraryUpdates")
      .mockResolvedValueOnce({
        ...result, deferred: { keys, retryAt: Date.now() + 3000, ownerRevision: getReadingOwnerRevision() },
      })
      .mockResolvedValueOnce(result);
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cek sekarang" })); });
      expect(success).not.toHaveBeenCalled();
      expect(warning).toHaveBeenCalledWith("Pemeriksaan dijeda", { description: "Lanjutkan saat tombol aktif kembali." });
      const resume = screen.getByRole("button", { name: "Lanjutkan pemeriksaan" });
      expect(resume.hasAttribute("disabled")).toBe(true);
      act(() => vi.advanceTimersByTime(3000));
      await act(async () => { fireEvent.click(resume); });
      expect(scan).toHaveBeenLastCalledWith(expect.objectContaining({ onlyKeys: keys, forceRefresh: true }));
      expect(success).toHaveBeenCalledWith("Pemeriksaan chapter selesai", { description: "Buka Library untuk melihat pembaruan." });
    } finally {
      scan.mockRestore();
      success.mockRestore();
      warning.mockRestore();
      vi.useRealTimers();
    }
  });

  it("moves focus to the backup back button and restores it on return", async () => {
    await renderWithMount();
    fireEvent.click(screen.getByRole("button", { name: "Kelola cadangan" }));

    const back = screen.getByRole("button", { name: "Kembali ke pengaturan" });
    expect(document.activeElement).toBe(back);
    expect(screen.getAllByRole("heading", { name: "Cadangan data" })).toEqual([
      screen.getByRole("heading", { level: 1, name: "Cadangan data" }),
    ]);

    fireEvent.click(back);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Kelola cadangan" }));
  });

  it("keeps Konten non-eksplisit off by default and inverts only the displayed toggle", async () => {
    useSettingsStore.setState({ hideNsfw: true });
    await renderWithMount();

    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+" }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(false);
    expect(screen.getByText("Saya berusia 18 tahun ke atas")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Saya berusia 18 tahun ke atas" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Aktifkan preferensi 18+" })); });
    expect(toggle.checked).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);

    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(false);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().showNonExplicit).toBe(false);
  });

  it("renders current values correctly", async () => {
    await renderWithMount();

    // Check toggle
    const toggle = screen.getByRole("checkbox", { name: /Periksa otomatis saat dibuka/i });
    expect((toggle as HTMLInputElement).checked).toBe(true);

    // Check select button
    const selectButton = screen.getByRole("button", { name: /6 Jam/i });
    expect(selectButton).not.toBeNull();
  });

  it("toggling checkOnAppStart calls setter", async () => {
    await renderWithMount();
    
    const toggle = screen.getByRole("checkbox", { name: /Periksa otomatis saat dibuka/i });
    
    await act(async () => {
      fireEvent.click(toggle);
    });

    expect(useSettingsStore.getState().checkOnAppStart).toBe(false);
  });

  it("choosing an interval calls setter with correct minutes", async () => {
    await renderWithMount();
    
    const selectButton = screen.getByRole("button", { name: /6 Jam/i });
    
    // Open select
    await act(async () => {
      fireEvent.pointerDown(selectButton, { button: 0, ctrlKey: false });
    });

    // Find and click 1 Jam option
    const oneHourOption = await screen.findByRole("menuitemradio", { name: "1 Jam" });
    
    await act(async () => {
      fireEvent.click(oneHourOption);
    });

    expect(useSettingsStore.getState().minimumCheckIntervalMinutes).toBe(60);
  });

  it("disables interval selection when checkOnAppStart is false, but keeps value", async () => {
    useSettingsStore.setState({ checkOnAppStart: false, minimumCheckIntervalMinutes: 180 });
    await renderWithMount();
    
    const selectButton = screen.getByRole("button", { name: /3 Jam/i });
    expect(selectButton).not.toBeNull();
    
    expect((selectButton as HTMLButtonElement).disabled).toBe(true);
    
    expect(useSettingsStore.getState().minimumCheckIntervalMinutes).toBe(180);
  });

  it("requires a standard 18+ self-declaration before enabling the preference", async () => {
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Saya berusia 18 tahun ke atas" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Aktifkan preferensi 18+" })); });
    expect(toggle.checked).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(document.cookie).toContain("yomirra-hide-nsfw=false");
    expect(document.cookie).toContain("yomirra-show-nonexplicit=true");
    expect(screen.getByText("Preferensi bacaan")).toBeTruthy();
  });

  it("allows the ordinary 18+ preference for guests", async () => {
    mockUser = null;
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Saya berusia 18 tahun ke atas" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Aktifkan preferensi 18+" })); });
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
  });

  it("links each category to its panel and keeps the guide below the five sections", async () => {
    await renderWithMount();
    const nav = screen.getByRole("navigation", { name: "Kategori pengaturan" });
    expect(nav.classList.contains("sticky")).toBe(true);
    expect(nav.classList.contains("top-(--settings-sticky-top)")).toBe(true);
    expect(nav.querySelector('a[aria-current="location"]')?.getAttribute("href")).toBe("#akun");
    expect(nav.className).toContain("lg:self-start");
    const panels = [...document.querySelectorAll<HTMLElement>("[data-settings-content] > section[data-settings-section]")];
    expect(panels.map(panel => panel.querySelector("h2")?.textContent)).toEqual([
      "1. Akun & Sinkronisasi",
      "2. Tampilan & Gaya Komik",
      "3. Pengalaman Membaca",
      "4. Pembaruan & Konten",
      "5. Penyimpanan & Zona Berbahaya",
    ]);
    expect([...nav.querySelectorAll("a")].map(link => link.hash)).toEqual(panels.map(panel => "#" + panel.id));
    expect(panels[1].querySelectorAll(".surface-choice[aria-pressed=true] svg")).toHaveLength(1);
    const picker = within(panels[2]).getByRole("group", { name: "Latar bacaan" });
    const preview = panels[2].querySelector(".settings-canvas-preview");
    expect(preview?.querySelector(".reader-preview-page")).toBeTruthy();
    for (const [label, canvas] of [
      ["Laguna gelap", "deepLagoon"], ["Terang (Mist)", "mist"],
      ["Ikuti tema aplikasi", "system"], ["Hitam OLED", "black"],
    ]) {
      const option = within(picker).getByRole("button", { name: label });
      fireEvent.click(option);
      expect(option.getAttribute("aria-pressed")).toBe("true");
      expect(preview?.getAttribute("data-canvas")).toBe(canvas);
    }
    expect(panels[4].querySelectorAll(".settings-danger .ink-btn-hazard")).toHaveLength(3);
    const guideButton = screen.getByRole("button", { name: "Tampilkan panduan saat ke Beranda" });
    expect(panels[4].nextElementSibling).toBe(guideButton.closest("footer"));
  });

  it("invalidates reader/detail query caches when the reading preference changes", async () => {
    const { QueryClient } = await import("@tanstack/react-query");
    const { Providers } = await import("@/components/providers");
    const resetSpy = vi.spyOn(QueryClient.prototype, "resetQueries");

    await act(async () => {
      render(
        <Providers>
          <SettingsPage />
        </Providers>
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Saya berusia 18 tahun ke atas" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Aktifkan preferensi 18+" })); });

    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(resetSpy).toHaveBeenCalled();
    resetSpy.mockRestore();
  });

  it("toggles motionMode between active and calm and applies Hazard Stamp to destructive actions", async () => {
    useSettingsStore.setState({ motionMode: "active" });
    await renderWithMount();

    const motionGroup = screen.getByRole("group", { name: "Gerak antarmuka" });
    const calmButton = within(motionGroup).getByRole("button", { name: "Tenang" });
    await act(async () => {
      fireEvent.click(calmButton);
    });
    expect(useSettingsStore.getState().motionMode).toBe("calm");

    const activeButton = within(motionGroup).getByRole("button", { name: "Aktif" });
    await act(async () => {
      fireEvent.click(activeButton);
    });
    expect(useSettingsStore.getState().motionMode).toBe("active");

    const clearDataButton = screen.getByRole("button", { name: "Hapus data" });
    expect(clearDataButton.className).toContain("ink-btn-hazard");
    const clearDeviceButton = screen.getByRole("button", { name: "Bersihkan perangkat" });
    expect(clearDeviceButton.className).toContain("ink-btn-hazard");
  });
});
