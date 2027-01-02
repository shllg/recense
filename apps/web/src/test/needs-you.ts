import {
  type NeedsYouKind,
  needsYouOptions,
  type QuestionOption,
  RenderedWriteup,
  type ThreadView,
} from "@recense/contract";
import { renderWriteup } from "../../../../packages/core/src/render/writeup.ts";
import { needsYouTarget } from "../lib/needs-you.ts";
import { askFixture } from "./ask.ts";

const prompts = {
  decide: "Keep both platforms open?",
  accept: "Accept the longer journey.",
  "confirm-drift": "Keep the new departure time?",
  answer: "Where should the bus stop?",
};

/** Reuse the Ask mock's comment writes. Only the writeup exposes the row questions. */
export async function needsYouFixture(items: (NeedsYouKind | { kind: "decide"; options: QuestionOption[] })[]) {
  const rows = items.map((item) => (typeof item === "string" ? { kind: item, options: undefined } : item));
  const writeup = RenderedWriteup.parse(
    await renderWriteup(
      {
        overview: "",
        tldr: "Reroute the morning service.",
        decisions: "",
        topics: {},
        needsYou: rows.map((row) => ({ ...row, text: prompts[row.kind] })),
      },
      [],
    ),
  );
  const { set, threads, writes, write } = askFixture();
  set.questions = rows.map((row) => ({
    id: row.kind,
    prompt: prompts[row.kind],
    open: true,
    ...(row.kind === "answer" ? { type: "text" } : { type: "one", options: [...needsYouOptions(row)] }),
  }));
  function add(kind: NeedsYouKind, sent = false, body = "") {
    const target = needsYouTarget(kind);
    const row = rows.find((item) => item.kind === kind);
    const choice = needsYouOptions(row ?? { kind })[0];
    const thread: ThreadView = {
      id: crypto.randomUUID(),
      target,
      createdOn: 1,
      state: sent ? "sent" : "open",
      needsYou: { kind, text: prompts[kind] },
      placement: row ? { status: "placed", location: target } : { status: "unplaced", reason: "block-gone" },
      comments: [
        {
          id: crypto.randomUUID(),
          author: "user",
          body,
          sent,
          sentOn: sent ? 1 : null,
          answer: { choices: choice ? [{ id: choice.id, label: choice.label }] : [] },
        },
      ],
    };
    threads.push(thread);
    return thread;
  }
  function view() {
    for (const row of writeup.needsYou ?? []) {
      const thread = threads.find((t) => t.target.kind === "question" && t.target.questionId === row.kind);
      if (thread) thread.needsYou = { kind: row.kind, text: prompts[row.kind] };
      row.question = { id: row.kind, open: !thread };
    }
    return { writeup, threads };
  }
  return { view, add, write, writes, threads };
}
