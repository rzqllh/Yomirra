"use client";

import * as React from "react";
import { UserCircle, SignOut, MagnifyingGlass, Question } from "@phosphor-icons/react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { motion, useReducedMotion } from "motion/react";
import { useAuth } from "@/shared/hooks/use-auth";
import { ThemeToggle } from "@/components/overlays/theme-toggle";
import { UpdatesBell } from "@/components/overlays/updates-bell";
import { IncognitoMenuItem } from "./incognito-toggle";
import { cn } from "@/shared/utils/cn";
import { useSidebarStore } from "@/shared/store/sidebar-store";
import { usePlatformShortcut } from "@/shared/hooks/use-platform-shortcut";
import { useMounted } from "@/shared/hooks/use-mounted";
import { spawnHankoPress } from "@/shared/lib/ink-fx";
import { transitions } from "@/shared/lib/motion/tokens";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Surface } from "@/components/ui/surface";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { allowsTopNavSearch, getNavigationTrail, navigationLabels } from "./navigation-labels";
import { useSearchAnchorPastHeader } from "./use-search-anchor-past-header";

export function TopNav() {
  const mounted = useMounted();
  const pathname = usePathname();
  const { user, loginWithGoogle, logout } = useAuth();
  const isCollapsed = useSidebarStore((state) => state.isCollapsed);
  const { modifier, searchShortcut } = usePlatformShortcut();

  const currentPath = pathname || "/";
  const { label, parent } = getNavigationTrail(currentPath);
  const isHome = currentPath === "/";
  const shouldReduceMotion = useReducedMotion();
  const headerRef = React.useRef<HTMLElement>(null);
  const isPastHero = useSearchAnchorPastHeader(isHome ? "home-hero-search" : undefined, 68, headerRef);
  const searchAllowed = allowsTopNavSearch(currentPath);

  return (
    <>
      {/* Spacer to reserve layout space for the fixed nav */}
      <div className="hidden md:block h-17 w-full shrink-0" />

      <Surface asChild variant="glassHeader">
        <header
          ref={headerRef}
          style={{ top: "var(--announcement-height, 0px)" }}
          className={cn(
            "hidden md:flex fixed right-0 z-40 h-17 items-center gap-4 px-8 xl:px-10 justify-between transition-[left,top] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            isCollapsed ? "left-19" : "left-19 xl:left-60"
          )}
        >
        {/* LEFT: Global Editorial Breadcrumb (Phase 3) */}
        <nav aria-label="Lokasi halaman" className="min-w-0">
          <ol className="flex min-w-0 items-center gap-2 text-xs">
            <li className="flex items-center gap-2">
              <Link
                href="/"
                className="shrink-0 rounded-xs font-bold text-accent hover:opacity-80 focus-visible:outline-2 focus-visible:outline-accent"
              >
                Yomirra
              </Link>
              <span className="text-border-default/80 font-medium" aria-hidden="true">/</span>
            </li>
            {parent && (
              <li className="flex shrink-0 items-center gap-2">
                <Link href={parent.href} className="rounded-xs text-text-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent">
                  {parent.label}
                </Link>
                <span className="text-border-default" aria-hidden="true">/</span>
              </li>
            )}
            <li className="min-w-0 truncate font-bold text-text-secondary" aria-current="page" title={label}>
              {label}
            </li>
          </ol>
        </nav>

        {/* RIGHT: Search + Bell + Theme + Profile */}
        <div className="flex items-center gap-2 sm:gap-2.5 h-full">
          {/* Sticky search pill: visible on non-home pages or when scrolled past hero */}
          {searchAllowed && (!isHome || isPastHero) && (
            <motion.div
              initial={isHome && !shouldReduceMotion ? { opacity: 0, scale: 0.95, y: -6 } : false}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={
                shouldReduceMotion
                  ? { duration: 0 }
                  : transitions.layout
              }
              className="hidden md:flex h-11 w-52 lg:w-72 xl:w-80 shrink-0 items-center justify-end"
            >
              <button
                type="button"
                disabled={!mounted}
                onClick={(event) => {
                  spawnHankoPress(event);
                  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("open-command-menu"));
                }}
                aria-keyshortcuts={modifier === "⌘" ? "Meta+K" : "Control+K"}
                className="ink-input-wrap w-full justify-between text-xs font-semibold text-text-secondary hover:text-text-primary cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-45"
              >
                <span className="flex items-center gap-2.5 min-w-0 flex-1">
                  <MagnifyingGlass size={16} weight="regular" className="text-text-muted shrink-0" aria-hidden="true" />
                  <span className="truncate text-left">Cari komik…</span>
                </span>
                <kbd aria-hidden="true" className="ink-kbd hidden lg:inline-flex shrink-0">{searchShortcut}</kbd>
              </button>
            </motion.div>
          )}

          <UpdatesBell />

          {/* Theme Toggle */}
          <ThemeToggle />

          {/* User Profile / Login */}
          <DropdownMenu>
              <DropdownMenuTrigger asChild>
                {user ? <IconButton
                  type="button"
                  variant="surface"
                  aria-label="Profil pengguna"
                  className="overflow-hidden p-0"
                >
                  {user.photoURL ? (
                    <Image unoptimized width={44} height={44} src={user.photoURL} alt="" className="object-cover size-full" referrerPolicy="no-referrer" />
                  ) : (
                    <UserCircle size={22} weight="regular" className="text-text-primary" aria-hidden="true" />
                  )}
                </IconButton> : <Button type="button" variant="primary" aria-label="Buka menu akun tamu" className="shrink-0">
                  <UserCircle size={18} weight="regular" aria-hidden="true" /><span>Masuk</span>
                </Button>}
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-60 p-1.5 select-none"
              >
                {user && <>
                <div className="px-3 py-2 border-b border-ink-hairline mb-1">
                  <p className="text-sm font-extrabold text-text-primary truncate">{user.displayName || "Pengguna"}</p>
                  <p className="text-xs text-text-muted truncate mt-0.5">{user.email || ""}</p>
                </div>

                <DropdownMenuItem asChild>
                  <Link
                    href="/account"
                    prefetch={true}
                    className="flex min-h-11 items-center gap-2.5 px-3 py-2 rounded-md text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer"
                  >
                    <UserCircle size={18} weight="regular" />
                    <span>{navigationLabels.account}</span>
                  </Link>
                </DropdownMenuItem>
                </>}

                <IncognitoMenuItem />

                <DropdownMenuItem asChild>
                  <Link
                    href="/help"
                    className="flex min-h-11 items-center gap-2.5 px-3 py-2 rounded-md text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer"
                  >
                    <Question size={18} weight="regular" />
                    <span>{navigationLabels.help}</span>
                  </Link>
                </DropdownMenuItem>

                <DropdownMenuSeparator className="my-1" />

                {user ? <DropdownMenuItem
                  onClick={() => logout()}
                  className="flex min-h-11 items-center gap-2.5 px-3 py-2 rounded-md text-xs font-bold text-danger-text focus:bg-danger-paper focus:text-danger-text cursor-pointer"
                >
                  <SignOut size={18} weight="regular" />
                  <span>Keluar</span>
                </DropdownMenuItem> : <DropdownMenuItem onSelect={() => void loginWithGoogle()} className="flex min-h-11 items-center gap-2.5 px-3 py-2 rounded-md text-xs font-bold text-text-primary cursor-pointer">
                  <UserCircle size={18} weight="regular" aria-hidden="true" />
                  <span>Masuk</span>
                </DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
      </Surface>
    </>
  );
}
