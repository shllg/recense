import { Link, MessageSquarePlus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { focusEndsCommentOffer, useCommentOffers } from "../../lib/comment-offer.tsx";
import { focusReadingTarget } from "../../lib/reading-focus.ts";
import { hasOpenOverlay } from "../../lib/shortcuts.ts";
import { consumeEscape, keyAlreadyHandled } from "../../lib/tooltip-escape.ts";
import { useShortcut, useShortcutHints } from "../../lib/use-shortcut.tsx";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

const rowClassName = "shrink-0 border-t border-line-1 bg-surface";
// Allow for a double-click inside an HTML doc frame, whose pointer events stay inside the frame.
const COMMENT_ROW_LINGER_MS = 800;

export function CommentBar() {
  const hint = useShortcutHints();
  const {
    state: { offer },
    actions: { current, copySpot },
    meta: { bar, guardUntil, copyPress },
  } = useCommentOffers();
  const hasOffer = !!offer;
  const [hadOffer, setHadOffer] = useState(hasOffer);
  const [rowHeight, setRowHeight] = useState(0);
  const [lingering, setLingering] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const commentButton = useRef<HTMLButtonElement>(null);
  const pointerHeld = useRef(false);
  // Keeping the row between clicks prevents the growing reading pane from clamping scrollTop and moving the text.
  if (hadOffer !== hasOffer) {
    setHadOffer(hasOffer);
    setLingering(!hasOffer);
  }
  useLayoutEffect(() => {
    if (offer?.kind === "pick" && offer.focus) focusReadingTarget(commentButton.current);
  }, [offer]);
  useLayoutEffect(() => {
    const section = bar.current;
    if (!hasOffer || !section) return;
    const measure = () => {
      setRowHeight(section.getBoundingClientRect().height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(section, { box: "border-box" });
    return () => observer.disconnect();
  }, [bar, hasOffer]);
  useLayoutEffect(() => {
    if (lingering && placeholder.current?.parentElement?.querySelector(":scope > [data-bottom-bar]:not([hidden])")) {
      setLingering(false);
    }
  }, [lingering]);
  useEffect(() => {
    let timer: number;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (pointerHeld.current) restart();
        else setLingering(false);
      }, COMMENT_ROW_LINGER_MS);
    };
    const onPointer = (event: PointerEvent) => {
      pointerHeld.current = event.type === "pointerdown";
      if (lingering) restart();
    };
    if (lingering) restart();
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("pointerup", onPointer, true);
    document.addEventListener("pointercancel", onPointer, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("pointerup", onPointer, true);
      document.removeEventListener("pointercancel", onPointer, true);
      window.clearTimeout(timer);
    };
  }, [lingering]);
  const latched = useRef<typeof offer>(null);
  const latest = useRef(offer);
  useLayoutEffect(() => {
    latest.current = offer;
  });
  const owner = offer?.owner;
  // A frame can withdraw an offer even while a button is held.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A press belongs to this uninterrupted offer from one surface.
  useLayoutEffect(
    () => () => {
      latched.current = null;
      guardUntil.current = 0;
    },
    [owner, guardUntil],
  );
  useShortcut(
    "thread.comment",
    () => {
      const active = current();
      if (!active?.comment) return false;
      active.comment();
      return true;
    },
    { when: () => !!offer?.comment && !focusEndsCommentOffer(document.activeElement) },
  );
  // Esc clears a selection offer even when focus rests on the page body after a mouse selection.
  useEffect(() => {
    if (!hasOffer) return;
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        keyAlreadyHandled(event) ||
        event.isComposing ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        hasOpenOverlay() ||
        (event.target instanceof Element &&
          event.target.closest("form, input, textarea, select, [contenteditable]:not([contenteditable=false])"))
      )
        return;
      consumeEscape(event);
      latest.current?.cancel();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [hasOffer]);
  if (!offer) {
    return lingering ? (
      <div ref={placeholder} aria-hidden="true" inert className={rowClassName} style={{ height: rowHeight }} />
    ) : null;
  }
  const commentHint = hint("thread.comment");
  const noun = offer.kind === "pick" ? (offer.noun ?? (offer.heading ? "heading" : "paragraph")) : undefined;
  const passage = offer.kind === "pick" ? `the picked ${noun}` : "the selected text";
  const words = offer.quote.trim().split(/\s+/, 13);
  const preview = words.length > 12 ? `${words.slice(0, 12).join(" ")}…` : offer.quote;
  const press = (event: React.PointerEvent, copy = false) => {
    event.preventDefault();
    latched.current = offer;
    if (copy) copyPress.current = offer;
    guardUntil.current = Infinity;
  };
  const act = (action: "cancel" | "copy" | "comment") => {
    const target = Date.now() < guardUntil.current && latched.current?.owner === offer.owner ? latched.current : offer;
    latched.current = null;
    guardUntil.current = 0;
    if (action === "copy") {
      if (target.link) copySpot?.(target.link);
    } else target[action]?.();
  };
  return (
    <section
      ref={bar}
      aria-label="Comment actions"
      className={`${rowClassName} flex touch-manipulation select-none items-center gap-2 px-3 py-1.5 [-webkit-touch-callout:none]`}
    >
      <div role="status" className="min-w-0 flex-1 text-13">
        {offer.error ?? (offer.kind === "pick" ? `1 ${noun} picked` : "Text selected")}
        {offer.quote && (
          <bdi dir="auto" className="block truncate text-fg-2">
            {preview}
          </bdi>
        )}
      </div>
      <Button variant="ghost" className="min-h-[44px]" onPointerDown={press} onClick={() => act("cancel")}>
        Cancel
      </Button>
      {offer.link && copySpot && (
        <Tooltip content={`Copy a link to ${passage}`}>
          <Button
            variant="ghost"
            icon={Link}
            className="min-h-[44px] max-md:min-w-[44px]"
            onPointerDown={(event) => press(event, true)}
            onClick={() => act("copy")}
          >
            <span className="max-md:sr-only">Copy link</span>
          </Button>
        </Tooltip>
      )}
      {offer.comment && (
        <Tooltip content={`Comment on ${passage}`} kbd={commentHint.kbd}>
          <Button
            ref={commentButton}
            aria-keyshortcuts={commentHint["aria-keyshortcuts"]}
            variant="primary"
            icon={MessageSquarePlus}
            className="min-h-[44px]"
            onPointerDown={press}
            onClick={() => act("comment")}
          >
            Comment
          </Button>
        </Tooltip>
      )}
    </section>
  );
}
