import type { ReactNode } from "react";
import { MangaCover } from "./manga-cover";

export function CatalogDetailSummary({ title, author, coverUrl, sourceId, mangaId, actions, children }: {
  title: string;
  author?: string;
  coverUrl?: string;
  sourceId?: string;
  mangaId?: string;
  actions: ReactNode;
  children?: ReactNode;
}) {
  if (!sourceId || !mangaId) return (
    <section className="space-y-3">
      <h1 className="wrap-anywhere text-xl font-bold text-text-primary sm:text-2xl">{title}</h1>
      {author && <p className="text-sm text-text-secondary">{author}</p>}
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
      {children}
    </section>
  );
  return (
    <section className="catalog-detail-summary grid items-start gap-x-3.5 gap-y-3 sm:gap-x-6">
      <h1 className="col-span-2 max-w-4xl wrap-anywhere text-pretty text-lg font-bold leading-tight tracking-tight text-text-primary sm:col-span-1 sm:text-2xl lg:text-3xl">{title}</h1>
      <div className="ink-cover-box col-start-1 row-start-2 aspect-2/3 w-23 overflow-hidden rounded-md bg-surface-raised sm:row-span-3 sm:row-start-1 sm:w-40 lg:w-48">
        <MangaCover src={coverUrl} sourceId={sourceId} mangaId={mangaId} alt={title} />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        {author && <p className="wrap-anywhere text-sm font-semibold text-text-secondary">{author}</p>}
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      {children && <div className="col-span-2 min-w-0 max-w-prose space-y-2 wrap-anywhere text-sm text-text-secondary sm:col-span-1">{children}</div>}
    </section>
  );
}
