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

export interface RestoreScrollAnchorOptions {
  seekTarget?: () => void;
}

const MAX_SEEK_RETRIES = 6;

function hasLoadingPrecedingRow(container: HTMLElement, target: HTMLElement): boolean {
  const targetRow = target.closest<HTMLElement>("[data-index]");
  const targetIndex = targetRow ? Number(targetRow.getAttribute("data-index")) : NaN;
  if (!Number.isFinite(targetIndex)) return false;
  const rows = container.querySelectorAll<HTMLElement>("[data-index]");
  for (const row of rows) {
    const idx = Number(row.getAttribute("data-index"));
    if (!Number.isFinite(idx) || idx >= targetIndex) continue;
    const state = row.querySelector<HTMLElement>(".reader-page-container")?.dataset.loadState;
    if (state === "queued" || state === "loading") return true;
  }
  return false;
}

/** Center the same point after decode, including when the viewport width changed.
 * Virtual rows can mount after the initial seek and change size during decode. */
export function restoreScrollAnchor(
  container: HTMLElement,
  anchor: ScrollAnchor,
  onDone: () => void,
  options: RestoreScrollAnchorOptions = {},
) {
  if (typeof window === "undefined") return;
  let frame = 0;
  let settled: ReturnType<typeof setTimeout> | undefined;
  let target: HTMLElement | null = null;
  let lastRect: { docTop: number; height: number } | null = null;
  let seekRetries = 0;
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
    if (!image) {
      clearTimeout(settled);
      settled = undefined;
      if (options.seekTarget && seekRetries < MAX_SEEK_RETRIES) {
        seekRetries++;
        options.seekTarget();
        schedule();
      }
      return;
    }
    seekRetries = 0;
    if (target !== image) {
      resize?.disconnect();
      resize?.observe(image);
      target = image;
      lastRect = null;
    }
    if (image.dataset.loadState === "failed") return finish();
    if (image.dataset.loadState !== "decoded") {
      clearTimeout(settled);
      settled = undefined;
      return;
    }
    const { top, height } = image.getBoundingClientRect();
    if (!height) return;
    const prevY = window.scrollY;
    const docTop = top + prevY;
    const rectChanged =
      !lastRect || Math.abs(lastRect.docTop - docTop) >= 1 || Math.abs(lastRect.height - height) >= 1;
    lastRect = { docTop, height };
    const delta = top + height * anchor.offsetRatio - window.innerHeight / 2;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (Math.abs(delta) >= 1) {
      const rawTop = Math.max(0, prevY + delta);
      const nextTop = maxScroll > 0 ? Math.min(maxScroll, rawTop) : rawTop;
      window.scrollTo({ top: nextTop, behavior: "instant" });
      clearTimeout(settled);
      settled = undefined;
      if (rectChanged && window.scrollY !== prevY) schedule();
      return;
    }
    if (rectChanged) {
      clearTimeout(settled);
      settled = undefined;
      schedule();
      return;
    }
    if (hasLoadingPrecedingRow(container, image)) {
      clearTimeout(settled);
      settled = undefined;
      return;
    }
    clearTimeout(settled);
    settled = setTimeout(finish, 400);
  }
  for (const event of inputs) window.addEventListener(event, finish, { capture: true, passive: true });
  layout.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-load-state", "style"] });
  schedule();
  return stop;
}
