import { NEEDS_YOU_OPTIONS, type NeedsYouKind, RenderedWriteup, type ThreadView } from "@recense/contract";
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
export async function needsYouFixture(kinds: NeedsYouKind[]) {
  const writeup = RenderedWriteup.parse(
    await renderWriteup(
      {
        overview: "",
        tldr: "Reroute the morning service.",
        decisions: "",
        topics: {},
        needsYou: kinds.map((kind) => ({ kind, text: prompts[kind] })),
      },
      [],
    ),
  );
  const { set, threads, writes, write } = askFixture();
  set.questions = kinds.map((kind) => ({
    id: kind,
    prompt: prompts[kind],
    open: true,
    ...(kind === "answer" ? { type: "text" } : { type: "one", options: [...NEEDS_YOU_OPTIONS] }),
  }));
  function add(kind: NeedsYouKind, sent = false, body = "") {
    const target = needsYouTarget(kind);
    const thread: ThreadView = {
      id: crypto.randomUUID(),
      target,
      createdOn: 1,
      state: sent ? "sent" : "open",
      needsYou: { kind, text: prompts[kind] },
      placement: kinds.includes(kind)
        ? { status: "placed", location: target }
        : { status: "unplaced", reason: "block-gone" },
      comments: [
        {
          id: crypto.randomUUID(),
          author: "user",
          body,
          sent,
          sentOn: sent ? 1 : null,
          answer: { choices: kind === "answer" ? [] : [NEEDS_YOU_OPTIONS[0]] },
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
