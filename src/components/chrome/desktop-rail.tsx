"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { DownloadSimple, GearSix, HardDrives, SidebarSimple } from "@phosphor-icons/react";
import { MAIN_NAV_ITEMS, type NavItem } from "@/shared/config/nav";
import { cn } from "@/shared/utils/cn";
import { beginNavigationIntent, getNavigationPathname } from "@/shared/lib/navigation-intent";
import { useSidebarStore } from "@/shared/store/sidebar-store";
import { Surface } from "@/components/ui/surface";

const MAIN_TOCS: Array<{ num: string; item: NavItem }> = MAIN_NAV_ITEMS.map((item, idx) => ({
  num: `0${idx + 1}`,
  item,
}));

const MORE_ITEMS: Array<{ num: string; item: NavItem }> = [
  { num: "05", item: { href: "/sources", label: "Sumber", icon: HardDrives } },
  { num: "06", item: { href: "/downloads", label: "Unduhan", icon: DownloadSimple } },
  { num: "07", item: { href: "/settings", label: "Pengaturan", icon: GearSix } },
];

export function DesktopRail({ pendingHref }: { pendingHref?: string | null } = {}) {
  const pathname = usePathname();
  const activePathname = pendingHref ? getNavigationPathname(pendingHref) : pathname;
  const { isCollapsed, toggleCollapsed } = useSidebarStore();

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        if (typeof window !== "undefined" && window.innerWidth >= 1280) {
          event.preventDefault();
          toggleCollapsed();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleCollapsed]);

  const renderItem = ({ num, item }: { num: string; item: NavItem }) => {
    const active = item.href === "/" ? activePathname === "/" : activePathname?.startsWith(item.href);
    const Icon = item.icon;

    return (
      <Link
        key={item.href}
        href={item.href}
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
        data-state={active ? "active" : "inactive"}
        data-collapsed={isCollapsed ? "true" : undefined}
        title={item.label}
        onPointerDown={(e) => {
          // Prevent lingering mouse focus ring while preserving Tab keyboard navigation
          e.currentTarget.blur();
        }}
        onClick={(event) => {
          if (active || !beginNavigationIntent(item.href)) {
            event.preventDefault();
          }
        }}
        className={cn(
          "toc-link group outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-accent active:ring-0",
          isCollapsed ? "justify-center px-0" : "justify-center xl:justify-start"
        )}
      >
        {!isCollapsed && (
          <span className="toc-num hidden xl:inline-flex" aria-hidden="true">
            {num}
          </span>
        )}
        <Icon
          size={17}
          weight={active ? "fill" : "regular"}
          className="shrink-0"
        />
        <span className={cn("hidden truncate", !isCollapsed && "xl:block")}>
          {item.label}
        </span>
      </Link>
    );
  };

  return (
    <Surface asChild variant="default">
      <aside
        aria-label="Daftar Isi Navigasi Desktop"
        className={cn(
          "desktop-rail ink-sidebar hidden md:flex fixed bottom-0 left-0 z-30 flex-col transition-all duration-200 ease-out motion-reduce:transition-none p-0",
          isCollapsed ? "w-19" : "w-19 xl:w-60"
        )}
      >
      {/* Tankobon Masthead */}
      <div
        className={cn(
          "halftone-header border-b border-ink-primary px-3 py-3 shrink-0 flex items-center",
          isCollapsed ? "justify-center" : "justify-center xl:justify-start"
        )}
      >
        <Link href="/" className="relative z-10 flex min-h-11 min-w-11 items-center justify-center gap-3 group" aria-label="Beranda Yomirra">
          <div className="ink-sidebar-masthead-seal font-display font-extrabold text-base shrink-0">
            読
          </div>
          <div className={cn("hidden min-w-0", !isCollapsed && "xl:flex xl:flex-col xl:items-start")}>
            <span className="font-display text-sm font-extrabold leading-tight tracking-tight text-text-primary">
              Yomirra
            </span>
            <span className="ink-caption ink-caption-sm mt-1">
              KOMIK · EDISI TINTA
            </span>
          </div>
        </Link>
      </div>

      <div className="flex flex-1 flex-col overflow-y-auto px-2.5 py-3 no-scrollbar xl:px-3">
        <nav aria-label="Navigasi desktop" className="flex flex-col gap-1">
          <span
            className={cn(
              "toc-group-label hidden",
              !isCollapsed && "xl:block"
            )}
          >
            I. UTAMA
          </span>
          {MAIN_TOCS.map(renderItem)}
        </nav>

        <nav aria-label="Navigasi lainnya" className="mt-3 flex flex-col gap-1">
          <span
            className={cn(
              "toc-group-label hidden",
              !isCollapsed && "xl:block"
            )}
          >
            II. LAINNYA
          </span>
          {MORE_ITEMS.map(renderItem)}
        </nav>

        {/* Bottom Controls / Toggle (Desktop >=1280px only) */}
        <div className="hidden xl:flex mt-auto pt-3 border-t border-ink-hairline flex-col gap-1 shrink-0">
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!isCollapsed}
            aria-label={isCollapsed ? "Perluas bilah samping" : "Ciutkan bilah samping"}
            title={isCollapsed ? "Perluas bilah samping" : "Ciutkan bilah samping"}
            onPointerDown={(e) => {
              e.currentTarget.blur();
            }}
            className={cn(
              "toc-link cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent",
              isCollapsed ? "justify-center px-0" : "justify-start w-full"
            )}
          >
            <SidebarSimple
              size={18}
              weight="regular"
              className={cn(
                "shrink-0 transition-transform duration-200",
                isCollapsed && "rotate-180"
              )}
            />
            {!isCollapsed && <span className="truncate">Ciutkan</span>}
          </button>
        </div>
      </div>
      </aside>
    </Surface>
  );
}
