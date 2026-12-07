import type { LinkRead, Outcome, RenderedWriteup, Target } from "@recense/contract";
import { blocksToMarkdown, codeFence } from "./markdown.ts";

export function topicMarkdown(topic: { slug: string; title: string; summary: string }, { sections }: RenderedWriteup) {
  const parts = sections
    .filter((s) => s.topic === topic.slug)
    .flatMap((s) => [`## ${s.label}`, blocksToMarkdown(s.blocks)]);
  return [`# ${topic.title}`, topic.summary, ...parts].filter(Boolean).join("\n\n");
}

export function threadTargetMarkdown(target: Target, where: LinkRead["where"]) {
  const label = "path" in target ? target.path : where.area === "writeup" ? where.section : "the whole review";
  if (target.kind === "lines" || target.kind === "source-lines") {
    const side = target.kind === "lines" ? ` (${target.side})` : "";
    return `${label}${side}, lines ${target.start}–${target.end}\n\n${codeFence(target.lines.join("\n"))}`;
  }
  return "quote" in target && target.quote
    ? label +
        "\n\n" +
        target.quote
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")
    : label;
}

export function threadCommentMarkdown(comment: {
  author: "user" | "agent";
  outcome: Outcome | null;
  sendId: string | null;
  body: string;
}) {
  const author = comment.author === "user" ? "reviewer" : "agent";
  return (
    [author, comment.outcome, comment.sendId === null ? "(unsent)" : null].filter(Boolean).join(" ") +
    "\n\n" +
    comment.body
  );
}
