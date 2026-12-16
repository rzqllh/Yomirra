import type { SyntheticEvent } from "react";

type InkFxEvent =
  | SyntheticEvent<HTMLElement>
  | MouseEvent
  | PointerEvent
  | { clientX?: number; clientY?: number; currentTarget?: EventTarget | null };

function canPlayInkFx(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const root = document.documentElement;
  if (root.dataset.motion === "calm") return false;
  if (root.classList.contains("reader-active") || document.body?.classList.contains("reader-active")) return false;
  if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return false;
  }
  return true;
}

function resolveCoords(event?: InkFxEvent): { x: number; y: number } | null {
  if (!event) return null;
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  const clientX = "clientX" in native && typeof native.clientX === "number" ? native.clientX : 0;
  const clientY = "clientY" in native && typeof native.clientY === "number" ? native.clientY : 0;

  if (clientX > 0 || clientY > 0) {
    return { x: clientX, y: clientY };
  }

  const target = "currentTarget" in event ? event.currentTarget : null;
  if (target instanceof HTMLElement) {
    const rect = target.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    }
  }

  return null;
}

function createBurstSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 68 68");
  svg.setAttribute("class", "w-full h-full");
  svg.setAttribute("aria-hidden", "true");

  const group = document.createElementNS(ns, "g");
  group.setAttribute("fill", "var(--accent-fill)");
  group.setAttribute("stroke", "var(--ink-primary)");
  group.setAttribute("stroke-width", "1.75");
  group.setAttribute("stroke-linejoin", "round");

  const rays = [
    "34,3 37.5,16 30.5,16",
    "34,65 37.5,52 30.5,52",
    "3,34 16,30.5 16,37.5",
    "65,34 52,30.5 52,37.5",
    "12,12 22.5,17.5 17.5,22.5",
    "56,56 45.5,50.5 50.5,45.5",
    "56,12 50.5,22.5 45.5,17.5",
    "12,56 17.5,45.5 22.5,50.5",
  ];

  for (const points of rays) {
    const polygon = document.createElementNS(ns, "polygon");
    polygon.setAttribute("points", points);
    group.appendChild(polygon);
  }

  svg.appendChild(group);
  return svg;
}

export function spawnComicBurst(event?: InkFxEvent): void {
  if (!canPlayInkFx()) return;
  const coords = resolveCoords(event);
  if (!coords) return;

  const fx = document.createElement("div");
  fx.className = "comic-burst-fx";
  fx.setAttribute("aria-hidden", "true");
  fx.style.setProperty("--fx-x", `${coords.x}px`);
  fx.style.setProperty("--fx-y", `${coords.y}px`);
  fx.appendChild(createBurstSvg());
  document.body.appendChild(fx);
  window.setTimeout(() => fx.remove(), 440);
}

export function spawnHankoPress(event?: InkFxEvent): void {
  if (!canPlayInkFx()) return;
  const coords = resolveCoords(event);
  if (!coords) return;

  const ring = document.createElement("div");
  ring.className = "hanko-ring-fx";
  ring.setAttribute("aria-hidden", "true");
  ring.style.setProperty("--fx-x", `${coords.x}px`);
  ring.style.setProperty("--fx-y", `${coords.y}px`);
  document.body.appendChild(ring);
  window.setTimeout(() => ring.remove(), 240);
}
