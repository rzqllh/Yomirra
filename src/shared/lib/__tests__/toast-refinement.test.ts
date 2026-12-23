import { afterEach, describe, expect, it, vi } from "vitest";
import { toast as nativeToast } from "sonner";
import { yToast as toast } from "@/components/ui/sonner";

afterEach(() => {
  nativeToast.dismiss();
  vi.useRealTimers();
});

describe("Yomirra toast policy", () => {
  it("uses a three-second timer for normal feedback and five seconds for errors", () => {
    const info = toast.info("Mode samaran aktif", { description: "Riwayat baca dijeda." });
    const error = toast.error("Gagal menyimpan");
    expect(nativeToast.getToasts().find(item => item.id === info)).toMatchObject({
      duration: 3000, style: { "--toast-duration": "3000ms" },
    });
    expect(nativeToast.getToasts().find(item => item.id === error)).toMatchObject({
      duration: 5000, style: { "--toast-duration": "5000ms" },
    });
  });

  it("keeps actions below the content and honors their existing lifetime", () => {
    const id = toast.info("Riwayat akan dihapus", {
      duration: 4500,
      action: { label: "Urungkan", onClick: vi.fn() },
    });
    expect(nativeToast.getToasts().find(item => item.id === id)).toMatchObject({
      duration: 4500, position: "bottom-center",
      style: { "--toast-duration": "4500ms" },
    });
  });

  it("does not show a countdown for loading", () => {
    const id = toast.loading("Mengunduh");
    expect(nativeToast.getToasts().find(item => item.id === id)).toMatchObject({
      duration: Infinity,
    });
  });
  it("rejects a stale Undo after the real commit deadline", () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    const id = toast.info("Riwayat akan dihapus", {
      expiresAt: Date.now() + 4500,
      action: { label: "Urungkan", onClick: undo },
    });
    const entry = nativeToast.getToasts().find(item => item.id === id);
    expect(entry).toMatchObject({ duration: Infinity, position: "bottom-center" });
    if (!entry || !("action" in entry) || !entry.action || typeof entry.action !== "object" || !("onClick" in entry.action)) throw new Error("Undo not rendered");
    const action = entry.action;
    vi.advanceTimersByTime(4501);
    action.onClick({} as Parameters<typeof action.onClick>[0]);
    expect(undo).not.toHaveBeenCalled();
    expect(nativeToast.getToasts().find(item => item.id === id)).toBeUndefined();
  });
});
