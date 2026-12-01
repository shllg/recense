import { MessageSquarePlus } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { useCommentOffers } from "../../lib/comment-offer.tsx";
import { plural } from "../../lib/count.ts";
import { useShortcut } from "../../lib/use-shortcut.tsx";
import { Button } from "../ui/Button.tsx";

export function CommentBar() {
  const {
    state: { offer },
    meta: { bar, guardUntil },
  } = useCommentOffers();
  const latched = useRef<typeof offer>(null);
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
      if (!offer?.comment) return false;
      offer.comment();
      return true;
    },
    { when: () => !!offer?.comment },
  );
  if (!offer) return null;
  const words = offer.quote.trim().split(/\s+/, 13);
  const preview = words.length > 12 ? `${words.slice(0, 12).join(" ")}…` : offer.quote;
  const press = (event: React.PointerEvent) => {
    event.preventDefault();
    latched.current = offer;
    guardUntil.current = Infinity;
  };
  const act = (action: "cancel" | "comment") => {
    const target = Date.now() < guardUntil.current && latched.current?.owner === offer.owner ? latched.current : offer;
    latched.current = null;
    guardUntil.current = 0;
    target[action]?.();
  };
  return (
    <section
      ref={bar}
      aria-label="Comment actions"
      className="flex shrink-0 touch-manipulation select-none items-center gap-2 border-t border-line-1 bg-surface px-3 py-1.5 [-webkit-touch-callout:none]"
    >
      <div role="status" className="min-w-0 flex-1 text-13">
        {offer.error ?? (offer.kind === "pick" ? `1 ${plural(1, "paragraph")} picked` : "Text selected")}
        {offer.quote && (
          <bdi dir="auto" className="block truncate text-fg-2">
            {preview}
          </bdi>
        )}
      </div>
      <Button variant="ghost" className="min-h-[44px]" onPointerDown={press} onClick={() => act("cancel")}>
        Cancel
      </Button>
      {offer.comment && (
        <Button
          variant="primary"
          icon={MessageSquarePlus}
          className="min-h-[44px]"
          onPointerDown={press}
          onClick={() => act("comment")}
        >
          Comment
        </Button>
      )}
    </section>
  );
}
