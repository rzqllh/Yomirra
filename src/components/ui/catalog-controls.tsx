import * as React from "react";
import { cn } from "@/shared/utils/cn";

/** Shared search and filter region for the two catalog destinations. */
export function CatalogControls({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "koma-panel w-full min-w-0 space-y-3 p-4 md:space-y-4 md:p-5",
        className
      )}
    >
      {children}
    </section>
  );
}
