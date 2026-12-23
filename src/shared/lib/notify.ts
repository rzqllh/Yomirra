import { toast as nativeToast, type Action, type ExternalToast } from "sonner";
import type { CSSProperties, ReactNode } from "react";

type Kind = "success" | "info" | "warning" | "error" | "loading";
export type YomirraToastOptions = ExternalToast & {
  /** Absolute deadline for an already-scheduled irreversible action. */
  expiresAt?: number;
};

function isAction(action: ExternalToast["action"]): action is Action {
  return !!action && typeof action === "object" && "onClick" in action && "label" in action;
}

function notify(kind: Kind, title: ReactNode, options: YomirraToastOptions = {}) {
  const { expiresAt, ...rest } = options;
  const duration = kind === "loading" ? Infinity :
    expiresAt !== undefined ? Math.max(0, expiresAt - Date.now()) :
    rest.duration ?? (rest.action || rest.cancel ? 5000 : kind === "warning" || kind === "error" ? 5000 : 3000);
  const fixedDeadline = expiresAt !== undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearDeadline = () => { if (timer !== undefined) clearTimeout(timer); };
  const action = fixedDeadline && isAction(rest.action) ? {
    ...rest.action,
    onClick: (event: Parameters<Action["onClick"]>[0]) => {
      if (Date.now() >= expiresAt!) return;
      clearDeadline();
      if (isAction(rest.action)) rest.action.onClick(event);
    },
  } : rest.action;
  const id = nativeToast[kind](title, {
    ...rest,
    action,
    position: rest.action || rest.cancel ? "bottom-center" : rest.position,
    closeButton: rest.closeButton ?? !(rest.action || rest.cancel),
    duration: fixedDeadline ? Infinity : duration,
    className: [rest.className, Number.isFinite(duration) && "yomirra-toast-timed", fixedDeadline && "yomirra-toast-deadline"].filter(Boolean).join(" "),
    style: { ...rest.style, ...(Number.isFinite(duration) ? { "--toast-duration": `${duration}ms` } : {}) } as CSSProperties,
    ...(fixedDeadline ? { onDismiss: (entry) => { clearDeadline(); rest.onDismiss?.(entry); } } : {}),
  });
  if (fixedDeadline) timer = setTimeout(() => nativeToast.dismiss(id), duration);
  return id;
}

export const toast = {
  success: (title: ReactNode, options?: YomirraToastOptions) => notify("success", title, options),
  info: (title: ReactNode, options?: YomirraToastOptions) => notify("info", title, options),
  warning: (title: ReactNode, options?: YomirraToastOptions) => notify("warning", title, options),
  error: (title: ReactNode, options?: YomirraToastOptions) => notify("error", title, options),
  loading: (title: ReactNode, options?: YomirraToastOptions) => notify("loading", title, options),
  dismiss: (id?: string | number) => nativeToast.dismiss?.(id),
  promise: nativeToast.promise,
  custom: nativeToast.custom,
};
