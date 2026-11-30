import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { idbStorage, resetIDBForTesting } from "../idb-storage";

function denyLocalStorage() {
  return vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Access is denied for this document.", "SecurityError");
  });
}

describe("idbStorage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe("when IndexedDB is not supported (fallback mode)", () => {
    it("falls back to localStorage seamlessly", async () => {
      await idbStorage.setItem("fallback-key", JSON.stringify({ mode: "fallback" }));
      expect(localStorage.getItem("fallback-key")).toBe(JSON.stringify({ mode: "fallback" }));

      const retrieved = await idbStorage.getItem("fallback-key");
      expect(retrieved).toBe(JSON.stringify({ mode: "fallback" }));

      await idbStorage.removeItem("fallback-key");
      expect(localStorage.getItem("fallback-key")).toBeNull();
      expect(await idbStorage.getItem("fallback-key")).toBeNull();
    });
  });

  it("degrades reads and deletes when localStorage access is denied", async () => {
    const denied = denyLocalStorage();
    try {
      await expect(idbStorage.getItem("denied-key")).resolves.toBeNull();
      await expect(idbStorage.removeItem("denied-key")).resolves.toBeUndefined();
    } finally {
      denied.mockRestore();
    }
  });

  it("rejects writes when localStorage access is denied instead of reporting success", async () => {
    const denied = denyLocalStorage();
    try {
      await expect(idbStorage.setItem("denied-key", "value")).rejects.toMatchObject({
        name: "SecurityError",
      });
    } finally {
      denied.mockRestore();
    }
  });

  it("falls back to localStorage when the IndexedDB database cannot be opened", async () => {
    localStorage.setItem("idb-broken", "legacy-value");
    const original = Object.getOwnPropertyDescriptor(window, "indexedDB");
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      value: { open: vi.fn(() => ({ onerror: null as null | (() => void) })) },
    });
    resetIDBForTesting();
    try {
      const pending = idbStorage.getItem("idb-broken");
      await vi.waitFor(() => {
        const request = (window.indexedDB.open as any).mock.results[0]?.value;
        expect(request?.onerror).toBeTypeOf("function");
        request.onerror();
      });
      await expect(pending).resolves.toBe("legacy-value");
      expect((window.indexedDB.open as any).mock.calls.length).toBe(1);
    } finally {
      if (original) Object.defineProperty(window, "indexedDB", original);
      else delete (window as any).indexedDB;
      resetIDBForTesting();
    }
  });

  it("rejects a write when local persistence is unavailable instead of silently reporting success", async () => {
    localStorage.setItem("existing", "safe-value");
    const failedSet = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    });
    try {
      await expect(idbStorage.setItem("new-progress", "chapter-42")).rejects.toMatchObject({
        name: "QuotaExceededError",
      });
      expect(localStorage.getItem("existing")).toBe("safe-value");
      expect(localStorage.getItem("new-progress")).toBeNull();
    } finally {
      failedSet.mockRestore();
    }
  });

  describe("when IndexedDB is supported", () => {
    let mockStore: Map<string, any>;

    beforeEach(() => {
      mockStore = new Map();

      const mockDB = {
        objectStoreNames: {
          contains: (name: string) => name === "keyval",
        },
        createObjectStore: vi.fn(),
        transaction: () => ({
          objectStore: () => ({
            get: (key: string) => {
              const req: any = {};
              setTimeout(() => {
                req.result = mockStore.get(key);
                req.onsuccess?.();
              }, 0);
              return req;
            },
            put: (value: any, key: string) => {
              const req: any = {};
              setTimeout(() => {
                mockStore.set(key, value);
                req.onsuccess?.();
              }, 0);
              return req;
            },
            delete: (key: string) => {
              const req: any = {};
              setTimeout(() => {
                mockStore.delete(key);
                req.onsuccess?.();
              }, 0);
              return req;
            },
          }),
        }),
      };

      const mockOpenRequest: any = {};
      (window as any).indexedDB = {
        open: () => {
          setTimeout(() => {
            mockOpenRequest.result = mockDB;
            mockOpenRequest.onsuccess?.();
          }, 0);
          return mockOpenRequest;
        },
      };
    });

    afterEach(() => {
      delete (window as any).indexedDB;
    });

    it("writes and reads from IndexedDB and cleans up localStorage", async () => {
      await idbStorage.setItem("idb-key", "idb-value");
      expect(mockStore.get("idb-key")).toBe("idb-value");
      expect(await idbStorage.getItem("idb-key")).toBe("idb-value");

      await idbStorage.removeItem("idb-key");
      expect(mockStore.has("idb-key")).toBe(false);
      expect(await idbStorage.getItem("idb-key")).toBeNull();
    });

    it("migrates existing data from localStorage to IDB and reclaims localStorage quota", async () => {
      const legacyData = JSON.stringify({ state: { downloads: { "ch-10": { id: "ch-10" } } }, version: 0 });
      localStorage.setItem("yomirra-downloads", legacyData);

      const result = await idbStorage.getItem("yomirra-downloads");
      expect(result).toBe(legacyData);

      // Verify it was copied to IndexedDB
      expect(mockStore.get("yomirra-downloads")).toBe(legacyData);

      // Verify localStorage was cleared to reclaim 5MB quota
      expect(localStorage.getItem("yomirra-downloads")).toBeNull();
    });
  });
});
