import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { readPublicEnv } from "@/shared/config/public-env.schema";
import { socialPreview } from "@/shared/lib/social-preview";
import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { Providers } from "@/components/providers";
import { appearanceBoot } from "@/shared/config/appearance";
import { SpeedInsights } from "@vercel/speed-insights/next";

const inter = Inter({
  variable: "--font-ui",
  subsets: ["latin"],
});

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-display-face",
  subsets: ["latin"],
  weight: ["700", "800"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono-face",
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
});

export const metadata: Metadata = {
  ...socialPreview(),
  metadataBase: new URL(readPublicEnv("NEXT_PUBLIC_APP_URL", process.env.NEXT_PUBLIC_APP_URL) || "https://www.yomirra.web.id"),
  title: "Yomirra",
  description: "Baca komik dari berbagai sumber dalam satu aplikasi.",
  appleWebApp: {
    capable: true,
    title: "Yomirra",
    statusBarStyle: "black-translucent",
  },
};

import type { Viewport } from "next";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

import { AppShell } from "@/components/chrome/app-shell";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { OfflineProvider } from "@/components/providers/offline-provider";
import { Toaster } from "@/components/ui/sonner";
import { DownloadManager } from "@/features/download";
import { BootGate } from "@/components/overlays/boot-gate";
import { SiteAnnouncementBanner } from "@/components/layout/site-announcement-banner";

import { MaintenanceGate } from "@/components/layout/maintenance-gate";
import { getSiteConfig } from "@/server/lib/site/site-config-service";

export default async function RootLayout({
  children,
  modal,
}: Readonly<{
  children: React.ReactNode;
  modal: React.ReactNode;
}>) {
  const siteConfig = await getSiteConfig().catch(() => null);
  const maintenanceConfig = siteConfig?.maintenanceMode;

  return (
    <html lang="id" className={`${inter.variable} ${plusJakartaSans.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script id="appearance-boot" dangerouslySetInnerHTML={{ __html: appearanceBoot }} />
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var s=localStorage.getItem('yomirra-sidebar');if(s&&JSON.parse(s)?.state?.isCollapsed){document.documentElement.dataset.sidebarCollapsed='true'}}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-dvh antialiased" suppressHydrationWarning>
        <Providers>
          <OfflineProvider>
            <div vaul-drawer-wrapper="" className="bg-background min-h-dvh">
              <MaintenanceGate initialConfig={maintenanceConfig}>
                <SiteAnnouncementBanner />
                <BootGate>
                  <AppShell>
                    <ErrorBoundary>
                      {children}
                      {modal}
                      {readRuntimeEnv("VERCEL", process.env.VERCEL) === "1" ? <SpeedInsights /> : null}
                    </ErrorBoundary>
                  </AppShell>
                </BootGate>
              </MaintenanceGate>
            </div>
            <Toaster />
            <DownloadManager />
          </OfflineProvider>
        </Providers>
      </body>
    </html>
  );
}
