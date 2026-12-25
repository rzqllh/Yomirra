import { render, screen, fireEvent } from '@testing-library/react';
import { DesktopRail } from '@/components/chrome/desktop-rail';
import { TopNav } from '@/components/chrome/top-nav';
import { isIncognito, setIncognito } from '@/shared/store/incognito-store';
import { HomeView } from '@/features/home/components/home-view';
import { vi, describe, it, expect, beforeEach } from 'vitest';

let currentPathname = '/';

vi.mock('next/navigation', () => ({
  usePathname: () => currentPathname,
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

let mockUser: any = null;

vi.mock('@/shared/hooks/use-auth', () => ({
  useAuth: () => ({
    user: mockUser,
    loginWithGoogle: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('@/shared/hooks/use-mounted', () => ({
  useMounted: () => true,
}));

vi.mock('@/shared/store/update-store', () => ({
  useUpdateStore: () => ({
    getUnreadCount: () => 0,
    items: {},
  }),
}));

describe('App Shell & Navigation Deduplication Pass', () => {
  beforeEach(() => {
    currentPathname = '/';
    mockUser = null;
  });

  describe('DesktopRail (Sidebar IA)', () => {
    it('renders primary navigation links including Populer', () => {
      render(<DesktopRail />);

      const brandLink = screen.getByRole('link', { name: /beranda yomirra/i });
      expect(brandLink).toBeTruthy();
      expect(brandLink.getAttribute('href')).toBe('/');

      const berandaLink = screen.getByRole('link', { name: 'Beranda' });
      expect(berandaLink).toBeTruthy();
      expect(berandaLink.getAttribute('aria-current')).toBe('page');

      const libraryLink = screen.getByRole('link', { name: 'Jelajah' });
      expect(libraryLink.getAttribute('href')).toBe('/library');

      const bookmarkLink = screen.getByRole('link', { name: 'Library' });
      expect(bookmarkLink.getAttribute('href')).toBe('/bookmark');

      const cariLink = screen.getByRole('link', { name: 'Cari' });
      expect(cariLink.getAttribute('href')).toBe('/search');

      // Populer MUST exist in Sidebar (Phase 5)
      const populerLink = screen.getByRole('link', { name: 'Populer' });
      expect(populerLink).toBeTruthy();
      expect(populerLink.getAttribute('href')).toBe('/popular');
    });

    it('does NOT render Pembaruan in Sidebar (Header UpdatesBell is canonical)', () => {
      render(<DesktopRail />);

      const pembaruanLink = screen.queryByRole('link', { name: 'Pembaruan' });
      expect(pembaruanLink).toBeNull();
    });

    it('sets aria-current correctly when on non-home route', () => {
      currentPathname = '/popular';
      render(<DesktopRail />);

      const populerLink = screen.getByRole('link', { name: 'Populer' });
      expect(populerLink.getAttribute('aria-current')).toBe('page');

      const berandaLink = screen.getByRole('link', { name: 'Beranda' });
      expect(berandaLink.getAttribute('aria-current')).toBeNull();
    });

    it('moves the active state to a pending destination before pathname commits', () => {
      currentPathname = '/';
      render(<DesktopRail pendingHref="/library" />);

      const berandaLink = screen.getByRole('link', { name: 'Beranda' });
      const libraryLink = screen.getByRole('link', { name: 'Jelajah' });

      expect(berandaLink.getAttribute('aria-current')).toBeNull();
      expect(libraryLink.getAttribute('aria-current')).toBe('page');
    });
  });

  describe('TopNav (Global Breadcrumb & Profile Deduplication)', () => {
    it.each([false, true])('opens a profile menu for guest/auth=%s with only the menu incognito toggle', (authenticated) => {
      mockUser = authenticated ? { displayName: 'Reader', email: 'reader@example.test', photoURL: null } : null;
      setIncognito(false);
      render(<TopNav />);
      expect(screen.queryByRole('button', { name: 'Mode samaran' })).toBeNull();
      expect(screen.queryByRole('menuitemcheckbox', { name: 'Mode samaran' })).toBeNull();
      const trigger = screen.getByRole('button', { name: authenticated ? 'Profil pengguna' : 'Buka menu akun tamu' });
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      const toggle = screen.getByRole('menuitemcheckbox', { name: 'Mode samaran' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      if (!authenticated) expect(screen.getByRole('menuitem', { name: 'Masuk' })).toBeTruthy();
      fireEvent.click(toggle);
      expect(isIncognito()).toBe(true);
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(toggle);
      expect(isIncognito()).toBe(false);
      setIncognito(false);
    });

    it('renders global breadcrumb on Beranda and omits duplicated search trigger', () => {
      currentPathname = '/';
      render(<TopNav />);

      const breadcrumb = screen.getByRole('navigation', { name: 'Lokasi halaman' });
      expect(breadcrumb).toBeTruthy();
      expect(screen.getByText('Beranda')).toBeTruthy();
      // On Beranda ('/'), header search is hidden because HomeHero owns the search pill
      expect(screen.queryByText('Cari komik…')).toBeNull();
    });

    it('renders localized breadcrumb on non-home pages like /settings and /popular with search trigger', () => {
      currentPathname = '/settings';
      const { rerender } = render(<TopNav />);
      expect(screen.getByText('Pengaturan')).toBeTruthy();
      expect(screen.getByText('Cari komik…')).toBeTruthy();

      currentPathname = '/popular';
      rerender(<TopNav />);
      expect(screen.getByText('Populer')).toBeTruthy();
      expect(screen.getByText('Cari komik…')).toBeTruthy();

      currentPathname = '/downloads';
      rerender(<TopNav />);
      expect(screen.getByText('Unduhan')).toBeTruthy();
    });

    it('deduplicates profile dropdown: removes Pengaturan, keeps account & logout', () => {
      mockUser = {
        displayName: 'Test Reader',
        email: 'reader@example.com',
        photoURL: null,
      };

      render(<TopNav />);

      const profileBtn = screen.getByRole('button', { name: 'Profil pengguna' });
      fireEvent.pointerDown(profileBtn, { button: 0, ctrlKey: false });

      // Akun & Sinkronisasi is present
      expect(screen.getByRole('menuitem', { name: /akun & sinkronisasi/i })).toBeTruthy();
      // Keluar button is present
      expect(screen.getByRole('menuitem', { name: /keluar/i })).toBeTruthy();

      // Pengaturan is REMOVED from profile dropdown (Sidebar owns it!)
      expect(screen.queryByRole('menuitem', { name: /pengaturan/i })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: /bahasa/i })).toBeNull();
      expect(screen.getByRole('menuitem', { name: /pusat bantuan/i }).getAttribute('href')).toBe('/help');
    });
  });

  describe('HomeView (Simplified Shell)', () => {
    it('renders children directly without redundant mode tabs or greeting copy', () => {
      render(
        <HomeView>
          <div data-testid="direct-feed-content">Sorotan & peringkat content</div>
        </HomeView>
      );

      // Children render directly
      expect(screen.getByTestId('direct-feed-content')).toBeTruthy();

      // Redundant greeting is absent
      expect(screen.queryByText('BACAANMU DIMULAI DI SINI')).toBeNull();
      expect(screen.queryByText('Mau baca apa hari ini?')).toBeNull();

      // Redundant mode tabs are absent
      expect(screen.queryByRole('navigation', { name: 'Navigasi Beranda' })).toBeNull();
      expect(screen.queryByRole('link', { name: /untukmu/i })).toBeNull();
    });
  });
});
