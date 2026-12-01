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

type Offer = { quote: string; cancel: () => void } & (
  | { kind: "pick"; blockId: string; comment: () => void; error?: never }
  | { kind: "selection"; error?: never; comment: () => void }
  | { kind: "selection"; error: string; comment?: never }
);
type Surface = RefObject<HTMLElement | null>;
type OwnedOffer = Offer & { owner: Surface };
type CommentOffers = {
  state: { offer: OwnedOffer | null };
  actions: { show: (offer: OwnedOffer) => void; clear: (owner: Surface, kind?: Offer["kind"]) => void };
  meta: { bar: RefObject<HTMLElement | null>; guardUntil: RefObject<number>; mouseHeld: RefObject<boolean> };
};

// Read-only samples render the same readers outside a review.
const CommentContext = createContext<CommentOffers>({
  state: { offer: null },
  actions: { show() {}, clear() {} },
  meta: { bar: { current: null }, guardUntil: { current: 0 }, mouseHeld: { current: false } },
});

export function CommentOfferProvider({ children }: { children: ReactNode }) {
  const [offer, show] = useState<OwnedOffer | null>(null);
  const bar = useRef<HTMLElement>(null);
  const guardUntil = useRef(0);
  const mouseHeld = useRef(false);
  const clear = useCallback((owner: Surface, kind?: Offer["kind"]) => {
    show((current) => (current?.owner === owner && (!kind || current.kind === kind) ? null : current));
  }, []);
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
    <CommentContext value={{ state: { offer }, actions: { show, clear }, meta: { bar, guardUntil, mouseHeld } }}>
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
  const { show, clear } = actions;
  const dismiss = useCallback((kind?: Offer["kind"]) => clear(owner, kind), [owner, clear]);
  const propose = useCallback(
    (next: Offer) => {
      if (owner.current && !owner.current.closest("[hidden], [inert]")) show({ ...next, owner });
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
  return { offer: offer?.owner === owner ? offer : null, propose, dismiss, ...meta };
}
