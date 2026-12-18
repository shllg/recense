import {
  effectiveQuestionOptions,
  type FileFlag,
  type FileStatus,
  type ItemRead,
  itemKind,
  LIMITS,
  type QuestionSetView,
  type RenderedBlock,
  type RenderedWriteup,
  type SourceContent,
  shownWriteupSection,
} from "@recense/contract";
import { docText } from "../place/html.ts";
import { type DownloadDiffHunk, itemDiffHunks } from "../render/download-diff.ts";
import { singleLine } from "./content.ts";
import { blocksToMarkdown, CODE_INDENT, codeFence, inlineCode, literal } from "./markdown.ts";

const label = (value: string) => literal(singleLine(value));
const field = (value: string) => inlineCode(value.replace(/[\r\n\u2028\u2029]/gu, " "));

// An indented code block needs a blank line after the preceding paragraph.
function afterLabel(markdown: string) {
  return markdown.startsWith(CODE_INDENT) ? `\n${markdown}` : markdown;
}

function blocks(values: RenderedBlock[], kinds?: ReadonlyMap<string, string>) {
  return values
    .map((block) => {
      const kind = kinds?.get(block.id);
      return `[block ${block.id}]${kind ? ` (${kind})` : ""}\n${afterLabel(blocksToMarkdown([block]))}`;
    })
    .join("\n\n");
}

export function itemHeader({
  title,
  kind,
  revision,
  latestRevision,
}: Pick<ItemRead, "title" | "kind" | "revision" | "latestRevision">) {
  const version =
    revision === latestRevision ? `${revision} of ${latestRevision}` : `${revision}; the newest is ${latestRevision}`;
  return [
    `# ${label(title)}`,
    `Kind: ${itemKind(kind).label}. Revision ${version}.`,
    "A comment points at a part with a Target from packages/contract/src/target.ts. Each part below names its kind and fields. A span's quote, prefix and suffix are text from that block or page.",
  ].join("\n\n");
}

export function itemWriteup(writeup: RenderedWriteup, seq: number) {
  const sections = writeup.sections.filter(({ key, blocks }) => shownWriteupSection(key, seq) && blocks.length);
  if (!sections.length) return "";
  const kinds = new Map<string, string>();
  for (const item of [...(writeup.checked ?? []), ...(writeup.needsYou ?? [])])
    for (const id of item.blockIds) kinds.set(id, item.kind);
  return [
    "## Writeup\nComment on a block: `writeup-span` with `blockId`.",
    ...sections.map((section) => {
      const topic = section.topic ? `\nTopic: ${field(section.topic)}` : "";
      return `### ${label(section.label)}${topic}\n\n${blocks(section.blocks, kinds)}`;
    }),
  ].join("\n\n");
}

export const ITEM_TOPICS = "## Topics\nComment on a topic: `topic` with `slug`. On a file: `file` with `path`.";

export function itemTopic(topic: { title: string; slug: string; summary: string }, paths: string[]) {
  const files = paths.length ? ` Files: ${paths.map(field).join(", ")}.` : "";
  return [`### ${label(topic.title)}`, `Topic: ${field(topic.slug)}.${files}`, label(topic.summary)]
    .filter(Boolean)
    .join("\n");
}

export const ITEM_DOCS = "## Docs";

export function itemMarkdownDoc(path: string, content: RenderedBlock[] | null) {
  return [
    `### ${label(path)} (Markdown)`,
    `Comment on a block: \`doc-span\` with \`path\` ${field(path)} and \`blockId\`.`,
    content ? blocks(content) : "This document was not rendered.",
  ].join("\n");
}

export function itemHtmlDoc(path: string, html: string) {
  const text = docText(html);
  return [
    `### ${label(path)} (HTML)`,
    `Comment on a passage: \`html-span\` with \`path\` ${field(path)}, and quote, prefix and suffix from this text.`,
    "Text from an HTML page can include parts the page hides.",
    text === null ? "The page text is unavailable." : afterLabel(codeFence(text)),
  ].join("\n");
}

const lineFields = [
  "`start`, `end`, `lines` (the exact text of lines start through end, inclusive),",
  `\`before\` and \`after\` (up to ${LIMITS.diffContextLines} lines immediately before and after the range, empty arrays allowed).`,
].join(" ");

export function itemSourceDoc(path: string, content: SourceContent | null) {
  const heading = [
    `### ${label(path)} (source)`,
    `Comment on lines: \`source-lines\` with \`path\` ${field(path)}, ${lineFields}`,
  ].join("\n");
  if (!content) return `${heading}\nThis document was not rendered.`;
  const width = String(content.lines.length).length;
  const lines = content.lines.map(
    (tokens, i) => `${String(i + 1).padStart(width)} | ${tokens.map((t) => t.text).join("")}`,
  );
  return `${heading}\n${afterLabel(codeFence(lines.join("\n"), content.language))}`;
}

export const ITEM_DIFF = [
  "## Diff",
  `Comment on lines: \`lines\` with \`side\` (\`old\` or \`new\`), \`path\`, ${lineFields}`,
  "On a whole file: `file` with `path`.",
].join("\n");

export type ItemDiffFile = {
  path: string;
  oldPath: string | null;
  status: FileStatus | null;
  flag: FileFlag | null;
  topic: string | null;
};

function numberedHunk({ oldStart, newStart, lines }: DownloadDiffHunk) {
  let old = oldStart;
  let next = newStart;
  const width = String(Math.max(oldStart, newStart) + lines.length - 1).length;
  const rows = [`@@ old ${oldStart} new ${newStart} @@`];
  for (const line of lines) {
    const marker = line[0];
    if (marker === "\\") {
      rows.push(line);
      continue;
    }
    const before = marker === "+" ? "" : String(old++);
    const after = marker === "-" ? "" : String(next++);
    rows.push(`${marker} ${before.padStart(width)} ${after.padStart(width)} | ${line.slice(1)}`);
  }
  return rows.join("\n");
}

export function itemDiff(file: ItemDiffFile, old: string | null, next: string | null) {
  const was = file.oldPath ? `; was ${label(file.oldPath)}` : "";
  const heading = [`### ${label(file.path)} (${file.status ?? "modified"}${was})`];
  heading.push(`Path: ${inlineCode(file.path)}`);
  if (file.oldPath) heading.push(`Old path: ${inlineCode(file.oldPath)}`);
  if (file.topic) heading.push(`Topic: ${field(file.topic)}`);
  if (old === null && next === null) {
    if (file.flag === "binary") heading.push("Binary file: no lines.");
    else if (file.flag === "oversized") heading.push("Too large to show.");
    else heading.push("No text side is available.");
  } else {
    if (file.flag) {
      const side = old === null ? "old" : "new";
      heading.push(`The ${side} side is ${file.flag === "binary" ? "binary" : "too large to show"}.`);
    }
    const hunks = itemDiffHunks(old, next);
    if (!hunks) heading.push("The diff is too long to show.");
    else if (!hunks.length) heading.push("No text changes.");
    else heading.push(afterLabel(codeFence(hunks.map(numberedHunk).join("\n"), "diff")));
  }
  return heading.join("\n");
}

export function itemQuestions(set: QuestionSetView) {
  const parts = [
    `## Questions\nComment on a question: \`question\` with \`path\` ${field(set.path)} and \`questionId\`.`,
  ];
  if (set.intro?.length) parts.push(blocks(set.intro));
  for (const question of set.questions) {
    const lines = [`### ${field(question.id)}: ${label(question.prompt)}`, `Type: ${question.type}.`];
    if (question.topic) lines.push(`Topic: ${field(question.topic)}`);
    for (const option of effectiveQuestionOptions(question))
      lines.push(`- ${field(option.id)}: ${label(option.label)}${option.recommended ? " (recommended)" : ""}`);
    parts.push(lines.join("\n"));
    if (question.context?.length) parts.push(blocks(question.context));
  }
  return parts.join("\n\n");
}

export function itemQuestionStatus(states: { id: string; open: number }[]) {
  return ["## Question status", ...states.map(({ id, open }) => `- ${field(id)}: ${open ? "Open" : "Answered"}.`)].join(
    "\n",
  );
}

export const ITEM_THREADS = "## Threads";
export const itemThread = (id: string) => `### Thread ${field(id)}`;
