import { useEffect, useRef } from "react";
import { ChangedMarker } from "../status/ChangedMarker.tsx";
import { visibleReadingArea } from "./reader-thread-ranges.ts";

const blocks = new Map<Element, HTMLDivElement>();
let tapped: HTMLDivElement | undefined;
const fineHover = "(hover: hover) and (pointer: fine)";

function placeLabel(block: HTMLElement, label: HTMLDivElement) {
  const { top, bottom } = visibleReadingArea(block);
  const height = label.getBoundingClientRect().height;
  const above = block.getBoundingClientRect().top - height;
  const shift = Math.max(top, Math.min(above, bottom - height)) - above;
  label.style.translate = shift ? `0 ${shift}px` : "";
}

function onReveal(event: PointerEvent | FocusEvent) {
  const block = event.target instanceof Element ? event.target.closest<HTMLElement>(".em-reading-block") : null;
  if (!block || (event.relatedTarget instanceof Node && block.contains(event.relatedTarget))) return;
  const label = blocks.get(block);
  if (label && (event.type === "focusin" || window.matchMedia(fineHover).matches)) placeLabel(block, label);
}

function onTap(event: PointerEvent) {
  if (event.button !== 0) return;
  if (event.pointerType !== "touch" && event.pointerType !== "pen" && !window.matchMedia("(hover: none)").matches)
    return;
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest("a, button, summary, input, select, textarea, [contenteditable], [role=button]")
  )
    return;
  if (document.getSelection()?.isCollapsed === false) return;
  const block = target.closest<HTMLElement>(".em-reading-block, .em-card");
  const next = block ? blocks.get(block) : undefined;
  if (block && next) placeLabel(block, next);
  if (next === tapped) return;
  tapped?.removeAttribute("data-tapped");
  tapped = next;
  tapped?.setAttribute("data-tapped", "");
}

export function QuietChangeLabel({ revision }: { revision: number }) {
  const label = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const overlay = label.current;
    const block = overlay?.parentElement;
    if (!overlay || !block) return;
    if (!blocks.size) {
      document.addEventListener("pointerup", onTap, { capture: true, passive: true });
      document.addEventListener("pointerover", onReveal, { capture: true, passive: true });
      document.addEventListener("focusin", onReveal, true);
    }
    blocks.set(block, overlay);
    if (block.matches(":focus-within") || (block.matches(":hover") && window.matchMedia(fineHover).matches))
      placeLabel(block, overlay);
    return () => {
      blocks.delete(block);
      if (overlay === tapped) tapped = undefined;
      if (!blocks.size) {
        document.removeEventListener("pointerup", onTap, true);
        document.removeEventListener("pointerover", onReveal, true);
        document.removeEventListener("focusin", onReveal, true);
      }
    };
  }, []);
  return (
    <div ref={label} className="em-reading-block__overlay">
      {/* A tighter chip than the Full label, so it fits the gap above the block on a phone. */}
      <ChangedMarker revision={revision} className="h-4" />
    </div>
  );
}
