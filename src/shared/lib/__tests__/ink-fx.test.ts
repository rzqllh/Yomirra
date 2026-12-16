import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnComicBurst, spawnHankoPress } from "../ink-fx";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
  document.body.classList.remove("reader-active");
  document.body.innerHTML = "";
});

describe("ink-fx click physics", () => {
  it("spawns outlined burst and hanko ring when motion is active and cleans up", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    document.documentElement.dataset.motion = "active";

    spawnComicBurst({ clientX: 120, clientY: 240 });
    spawnHankoPress({ clientX: 80, clientY: 160 });

    const burst = document.querySelector(".comic-burst-fx") as HTMLElement | null;
    const ring = document.querySelector(".hanko-ring-fx") as HTMLElement | null;
    expect(burst).not.toBeNull();
    expect(ring).not.toBeNull();
    expect(burst?.style.getPropertyValue("--fx-x")).toBe("120px");
    expect(burst?.style.getPropertyValue("--fx-y")).toBe("240px");
    expect(ring?.style.getPropertyValue("--fx-x")).toBe("80px");
    expect(ring?.style.getPropertyValue("--fx-y")).toBe("160px");

    vi.advanceTimersByTime(450);
    expect(document.querySelector(".comic-burst-fx")).toBeNull();
    expect(document.querySelector(".hanko-ring-fx")).toBeNull();
  });

  it("suppresses burst and ring in calm mode, reader-active, or reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    document.documentElement.dataset.motion = "calm";
    spawnComicBurst({ clientX: 50, clientY: 50 });
    spawnHankoPress({ clientX: 50, clientY: 50 });
    expect(document.querySelector(".comic-burst-fx")).toBeNull();
    expect(document.querySelector(".hanko-ring-fx")).toBeNull();

    document.documentElement.dataset.motion = "active";
    document.body.classList.add("reader-active");
    spawnComicBurst({ clientX: 50, clientY: 50 });
    expect(document.querySelector(".comic-burst-fx")).toBeNull();

    document.body.classList.remove("reader-active");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    spawnHankoPress({ clientX: 50, clientY: 50 });
    expect(document.querySelector(".hanko-ring-fx")).toBeNull();
  });
});
