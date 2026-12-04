export type SourcePart = { hash: string; start: number; end: number };

/** The worker returns the count so each overflowing part budget becomes sticky. */
export class SourcePartOverflow extends Error {
  readonly count: number;

  constructor(count: number) {
    super("Source parts exceed the count limit");
    this.count = count;
  }
}

/** Source selection counts LF only. Parser offsets also work with CRLF and lone CR. */
export function sourceLineAt(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (offset) => {
    let low = 1;
    let high = starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((starts[mid] as number) <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };
}
