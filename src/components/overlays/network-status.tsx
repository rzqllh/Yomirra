"use client";

import * as React from "react";
import { WifiHigh, WifiSlash } from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

export function NetworkStatus() {
  const [isOnline, setIsOnline] = React.useState(true);
  const [showIndicator, setShowIndicator] = React.useState(false);
  const hideTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const reducedMotion = useReducedMotion();

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const clearHideTimer = () => {
      if (hideTimerRef.current !== null) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };

    const initTimer = setTimeout(() => {
      setIsOnline(navigator.onLine);
    }, 0);

    const handleOnline = () => {
      clearHideTimer();
      setIsOnline(true);
      setShowIndicator(true);
      hideTimerRef.current = setTimeout(() => {
        setShowIndicator(false);
        hideTimerRef.current = null;
      }, 3000);
    };

    const handleOffline = () => {
      clearHideTimer();
      setIsOnline(false);
      setShowIndicator(true);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    if (!navigator.onLine) {
      handleOffline();
    }

    return () => {
      clearTimeout(initTimer);
      clearHideTimer();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return (
    <AnimatePresence>
      {showIndicator && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={reducedMotion ? false : { opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -20 }}
          transition={reducedMotion ? { duration: 0 } : undefined}
          className="fixed left-0 right-0 top-(--safe-top) z-(--z-banner) flex justify-center mt-2 pointer-events-none"
        >
          <div
            className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-medium shadow-md backdrop-blur-md ${isOnline ? "bg-semantic-success/20 text-semantic-success border border-semantic-success/30" : "bg-surface-overlay/95 text-status-warning-fg border border-status-warning-fg/30 shadow-md"}`}
          >
            {isOnline ? (
              <>
                <WifiHigh size={14} weight="regular" aria-hidden="true" />
                <span>Koneksi kembali tersedia</span>
              </>
            ) : (
              <>
                <WifiSlash size={14} weight="regular" aria-hidden="true" />
                <span>Tidak ada koneksi internet</span>
              </>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
