"use client";

import * as React from "react";
import { Drawer } from "vaul";
import { Button } from "@/components/ui/button";
import { toast } from "@/shared/lib/notify";
import { Spinner, Flag, PaperPlaneRight, X, ImageSquare, ImageBroken, FileText, Shuffle, LinkSimple, ChatText, PencilSimple, WifiSlash, Books, ArrowsClockwise, WarningCircle, type Icon } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";
import type { ReportType, UserReportPayload } from "@/shared/types/report";
import { ReportTurnstile } from "@/components/shared/report-turnstile";
const reportSiteKey=process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()??"";

// ─── Template Definitions ──────────────────────────────────────────────────

interface ReportTemplate {
  icon: Icon;
  label: string;
  type: ReportType;
}

const CHAPTER_TEMPLATES: ReportTemplate[] = [
  { icon: ImageSquare, label: "Gambar tidak muncul", type: "image_broken" },
  { icon: ImageBroken, label: "Gambar hitam atau rusak", type: "image_broken" },
  { icon: FileText, label: "Halaman hilang atau terpotong", type: "chapter_error" },
  { icon: Shuffle, label: "Urutan halaman acak", type: "chapter_error" },
  { icon: LinkSimple, label: "Chapter tidak sesuai", type: "chapter_error" },
  { icon: ChatText, label: "Teks atau dialog tidak terbaca", type: "chapter_error" },
  { icon: PencilSimple, label: "Lainnya...", type: "other" },
];

const SOURCE_TEMPLATES: ReportTemplate[] = [
  { icon: WifiSlash, label: "Sumber tidak bisa diakses", type: "source_broken" },
  { icon: Books, label: "Komik tidak ditemukan", type: "source_broken" },
  { icon: ArrowsClockwise, label: "Pembaruan chapter terlambat", type: "source_broken" },
  { icon: WarningCircle, label: "Konten gagal ditampilkan / parser bermasalah", type: "source_broken" },
  { icon: PencilSimple, label: "Lainnya...", type: "other" },
];

// ─── Props ─────────────────────────────────────────────────────────────────

export type ReportContext = "chapter" | "source";

export interface ReportSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: ReportContext;
  /** Human-readable title of what's being reported (chapter title or source name) */
  subject?: string;
  /** Payload fields forwarded to API */
  sourceId?: string;
  mangaId?: string;
  mangaTitle?: string;
  chapterId?: string;
  chapterTitle?: string;
  /** Pre-selected page index for image errors */
  pageIndex?: number;
}

// ─── Component ─────────────────────────────────────────────────────────────

export function ReportSheet({
  open,
  onOpenChange,
  context,
  subject,
  sourceId,
  mangaId,
  mangaTitle,
  chapterId,
  chapterTitle,
  pageIndex,
}: ReportSheetProps) {
  const detailId = React.useId();
  const [selected, setSelected] = React.useState<ReportTemplate | null>(null);
  const [detail, setDetail] = React.useState("");
  const [isSending, setIsSending] = React.useState(false);
  const [challengeToken,setChallengeToken]=React.useState("");
  const [challengeAttempt,setChallengeAttempt]=React.useState(0);
  const sending=React.useRef(false);
  const resetChallenge=React.useCallback(()=>{setChallengeToken("");setChallengeAttempt(n=>n+1)},[]);

  const templates = context === "chapter" ? CHAPTER_TEMPLATES : SOURCE_TEMPLATES;
  const showDetail = selected !== null;

  React.useEffect(() => {
    if (!open) {
      setChallengeToken("");
      const t = setTimeout(() => {
        setSelected(null);
        setDetail("");
      }, 300);
      return () => clearTimeout(t);
    }
  }, [open]);

  // Pre-select image broken if coming from a specific page error
  React.useEffect(() => {
    if (open && typeof pageIndex === "number" && selected === null) {
      const imageBroken = CHAPTER_TEMPLATES.find((t) => t.type === "image_broken");
      if (imageBroken) setSelected(imageBroken);
    }
  }, [open, pageIndex, selected]);

  const handleSend = async () => {
    if (!selected||sending.current||(reportSiteKey&&!challengeToken)) return;
    sending.current=true;
    setIsSending(true);
    try {
      const payload: UserReportPayload = {
        type: selected.type,
        category: selected.label,
        detail: detail.trim() || undefined,
        sourceId,
        mangaId,
        mangaTitle,
        chapterId,
        chapterTitle,
        pageIndex,
      };
      const res = await fetch("/api/ops/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({...payload,...(reportSiteKey?{turnstileToken:challengeToken}:{})}),
      });

      if (res.ok) {
        toast.success("Laporan terkirim", {
          description: "Terima kasih sudah melapor.",
        });
        onOpenChange(false);
      } else if (res.status === 403 || res.status === 503) {
        const failure=await res.json().catch(()=>null);
        if(failure?.code==="CHALLENGE_INVALID"||failure?.code==="CHALLENGE_UNAVAILABLE"){
          toast.error("Verifikasi belum berhasil",{description:"Ulangi verifikasi, lalu kirim laporan."});
        }else{
          toast.error("Laporan belum terkirim",{description:"Layanan laporan belum tersedia. Coba lagi nanti."});
        }
      } else if (res.status === 429) {
        toast.warning("Tunggu sebentar", {
          description: "Terlalu banyak laporan dikirim. Tunggu beberapa saat.",
        });
      } else {
        toast.error("Laporan gagal dikirim", {
          description: "Laporan gagal dikirim. Coba lagi nanti.",
        });
      }
    } catch {
      toast.error("Koneksi terputus", {
        description: "Tidak ada koneksi internet. Periksa koneksimu.",
      });
    } finally {
      sending.current=false;
      setIsSending(false);
      resetChallenge();
    }
  };

  const contextLabel =
    context === "chapter" ? "chapter ini" : "sumber ini";

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} dismissible={!isSending}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-[var(--z-drawer)] bg-scrim backdrop-blur-xs" />
        <Drawer.Content className="fixed inset-x-0 bottom-0 z-overlay flex max-h-9/10 flex-col rounded-t-3xl border-t border-border-subtle bg-surface-base shadow-heavy sm:max-w-md sm:mx-auto sm:border overflow-hidden outline-none">
        {/* Handle */}
        <div className="flex shrink-0 justify-center pt-3 pb-1 cursor-grab active:cursor-grabbing">
          <div className="w-9 h-1 rounded-full bg-border-default" />
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-6 pb-[calc(1.5rem+var(--safe-bottom))]">
          <div className="mb-5 space-y-2 text-left">
            <div className="flex items-center justify-between gap-2">
            <Drawer.Title className="text-lg font-semibold text-text-primary flex items-center gap-2">
              <Flag size={20} className="text-semantic-error shrink-0" weight="regular" />
              Laporkan Kendala
            </Drawer.Title>
            <Drawer.Close asChild><Button variant="ghost" size="icon" aria-label="Tutup" disabled={isSending}><X size={16} /></Button></Drawer.Close>
            </div>
            <Drawer.Description className="text-sm text-text-secondary leading-snug">
              {subject
                ? <>Kendala di <strong className="text-text-primary">{subject}</strong></>
                : <>Pilih jenis masalah di {contextLabel}</>
              }
            </Drawer.Description>
          </div>

          {/* Template grid */}
          <div className="grid grid-cols-1 gap-2 mb-4 sm:grid-cols-2">
            {templates.map((tpl) => {
              const isSelected = selected?.label === tpl.label;
              const Icon = tpl.icon;
              return (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => {resetChallenge();setSelected(isSelected ? null : tpl)}}
                  aria-pressed={isSelected}
                  className={cn(
                    "flex min-h-11 items-center gap-3 px-3 py-2 rounded-lg border text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none",
                    isSelected
                      ? "bg-accent/15 border-accent/60 text-accent"
                      : "bg-surface-raised/50 border-border-default text-text-secondary hover:bg-surface-raised hover:text-text-primary hover:border-border-strong"
                  )}
                >
                  <Icon size={18} weight="regular" className="shrink-0" aria-hidden="true" />
                  <span className="leading-tight">{tpl.label}</span>
                </button>
              );
            })}
          </div>

          {/* Optional detail textarea */}
          {showDetail && (
            <div className="mb-4 animate-in fade-in slide-in-from-top-1 duration-150">
              <label htmlFor={detailId} className="text-xs font-semibold text-text-secondary mb-2 block">
                Tambah detail <span className="font-normal text-text-muted">(opsional)</span>
              </label>
              <textarea
                id={detailId}
                value={detail}
                onChange={(e) => setDetail(e.target.value)}
                placeholder={
                  selected?.type === "image_broken"
                    ? "Contoh: gambar hitam dari halaman 8 ke atas..."
                    : "Contoh: chapter langsung loncat ke bab 10..."
                }
                maxLength={500}
                className="w-full p-3 bg-surface-base border border-border-default rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent/50 transition-colors motion-reduce:transition-none text-text-primary resize-none h-24 placeholder:text-text-muted"
              />
            </div>
          )}

          {open&&selected&&reportSiteKey&&<ReportTurnstile key={challengeAttempt} siteKey={reportSiteKey} onToken={setChallengeToken}/>}
          {/* Actions */}
          <div className="flex gap-2.5">
            <Button
              variant="outline"
              className="h-11 px-4 rounded-xl font-semibold border-border-default"
              onClick={() => onOpenChange(false)}
              disabled={isSending}
            >
              Batal
            </Button>
            <Button
              variant="accent"
              className="flex-1 h-11 rounded-xl font-semibold"
              onClick={handleSend}
              disabled={isSending || !selected || Boolean(reportSiteKey&&!challengeToken)}
            >
              {isSending ? (
                <>
                  <Spinner size={16} className="mr-2 animate-spin" />
                  Mengirim...
                </>
              ) : (
                <>
                  Kirim Laporan
                  <PaperPlaneRight size={16} className="ml-2" weight="fill" />
                </>
              )}
            </Button>
          </div>
        </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
