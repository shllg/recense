import { NEEDS_YOU_OPTIONS, NEEDS_YOU_PATH, type ThreadView } from "@recense/contract";
import { expect, test } from "vitest";
import {
  decisionCountText,
  needsYouCounts,
  needsYouHeading,
  needsYouStatus,
  needsYouTarget,
  splitApprovalFeedback,
} from "./needs-you.ts";

const legacy = { kind: "decide" as const, blockIds: ["needsYou-11111111"] };
const row = (id: string, open: boolean) => ({ ...legacy, question: { id, open } });

test("the row and writeup share counted decision wording", () => {
  for (const [list, text] of [
    [[legacy], "1 decision"],
    [[legacy, legacy], "2 decisions"],
  ] as const) {
    expect(decisionCountText(list.length)).toBe(text);
    expect(needsYouStatus(list)).toBe(text);
    expect(needsYouHeading(list)).toBe("Needs you");
  }
});

test("an empty list has a short row label and the writeup's approval prompt", () => {
  expect(decisionCountText(0)).toBe("Nothing needs a decision");
  expect(needsYouStatus([])).toBe("Nothing needs a decision. Approve on the proof.");
  expect(needsYouStatus(undefined)).toBeUndefined();
});

test("the heading and status count answered questions from the displayed rows", () => {
  const first = row("beds", true);
  const second = row("trays", true);
  expect(needsYouHeading(undefined)).toBe("Needs you");
  expect(needsYouStatus([first, second])).toBe("2 decisions");
  expect(needsYouHeading([first, second])).toBe("Needs you · 0 of 2 answered");
  first.question.open = false;
  expect(needsYouCounts([first, second])).toEqual({ total: 2, answered: 1, open: 1 });
  expect(needsYouStatus([first, second])).toBe("1 of 2 answered");
  expect(needsYouHeading([first, second])).toBe("Needs you · 1 of 2 answered");
  second.question.open = false;
  expect(needsYouStatus([first, second])).toBe("All 2 answered");
  expect(needsYouHeading([first, second])).toBe("Needs you · 2 of 2 answered");
});

function accepted(id: string): ThreadView {
  return {
    id,
    createdOn: 1,
    state: "open",
    target: needsYouTarget(id),
    needsYou: { kind: "decide", text: "Plant in pairs." },
    placement: { status: "unplaced", reason: "not-placed" },
    comments: [
      { id, author: "user", body: "", answer: { choices: [NEEDS_YOU_OPTIONS[0]] }, sent: false, sentOn: null },
    ],
  };
}

test("approval takes each plain draft on current rows and counts distinct rows", () => {
  const first = accepted("beds");
  expect(first.target).toEqual({ kind: "question", path: NEEDS_YOU_PATH, questionId: "beds" });
  first.comments.push(...accepted("also-beds").comments);
  const view = {
    seq: 2,
    writeup: { sections: [], needsYou: [row("beds", false), row("trays", false)] },
    threads: [first, accepted("trays")],
  };
  expect(splitApprovalFeedback(view, 2)).toEqual({
    accepts: new Set(["beds", "also-beds", "trays"]),
    acceptedRows: 2,
    rowBlockers: 0,
    otherBlockers: 0,
  });
  expect(splitApprovalFeedback(view, 3)).toMatchObject({ accepts: new Set(), rowBlockers: 3 });
});

test("approval takes both unsent plain Accepts on a row without options and counts the row once", () => {
  const thread = accepted("beds");
  thread.comments.push(...accepted("also-beds").comments);
  const view = { seq: 2, writeup: { sections: [], needsYou: [row("beds", false)] }, threads: [thread] };
  expect(splitApprovalFeedback(view, 2)).toEqual({
    accepts: new Set(["beds", "also-beds"]),
    acceptedRows: 1,
    rowBlockers: 0,
    otherBlockers: 0,
  });
});

test("approval blocks both drafts on an option row but ignores a sent answer", () => {
  const options = [
    { id: "pair", label: "Two", recommended: true as const },
    { id: "single", label: "One" },
  ];
  const thread = accepted("beds");
  thread.comments.push(...accepted("other").comments);
  for (const comment of thread.comments) comment.answer = { choices: [{ id: "pair", label: "Two" }] };
  const view = { seq: 2, writeup: { sections: [], needsYou: [{ ...row("beds", false), options }] }, threads: [thread] };
  expect(splitApprovalFeedback(view, 2)).toMatchObject({ accepts: new Set(), rowBlockers: 2, acceptedRows: 0 });
  const first = thread.comments[0];
  if (first) first.sent = true;
  expect(splitApprovalFeedback(view, 2)).toMatchObject({
    accepts: new Set(["other"]),
    rowBlockers: 0,
    acceptedRows: 1,
  });
});

test("removed rows, changed questions and set-aside choices block approval, as do file answers", () => {
  const dropped = accepted("dropped");
  dropped.comments = dropped.comments.map((comment) => ({
    ...comment,
    answer: { choices: [NEEDS_YOU_OPTIONS[0]], dropped: [NEEDS_YOU_OPTIONS[1]] },
  }));
  const file = accepted("file");
  file.target = { kind: "question", path: "seeds.json", questionId: "file" };
  delete file.needsYou;
  const view = {
    seq: 2,
    writeup: { sections: [], needsYou: [row("changed", false), row("dropped", false)] },
    threads: [accepted("removed"), { ...accepted("changed"), questionChanged: true as const }, dropped, file],
  };
  expect(splitApprovalFeedback(view, 2)).toEqual({
    accepts: new Set(),
    acceptedRows: 0,
    rowBlockers: 3,
    otherBlockers: 1,
  });
});
