"use client";

import * as React from "react"
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";
import { sourceCardObservation } from "@/shared/sources/health-evidence";
import { HardDrives, ShieldWarning, WarningCircle } from "@phosphor-icons/react";
import { SourceListSkeleton } from "@/components/skeletons/source-list-skeleton";
import { EmptyState } from "@/components/states/empty-state";
import { SearchInput } from "@/components/ui/search-input";
import { SourceCard } from "@/components/source/source-card";
import { PrivateBetaPanel } from "@/components/source/private-beta-panel";
import { PageContainer } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { DestinationHeader } from "@/components/chrome/header";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { PullToRefresh } from "@/components/ui/pull-to-refresh";
import { useMounted } from "@/shared/hooks/use-mounted";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useAuth } from "@/shared/hooks/use-auth";
import { cn } from "@/shared/utils/cn";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { isSourceActiveForDisplay, sortSourcesForDisplay } from "@/shared/sources/source-sort";

export default function SourcesPage() {
  const isMounted = useMounted();
  const { user } = useAuth();
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const setHideNsfw = useSettingsStore(state => state.setHideNsfw);
  const setNonExplicitPreference = useSettingsStore(state => state.setNonExplicitPreference);
  const disabledSources = useSourcePreferencesStore(state => state.disabledSources);
  const disabledSourceIds = React.useMemo(() => new Set(disabledSources), [disabledSources]);
  const [filter, setFilter] = React.useState("");
  const [localSources, setLocalSources] = React.useState<import("@/shared/sources/source-types").SourceMetadata[]>([]);

  // Load custom sources from localStorage on mount
  const loadLocalSources = React.useCallback(() => {
    setLocalSources(dynamicSourceRegistry.getAll());
  }, []);

  React.useEffect(() => {
    loadLocalSources();

    const handleUpdate = () => loadLocalSources();
    window.addEventListener("sources_updated", handleUpdate);
    return () => window.removeEventListener("sources_updated", handleUpdate);
  }, [loadLocalSources]);

  const { data: serverSources, isLoading, isError, refetch: refetchSources } = useQuery(sourceQueryOptions);

  const { data: healthStats, refetch: refetchHealth } = useQuery({
    queryKey: ["sources-health"],
    queryFn: () => apiClient.getHealth(),
    // Revisit stale active-source evidence at the existing two-minute probe retry cadence.
    staleTime: 5 * 60 * 1000,
    refetchInterval: query => Object.entries(query.state.data ?? {}).some(([id, health]) =>
      !disabledSourceIds.has(id) && health.evidence?.origin === "upstream-probe" && !health.evidence.listingFresh
    ) ? 2 * 60 * 1000 : 10 * 60 * 1000,
    refetchIntervalInBackground: false,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });

  const handleRefresh = async () => {
    await Promise.all([
      refetchSources(),
      refetchHealth()
    ]);
  };

  const allSources = React.useMemo(() => {
    const s = [...(serverSources || [])];
    // Merge local sources
    localSources.forEach(ls => {
      if (!ls.isNsfw && !s.find(x => x.id === ls.id)) {
        s.push(ls);
      }
    });

    // Merge health stats
    return s.map(source => {
      const health = healthStats?.[source.id];
      if (source.maintenance) return { ...source, status: "in-fix" as const };
      // Health is observation, not authorization to promote a staged source.
      if (source.status === "in-fix" || source.status === "in-dev") return source;
      if (health) {
        const { evidence, isFresh } = sourceCardObservation(health);
        const observedAt = Date.parse(evidence?.checkedAt ?? health.checkedAt ?? "");
        return {
          ...source,
          status: isFresh ? health.status : "unknown" as const,
          healthStats: {
            latency: isFresh ? health.latency : "-",
            uptime: isFresh ? health.uptime : "-",
            lastChecked: Number.isFinite(observedAt) ? new Date(observedAt).toLocaleString("id-ID") : "Belum diperiksa",
            message: isFresh ? health.message : "Belum ada pemeriksaan terbaru. Status sumber belum dapat dipastikan.",
            coverage: isFresh && health.status === "online" ? health.coverage : undefined,
            evidence,
          }
        };
      }
      return { ...source, status: ["unavailable", "in-fix", "in-dev"].includes(source.status ?? "") ? source.status : "unknown" as const, healthStats: { latency: "-", uptime: "-", lastChecked: "Belum diperiksa", message: "Status sumber belum diperiksa." } };
    });
  }, [serverSources, localSources, healthStats]);

  const nsfwCount = React.useMemo(() => {
    return allSources.filter(s => s.isNsfw).length;
  }, [allSources]);

  const filteredSources = React.useMemo(() => {
    let result = allSources;
    if (!isMounted || hideNsfw) {
      result = result.filter(s => !s.isNsfw);
    }

    if (filter.trim()) {
      const lower = filter.toLowerCase();
      result = result.filter(s => s.name.toLowerCase().includes(lower) || s.language?.toLowerCase().includes(lower));
    }
    return sortSourcesForDisplay(result, disabledSourceIds);
  }, [allSources, filter, hideNsfw, isMounted, disabledSourceIds]);

  return (
    <PullToRefresh onRefresh={handleRefresh}>
      <Surface variant="base" className="min-h-screen">
        <PageContainer variant="management" hasMobileHeader>
          <DestinationHeader destination="sources" />

          {/* Source Mental Model Guidance Banner */}
          <div className="ink-notice-info flex flex-col justify-between gap-2.5 p-3.5 text-xs sm:flex-row sm:items-center">
            <p className="font-medium leading-relaxed">
              Sumber nonaktif tidak dipakai di Beranda, Jelajah, dan Populer. Kamu tetap bisa memilihnya secara manual saat mencari.
            </p>
          </div>

          <aside
            aria-labelledby="source-notice-title"
            className="ink-notice-warn flex items-start gap-2.5 p-3.5 text-sm"
          >
            <WarningCircle size={18} weight="fill" aria-hidden="true" className="mt-0.5 shrink-0" />
            <div className="space-y-1">
              <h2 id="source-notice-title" className="font-display font-extrabold">Pemberitahuan sumber</h2>
              <ul className="space-y-1 text-xs leading-relaxed">
                <li><strong>WestManga</strong> pernah menolak permintaan Yomirra. Jika katalog gagal dimuat, pilih sumber lain.</li>
                <li><strong>MangaDex</strong> dapat menampilkan judul meski sampul atau babnya belum tersedia. Jika bab gagal dibuka, cari judul yang sama di sumber lain.</li>
              </ul>
            </div>
          </aside>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <SearchInput
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Cari sumber…"
              containerClassName="max-w-md w-full"
            />
            {isMounted && !hideNsfw && nsfwCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setHideNsfw(true);
                  setNonExplicitPreference(false);
                }}
                className={cn(
                  "ink-btn ink-btn-sm shrink-0 self-start sm:self-auto",
                  hideNsfw ? "ink-btn-secondary" : "ink-btn-hazard"
                )}
                title="Kembali ke tampilan standar"
              >
                <ShieldWarning size={16} weight="regular" />
                <span>Kembali ke tampilan standar</span>
              </button>
            ) : null}
          </div>

          {isMounted && user && <PrivateBetaPanel key={user.uid} user={user} />}

          {!isMounted || isLoading ? (
            <SourceListSkeleton />
          ) : isError ? (
            <EmptyState
              variant="compact"
              icon={<HardDrives size={36} className="text-danger-text" weight="duotone" />}
              title="Sumber gagal dimuat"
              description="Daftar sumber belum bisa dimuat."
              action={<button className="ink-btn min-h-11" onClick={() => void refetchSources()}>Coba lagi</button>}
            />
          ) : filteredSources.length === 0 ? (
            <EmptyState
              variant="compact"
              icon={<HardDrives size={36} weight="duotone" />}
              title="Tidak ada sumber yang cocok"
              description="Coba gunakan kata kunci pencarian yang lain."
            />
          ) : (
            <div className="space-y-6 pb-4">
              {filteredSources.some(s => isSourceActiveForDisplay(s, disabledSourceIds)) && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredSources.filter(s => isSourceActiveForDisplay(s, disabledSourceIds)).map(source => (
                    <SourceCard key={source.id} source={source} onUpdate={loadLocalSources} />
                  ))}
                </div>
              )}
              {filteredSources.some(s => !isSourceActiveForDisplay(s, disabledSourceIds)) && (
                <section className="pt-2" aria-label="Sumber nonaktif">
                  <h3 className="ink-caption mb-4">Nonaktif</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filteredSources.filter(s => !isSourceActiveForDisplay(s, disabledSourceIds)).map(source => (
                      <SourceCard key={source.id} source={source} onUpdate={loadLocalSources} />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </PageContainer>
      </Surface>
    </PullToRefresh>
  );
}
