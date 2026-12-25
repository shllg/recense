import * as Primitive from "@radix-ui/react-dialog";
import { Slot } from "@radix-ui/react-slot";
import { type ComponentProps, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useLayout } from "../../lib/layout.ts";
import { type MenuOrigin, placeDialog } from "./menu-origin.ts";
import { isToastInteraction, overlayClass } from "./overlay.ts";
import { cn } from "./utils.ts";

export interface DialogProps {
  title: ReactNode;
  titleClassName?: string;
  contentClassName?: string;
  description: ReactNode;
  /** Mark the least destructive action (usually Cancel) with data-autofocus. */
  actions: ReactNode;
  children?: ReactNode;
  open: boolean;
  /** The menu this dialog was picked from. It opens in the menu's place on tablet and desktop, centred on the phone or without an origin. */
  origin?: MenuOrigin | null;
  onOpenChange: (open: boolean) => void;
  onInteractOutside?: ComponentProps<typeof Primitive.Content>["onInteractOutside"];
  /** Gets focus back when the element focused at opening is gone, as a menu item is. */
  returnFocus?: RefObject<HTMLElement | null>;
  /** Return focus to `returnFocus` even when the element focused at opening is still there (it may be disabled). */
  preferReturnFocus?: boolean;
}

function DialogContent({
  origin,
  ref,
  className,
  ...props
}: ComponentProps<typeof Primitive.Content> & Pick<DialogProps, "origin">) {
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const menu = useLayout() === "phone" ? null : origin;
  useLayoutEffect(() => {
    if (!content || !menu) return;
    const viewport = window.visualViewport;
    const place = () => {
      const layout = {
        left: 0,
        top: 0,
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      };
      const { left, top } = placeDialog(
        menu,
        { width: content.offsetWidth, height: content.offsetHeight },
        viewport
          ? { left: viewport.offsetLeft, top: viewport.offsetTop, width: viewport.width, height: viewport.height }
          : layout,
        layout,
      );
      content.style.left = `${left}px`;
      content.style.top = `${top}px`;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(content, { box: "border-box" });
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      observer?.disconnect();
      content.style.left = "";
      content.style.top = "";
    };
  }, [content, menu]);
  return (
    <Slot ref={ref}>
      <Primitive.Content
        {...props}
        ref={setContent}
        className={cn(
          "fixed z-[calc(var(--z-sheet)+1)] flex max-h-[85dvh] w-[min(440px,92%)] animate-[em-fade_var(--dur-2)_var(--ease-out)] flex-col overflow-y-auto rounded-xl border border-line-1 bg-surface shadow-3",
          !menu && "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
          className,
        )}
      />
    </Slot>
  );
}

export function Dialog({
  title,
  titleClassName,
  contentClassName,
  description,
  actions,
  children,
  open,
  origin,
  onOpenChange,
  onInteractOutside,
  returnFocus,
  preferReturnFocus = false,
}: DialogProps) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Portal>
        <Primitive.Overlay className={overlayClass} />
        <DialogContent
          className={contentClassName}
          origin={origin}
          role="alertdialog"
          onInteractOutside={(event) => {
            if (isToastInteraction(event)) event.preventDefault();
            else onInteractOutside?.(event);
          }}
          onOpenAutoFocus={(event) => {
            opener.current =
              document.activeElement instanceof HTMLElement && document.activeElement !== document.body
                ? document.activeElement
                : null;
            const initial =
              event.target instanceof HTMLElement && event.target.querySelector<HTMLElement>("[data-autofocus]");
            if (initial) {
              event.preventDefault();
              initial.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            const preferred = preferReturnFocus && returnFocus?.current?.isConnected ? returnFocus.current : null;
            const target = preferred ?? (opener.current?.isConnected ? opener.current : returnFocus?.current);
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          <div className="px-5 pt-5 pb-1">
            <Primitive.Title
              className={cn("m-0 mb-1.5 font-sans text-18 font-semibold leading-(--lh-snug) text-fg-1", titleClassName)}
            >
              {title}
            </Primitive.Title>
            <Primitive.Description className="m-0 font-sans text-14 font-normal leading-(--lh-body) text-pretty text-fg-2">
              {description}
            </Primitive.Description>
            {children}
          </div>
          <div className="flex justify-end gap-2 px-5 pt-4 pb-5">{actions}</div>
        </DialogContent>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
