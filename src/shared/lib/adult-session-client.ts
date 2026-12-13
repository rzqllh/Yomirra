import type { User } from "firebase/auth";
import { useSettingsStore } from "@/shared/store/settings-store";

const ADULT_SESSION_HINT_KEY = "yomirra:adult-session-active";

export function hasAdultSessionHint(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ADULT_SESSION_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function setAdultSessionHint(active: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (active) {
      window.localStorage.setItem(ADULT_SESSION_HINT_KEY, "1");
    } else {
      window.localStorage.removeItem(ADULT_SESSION_HINT_KEY);
    }
  } catch {
    // Ignore restricted storage environments
  }
}

export const ADULT_ACCESS_SCOPE_CHANGED = "yomirra:adult-access-scope-changed";

let accountUid: string | null | undefined;
let generation = 0;
let queue: Promise<unknown> = Promise.resolve();
let pending = 0;

function enqueue<T>(action: () => Promise<T>): Promise<T> {
  pending++;
  const result = queue.then(action).finally(() => { pending--; });
  queue = result.catch(() => undefined);
  return result;
}

export function hasPendingAdultSession(): boolean {
  return pending > 0;
}

/** Account transitions invalidate in-flight opt-ins before any asynchronous work. */
export function setAdultSessionAccount(uid: string | null): void {
  if (accountUid === uid) return;
  generation++;
  accountUid = uid;
}

/** Hide immediately; serialize cookie deletion behind any outstanding creation. */
export function closeAdultSession(sendRequest = true): Promise<void> {
  generation++;
  useSettingsStore.getState().setHideNsfw(true);
  setAdultSessionHint(false);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ADULT_ACCESS_SCOPE_CHANGED));
  }
  if (!sendRequest && !hasPendingAdultSession()) return Promise.resolve();
  return enqueue(async () => {
    try {
      await fetch("/api/auth/adult-session", { method: "DELETE" });
    } catch {
      // The safe preference remains enforced; never reopen on failure.
    }
  });
}

/** The saved preference is intent only; the server must issue a fresh session. */
export async function openAdultSession(user: Pick<User, "uid" | "getIdToken">): Promise<boolean> {
  if (accountUid !== user.uid) return false;
  const requestGeneration = ++generation;
  const isCurrent = () => requestGeneration === generation && accountUid === user.uid;
  return enqueue(async () => {
    if (!isCurrent()) return false;
    try {
      const token = await user.getIdToken(true);
      if (!isCurrent()) return false;
      const response = await fetch("/api/auth/adult-session", {
        method: "POST", headers: { Authorization: `Bearer ${token}` },
      });
      if (!isCurrent()) return false;
      if (!response.ok) throw new Error("Age session rejected");
      setAdultSessionHint(true);
      useSettingsStore.getState().setAdultOptInUid(user.uid);
      useSettingsStore.getState().setHideNsfw(false);
      return true;
    } catch {
      if (isCurrent()) {
        useSettingsStore.getState().setHideNsfw(true);
        setAdultSessionHint(false);
      }
      return false;
    }
  });
}
