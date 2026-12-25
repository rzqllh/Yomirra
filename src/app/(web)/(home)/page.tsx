import { socialPreview } from "@/shared/lib/social-preview";
import { getServerReadOptions } from "@/server/lib/sources/content-access";
import { isSourceContentVisible } from "@/shared/sources/content-policy";
import { Metadata } from "next";
import { getDiscoveryRuntimeSources } from "@/server/lib/sources/discovery-runtime-sources";
import { cookies } from "next/headers";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states/empty-state";
import { WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { UnifiedFeed } from "@/app/(web)/(home)/components/unified-feed";
import { catalogSnapshotScope } from "@/shared/lib/catalog-snapshot-scope";
import { parseDisabledSourceIdsCookie, selectDiscoverySources } from "@/shared/sources/discovery-source-policy";

export const metadata: Metadata = {
  ...socialPreview(),
  title: "Yomirra - Baca Komik dari Berbagai Sumber",
  description: "Baca manga, manhwa, dan manhua dari berbagai sumber.",
};

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const userDisabledSources = parseDisabledSourceIdsCookie(
    cookieStore.get("yomirra-disabled-sources")?.value
  );

  const [readOptions, allRuntimeSources] = await Promise.all([
    getServerReadOptions(),
    getDiscoveryRuntimeSources(),
  ]);
  const activeSources = selectDiscoverySources(
    allRuntimeSources,
    userDisabledSources
  ).filter((source) => isSourceContentVisible(source, readOptions.hideNsfw !== false) &&
    (source.isNsfw !== true || readOptions.allowRestrictedSources === true));

  return (
    <>
      <UnifiedFeed activeSources={activeSources} options={readOptions} snapshotScope={readOptions.hideNsfw !== false ? catalogSnapshotScope((name) => cookieStore.get(name)?.value) : undefined} />

      {activeSources.length === 0 && (
        <div className="py-10">
          <EmptyState
            icon={<WarningCircle size={40} className="text-accent" weight="duotone" />}
            title="Belum ada sumber aktif"
            description="Pilih sumber yang ingin kamu tampilkan di Beranda, Jelajah, dan Populer."
            action={
              <Button asChild variant="primary" className="mt-4">
                <Link href="/sources">Kelola sumber</Link>
              </Button>
            }
          />
        </div>
      )}
    </>
  );
}
