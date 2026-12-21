import { createContext, type RefObject, useContext, useLayoutEffect, useRef } from "react";
import type { SecondOpinionMenu } from "../../lib/use-second-opinion-menu.ts";
import { ReviewBlocked } from "../../lib/use-shortcut.tsx";
import type { MenuItem } from "../ui/Menu.tsx";

export const MoreMenuItems = createContext<(items: MenuItem[] | undefined) => void>(() => {});
// An active diff still offers the frame's Agent notes preference when its own actions are blocked.
const emptyItems: MenuItem[] = [];

export type ReviewFrameActions = {
  opinions?: Partial<SecondOpinionMenu>;
  onCommentReview?: () => void;
  downloadHref?: string;
  onDownload?: () => void;
};

export const ReviewFrameContext = createContext<{
  setActions: (actions: ReviewFrameActions | undefined) => void;
  menuTrigger: RefObject<HTMLButtonElement | null>;
} | null>(null);

export function useReviewFrameActions(actions: ReviewFrameActions | undefined): RefObject<HTMLButtonElement | null> {
  const frame = useContext(ReviewFrameContext);
  if (!frame) throw new Error("Missing review frame provider");
  const { setActions, menuTrigger } = frame;
  useLayoutEffect(() => {
    setActions(actions);
  });
  useLayoutEffect(() => () => setActions(undefined), [setActions]);
  return menuTrigger;
}

// Hands the items to the phone's More menu on every render of the caller, and withdraws them on unmount.
// A caller withdraws only items it handed over itself, so a pane that never registered cannot clear another's.
export function useMoreMenuItems(menuItems: MenuItem[] | undefined) {
  const blocked = useContext(ReviewBlocked);
  const items = blocked && menuItems ? emptyItems : menuItems;
  const setItems = useContext(MoreMenuItems);
  const shown = useRef(false);
  // The items are rebuilt each render, so they must reach the menu each render.
  useLayoutEffect(() => {
    if (items) setItems(items);
    else if (shown.current) setItems(undefined);
    shown.current = !!items;
  });
  useLayoutEffect(
    () => () => {
      if (shown.current) setItems(undefined);
    },
    [setItems],
  );
}
