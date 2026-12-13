export const loadFirestore = () => import("firebase/firestore");

export function isConfirmedServerSnapshot(snapshot: { metadata: { fromCache: boolean; hasPendingWrites: boolean } }): boolean {
  return snapshot.metadata?.fromCache === false && snapshot.metadata?.hasPendingWrites === false;
}

export function requireConfirmedServerSnapshot(snapshot: Parameters<typeof isConfirmedServerSnapshot>[0]): void {
  if (!isConfirmedServerSnapshot(snapshot)) throw new Error("Firestore snapshot is cached or has unconfirmed writes.");
}

export async function requireNoPendingFirestoreWrites(db: import("firebase/firestore").Firestore): Promise<void> {
  const { waitForPendingWrites } = await loadFirestore();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Firestore still has unconfirmed local writes.")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
