import { NEEDS_YOU_PATH, type Placement, type PlacementLocation, type Target, type TopicPart } from "@recense/contract";
import type { Block } from "../render/blocks.ts";
import { normalizeText } from "../render/normalize.ts";
import { placeHtmlSpan } from "./html.ts";
import { type FileSides, placeLines } from "./lines.ts";
import { placeSpan, placeTextSpan } from "./span.ts";

/**
 * renamedFrom covers the entire interval from last's revision (or the target's original
 * revision when last is null) to the new revision. The caller uses composeRenames on those
 * per-revision maps, including revisions where this thread was unplaced. A null destination
 * records deletion. Each revision's entries are simultaneous, so apply the composed map once.
 */
export type PlaceContext = {
  writeup: Block[];
  docs: Map<string, { kind: "markdown"; blocks: Block[] } | { kind: "html"; text: string | null }>;
  sources?: Map<string, { text: string; hash?: string }>;
  pdfs?: ReadonlyMap<string, number | null>;
  files: Map<string, FileSides>;
  renamedFrom: Map<string, string | null>;
  questions?: ReadonlyMap<string, string>;
  topics: ReadonlySet<string>;
  topicText?: ReadonlyMap<string, { title: string; summary: string }>;
  /** Text at the last placed revision, or the creation revision before the first placement. */
  topicAnchor?: { part: TopicPart; text: string };
  last: { location: PlacementLocation; sides?: FileSides } | null;
};

export function placeThread(target: Target, ctx: PlaceContext): Placement {
  const last = ctx.last?.location;
  switch (target.kind) {
    case "question": {
      const path = ctx.questions?.get(target.questionId);
      // A file can be renamed, but a row cannot replace a file question or its picks.
      if (!path || (path === NEEDS_YOU_PATH) !== (target.path === NEEDS_YOU_PATH))
        return { status: "unplaced", reason: "block-gone" };
      return { status: "placed", location: { ...target, path } };
    }
    case "review":
      return { status: "placed", location: { kind: "review" } };
    case "topic": {
      if (!ctx.topics.has(target.slug)) return { status: "unplaced", reason: "topic-gone" };
      if (target.part === undefined) return { status: "placed", location: { kind: "topic", slug: target.slug } };
      const topic = ctx.topicText?.get(target.slug);
      if (!topic) throw new Error("Missing topic placement text");
      const { topicAnchor } = ctx;
      const unchanged =
        topicAnchor !== undefined && normalizeText(topicAnchor.text) === normalizeText(topic[topicAnchor.part]);
      const result = placeTextSpan(
        (["title", "summary"] as const).map((part) => ({ id: part, text: topic[part] })),
        {
          blockId: unchanged ? topicAnchor.part : "",
          quote: target.quote ?? "",
          prefix: target.prefix ?? "",
          suffix: target.suffix ?? "",
        },
      );
      return result.status === "unplaced"
        ? result
        : {
            status: "placed",
            location: { kind: "topic", slug: target.slug, part: result.block.id, ...result.range },
          };
    }
    case "writeup-span":
      return placeSpan(ctx.writeup, {
        ...target,
        blockId: last?.kind === "writeup-span" ? last.blockId : target.blockId,
      });
    case "pdf-page": {
      const { path, page } = target;
      const count = ctx.pdfs?.get(path);
      if (count === undefined) return { status: "unplaced", reason: "file-gone" };
      if (count !== null && page > count) return { status: "unplaced", reason: "block-gone" };
      return { status: "placed", location: { kind: "pdf-page", path, page } };
    }
    default: {
      const previousPath = last?.kind === target.kind && "path" in last ? last.path : target.path;
      const renamed = ctx.renamedFrom.get(previousPath);
      if (renamed === null) return { status: "unplaced", reason: "file-gone" };
      const path = renamed ?? previousPath;
      if (target.kind === "file") {
        return ctx.files.has(path)
          ? { status: "placed", location: { kind: "file", path } }
          : { status: "unplaced", reason: "file-gone" };
      }
      if (target.kind === "source-lines") {
        const previous = last?.kind === "source-lines" ? last : target;
        const source = ctx.sources?.get(path);
        return placeLines(
          { ...target, path },
          { start: previous.start, end: previous.end, sides: ctx.last?.sides ?? {} },
          source ? { newText: source.text, newHash: source.hash } : null,
        );
      }
      if (target.kind === "lines") {
        const previous = last?.kind === "lines" && last.side === target.side ? last : target;
        return placeLines(
          { ...target, path },
          {
            start: previous.start,
            end: previous.end,
            sides: ctx.last?.sides ?? {},
          },
          ctx.files.get(path) ?? null,
        );
      }
      const doc = ctx.docs.get(path);
      if (!doc) return { status: "unplaced", reason: "file-gone" };
      if (target.kind === "html-span") {
        return doc.kind === "html"
          ? placeHtmlSpan(doc.text, { ...target, path })
          : { status: "unplaced", reason: "block-gone" };
      }
      return doc.kind === "markdown"
        ? placeSpan(doc.blocks, { ...target, path, blockId: last?.kind === "doc-span" ? last.blockId : target.blockId })
        : { status: "unplaced", reason: "block-gone" };
    }
  }
}
