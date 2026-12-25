import { Check, CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import { IconButton } from "./IconButton.tsx";
import { activeSheet, inToast, recordToastPress, tabBetweenSheetAndToast } from "./overlay.ts";
import { cn } from "./utils.ts";

export interface ToastMessage {
  title: string;
  description?: string;
  action?: { label: string; onSelect: () => void };
  tone?: "neutral" | "success" | "info" | "danger";
}
export interface ToastProps extends ToastMessage {
  onClose: () => void;
}
const icons = { neutral: Check, success: CircleCheck, info: Info, danger: CircleAlert };
const colors = {
  neutral: "text-fg-inverse",
  success: "text-(--green-400)",
  info: "text-(--blue-400)",
  danger: "text-(--red-400)",
};

export function Toast({ title, description, tone = "neutral", action, onClose }: ToastProps) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const previous = useRef<HTMLElement | null>(null);
  const restoreFocus = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    return () => {
      if (!node.contains(document.activeElement)) return;
      const sheet = activeSheet();
      const target = previous.current;
      if (target?.isConnected && (!sheet || sheet.contains(target))) target.focus({ preventScroll: true });
      if (sheet && !sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
    };
  }, []);
  const duration = action ? 8000 : 3200;
  useEffect(() => {
    if (hover || focus) return;
    const timer = window.setTimeout(onClose, duration);
    return () => window.clearTimeout(timer);
  }, [hover, focus, duration, onClose]);
  return (
    <div
      ref={restoreFocus}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocusCapture={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        previous.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
        setFocus(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}
      className="pointer-events-auto flex min-w-[min(260px,100%)] max-w-[380px] animate-[em-sheet-up_var(--dur-3)_var(--ease-out)] items-start gap-2.5 rounded-lg bg-inverse py-2.5 pr-2 pl-3 font-sans text-13 font-medium leading-(--lh-snug) text-fg-inverse shadow-3"
    >
      <Icon icon={icons[tone]} className={cn("mt-px", colors[tone])} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-px wrap-break-word">
        <span>{title}</span>
        {description && (
          <span className="font-sans text-12 font-normal leading-(--lh-snug) opacity-75">{description}</span>
        )}
        {action && (
          <Button
            size="sm"
            className="mt-1 self-start [@media(pointer:coarse)]:min-h-(--touch-min)"
            onClick={() => {
              flushSync(onClose);
              action.onSelect();
            }}
          >
            {action.label}
          </Button>
        )}
      </div>
      <IconButton
        label="Dismiss"
        icon={X}
        size="sm"
        onClick={onClose}
        className="size-6 text-inherit opacity-70 [@media(pointer:coarse)]:size-10"
      />
    </div>
  );
}

// Only affect the caller's own toast, and only while it is still visible.
interface ToastHandle {
  close: () => void;
  replace: (message: ToastMessage) => boolean;
}
const ToastContext = createContext<{ show: (message: ToastMessage) => ToastHandle } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const shown = useRef<ToastHandle | null>(null);
  const [toast, setToast] = useState<{ id: number; message: ToastMessage; close: () => void } | null>(null);
  const show = useCallback((message: ToastMessage) => {
    const handle: ToastHandle = {
      close() {
        if (shown.current !== handle) return;
        shown.current = null;
        setToast(null);
      },
      replace(message) {
        if (shown.current !== handle) return false;
        setToast({ id: ++nextId.current, message, close: handle.close });
        return true;
      },
    };
    shown.current = handle;
    handle.replace(message);
    return handle;
  }, []);
  const context = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={context}>
      {children}
      {createPortal(
        <div
          data-recense-toast
          onKeyDown={tabBetweenSheetAndToast}
          onFocus={(event) => {
            const sheet = activeSheet();
            if (sheet && (sheet.contains(event.relatedTarget) || inToast(event.relatedTarget))) event.stopPropagation();
          }}
          onBlur={(event) => {
            if (activeSheet() && inToast(event.relatedTarget)) event.stopPropagation();
          }}
          onPointerDownCapture={(event) => recordToastPress(event.nativeEvent)}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--sendbar-h)+var(--tabbar-h)+var(--space-4)+env(safe-area-inset-bottom))] z-(--z-toast) flex justify-center md:bottom-[calc(var(--sendbar-h)+var(--space-4)+env(safe-area-inset-bottom))]"
        >
          {toast && <Toast key={toast.id} {...toast.message} onClose={toast.close} />}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast requires a ToastProvider");
  return context;
}
