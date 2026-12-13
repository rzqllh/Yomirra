import type { DocumentData, QuerySnapshot } from "firebase/firestore";
import { isConfirmedServerSnapshot } from "./firestore-runtime";

export function confirmedReadingChanges() {
  let previous = new Map<string, { value: DocumentData; fingerprint: string }>();
  return (snapshot: QuerySnapshot, apply: (id: string, value: DocumentData, removed: boolean) => void) => {
    if (!isConfirmedServerSnapshot(snapshot)) return;
    const current = new Map<string, { value: DocumentData; fingerprint: string }>();
    snapshot.forEach(doc => {
      const value = doc.data();
      current.set(doc.id, { value, fingerprint: JSON.stringify(value) });
    });
    for (const [id, entry] of previous) {
      if (!current.has(id)) apply(id, entry.value, true);
    }
    for (const [id, entry] of current) {
      if (previous.get(id)?.fingerprint !== entry.fingerprint) apply(id, entry.value, false);
    }
    previous = current;
  };
}
