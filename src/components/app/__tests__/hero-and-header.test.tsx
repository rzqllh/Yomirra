import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HomeHero, HERO_COLLAGE_CACHE_KEY } from "@/features/home/components/home-hero";
import { HeaderActions } from "@/components/chrome/header-actions";
import { PageHeader } from "@/components/chrome/header";
import { isIncognito, setIncognito } from "@/shared/store/incognito-store";
import { rememberNavigationParent } from "@/shared/lib/navigation-intent";

const pushMock = vi.fn();
const backMock = vi.fn();
const replaceMock = vi.fn();
let mockUser: unknown = null;
let mockHistoryItems: Record<string, unknown> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, back: backMock, replace: replaceMock }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({
    theme: "dark",
    resolvedTheme: "dark",
    setTheme: vi.fn(),
  }),
}));

vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({
    user: mockUser,
    loginWithGoogle: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/shared/hooks/use-mounted", () => ({
  useMounted: () => true,
}));

vi.mock("@/components/overlays/updates-bell", () => ({
  UpdatesBell: ({ className }: { className?: string }) => (
    <button type="button" aria-label="Pembaruan" className={className}>
      Bell
    </button>
  ),
}));

vi.mock("@/shared/store/history-store", () => ({
  useHistoryStore: (selector: (state: { items: typeof mockHistoryItems }) => unknown) => selector({ items: mockHistoryItems }),
}));

const mockQuerySources = [
  { id: "s1", name: "Source 1", isInstalled: true, isEnabled: true, status: "online", isNsfw: false },
  { id: "s2", name: "Source 2", isInstalled: true, isEnabled: true, status: "online", isNsfw: false },
  { id: "s3", name: "Source 3", isInstalled: true, isEnabled: true, status: "online", isNsfw: true },
];

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: () => ({ data: mockQuerySources, isError: false }),
  };
});

afterEach(() => vi.unstubAllGlobals());

describe("Header & Hero System (Squircle & Reusable)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = null;
    mockHistoryItems = {};
    sessionStorage.clear();
    vi.stubGlobal("navigator", { platform: "Win32" });
  });

  describe("HomeHero", () => {
    it("renders the compact canonical heading, new-user eyebrow, and global search entry", () => {
      render(<HomeHero />);

      expect(
        screen.getByRole("heading", { level: 1, name: "Mau baca apa hari ini?" })
      ).toBeTruthy();
      expect(screen.getByText("BACAANMU DIMULAI DI SINI")).toBeTruthy();
      expect(screen.getByText("2 Sumber Aktif")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Cari komik (Tekan Ctrl+K)" })
      ).toBeTruthy();
    });

    it("switches to the returning-reader eyebrow when local reading history exists", () => {
      mockHistoryItems = { "source-a::title-a": { chapterId: "1" } };

      render(<HomeHero />);

      expect(screen.getByText("LANJUT LAGI DI YOMIRRA")).toBeTruthy();
      expect(screen.queryByText("BACAANMU DIMULAI DI SINI")).toBeNull();
    });

    it.each([false, true])("opens the shared search surface (returning=%s)", (returning) => {
      mockHistoryItems = returning ? { "s::m::c": { chapterId: "c" } } : {};
      const listener = vi.fn();
      window.addEventListener("open-command-menu", listener);

      render(<HomeHero />);
      const button = screen.getByRole("button", {
        name: "Cari komik (Tekan Ctrl+K)",
      });
      fireEvent.click(button);

      expect(listener).toHaveBeenCalled();

      window.removeEventListener("open-command-menu", listener);
    });

    it.each([false, true])("uses the platform shortcut in visible and accessible search labels (returning=%s)", (returning) => {
      for (const [platform, shortcut] of [["MacIntel", "⌘K"], ["Win32", "Ctrl+K"]]) {
        vi.stubGlobal("navigator", { platform });
        mockHistoryItems = returning ? { "s::m::c": { chapterId: "c" } } : {};
        const { container, unmount } = render(<HomeHero />);
        expect(screen.getByRole("button", { name: `Cari komik (Tekan ${shortcut})` })).toBeTruthy();
        expect(container.querySelector("kbd")?.textContent).toBe(shortcut);
        expect(container.querySelector("input")).toBeNull();
        expect(screen.queryByRole("textbox")).toBeNull();
        unmount();
      }
    });

    it("keeps decorative artwork optional and does not render an artwork skeleton", () => {
      const { container } = render(<HomeHero candidates={[]} />);

      expect(container.querySelectorAll("img")).toHaveLength(0);
      expect(container.querySelector(".animate-pulse")).toBeNull();
      expect(
        screen.getByRole("heading", { name: "Mau baca apa hari ini?" })
      ).toBeTruthy();
    });

    it("selects the collage once per browser session and reuses the cached selection", () => {
      const candidates = Array.from({ length: 5 }, (_, index) => ({
        coverUrl: `https://example.com/cover-${index}.jpg`,
        title: `Manga ${index}`,
        sourceId: "shinigami",
        contentRating: "safe" as const,
      }));
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);

      const firstRender = render(<HomeHero candidates={candidates} />);
      const firstSelection = sessionStorage.getItem(`${HERO_COLLAGE_CACHE_KEY}_safe`);

      expect(firstSelection).toBeTruthy();
      expect(JSON.parse(firstSelection ?? "[]")).toHaveLength(3);

      firstRender.unmount();
      randomSpy.mockReturnValue(0.99);
      render(<HomeHero candidates={candidates} />);

      expect(sessionStorage.getItem(`${HERO_COLLAGE_CACHE_KEY}_safe`)).toBe(
        firstSelection
      );

      randomSpy.mockRestore();
    });

    it("keeps the Hero usable when decorative artwork fails", () => {
      render(
        <HomeHero
          candidates={[
            {
              coverUrl: "https://example.com/broken.jpg",
              title: "Broken cover",
              sourceId: "shinigami",
              contentRating: "safe",
            },
          ]}
        />
      );

      const image = document.querySelector("img");
      expect(image).toBeTruthy();
      fireEvent.error(image!);

      expect(
        screen.getByRole("heading", { name: "Mau baca apa hari ini?" })
      ).toBeTruthy();
      expect(screen.getByRole("search")).toBeTruthy();
    });

    it("renders discovery quick action links in zero-history view and returning view", () => {
      // 1. Zero history
      const { unmount } = render(<HomeHero />);
      expect(screen.getByRole("link", { name: /populer/i }).getAttribute("href")).toBe("/popular");
      expect(screen.getByRole("link", { name: /jelajah/i }).getAttribute("href")).toBe("/library");
      unmount();

      // 2. Returning reader
      mockHistoryItems = { "source-a::title-a": { chapterId: "1" } };
      render(<HomeHero />);
      expect(screen.getByRole("link", { name: /populer/i }).getAttribute("href")).toBe("/popular");
      expect(screen.getByRole("link", { name: /library/i }).getAttribute("href")).toBe("/bookmark");
    });
  });

  describe("HeaderActions & Dropdown Popover", () => {
    it.each([false, true])("keeps Mode samaran in the profile menu for guest/auth=%s", (authenticated) => {
      mockUser = authenticated ? { displayName: "Reader", email: "reader@example.test" } : null;
      setIncognito(false);
      render(<HeaderActions />);
      expect(screen.queryByRole("switch", { name: "Mode samaran" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Mode samaran" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /buka menu akun/i }));
      const toggle = screen.getByRole("switch", { name: "Mode samaran" });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(toggle);
      expect(isIncognito()).toBe(true);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(toggle);
      expect(isIncognito()).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      setIncognito(false);
    });

    it("uses uniform 44px Comic Ink geometry for bell and settings trigger", () => {
      render(<HeaderActions />);
      const bellButton = screen.getByRole("button", { name: /pembaruan/i });
      expect(bellButton).toBeTruthy();

      const settingsBtn = screen.getByRole("button", {
        name: /buka menu akun/i,
      });
      expect(settingsBtn.className).toContain("ink-btn");
      expect(settingsBtn.className).toContain("ink-btn-icon");
      expect(settingsBtn.className).not.toContain("bg-transparent");
      expect(settingsBtn.className).not.toContain("shadow-none");
    });

    it("opens dropdown menu on settings button click with all required options in squircle geometry", () => {
      render(<HeaderActions />);
      const settingsBtn = screen.getByRole("button", {
        name: /buka menu akun/i,
      });

      expect(screen.queryByText(/^Pengaturan$/i)).toBeNull();
      fireEvent.click(settingsBtn);

      expect(screen.getByText(/^Pengaturan$/i)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Sumber" }).getAttribute("href")).toBe(
        "/sources"
      );
      expect(screen.getByText(/Mode gelap/i)).toBeTruthy();
      // UI language selection is not implemented: no misleading Bahasa shortcut.
      expect(screen.queryByText(/^Bahasa$/i)).toBeNull();
      expect(screen.getByRole("link", { name: /Pusat bantuan/i }).getAttribute("href")).toBe("/help");
      expect(screen.getByText(/^Masuk$/i)).toBeTruthy();
    });
  });

  describe("PageHeader (Responsive Header Architecture)", () => {
    it("renders mobile header actions but does NOT leak HeaderActions to desktop banner", () => {
      const { container } = render(
        <PageHeader
          title="Populer"
          subtitle="Manga, Manhwa, dan Manhua paling populer saat ini."
        />
      );

      const mobileHeader = container.querySelector("header.md\\:hidden");
      expect(mobileHeader).toBeTruthy();
      expect(
        mobileHeader?.querySelector('button[aria-label="Pembaruan"]')
      ).toBeTruthy();

      const desktopBanner = container.querySelector("div.hidden.md\\:block");
      expect(desktopBanner).toBeTruthy();
      expect(desktopBanner?.querySelector('a[href="/updates"]')).toBeNull();
      expect(desktopBanner?.textContent).toContain("Populer");
      expect(desktopBanner?.textContent).toContain(
        "Manga, Manhwa, dan Manhua paling populer saat ini."
      );
    });

    it("prefers native browser history for logical back navigation", () => {
      window.history.pushState({}, "", "/library");
      rememberNavigationParent("/manga/source-a/title-a?returnTo=%2Flibrary");
      window.history.pushState(
        {},
        "",
        "/manga/source-a/title-a?returnTo=%2Flibrary"
      );

      render(<PageHeader title="Detail" showBack backHref="/library" />);

      fireEvent.click(screen.getByRole("button", { name: "Kembali" }));

      expect(backMock).toHaveBeenCalledTimes(1);
      expect(replaceMock).not.toHaveBeenCalled();
    });

    it("uses the requested catalog when the previous entry is unrelated", () => {
      window.history.pushState({}, "", "/search");
      rememberNavigationParent("/manga/source-a/title-b?returnTo=%2Flibrary");
      window.history.pushState({}, "", "/manga/source-a/title-b?returnTo=%2Flibrary");
      render(<PageHeader title="Detail" showBack backHref="/library" />);

      fireEvent.click(screen.getByRole("button", { name: "Kembali" }));

      expect(backMock).not.toHaveBeenCalled();
      expect(replaceMock).toHaveBeenCalledWith("/library");
    });

    it("renders custom desktopActions on desktop banner when provided", () => {
      const { container } = render(
        <PageHeader
          title="Unduhan"
          desktopActions={
            <button data-testid="desktop-delete-all">Hapus Semua</button>
          }
        />
      );

      const desktopBanner = container.querySelector("div.hidden.md\\:block");
      expect(
        desktopBanner?.querySelector('[data-testid="desktop-delete-all"]')
      ).toBeTruthy();
    });
  });
});
