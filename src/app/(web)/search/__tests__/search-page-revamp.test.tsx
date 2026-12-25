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
import type { SourceMetadata } from '@/shared/sources/source-types';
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

vi.mock('@/features/search/components/search-filter-drawer', () => ({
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
      hasCustomizedSources: true,
      genres: [],
      formats: [],
      status: '',
      sort: 'popular'
    });
    useSettingsStore.setState({ hideNsfw: false });

    const mockSources = [
      { id: 'source1', name: 'Shinigami', isInstalled: true, capabilities: { search: true }, status: 'online' },
      { id: 'source2', name: 'Komikindo', isInstalled: true, capabilities: { search: true }, status: 'online' },
    ] as unknown as SourceMetadata[];
    vi.mocked(dynamicSourceRegistry.getAll).mockReturnValue(mockSources);
    vi.mocked(apiClient.getSources).mockResolvedValue(mockSources);
    vi.mocked(apiClient.getFilters).mockResolvedValue({ genres: [], formats: [], statuses: [], sorts: [] });
    vi.mocked(apiClient.search).mockResolvedValue({ sourceId: 'source1', query: 'test', page: 1, results: [] });
    vi.mocked(apiClient.rankSearchIntelligence).mockResolvedValue({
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
    useSearchFilterStore.setState({ selectedSources: [], hasCustomizedSources: true });
    useSettingsStore.setState({ hideNsfw: true, listingViewMode });
    const sourceMeta = getSourceMetadata(sourceId)!;
    vi.mocked(apiClient.getSources).mockResolvedValue([sourceMeta]);
    vi.mocked(apiClient.search).mockResolvedValue({
      sourceId, query: 'test', page: 1,
      results: [
        { id: 'safe', title: 'Safe Title', coverUrl: '/safe.jpg', contentRating: 'safe' },
        { id: 'adult', title: 'Restricted Title', coverUrl: '/adult.jpg', contentRating: 'erotica' },
      ],
    });

    const view = render(<QueryClientProvider client={queryClient}><SearchPage /></QueryClientProvider>);
    try {
      // Explicitly opt the disabled source into this search session via its chip.
      fireEvent.click(await screen.findByRole('button', { name: sourceMeta.name }));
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
    vi.mocked(apiClient.search).mockImplementation(async (sourceId: string) => {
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
      hasCustomizedSources: true,
      genres: [],
      formats: [],
      status: '',
      sort: 'popular'
    });

    vi.mocked(apiClient.search).mockRejectedValue(new Error('MangaDex Server Error'));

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
    vi.mocked(apiClient.search).mockImplementation(async (sourceId: string) => {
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

    const viewButtons = screen.getAllByRole('button', { name: 'Tampilan grid' });
    expect(viewButtons).toHaveLength(1);
    const viewToggleContainer = viewButtons[0].parentElement!;
    const drawerStub = screen.getByTestId('drawer-stub');
    expect(viewToggleContainer.parentElement).toBe(drawerStub.parentElement);
    expect(
      Boolean(viewToggleContainer.compareDocumentPosition(drawerStub) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
  });
});
