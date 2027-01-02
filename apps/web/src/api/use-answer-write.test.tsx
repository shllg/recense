import { NEEDS_YOU_PATH, type NeedsYouKind, type RevisionView } from "@recense/contract";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { clearDraft, draftKey, isReviewDraftSaving, loadDraft, saveDraft } from "../lib/drafts.ts";
import { AnswerControls, answerRequest, useAnswerProblem, useAnswerWrite, useTakePicks } from "./use-answer-write.ts";

const threadId = "11111111-1111-4111-8111-111111111111";
const target = { kind: "question", path: "ask.json", questionId: "seed" } as const;
const comment = {
  id: "22222222-2222-4222-8222-222222222222",
  author: "user" as const,
  sent: false,
  sentOn: null,
  body: "Wait",
  answer: { choices: [{ id: "no", label: "No" }] },
};
const answer = { body: "Now", choices: ["yes"] };
const body = { revision: 3, body: "Now", answer: { choices: ["yes"] } };
const rowTarget = { ...target, path: NEEDS_YOU_PATH };

function rowView(kind: NeedsYouKind): RevisionView {
  return {
    seq: 3,
    head: null,
    base: null,
    main: "writeup",
    writeupEmpty: false,
    writeup: {
      sections: [],
      needsYou: [{ kind, blockIds: [], question: { id: rowTarget.questionId, open: true } }],
    },
    threads: [],
    viewedTopics: [],
    topics: [],
    files: [],
    docs: [],
    changedBlocks: [],
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a structured answer creates a thread, replies, edits or withdraws its own comment", () => {
  expect(answerRequest("review", 3, { target }, answer)).toMatchObject({
    path: "/api/v1/reviews/review/threads",
    body: { ...body, target },
  });
  expect(answerRequest("review", 3, { target, threadId }, answer)).toMatchObject({
    path: `/api/v1/threads/${threadId}/comments`,
    body,
  });
  const edit = { target, threadId, comment };
  const path = `/api/v1/comments/${comment.id}`;
  expect(answerRequest("review", 3, edit, answer)).toMatchObject({ path, method: "PATCH", body });
  expect(answerRequest("review", 3, edit, "delete")).toMatchObject({ path, method: "DELETE" });
});

test("an edit never moves to a replacement answer or overwrites observed changes", async () => {
  const client = new QueryClient();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useAnswerWrite("review", 3), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  for (const change of [{ id: "other" }, { body: "Later" }, { answer: { choices: [] } }, { sent: true }]) {
    client.setQueryData(["revision", "review", 3], {
      threads: [{ id: threadId, target, comments: [{ ...comment, ...change }] }],
    });
    await act(async () => {
      const edit = { target, threadId, comment };
      expect(await result.current.write(edit, answer)).toMatchObject({ conflict: true });
      expect(await result.current.write({ ...edit, source: "comments" }, "delete")).toMatchObject({ conflict: true });
    });
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(isReviewDraftSaving("review")).toBe(false);
  client.clear();
});

test.each([
  ["decide", ["yes"], ""],
  ["accept", ["no"], "Wait for spring."],
  ["confirm-drift", [], "Check the soil."],
  ["answer", [], "In May."],
] as const)("%s saves on the reserved path and refreshes the inbox count", async (kind, choices, note) => {
  const client = new QueryClient();
  const view = rowView(kind);
  client.setQueryData(["revision", "review", 3], view);
  const fetch = vi.fn().mockResolvedValue(Response.json({ threadId, commentId: comment.id }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: ["inbox"],
        staleTime: Infinity,
        initialData: { needsYouCount: 1 },
        queryFn: async () => ({ needsYouCount: 0 }),
      });
      return useAnswerWrite("review", 3);
    },
    {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
  await act(async () => {
    const saved = await result.current.write({ target: rowTarget }, { body: note, choices: [...choices] });
    expect(saved.error).toBeUndefined();
  });
  expect(fetch).toHaveBeenCalledWith("/api/v1/reviews/review/threads", expect.objectContaining({ method: "POST" }));
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({
    revision: 3,
    target: rowTarget,
    body: note,
    answer: { choices },
  });
  expect(client.getQueryData(["inbox"])).toEqual({ needsYouCount: 0 });
  client.clear();
});

test("a row rejects unavailable choices, empty answers and a file target with its id", async () => {
  const client = new QueryClient();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useAnswerWrite("review", 3), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await act(async () => {
    const key = ["revision", "review", 3];
    client.setQueryData(key, rowView("answer"));
    expect((await result.current.write({ target: rowTarget }, answer)).error).toBeTruthy();
    expect((await result.current.write({ target: rowTarget }, { choices: [], body: " " })).error).toBeTruthy();
    client.setQueryData(key, rowView("decide"));
    for (const choices of [["yes", "no"], ["maybe"]]) {
      expect((await result.current.write({ target: rowTarget }, { choices, body: "" })).error).toBeTruthy();
    }
    expect((await result.current.write({ target }, answer)).error).toBeTruthy();
    const decision = rowView("decide");
    const row = decision.writeup.needsYou?.[0];
    if (!row) throw new Error("Missing row");
    row.options = [
      { id: "two", label: "Two" },
      { id: "four", label: "Four" },
    ];
    client.setQueryData(key, decision);
    for (const choices of [["yes"], ["two", "four"]]) {
      expect((await result.current.write({ target: rowTarget }, { choices, body: "" })).error).toBeTruthy();
    }
  });
  expect(fetch).not.toHaveBeenCalled();
  client.clear();
});

test("saving a row note cannot send a saved id under a different label", async () => {
  const client = new QueryClient();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = rowView("decide");
  const row = view.writeup.needsYou?.[0];
  if (!row) throw new Error("Missing row");
  row.options = [
    { id: "tray", label: "Small tray" },
    { id: "box", label: "Box" },
  ];
  const saved = { ...comment, answer: { choices: [{ id: "tray", label: "Large tray" }] } };
  view.threads.push({
    id: threadId,
    target: rowTarget,
    createdOn: 1,
    state: "open",
    placement: { status: "placed", location: rowTarget },
    comments: [saved],
  });
  client.setQueryData(["revision", "review", 3], view);
  const { result } = renderHook(() => useAnswerWrite("review", 3), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  const edit = { target: rowTarget, threadId, comment: saved };
  const note = { choices: ["tray"], body: "Check." };
  await act(async () => {
    const resultOfWrite = await result.current.write(edit, note, {
      key: draftKey("review", rowTarget),
      text: note.body,
    });
    expect(resultOfWrite.error).toBe("This revision cannot save this answer.");
  });
  expect(fetch).not.toHaveBeenCalled();
  client.clear();
});

test("the newest revision offers a row answer only when the row still accepts its choices", () => {
  const client = new QueryClient();
  const view = { ...rowView("answer"), seq: 2 };
  const key = ["revision", "review", 3];
  client.setQueryData(key, rowView("decide"));
  const { result, rerender } = renderHook((choices: string[]) => useAnswerProblem("review", rowTarget, choices), {
    initialProps: ["yes"],
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <AnswerControls value={{ view, ready: 3 }}>{children}</AnswerControls>
      </QueryClientProvider>
    ),
  });
  expect(result.current).toBe("Open revision 3 to change this answer.");
  rerender([]);
  expect(result.current).toBeUndefined();
  client.setQueryData(key, {
    ...view,
    seq: 3,
    writeup: { sections: [] },
    questionSet: {
      path: target.path,
      version: 1,
      questions: [{ id: "seed", type: "yes-no", prompt: "Plant?", open: true }],
    },
  });
  rerender(["yes"]);
  expect(result.current).toBe("This question is no longer asked in the newest revision.");
  client.clear();
});

test("taking file picks leaves an unfinished Needs you note alone", async () => {
  const client = new QueryClient();
  client.setQueryData(["revision", "review", 3], rowView("decide"));
  const key = draftKey("review", rowTarget);
  saveDraft(key, "Plant the rest");
  const fetch = vi.fn().mockResolvedValue(Response.json({ taken: 1 }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useTakePicks("review", 3), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await act(async () => result.current.take({ name: "Greenhouse", label: "Tray" }, [comment.id]));
  expect(fetch).toHaveBeenCalledOnce();
  expect(loadDraft(key)).toBe("Plant the rest");
  clearDraft(key);
  client.clear();
});
