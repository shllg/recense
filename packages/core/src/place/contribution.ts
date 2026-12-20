import { type ContributionRefusal, LIMITS, type Target } from "@recense/contract";
import { normalizeText } from "../render/normalize.ts";
import { normalizeContributionQuote } from "../render/writeup.ts";
import { completeLineTarget } from "./lines.ts";
import type { PlaceContext } from "./place.ts";
import { firstTwoMatches } from "./search.ts";
import { spanContext } from "./span.ts";

/** Check only the named location. Ordinary placement can search elsewhere on later revisions. */
export function contributionAnchor(
  target: Target,
  ctx: Pick<PlaceContext, "writeup" | "docs" | "sources" | "files" | "topics" | "topicText">,
): Target | ContributionRefusal {
  let text: string;
  let markdown: "prose" | "table" | undefined;
  switch (target.kind) {
    case "review":
      return target;
    case "file":
      return ctx.files.has(target.path) ? target : "target-missing";
    case "source-lines": {
      const source = ctx.sources?.get(target.path);
      if (!source) return "target-missing";
      return completeLineTarget(target, source.text) ?? "lines-mismatch";
    }
    case "lines": {
      const file = ctx.files.get(target.path);
      if (!file) return "target-missing";
      const side = target.side === "old" ? file.oldText : file.newText;
      if (side === undefined) return "lines-mismatch";
      return completeLineTarget(target, side) ?? "lines-mismatch";
    }
    case "topic": {
      if (!ctx.topics.has(target.slug)) return "target-missing";
      if (!target.part) return target;
      const topic = ctx.topicText?.get(target.slug);
      if (!topic) return "target-missing";
      // The item read escapes the title and quotes the summary as supplied.
      text = normalizeText(topic[target.part]);
      break;
    }
    case "html-span": {
      const doc = ctx.docs.get(target.path);
      if (doc?.kind !== "html") return "target-missing";
      text = doc.text ?? "";
      markdown = "prose";
      break;
    }
    case "writeup-span":
    case "doc-span": {
      const doc = target.kind === "doc-span" ? ctx.docs.get(target.path) : undefined;
      const blocks = target.kind === "writeup-span" ? ctx.writeup : doc?.kind === "markdown" ? doc.blocks : [];
      const block = blocks.find((b) => b.id === target.blockId);
      if (!block) return "target-missing";
      text = normalizeText(block.text);
      if (block.kind === "table") markdown = "table";
      else if (["heading", "paragraph", "item", "quote"].includes(block.kind)) markdown = "prose";
      break;
    }
    default:
      return "target-missing";
  }
  let quote = normalizeText(target.quote ?? "");
  if (!quote || quote.length > LIMITS.quoteChars) return "quote-missing";
  let matches = firstTwoMatches(text, quote);
  if (!matches.length && markdown) {
    const plain = normalizeContributionQuote(quote, markdown === "table");
    if (!plain || plain === quote || plain.length > LIMITS.quoteChars) return "quote-missing";
    quote = plain;
    matches = firstTwoMatches(text, quote);
  }
  const start = matches[0];
  if (start === undefined) return "quote-missing";
  if (matches.length > 1) return "quote-repeated";
  return { ...target, quote, ...spanContext(text, start, start + quote.length) };
}
