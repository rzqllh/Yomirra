import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SearchPage from '../page';
import { useSearchFilterStore } from '@/shared/store/search-filter-store';
import { useSettingsStore } from '@/shared/store/settings-store';
import { apiClient } from '@/shared/api-client';
import { dynamicSourceRegistry } from '@/shared/sources/dynamic-source-registry';
import { getSourceMetadata } from '@/shared/sources/source-registry';
import { useSourcePreferencesStore } from '@/shared/store/source-preferences-store';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('?q=test'),
  usePathname: () => '/search',
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock('@/shared/api-client', () => ({
  apiClient: {
    getSources: vi.fn(),
    getFilters: vi.fn(),
    search: vi.fn(),
    searchGlobal: vi.fn(),
    rankSearchIntelligence: vi.fn(),
  }
}));

vi.mock('@/shared/sources/dynamic-source-registry', () => ({
  dynamicSourceRegistry: {
    getAll: vi.fn(),
    // ShelfCard calls .get(sourceId) to resolve source name/status
    get: vi.fn(() => undefined),
  }
}));

vi.mock('@/components/search/search-filter-drawer', () => ({
  SearchFilterDrawer: () => <div data-testid="drawer-stub" />
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } }
});

describe('Search Page Revamp Unit Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    useSearchFilterStore.setState({
      selectedSources: ['source1', 'source2'],
      genres: [],
      formats: [],
      status: '',
      sort: 'popular'
    });
    useSettingsStore.setState({ hideNsfw: false });

    (dynamicSourceRegistry.getAll as any).mockReturnValue([
      { id: 'source1', name: 'Shinigami', isInstalled: true, capabilities: { search: true }, status: 'online' },
      { id: 'source2', name: 'Komikindo', isInstalled: true, capabilities: { search: true }, status: 'online' },
    ]);
    (apiClient.getSources as any).mockResolvedValue([
      { id: 'source1', name: 'Shinigami', isInstalled: true, capabilities: { search: true }, status: 'online' },
      { id: 'source2', name: 'Komikindo', isInstalled: true, capabilities: { search: true }, status: 'online' },
    ]);
    (apiClient.getFilters as any).mockResolvedValue({ genres: [], formats: [], statuses: [], sorts: [] });
    (apiClient.search as any).mockResolvedValue({ sourceId: 'source1', query: 'test', page: 1, results: [] });
    (apiClient.rankSearchIntelligence as any).mockResolvedValue({
      semanticAvailable: false,
      scores: {},
      catalogMatches: [],
    });
  });

  it('renders accessible page heading "Cari" and omits legacy hero subtitle', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <React.Suspense fallback={<div>Loading...</div>}>
          <SearchPage />
        </React.Suspense>
      </QueryClientProvider>
    );

    const heading = screen.getByRole('heading', { level: 1, name: /Cari/i });
    expect(heading).toBeDefined();
    expect(heading.className).toContain('text-text-primary');
    expect(screen.queryByText('Cari judul dari semua sumber bacaanmu.')).toBeNull();
  });

  it('renders source controls and preserves an intentional zero-source selection', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <React.Suspense fallback={<div>Loading...</div>}>
          <SearchPage />
        </React.Suspense>
      </QueryClientProvider>
    );

    const shinigamiBtn = screen.getByRole('button', { name: 'Shinigami' });
    const komikindoBtn = screen.getByRole('button', { name: 'Komikindo' });

    expect(shinigamiBtn.getAttribute('aria-pressed')).toBe('true');
    expect(komikindoBtn.getAttribute('aria-pressed')).toBe('true');

    // Deselect Shinigami -> Komikindo remains
    fireEvent.click(shinigamiBtn);
    expect(useSearchFilterStore.getState().selectedSources).toEqual(['source2']);

    // Explicitly deselect the last source; never silently select all.
    fireEvent.click(komikindoBtn);
    expect(useSearchFilterStore.getState().selectedSources).toEqual([]);
  });

  it.each([
    { sourceId: 'mangadex', listingViewMode: 'grid' },
    { sourceId: 'komiku', listingViewMode: 'compact' },
  ] as const)('opens a selected $sourceId card while hiding restricted results', async ({ sourceId, listingViewMode }) => {
    const disabledSources = useSourcePreferencesStore.getState().disabledSources;
    const previousViewMode = useSettingsStore.getState().listingViewMode;
    useSourcePreferencesStore.setState({ disabledSources: ['mangadex', 'komiku'] });
    useSearchFilterStore.setState({ selectedSources: [sourceId], hasCustomizedSources: true });
    useSettingsStore.setState({ hideNsfw: true, listingViewMode });
    vi.mocked(apiClient.getSources).mockResolvedValue([getSourceMetadata(sourceId)!]);
    vi.mocked(apiClient.search).mockResolvedValue({
      sourceId, query: 'test', page: 1,
      results: [
        { id: 'safe', title: 'Safe Title', coverUrl: '/safe.jpg', contentRating: 'safe' },
        { id: 'adult', title: 'Restricted Title', coverUrl: '/adult.jpg', contentRating: 'erotica' },
      ],
    });

    const view = render(<QueryClientProvider client={queryClient}><SearchPage /></QueryClientProvider>);
    try {
      const links = await screen.findAllByRole('link', { name: 'Lihat Safe Title' });
      for (const link of links) {
        expect(link.getAttribute('href')).toContain(`/manga/${sourceId}/safe`);
        expect(link.hasAttribute('aria-disabled')).toBe(false);
      }
      expect(screen.queryByText('Sumber tidak tersedia')).toBeNull();
      expect(screen.queryByText('Cari sumber lain')).toBeNull();
      expect(screen.queryByText('Restricted Title')).toBeNull();
    } finally {
      view.unmount();
      useSourcePreferencesStore.setState({ disabledSources });
      useSettingsStore.setState({ listingViewMode: previousViewMode });
    }
  });

  it('displays compact warning for partial source failure alongside successful results', async () => {
    (apiClient.search as any).mockImplementation(async (sourceId: string) => {
      if (sourceId === 'source1') {
        return { sourceId: 'source1', query: '', page: 1, results: [{ id: 'm1', title: 'Overgeared', coverUrl: '/c.jpg' }] };
      }
      throw new Error('Komikindo Server Error');
    });

    render(
      <QueryClientProvider client={queryClient}>
        <React.Suspense fallback={<div>Loading...</div>}>
          <SearchPage />
        </React.Suspense>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Overgeared')).toBeDefined();
      expect(screen.getByText(/Komikindo bermasalah/)).toBeDefined();
    }, { timeout: 3000 });

    const disclosure = screen.getByText(/Komikindo bermasalah/).closest('details');
    expect(disclosure?.open).toBe(false);
    fireEvent.click(disclosure!.querySelector('summary')!);
    expect(disclosure?.open).toBe(true);
    expect(disclosure?.querySelector('li')?.textContent?.trim()).toBe('Komikindo gagal dimuat');
  });

  it('displays single-source failure title when only one source is selected and fails', async () => {
    useSearchFilterStore.setState({
      selectedSources: ['source1'],
      genres: [],
      formats: [],
      status: '',
      sort: 'popular'
    });

    (apiClient.search as any).mockRejectedValue(new Error('MangaDex Server Error'));

    render(
      <QueryClientProvider client={queryClient}>
        <React.Suspense fallback={<div>Loading...</div>}>
          <SearchPage />
        </React.Suspense>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Shinigami tidak dapat dimuat')).toBeDefined();
    }, { timeout: 10000 });
  });

  it('places a single ViewModeToggle inside SearchToolbar before the filter drawer', async () => {
    (apiClient.search as any).mockImplementation(async (sourceId: string) => {
      if (sourceId === 'source1') {
        return { sourceId: 'source1', query: 'test', page: 1, results: [{ id: 'm1', title: 'Overgeared', coverUrl: '/c.jpg' }] };
      }
      return { sourceId, query: 'test', page: 1, results: [] };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <React.Suspense fallback={<div>Loading...</div>}>
          <SearchPage />
        </React.Suspense>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Overgeared')).toBeDefined();
    }, { timeout: 3000 });

    const viewButtons = screen.getAllByRole('button', { name: 'Tampilan Card Grid' });
    expect(viewButtons).toHaveLength(1);
    const viewToggleContainer = viewButtons[0].parentElement!;
    const drawerStub = screen.getByTestId('drawer-stub');
    expect(viewToggleContainer.parentElement).toBe(drawerStub.parentElement);
    expect(
      Boolean(viewToggleContainer.compareDocumentPosition(drawerStub) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
  });
});
