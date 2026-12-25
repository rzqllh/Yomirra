import { useEffect, useRef } from "react";
import { useStatsStore } from "@/shared/store/stats-store";
import { isIncognito, useIncognitoStore } from "@/shared/store/incognito-store";

export function useReadingTimer() {
  const addReadingTime = useStatsStore(state => state.addReadingTime);
  const startTimeRef = useRef<number>(0);
  const isActiveRef = useRef<boolean>(true);

  useEffect(() => {
    const resetTimer = () => {
      startTimeRef.current = Date.now();
      isActiveRef.current = !isIncognito() && document.visibilityState !== "hidden";
    };
    resetTimer();
    const unsubscribe = useIncognitoStore.subscribe(resetTimer);

    const flushTime = () => {
      if (isActiveRef.current) {
        const now = Date.now();
        const elapsed = now - startTimeRef.current;
        if (elapsed > 0) {
          addReadingTime(elapsed);
        }
        startTimeRef.current = now;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushTime();
        isActiveRef.current = false;
      } else {
        resetTimer();
      }
    };

    const handleBeforeUnload = () => {
      flushTime();
    };

    // Periodically save to avoid losing data on crash (every 10s)
    const intervalId = setInterval(flushTime, 10000);

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      unsubscribe();
      flushTime();
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [addReadingTime]);
}
