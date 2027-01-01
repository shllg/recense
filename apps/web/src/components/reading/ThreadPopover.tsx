import type { ThreadView } from "@recense/contract";
import { type MouseEvent, type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useLayout } from "../../lib/layout.ts";
import { useReadOnlyReview } from "../../lib/read-only-review.ts";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { keyAlreadyHandled } from "../../lib/tooltip-escape.ts";
import { useThreadForActions } from "../../lib/use-contributor-filter.ts";
import { useShortcutHints } from "../../lib/use-shortcut.tsx";
import { Composer } from "../threads/Composer.tsx";
import { canReplyToThread, ThreadCard } from "../threads/ThreadCard.tsx";
import { Button } from "../ui/Button.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import type { ReaderProps } from "./BlockReader.tsx";

export function ThreadPopover({
  thread,
  focusKey = thread.id,
  root,
  popover,
  index,
  total,
  step,
  close,
  returnFocus,
  anchor,
  layout,
  ...props
}: Pick<ReaderProps, "reviewId" | "revision" | "changedBlocks" | "topics"> & {
  thread: ThreadView;
  focusKey?: string | number;
  root: RefObject<HTMLDivElement | null>;
  popover: RefObject<HTMLDivElement | null>;
  index: number;
  total: number;
  step: (direction: -1 | 1) => void;
  close: (restore?: boolean) => void;
  returnFocus: () => HTMLElement | null;
  anchor: () => { rect: DOMRect; area: { top: number; bottom: number }; container: HTMLElement } | undefined;
  layout: unknown;
}) {
  const readOnly = useReadOnlyReview();
  const fullThread = useThreadForActions(thread);
  const hint = useShortcutHints();
  const phone = useLayout() === "phone";
  const [position, setPosition] = useState({ top: 0, maxHeight: 400 });
  const navigation = useRef<HTMLElement>(null);
  const sequenceInside = useRef(false);
  const openId = thread.id;
  useLayoutEffect(() => {
    sequenceInside.current = false;
    const trackSequence = (event: globalThis.MouseEvent) => {
      if (event.detail > 1) return;
      const surface = phone ? navigation.current?.closest('[role="dialog"]') : popover.current;
      sequenceInside.current = event.target instanceof Node && !!surface?.contains(event.target);
    };
    // Document capture records the sequence origin before the surface's React capture handler runs.
    document.addEventListener("click", trackSequence, true);
    return () => document.removeEventListener("click", trackSequence, true);
  }, [phone, popover]);
  const ignoreContinuationClick = (event: MouseEvent) => {
    if (event.detail > 1 && !sequenceInside.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each new thread starts at the top.
  useLayoutEffect(() => {
    if (!phone && popover.current) popover.current.scrollTop = 0;
  }, [openId, phone, popover]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each user open returns focus to the dialog.
  useLayoutEffect(() => {
    if (phone) return;
    if (!(document.activeElement instanceof HTMLTextAreaElement && popover.current?.contains(document.activeElement)))
      focusReadingTarget(popover.current);
  }, [focusKey, phone, popover]);
  const readAnchor = useEffectEvent(anchor);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new thread or passage layout needs a fresh measurement.
  useLayoutEffect(() => {
    if (phone || !popover.current) return;
    const panel = popover.current;
    const measure = () => {
      const placement = readAnchor();
      if (!placement) return;
      const { rect, area, container } = placement;
      const below = Math.max(0, area.bottom - rect.bottom - 8);
      const above = Math.max(0, rect.top - area.top - 8);
      const available = Math.max(0, area.bottom - area.top - 16);
      const minimum = Math.min(192, available);
      // A passage can fill the viewport. Overlay only when neither side can hold a usable dialog.
      const overlay = below < minimum && above < minimum;
      const up = below < Math.min(448, panel.scrollHeight) && above > below;
      const maxHeight = Math.min(448, overlay ? available : up ? above : below);
      const height = Math.min(panel.scrollHeight, maxHeight);
      const top =
        (overlay ? area.bottom - height - 8 : up ? rect.top - height - 8 : rect.bottom + 8) -
        container.getBoundingClientRect().top;
      setPosition((old) => (old.top === top && old.maxHeight === maxHeight ? old : { top, maxHeight }));
      return container;
    };
    const container = measure();
    if (!container) return;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(panel);
    observer?.observe(container);
    const scroller = container.closest("[data-reading-scroll]");
    if (scroller) observer?.observe(scroller);
    else window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      if (!scroller) window.removeEventListener("resize", measure);
    };
  }, [openId, layout, phone, popover]);
  function stepButton(direction: -1 | 1) {
    const previous = direction === -1;
    const label = previous ? "Previous" : "Next";
    const disabled = previous ? index <= 0 : index >= total - 1;
    const key = disabled || phone ? {} : hint(previous ? "thread.previous" : "thread.next");
    return (
      <Tooltip content={phone ? undefined : `${label} comment`} kbd={key.kbd}>
        <Button
          size="sm"
          disabled={disabled}
          onClick={() => step(direction)}
          aria-keyshortcuts={key["aria-keyshortcuts"]}
        >
          {label}
        </Button>
      </Tooltip>
    );
  }
  const stepper = (
    <nav ref={navigation} className="flex items-center gap-2" aria-label="Comment navigation">
      {stepButton(-1)}
      <span role="status" className="whitespace-nowrap text-13">
        {index + 1} of {total}
      </span>
      {stepButton(1)}
      {!phone && (
        <Button size="sm" onClick={() => close(true)}>
          Close
        </Button>
      )}
    </nav>
  );
  const card = <ThreadCard key={thread.id} {...props} thread={thread} surface="reading" replyInFooter={phone} />;
  return phone ? (
    <Sheet
      portalContainer={document.body}
      side="bottom"
      title="Comment thread"
      open
      returnFocus={() => {
        // A route change or a resize owns the new focus after this sheet unmounts.
        if (!root.current?.isConnected || root.current.querySelector("[data-reading-thread-popover]"))
          return document.activeElement instanceof HTMLElement ? document.activeElement : null;
        return returnFocus();
      }}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        !readOnly &&
        canReplyToThread(fullThread) && (
          <div className="w-full" onClickCapture={ignoreContinuationClick}>
            <Composer
              inline
              embedded
              reviewId={props.reviewId}
              revision={props.revision}
              target={thread.target}
              rowKind={thread.needsYou?.kind}
              answerEdit={
                thread.target.kind === "question"
                  ? { target: thread.target, threadId: thread.id, source: "comments" }
                  : undefined
              }
              topics={props.topics}
              threadId={thread.id}
              returnFocus={() => navigation.current?.closest<HTMLElement>('[role="dialog"]') ?? null}
            />
          </div>
        )
      }
    >
      <div data-reading-thread-sheet className="space-y-4" onClickCapture={ignoreContinuationClick}>
        {stepper}
        {card}
      </div>
    </Sheet>
  ) : (
    <div
      ref={popover}
      className="em-reading-thread-popover"
      data-reading-thread-popover
      role="dialog"
      aria-modal="false"
      aria-label="Comment thread"
      tabIndex={-1}
      style={position}
      onClickCapture={ignoreContinuationClick}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !keyAlreadyHandled(event.nativeEvent) &&
          event.target instanceof Element &&
          event.target.closest('[role="dialog"], [role="alertdialog"]') === event.currentTarget
        ) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <div className="sticky top-0 z-1 border-b border-line-1 bg-surface p-2">{stepper}</div>
      {card}
    </div>
  );
}
