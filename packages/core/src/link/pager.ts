import { ITEM_READ_PAGE_BYTES } from "@recense/contract";
import { codeFence } from "./markdown.ts";

const GAP = "\n\n";
export const ITEM_UNIT_BYTES = ITEM_READ_PAGE_BYTES - GAP.length;
const PIECE_BYTES = 6144;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export type ItemFragment = string | { lead: string; body: string };

export function itemUnitMarkdown(fragment: ItemFragment) {
  return typeof fragment === "string" ? fragment : [fragment.lead, fragment.body].join(GAP);
}

/** An oversized fragment is shown as source. Even an all-backtick piece
 * leaves room for both delimiters. The framing newline is always extra,
 * so removing it preserves any newline belonging to the source itself. */
export function itemUnits(fragment: ItemFragment, changed = false): string[] {
  const markdown = itemUnitMarkdown(fragment);
  let bytes = encoder.encode(markdown);
  if (bytes.length <= ITEM_UNIT_BYTES) return [markdown];
  let notice = changed
    ? "This part changed after the previous page. Its Markdown source follows again in pieces."
    : "This part is longer than a page. Its Markdown source follows in pieces.";
  if (typeof fragment !== "string") {
    const bodyStart = encoder.encode(fragment.lead).length + GAP.length;
    if (bodyStart + encoder.encode(notice).length <= ITEM_UNIT_BYTES) {
      notice = [fragment.lead, notice].join(GAP);
      bytes = bytes.subarray(bodyStart);
    }
  }
  const units = [notice];
  for (let start = 0; start < bytes.length; ) {
    let end = Math.min(start + PIECE_BYTES, bytes.length);
    if (end < bytes.length) {
      const newline = bytes.subarray(start, end).lastIndexOf(10);
      if (newline >= 0) end = start + newline + 1;
      else while (((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
    }
    const piece = decoder.decode(bytes.subarray(start, end));
    units.push(codeFence(`${piece}\n`));
    start = end;
  }
  return units;
}

/** Only formatters choose boundaries. A full page points at the first
 * complete unit that did not fit, with no separator carried across pages. */
export class ItemPager {
  private readonly units: string[] = [];
  private remaining = ITEM_READ_PAGE_BYTES;
  next?: { part: number; unit: number | string };

  add(part: number, unit: number | string, markdown: string): boolean {
    const size = encoder.encode(markdown).length + (this.units.length ? GAP.length : 0);
    if (size > this.remaining) {
      this.next = { part, unit };
      return true;
    }
    this.units.push(markdown);
    this.remaining -= size;
    return false;
  }

  finish() {
    return this.units.join(GAP);
  }
}
