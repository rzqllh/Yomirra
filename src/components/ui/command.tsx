"use client"

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { MagnifyingGlass, X } from "@phosphor-icons/react"
import { cn } from "@/shared/utils/cn"
import { Dialog, DialogPortal, DialogOverlay, DialogTitle, DialogDescription } from "@/components/ui/dialog"

const Command = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive>
>(({ className, ...props }, ref) => (
  <CommandPrimitive
    ref={ref}
    className={cn(
      "koma-clip flex min-h-0 w-full flex-1 flex-col text-text-primary",
      className
    )}
    {...props}
  />
))
Command.displayName = CommandPrimitive.displayName

type CommandDialogProps = React.ComponentPropsWithoutRef<typeof Dialog> &
  Pick<React.ComponentPropsWithoutRef<typeof CommandPrimitive>, "shouldFilter" | "filter">

const CommandDialog = ({ children, shouldFilter, filter, ...props }: CommandDialogProps) => {
  const [viewport, setViewport] = React.useState<{ height: number; offset: number; width: number; left: number; scale: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!props.open) return;
    const visual = window.visualViewport;
    const measure = () => setViewport({ height: visual?.height ?? window.innerHeight, offset: visual?.offsetTop ?? 0, width: visual?.width ?? window.innerWidth, left: visual?.offsetLeft ?? 0, scale: visual?.scale ?? 1 });
    let frame = 0;
    const update = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    measure();
    visual?.addEventListener("resize", update);
    visual?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      visual?.removeEventListener("resize", update);
      visual?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [props.open]);

  return (
    <Dialog {...props}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          className="command-dialog-content koma-panel fixed max-w-xl flex min-h-0 flex-col overflow-hidden text-text-primary outline-none"
          style={viewport ? {
            "--command-x": viewport.scale === 1 && viewport.left === 0 ? "50%" : `${viewport.left + viewport.width / 2}px`,
            "--command-y": `${viewport.offset + viewport.height / 2}px`,
            "--command-width": `${viewport.width}px`,
            "--command-height": `${viewport.height}px`,
          } as React.CSSProperties : undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
          }}
        >
          <DialogTitle className="sr-only">Pencarian cepat</DialogTitle>
          <DialogDescription className="sr-only">Cari judul di sumber Jelajah yang dipilih.</DialogDescription>
          <Command
            label="Pencarian cepat di sumber Jelajah"
            shouldFilter={shouldFilter}
            filter={filter}
            onKeyDown={event => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              const root = event.currentTarget;
              // cmdk's scrollIntoView can target the clipped dialog ancestor
              // instead of the actual list at a keyboard-shortened viewport.
              requestAnimationFrame(() => requestAnimationFrame(() => {
                if (!root.isConnected) return;
                const list = root.querySelector<HTMLElement>("[cmdk-list]");
                const selected = list?.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]');
                if (!list || !selected) return;
                const viewport = list.getBoundingClientRect();
                const item = selected.getBoundingClientRect();
                if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom;
                else if (item.top < viewport.top) list.scrollTop -= viewport.top - item.top;
              }));
            }}
          >
            {children}
          </Command>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  )
}

const CommandInput = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Input>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input>
>(({ className, ...props }, ref) => (
  <div className="halftone-header flex shrink-0 items-center gap-3 border-b border-ink-primary p-3 sm:p-4">
    <div className="ink-input-wrap relative min-w-0 flex-1" cmdk-input-wrapper="">
      <MagnifyingGlass className="size-5 shrink-0 text-text-secondary" weight="bold" />
      <CommandPrimitive.Input
        ref={ref}
        className={cn(
          "min-w-0 flex-1 bg-transparent text-base font-semibold outline-none placeholder:text-text-muted placeholder:font-normal text-text-primary disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        {...props}
      />
    </div>
    <DialogPrimitive.Close className="ink-btn ink-btn-icon shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2" aria-label="Tutup">
      <X size={18} weight="bold" />
    </DialogPrimitive.Close>
  </div>
))
CommandInput.displayName = CommandPrimitive.Input.displayName

const CommandList = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.List>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.List
    ref={ref}
    className={cn("max-h-75 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y", className)}
    {...props}
  />
))
CommandList.displayName = CommandPrimitive.List.displayName

const CommandEmpty = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Empty>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>
>((props, ref) => (
  <CommandPrimitive.Empty
    ref={ref}
    className="py-6 text-center text-sm text-text-muted"
    {...props}
  />
))
CommandEmpty.displayName = CommandPrimitive.Empty.displayName

const CommandGroup = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Group>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Group
    ref={ref}
    className={cn(
      "overflow-hidden p-1 text-text-primary [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-text-muted",
      className
    )}
    {...props}
  />
))
CommandGroup.displayName = CommandPrimitive.Group.displayName

const CommandSeparator = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 h-px bg-border-default", className)}
    {...props}
  />
))
CommandSeparator.displayName = CommandPrimitive.Separator.displayName

const CommandItem = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex cursor-pointer select-none items-center rounded-md px-3 py-2.5 text-sm outline-none transition-colors aria-selected:bg-accent-dim aria-selected:text-accent hover:bg-surface-hover active:scale-[0.99]",
      className
    )}
    {...props}
  />
))
CommandItem.displayName = CommandPrimitive.Item.displayName

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandSeparator,
}
