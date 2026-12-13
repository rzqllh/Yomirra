import { beforeEach, describe, expect, it, vi } from "vitest";

describe("adult-session-client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("emits POST /api/auth/adult-session even before setAdultSessionAccount is called, but blocks after explicit logout (null)", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { verified: true } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { useSettingsStore } = await import("@/shared/store/settings-store");
    useSettingsStore.setState({ hideNsfw: true, adultOptInUid: null, showNonExplicit: false, nonExplicitOptInUid: null });
    const { openAdultSession, setAdultSessionAccount, hasAdultSessionHint } = await import("../adult-session-client");

    const opened = await openAdultSession({
      uid: "owner-1",
      getIdToken: async () => "owner-token",
    });

    expect(opened).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST",
      headers: { Authorization: "Bearer owner-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(useSettingsStore.getState().adultOptInUid).toBe("owner-1");
    expect(hasAdultSessionHint()).toBe(true);

    // Explicit logout sets accountUid to null, blocking stale calls
    setAdultSessionAccount(null);
    fetchSpy.mockClear();
    const blocked = await openAdultSession({
      uid: "owner-1",
      getIdToken: async () => "stale-token",
    });
    expect(blocked).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
