import * as React from "react"
import { List, SortAscending, SortDescending } from "@phosphor-icons/react"
import { NoticeBadge } from "@/components/komik/notice-badge"
import { cn } from "@/shared/utils/cn"
import { IconButton } from "@/components/ui/icon-button"
import { Chapter } from "@/shared/types/source"
import type { ChapterIssue } from "@/shared/lib/sources/chapter-validator"
import { useRouter } from "next/navigation"
import { getReaderChapterHref } from "./reader-navigation"
import { SearchInput } from "@/components/ui/search-input"
import { ReaderPanelShell } from "./reader-panel-shell"
import { beginNavigationIntent } from "@/shared/lib/navigation-intent"

interface ReaderChapterDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  chapters?: Chapter[];
  issues?: ReadonlyMap<string, ChapterIssue>;
  currentChapterId?: string;
  sourceId: string;
  mangaId: string;
}

export function ReaderChapterDrawer({
  isOpen,
  onClose,
  chapters,
  issues,
  currentChapterId,
  sourceId,
  mangaId
}: ReaderChapterDrawerProps) {
  const router = useRouter()
  const [searchQuery, setSearchQuery] = React.useState("")
  const [sortOrder, setSortOrder] = React.useState<"desc" | "asc">("asc")
  const activeChapterRef = React.useRef<HTMLButtonElement>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)

  const currentChapter = React.useMemo(() => {
    if (!chapters || !currentChapterId) return undefined;
    const exact = chapters.find(chapter => chapter.id === currentChapterId);
    if (exact) return exact;
    try {
      const decoded = decodeURIComponent(currentChapterId);
      return chapters.find(chapter => chapter.id === decoded);
    } catch {
      return undefined;
    }
  }, [chapters, currentChapterId]);

  const sortedChapters = React.useMemo(() => {
    if (!chapters) return [];

    let result = chapters;
    if (searchQuery.trim()) {
      const raw = searchQuery.trim().toLowerCase();
      const normalized = raw.replace(",", ".").replace(/^(?:ch(?:apter)?|bab)\s*/i, "");
      const hasNormalized = Boolean(normalized);
      result = result.filter(c => {
        const titleLower = c.title.toLowerCase();
        const numStr = String(c.number ?? "");
        return (
          titleLower.includes(raw) ||
          (hasNormalized && titleLower.includes(normalized)) ||
          numStr.includes(raw) ||
          (hasNormalized && numStr.includes(normalized))
        );
      });
    }

    if (sortOrder === "asc") return [...result].reverse();
    return result;
  }, [chapters, sortOrder, searchQuery]);

  const currentIndex = currentChapter ? sortedChapters.indexOf(currentChapter) : -1;
  React.useLayoutEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container) return;
    if (searchQuery.trim()) {
      container.scrollTop = 0;
      return;
    }
    const active = activeChapterRef.current;
    if (!active) return;
    const scrollToActive = () => {
      const activeRect = active.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      container.scrollTop += activeRect.top - containerRect.top - (container.clientHeight - activeRect.height) / 2;
    };
    scrollToActive();
    // The sheet can finish sizing after its opening animation or keyboard dismissal.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(scrollToActive);
    observer.observe(container);
    observer.observe(active);
    return () => observer.disconnect();
  }, [isOpen, currentChapter?.id, currentIndex, searchQuery, sortOrder, sortedChapters.length]);

  const headerControls = (
    <div className="space-y-2">
      <p className="wrap-anywhere text-xs text-text-secondary" role="status">
        {chapters
          ? searchQuery.trim()
            ? `${sortedChapters.length} dari ${chapters.length} chapter`
            : `${chapters.length} chapter`
          : "Memuat chapter…"}
        {" · "}{sortOrder === "asc" ? "Lama ke baru" : "Baru ke lama"}
        {currentChapter
          ? ` · Dibaca ${
              currentChapter.number != null
                ? `Ch. ${currentChapter.number}`
                : currentChapter.title.match(/\d+(?:\.\d+)?/)?.[0]
                ? `Ch. ${currentChapter.title.match(/\d+(?:\.\d+)?/)?.[0]}`
                : currentChapter.title
            }`
          : ""}
      </p>
      <div className="flex items-center gap-2.5">
        <SearchInput
          value={searchQuery}
          aria-label="Cari nomor atau judul chapter"
          onClear={() => setSearchQuery("")}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Cari nomor atau judul chapter…"
          containerClassName="min-w-0 flex-1 h-11"
        />
        <IconButton
          variant="reader"
          size="default"
          className={cn(
            "rounded-xl size-11 border border-border-subtle shrink-0 transition-colors",
            sortOrder === "asc" ? "bg-accent/15 text-accent border-accent/20" : "bg-surface-glass text-text-secondary hover:text-text-primary hover:bg-surface-hover"
          )}
          onClick={() => setSortOrder(prev => prev === "desc" ? "asc" : "desc")}
          aria-label={sortOrder === "desc" ? "Urutkan lama ke baru" : "Urutkan baru ke lama"}
          title={sortOrder === "desc" ? "Urutkan lama ke baru" : "Urutkan baru ke lama"}
          aria-pressed={sortOrder === "asc"}
        >
          {sortOrder === "desc" ? <SortDescending size={20} /> : <SortAscending size={20} />}
        </IconButton>
      </div>
    </div>
  )

  return (
    <ReaderPanelShell
      isOpen={isOpen}
      onClose={() => {
        setSearchQuery("")
        onClose()
      }}
      title="Daftar chapter"
      icon={<List size={20} weight="regular" />}
      headerControls={headerControls}
      desktopMode="bottom-dialog"
      contentRef={containerRef}
      contentClassName="reader-sheet-body"
    >
      {!chapters ? (
        <div className="flex items-center justify-center h-full text-text-muted text-sm font-medium py-10">
          Memuat daftar chapter…
        </div>
      ) : (
        <div className="p-4 sm:p-5">
          {sortedChapters.length === 0 ? (
            <div className="text-center py-10 text-sm font-medium text-text-muted">
              Chapter tidak ditemukan.
            </div>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
              {sortedChapters.map((chapter) => {
                const isCurrent = chapter === currentChapter;
                const issue = issues?.get(chapter.id);
                const gap = issue?.gap;
                const warning = [
                  issue?.duplicate && "Nomor ganda",
                  gap && `Ch. ${gap.first}${gap.last > gap.first ? "–" + gap.last : ""} hilang`,
                ].filter(Boolean).join(", ");
                const numberLabel =
                  chapter.number != null
                    ? String(chapter.number)
                    : chapter.title.match(/\d+(?:\.\d+)?/)?.[0] ?? chapter.title;

                return (
                  <button
                    key={chapter.id}
                    ref={isCurrent ? activeChapterRef : null}
                    onClick={() => {
                      const href = getReaderChapterHref(sourceId, mangaId, chapter.id)
                      if (!isCurrent && !beginNavigationIntent(href, "replace")) return
                      setSearchQuery("")
                      onClose()
                      if (!isCurrent) router.replace(href)
                    }}
                    className={cn(
                      "min-h-11 rounded-xl min-w-0 wrap-anywhere border p-2 text-sm font-bold tabular-nums focus-visible:ring-2 focus-visible:ring-accent",
                      isCurrent
                        ? "font-extrabold"
                        : "border-transparent bg-surface-muted text-text-secondary hover:border-border-strong hover:text-text-primary hover:bg-surface-hover"
                    )}
                    aria-current={isCurrent ? "page" : undefined}
                    aria-label={`Chapter ${numberLabel}${chapter.isNotice ? ", Info" : ""}${warning ? ", " + warning : ""}${isCurrent ? ", sedang dibaca" : ""}`}
                    title={chapter.title}
                  >
                    {numberLabel}
                    {chapter.isNotice && <span className="flex justify-center"><NoticeBadge /></span>}
                    {warning && <span className="block text-xs font-medium text-semantic-warning">{warning}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </ReaderPanelShell>
  )
}
