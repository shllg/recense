import type { LinkRead, Outcome, PlacementLocation, RenderedWriteup, Target } from "@recense/contract";
import { blocksToMarkdown, codeFence } from "./markdown.ts";

export function topicMarkdown(topic: { slug: string; title: string; summary: string }, { sections }: RenderedWriteup) {
  const parts = sections
    .filter((s) => s.topic === topic.slug)
    .flatMap((s) => [`## ${s.label}`, blocksToMarkdown(s.blocks)]);
  if (!parts.length) return;
  return [`# ${topic.title}`, topic.summary, ...parts].filter(Boolean).join("\n\n");
}

function blockquote(text: string) {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function threadTargetMarkdown(target: Target, where: LinkRead["where"], location?: PlacementLocation | null) {
  const place = location ?? target;
  const label = "path" in place ? place.path : where.area === "writeup" ? where.section : "the whole review";
  if (place.kind === "lines" || place.kind === "source-lines") {
    const side = place.kind === "lines" ? ` (${place.side})` : "";
    const range = `${label}${side}, lines ${place.start}–${place.end}`;
    return "lines" in target ? `${range}\n\n${codeFence(target.lines.join("\n"))}` : range;
  }
  const quote = "quote" in place ? place.quote : "quote" in target ? target.quote : undefined;
  return quote ? `${label}\n\n${blockquote(quote)}` : label;
}

export function threadCommentMarkdown(comment: {
  author: "user" | "agent";
  outcome: Outcome | null;
  sendId: string | null;
  body: string;
}) {
  const author = comment.author === "user" ? "reviewer" : "agent";
  return (
    [author, comment.outcome, comment.author === "user" && comment.sendId === null ? "(unsent)" : null]
      .filter(Boolean)
      .join(" ") +
    "\n\n" +
    blockquote(comment.body)
  );
}
