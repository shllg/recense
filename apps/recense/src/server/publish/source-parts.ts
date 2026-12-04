import { LIMITS, type SourceContent, type SourceDocChanges } from "@recense/contract";
import { blockHash, type SourcePart } from "@recense/core";

type DocRow = { role: string; mediaType: string; path: string; newBlob: string | null };

export async function docChangePrefix(path: string, divergentSource = false): Promise<string> {
  return `doc-${await blockHash(divergentSource ? `${path}\0source` : path)}-`;
}

/** A source row can share change IDs only with a rendering of the same input. */
export function divergentSourcePaths(rows: readonly DocRow[]): Set<string> {
  const rendered = new Map<string, string | null>();
  for (const row of rows)
    if (row.role === "doc" && (row.mediaType === "text/markdown" || row.mediaType === "text/html"))
      rendered.set(row.path, row.newBlob);
  const divergent = new Set<string>();
  for (const row of rows)
    if (
      row.role === "doc" &&
      row.mediaType === "text/plain" &&
      rendered.has(row.path) &&
      rendered.get(row.path) !== row.newBlob
    )
      divergent.add(row.path);
  return divergent;
}

/** Source tokens and optional change data can be read independently, including from older blobs. */
export function storedSourceParts(blob: unknown): SourcePart[] | undefined {
  if (!blob || typeof blob !== "object" || !("parts" in blob) || !("lines" in blob) || !Array.isArray(blob.lines))
    return;
  const { parts, lines } = blob;
  if (!Array.isArray(parts) || parts.length > Math.max(LIMITS.htmlPartsPerRevision, LIMITS.blocksPerRevision)) return;
  if (
    parts.every(
      (p) =>
        p &&
        typeof p.hash === "string" &&
        /^[0-9a-f]{8}(?:-(?:[2-9]|[1-9]\d+))?$/.test(p.hash) &&
        Number.isSafeInteger(p.start) &&
        Number.isSafeInteger(p.end) &&
        p.start > 0 &&
        p.start <= p.end &&
        p.end <= lines.length,
    )
  )
    return parts;
}

type LinePart = { end: number; span: number; revision: number };

function priority(a: LinePart, b: LinePart): number {
  return a.span - b.span || b.revision - a.revision;
}

// The root is the smallest covering range, with newer changes first on a tie.
// Expired entries can stay below it until they reach the root.
function pushPart(heap: LinePart[], part: LinePart) {
  let index = heap.length;
  heap.push(part);
  while (index > 0) {
    const parent = (index - 1) >>> 1;
    const above = heap[parent] as LinePart;
    if (priority(above, part) <= 0) break;
    heap[index] = above;
    index = parent;
  }
  heap[index] = part;
}

function popPart(heap: LinePart[]) {
  const last = heap.pop();
  if (!last || !heap.length) return;
  let index = 0;
  while (2 * index + 1 < heap.length) {
    let child = 2 * index + 1;
    const right = heap[child + 1];
    if (right && priority(right, heap[child] as LinePart) < 0) child++;
    const below = heap[child] as LinePart;
    if (priority(last, below) <= 0) break;
    heap[index] = below;
    index = child;
  }
  heap[index] = last;
}

export function sourceChanges(
  parts: SourcePart[],
  prefix: string,
  changed: ReadonlyMap<string, number | null>,
  lines: SourceContent["lines"],
): SourceDocChanges {
  const marks: SourceDocChanges = [];
  if (!changed.size || !parts.length) return marks;
  const sorted: (LinePart & { start: number })[] = [];
  for (const { start, end, hash } of parts) {
    const revision = changed.get(prefix + hash);
    if (revision != null) sorted.push({ start, end, span: end - start, revision });
  }
  sorted.sort((a, b) => a.start - b.start);
  const active: LinePart[] = [];
  let next = 0;
  let run: SourceDocChanges[number] | undefined;
  for (const [index, tokens] of lines.entries()) {
    const line = index + 1;
    while (sorted[next]?.start === line) pushPart(active, sorted[next++] as LinePart);
    while (active[0] && active[0].end < line) popPart(active);
    const inner = active[0];
    if (inner) {
      if (run?.revision === inner.revision) run.end = line;
      else {
        run = { start: line, end: line, revision: inner.revision };
        marks.push(run);
      }
    } else if (run && tokens.some((token) => /\S/u.test(token.text))) run = undefined;
    if (!inner && next === sorted.length) break;
  }
  return marks;
}
