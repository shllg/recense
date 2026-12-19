import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { isReviewDraftSaving } from "../lib/drafts.ts";
import { answerRequest, useAnswerWrite } from "./use-answer-write.ts";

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
