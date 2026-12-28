import { describe, expect, it } from "vitest";
import { resolveCanonicalResume } from "../canonical-resume";

const bindings = [{ sourceId: "shinigami", mangaId: "shini-id" }, { sourceId: "asurascans", mangaId: "asura-id" }];
const lastRead = [{ sourceId: "asurascans", mangaId: "asura-id", chapterId: "chapter-99", readAt: 100 }];

describe("canonical smart resume", () => {
  it("prioritizes a recent reread over the preferred source and higher chapter", () => {
    const previous = { ...bindings[0], chapterId: "150", readAt: 30 };
    const options = { bindings, preferredSourceId: "shinigami", lastRead: [previous, ...lastRead] };
    expect(resolveCanonicalResume(options)).toEqual({ action: "resume", source: bindings[1], chapterId: "chapter-99", reason: "last-read" });
    expect(resolveCanonicalResume({ ...options, disabledSourceIds: ["asurascans"] }).action).toBe("unavailable");
    expect(resolveCanonicalResume({ ...options, unavailableSourceIds: ["asurascans"] }).action).toBe("unavailable");
    expect(resolveCanonicalResume({ ...options, deviceOffline: true, cachedSourceRefs: bindings }).action).toBe("offline");
    expect(resolveCanonicalResume({ ...options, deviceOffline: true, cachedSourceRefs: lastRead }).action).toBe("resume");
    const tie = [{ ...previous, readAt: 100 }, ...lastRead];
    expect(resolveCanonicalResume({ bindings, lastRead: tie })).toEqual(resolveCanonicalResume({ bindings, lastRead: [...tie].reverse() }));
  });
  it("never silently switches away from unavailable preferred source", () => {
    expect(resolveCanonicalResume({ bindings, preferredSourceId: "shinigami", unavailableSourceIds: ["shinigami"] })).toEqual({
      action: "pick-source", reason: "preferred-unavailable",
    });
  });
  it("chooses last-read when there is no explicit preference", () => {
    expect(resolveCanonicalResume({ bindings, lastRead })).toEqual({
      action: "resume", source: bindings[1], chapterId: "chapter-99", reason: "last-read",
    });
  });
  it("does not treat device offline as a broken source or switch to cached alternative", () => {
    expect(resolveCanonicalResume({ bindings, preferredSourceId: "shinigami", deviceOffline: true, cachedSourceRefs: [bindings[1]] })).toEqual({
      action: "offline", reason: "no-cached-preferred",
    });
  });
  it("uses an explicitly cached preferred source offline even when remote health is stale", () => {
    expect(resolveCanonicalResume({
      bindings,
      preferredSourceId: "shinigami",
      unavailableSourceIds: ["shinigami"],
      deviceOffline: true,
      cachedSourceRefs: [bindings[0]],
    })).toEqual({ action: "resume", source: bindings[0], reason: "preferred", chapterId: undefined });
  });
  it("never bypasses a source disabled by the user simply because it is cached", () => {
    expect(resolveCanonicalResume({
      bindings,
      preferredSourceId: "shinigami",
      disabledSourceIds: ["shinigami"],
      deviceOffline: true,
      cachedSourceRefs: [bindings[0]],
    })).toEqual({ action: "pick-source", reason: "preferred-unavailable" });
  });
  it("resumes an offline cached preferred source", () => {
    expect(resolveCanonicalResume({ bindings, preferredSourceId: "shinigami", deviceOffline: true, cachedSourceRefs: [bindings[0]] })).toEqual({
      action: "resume", source: bindings[0], reason: "preferred", chapterId: undefined,
    });
  });
  it("does not translate chapter IDs between sources", () => {
    expect(resolveCanonicalResume({ bindings, preferredSourceId: "shinigami", lastRead })).toMatchObject({source: bindings[1], chapterId: "chapter-99"});
  });
  it("shows picker if multiple eligible bindings remain", () => {
    expect(resolveCanonicalResume({ bindings })).toEqual({ action: "pick-source", reason: "multiple-sources" });
  });
});
