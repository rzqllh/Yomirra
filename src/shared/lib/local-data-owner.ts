export const LOCAL_DATA_OWNER_KEY = "yomirra-local-data-owner-uid";
export const LOCAL_DATA_OWNER_EPOCH_KEY = "yomirra-local-data-owner-epoch";
export const READING_SCOPE_TRANSITION_KEY = "yomirra-reading-scope-transition";
export const READING_LOCAL_ONLY_PREFIX = "yomirra-reading-local-only:";
const automaticUploadKey = (uid: string) => `${READING_LOCAL_ONLY_PREFIX}${encodeURIComponent(uid)}`;
let boundOwner: string | null | undefined;
let boundEpoch: string | null | undefined;
let ownerInvalidated = false;
let readingOwnerRevision = 0;
let localTransition: string | undefined;

type ReadingTransition = {
  previousOwner: string | null;
  nextOwner: string | null;
  token: string;
  startedAt: number;
  phase: "preparing" | "applying";
};

export async function withReadingScopeLock<T>(task: (exclusive: boolean) => T | Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? await locks.request(READING_SCOPE_TRANSITION_KEY, () => task(true)) : await task(false);
}

export function rotateLocalDataOwnerEpoch(
  storage: Pick<Storage, "setItem"> | undefined =
    typeof localStorage === "undefined" ? undefined : localStorage
): string | null {
  if (!storage) return null;
  const epoch = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}:${Math.random()}`;
  storage.setItem(LOCAL_DATA_OWNER_EPOCH_KEY, epoch);
  return epoch;
}

export function readBoundLocalOwner(): string | null {
  const transition = localStorage.getItem(READING_SCOPE_TRANSITION_KEY);
  if (transition !== (localTransition ?? null)) throw new Error("Reading data switch is incomplete or active in another tab.");
  const owner = localStorage.getItem(LOCAL_DATA_OWNER_KEY);
  const epoch = localStorage.getItem(LOCAL_DATA_OWNER_EPOCH_KEY);
  if (
    ownerInvalidated ||
    (boundOwner !== undefined && boundOwner !== owner) ||
    (boundEpoch !== undefined && boundEpoch !== epoch)
  ) {
    throw new Error("Reading data changed tabs; reload before changing accounts.");
  }
  return owner;
}

export function bindLocalReadingOwner(uid: string | null | undefined): void {
  const currentEpoch = uid === undefined || typeof localStorage === "undefined"
    ? undefined
    : localStorage.getItem(LOCAL_DATA_OWNER_EPOCH_KEY);
  if (boundOwner !== uid || (boundEpoch !== undefined && boundEpoch !== currentEpoch)) {
    readingOwnerRevision++;
  }
  boundOwner = uid;
  boundEpoch = currentEpoch;
  ownerInvalidated = false;
}

export function invalidateLocalReadingOwner(): void {
  readingOwnerRevision++;
  ownerInvalidated = true;
}

export function isLocalReadingOwnerInvalidated(): boolean {
  return ownerInvalidated;
}

export function getReadingOwnerRevision(): number {
  return readingOwnerRevision;
}

function writeReadingTransition(transition: ReadingTransition): void {
  const raw = JSON.stringify(transition);
  localStorage.setItem(READING_SCOPE_TRANSITION_KEY, raw);
  if (localStorage.getItem(READING_SCOPE_TRANSITION_KEY) !== raw) throw new Error("Could not verify reading scope transition.");
  localTransition = raw;
}

export function beginReadingScopeTransition(nextOwner: string | null): void {
  const previousOwner = readBoundLocalOwner();
  writeReadingTransition({ previousOwner, nextOwner, token: String(Math.random()), startedAt: Date.now(), phase: "preparing" });
}

export function markReadingScopeApplying(): void {
  readBoundLocalOwner();
  if (!localTransition) throw new Error("Reading scope transition is missing.");
  writeReadingTransition({ ...JSON.parse(localTransition) as ReadingTransition, phase: "applying" });
}

export function claimInterruptedReadingScope(exclusive: boolean): ReadingTransition | undefined {
  const raw = localStorage.getItem(READING_SCOPE_TRANSITION_KEY);
  if (raw === null) return;
  const transition = JSON.parse(raw) as Partial<ReadingTransition> | null;
  if (!transition ||
    !(transition.previousOwner === null || typeof transition.previousOwner === "string") ||
    !(transition.nextOwner === null || typeof transition.nextOwner === "string") ||
    typeof transition.token !== "string" || typeof transition.startedAt !== "number" ||
    (transition.phase !== "preparing" && transition.phase !== "applying")) {
    throw new Error("Reading scope transition record is invalid.");
  }
  // A live scope switch is synchronous. Older browsers may need a short grace
  // period before an interrupted switch can be recovered on reload.
  if (!exclusive && Date.now() - transition.startedAt < 2000) {
    throw new Error("Reading scope may still be changing in another tab.");
  }
  if (localStorage.getItem(READING_SCOPE_TRANSITION_KEY) !== raw) throw new Error("Reading scope changed during recovery.");
  localTransition = raw;
  return transition as ReadingTransition;
}

export function finishReadingScopeTransition(): void {
  if (!localTransition || localStorage.getItem(READING_SCOPE_TRANSITION_KEY) !== localTransition) {
    throw new Error("Reading scope transition changed in another tab.");
  }
  localStorage.removeItem(READING_SCOPE_TRANSITION_KEY);
  if (localStorage.getItem(READING_SCOPE_TRANSITION_KEY) !== null) throw new Error("Could not complete reading scope transition.");
  localTransition = undefined;
}

export function releaseLocalReadingTransition(): void {
  localTransition = undefined;
}

export function assertBoundLocalOwner(uid: string): void {
  if (typeof window !== "undefined" && readBoundLocalOwner() !== uid) {
    throw new Error("Local reading owner changed before mutation.");
  }
}

export function preventAutomaticReadingUpload(uid: string): void {
  const key = automaticUploadKey(uid);
  localStorage.setItem(key, "true");
  if (localStorage.getItem(key) !== "true") throw new Error("Could not protect recovered reading data from automatic upload.");
}

export function automaticReadingUploadAllowed(uid: string): boolean {
  try {
    return localStorage.getItem(automaticUploadKey(uid)) === null;
  } catch {
    return false;
  }
}

export function shouldResetLocalDataForAccount(
  currentOwnerUid: string | null,
  nextAuthenticatedUid: string
): boolean {
  return currentOwnerUid !== null && currentOwnerUid !== nextAuthenticatedUid;
}

export function getLocalDataOwnerUid(
  storage?: Pick<Storage, "getItem">
): string | null {
  try {
    return storage ? storage.getItem(LOCAL_DATA_OWNER_KEY) : readBoundLocalOwner();
  } catch {
    return null;
  }
}

export function setLocalDataOwnerUid(
  uid: string,
  storage: Pick<Storage, "setItem"> | undefined =
    typeof localStorage === "undefined" ? undefined : localStorage
): void {
  if (!storage) return;
  try {
    storage.setItem(LOCAL_DATA_OWNER_KEY, uid);
    if (storage === globalThis.localStorage) {
      rotateLocalDataOwnerEpoch(storage);
      bindLocalReadingOwner(uid);
    }
  } catch {
    // Storage availability must not block authentication.
  }
}

export function clearLocalDataOwnerUid(
  storage: Pick<Storage, "removeItem" | "setItem"> | undefined =
    typeof localStorage === "undefined" ? undefined : localStorage
): void {
  if (!storage) return;
  try {
    storage.removeItem(LOCAL_DATA_OWNER_KEY);
    if (storage === globalThis.localStorage) {
      rotateLocalDataOwnerEpoch(storage);
      bindLocalReadingOwner(null);
    }
  } catch {
    // Best effort during device cleanup.
  }
}
