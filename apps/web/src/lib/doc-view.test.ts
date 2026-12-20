import type { ThreadView } from "@recense/contract";
import { expect, test } from "vitest";
import { type PdfResource, threadOnDoc } from "./doc-view.ts";

test("PDF threads use the placed path, falling back to the original path only when unplaced", () => {
  const target = { kind: "pdf-page", path: "spec.pdf", page: 3 } as const;
  const doc: PdfResource = {
    kind: "pdf",
    path: target.path,
    title: null,
    pages: 3,
    bytes: 100,
    url: "/api/v1/media/synthetic",
  };
  const thread: ThreadView = {
    id: "page",
    createdOn: 1,
    state: "open",
    comments: [],
    target,
    placement: { status: "placed", location: target },
  };
  expect(threadOnDoc(thread, doc)).toBe(true);
  expect(threadOnDoc(thread, { ...doc, path: "other.pdf" })).toBe(false);
  expect(threadOnDoc(thread, { kind: "markdown", path: doc.path, blocks: [] })).toBe(false);
  expect(threadOnDoc({ ...thread, placement: { status: "unplaced", reason: "block-gone" } }, doc)).toBe(true);
  expect(
    threadOnDoc({ ...thread, placement: { status: "placed", location: { ...target, path: "other.pdf" } } }, doc),
  ).toBe(false);
});
