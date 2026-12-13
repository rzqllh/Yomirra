import Link from "next/link";
import { BookOpen } from "@phosphor-icons/react/dist/ssr";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";

/** Do not expose hidden titles, provider identity or authorization rules in a denial screen. */
export function ReadingUnavailable() {
  return (
    <div className="flex min-h-dvh items-center justify-center px-6">
      <EmptyState
        icon={<BookOpen size={48} weight="duotone" className="text-text-muted" />}
        title="Bacaan tidak tersedia"
        description="Bacaan ini belum bisa dibuka."
        action={<Button asChild variant="outline"><Link href="/library" replace>Kembali ke Jelajah</Link></Button>}
      />
    </div>
  );
}
