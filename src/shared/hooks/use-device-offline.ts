"use client";
import { useEffect, useState } from "react";
export function useDeviceOffline() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const check = () => setOffline(navigator.onLine === false);
    check();
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => { window.removeEventListener("online", check); window.removeEventListener("offline", check); };
  }, []);
  return offline;
}
