"use client";

import { MotionConfig } from "motion/react";
import { transitions } from "@/shared/lib/motion/tokens";

import { useSettingsStore } from "@/shared/store/settings-store";

export function MotionProvider({ children }: { children: React.ReactNode }) {
  const motionMode = useSettingsStore((state) => state.motionMode);
  return (
    <MotionConfig
      reducedMotion={motionMode === "calm" ? "always" : "user"}
      transition={transitions.layout}
    >
      {children}
    </MotionConfig>
  );
}
