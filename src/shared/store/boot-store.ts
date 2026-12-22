import { createContext } from "react";
import { create } from "zustand";

// Portals and window shortcuts sit outside the DOM subtree covered by inert.
export const AppInertContext = createContext(false);

interface BootState {
  homeSettled: boolean;
  markHomeSettled: () => void;
}

export const useBootStore = create<BootState>((set) => ({
  homeSettled: false,
  markHomeSettled: () => set(state => state.homeSettled ? state : { homeSettled: true }),
}));

export function isQuerySettled(q: {
  status: "pending" | "error" | "success";
  fetchStatus: "fetching" | "paused" | "idle";
}): boolean {
  return q.status !== "pending" || q.fetchStatus !== "fetching";
}
