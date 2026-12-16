"use client"

import * as React from "react"
import { CaretDown } from "@phosphor-icons/react"
import { cn } from "@/shared/utils/cn"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

interface SelectOption {
  value: string
  label: React.ReactNode
}

interface CustomSelectProps {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  className?: string
  buttonClassName?: string
  align?: "left" | "right" | "center"
  label?: string
  disabled?: boolean
}

export function CustomSelect({ value, onChange, options, className, buttonClassName, align = "right", label = "Pilih opsi", disabled = false }: CustomSelectProps) {
  const selectedOption = options.find((opt) => opt.value === value) || options[0]

  const alignMap = {
    left: "start",
    center: "center",
    right: "end"
  } as const;

  return (
    <>
      <select
        aria-hidden="true"
        disabled={disabled}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        tabIndex={-1}
        className="sr-only pointer-events-none absolute"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {typeof opt.label === "string" ? opt.label : opt.value}
          </option>
        ))}
      </select>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={`${label}: ${typeof selectedOption?.label === "string" ? selectedOption.label : value}`}
            className={cn("ink-btn ink-btn-secondary group w-full justify-between gap-3 px-4 text-sm font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent data-[state=open]:ring-2 data-[state=open]:ring-ink-primary disabled:cursor-not-allowed disabled:opacity-50", className, buttonClassName)}
          >
            <span className="min-w-0 truncate whitespace-nowrap text-left">
              {selectedOption?.label}
            </span>
            <CaretDown
              size={12}
              weight="regular"
              className="shrink-0 text-text-muted motion-safe:transition-transform motion-safe:duration-300 group-data-[state=open]:rotate-180 group-data-[state=open]:text-accent"
            />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align={alignMap[align]}
          className="min-w-[var(--radix-dropdown-menu-trigger-width)] rounded-md p-1.5"
        >
          <DropdownMenuRadioGroup value={value} onValueChange={onChange} className="flex flex-col gap-0.5">
            {options.map((option) => {
              const isSelected = option.value === value;
              return (
                <DropdownMenuRadioItem
                  key={option.value}
                  value={option.value}
                  className={cn(
                    "flex min-h-11 items-center gap-3 rounded-sm py-2 text-sm font-bold transition-colors cursor-pointer",
                    isSelected
                      ? "bg-accent-soft text-accent focus:bg-accent-soft focus:text-accent"
                      : "text-text-secondary focus:bg-surface-hover focus:text-text-primary"
                  )}
                >
                  <span className="min-w-0 whitespace-normal break-words">{option.label}</span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
