import { LIMITS, type SourceDocChanges } from "@recense/contract";
import { blockHash, type SourcePart } from "@recense/core";

/** File paths cannot contain NUL, so the two views hash distinct inputs. */
export async function sourceIdPrefix(path: string) {
  return `doc-${await blockHash(`${path}\0source`)}-`;
}

/** Source tokens and optional change data can be read independently, including from older blobs. */
export function storedSourceParts(blob: unknown): SourcePart[] | undefined {
  if (!blob || typeof blob !== "object" || !("parts" in blob) || !("lines" in blob) || !Array.isArray(blob.lines))
    return;
  const { parts, lines } = blob;
  if (!Array.isArray(parts) || parts.length > LIMITS.htmlPartsPerRevision) return;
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

export function sourceChanges(
  parts: SourcePart[],
  prefix: string,
  changed: ReadonlyMap<string, number | null>,
): SourceDocChanges {
  const runs: SourceDocChanges = [];
  let run: SourceDocChanges[number] | undefined;
  for (const { hash, start, end } of parts.toSorted((a, b) => a.start - b.start)) {
    const revision = changed.get(prefix + hash);
    if (!revision) run = undefined;
    else if (run?.revision === revision) {
      run.end = Math.max(run.end, end);
    } else {
      run = { start, end, revision };
      runs.push(run);
    }
  }
  // Nested parts can overlap even when their revisions differ.
  const marks: SourceDocChanges = [];
  for (const range of runs) {
    const last = marks.at(-1);
    if (last && last.end >= range.start) {
      last.end = Math.max(last.end, range.end);
      last.revision = Math.max(last.revision, range.revision);
    } else marks.push(range);
  }
  return marks;
}
