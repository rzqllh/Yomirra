import { act, fireEvent, render, screen } from '@testing-library/react';
import { useSettingsStore } from '@/shared/store/settings-store';
import { advanceSpring } from '@/components/chrome/use-dock-spring';
import { BottomDock } from '@/components/chrome/bottom-dock';
import { usePathname } from 'next/navigation';
import { vi, describe, it, expect, beforeEach } from 'vitest';

const controls = vi.hoisted(() => ({
  scroll: (() => {}) as (y: number) => void,
  intent: vi.fn(() => false),
  reduced: false,
}));
vi.mock("motion/react", async (load) => ({
  ...await load<typeof import("motion/react")>(),
  useScroll: () => ({ scrollY: {} }),
  useMotionValueEvent: (_value: unknown, _name: string, handler: typeof controls.scroll) => { controls.scroll = handler },
  useReducedMotion: () => controls.reduced,
}));
vi.mock("@/shared/lib/navigation-intent", () => ({
  beginNavigationIntent: controls.intent,
  getNavigationPathname: (href: string) => href.split("?")[0],
}));

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() })),
}));

vi.mock('@/shared/store/search-filter-store', () => ({
  useSearchFilterStore: {
    getState: () => ({ resetFilters: vi.fn() })
  }
}));

describe('BottomDock Navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usePathname).mockReturnValue('/');
    controls.reduced = false;
    useSettingsStore.getState().setSearchDockPosition("right");
  });

  it('does NOT contain link to /updates', () => {
    render(<BottomDock />);
    const updatesLink = screen.queryByRole('link', { name: /updates/i });
    expect(updatesLink).toBeNull();
  });

  it('keeps the navigation hierarchy and detached search destination', () => {
    render(<BottomDock />);
    expect(screen.getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(["/", "/library", "/popular", "/bookmark", "/search"]);
    expect(screen.getByRole('link', { name: /beranda/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /jelajah/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Library/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /cari/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /populer/i })).toBeTruthy();
  });

  it('moves the active state to a pending destination before pathname commits', () => {
    render(<BottomDock pendingHref="/library" />);

    const berandaLink = screen.getByRole('link', { name: /beranda/i });
    const libraryLink = screen.getByRole('link', { name: /jelajah/i });

    expect(berandaLink.textContent).toBe('');
    expect(libraryLink.textContent).toContain('Jelajah');
    expect(libraryLink.getAttribute('aria-current')).toBe('page');
  });

  it('keeps inactive destinations on a square 44px visual footprint', () => {
    render(<BottomDock />);

    const libraryLink = screen.getByRole('link', { name: /jelajah/i });
    expect(libraryLink.className).toContain('size-11');
    expect(libraryLink.className).toContain('shrink-0');
  });

  it('does NOT contain link to /settings in bottom dock', () => {
    render(<BottomDock />);
    const settingsLink = screen.queryByRole('link', { name: /pengaturan|settings/i });
    expect(settingsLink).toBeNull();
  });

  it('contains a Library link pointing to /bookmark', () => {
    render(<BottomDock />);
    const bookmarkLink = screen.getByRole('link', { name: /Library/i });
    expect(bookmarkLink).toBeTruthy();
    expect(bookmarkLink.getAttribute('href')).toBe('/bookmark');
  });

  it('only renders text label for the active tab, hiding text labels for inactive tabs', () => {
    render(<BottomDock />);

    // Active tab (Beranda on '/') has visible text label
    const berandaLink = screen.getByRole('link', { name: /beranda/i });
    expect(berandaLink.textContent).toContain('Beranda');

    // Inactive tabs (Library, Library, Cari, Populer) have NO text label content
    const libraryLink = screen.getByRole('link', { name: /jelajah/i });
    expect(libraryLink.textContent).toBe('');

    const bookmarkLink = screen.getByRole('link', { name: /Library/i });
    expect(bookmarkLink.textContent).toBe('');

    const cariLink = screen.getByRole('link', { name: /cari/i });
    expect(cariLink.textContent).toBe('');

    const populerLink = screen.getByRole('link', { name: /populer/i });
    expect(populerLink.textContent).toBe('');
  });

  it('preserves four primary destinations and a detached glass search action', () => {
    render(<BottomDock />);

    const nav = screen.getByRole('navigation', { name: 'Navigasi utama' });
    const mainDock = nav.querySelector('.yomirra-dock-surface');
    const glassSurfaces = nav.querySelectorAll('.yomirra-chrome');

    expect(glassSurfaces).toHaveLength(2);
    expect(mainDock?.querySelectorAll('a')).toHaveLength(4);
    expect(glassSurfaces[1].closest('a')?.getAttribute('href')).toBe('/search');
    expect(screen.getByRole('link', { name: 'Cari' }).className).toContain('yomirra-dock-surface');
  });

  it('uses high-contrast accent-on text and icon inside the filled active dock pill', () => {
    render(<BottomDock />);

    const activeLink = screen.getByRole('link', { name: 'Beranda' });
    expect(activeLink.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Beranda').className).toContain('text-accent-on');
    expect(activeLink.querySelector('svg')?.getAttribute('class')).toContain('text-accent-on');
  });

  it('moves the pending selected state to the detached search action', () => {
    render(<BottomDock pendingHref="/search" />);

    const searchLink = screen.getByRole('link', { name: 'Cari' });
    expect(searchLink.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Beranda' }).getAttribute('aria-current')).toBeNull();
  });

  it('keeps one persistent pill when moving between the rail and search', () => {
    const { rerender } = render(<BottomDock />);
    const nav = screen.getByRole('navigation', { name: 'Navigasi utama' });
    const pill = nav.querySelector('.yomirra-dock-indicator');

    expect(nav.classList.contains('yomirra-dock-frame')).toBe(true);
    expect(nav.querySelectorAll('.yomirra-dock-surface')).toHaveLength(2);
    expect(pill).toBeTruthy();

    rerender(<BottomDock pendingHref="/search" />);
    expect(nav.querySelector('.yomirra-dock-indicator')).toBe(pill);
    expect(pill?.hasAttribute("data-visible")).toBe(false);
    expect(nav.textContent).toBe("");
  });

  it("does not lift the dock on stale visual viewport reports", () => {
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const viewport = Object.assign(new EventTarget(), { height: 450, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    try {
      render(<BottomDock />);
      const dock = screen.getByRole("navigation");
      expect(dock.style.getPropertyValue("--dock-viewport-gap")).toBe("");
      expect(dock.hasAttribute("data-keyboard-open")).toBe(false);
      act(() => viewport.dispatchEvent(new Event("resize")));
      expect(dock.style.getPropertyValue("--dock-viewport-gap")).toBe("");
    } finally {
      if (original) Object.defineProperty(window, "visualViewport", original);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("mirrors search and expands on first tap, upward scroll, top or bottom", () => {
    useSettingsStore.getState().setSearchDockPosition("left");
    const height = vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(3000);
    render(<BottomDock />);
    const dock = screen.getByRole("navigation");
    expect(dock.dataset.searchSide).toBe("left");
    act(() => controls.scroll(90));
    expect(dock.dataset.compact).toBe("true");
    expect(dock.textContent).toBe("");
    fireEvent.click(screen.getByLabelText("Cari"));
    expect(controls.intent).toHaveBeenCalledWith("/search");
    expect(dock.dataset.compact).toBe("false");
    for (const [down, up] of [[150, 140], [180, 0], [300, 3000 - window.innerHeight]]) {
      act(() => controls.scroll(down));
      expect(dock.dataset.compact).toBe("true");
      act(() => controls.scroll(up));
      expect(dock.textContent).toBe("Beranda");
    }
    height.mockRestore();
  });

  it.each([true, false])("cancels safely and commits a drag exactly once (reduced %s)", reduced => {
    controls.reduced = reduced;
    render(<BottomDock />);
    const links = screen.getAllByRole("link");
    links.forEach((link, i) => {
      vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(i * 50, 0, 44, 44));
    });
    const start = { pointerId: 7, isPrimary: true, button: 0, clientX: 20, clientY: 10 };
    const end = { ...start, clientX: 115 };
    fireEvent.pointerDown(links[0], start);
    fireEvent.pointerMove(links[0], end);
    expect(Boolean(links[2].style.getPropertyValue("--pull"))).toBe(!reduced);
    fireEvent.pointerCancel(links[0], end);
    expect(controls.intent).not.toHaveBeenCalled();
    fireEvent.pointerDown(links[0], start);
    fireEvent.pointerMove(links[0], end);
    fireEvent.pointerUp(links[0], end);
    fireEvent.click(links[0], { detail: 1 });
    expect(controls.intent).toHaveBeenCalledExactlyOnceWith("/popular");
    expect(links[2].style.getPropertyValue("--pull")).toBe("");
  });

  it.each([60, 120])("settles the spring at %i Hz after a dropped frame", hz => {
    let point = advanceSpring(0, 0, 160, 500);
    expect(point.x).toBeGreaterThan(0);
    expect(point.x).toBeLessThan(160);
    for (let frame = 0; frame < hz; frame++) point = advanceSpring(point.x, point.velocity, 160, 1000 / hz);
    expect(point.x).toBeCloseTo(160);
    expect(point.velocity).toBeCloseTo(0);
  });

  it("cancels a scrub released above the rail without triggering the captured link", () => {
    render(<BottomDock />);
    const tab = screen.getByLabelText("Jelajah");
    const press = { pointerId: 8, isPrimary: true, button: 0, clientX: 40, clientY: 10 };
    fireEvent.pointerDown(tab, press);
    fireEvent.pointerMove(tab, { ...press, clientX: 115 });
    fireEvent.pointerUp(tab, { ...press, clientX: 115, clientY: -60 });
    fireEvent.click(tab, { detail: 1 });
    expect(controls.intent).not.toHaveBeenCalled();
  });

  it("suppresses magnetic icon pull when data-motion=calm is active", () => {
    document.documentElement.dataset.motion = "calm";
    try {
      render(<BottomDock />);
      const links = screen.getAllByRole("link");
      links.forEach((link, i) => {
        vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(i * 50, 0, 44, 44));
      });
      const start = { pointerId: 9, isPrimary: true, button: 0, clientX: 20, clientY: 10 };
      fireEvent.pointerDown(links[0], start);
      fireEvent.pointerMove(links[0], { ...start, clientX: 115 });
      expect(links[2].style.getPropertyValue("--pull")).toBe("");
      fireEvent.pointerCancel(links[0], start);
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });
});
