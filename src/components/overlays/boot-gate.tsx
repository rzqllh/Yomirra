"use client";

import * as React from "react";
import { AnimatePresence } from "motion/react";
import { usePathname } from "next/navigation";
import { BootSplash } from "./boot-splash";
import { AppInertContext, useBootStore } from "@/shared/store/boot-store";
import { OnboardingOverlay } from "./onboarding-overlay";
import { useOnboardingStore } from "@/shared/store/onboarding-store";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/shared/hooks/use-auth";
import { LOCAL_DATA_OWNER_KEY, READING_SCOPE_TRANSITION_KEY } from "@/shared/lib/local-data-owner";

// Bounds AnimatePresence exit settlement so a stalled transition never strands an overlay in the DOM.
const OVERLAY_EXIT_SETTLE_MS = 600;

function subscribeToStoredReadingOwner(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readingOwnerStatus() {
  try {
    return localStorage.getItem(LOCAL_DATA_OWNER_KEY) !== null || localStorage.getItem(READING_SCOPE_TRANSITION_KEY) !== null
      ? "stored" : "guest";
  } catch {
    return "unreadable";
  }
}

export function shouldOpenOnboardingOnBoot(
  pathname: string | null | undefined,
  hasCompletedOnboarding: boolean,
): boolean {
  return !hasCompletedOnboarding && pathname === "/";
}

export function BootGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isAdmin = pathname?.startsWith("/admin");
  const { loading, readingScopeInvalidated } = useAuth();
  const owner = React.useSyncExternalStore(subscribeToStoredReadingOwner, readingOwnerStatus, () => "guest");
  const waitingForReadingOwner = loading && owner !== "guest";
  const [initialPath] = React.useState(pathname);
  const homeSettled = useBootStore(state => state.homeSettled);
  const hydrated = useOnboardingStore(state => state._hasHydrated);
  const completed = useOnboardingStore(state => state.hasCompletedOnboarding);
  const hasMigrated = React.useRef(false);

  // start in boot phase
  const [phase, setPhase] = React.useState<"boot" | "onboarding" | "app">("boot");
  const storageBlocked = phase === "boot" && owner === "unreadable";
  const ownerBlocked = waitingForReadingOwner || storageBlocked;
  const appHydrated = !ownerBlocked && hydrated && (completed || !loading);
  const [onboardingExitSettled, setOnboardingExitSettled] = React.useState(true);
  const [onboardingResetKey, setOnboardingResetKey] = React.useState(0);

  const handleSplashComplete = React.useCallback(() => {
    if (shouldOpenOnboardingOnBoot(pathname, useOnboardingStore.getState().hasCompletedOnboarding)) {
      setPhase("onboarding");
    } else {
      setPhase("app");
    }
  }, [pathname]);

  const handleOnboardingComplete = React.useCallback(() => {
    setOnboardingExitSettled(false);
    setPhase("app");
  }, []);

  React.useEffect(() => {
    if (isAdmin || phase !== "app" || waitingForReadingOwner || readingScopeInvalidated || hasMigrated.current) return;
    hasMigrated.current = true;
    void import("@/shared/lib/canonical-migration").then((module) => module.runCanonicalMigration());
  }, [isAdmin, phase, readingScopeInvalidated, waitingForReadingOwner]);

  const handleOnboardingExitComplete = React.useCallback(() => {
    setOnboardingExitSettled(true);
  }, []);

  React.useEffect(() => {
    if (isAdmin || phase !== "app" || onboardingExitSettled) return;
    const timeout = window.setTimeout(() => {
      setOnboardingExitSettled(true);
      setOnboardingResetKey((key) => key + 1);
    }, OVERLAY_EXIT_SETTLE_MS);
    return () => window.clearTimeout(timeout);
  }, [isAdmin, phase, onboardingExitSettled]);

  if (isAdmin) {
    return <>{children}</>;
  }

  // Auth also invalidates its local scope if it cannot read storage on startup.
  if (readingScopeInvalidated && !storageBlocked) {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="reading-scope-invalidated-title"
        aria-describedby="reading-scope-invalidated-desc"
        className="fixed inset-0 z-50 flex items-center justify-center bg-background p-4"
      >
        <div className="w-full max-w-md space-y-4 rounded-xl border border-border-default bg-surface-raised p-6 shadow-2xl">
          <h2 id="reading-scope-invalidated-title" className="text-lg font-bold text-text-primary">
            Akun berubah di tab lain
          </h2>
          <p id="reading-scope-invalidated-desc" className="text-sm leading-relaxed text-text-secondary">
            Sesi baca di tab ini dijeda agar perubahan akun dan data bacaan tidak bercampur atau hilang. Muat ulang halaman untuk melanjutkan.
          </p>
          <Button type="button" variant="primary" onClick={() => window.location.reload()}>
            Muat ulang halaman
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      {phase === "boot" && (
        <BootSplash
          appHydrated={appHydrated}
          dataReady={initialPath !== "/" || homeSettled}
          onGone={handleSplashComplete}
        />
      )}

      <AnimatePresence
        key={`onboarding-${onboardingResetKey}`}
        onExitComplete={handleOnboardingExitComplete}
      >
        {phase === "onboarding" && (
          <OnboardingOverlay key="onboarding" onComplete={handleOnboardingComplete} />
        )}
      </AnimatePresence>

      <div
        className={phase === "app" ? undefined : "pointer-events-none"}
        aria-hidden={phase !== "app"}
        inert={phase !== "app" ? true : undefined}
      >
        {ownerBlocked ? (
          phase === "app" && <div role="status" className="grid min-h-dvh place-items-center bg-surface-base text-sm text-text-secondary">
            <div className="flex items-center gap-3"><span className="size-5 rounded-full border-2 border-border-default border-t-accent motion-safe:animate-spin" />Menyiapkan aplikasi</div>
          </div>
        ) : <AppInertContext value={phase !== "app"}>{children}</AppInertContext>}
      </div>
    </>
  );
}
