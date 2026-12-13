"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider, useTheme } from "next-themes";
import { useState, useEffect } from "react";

import { MotionProvider } from "@/components/motion/motion-provider";
import { useSettingsStore } from "@/shared/store/settings-store";
import { ADULT_ACCESS_SCOPE_CHANGED, listenForAdultSessionInvalidation } from "@/shared/lib/adult-session-client";
import { useRouter } from "next/navigation";

function ThemeColorSync() {
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (!resolvedTheme) return;
    const color = resolvedTheme === "dark" ? "#090a0f" : "#eef0f5";

    let defaultMeta = document.querySelector("meta[name=\"theme-color\"]:not([media])");
    if (!defaultMeta) {
      defaultMeta = document.createElement("meta");
      defaultMeta.setAttribute("name", "theme-color");
      document.head.appendChild(defaultMeta);
    }
    defaultMeta.setAttribute("content", color);

    const lightMeta = document.querySelector("meta[name=\"theme-color\"][media*=\"light\"]");
    const darkMeta = document.querySelector("meta[name=\"theme-color\"][media*=\"dark\"]");
    lightMeta?.setAttribute("content", color);
    darkMeta?.setAttribute("content", color);
  }, [resolvedTheme]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 1000 * 60 * 15,
            gcTime: 1000 * 60 * 60,
            refetchOnWindowFocus: false,
            refetchOnMount: false,
            refetchOnReconnect: false,
            retry: 1,
          },
        },
      })
  );

  const router = useRouter();
  useEffect(() => {
    const refreshAccessScope = () => {
      // Query reset cancels old requests and refetches mounted observers.
      // Durable reading records and explicit downloads are not query data.
      queryClient.removeQueries({ type: "inactive" });
      void queryClient.resetQueries();
      router.refresh();
    };
    const unsubscribe = useSettingsStore.subscribe((state, previous) => {
      if (!state.hideNsfw && previous.hideNsfw) refreshAccessScope();
      // Opt-out also works when callers use the existing preference setter.
      if (state.hideNsfw && !previous.hideNsfw) refreshAccessScope();
    });
    const stopListening = listenForAdultSessionInvalidation();
    window.addEventListener(ADULT_ACCESS_SCOPE_CHANGED, refreshAccessScope);
    return () => {
      stopListening();
      unsubscribe();
      window.removeEventListener(ADULT_ACCESS_SCOPE_CHANGED, refreshAccessScope);
    };
  }, [queryClient, router]);

  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <ThemeColorSync />
      <QueryClientProvider client={queryClient}>
        <MotionProvider>
          {children}
        </MotionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
