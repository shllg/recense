export const CARD_OPEN_DELAY = 500;
export const CARD_CLOSE_DELAY = 300;
export const hoverPointer = (type: string) => type === "mouse" || type === "pen";

export function cardPosition(
  anchor: { left: number; top: number; bottom: number },
  bounds: { width: number; height: number },
  width: number,
  height: number,
) {
  const left = Math.max(8, Math.min(anchor.left, width - bounds.width - 8));
  const below = anchor.bottom + 6;
  const top = below + bounds.height <= height - 8 ? below : anchor.top - bounds.height - 6;
  return { left, top: Math.max(8, Math.min(top, height - bounds.height - 8)) };
}
