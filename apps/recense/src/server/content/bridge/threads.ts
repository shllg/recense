import { FRAME_LIMITS } from "@recense/contract/rules";
import { card } from "./card.ts";
import { diagrams } from "./diagram-source.ts";
import { dom, elementCall, interactive, post, rangeCall, requestAnimationFrame } from "./dom.ts";
import { termMarks } from "./glossary.ts";
import { releasePin, schedulePosition } from "./position.ts";
import { hasSelection, ranges, scrollPassage } from "./selection.ts";

let shown: string | null = null;
let scheduled = false;

export function threadAt(event: MouseEvent) {
  if (!ranges.size || hasSelection()) return null;
  const path = dom(window.Event.prototype, "composedPath", event);
  if (
    path.some(
      (node) =>
        node instanceof window.ShadowRoot ||
        node === card?.host ||
        (node instanceof window.Element &&
          (termMarks.has(node) || elementCall("matches", node, `${interactive},[contenteditable]`))),
    ) ||
    diagrams.some(({ host }) => host && path.includes(host))
  )
    return null;
  let hit: string | null = null;
  let shortest = Infinity;
  for (const [id, range] of ranges) {
    for (const rect of rangeCall("getClientRects", range)) {
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        continue;
      const length = rangeCall("toString", range).length;
      if (length < shortest) {
        shortest = length;
        hit = id;
      }
      break;
    }
  }
  return hit;
}

export function threadClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    return;
  const threadId = threadAt(event);
  if (threadId !== null || (shown !== null && !hasSelection())) post({ type: "recense:thread-click", threadId });
}

function passageRect(range: Range) {
  const rects = Array.from(rangeCall("getClientRects", range)).filter((r) => r.width > 0 && r.height > 0);
  if (!rects.length) return null;
  const visible = rects.filter(
    (r) => r.top < window.innerHeight && r.bottom > 0 && r.left < window.innerWidth && r.right > 0,
  );
  let top = Infinity,
    left = Infinity,
    bottom = -Infinity,
    right = -Infinity;
  for (const rect of visible.length ? visible : rects) {
    top = Math.min(top, rect.top);
    left = Math.min(left, rect.left);
    bottom = Math.max(bottom, rect.bottom);
    right = Math.max(right, rect.right);
  }
  const pixels = (value: number) => Math.max(-FRAME_LIMITS.rectPx, Math.min(FRAME_LIMITS.rectPx, Math.round(value)));
  return { top: pixels(top), left: pixels(left), width: pixels(right - left), height: pixels(bottom - top) };
}

export function postThreadRect() {
  if (shown === null) return;
  const range = ranges.get(shown);
  post({ type: "recense:thread-rect", threadId: shown, rect: range ? passageRect(range) : null });
}

export function scheduleThreadRect() {
  if (shown === null || scheduled) return;
  scheduled = true;
  requestAnimationFrame.call(window, () => {
    scheduled = false;
    postThreadRect();
  });
}

export function showThread(data: Record<string, unknown>) {
  const { threadId, reveal } = data;
  if (
    Reflect.ownKeys(data).length !== 3 ||
    !["type", "threadId", "reveal"].every((key) => Object.hasOwn(data, key)) ||
    (threadId !== null && typeof threadId !== "string") ||
    typeof reveal !== "boolean"
  )
    return;
  const range = threadId === null ? undefined : ranges.get(threadId);
  shown = range ? threadId : null;
  if (reveal && range) {
    scrollPassage(range, "nearest");
    releasePin();
    schedulePosition();
  }
  postThreadRect();
}
