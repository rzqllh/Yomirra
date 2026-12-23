"use client";

import * as React from "react";
import { WifiHigh } from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

export function NetworkStatus() {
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

    const handleOnline = () => {
      clearHideTimer();
      setShowIndicator(true);
      hideTimerRef.current = setTimeout(() => {
        setShowIndicator(false);
        hideTimerRef.current = null;
      }, 3000);
    };

    const handleOffline = () => {
      clearHideTimer();
      setShowIndicator(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    if (!navigator.onLine) {
      handleOffline();
    }

    return () => {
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
          <motion.div
            className="network-status-card pointer-events-auto touch-none"
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.5, bottom: 0 }}
            onDragEnd={(_, info) => {
              if (info.offset.y < -35 || info.velocity.y < -400) {
                setShowIndicator(false);
              }
            }}
            data-status="success"
          >
            <WifiHigh size={14} weight="regular" aria-hidden="true" />
            <span>Koneksi kembali tersedia</span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
