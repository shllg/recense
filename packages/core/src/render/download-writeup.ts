import {
  type CheckedKind,
  type NeedsYouKind,
  type RenderedWriteup,
  shownWriteupSection,
  type TopicMeta,
} from "@recense/contract";
import { isLockfile } from "../lockfiles.ts";
import { rankedTopics, TOPIC_INDEX, usesOpeningCard, writeupOrder } from "../writeup-order.ts";
import type { HtmlElement as Element } from "./blocks.ts";
import { checkedProofs } from "./checked.ts";
import { utf8Length } from "./download-css.ts";
import {
  DOWNLOAD_DIFF_BYTES,
  DOWNLOAD_DIFF_LINES,
  type DownloadDiffFile,
  type DownloadDiffHunk,
  type DownloadDiffReveal,
  downloadDiffGroups,
} from "./download-diff.ts";
import {
  type AssetState,
  blocksContent,
  type ElementContent,
  element,
  frame,
  type PageInput,
  resolverState,
  serialize,
  type ThreadContext,
  text,
  threadCards,
  withThreads,
} from "./download-page.ts";
import { type DownloadThread, threadOrder } from "./download-threads.ts";

type DownloadDiff = {
  files: DownloadDiffFile[];
  hunks: (
    index: number,
    maxLines: number,
    reveal: DownloadDiffReveal[],
  ) => Promise<DownloadDiffHunk[] | "missing" | "too-large" | "failed" | "too-long">;
  bytes?: number;
};
const diffStatus = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
  "mode-changed": "Mode changed",
};
function hunkCounts(hunk: DownloadDiffHunk) {
  let old = 0;
  let next = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of hunk.lines) {
    if (line.startsWith(" ") || line.startsWith("-")) old++;
    if (line.startsWith(" ") || line.startsWith("+")) next++;
    if (line.startsWith("+")) additions++;
    if (line.startsWith("-")) deletions++;
  }
  return { old, next, additions, deletions };
}
async function diffContent(
  diff: DownloadDiff,
  topics: TopicMeta[],
  state: AssetState,
  ctx?: ThreadContext,
): Promise<Element> {
  const content: ElementContent[] = [element("h2", [text("Code diff")])];
  let lineCount = 0;
  let bytesLeft = diff.bytes ?? DOWNLOAD_DIFF_BYTES;
  const leftOut = () => {
    state.tooLarge = true;
    return "Left out because it passed a size or processing limit.";
  };
  for (const group of downloadDiffGroups(topics, diff.files)) {
    content.push(element("h3", [text(group.title)]));
    for (const index of group.files) {
      await state.pause?.();
      const file = diff.files[index];
      if (!file) continue;
      const threads = ctx?.threads.diff.get(index);
      let message: string | undefined;
      let hunks: DownloadDiffHunk[] = [];
      let shown = false;
      if (file.flag && !file.hasOld && !file.hasNew) {
        message =
          file.flag === "binary" ? "Binary file. Its changes are not shown." : "This file is too large to show.";
      } else if (isLockfile(file.path)) message = "Lock file. Its changes are left out.";
      else if (lineCount >= DOWNLOAD_DIFF_LINES || bytesLeft <= 0) message = leftOut();
      else {
        const result = await diff.hunks(index, DOWNLOAD_DIFF_LINES - lineCount, threads?.ranges ?? []);
        if (result === "missing") message = "This file could not be shown.";
        else if (result === "too-large" || result === "failed") message = leftOut();
        else if (result === "too-long") {
          lineCount = DOWNLOAD_DIFF_LINES;
          message = leftOut();
        } else {
          const count = result.reduce((total, hunk) => total + hunk.lines.length, 0);
          if (count > DOWNLOAD_DIFF_LINES - lineCount) {
            lineCount = DOWNLOAD_DIFF_LINES;
            message = leftOut();
          } else {
            lineCount += count;
            hunks = result;
            shown = true;
            if (!hunks.length) message = "No changes to the text.";
          }
        }
      }
      const counts = hunks.map(hunkCounts);
      // Stage the same pre splits without spending comment bytes or marking cards emitted.
      const body: { pre: Element; threads?: DownloadThread[] }[] = [];
      const placed = new Set(threads?.whole);
      let widest = 1;
      for (const [index, hunk] of hunks.entries()) {
        const count = counts[index];
        if (count) widest = Math.max(widest, hunk.oldStart + count.old - 1, hunk.newStart + count.next - 1);
      }
      const width = String(widest).length;
      const number = (value: number | undefined) => (value === undefined ? "" : String(value)).padStart(width);
      const pre = (lines: ElementContent[]) => element("pre", [element("code", lines)], { className: ["em-diff"] });
      for (const [index, hunk] of hunks.entries()) {
        const count = counts[index];
        if (!count) continue;
        let lines: ElementContent[] = [
          element("span", [text(`@@ -${hunk.oldStart},${count.old} +${hunk.newStart},${count.next} @@`)], {
            className: ["em-diff-hunk"],
          }),
        ];
        let old = hunk.oldStart;
        let next = hunk.newStart;
        for (const raw of hunk.lines) {
          const pending = state.element();
          if (pending) await pending;
          if (lines.length) lines.push(text("\n"));
          const line = raw
            .replace(/\r$/, "")
            .replace(
              /[\r\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
              (character) => `[U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`,
            );
          const oldLine = line.startsWith("-") || line.startsWith(" ") ? old++ : undefined;
          const newLine = line.startsWith("+") || line.startsWith(" ") ? next++ : undefined;
          const marker = line.startsWith("\\");
          const kind = marker ? "marker" : line.startsWith("+") ? "add" : line.startsWith("-") ? "delete" : "context";
          lines.push(
            element(
              "span",
              [
                ...(marker
                  ? []
                  : [
                      element("span", [text(`${number(oldLine)} ${number(newLine)} `)], {
                        className: ["em-diff-numbers"],
                      }),
                    ]),
                text(line),
              ],
              { className: ["em-diff-line", `em-diff-${kind}`] },
            ),
          );
          const atLine = [
            ...(oldLine === undefined ? [] : (threads?.old.get(oldLine) ?? [])),
            ...(newLine === undefined ? [] : (threads?.new.get(newLine) ?? [])),
          ]
            .sort((a, b) => threadOrder(a) - threadOrder(b))
            .filter((thread) => {
              if (ctx?.emitted.has(thread) || placed.has(thread)) return false;
              placed.add(thread);
              return true;
            });
          if (atLine.length) {
            body.push({ pre: pre(lines), threads: atLine });
            lines = [];
          }
        }
        if (lines.length) body.push({ pre: pre(lines) });
      }
      if (body.length) {
        const bytes = utf8Length(serialize({ type: "root", children: body.map((part) => part.pre) }).slice(1));
        if (bytes > bytesLeft) {
          bytesLeft = 0;
          shown = false;
          message = leftOut();
          body.length = 0;
        } else bytesLeft -= bytes;
      }
      const additions = shown ? counts.reduce((total, count) => total + count.additions, 0) : file.additions;
      const deletions = shown ? counts.reduce((total, count) => total + count.deletions, 0) : file.deletions;
      const path = file.oldPath !== null && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path;
      const header: string[] = file.status ? [diffStatus[file.status]] : [];
      if (additions !== null && deletions !== null) header.push(`+${additions} −${deletions}`);
      content.push(
        element("p", [element("bdi", [text(path)]), text(header.length ? ` · ${header.join(" · ")}` : "")], {
          className: ["em-diff-file"],
        }),
      );
      if (ctx) content.push(...(await threadCards(threads?.whole, ctx)));
      if (file.flag && (file.hasOld || file.hasNew)) {
        const hidden = file.hasOld ? "After" : "Before";
        const reason = file.flag === "binary" ? "binary file" : "larger than 1 MiB";
        content.push(element("p", [text(`${hidden} not shown: ${reason}.`)]));
      }
      if (message) content.push(element("p", [text(message)]));
      for (const part of body) {
        content.push(part.pre);
        if (ctx) content.push(...(await threadCards(part.threads, ctx)));
      }
      if (ctx && threads) {
        const remaining = [...threads.old.values(), ...threads.new.values()]
          .flat()
          .sort((a, b) => threadOrder(a) - threadOrder(b));
        content.push(...(await threadCards(remaining, ctx, true)));
      }
    }
  }
  return element("section", content);
}
export async function buildWriteupDownload(
  input: PageInput & {
    removedMedia?: ReadonlyMap<string, string>;
    writeup: RenderedWriteup;
    topics: TopicMeta[];
    diff?: DownloadDiff;
  },
): Promise<string> {
  const state = resolverState(input.resolveMedia, input.inlineBudget, input.pause, input.work, input.removedMedia);
  const ranked = rankedTopics(input.topics);
  const openingCard = usesOpeningCard(input.writeup);
  const bySlug = new Map(ranked.map((entry) => [entry.topic.slug, entry]));
  const groups: { key: string; rank?: number; node: Element }[] = [];
  const written = new Map<string, Element>();
  const checkedLabels: Record<CheckedKind, string> = { ran: "Ran", read: "Read", reasoned: "Reasoned" };
  const needsYouLabels: Record<NeedsYouKind, string> = {
    decide: "Decide",
    accept: "Accept",
    "confirm-drift": "Confirm drift",
    answer: "Answer",
  };
  const content = await withThreads(input.threads, state, async (ctx) => {
    for (const section of input.writeup.sections) {
      // Older revisions stored a verdict section; recense shows it nowhere.
      if (!shownWriteupSection(section.key, input.details.seq)) continue;
      if (section.key === "checked" && input.writeup.checked !== undefined) {
        const proofs = checkedProofs(input.writeup.checked, section.blocks);
        if (proofs) {
          const items: Element[] = [];
          for (const { kind, blocks } of proofs) {
            const label = element("strong", [text(checkedLabels[kind])], { className: ["em-proof-kind"] });
            items.push(element("li", [label, ...(await blocksContent(blocks, state, ctx))], { dataProofKind: kind }));
          }
          groups.push({
            key: section.key,
            node: element("section", [
              element("h2", [text("Checked")]),
              element("ul", items, { className: ["em-proofs"] }),
            ]),
          });
          continue;
        }
      }
      if (section.key === "needsYou" && input.writeup.needsYou !== undefined) {
        const blocks = new Map(section.blocks.map((block) => [block.id, block]));
        const content: ElementContent[] = [element("h2", [text("Needs you")])];
        for (const item of input.writeup.needsYou) {
          content.push(element("strong", [text(needsYouLabels[item.kind])]));
          content.push(
            ...(await blocksContent(
              item.blockIds.flatMap((id) => {
                const block = blocks.get(id);
                return block ? [block] : [];
              }),
              state,
              ctx,
            )),
          );
          if (item.options) {
            const options = item.options.map(({ label, recommended }) =>
              element("li", [element("bdi", [text(label)]), ...(recommended ? [text(" (recommended)")] : [])]),
            );
            content.push(element("ul", options));
          }
        }
        groups.push({ key: section.key, node: element("section", content) });
        continue;
      }
      const entry = section.topic ? bySlug.get(section.topic) : undefined;
      const content = await blocksContent(section.blocks, state, ctx);
      if (!entry) {
        groups.push({
          key: section.key,
          node: element("section", [
            element("h2", [text(section.key === "decisions" ? "Decisions & drift" : section.label)]),
            ...content,
          ]),
        });
        continue;
      }
      const { topic, rank } = entry;
      let group = written.get(topic.slug);
      if (!group) {
        group = element("section", [element("h2", [text(topic.title)]), element("p", [text(topic.summary)])], {
          id: `topic-${topic.slug}`,
        });
        if (topic.blastRadius)
          group.children.push(
            element(
              "p",
              [
                text("Blast radius: "),
                element("strong", [text(topic.blastRadius.scope)]),
                text(` — ${topic.blastRadius.note}`),
              ],
              { className: ["em-topic-blast"] },
            ),
          );
        if (ctx) group.children.push(...(await threadCards(ctx.threads.topics.get(topic.slug), ctx)));
        written.set(topic.slug, group);
        groups.push({ key: section.key, rank, node: group });
      }
      const suffix = section.key.slice(section.key.lastIndexOf("-") + 1);
      group.children.push(
        element("h3", [text(suffix === "why" ? "Why" : suffix === "example" ? "Example" : "Details")]),
        ...content,
      );
    }
    if (ranked.length) {
      groups.push({
        key: TOPIC_INDEX,
        node: element("section", [
          element("h2", [text("Topics")]),
          element(
            "ol",
            ranked.map(({ topic, rank }) =>
              element(
                "li",
                [
                  written.has(topic.slug)
                    ? element("a", [text(topic.title)], { href: `#topic-${topic.slug}` })
                    : element("span", [text(topic.title)]),
                  element("p", [text(topic.summary)]),
                ],
                { value: String(rank) },
              ),
            ),
          ),
        ]),
      });
    }
    groups.sort(writeupOrder(input.writeup, openingCard));
    const result = groups.map((group) => group.node);
    if (input.diff) result.push(await diffContent(input.diff, input.topics, state, ctx));
    return result;
  });
  return frame(input, content, state.tooLarge, input.threads !== undefined, input.diff !== undefined);
}
