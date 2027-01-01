import type {
  AnswerView,
  CommentAuthor,
  Contributor,
  LinkRead,
  Outcome,
  PlacementLocation,
  RenderedWriteup,
  Target,
} from "@recense/contract";
import { blocksToMarkdown, codeFence, inlineCode, literal } from "./markdown.ts";

export function singleLine(text: string) {
  return text.replace(/[\s\p{Cc}]+/gu, (run) => (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(run) ? " " : run)).trim();
}

export function topicMarkdown(topic: { slug: string; title: string; summary: string }, { sections }: RenderedWriteup) {
  const parts = sections
    .filter((s) => s.topic === topic.slug)
    .flatMap((s) => [`## ${singleLine(s.label)}`, blocksToMarkdown(s.blocks)]);
  if (!parts.length) return;
  return [`# ${singleLine(topic.title)}`, topic.summary, ...parts].filter(Boolean).join("\n\n");
}

export function blockquote(text: string) {
  return text
    .split(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export function threadTargetMarkdown(
  target: Target,
  where: LinkRead["where"],
  location?: PlacementLocation | null,
  wholeItem = false,
  needsYouText?: string | null,
) {
  const place = location ?? target;
  if (place.kind === "question") {
    if (!needsYouText) return `On question: ${place.questionId}`;
    const label = `Needs you: ${literal(singleLine(needsYouText))}`;
    return wholeItem ? blockquote(label) : label;
  }
  const label = "path" in place ? place.path : where.area === "writeup" ? where.section : "the whole review";
  const line = singleLine(label);
  const on =
    wholeItem && ("path" in place || where.area === "writeup") ? blockquote(`On: ${literal(line)}`) : `On: ${line}`;
  if (place.kind === "pdf-page") return `${on}, page ${place.page}`;
  if (place.kind === "lines" || place.kind === "source-lines") {
    const side = place.kind === "lines" ? ` (${place.side})` : "";
    const range = `${on}${side}, lines ${place.start}–${place.end}`;
    return "lines" in target ? `${range}\n\n${codeFence(target.lines.join("\n"))}` : range;
  }
  const quote = "quote" in place ? place.quote : "quote" in target ? target.quote : undefined;
  return quote ? `${on}\n\n${blockquote(quote)}` : on;
}

type ThreadComment = {
  author: CommentAuthor;
  contributor?: Contributor | null;
  pickChoices?: AnswerView["choices"] | null;
  questionChanged?: boolean;
  outcome: Outcome | null;
  sendId: string | null;
  body: string;
};

export function recommendationLabel(questionChanged?: boolean) {
  return questionChanged ? "Recommends (question changed)" : "Recommends";
}

export function threadCommentParts(comment: ThreadComment, choiceLine?: string, mode: "item" | "spot" = "item") {
  const { contributor, pickChoices } = comment;
  const author =
    comment.author === "contributor" && contributor
      ? `contributor ${inlineCode(singleLine(contributor.name))} (${inlineCode(contributor.label)})`
      : comment.author === "user"
        ? "reviewer"
        : comment.author;
  const labels = [author, comment.outcome, comment.author === "user" && comment.sendId === null ? "unsent" : null];
  const choices = pickChoices?.map(({ label }) => label).join(", ") ?? choiceLine;
  const recommendation = recommendationLabel(comment.questionChanged);
  const selection = choices
    ? `${pickChoices ? recommendation : "Answer"}: ${singleLine(choices).replace(/[\\`*_{}[\]()<>#!|&~]/gu, "\\$&")}\n\n`
    : "";
  const body = mode === "item" ? blockquote(selection + comment.body) : selection + blockquote(comment.body);
  return { lead: `${pickChoices ? "Pick" : "Comment"} by ${labels.filter(Boolean).join(", ")}:`, body };
}

export function threadCommentMarkdown(comment: ThreadComment, choiceLine?: string) {
  const { lead, body } = threadCommentParts(comment, choiceLine, "spot");
  return `${lead}\n\n${body}`;
}
