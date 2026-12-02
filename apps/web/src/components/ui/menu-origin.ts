export interface MenuOrigin {
  rect: { left: number; top: number; right: number; bottom: number };
  side: "top" | "right" | "bottom" | "left";
  align: "start" | "center" | "end";
}

export const DIALOG_INSET = 8;

export function menuOriginOf(menu: HTMLElement): MenuOrigin {
  const { left, top, right, bottom } = menu.getBoundingClientRect();
  const { side, align } = menu.dataset;
  return {
    rect: { left, top, right, bottom },
    side: side === "top" || side === "right" || side === "left" ? side : "bottom",
    align: align === "center" || align === "end" ? align : "start",
  };
}

function aligned(start: number, end: number, size: number, align: MenuOrigin["align"]) {
  if (align === "end") return end - size;
  if (align === "center") return (start + end - size) / 2;
  return start;
}

type ViewportRect = { left: number; top: number; width: number; height: number };

export function placeDialog(
  { rect, side, align }: MenuOrigin,
  size: { width: number; height: number },
  visible: ViewportRect,
  layout: ViewportRect,
): { left: number; top: number } {
  const left = aligned(rect.left, rect.right, size.width, side === "right" ? "start" : side === "left" ? "end" : align);
  const top = aligned(rect.top, rect.bottom, size.height, side === "bottom" ? "start" : side === "top" ? "end" : align);
  // Keep oversized axes fixed in the layout viewport so panning can reach the whole dialog.
  const horizontal = size.width <= visible.width - 2 * DIALOG_INSET ? visible : layout;
  const vertical = size.height <= visible.height - 2 * DIALOG_INSET ? visible : layout;
  return {
    left: Math.max(
      horizontal.left + DIALOG_INSET,
      Math.min(left, horizontal.left + horizontal.width - DIALOG_INSET - size.width),
    ),
    top: Math.max(
      vertical.top + DIALOG_INSET,
      Math.min(top, vertical.top + vertical.height - DIALOG_INSET - size.height),
    ),
  };
}
