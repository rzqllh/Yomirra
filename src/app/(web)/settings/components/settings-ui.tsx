import * as React from "react";
import { CaretRight } from "@phosphor-icons/react";
import { cn } from "@/shared/utils/cn";

export function SettingsSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="koma-panel">
      <div className="koma-clip">
        <div className="halftone-header border-b border-ink-primary px-5 py-3.5">
          <h2 className="ink-caption">
            {title}
          </h2>
        </div>
        <div className="flex flex-col p-2">
          {children}
        </div>
      </div>
    </section>
  );
}

export type IconVariant = "default" | "accent" | "danger";

export function IconWrapper({ 
  children, 
  variant = "default",
  className
}: { 
  children: React.ReactNode; 
  variant?: IconVariant;
  className?: string;
}) {
  const styles: Record<IconVariant, string> = {
    default: "bg-surface-muted border border-ink-primary text-text-primary",
    accent: "bg-accent-dim border border-ink-primary text-accent",
    danger: "bg-danger-paper border border-danger-border text-danger-text",
  };

  return (
    <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-md", styles[variant], className)}>
      {children}
    </div>
  );
}

interface SettingsItemProps {
  icon: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  right?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  className?: string;
  wrapOnMobile?: boolean;
}

export function SettingsItem({
  icon,
  title,
  description,
  right,
  onClick,
  danger,
  disabled,
  className,
  wrapOnMobile = false
}: SettingsItemProps) {
  const isInteractive = !!onClick;
  const Wrapper = isInteractive ? "button" : "div";

  return (
    <Wrapper
      onClick={isInteractive && !disabled ? onClick : undefined}
      disabled={disabled}
      className={cn(
        "flex justify-between p-3 rounded-md text-left transition-colors gap-3 w-full min-h-11 outline-none",
        wrapOnMobile ? "flex-col sm:flex-row items-start sm:items-center" : "items-center",
        isInteractive && !disabled && (
          danger
            ? "hover:bg-semantic-error/10 focus-visible:ring-2 focus-visible:ring-semantic-error group cursor-pointer"
            : "hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent group cursor-pointer"
        ),
        disabled && "opacity-50 cursor-not-allowed",
        className
      )}
    >
      <div className={cn("flex items-center gap-3", wrapOnMobile ? "w-full sm:w-auto min-w-0" : "min-w-0")}>
        {icon}
        <div className="min-w-0">
          <div className={cn("text-sm font-bold sm:truncate", danger ? "text-semantic-error" : "text-text-primary")}>
            {title}
          </div>
          {description && (
            <div className={cn("text-xs mt-0.5", !wrapOnMobile && "sm:line-clamp-2", danger ? "text-semantic-error/70" : "text-text-secondary max-w-md")}>
              {description}
            </div>
          )}
        </div>
      </div>
      
      {(right || isInteractive) && (
        <div className={cn("flex items-center gap-2", wrapOnMobile ? "w-full sm:w-auto mt-2 sm:mt-0 shrink-0" : "shrink-0")}>
          {right && <div className={cn(wrapOnMobile ? "flex-1 sm:flex-initial" : "shrink-0")}>{right}</div>}
          {isInteractive && !right && (
            <CaretRight 
              size={16} 
              className={cn(
                "shrink-0 transition-colors",
                danger ? "text-semantic-error/50 group-hover:text-semantic-error" : "text-text-muted group-hover:text-text-primary"
              )} 
            />
          )}
        </div>
      )}
    </Wrapper>
  );
}
