import { Badge } from "@/components/ui/badge";
import { radarFields, radarGroups, radarLabel, radarValues } from "@/shared/lib/reader-radar";
import type { ReaderRadar } from "@/shared/sources/source-types";

export function ReaderRadarBadges({ radar }: { radar: ReaderRadar }) {
  return (
    <section aria-label="Radar pembaca" className="mt-4 space-y-2">
      <h3 className="text-sm font-bold text-text-primary">Radar pembaca</h3>
      <dl className="space-y-1.5">
        {radarFields.map((field) => {
          const values = radarValues(radar, field);
          return values.length > 0 && (
            <div key={field} className="flex flex-wrap items-center gap-1.5">
              <dt className="w-24 text-xs text-text-secondary">{radarGroups[field]}</dt>
              <dd className="flex min-w-0 flex-wrap gap-1.5">
                {values.map((value) => (
                  <Badge key={value} variant={field === "flags" ? "status" : "muted"}
                    className="max-w-full wrap-anywhere text-xs">{radarLabel(value)}</Badge>
                ))}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
