import { vi } from "vitest";

/** Synthetic line fragments, keyed by their first character's offset in a Text node. */
export function mockTextRows(rows: (node: Node) => { start: number; top: number }[]) {
  const rect = (top: number) => new DOMRect(40, top, 8, 16);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
    if (this.endContainer !== this.startContainer || [...this.toString()].length !== 1) return new DOMRect();
    const row = rows(this.startContainer).findLast(({ start }) => start <= this.startOffset);
    return row ? rect(row.top) : new DOMRect();
  });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    return rows(this.startContainer).map(({ top }) => rect(top)) as unknown as DOMRectList;
  });
}
