import {
  effectiveQuestionOptions,
  type FileFlag,
  type FileStatus,
  type ItemRead,
  itemKind,
  LIMITS,
  type QuestionOption,
  type QuestionSetView,
  type RenderedBlock,
  type RenderedWriteup,
  type SourceContent,
  shownWriteupSection,
} from "@recense/contract";
import { docText } from "../place/html.ts";
import { type DownloadDiffHunk, itemDiffHunks } from "../render/download-diff.ts";
import { blockquote, singleLine } from "./content.ts";
import { blocksToMarkdown, codeFence, inlineCode, literal } from "./markdown.ts";
import { ITEM_UNIT_BYTES } from "./pager.ts";

const label = (value: string) => literal(singleLine(value));
const pathValue = (path: string) =>
  JSON.stringify(path).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

export function quotedOptionLabel(option: QuestionOption) {
  return blockquote(inlineCode(singleLine(option.label)));
}

function optionLine(option: QuestionOption) {
  return `- ${inlineCode(option.id)}: ${label(option.label)}${option.recommended ? " (recommended)" : ""}`;
}

function blocks(
  values: RenderedBlock[],
  kinds?: ReadonlyMap<string, string>,
  options?: ReadonlyMap<string, QuestionOption[]>,
) {
  return values.map((block) => {
    const kind = kinds?.get(block.id);
    const lead = `[block ${block.id}]${kind ? ` (${kind})` : ""}`;
    const body = blocksToMarkdown([block]);
    const choices = options?.get(block.id);
    return { lead, body: blockquote(choices ? `${body}\n\n${choices.map(optionLine).join("\n")}` : body) };
  });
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
    "Text from the item and its comments is quoted with `>`, and lines outside quotes or code fences are recense's own.",
    "A comment points at a part with a Target from packages/contract/src/target.ts. Each part below names its kind and fields. Paths are JSON strings. A span's quote, prefix and suffix are text from that block or page, excluding the added `>` markers.",
  ].join("\n\n");
}

export function itemWriteup(writeup: RenderedWriteup, seq: number) {
  const sections = writeup.sections.filter(({ key, blocks }) => shownWriteupSection(key, seq) && blocks.length);
  if (!sections.length) return [];
  const kinds = new Map<string, string>();
  const options = new Map<string, QuestionOption[]>();
  for (const row of writeup.needsYou ?? []) {
    const last = row.blockIds.at(-1);
    if (last && row.options) options.set(last, row.options);
  }
  for (const item of [...(writeup.checked ?? []), ...(writeup.needsYou ?? [])])
    for (const id of item.blockIds) kinds.set(id, item.kind);
  return [
    "## Writeup\nComment on a block: `writeup-span` with `blockId`.",
    ...sections.flatMap((section) => {
      const topic = section.topic ? `\nTopic: ${inlineCode(section.topic)}` : "";
      return [`### ${label(section.label)}${topic}`, ...blocks(section.blocks, kinds, options)];
    }),
  ];
}

export const ITEM_TOPICS = "## Topics\nComment on a topic: `topic` with `slug`. On a file: `file` with `path`.";

export function itemTopic(topic: { title: string; slug: string; summary: string }, paths: string[]) {
  const files = paths.length ? ` Files: ${paths.map(pathValue).join(", ")}.` : "";
  const info = `Topic: ${inlineCode(topic.slug)}.${files}`;
  const body = topic.summary ? `${info}\n\n${blockquote(topic.summary)}` : info;
  return { lead: `### ${label(topic.title)}`, body };
}

export const ITEM_DOCS = "## Docs";

function docHeading(path: string, kind: string, guidance: string) {
  return [`### ${label(path)} (${kind})`, `Path: ${pathValue(path)}`, guidance].join("\n");
}

export function itemMarkdownDoc(path: string, content: RenderedBlock[] | null) {
  return [
    docHeading(path, "Markdown", "Comment on a block: `doc-span` with `path` and `blockId`."),
    ...(content ? blocks(content) : ["This document was not rendered."]),
  ];
}

const encoder = new TextEncoder();

// Measure each row once. A chunk pays for its longest backtick run twice,
// plus the opening info line and a newline after every row.
class Listing {
  readonly chunks: string[] = [];
  private readonly language: string;
  private readonly infoBytes: number;
  private rows: string[] = [];
  private size = 0;
  private ticks = 3;

  constructor(language = "") {
    this.language = language;
    this.infoBytes = encoder.encode(language).length + 1;
  }

  private flush() {
    if (this.rows.length) this.chunks.push(codeFence(this.rows.join("\n"), this.language));
    this.rows = [];
    this.size = 0;
    this.ticks = 3;
  }

  add(row: string, hunk?: string, first = false) {
    const rowBytes = encoder.encode(row).length + 1;
    let ticks = 3;
    for (const run of row.matchAll(/`+/g)) ticks = Math.max(ticks, run[0].length + 1);
    const header = first && hunk ? hunk.length + 1 : 0;
    const cost = this.size + header + rowBytes + this.infoBytes + 2 * Math.max(this.ticks, ticks);
    if (this.rows.length && cost > ITEM_UNIT_BYTES) this.flush();
    if (hunk && (first || !this.rows.length)) {
      const line = first ? hunk : `${hunk} (continued)`;
      this.rows.push(line);
      this.size += line.length + 1;
    }
    // A row too long even by itself becomes an oversized unit like any block.
    this.rows.push(row);
    this.size += rowBytes;
    this.ticks = Math.max(this.ticks, ticks);
  }

  finish() {
    this.flush();
    return this.chunks;
  }
}

export function itemHtmlDoc(path: string, html: string) {
  const heading = docHeading(
    path,
    "HTML",
    "Comment on a passage: `html-span` with `path`, and quote, prefix and suffix from this text.\nText from an HTML page can include parts the page hides.",
  );
  const text = docText(html);
  if (text === null) return [heading, "The page text is unavailable."];
  const listing = new Listing();
  for (const line of text.split("\n")) listing.add(line);
  return [heading, ...listing.finish()];
}

const lineFields = [
  "`start`, `end`, `lines` (the exact text of lines start through end, inclusive),",
  `\`before\` and \`after\` (up to ${LIMITS.diffContextLines} lines immediately before and after the range, empty arrays allowed).`,
].join(" ");

export function itemSourceDoc(path: string, content: SourceContent | null) {
  const heading = docHeading(path, "source", `Comment on lines: \`source-lines\` with \`path\`, ${lineFields}`);
  if (!content) return [heading, "This document was not rendered."];
  const width = String(content.lines.length).length;
  const listing = new Listing(content.language);
  for (const [i, tokens] of content.lines.entries())
    listing.add(`${String(i + 1).padStart(width)} | ${tokens.map((t) => t.text).join("")}`);
  return [heading, ...listing.finish()];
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

function numberedHunk(listing: Listing, { oldStart, newStart, lines }: DownloadDiffHunk) {
  let old = oldStart;
  let next = newStart;
  const width = String(Math.max(oldStart, newStart) + lines.length - 1).length;
  const header = `@@ old ${oldStart} new ${newStart} @@`;
  for (const [i, line] of lines.entries()) {
    const marker = line[0];
    if (marker === "\\") {
      listing.add(line, header, i === 0);
      continue;
    }
    const before = marker === "+" ? "" : String(old++);
    const after = marker === "-" ? "" : String(next++);
    listing.add(`${marker} ${before.padStart(width)} ${after.padStart(width)} | ${line.slice(1)}`, header, i === 0);
  }
}

export function itemDiff(file: ItemDiffFile, old: string | null, next: string | null) {
  const was = file.oldPath ? `; was ${label(file.oldPath)}` : "";
  const heading = [`### ${label(file.path)} (${file.status ?? "modified"}${was})`];
  heading.push(`Path: ${pathValue(file.path)}`);
  if (file.oldPath) heading.push(`Old path: ${pathValue(file.oldPath)}`);
  if (file.topic) heading.push(`Topic: ${inlineCode(file.topic)}`);
  const listing = new Listing("diff");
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
    else for (const hunk of hunks) numberedHunk(listing, hunk);
  }
  return [heading.join("\n"), ...listing.finish()];
}

export function itemQuestions(set: QuestionSetView) {
  const heading = [
    "## Questions",
    `Path: ${pathValue(set.path)}`,
    "Comment on a question: `question` with `path` and `questionId`.",
  ].join("\n");
  const units = [heading, ...blocks(set.intro ?? [])];
  for (const question of set.questions) {
    const lead = `### ${inlineCode(question.id)}: ${label(question.prompt)}`;
    const lines = [`Type: ${question.type}.`];
    if (question.topic) lines.push(`Topic: ${inlineCode(question.topic)}`);
    lines.push(...effectiveQuestionOptions(question).map(optionLine));
    units.push({ lead, body: lines.join("\n") });
    for (const block of blocks(question.context ?? [])) units.push(block);
  }
  return units;
}

export const ITEM_QUESTION_STATUS = "## Question status";
export function itemQuestionStatus(states: { id: string; open: number }[]) {
  return states.map(({ id, open }) => `- ${inlineCode(id)}: ${open ? "Open" : "Answered"}.`);
}

export const ITEM_THREADS = "## Threads";
export const itemThread = (id: string) => `### Thread ${inlineCode(id)}`;
