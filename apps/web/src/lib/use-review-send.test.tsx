import { DEFAULT_MODE, NEEDS_YOU_OPTIONS, NEEDS_YOU_PATH, type RevisionView, type ThreadView } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AnswerControls } from "../api/use-answer-write.ts";
import { askFixture } from "../test/ask.ts";
import { instructionKey, loadDraft, saveDraft } from "./drafts.ts";
import { getHandoffNotice } from "./handoff-notices.ts";
import { useReviewSend } from "./use-review-send.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each(["bar", "summary"] as const)("shared Send handles refusal and acceptance from the %s", async (surface) => {
  const client = new QueryClient();
  const reviewId = "synthetic-send";
  const revision = 2;
  const instruction = "Check once more";
  saveDraft(instructionKey(reviewId), instruction);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { code: "stale_revision", message: "Out of date" } }, { status: 409 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(
    () => useReviewSend({ reviewId, revision, newestRevision: revision, unsentCount: 2, surface }),
    {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
  const settled = vi.fn();
  await act(async () => result.current.submit("go", settled));
  expect(settled).toHaveBeenLastCalledWith(false);
  expect(getHandoffNotice(reviewId)).toBeUndefined();
  expect(loadDraft(instructionKey(reviewId))).toBe(instruction);
  await act(async () => result.current.submit("go", settled));
  expect(settled).toHaveBeenLastCalledWith(true);
  expect(getHandoffNotice(reviewId)).toMatchObject({ baseline: { waited: false }, stages: [] });
  expect(loadDraft(instructionKey(reviewId))).toBe(surface === "summary" ? instruction : "");
  for (const [, init] of fetch.mock.calls) {
    expect(JSON.parse(init.body)).toEqual({
      revision,
      kind: "go",
      ...(surface === "bar" && { mode: DEFAULT_MODE, instruction }),
    });
  }
  client.clear();
});

const accept = {
  id: "accept",
  author: "user" as const,
  sent: false,
  sentOn: null,
  body: "",
  answer: { choices: [NEEDS_YOU_OPTIONS[0]] },
};
const row: ThreadView = {
  id: "beds",
  createdOn: 1,
  state: "open",
  target: { kind: "question", path: NEEDS_YOU_PATH, questionId: "beds" },
  needsYou: { kind: "decide", text: "Plant in pairs." },
  placement: { status: "unplaced", reason: "not-placed" },
  comments: [
    { ...accept, id: "sent", sent: true, sentOn: 1 },
    { id: "agent", author: "agent", body: "Ready.", sent: false, sentOn: null },
    accept,
  ],
};
const ordinary: ThreadView = {
  ...row,
  id: "general",
  needsYou: undefined,
  target: { kind: "review" },
  comments: [{ ...accept, id: "comment", answer: undefined, body: "Check the forecast." }],
};

function sendWithRows(threads: ThreadView[], unsentCount: number) {
  const client = new QueryClient();
  const reviewId = "row-send";
  const second = threads.find((thread) => thread.id === "when")?.needsYou;
  const view: RevisionView = {
    seq: 2,
    head: null,
    base: null,
    main: "writeup",
    writeupEmpty: false,
    writeup: {
      sections: [],
      needsYou: [
        { kind: "decide", blockIds: [], question: { id: "beds", open: false } },
        { kind: second?.kind ?? "answer", blockIds: [], question: { id: "when", open: !second } },
      ],
    },
    threads,
    viewedTopics: [],
    topics: [],
    files: [],
    docs: [],
    changedBlocks: [],
  };
  const item = { id: reviewId, state: "open", unsentCount };
  client.setQueryData(["review", reviewId], { ...item, revisions: [{ seq: 2, approval: null }] });
  client.setQueryData(["inbox"], { items: [item] });
  client.setQueryData(["revision", reviewId, 2], view);
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useReviewSend({ reviewId, revision: 2, newestRevision: 2, unsentCount }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <AnswerControls value={{ view, ready: 2 }}>{children}</AnswerControls>
      </QueryClientProvider>
    ),
  });
  return { client, result, fetch, reviewId };
}

test("approval marks just the accepted drafts sent across cached revisions before a refetch", async () => {
  const { client, result, fetch, reviewId } = sendWithRows([row], 1);
  client.setQueryData(["revision", reviewId, 1], { seq: 1, threads: [row, ordinary] });
  expect(result.current.pendingApprovalReason).toBeUndefined();
  expect(result.current.needsYou).toMatchObject({ open: 1, total: 2, acceptedRows: 1 });
  expect(result.current.sendReason).toBeUndefined();
  await act(async () => result.current.submit("approve"));
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({ revision: 2, kind: "approve" });
  const approved = { unsentCount: 0, state: "approved" };
  expect(client.getQueryData(["review", reviewId])).toMatchObject({
    ...approved,
    revisions: [{ approval: "approved" }],
  });
  expect(client.getQueryData(["inbox"])).toMatchObject({ items: [approved] });
  const sent = { ...row, state: "sent", comments: [...row.comments.slice(0, 2), { ...accept, sent: true, sentOn: 2 }] };
  expect(client.getQueryData(["revision", reviewId, 2])).toMatchObject({ threads: [sent] });
  expect(client.getQueryData(["revision", reviewId, 1])).toMatchObject({ threads: [sent, ordinary] });
  client.clear();
});

test("sending a Needs you answer preserves an earlier file pick with the same question id", async () => {
  const { client, result, reviewId } = sendWithRows([row], 1);
  const { threads, postPick } = askFixture();
  const pick = postPick("start", "Sparrow").pick;
  pick.followed = true;
  pick.stands = true;
  const previous = threads[0];
  if (previous?.target.kind !== "question") throw new Error("Missing file pick");
  previous.target.questionId = "beds";
  const key = ["revision", reviewId, 1];
  client.setQueryData(key, { seq: 1, threads });
  await act(async () => result.current.submit("go"));
  expect(client.getQueryData<RevisionView>(key)?.threads[0]?.comments[0]?.pick?.stands).toBe(true);
  expect(client.getQueryData<RevisionView>(["revision", reviewId, 2])?.threads[0]?.comments.at(-1)?.sent).toBe(true);
  client.clear();
});

test("a refused approval leaves the plain Accept unsent", async () => {
  const { client, result, fetch, reviewId } = sendWithRows([row], 1);
  fetch.mockResolvedValueOnce(
    Response.json({ error: { code: "unsent_comments", message: "Send first." } }, { status: 409 }),
  );
  await act(async () => result.current.submit("approve"));
  expect(fetch).toHaveBeenCalledOnce();
  expect(client.getQueryData(["review", reviewId])).toMatchObject({ state: "open", unsentCount: 1 });
  expect(client.getQueryData(["revision", reviewId, 2])).toMatchObject({ threads: [row] });
  client.clear();
});

test.each([
  ["Decline", "decide", NEEDS_YOU_OPTIONS[1], ""],
  ["Accept with a note", "accept", NEEDS_YOU_OPTIONS[0], "After the frost."],
  ["a note alone", "confirm-drift", undefined, "Check the soil."],
  ["a written answer", "answer", undefined, "In May."],
] as const)(
  "%s blocks approval with the Needs you reason but Send includes every draft",
  async (_, kind, choice, body) => {
    const blocker: ThreadView = {
      ...row,
      id: "when",
      target: { kind: "question", path: NEEDS_YOU_PATH, questionId: "when" },
      needsYou: { kind, text: kind === "answer" ? "When should we plant?" : "Plant in May." },
      comments: [{ ...accept, id: "second", body, answer: { choices: choice ? [choice] : [] } }],
    };
    const { client, result, fetch, reviewId } = sendWithRows([row, blocker], 2);
    expect(result.current.pendingApprovalReason).toBe(
      "Send your answers under Needs you first. The agent has to act on them.",
    );
    await act(async () => result.current.submit("approve"));
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => result.current.submit("go"));
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({ revision: 2, kind: "go" });
    const view = client.getQueryData<RevisionView>(["revision", reviewId, 2]);
    expect(view?.threads.map((thread) => thread.comments.at(-1)?.sentOn)).toEqual([2, 2]);
    client.clear();
  },
);

test("an ordinary comment or an incomplete count keeps the general approval reason", () => {
  for (const threads of [[row, ordinary], [{ ...row, questionChanged: true as const }, ordinary], [row]]) {
    const { client, result } = sendWithRows(threads, 2);
    expect(result.current.pendingApprovalReason).toBe("Send or delete before approving");
    client.clear();
  }
});
