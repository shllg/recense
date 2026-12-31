import {
  type CommentAuthor,
  type Contributor,
  hidesWriteupBlock,
  type Outcome,
  type Placement,
  type Target,
  type ThreadState,
  type TopicMeta,
  unplacedReason,
} from "@recense/contract";
import type { DownloadDiffFile, DownloadDiffReveal } from "./download-diff.ts";

export type DownloadComment = {
  author: CommentAuthor;
  contributor?: Contributor;
  sent: boolean;
  body: string;
  html: string | null;
  choiceLine?: string;
  pickLabels?: string[];
  questionChanged?: boolean;
  createdAt: number;
  outcome?: Outcome;
};
export type DownloadThreadInput = {
  target: Target;
  needsYouText?: string | null;
  placement: Placement;
  state: ThreadState;
  createdOn: number;
  addressedIn?: number;
  comments: DownloadComment[];
};
export type DownloadThread = {
  where: string;
  state: ThreadState;
  quote?: string;
  lines?: string[];
  note?: string;
  comments: DownloadComment[];
};
export type FileThreads = {
  /** Time this review was copied from another machine, in epoch milliseconds. */
  copiedAt?: number;
  /** Whole-review threads (home file only). */
  top: DownloadThread[];
  /** Block id to the threads shown right after that block. */
  blocks: Map<string, DownloadThread[]>;
  /** Topic slug to the threads shown in that topic's section. */
  topics: Map<string, DownloadThread[]>;
  /** Source line number (1-based) to the threads shown after that line. */
  lines: Map<number, DownloadThread[]>;
  /** Diff file index to whole-file threads and end lines on each side. */
  diff: Map<number, DiffThreads>;
  /** Threads placed on writeup blocks the reader hides. */
  hidden: DownloadThread[];
  /** Threads with no place in this file's content. */
  end: DownloadThread[];
};
export type DiffThreads = {
  ranges: DownloadDiffReveal[];
  whole: DownloadThread[];
  old: Map<number, DownloadThread[]>;
  new: Map<number, DownloadThread[]>;
};
export type DownloadFile = { kind: "writeup" } | { kind: "markdown" | "source" | "html"; path: string };

// Same sentences as the thread card in the app.
const hiddenNote = "The writeup no longer shows the text this comment is on.";

const emptyThreads = (): FileThreads => ({
  top: [],
  blocks: new Map(),
  topics: new Map(),
  lines: new Map(),
  diff: new Map(),
  hidden: [],
  end: [],
});
function push<K>(map: Map<K, DownloadThread[]>, key: K, thread: DownloadThread) {
  const list = map.get(key);
  if (list) list.push(thread);
  else map.set(key, [thread]);
}
const range = (start: number, end: number) => (start === end ? `line ${start}` : `lines ${start}–${end}`);

type Spot =
  | { kind: "question"; questionId: string; path: string }
  | { kind: "review" }
  | { kind: "topic"; slug: string }
  | { kind: "writeup-span"; blockId: string }
  | { kind: "doc-span"; path: string; blockId: string }
  | { kind: "html-span"; path: string }
  | { kind: "pdf-page"; path: string; page: number }
  | { kind: "source-lines"; path: string; start: number; end: number }
  | { kind: "lines"; path: string; side: "old" | "new"; start: number; end: number }
  | { kind: "file"; path: string };

function whereLabel(spot: Spot, titles: Map<string, string>, needsYouText?: string | null): string {
  switch (spot.kind) {
    case "question":
      return needsYouText ? `Needs you: ${needsYouText}` : `Question · ${spot.questionId}`;
    case "review":
      return "Whole review";
    case "topic":
      return `Topic · ${titles.get(spot.slug) ?? spot.slug}`;
    case "writeup-span":
      return "Writeup";
    case "doc-span":
    case "html-span":
    case "file":
      return spot.path;
    case "pdf-page":
      return `${spot.path}, page ${spot.page}`;
    case "source-lines":
      return `${spot.path} · ${range(spot.start, spot.end)} (source)`;
    case "lines":
      return `${spot.path} · ${range(spot.start, spot.end)}${spot.side === "old" ? " (old)" : ""}`;
  }
}

const order = new WeakMap<DownloadThread, number>();
/** The position of a thread in the router's input, to keep input order when a page moves threads. */
export const threadOrder = (thread: DownloadThread) => order.get(thread) ?? 0;

/** Decides, per file of one download, where each sent thread is shown. Unsent comments are dropped. */
export function routeDownloadThreads(input: {
  threads: DownloadThreadInput[];
  seq: number;
  topics: TopicMeta[];
  base: DownloadFile;
  docs: DownloadFile[];
  diff?: DownloadDiffFile[];
  importedAt?: number | null;
}): { base: FileThreads; docs: FileThreads[]; comments?: FileThreads } {
  const base = emptyThreads();
  const docs = input.docs.map(emptyThreads);
  const comments = input.base.kind === "html" ? emptyThreads() : undefined;
  if (input.importedAt != null)
    for (const file of [base, ...docs, ...(comments ? [comments] : [])]) file.copiedAt = input.importedAt;
  const home = comments ?? base;
  const files: { file: DownloadFile; threads: FileThreads }[] = [
    { file: input.base, threads: base },
    ...input.docs.map((file, index) => ({ file, threads: docs[index] ?? emptyThreads() })),
  ];
  const titles = new Map(input.topics.map((topic) => [topic.slug, topic.title]));
  const find = (kind: "markdown" | "source", path: string) =>
    files.find(({ file }) => file.kind === kind && file.path === path)?.threads;

  let count = 0;
  for (const item of input.threads) {
    const comments = item.comments.filter((comment) => !(comment.author === "user" && !comment.sent));
    if (!comments.length) continue;
    const { target, placement } = item;
    const hiddenTarget = target.kind === "writeup-span" && hidesWriteupBlock(target.blockId);
    const hiddenPlace =
      placement.status === "placed" &&
      placement.location.kind === "writeup-span" &&
      hidesWriteupBlock(placement.location.blockId);
    const thread: DownloadThread = { where: "", state: item.state, comments };
    order.set(thread, count++);
    if (
      !hiddenTarget &&
      !hiddenPlace &&
      (target.kind === "writeup-span" || target.kind === "doc-span" || target.kind === "html-span")
    )
      thread.quote = target.quote;
    else if (target.kind === "lines" || target.kind === "source-lines") thread.lines = target.lines;

    if (placement.status === "unplaced") {
      thread.where = whereLabel(target, titles, item.needsYouText);
      const reason = hiddenTarget
        ? hiddenNote
        : item.addressedIn
          ? `Addressed in revision ${item.addressedIn}.`
          : unplacedReason(target.kind, placement.reason);
      thread.note = item.createdOn === input.seq ? reason : `${reason} Made on revision ${item.createdOn}.`;
      home.end.push(thread);
      continue;
    }
    const location = placement.location;
    thread.where = whereLabel(location, titles, item.needsYouText);
    const writeupBase = input.base.kind === "writeup";
    switch (location.kind) {
      case "review":
        home.top.push(thread);
        break;
      case "topic":
        if (writeupBase) push(base.topics, location.slug, thread);
        else home.end.push(thread);
        break;
      case "writeup-span":
        if (hiddenPlace) {
          thread.note = hiddenNote;
          (writeupBase ? base.hidden : home.end).push(thread);
        } else if (writeupBase) push(base.blocks, location.blockId, thread);
        else home.end.push(thread);
        break;
      case "doc-span": {
        const target = find("markdown", location.path);
        if (target) push(target.blocks, location.blockId, thread);
        else home.end.push(thread);
        break;
      }
      case "html-span":
      case "pdf-page":
        home.end.push(thread);
        break;
      case "source-lines": {
        const target = find("source", location.path);
        if (target) push(target.lines, location.end, thread);
        else home.end.push(thread);
        break;
      }
      case "lines":
      case "file": {
        const matches = writeupBase
          ? (input.diff ?? []).flatMap((file, index) => {
              const matches =
                location.kind === "file"
                  ? location.path === file.path
                  : location.side === "old"
                    ? file.hasOld && file.status !== "added" && location.path === (file.oldPath ?? file.path)
                    : file.hasNew && location.path === file.path;
              return matches ? [index] : [];
            })
          : [];
        const index = matches.length === 1 ? matches[0] : undefined;
        if (index === undefined) {
          home.end.push(thread);
          break;
        }
        let target = base.diff.get(index);
        if (!target) {
          target = { ranges: [], whole: [], old: new Map(), new: new Map() };
          base.diff.set(index, target);
        }
        if (location.kind === "file") target.whole.push(thread);
        else {
          target.ranges.push({ side: location.side, start: location.start, end: location.end });
          push(target[location.side], location.end, thread);
        }
        break;
      }
      default:
        home.end.push(thread);
    }
  }
  return { base, docs, ...(comments ? { comments } : {}) };
}
