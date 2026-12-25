import { DEFAULT_MODE } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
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
