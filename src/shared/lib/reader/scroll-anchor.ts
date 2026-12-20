export interface ScrollAnchor {
  chapterId: string;
  imageIndex: number;
  offsetRatio: number;
}

export const ANCHOR_INTERVAL_MS = 1500;

export function validRatio(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function measureScrollAnchor(
  chapterId: string, imageIndex: number, rect: Pick<DOMRect, "top" | "height">, viewportHeight: number,
): ScrollAnchor | undefined {
  if (!Number.isFinite(rect.height) || rect.height <= 0 || viewportHeight <= 0) return;
  const offsetRatio = (viewportHeight / 2 - rect.top) / rect.height;
  if (!Number.isFinite(offsetRatio)) return;
  return { chapterId, imageIndex, offsetRatio: Math.min(1, Math.max(0, offsetRatio)) };
}

/** Center the same point after decode, including when the viewport width changed.
 * Virtual rows can mount after the initial seek and change size during decode. */
export function restoreScrollAnchor(
  container: HTMLElement, anchor: ScrollAnchor, onDone: () => void,
) {
  if (typeof window === "undefined") return;
  let frame = 0;
  let settled: ReturnType<typeof setTimeout> | undefined;
  let target: HTMLElement | null = null;
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  const layout = new MutationObserver(schedule);
  const deadline = setTimeout(finish, 8000);
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown", "pagehide"] as const;

  function stop() {
    window.cancelAnimationFrame(frame);
    clearTimeout(deadline);
    clearTimeout(settled);
    resize?.disconnect();
    layout.disconnect();
    for (const event of inputs) window.removeEventListener(event, finish, true);
  }
  function finish() {
    stop();
    onDone();
  }
  function schedule() {
    if (!frame) frame = window.requestAnimationFrame(align);
  }
  function align() {
    frame = 0;
    const image = container.querySelector<HTMLElement>('.reader-page-container[data-page-index="' + anchor.imageIndex + '"]');
    if (!image) return;
    if (target !== image) {
      resize?.disconnect();
      resize?.observe(image);
      target = image;
    }
    if (image.dataset.loadState === "failed") return finish();
    if (image.dataset.loadState !== "decoded") return;
    const { top, height } = image.getBoundingClientRect();
    if (!height) return;
    const delta = top + height * anchor.offsetRatio - window.innerHeight / 2;
    if (Math.abs(delta) >= 1) window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
    clearTimeout(settled);
    settled = setTimeout(finish, 400);
  }
  for (const event of inputs) window.addEventListener(event, finish, { capture: true, passive: true });
  layout.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-load-state", "style"] });
  schedule();
  return stop;
}
