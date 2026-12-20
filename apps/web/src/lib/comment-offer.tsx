import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useToast } from "../components/ui/Toast.tsx";
import { focusReadingTarget } from "./reading-focus.ts";
import { buildReviewLink, copyLink, PublicOrigin, type ReviewLinkSpot } from "./review-link.ts";

type SpotLink = { reviewId: string; revision: number; spot: ReviewLinkSpot };
type Offer = {
  quote: string;
  cancel: () => void;
  returnFocus: () => HTMLElement | null;
} & (
  | {
      kind: "pick";
      blockId?: string;
      heading?: boolean;
      noun?: "page";
      focus?: true;
      comment: () => void;
      link?: SpotLink;
      error?: never;
    }
  | { kind: "selection"; error?: never; comment: () => void; link?: SpotLink }
  | { kind: "selection"; error: string; comment?: never; link?: never }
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
    // Absent outside a review. A review supplies null until its origin settings settle.
    copySpot?: ((link: SpotLink) => void) | null;
    show: (offer: OwnedOffer) => void;
    clear: (owner: Surface, kind?: Offer["kind"]) => void;
  };
  meta: {
    bar: RefObject<HTMLElement | null>;
    guardUntil: RefObject<number>;
    mouseHeld: RefObject<boolean>;
    copyPress: RefObject<OwnedOffer | null>;
  };
};

// Read-only samples render the same readers outside a review.
const CommentContext = createContext<CommentOffers>({
  state: { offer: null },
  actions: { current: () => null, show() {}, clear() {} },
  meta: {
    bar: { current: null },
    guardUntil: { current: 0 },
    mouseHeld: { current: false },
    copyPress: { current: null },
  },
});

export function CommentOfferProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { show: toast } = useToast();
  const getPublicOrigin = use(PublicOrigin);
  const copySpot = useMemo(() => {
    if (!getPublicOrigin) return null;
    return ({ reviewId, revision, spot }: SpotLink) =>
      copyLink((origin) => buildReviewLink(router, reviewId, revision, spot, origin), toast, getPublicOrigin);
  }, [router, toast, getPublicOrigin]);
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
  const copyPress = useRef<OwnedOffer | null>(null);
  const clear = useCallback(
    (owner: Surface, kind?: Offer["kind"]) => {
      const previous = latest.current ?? copyPress.current;
      if (previous?.owner !== owner || (kind && previous.kind !== kind)) return;
      latest.current = null;
      // The frame has withdrawn the offer. Keep only the pressed button's gesture alive.
      if (kind && copyPress.current === previous) return;
      copyPress.current = null;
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
    let releaseTimer = 0;
    const release = () => {
      const held = copyPress.current;
      if (held && !latest.current) clear(held.owner);
      copyPress.current = null;
    };
    const down = (event: PointerEvent) => {
      window.clearTimeout(releaseTimer);
      release();
      mouseHeld.current = event.pointerType === "mouse";
    };
    const end = (event: PointerEvent) => {
      mouseHeld.current = false;
      if (guardUntil.current === Infinity) guardUntil.current = Date.now() + 600;
      if (copyPress.current) {
        if (event.type === "pointercancel" || !(event.target instanceof Node && bar.current?.contains(event.target)))
          release();
        else releaseTimer = window.setTimeout(release, 600);
      }
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    document.addEventListener("click", release);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
      document.removeEventListener("click", release);
      window.clearTimeout(releaseTimer);
    };
  }, [clear]);
  return (
    <CommentContext
      value={{
        state: { offer },
        actions: { current, show, clear, copySpot },
        meta: { bar, guardUntil, mouseHeld, copyPress },
      }}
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
  return {
    offer: offer?.owner === owner ? offer : null,
    currentOffer,
    propose,
    dismiss,
    copySpot: actions.copySpot ?? undefined,
    ...meta,
  };
}
