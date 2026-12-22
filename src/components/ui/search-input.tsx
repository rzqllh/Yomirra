import * as React from "react"
import { MagnifyingGlass, X } from "@phosphor-icons/react"
import { IconButton } from "@/components/ui/icon-button"
import { cn } from "@/shared/utils/cn"

export interface SearchInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onSubmit' | 'size'> {
  onSubmitAction?: (e: React.FormEvent, value: string) => void;
  onClear?: () => void;
  shortcut?: string;
  containerClassName?: string;
  variant?: "glass" | "solid" | "raised";
  size?: "default" | "sm";
}

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  ({ className, containerClassName, onSubmitAction, onClear, shortcut, value, onChange, variant = "glass", size = "default", ...props }, ref) => {

    const handleClear = () => {
      onClear?.();
    };

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (onSubmitAction) {
        onSubmitAction(e, value?.toString() || "");
      }
    };

    return (
      <form
        onSubmit={handleSubmit}
        className={cn(
          "ink-input-wrap w-full",
          size === "sm" && "min-h-9 h-9 px-3",
          variant === "solid" && "bg-surface-base",
          variant === "raised" && "bg-surface-raised",
          containerClassName
        )}
      >
        <MagnifyingGlass
          className="size-4.5 text-text-muted shrink-0 transition-colors"
          weight="regular"
        />
        <input
          ref={ref}
          type="text"
          value={value}
          onChange={onChange}
          className={cn(
            "flex-1 bg-transparent text-base md:text-sm font-medium text-text-primary outline-none placeholder:text-text-muted w-full min-w-0 h-full",
            className
          )}
          {...props}
        />
        {value && onClear && (
          <IconButton
            type="button"
            size="sm"
            onClick={handleClear}
            variant="ghost"
            className="border-0 shadow-none text-text-muted hover:text-text-primary shrink-0"
            aria-label="Hapus pencarian"
          >
            <X size={16} weight="regular" />
          </IconButton>
        )}
        {shortcut && (
          <kbd className="ink-kbd hidden lg:inline-flex select-none items-center gap-1">
            {shortcut}
          </kbd>
        )}
      </form>
    )
  }
)

SearchInput.displayName = "SearchInput"
