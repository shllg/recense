import { createContext, type RefObject, useCallback, useLayoutEffect, useState } from "react";
import { MEDIA_URL_PREFIX } from "../../../../../packages/core/src/render/media-view.ts";
import { shortDate } from "../../lib/time.ts";

export const RemovedMedia = createContext<ReadonlyMap<string, string> | undefined>(undefined);

export function markRemoved(prose: HTMLElement, removed: ReadonlyMap<string, string>) {
  const notes: HTMLElement[] = [];
  for (const media of prose.querySelectorAll<HTMLElement>(":is(img, video)[data-removed]")) {
    const wrapper = media.parentElement;
    const at = removed.get(MEDIA_URL_PREFIX + media.dataset.removed);
    if (!at || !wrapper?.matches("span:is(.recense-media, .emend-media)")) continue;
    wrapper.setAttribute("data-recense-removed", "");
    const note = document.createElement("span");
    note.className = "em-media-removal";
    const kind = media instanceof HTMLVideoElement ? "Recording" : "Image";
    note.textContent = `${kind} removed to free space on ${shortDate(at)}`;
    media.after(note);
    notes.push(note);
  }
  return () => {
    for (const note of notes) {
      note.parentElement?.removeAttribute("data-recense-removed");
      note.remove();
    }
  };
}

type ImageSubject = { kind: "image"; src: string; caption: string };
type DiagramSubject = { kind: "diagram"; source: string };
type RecordingSubject = { kind: "recording"; src: string; caption: string; player: HTMLVideoElement };

export type LightboxSubject = ImageSubject | DiagramSubject | RecordingSubject;

export type LightboxItem =
  | (ImageSubject & { blockId: string; element: HTMLImageElement })
  | ((DiagramSubject | RecordingSubject) & { blockId: string; element: HTMLButtonElement });
export type ScreenshotGallery = { items: LightboxItem[]; index: number };
type DiagramSource = (blockId: string) => string | undefined;

function mediaSrc(element: HTMLImageElement | HTMLVideoElement) {
  if (element.hasAttribute("data-removed")) return;
  const src = element.getAttribute("src");
  return src && src === src.trim() && /^\/api\/v1\/media\/[0-9a-f]{64}$/.test(src) ? src : undefined;
}

function screenshot(element: EventTarget | null, root: HTMLElement): LightboxItem | undefined {
  if (!(element instanceof HTMLImageElement) || !root.contains(element)) return;
  const wrapper = element.parentElement;
  const block = element.closest<HTMLElement>("[data-block-id]");
  const src = mediaSrc(element);
  if (!wrapper?.matches("span:is(.recense-media, .emend-media)") || !block || !root.contains(block) || !src) return;
  const caption =
    wrapper.querySelector(":scope > :is(.recense-media-caption, .emend-media-caption)")?.textContent?.trim() ||
    element.alt.trim() ||
    "Screenshot";
  return { kind: "image", src, caption, blockId: block.dataset.blockId ?? "", element };
}

function diagram(
  element: EventTarget | null,
  root: HTMLElement,
  diagramSource: DiagramSource,
): LightboxItem | undefined {
  if (
    !(element instanceof HTMLButtonElement) ||
    !element.matches("button[data-lightbox-diagram]") ||
    !root.contains(element)
  )
    return;
  const block = element.closest<HTMLElement>("[data-block-id]");
  if (!block || !root.contains(block) || block.dataset.blockKind !== "diagram") return;
  const blockId = block.dataset.blockId ?? "";
  const source = diagramSource(blockId);
  if (typeof source !== "string") return;
  return { kind: "diagram", source, blockId, element };
}

export function cannotPlayRecording(video: HTMLVideoElement): boolean {
  const code = video.error?.code;
  return code === 3 || code === 4; // MEDIA_ERR_DECODE or MEDIA_ERR_SRC_NOT_SUPPORTED
}

// Seeking back inline can fire canplay or loadeddata even if the large player failed later in the clip.
const failedInLightbox = new WeakSet<HTMLVideoElement>();

export function markUnplayable(video: HTMLVideoElement, unplayable: boolean) {
  const wrapper = video.parentElement;
  if (!wrapper) return;
  const failed = unplayable || failedInLightbox.has(video);
  wrapper.toggleAttribute("data-recense-unplayable", failed);
  const host = wrapper.querySelector<HTMLElement>(":scope > .recense-media-enlarge");
  if (host) host.hidden = failed;
}

export function reportLightboxError(player: HTMLVideoElement, large: HTMLVideoElement) {
  // Only persist decode errors. Code 4 can also mean the fetch failed before any data arrived.
  if (large.error?.code !== 3) return;
  failedInLightbox.add(player);
  markUnplayable(player, true);
}

function recording(element: EventTarget | null, root: HTMLElement): LightboxItem | undefined {
  if (
    !(element instanceof HTMLButtonElement) ||
    !element.matches("button[data-lightbox-recording]") ||
    !root.contains(element)
  )
    return;
  const wrapper = element.closest("span.recense-media.recense-media-recording");
  if (!wrapper || !root.contains(wrapper) || wrapper.hasAttribute("data-recense-unplayable")) return;
  const block = wrapper.closest<HTMLElement>("[data-block-id]");
  const player = wrapper.querySelector(":scope > video");
  if (!block || !root.contains(block) || !(player instanceof HTMLVideoElement) || cannotPlayRecording(player)) return;
  const src = mediaSrc(player);
  if (!src) return;
  const caption =
    wrapper.querySelector(":scope > .recense-media-caption")?.textContent?.trim() ||
    player.getAttribute("aria-label")?.trim() ||
    "Recording";
  return { kind: "recording", src, caption, player, blockId: block.dataset.blockId ?? "", element };
}

function collect(root: HTMLElement, diagramSource: DiagramSource) {
  // One query keeps all media in reading order, including folded groups.
  return [
    ...root.querySelectorAll(
      "span:is(.recense-media, .emend-media) > img, button[data-lightbox-diagram], button[data-lightbox-recording]",
    ),
  ].flatMap((element) => {
    const item = screenshot(element, root) ?? diagram(element, root, diagramSource) ?? recording(element, root);
    return item ? [item] : [];
  });
}

export function useScreenshots(root: RefObject<HTMLElement | null>, onOpen: () => void, diagramSource: DiagramSource) {
  const [gallery, setGallery] = useState<ScreenshotGallery | null>(null);
  // BlockView can replace its HTML without changing the block id or the groups' identity.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    for (const item of collect(element, diagramSource)) {
      if (item.kind !== "image") continue;
      item.element.tabIndex = 0;
      item.element.setAttribute("role", "button");
      item.element.setAttribute("aria-haspopup", "dialog");
      item.element.setAttribute("aria-label", `Open screenshot: ${item.caption}`);
    }
    const activate = (event: MouseEvent | KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event instanceof KeyboardEvent && (event.repeat || (event.key !== "Enter" && event.key !== " "))) return;
      const item =
        screenshot(event.target, element) ??
        (event.type === "click" && event.target instanceof Element
          ? (diagram(event.target.closest("button[data-lightbox-diagram]"), element, diagramSource) ??
            recording(event.target.closest("button[data-lightbox-recording]"), element))
          : undefined);
      if (!item) return;
      event.preventDefault();
      const items = collect(element, diagramSource);
      const index = items.findIndex((entry) => entry.element === item.element);
      if (index < 0) return;
      window.getSelection()?.removeAllRanges();
      onOpen();
      setGallery({ items, index });
    };
    element.addEventListener("click", activate);
    element.addEventListener("keydown", activate);
    return () => {
      element.removeEventListener("click", activate);
      element.removeEventListener("keydown", activate);
    };
  });
  const closeGallery = useCallback(() => setGallery(null), []);
  return { gallery, closeGallery };
}
