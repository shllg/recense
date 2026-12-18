import { ITEM_READ_PAGE_BYTES } from "@recense/contract";
import { CODE_INDENT } from "./markdown.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
type Position = { part: number; offset: number };
type Fence = { opener: string; closer: string; ticks: number };
type Page = { markdown: string; next?: Position } | { error: "not_found" | "too_large" };

// recense emits fences only through codeFence. literal and inlineCode keep
// other lines from matching an opener, and no fence spans two parts.
function fenceAfter(line: string, fence?: Fence): Fence | undefined {
  if (fence) {
    const trimmed = line.trim();
    return trimmed.length >= fence.ticks && /^`+$/.test(trimmed) ? undefined : fence;
  }
  if (line.startsWith(CODE_INDENT)) return;
  const match = /^( *)(`{3,})([^`]*)$/.exec(line);
  if (match?.[2]) return { opener: line, closer: `${match[1]}${match[2]}`, ticks: match[2].length };
}

function continuation(bytes: Uint8Array, offset: number) {
  return ((bytes[offset] ?? 0) & 0xc0) === 0x80;
}

/** Read one page. Only bytes in the original parts count toward the cursor. */
export class ItemPager {
  private readonly start: Position;
  private markdown = "";
  private remaining = ITEM_READ_PAGE_BYTES;
  private result?: Page;
  private part = -1;
  private consumed = 0;

  constructor(start: Position = { part: 0, offset: 0 }) {
    this.start = start;
  }

  /** A thread can stream successive paragraphs under one part number. Each
   * paragraph has balanced fences. Draft edits can shorten the entire thread. */
  add(part: number, markdown: string, streaming = false): boolean {
    const base = this.part === part ? this.consumed : 0;
    const bytes = encoder.encode(markdown);
    this.part = part;
    this.consumed = base + bytes.length;
    const offset = part === this.start.part ? Math.max(0, this.start.offset - base) : 0;
    if (streaming && offset >= bytes.length) return false;
    if (offset > bytes.length || continuation(bytes, offset)) {
      this.result = { error: "not_found" };
      return true;
    }
    if (offset === bytes.length) return false;
    if (!offset && bytes.length <= this.remaining) {
      this.markdown += markdown;
      this.remaining -= bytes.length;
      return false;
    }

    // Replay complete lines of just the resumed part to recover its opener.
    let fence: Fence | undefined;
    let line = 0;
    while (line < offset) {
      const newline = bytes.indexOf(10, line);
      if (newline < 0 || newline >= offset) break;
      fence = fenceAfter(decoder.decode(bytes.subarray(line, newline)), fence);
      line = newline + 1;
    }
    // A long indented line needs its four spaces again on each standalone
    // page. A continuation of a line can never be a new delimiter.
    const midLine = line < offset;
    const indented = midLine && decoder.decode(bytes.subarray(line, line + CODE_INDENT.length)) === CODE_INDENT;
    const reopen = fence ? `${fence.opener}\n` : indented ? CODE_INDENT : "";
    const available = this.remaining - encoder.encode(reopen).length;
    const limit = offset + available;
    let end = offset;
    while (end < bytes.length) {
      const newline = bytes.indexOf(10, end);
      const after = newline < 0 ? bytes.length : newline + 1;
      if (after > limit) break;
      const next =
        midLine && end === offset
          ? fence
          : fenceAfter(decoder.decode(bytes.subarray(end, newline < 0 ? after : newline)), fence);
      // The closer is ASCII. At a line boundary it needs no leading newline.
      if (after + (next?.closer.length ?? 0) > limit) break;
      end = after;
      fence = next;
    }
    if (end === bytes.length) {
      this.markdown += reopen + decoder.decode(bytes.subarray(offset));
      this.remaining = limit - end;
      return false;
    }

    let close = fence?.closer ?? "";
    if (end === offset && !this.markdown) {
      // A single line needs more than a page. Keep the synthetic closer on
      // its own line, and never split a delimiter or a UTF-8 code point.
      const newline = bytes.indexOf(10, offset);
      const text = decoder.decode(bytes.subarray(offset, newline < 0 ? bytes.length : newline));
      if (!midLine && fenceAfter(text, fence) !== fence) {
        this.result = { error: "too_large" };
        return true;
      }
      if (fence) close = `\n${close}`;
      end = limit - close.length;
      while (end > offset && continuation(bytes, end)) end--;
      if (end <= offset) {
        this.result = { error: "too_large" };
        return true;
      }
    }
    this.result = {
      markdown: this.markdown + reopen + decoder.decode(bytes.subarray(offset, end)) + close,
      next: { part, offset: base + end },
    };
    return true;
  }

  finish(): Page {
    return this.result ?? { markdown: this.markdown };
  }
}
