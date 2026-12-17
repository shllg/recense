import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { pendingDraftList, requestDraftList, takeDraftListRequest } from "../../lib/draft-list-request.ts";
import { clearDraft, draftKey, saveDraft } from "../../lib/drafts.ts";
import { DraftList } from "./DraftList.tsx";

const reviewId = "11111111-1111-4111-8111-111111111111";
const key = draftKey(reviewId, { kind: "review" });

afterEach(() => {
  cleanup();
  clearDraft(key);
  takeDraftListRequest(reviewId);
  vi.restoreAllMocks();
});

function list(ancestor?: "hidden" | "inert") {
  return (
    <div hidden={ancestor === "hidden"} inert={ancestor === "inert"}>
      <DraftList reviewId={reviewId} onResume={() => {}} />
    </div>
  );
}

test("Show focuses Unsaved comments for the requested review", () => {
  saveDraft(key, "Kept comment");
  render(list());
  act(() => requestDraftList(reviewId));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Unsaved comments/ }));
  expect(pendingDraftList(reviewId)).toBe(false);
});

test.each(["hidden", "inert"] as const)("Show waits until the list leaves a %s ancestor", (ancestor) => {
  saveDraft(key, "Kept comment");
  const { rerender } = render(list(ancestor));
  act(() => requestDraftList(reviewId));
  expect(document.activeElement).toBe(document.body);
  expect(pendingDraftList(reviewId)).toBe(true);
  rerender(list());
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Unsaved comments/ }));
  expect(pendingDraftList(reviewId)).toBe(false);
});

test("an empty list drops the request before another draft appears", () => {
  render(list());
  act(() => requestDraftList(reviewId));
  expect(pendingDraftList(reviewId)).toBe(false);
  act(() => saveDraft(key, "Later draft"));
  expect(document.activeElement).not.toBe(screen.getByRole("heading", { name: /Unsaved comments/ }));
});

test("a request that expires before the list appears cannot move focus", () => {
  saveDraft(key, "Kept comment");
  const now = vi.spyOn(performance, "now").mockReturnValue(100);
  const { rerender } = render(list("hidden"));
  act(() => requestDraftList(reviewId));
  expect(pendingDraftList(reviewId)).toBe(true);
  now.mockReturnValue(2101);
  rerender(list());
  expect(document.activeElement).not.toBe(screen.getByRole("heading", { name: /Unsaved comments/ }));
  expect(pendingDraftList(reviewId)).toBe(false);
  expect(takeDraftListRequest(reviewId)).toBe(false);
});
