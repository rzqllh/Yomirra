import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import SettingsPage from "../page";
import { useSettingsStore } from "@/shared/store/settings-store";
import { setAdultSessionAccount } from "@/shared/lib/adult-session-client";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(),
}));

let mockUser: any = { uid: "test-user-1", email: "test@example.com", displayName: "Tester", getIdToken: vi.fn(async () => "firebase-id-token") };
let mockAgeStatus: "verified" | "unverified" = "verified";

vi.mock("@/shared/hooks/use-verified-age", () => ({
  useVerifiedAge: () => mockAgeStatus,
}));

// Mock hooks
vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({ user: mockUser, loginWithGoogle: vi.fn(), logout: vi.fn() }),
  setAdultSessionHint: vi.fn(),
}));

vi.mock("@/shared/hooks/use-sync", () => ({
  useSync: () => ({ runFullSync: vi.fn(), isSyncing: false }),
}));

// Mock next-themes
vi.mock("next-themes", () => ({
  ThemeProvider: ({ children }: any) => <div>{children}</div>,
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light" }),
}));

// We need to bypass directional transition which might cause issues
vi.mock("@/components/ui/directional-transition", () => ({
  DirectionalTransition: ({ children }: any) => <div>{children}</div>,
}));

describe("SettingsPage - Update Checker UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAgeStatus = "unverified";
    mockUser = { uid: "test-user-1", email: "test@example.com", displayName: "Tester", getIdToken: vi.fn(async () => "firebase-id-token") };
    setAdultSessionAccount(mockUser.uid);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: mockAgeStatus === "verified" })));
    useSettingsStore.getState().setNonExplicitPreference(null);
    useSettingsStore.setState({
      hideNsfw: true,
      checkOnAppStart: true,
      minimumCheckIntervalMinutes: 360,
    });
  });

  const renderWithMount = async () => {
    let view: any;
    await act(async () => {
      view = render(<SettingsPage />);
      // wait for microtask to flush (for queueMicrotask in the component)
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return view;
  };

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

    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(useSettingsStore.getState().nonExplicitOptInUid).toBe("test-user-1");
    expect(mockUser.getIdToken).toHaveBeenCalledWith(true);

    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(false);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().nonExplicitOptInUid).toBeNull();
    expect(useSettingsStore.getState().showNonExplicit).toBe(false);
  });

  it("does not let a stale client claim suppress a server-approved session", async () => {
    mockAgeStatus = "unverified";
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });
    expect(mockUser.getIdToken).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
  });

  it("requests the signed session for a verified account and revokes it on opt-out", async () => {
    mockAgeStatus = "verified";
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(true);
    expect(mockUser.getIdToken).toHaveBeenCalledWith(true);
    expect(fetch).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST", headers: { Authorization: "Bearer firebase-id-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(false);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/api/auth/adult-session", { method: "DELETE" });
  });

  it("retains the safe preference when session creation is denied", async () => {
    mockAgeStatus = "verified";
    const request = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    vi.stubGlobal("fetch", request);
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(toggle.checked).toBe(true);
    expect(screen.getByText("Preferensi tersimpan. Akses terbatas belum terverifikasi.")).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Verifikasi lagi" })); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith("/api/auth/adult-session", {
      method: "POST", headers: { Authorization: "Bearer firebase-id-token" },
    });
    expect(toggle.checked).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(screen.getByText("Akses terbatas memerlukan sesi terverifikasi dan dapat kedaluwarsa.")).toBeTruthy();
  });

  it("renders current values correctly", async () => {
    await renderWithMount();

    // Check toggle
    const toggle = screen.getByRole("checkbox", { name: /Cek Otomatis Saat Dibuka/i });
    expect((toggle as HTMLInputElement).checked).toBe(true);

    // Check select button
    const selectButton = screen.getByRole("button", { name: /6 Jam/i });
    expect(selectButton).not.toBeNull();
  });

  it("toggling checkOnAppStart calls setter", async () => {
    await renderWithMount();
    
    const toggle = screen.getByRole("checkbox", { name: /Cek Otomatis Saat Dibuka/i });
    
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

  it("allows the ordinary preference for authenticated accounts without age proof", async () => {
    mockAgeStatus = "unverified";
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.checked).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(mockUser.getIdToken).toHaveBeenCalledWith(true);
    expect(screen.getByText("Preferensi bacaan")).toBeTruthy();
    expect(screen.queryByText(/sumber terbatas|disembunyikan/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Verifikasi lagi" })).toBeNull();
  });

  it("restricts NSFW toggle when user is not logged in", async () => {
    mockUser = null;
    await renderWithMount();

    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.checked).toBe(false);
    expect(screen.getByRole("link", { name: /Masuk/i })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Verifikasi lagi" })).toBeNull();
  });

  it("spans the footer utility container across both grid columns from lg breakpoint", async () => {
    await renderWithMount();

    const guideButton = screen.getByRole("button", { name: "Tampilkan panduan saat ke Beranda" });
    const footer = guideButton.parentElement;
    expect(footer?.className).toContain("lg:col-span-2");
    expect(footer?.className).not.toContain("xl:col-span-2");
  });

  it("invalidates reader/detail query caches when reading preference opens an adult session", async () => {
    const { QueryClient } = await import("@tanstack/react-query");
    const { Providers } = await import("@/components/providers");
    const resetSpy = vi.spyOn(QueryClient.prototype, "resetQueries");
    mockAgeStatus = "verified";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { verified: true } }), { status: 200 })));

    await act(async () => {
      render(
        <Providers>
          <SettingsPage />
        </Providers>
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });

    expect(fetch).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST",
      headers: { Authorization: "Bearer firebase-id-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(useSettingsStore.getState().adultOptInUid).toBe("test-user-1");
    expect(resetSpy).toHaveBeenCalled();
    resetSpy.mockRestore();
  });

  it("shows unverified restricted-access status when server rejects while age check is still pending", async () => {
    (mockAgeStatus as string) = "checking";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
    await renderWithMount();
    const toggle = screen.getByRole("checkbox", { name: "Tampilkan kategori bacaan tambahan" }) as HTMLInputElement;
    await act(async () => { fireEvent.click(toggle); });

    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().adultOptInUid).toBeNull();
    expect(screen.getByText("Preferensi tersimpan. Akses terbatas belum terverifikasi.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verifikasi lagi" })).toBeTruthy();
  });
});
