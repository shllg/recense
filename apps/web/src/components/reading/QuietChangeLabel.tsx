import { useEffect, useRef, useState } from "react";
import { ChangedMarker } from "../status/ChangedMarker.tsx";

const blocks = new Map<Element, (shown: boolean) => void>();
let tapped: Element | undefined;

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
  const block = target.closest(".em-reading-block, .em-card");
  const next = block && blocks.has(block) ? block : undefined;
  if (next === tapped) return;
  if (tapped) blocks.get(tapped)?.(false);
  tapped = next;
  if (next) blocks.get(next)?.(true);
}

export function QuietChangeLabel({ revision }: { revision: number }) {
  const label = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const block = label.current?.parentElement;
    if (!block) return;
    if (!blocks.size) document.addEventListener("pointerup", onTap, { capture: true, passive: true });
    blocks.set(block, setShown);
    return () => {
      blocks.delete(block);
      if (block === tapped) tapped = undefined;
      if (!blocks.size) document.removeEventListener("pointerup", onTap, true);
    };
  }, []);
  return (
    <div ref={label} className="em-reading-block__overlay" data-tapped={shown ? "" : undefined}>
      {/* A tighter chip than the Full label, so it fits the gap above the block on a phone. */}
      <ChangedMarker revision={revision} className="h-4" />
    </div>
  );
}
