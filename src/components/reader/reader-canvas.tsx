import { CaretDoubleLeft, CaretDoubleRight, Gear, ImageSquare, List } from "@phosphor-icons/react";
import type { ReaderPreferences } from "@/shared/types/manga";

type Canvas = ReaderPreferences["background"];

const canvasLabels: Record<Canvas, string> = {
  black: "Hitam OLED",
  mist: "Terang (Mist)",
  deepLagoon: "Laguna gelap",
  system: "Ikuti tema aplikasi",
};

export function ReaderCanvasPicker({ value, onChange }: {
  value: Canvas;
  onChange: (canvas: Canvas) => void;
}) {
  return (
    <div role="group" aria-label="Latar kanvas Reader" className="grid grid-cols-2 gap-2">
      {(Object.keys(canvasLabels) as Canvas[]).map(canvas => (
        <button
          key={canvas}
          type="button"
          aria-pressed={canvas === value}
          onClick={() => onChange(canvas)}
          className="reader-canvas-choice flex min-h-11 min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs font-bold"
        >
          <span className="reader-swatch size-5 shrink-0 rounded-full" data-background={canvas} aria-hidden="true" />
          {canvasLabels[canvas]}
        </button>
      ))}
    </div>
  );
}

export function ReaderCanvasPreview({ value }: { value: Canvas }) {
  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-text-secondary">
        Pratinjau kanvas
        <strong aria-live="polite" className="text-text-primary">{canvasLabels[value]}</strong>
      </figcaption>
      <div
        data-canvas={value}
        aria-hidden="true"
        className="reader-canvas settings-canvas-preview overflow-hidden rounded-md border border-ink-primary"
      >
        <div className="reader-preview-page flex h-20 items-center justify-center">
          <ImageSquare size={36} weight="duotone" />
        </div>
        <div className="flex h-24 items-end justify-center pb-3">
          <div className="w-44 max-w-4/5 space-y-1.5 rounded-lg border border-ink-primary bg-surface-raised px-3 py-2 text-2xs font-bold text-text-primary">
            <div className="flex items-center justify-between gap-2 tabular-nums">
              <span className="flex h-1 flex-1 items-center rounded-full bg-border-strong">
                <span className="ml-1 size-2 rounded-full bg-accent-fill" />
              </span>
              1 / 12
            </div>
            <div className="flex items-center justify-between">
              <CaretDoubleLeft size={13} />
              <span className="rounded-full border border-border-strong px-4 py-0.5"><List size={14} /></span>
              <CaretDoubleRight size={13} />
              <Gear size={14} />
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}
