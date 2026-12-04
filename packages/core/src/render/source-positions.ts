import type { Transformer } from "unified";
import { type SourcePart, sourceLineAt } from "../source-lines.ts";
import type { Block, HtmlNode, HtmlRoot } from "./blocks.ts";

type Position = NonNullable<HtmlNode["position"]>;

/** Bound a split wrapper by its own descendants. Coalesced list text may have no position,
 * in which case the neighbouring diagram and item boundaries delimit just that piece. */
export function childrenPosition(
  children: HtmlRoot["children"],
  from?: Position["start"],
  to?: Position["end"],
): Position | undefined {
  let first: Position["start"] | undefined;
  let last: Position["end"] | undefined;
  let trailingText = false;
  for (const child of children) {
    if (child.type === "text" && !child.value.trim()) continue;
    const position = nodePosition(child);
    if (!position) {
      if (child.type === "text") {
        first ??= from;
        trailingText = true;
      }
      continue;
    }
    trailingText = false;
    if ((position.start.offset ?? Infinity) < (first?.offset ?? Infinity)) first = position.start;
    if ((position.end.offset ?? -1) > (last?.offset ?? -1)) last = position.end;
  }
  if (trailingText && to) last = to;
  if (first && last) return { start: first, end: last };
  if (from && to) return { start: from, end: to };
}

function nodePosition(node: HtmlNode): Position | undefined {
  if (node.type === "text" && !node.value.trim()) return;
  const position = node.position;
  if (
    position?.start?.offset !== undefined &&
    position.end?.offset !== undefined &&
    position.start.offset < position.end.offset
  )
    return position;
  if ("children" in node) return childrenPosition(node.children);
}

/** Shiki replaces each highlighted pre with a root containing a new pre. Keep its original fence bounds. */
export function rememberFencePositions(): Transformer<HtmlRoot> {
  return (tree, file) => {
    if (!file.data.trackSource) return;
    const restore: (() => void)[] = [];
    const walk = (parent: HtmlNode) => {
      if (!("children" in parent)) return;
      for (const [i, node] of parent.children.entries()) {
        if (node.type !== "element") continue;
        if (node.tagName === "pre") {
          restore.push(() => {
            // Shiki inserts nested roots outside HAST's declared child types.
            const replacement = parent.children[i] as HtmlNode | undefined;
            const pre = replacement?.type === "root" ? replacement.children[0] : undefined;
            if (pre?.type === "element") pre.position = node.position;
          });
        } else walk(node);
      }
    };
    walk(tree);
    file.data.restoreFences = () => {
      for (const apply of restore) apply();
    };
  };
}

export type SourcePartOutput = { parts: SourcePart[]; count: number; maxCount: number; maxBytes?: number };

export function sourcePartCollector(
  output: SourcePartOutput,
  source: string,
  replaced: { start: number; end: number }[],
) {
  const { parts, maxCount, maxBytes } = output;
  const line = sourceLineAt(source);
  const encoder = new TextEncoder();
  let bytes = 2; // The surrounding JSON array.
  // Each collapsed table occupies three fence lines. Map those and all subsequent lines back.
  const original: number[] = [0];
  if (replaced.length) {
    let next = 1;
    for (const { start, end } of replaced) {
      while (next < start) original.push(next++);
      original.push(start, start, end);
      next = end + 1;
    }
    const last = line(source.length);
    while (original.length <= last) original.push(next++);
  }
  const originalLine = (offset: number) => {
    const n = line(offset);
    return original[n] ?? n;
  };
  return (hash: string, node: HtmlNode, block: Block) => {
    const position = nodePosition(node);
    const start = position?.start.offset;
    const end = position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (++output.count > maxCount) return;
    if (maxBytes !== undefined) {
      bytes += encoder.encode(JSON.stringify(block)).byteLength + Number(parts.length > 0);
      if (bytes > maxBytes) throw new Error("Source parts exceed the render budget");
    }
    const raw = source.slice(start, end);
    const first = end - raw.trimStart().length;
    const last = start + raw.trimEnd().length - 1;
    parts.push({ hash, start: originalLine(first), end: originalLine(last) });
  };
}
