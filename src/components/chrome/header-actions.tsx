"use client"

import * as React from "react"
import Link from "next/link"
import Image from "next/image"
import { usePathname } from "next/navigation"
import { useTheme } from "next-themes"
import {
  Gear,
  Stack,
  Palette,
  Question,
  SignOut,
  SignIn,
  CaretRight,
} from "@phosphor-icons/react"
import { motion, AnimatePresence } from "motion/react"
import { useMounted } from "@/shared/hooks/use-mounted"
import { UpdatesBell } from "@/components/overlays/updates-bell"
import { IncognitoToggle } from "./incognito-toggle"
import { useAuth } from "@/shared/hooks/use-auth"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { cn } from "@/shared/utils/cn"

export function HeaderActions({ className }: { className?: string } = {}) {
  const pathname = usePathname()
  const isSettingsActive = pathname === "/settings"
  const mounted = useMounted()
  const { theme, resolvedTheme, setTheme } = useTheme()
  const { user, loginWithGoogle, logout } = useAuth()
  const [isMenuOpen, setIsMenuOpen] = React.useState(false)
  const menuRef = React.useRef<HTMLDivElement>(null)

  // Close dropdown on click outside or Escape
  React.useEffect(() => {
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target
      const targetElement = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
      if (targetElement?.closest('[data-sonner-toast][data-visible="true"][data-removed="false"], .network-status-card')) return
      if (menuRef.current && !menuRef.current.contains(target as Node)) {
        setIsMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsMenuOpen(false)
      }
    }
    if (isMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside)
      document.addEventListener("touchstart", handleClickOutside)
      document.addEventListener("keydown", handleKeyDown)
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside)
      document.removeEventListener("touchstart", handleClickOutside)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [isMenuOpen])

  const toggleTheme = () => {
    const nextTheme = resolvedTheme === "dark" || resolvedTheme === "oled" ? "light" : "dark"
    setTheme(nextTheme)
  }

  const currentThemeLabel = !mounted
    ? "..."
    : theme === "system"
      ? "Sistem"
      : resolvedTheme === "oled" ? "OLED Ink" : resolvedTheme === "dark"
        ? "Gelap"
        : "Terang"

  return (
    <div className={cn("relative flex items-center gap-2 shrink-0", className)} ref={menuRef}>
      <UpdatesBell />

      <IconButton
        type="button"
        variant={isSettingsActive ? "primary" : "surface"}
        onClick={() => {
          setIsMenuOpen((prev) => !prev)
        }}
        aria-label="Buka menu akun"
        aria-expanded={isMenuOpen}
        className={cn("relative overflow-hidden p-0 select-none shrink-0")}
      >
        {user?.photoURL ? (
          <Image
            width={44}
            height={44}
            unoptimized
            src={user.photoURL}
            alt=""
            className="size-full object-cover"
            referrerPolicy="no-referrer"
          />
        ) : (
          <Gear
            size={20}
            weight={isSettingsActive ? "fill" : isMenuOpen ? "bold" : "regular"}
            className="shrink-0"
            aria-hidden="true"
          />
        )}
      </IconButton>

      {/* Dropdown Menu Popover */}
      <AnimatePresence>
        {isMenuOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.95 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            data-align="end"
            className="speech-dropdown absolute right-0 top-13 z-overlay w-60 p-1.5 flex flex-col gap-0.5 select-none"
          >
            {/* User Profile Header (if logged in) */}
            {user && (
              <div className="px-3 py-2 border-b border-ink-hairline mb-1">
                <p className="text-sm font-extrabold text-text-primary truncate">
                  {user.displayName || "User"}
                </p>
                <p className="text-xs text-text-muted truncate mt-0.5">
                  {user.email || ""}
                </p>
              </div>
            )}

            {/* 1. Pengaturan aplikasi */}
            <Link
              href="/settings" prefetch={true}
              onClick={() => setIsMenuOpen(false)}
              className={cn(
                "group flex min-h-11 items-center gap-2.5 px-3 py-2 rounded-md text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent",
                isSettingsActive
                  ? "font-extrabold text-accent bg-accent-soft border border-ink-primary"
                  : "font-bold text-text-primary hover:bg-surface-hover"
              )}
            >
              <Gear
                size={18}
                weight={isSettingsActive ? "fill" : "regular"}
                className={cn("shrink-0", isSettingsActive ? "text-accent" : "text-text-muted")}
              />
              <span>Pengaturan</span>
            </Link>

            <Link
              href="/sources"
              onClick={() => setIsMenuOpen(false)}
              className="flex min-h-11 items-center justify-between px-3 py-2 rounded-md text-sm font-bold text-text-primary hover:bg-surface-hover outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="flex items-center gap-2.5">
                <Stack size={18} className="text-text-muted shrink-0" />
                <span>Sumber</span>
              </div>
              <CaretRight size={13} className="text-text-muted" />
            </Link>

            {/* 2. Tema tampilan */}
            <button
              type="button"
              role="switch"
              aria-label="Mode gelap"
              aria-checked={mounted && (resolvedTheme === "dark" || resolvedTheme === "oled")}
              onClick={toggleTheme}
              className="flex min-h-11 items-center justify-between w-full px-3 py-2 rounded-md text-sm font-bold text-text-primary hover:bg-surface-hover text-left cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="flex items-center gap-2.5">
                <Palette size={18} className="text-text-muted shrink-0" />
                <span>Mode gelap</span>
              </div>
              <div className="flex items-center gap-1 text-xs font-bold text-text-muted">
                <span className="sr-only">{currentThemeLabel}</span>
                <span aria-hidden className={cn("rounded-full w-10 p-1", mounted && resolvedTheme !== "light" ? "bg-accent" : "bg-text-muted")}>
                  <span className={cn("block size-4 rounded-full bg-accent-on motion-safe:transition-transform", mounted && resolvedTheme !== "light" && "translate-x-4")} />
                </span>
              </div>
            </button>

            <IncognitoToggle />

            {/* 3. Pusat bantuan */}
            <Link
              href="/help"
              onClick={() => setIsMenuOpen(false)}
              className="flex min-h-11 items-center justify-between px-3 py-2 rounded-md text-sm font-bold text-text-primary hover:bg-surface-hover outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="flex items-center gap-2.5">
                <Question size={18} className="text-text-muted shrink-0" />
                <span>Pusat bantuan</span>
              </div>
              <CaretRight size={13} className="text-text-muted" />
            </Link>

            {/* Divider */}
            <div className="my-1 border-t border-ink-hairline" />

            {/* 4. Keluar akun / Masuk akun */}
            {user ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setIsMenuOpen(false)
                  logout()
                }}
                className="w-full justify-start min-h-11"
              >
                <SignOut size={16} weight="bold" className="shrink-0" />
                <span>Keluar</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setIsMenuOpen(false)
                  loginWithGoogle()
                }}
                className="w-full justify-center min-h-11"
              >
                <SignIn size={16} weight="bold" className="shrink-0" />
                <span>Masuk</span>
              </Button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
