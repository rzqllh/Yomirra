import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isIncognito } from "./incognito-store";

interface StatsState {
  totalReadingTimeMs: number;
  addReadingTime: (ms: number) => void;
  clearStats: () => void;
}

export const useStatsStore = create<StatsState>()(
  persist(
    (set) => ({
      totalReadingTimeMs: 0,
      addReadingTime: (ms) => {
        if (!isIncognito()) set((state) => ({ totalReadingTimeMs: state.totalReadingTimeMs + ms }));
      },
      clearStats: () => set({ totalReadingTimeMs: 0 }),
    }),
    {
      name: "yomirra-stats",
    }
  )
);
