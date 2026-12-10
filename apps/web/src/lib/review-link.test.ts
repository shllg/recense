import { decodeReviewLink, MAX_REVIEW_LINK_HREF_LENGTH } from "@recense/contract";
import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createWebRouter, validateReviewSearch } from "../router.tsx";
import { buildReviewLink, copyLink, type ReviewLinkSpot } from "./review-link.ts";

const reviewId = "11111111-1111-4111-8111-111111111111";
const from = 3;
const path = "docs/seed & soil.md";
const blockId = "doc-12345678-87654321";
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

afterEach(() => {
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
});

function stubCopyCommand(run: () => boolean) {
  const execCommand = vi.fn(run);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

function stubClipboard(clipboard?: Pick<Clipboard, "writeText">) {
  vi.stubGlobal("navigator", { clipboard });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

function roundTrip(spot: ReviewLinkSpot, publicOrigin?: string) {
  const router = createWebRouter(createMemoryHistory({ initialEntries: [`/r/${reviewId}?rev=3&thread=old#old`] }));
  const url = new URL(buildReviewLink(router, reviewId, from, spot, publicOrigin));
  expect(url.origin).toBe(publicOrigin ?? location.origin);
  expect(url.pathname).toBe(`/r/${reviewId}`);
  const raw = router.options.parseSearch(url.search);
  expect(raw).not.toHaveProperty("rev");
  expect(raw.from).toBe(from);
  expect(decodeReviewLink(url.searchParams, url.hash)).toEqual({ search: raw, hash: url.hash });
  return { raw, search: validateReviewSearch(raw), hash: url.hash };
}

test.each([
  { spot: { kind: "writeup-span", blockId: "overview-12345678" }, search: { tab: "writeup", from } },
  { spot: { kind: "doc-span", blockId, path }, search: { tab: "docs", doc: path, from } },
] as const)("round-trips a $spot.kind link to its block", ({ spot, search }) => {
  const link = roundTrip(spot);
  expect(link.raw).toEqual(search);
  expect(link.search).toMatchObject(search);
  expect(link.hash).toBe(`#block-${spot.blockId}`);
});

test("round-trips a thread link on the configured origin", () => {
  const threadId = "22222222-2222-4222-8222-222222222222";
  const link = roundTrip({ kind: "thread", threadId }, "https://review.example");
  expect(link.raw).toEqual({ tab: "comments", from });
  expect(link.hash).toBe(`#thread-${threadId}`);
});

test.each([undefined, "https://review.example"])("builds a text-free passage on the configured origin %s", (origin) => {
  const link = roundTrip({ kind: "html-span", path: "123", quote: "a", prefix: "", suffix: "" }, origin);
  expect(link.raw).toEqual({
    tab: "docs",
    doc: "123",
    from,
    span: "0.1.0.0000006100000061.022a6979e6dab7aa5ae4c3e5e45f7e97",
  });
  expect(link.hash).toBe("");
});
test("a split emoji in the captured context is copyable", () => {
  const link = roundTrip({ kind: "html-span", path, prefix: "🌱".slice(1), quote: "土".repeat(2000), suffix: "" });
  expect(link.raw.span).toMatch(/^1\.2000\.0\.[a-f0-9]{16}\.[a-f0-9]{32}$/);
});

test("copy accepts ordinary and limit-length doc links and reports an oversized encoded path", async () => {
  const router = createWebRouter(createMemoryHistory());
  const link = (path: string) => buildReviewLink(router, reviewId, from, { kind: "doc-span", path, blockId });
  const writeText = vi.fn().mockResolvedValue(undefined);
  stubClipboard({ writeText });
  const execCommand = stubCopyCommand(() => true);
  const toast = vi.fn();
  await copyLink(
    () => link(path),
    toast,
    () => undefined,
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith(link(path));
  expect(toast).toHaveBeenLastCalledWith({ title: "Link copied" });

  const directory = "土".repeat(221);
  const prefix = [directory, directory, directory, directory, "doc"].join("/");
  const hrefLength = link(prefix).length - location.origin.length;
  const atLimit = prefix + "a".repeat(MAX_REVIEW_LINK_HREF_LENGTH - hrefLength);
  expect(link(atLimit).length - location.origin.length).toBe(8192);
  await copyLink(
    () => link(atLimit),
    toast,
    () => undefined,
  );
  expect(writeText).toHaveBeenLastCalledWith(link(atLimit));
  expect(toast).toHaveBeenLastCalledWith({ title: "Link copied" });
  writeText.mockClear();
  const tooLong = `${atLimit}a`;
  expect(() => link(tooLong)).toThrow(RangeError);
  await copyLink(
    () => link(tooLong),
    toast,
    () => undefined,
  );
  expect(writeText).not.toHaveBeenCalled();
  expect(execCommand).not.toHaveBeenCalled();
  expect(toast).toHaveBeenLastCalledWith({ title: "Could not copy the link.", tone: "danger" });
});

test("a late refusal shows the failure toast for the older link after a newer link was copied", async () => {
  const pending = Promise.withResolvers<void>();
  stubClipboard({ writeText: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined) });
  const execCommand = stubCopyCommand(() => true);
  const firstToast = vi.fn();
  const secondToast = vi.fn();
  const getOrigin = () => "https://review.example";

  const first = copyLink((origin) => `${origin}/r/${reviewId}#first`, firstToast, getOrigin);
  await copyLink((origin) => `${origin}/r/${reviewId}#second`, secondToast, getOrigin);
  expect(secondToast).toHaveBeenCalledExactlyOnceWith({ title: "Link copied" });
  expect(firstToast).not.toHaveBeenCalled();

  pending.reject(new Error("Clipboard unavailable"));
  await first;
  expect(execCommand).not.toHaveBeenCalled();
  expect(firstToast).toHaveBeenCalledExactlyOnceWith({ title: "Could not copy the link.", tone: "danger" });
});

test.each(["missing", "rejects"])("copies the selected link with the fallback (clipboard: %s)", async (api) => {
  const writeText = vi.fn().mockRejectedValue(new Error("Clipboard unavailable"));
  stubClipboard(api === "missing" ? undefined : { writeText });
  let selected: string | undefined;
  const execCommand = stubCopyCommand(() => {
    selected = window.getSelection()?.toString();
    return true;
  });
  const toast = vi.fn();
  const origin = "https://review.example";
  const url = (origin?: string) => `${origin}/r/${reviewId}`;
  const pending = copyLink(url, toast, () => origin);
  if (api === "missing") expect(toast).toHaveBeenCalledExactlyOnceWith({ title: "Link copied" });
  await pending;
  expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
  expect(selected).toBe(url(origin));
  expect(toast).toHaveBeenCalledExactlyOnceWith({ title: "Link copied" });
});

test.each([undefined, "Could not copy the link. Copy it from the address bar."])(
  "a failed copy command shows the failure toast for %s",
  async (failure) => {
    stubClipboard();
    const execCommand = stubCopyCommand(() => false);
    const toast = vi.fn();
    await copyLink(
      () => `https://review.example/r/${reviewId}`,
      toast,
      () => undefined,
      failure,
    );
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(toast).toHaveBeenCalledExactlyOnceWith({ title: failure ?? "Could not copy the link.", tone: "danger" });
  },
);
