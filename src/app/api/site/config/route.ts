import { NextResponse } from "next/server";
import { getUnifiedCatalogMode } from "@/server/lib/catalog/shadow-comparator";
import { isSemanticDiscoveryEnabled } from "@/server/lib/search/semantic-model";
import { getSiteConfig } from "@/server/lib/site/site-config-service";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = await getSiteConfig();
  const unifiedCatalogMode = getUnifiedCatalogMode();

  // Return public subset (strip any secret tokens)
  const publicConfig = {
    announcement: config.announcement,
    maintenanceMode: {
      enabled: config.maintenanceMode.enabled,
      message: config.maintenanceMode.message,
    },
    spotlight: config.spotlight,
    features: {
      ...config.features,
      semanticSearchEnabled: isSemanticDiscoveryEnabled(unifiedCatalogMode),
    },
    unifiedCatalogMode,
    updatedAt: config.updatedAt,
  };

  return NextResponse.json(publicConfig, {
    headers: {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}
