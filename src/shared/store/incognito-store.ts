import { create } from "zustand";

const key = "yomirra-incognito";

function readPreference() {
  if (typeof window === "undefined") return false;
  try { return window.localStorage.getItem(key) === "1"; }
  catch { return false; }
}

// Read synchronously so a direct reader navigation cannot save a visit before hydration.
export const useIncognitoStore = create(() => ({ incognitoActive: readPreference() }));

export function isIncognito() {
  return useIncognitoStore.getState().incognitoActive;
}

export function setIncognito(incognitoActive: boolean) {
  useIncognitoStore.setState({ incognitoActive });
  if (typeof window === "undefined") return;
  try {
    if (incognitoActive) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // Keep the in-memory guard active even if durable storage is unavailable.
    return false;
  }
  return true;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) {
      useIncognitoStore.setState({ incognitoActive: readPreference() });
    }
  });
}
