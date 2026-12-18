"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { WifiSlash, HardDrives } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";

interface OfflineContextType {
  isOffline: boolean;
}

const OfflineContext = createContext<OfflineContextType>({ isOffline: false });

export const useOffline = () => useContext(OfflineContext);

// A document link lets the worker serve cached HTML without an online RSC request.
const downloadsHref = "/downloads";

const OFFLINE_ALLOWED_PATHS = [
  "/",
  "/library",
  "/bookmark",
  "/history",
  "/downloads",
  "/settings",
  "/updates",
];

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const [isOffline, setIsOffline] = useState(false);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    // Initial check on mount
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsOffline(!navigator.onLine);

    let registeringWorker = false;
    const registerWorker = () => {
      if (process.env.NODE_ENV !== "production" || registeringWorker || !("serviceWorker" in navigator)) return;
      registeringWorker = true;
      void navigator.serviceWorker.register("/sw.js").catch((error) => {
        console.warn("Service worker registration failed", error);
      }).finally(() => {
        registeringWorker = false;
      });
    };

    if (navigator.onLine) registerWorker();

    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => {
      setIsOffline(false);
      registerWorker();
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  // Note: covers SPA navigation only.
  const isReaderPath = pathname.includes("/read/");
  const isMangaDetail = pathname.startsWith("/manga/");
  const isAllowedOffline = OFFLINE_ALLOWED_PATHS.includes(pathname) || isReaderPath || isMangaDetail;
  const showFallback = isOffline && !isAllowedOffline;

  return (
    <OfflineContext.Provider value={{ isOffline }}>
      {isOffline && isAllowedOffline && (
        <div
          data-testid="offline-banner"
          className="fixed top-0 left-0 right-0 z-[var(--z-drawer)] bg-surface-raised/95 text-text-primary border-b border-border-default pt-[calc(var(--safe-top,0px)+4px)] pb-1.5 px-3 text-xs font-semibold text-center flex items-center justify-center gap-2 backdrop-blur-md shadow-xs pointer-events-none"
        >
          <WifiSlash size={14} weight="regular" />
          <span>Offline · Data di perangkat</span>
          {pathname !== "/downloads" && !isReaderPath && (
            <a href={downloadsHref} className="pointer-events-auto inline-flex min-h-11 items-center px-2 underline">
              Buka Unduhan
            </a>
          )}
        </div>
      )}
      {showFallback ? (
        <div className="fixed inset-0 z-[var(--z-modal)] bg-surface-base flex flex-col items-center justify-center p-6 text-center animate-in fade-in duration-300">
          <div className="w-20 h-20 bg-surface-muted rounded-xl flex items-center justify-center text-text-muted mb-6">
            <WifiSlash size={40} weight="duotone" />
          </div>
          <h1 className="text-2xl font-bold mb-2">Kamu sedang offline</h1>
          <p className="text-text-muted mb-8 max-w-sm">
            Halaman ini memerlukan koneksi internet. Kamu masih bisa membuka data lokal dan chapter yang sudah diunduh.
          </p>
          <div className="flex flex-wrap gap-3 justify-center">
            <Button
              asChild
              size="lg"
              className="rounded-xl gap-2 font-bold px-6"
            >
              <a href={downloadsHref}>
                <HardDrives size={20} weight="fill" />
                Buka Unduhan
              </a>
            </Button>
            <Button
              onClick={() => router.push("/")}
              variant="outline"
              size="lg"
              className="rounded-xl gap-2 font-semibold px-6"
            >
              Pustaka Saya
            </Button>
          </div>
        </div>
      ) : (
        children
      )}
    </OfflineContext.Provider>
  );
}
