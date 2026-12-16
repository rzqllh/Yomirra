"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider, useTheme } from "next-themes";
import { useState, useEffect, useLayoutEffect } from "react";
import { surfaces } from "@/shared/config/appearance";

import { MotionProvider } from "@/components/motion/motion-provider";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useRouter } from "next/navigation";

const themeClasses = { light: "light", dark: "dark", oled: "dark" };

function ThemeColorSync() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const accent = useSettingsStore((state) => state.accentPalette);
  const motionMode = useSettingsStore((state) => state.motionMode);

  useLayoutEffect(() => {
    if (!theme || !resolvedTheme) return;
    if (!Object.hasOwn(surfaces, theme)) {
      setTheme("system");
      return;
    }
    const root = document.documentElement;
    // Swap ink and fill in the same frame, even on controls with color transitions.
    root.dataset.changingInk = "";
    // next-themes updates classes in a passive effect. Resolve the canvas before paint.
    root.classList.toggle("light", resolvedTheme === "light");
    root.classList.toggle("dark", resolvedTheme !== "light");
    root.dataset.surface = theme;
    root.dataset.accent = useSettingsStore.getState().accentPalette;
    const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
    const syncMotion = () => {
      root.dataset.motion = motionMode === "calm" || Boolean(media?.matches) ? "calm" : "active";
    };
    syncMotion();
    media?.addEventListener?.("change", syncMotion);
    const color = getComputedStyle(root).getPropertyValue("--surface-base").trim();
    if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
    const frame = requestAnimationFrame(() => { delete root.dataset.changingInk });
    return () => {
      cancelAnimationFrame(frame);
      media?.removeEventListener?.("change", syncMotion);
      delete root.dataset.changingInk;
    };
  }, [theme, resolvedTheme, setTheme, accent, motionMode]);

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
      if (state.hideNsfw !== previous.hideNsfw || state.showNonExplicit !== previous.showNonExplicit) refreshAccessScope();
    });
    return () => {
      unsubscribe();
    };
  }, [queryClient, router]);

  return (
    <ThemeProvider attribute="class" themes={Object.keys(themeClasses)} value={themeClasses} defaultTheme="system" enableSystem>
      <ThemeColorSync />
      <QueryClientProvider client={queryClient}>
        <MotionProvider>
          {children}
        </MotionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
