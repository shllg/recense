import { ITEM_READ_MAX_PAGE, ITEM_READ_PAGE_BYTES, ITEM_READ_TOTAL_BYTES, type ItemRead } from "@recense/contract";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const notice = encoder.encode("\nThe rest of this item is left out: it passes 16 MiB.\n");
const pageNotice = encoder.encode("\nThe rest of this item is left out: it passes 1024 pages.\n");
type Page = Pick<ItemRead, "page" | "markdown" | "next" | "truncated">;

// Back up over UTF-8 continuation bytes when cutting inside a long line.
function boundary(bytes: Uint8Array, end: number) {
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return end;
}

/** Keep only the current page. Near the total limit, allow a little lookahead so
 * even an overflow by one byte leaves room for the entire final notice. */
export class ItemPager {
  private readonly requested: number;
  private readonly buffer = new Uint8Array(ITEM_READ_PAGE_BYTES + notice.length + 4);
  private page = 1;
  private length = 0;
  private consumed = 0;
  private result?: Page;
  private truncated = false;

  constructor(page: number) {
    this.requested = page;
  }

  private advance() {
    const bytes = this.buffer.subarray(0, this.length);
    const limit = Math.min(this.length, ITEM_READ_PAGE_BYTES);
    const end = bytes.lastIndexOf(10, limit - 1) + 1 || boundary(bytes, limit);
    if (this.page === this.requested) {
      this.result = { page: this.page, markdown: decoder.decode(bytes.subarray(0, end)), next: this.page + 1 };
      return;
    }
    this.page++;
    this.consumed += end;
    this.buffer.copyWithin(0, end, this.length);
    this.length -= end;
  }

  private truncate(limit: number, message: Uint8Array) {
    this.length = boundary(this.buffer.subarray(0, this.length), limit - message.length);
    this.buffer.set(message, this.length);
    this.length += message.length;
    this.truncated = true;
  }

  /** Add a piece of Markdown. True means no more input is needed. */
  add(markdown: string): boolean {
    let offset = 0;
    while (offset < markdown.length && !this.result && !this.truncated) {
      // Short pages (many lines just over half a page) can exhaust page numbers first.
      const remaining = ITEM_READ_TOTAL_BYTES - this.consumed;
      const lastPage = this.page === ITEM_READ_MAX_PAGE && remaining > ITEM_READ_PAGE_BYTES;
      const limit = !lastPage && remaining <= this.buffer.length ? remaining : ITEM_READ_PAGE_BYTES;
      const { read, written } = encoder.encodeInto(markdown.slice(offset), this.buffer.subarray(this.length, limit));
      this.length += written;
      offset += read;
      if (offset === markdown.length) break;
      if (lastPage) this.truncate(limit, pageNotice);
      else if (limit === remaining) this.truncate(limit, notice);
      else this.advance();
    }
    return this.result !== undefined || this.truncated;
  }

  finish(): Page | undefined {
    while (!this.result && this.length > ITEM_READ_PAGE_BYTES) {
      if (this.page === ITEM_READ_MAX_PAGE) this.truncate(ITEM_READ_PAGE_BYTES, pageNotice);
      else this.advance();
    }
    if (this.result) return this.result;
    if (this.page !== this.requested || !this.length) return;
    return {
      page: this.page,
      markdown: decoder.decode(this.buffer.subarray(0, this.length)),
      ...(this.truncated && { truncated: true }),
    };
  }
}
