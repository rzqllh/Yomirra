// @vitest-environment node
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from "firebase/auth";
import {
  collection, connectFirestoreEmulator, disableNetwork, doc, enableNetwork, getFirestore, onSnapshot, setDoc, terminate,
  writeBatch,
} from "firebase/firestore";
import { describe, expect, it, vi } from "vitest";
import { confirmedReadingChanges } from "../confirmed-reading-changes";

describe.skipIf(process.env.YOMIRRA_FIREBASE_EMULATOR_TEST !== "1")("confirmed reading changes on loopback Firestore", () => {
  it.each(["libraryV2", "history"])("applies %s removal after the SDK has already consumed its document change", async domain => {
    if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8080" ||
        process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099") {
      throw new Error("Refusing to run outside explicit loopback emulators.");
    }
    const id = randomUUID();
    const app = initializeApp({ projectId: "demo-yomirra-release", apiKey: "emulator-only-key", authDomain: "localhost" }, id);
    const auth = getAuth(app);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    const database = getFirestore(app);
    connectFirestoreEmulator(database, "127.0.0.1", 8080);
    let unsubscribe: (() => void) | undefined;
    try {
      const { user } = await createUserWithEmailAndPassword(auth, `confirmed-${id}@example.test`, "synthetic-password");
      const scope = collection(database, `users/${user.uid}/${domain}`);
      const removed = doc(scope, "previous");
      await setDoc(removed, { title: "Existing fixture" });
      const apply = confirmedReadingChanges();
      const local = new Map<string, string>();
      let sawUnconfirmedRemoval = false;
      let sawConfirmationWithoutRemoval = false;
      unsubscribe = onSnapshot(scope, { includeMetadataChanges: true }, snapshot => {
        const removals = snapshot.docChanges({ includeMetadataChanges: true }).some(change => change.type === "removed");
        if (snapshot.metadata.hasPendingWrites && removals) sawUnconfirmedRemoval = true;
        if (sawUnconfirmedRemoval && !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && !removals) {
          sawConfirmationWithoutRemoval = true;
        }
        apply(snapshot, (key, value, isRemoved) => {
          if (isRemoved) local.delete(key);
          else local.set(key, value.title);
        });
      });
      await vi.waitFor(() => expect(local.get(removed.id)).toBe("Existing fixture"));
      await disableNetwork(database);
      const batch = writeBatch(database);
      batch.delete(removed);
      batch.set(doc(scope, "remaining"), { title: "Keep query pending" });
      const committed = batch.commit();
      await vi.waitFor(() => expect(sawUnconfirmedRemoval).toBe(true));
      expect(local.get(removed.id)).toBe("Existing fixture");
      await enableNetwork(database);
      await committed;
      await vi.waitFor(() => expect(sawConfirmationWithoutRemoval).toBe(true));
      expect([...local.entries()]).toEqual([["remaining", "Keep query pending"]]);
    } finally {
      unsubscribe?.();
      await terminate(database);
      await deleteApp(app);
    }
  }, 15_000);
});
