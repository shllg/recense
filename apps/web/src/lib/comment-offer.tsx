import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { focusReadingTarget } from "./reading-focus.ts";

type Offer = {
  quote: string;
  paragraph?: HTMLElement | null;
  cancel: () => void;
  returnFocus: () => HTMLElement | null;
} & (
  | { kind: "pick"; blockId?: string; comment: () => void; error?: never }
  | { kind: "selection"; error?: never; comment: () => void }
  | { kind: "selection"; error: string; comment?: never }
);
type Surface = RefObject<HTMLElement | null>;

export function focusEndsCommentOffer(target: EventTarget | null, hasOffer = true) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    !!target.closest("form, input, textarea, select, [contenteditable]:not([contenteditable=false])") ||
    (hasOffer &&
      !!target.closest(
        "[data-reading-thread-popover], :is([role=dialog], [role=alertdialog], [role=menu]):not([data-state=closed])",
      ))
  );
}

type OwnedOffer = Offer & { owner: Surface };
type CommentOffers = {
  state: { offer: OwnedOffer | null };
  actions: {
    current: () => OwnedOffer | null;
    show: (offer: OwnedOffer) => void;
    clear: (owner: Surface, kind?: Offer["kind"]) => void;
  };
  meta: { bar: RefObject<HTMLElement | null>; guardUntil: RefObject<number>; mouseHeld: RefObject<boolean> };
};

// Read-only samples render the same readers outside a review.
const CommentContext = createContext<CommentOffers>({
  state: { offer: null },
  actions: { current: () => null, show() {}, clear() {} },
  meta: { bar: { current: null }, guardUntil: { current: 0 }, mouseHeld: { current: false } },
});

export function CommentOfferProvider({ children }: { children: ReactNode }) {
  const [offer, setOffer] = useState<OwnedOffer | null>(null);
  // Frame messages can arrive back to back before React renders the next bar.
  const latest = useRef<OwnedOffer | null>(null);
  const current = useCallback(() => latest.current, []);
  const show = useCallback((next: OwnedOffer | null) => {
    latest.current = next;
    setOffer(next);
  }, []);
  const bar = useRef<HTMLElement>(null);
  const pendingReturn = useRef<Offer["returnFocus"] | null>(null);
  const guardUntil = useRef(0);
  const mouseHeld = useRef(false);
  const clear = useCallback(
    (owner: Surface, kind?: Offer["kind"]) => {
      const previous = latest.current;
      if (previous?.owner !== owner || (kind && previous.kind !== kind)) return;
      if (bar.current?.contains(document.activeElement)) pendingReturn.current = previous.returnFocus;
      show(null);
    },
    [show],
  );
  useLayoutEffect(() => {
    const restore = pendingReturn.current;
    pendingReturn.current = null;
    // The bar has unmounted. A composer or another control may already have taken focus.
    if (!offer && restore && document.activeElement === document.body) focusReadingTarget(restore());
  }, [offer]);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      mouseHeld.current = event.pointerType === "mouse";
    };
    const end = () => {
      mouseHeld.current = false;
      if (guardUntil.current === Infinity) guardUntil.current = Date.now() + 600;
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
    };
  }, []);
  return (
    <CommentContext
      value={{ state: { offer }, actions: { current, show, clear }, meta: { bar, guardUntil, mouseHeld } }}
    >
      {children}
    </CommentContext>
  );
}

export const useCommentOffers = () => use(CommentContext);

export function useCommentSurface(owner: Surface) {
  const {
    state: { offer },
    actions,
    meta,
  } = useCommentOffers();
  const { current, show, clear } = actions;
  const currentOffer = useCallback(() => {
    const value = current();
    return value?.owner === owner ? value : null;
  }, [current, owner]);
  const dismiss = useCallback((kind?: Offer["kind"]) => clear(owner, kind), [owner, clear]);
  const propose = useCallback(
    (next: Offer) => {
      if (!owner.current || owner.current.closest("[hidden], [inert]")) return;
      show({ ...next, owner });
    },
    [owner, show],
  );
  useLayoutEffect(() => {
    // The tablet Diff tab hides its reading pane without unmounting the reader.
    const pane = owner.current?.closest<HTMLElement>("[data-reading-scroll]");
    const observer = new MutationObserver(() => {
      if (pane?.hidden) dismiss();
    });
    if (pane) observer.observe(pane, { attributes: true, attributeFilter: ["hidden"] });
    return () => {
      observer.disconnect();
      dismiss();
    };
  }, [owner, dismiss]);
  return { offer: offer?.owner === owner ? offer : null, currentOffer, propose, dismiss, ...meta };
}
