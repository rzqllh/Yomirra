"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { WifiSlash, HardDrives } from "@phosphor-icons/react";
import { motion, useDragControls } from "motion/react";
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
  const [compact, setCompact] = useState(false);
  const dragControls = useDragControls();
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

    const handleOffline = () => { setIsOffline(true); setCompact(false); };
    const handleOnline = () => {
      setIsOffline(false);
      setCompact(false);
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
        <div className="fixed left-0 right-0 top-(--safe-top) z-(--z-banner) flex justify-center mt-2 pointer-events-none">
          <motion.div
            data-testid="offline-banner"
            className="network-status-card pointer-events-auto"
            data-status="warning"
            drag="y"
            dragListener={false}
            dragControls={dragControls}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.5, bottom: 0 }}
            onDragEnd={(_, info) => {
              if (info.offset.y < -35 || info.velocity.y < -400) setCompact(true);
            }}
          >
            <span className="flex min-w-0 items-center gap-2 touch-none" onPointerDown={event => dragControls.start(event)}>
              <WifiSlash size={14} weight="regular" aria-hidden="true" className="shrink-0" />
              <span role="status" aria-live="polite">{compact ? "Offline" : "Tidak ada koneksi internet"}</span>
            </span>
            {pathname !== "/downloads" && !isReaderPath && (
              <a href={downloadsHref} className="inline-flex min-h-11 shrink-0 items-center px-2 underline">
                Buka Unduhan
              </a>
            )}
          </motion.div>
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
