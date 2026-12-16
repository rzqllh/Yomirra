"use client"

import * as React from "react"
import { motion, useReducedMotion } from "motion/react"
import { cn } from "@/shared/utils/cn"
import { transitions } from "@/shared/lib/motion/tokens"

interface ToggleSwitchProps extends React.InputHTMLAttributes<HTMLInputElement> {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  label?: string
}

export const ToggleSwitch = React.forwardRef<HTMLInputElement, ToggleSwitchProps>(
  ({ className, checked, onCheckedChange, label, id, ...props }, ref) => {
    const defaultId = React.useId()
    const elementId = id || defaultId
    const reducedMotion = useReducedMotion()

    return (
      <div className={cn("relative inline-flex min-h-11 items-center gap-3 cursor-pointer has-[:disabled]:cursor-not-allowed text-sm font-semibold text-text-primary", className)}>
        <input
          type="checkbox"
          id={elementId}
          aria-label={label}
          className="peer absolute inset-0 z-10 m-0 size-full cursor-inherit opacity-0"
          checked={checked}
          onChange={(e) => onCheckedChange(e.target.checked)}
          ref={ref}
          {...props}
        />
        <span
          aria-hidden="true"
          data-state={checked ? "checked" : "unchecked"}
          className="ink-switch peer-disabled:opacity-45 peer-disabled:cursor-not-allowed peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink-primary"
        >
          <motion.span
            initial={false}
            animate={{ x: checked ? 22 : 0 }}
            transition={reducedMotion ? { duration: 0 } : transitions.snappy}
            className="ink-switch-thumb grid place-items-center"
          />
        </span>
      </div>
    )
  }
)

ToggleSwitch.displayName = "ToggleSwitch"
