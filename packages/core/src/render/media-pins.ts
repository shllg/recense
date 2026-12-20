import type { DroppedPin, MediaPin } from "@recense/contract";
import { type HtmlElement, renderData } from "./blocks.ts";
import type { MediaSize } from "./sanitize.ts";

export type PinOptions = {
  mediaPins?: ReadonlyMap<string, readonly MediaPin[]>;
  removedPinSizes?: ReadonlyMap<string, MediaSize>;
  onDropPin?: (notice: DroppedPin) => void;
};

function span(name: string, children: HtmlElement["children"] = []): HtmlElement {
  return { type: "element", tagName: "span", properties: { className: [name] }, children };
}

const percent = (pixels: number, size: number) => Math.round((pixels * 100_000) / size) / 1000;

function pinImage(parent: HtmlElement, wrapper: HtmlElement, media: ReadonlyMap<string, string>, options: PinOptions) {
  const image = wrapper.children[0];
  if (image?.type !== "element" || image.tagName !== "img") return;
  const path = renderData(image).recenseMediaPath;
  if (!path) return;
  const pins = options.mediaPins?.get(path);
  if (!pins?.length) return;

  const { width, height, alt } = image.properties;
  const classes = wrapper.properties.className;
  if (
    !Array.isArray(classes) ||
    !classes.includes("recense-media-sized") ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    for (const index of pins.keys()) options.onDropPin?.({ path, pin: index + 1, reason: "unsized" });
    return;
  }
  const layer = span("recense-media-pins");
  layer.properties.ariaHidden = "true";
  const notes = span("recense-media-pin-notes");
  const kept: [number, MediaPin][] = [];
  for (const [index, pin] of pins.entries()) {
    const number = index + 1;
    const w = pin.width ?? 0;
    const h = pin.height ?? 0;
    if (pin.x + w > width || pin.y + h > height) {
      options.onDropPin?.({ path, pin: number, reason: "outside" });
      continue;
    }
    kept.push([number, pin]);
    const marker = span("recense-media-pin");
    marker.properties.dataRecensePin = [
      percent(pin.x, width),
      percent(pin.y, height),
      percent(w, width),
      percent(h, height),
    ].join(" ");
    marker.properties.dataRecensePinNumber = number;
    layer.children.push(marker);
    const note = span("recense-media-pin-note", [
      span("recense-media-pin-number", [{ type: "text", value: String(number) }]),
      { type: "text", value: " " },
      span("recense-media-pin-text", [{ type: "text", value: pin.note }]),
    ]);
    note.properties.dataRecensePinNumber = number;
    if (notes.children.length) notes.children.push({ type: "text", value: " " });
    notes.children.push(note);
  }
  if (!kept.length) return;
  classes.push("recense-media-pinned");
  wrapper.children.splice(1, 0, layer);
  renderData(wrapper).recenseMedia = JSON.stringify([alt ?? "", path, media.get(path), kept]);
  renderData(notes).recensePinNotes = true;
  parent.children.push({ type: "text", value: " " }, notes);
}

/** Pair detection already established the order of the direct media children. */
export function pinMediaRow(
  row: HtmlElement,
  paired: boolean,
  media: ReadonlyMap<string, string>,
  options: PinOptions,
) {
  let slot = 0;
  for (const child of row.children) {
    if (child.type !== "element") continue;
    if (child.properties.className?.includes("recense-media-view")) {
      pinMediaRow(child, true, media, options);
    } else if (renderData(child).recenseMedia !== undefined) {
      slot++;
      if (!paired || slot === 2) pinImage(row, child, media, options);
    }
  }
}
