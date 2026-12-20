import type { LibraryItem } from "@/shared/store/library-store";
import type { ReadingStatus } from "@/shared/types/collection";
import { libraryMembershipKeys } from "../library-identity";

export const cleanupPeriods = [30, 60, 90, 180];
export function cleanupPeriod(value: unknown) {
  return typeof value === "number" && cleanupPeriods.includes(value) ? value : 60;
}

type Statuses = Readonly<Record<string, ReadingStatus>>;
type Activity = { latestReadAt: number; preferenceAliases?: string[] };

export function isOnHold(keys: readonly string[], statuses: Statuses) {
  return keys.map((key) => statuses[key]).find(Boolean) === "on-hold";
}

// One visible work may retain several provider cursors and older saved IDs.
export function staleReading(
  groups: readonly { members: readonly LibraryItem[] }[], history: readonly Activity[],
  statuses: Statuses, days: number, now: number,
) {
  const cutoff = now - cleanupPeriod(days) * 86_400_000;
  const recent = new Map<string, number>();
  const saved = new Set<string>();
  for (const entry of history) {
    for (const key of entry.preferenceAliases ?? []) {
      recent.set(key, Math.max(recent.get(key) ?? 0, entry.latestReadAt));
    }
  }
  const stale: string[][] = [];
  function check(keys: string[], lastRead: number) {
    if (!Number.isFinite(lastRead) || lastRead <= 0 || lastRead >= cutoff) return;
    const explicit = [...new Set(keys)].filter((key) => statuses[key]);
    if (explicit.length && explicit.every((key) => statuses[key] === "reading")) stale.push(explicit);
  }
  for (const group of groups) {
    const keys = group.members.flatMap(libraryMembershipKeys);
    let lastRead = 0;
    for (const key of keys) {
      saved.add(key);
      lastRead = Math.max(lastRead, recent.get(key) ?? 0);
    }
    for (const member of group.members) {
      for (const cursor of [member, ...Object.values(member.progressBySource ?? {})]) {
        if (cursor.lastReadAt) lastRead = Math.max(lastRead, Date.parse(cursor.lastReadAt));
      }
    }
    check(keys, lastRead);
  }
  for (const entry of history) {
    const keys = entry.preferenceAliases ?? [];
    if (!keys.some((key) => saved.has(key))) check(keys, entry.latestReadAt);
  }
  return stale;
}
