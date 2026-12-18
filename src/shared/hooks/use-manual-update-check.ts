import { useEffect, useState } from "react";
import { getReadingOwnerRevision } from "@/shared/lib/local-data-owner";
import { useUpdateChecker } from "./use-update-checker";

// Settings and the weekly schedule both respect the server's retry window.
export function useManualUpdateCheck() {
  const { isScanning, triggerScan, lastScanResult } = useUpdateChecker();
  const pending = lastScanResult?.deferred;
  const deferred = pending?.ownerRevision === getReadingOwnerRevision() ? pending : undefined;
  const [readyAt, setReadyAt] = useState(0);
  const retryAt = deferred?.retryAt;
  const waiting = Boolean(retryAt && readyAt < retryAt);

  useEffect(() => {
    if (!retryAt) return;
    const timer = setTimeout(() => setReadyAt(retryAt), Math.max(0, retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [retryAt]);

  const refresh = () => {
    if (waiting || isScanning) return;
    if (!deferred) return triggerScan({ forceRefresh: true });
    if (deferred.ownerRevision === getReadingOwnerRevision()) {
      return triggerScan({ forceRefresh: true, onlyKeys: deferred.keys });
    }
  };

  return { isScanning, triggerScan, refresh, deferred, waiting };
}
