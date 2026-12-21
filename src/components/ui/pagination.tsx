import * as React from "react"
import { CaretLeft, CaretRight, CaretDoubleLeft, CaretDoubleRight, DotsThree } from "@phosphor-icons/react"
import { ButtonProps } from "@/components/ui/button"
import { cn } from "@/shared/utils/cn"

const Pagination = ({ className, ...props }: React.ComponentProps<"nav">) => (
  <nav
    role="navigation"
    aria-label="Paginasi"
    className={cn("mx-auto flex w-full justify-center", className)}
    {...props}
  />
)
Pagination.displayName = "Pagination"

const PaginationContent = React.forwardRef<
  HTMLUListElement,
  React.ComponentProps<"ul">
>(({ className, ...props }, ref) => (
  <ul
    ref={ref}
    className={cn("flex flex-row flex-wrap items-center justify-center gap-1", className)}
    {...props}
  />
))
PaginationContent.displayName = "PaginationContent"

const PaginationItem = React.forwardRef<
  HTMLLIElement,
  React.ComponentProps<"li">
>(({ className, ...props }, ref) => (
  <li ref={ref} className={cn("", className)} {...props} />
))
PaginationItem.displayName = "PaginationItem"

type PaginationLinkProps = {
  isActive?: boolean
} & Pick<ButtonProps, "size"> &
  Omit<React.ComponentProps<"button">, "type">

const PaginationLink = ({
  className,
  isActive = false,
  disabled,
  size = "icon",
  children,
  ...props
}: PaginationLinkProps) => {
  const isNavButton = size === "default" || size === "sm";
  const baseClassName = cn(
    isNavButton
      ? "ink-btn ink-btn-sm min-h-9"
      : "ink-chip min-w-9 min-h-9 px-2.5 font-mono text-xs",
    isActive && "bg-accent text-accent-on",
    className
  );

  if (isActive) {
    return (
      <span
        aria-current="page"
        data-state="active"
        className={cn(baseClassName, "cursor-default")}
      >
        {children}
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true"}
      data-state="inactive"
      className={cn(
        baseClassName,
        "cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 disabled:pointer-events-none"
      )}
      {...props}
    >
      {children}
    </button>
  );
}
PaginationLink.displayName = "PaginationLink"

const PaginationPrevious = ({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) => (
  <PaginationLink
    aria-label="Ke halaman sebelumnya"
    size="default"
    className={cn("gap-1 pl-2.5", className)}
    {...props}
  >
    <CaretLeft size={16} weight="regular" aria-hidden="true" />
    <span className="sr-only sm:not-sr-only sm:text-xs">Sebelumnya</span>
  </PaginationLink>
)
PaginationPrevious.displayName = "PaginationPrevious"

const PaginationNext = ({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) => (
  <PaginationLink
    aria-label="Ke halaman berikutnya"
    size="default"
    className={cn("gap-1 pr-2.5", className)}
    {...props}
  >
    <span className="sr-only sm:not-sr-only sm:text-xs">Berikutnya</span>
    <CaretRight size={16} weight="regular" aria-hidden="true" />
  </PaginationLink>
)
PaginationNext.displayName = "PaginationNext"

const PaginationPrevious10 = ({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) => (
  <PaginationLink
    aria-label="Mundur 10 halaman"
    size="sm"
    className={cn("ink-btn-icon-sm", className)}
    {...props}
  >
    <CaretDoubleLeft size={16} weight="regular" aria-hidden="true" />
  </PaginationLink>
)
PaginationPrevious10.displayName = "PaginationPrevious10"

const PaginationNext10 = ({
  className,
  ...props
}: React.ComponentProps<typeof PaginationLink>) => (
  <PaginationLink
    aria-label="Maju 10 halaman"
    size="sm"
    className={cn("ink-btn-icon-sm", className)}
    {...props}
  >
    <CaretDoubleRight size={16} weight="regular" aria-hidden="true" />
  </PaginationLink>
)
PaginationNext10.displayName = "PaginationNext10"

const PaginationEllipsis = ({
  className,
  ...props
}: React.ComponentProps<"span">) => (
  <span
    aria-hidden="true"
    className={cn("flex h-9 w-9 items-center justify-center", className)}
    {...props}
  >
    <DotsThree size={16} weight="regular" className="text-text-muted" aria-hidden="true" />
  </span>
)
PaginationEllipsis.displayName = "PaginationEllipsis"

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationNext10,
  PaginationPrevious10,
}
