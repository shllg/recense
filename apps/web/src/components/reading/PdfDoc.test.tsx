// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}

import type { ThreadView } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { useCommentSurface } from "../../lib/comment-offer.tsx";
import { draftKey, saveDraft } from "../../lib/drafts.ts";
import { ReadOnlyReview } from "../../lib/read-only-review.ts";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { FixturePdf } from "../../test/pdf.ts";
import { resolveInSheet } from "../../test/resolve-in-sheet.ts";
import { tabTo } from "../../test/tab-to.ts";
import type { HtmlNavigation } from "./HtmlDocFrame.tsx";
import { PdfDoc } from "./PdfDoc.tsx";

const id = "11111111-1111-4111-8111-111111111111";
const path = "docs/spec.pdf";
const target = { kind: "pdf-page", path, page: 3 } as const;
const doc = { kind: "pdf", path, title: "Spec", url: "/api/v1/media/synthetic", pages: 3, bytes: 2000 } as const;
const thread: ThreadView = {
  id,
  target,
  createdOn: 1,
  state: "open",
  placement: { status: "placed", location: target },
  comments: [{ id, author: "user", body: "Explain the table", sent: false, sentOn: null }],
};

function Viewer({
  threads,
  navigation,
  pages,
  composerOpen,
  onCommentsOpenChange,
}: {
  threads: ThreadView[];
  navigation?: HtmlNavigation;
  pages: number | null;
  composerOpen?: boolean;
  onCommentsOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <CommentSurface>
      <button ref={opener} type="button" onClick={() => setOpen(true)}>
        Open comments
      </button>
      <PdfDoc
        reviewId={id}
        revision={1}
        doc={{ ...doc, pages }}
        threads={threads}
        navigation={navigation}
        changedBlocks={[]}
        composerOpen={composerOpen}
        commentsOpen={open}
        onCommentsOpenChange={onCommentsOpenChange ?? setOpen}
        returnFocus={() => opener.current}
      />
    </CommentSurface>
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount({
  width = 1280,
  height = 900,
  readOnly = false,
  threads = [],
  navigation,
  pages = doc.pages,
  loadedPages = 3,
  composerOpen,
  onCommentsOpenChange,
}: {
  width?: number;
  height?: number;
  readOnly?: boolean;
  threads?: ThreadView[];
  navigation?: HtmlNavigation;
  pages?: number | null;
  loadedPages?: number;
  composerOpen?: boolean;
  onCommentsOpenChange?: (open: boolean) => void;
} = {}) {
  vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive: true } });
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: window.innerWidth >= Number(query.match(/\d+/)?.[0] ?? Infinity),
    addEventListener() {},
    removeEventListener() {},
  }));
  const pdf = new FixturePdf();
  for (let i = 0; i < loadedPages; i++) pdf.page("");
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === doc.url) return new Response(pdf.finish());
    if (url !== `/api/v1/reviews/${id}/threads` || init?.method !== "POST") throw new Error("Unexpected request");
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ threadId: id, commentId: id }, { status: 201 });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryDefaults(["settings"], { enabled: false });
  client.setQueryData(["revision", id, 1], { threads });
  onTestFinished(() => client.clear());
  const content = (rows: ThreadView[]) => (
    <QueryClientProvider client={client}>
      <ReadOnlyReview value={readOnly}>
        <Viewer
          threads={rows}
          navigation={navigation}
          pages={pages}
          composerOpen={composerOpen}
          onCommentsOpenChange={onCommentsOpenChange}
        />
      </ReadOnlyReview>
    </QueryClientProvider>
  );
  const view = render(content(threads));
  const frame = screen.getByTitle<HTMLIFrameElement>(doc.title);
  const post = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
  fireEvent.load(frame);
  const message = (data: unknown) =>
    fireEvent(window, new MessageEvent("message", { source: frame.contentWindow, data }));
  const load = async () => {
    message({ type: "recense:pdf-ready" });
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    act(() => frame.focus());
    message({ type: "recense:pdf-loaded", pages: loadedPages });
  };
  const state = () => post.mock.calls.findLast(([data]) => data.type === "recense:pdf-comments")?.[0];
  const jumps = () => post.mock.calls.filter(([data]) => data.type === "recense:pdf-goto").map(([data]) => data.page);
  return { frame, requests, message, load, state, jumps, update: (rows: ThreadView[]) => view.rerender(content(rows)) };
}

test("a paragraph pick without a link still describes a paragraph", async () => {
  const owner = { current: document.body };
  const { result } = renderHook(() => useCommentSurface(owner), { wrapper: CommentSurface });
  act(() =>
    result.current.propose({
      kind: "pick",
      quote: "A paragraph",
      cancel: vi.fn(),
      comment: vi.fn(),
      returnFocus: () => owner.current,
    }),
  );
  expect(screen.getByText("1 paragraph picked")).toBeTruthy();
  tabTo(screen.getByRole("button", { name: "Comment" }));
  expect((await screen.findByRole("tooltip")).textContent).toContain("Comment on the picked paragraph");
});

test("a keyboard pick focuses Comment once and cannot steal focus back from Cancel", async () => {
  const { load, message, state, update } = mount();
  await load();
  message({ type: "recense:pdf-pick", page: 3, keyboard: true });
  expect(state().picked).toBe(3);
  const comment = screen.getByRole("button", { name: "Comment" });
  expect(document.activeElement).toBe(comment);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.keyUp(comment, { key: "Enter" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  act(() => cancel.focus());
  update([thread]);
  expect(document.activeElement).toBe(cancel);
  message({ type: "recense:pdf-pick", page: 2, keyboard: true });
  expect(document.activeElement).toBe(cancel);
  expect(state().picked).toBe(3);
});

test.each(["Escape", "Cancel"])("%s clears a keyboard pick and returns focus to the PDF iframe", async (action) => {
  const { frame, load, message, state } = mount();
  await load();
  message({ type: "recense:pdf-pick", page: 3, keyboard: true });
  const comment = screen.getByRole("button", { name: "Comment" });
  expect(document.activeElement).toBe(comment);
  if (action === "Escape") fireEvent.keyDown(comment, { key: "Escape" });
  else {
    const cancel = screen.getByRole("button", { name: "Cancel" });
    act(() => cancel.focus());
    fireEvent.click(cancel);
  }
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  expect(state().picked).toBeNull();
  expect(document.activeElement).toBe(frame);
});

test("a pointer pick leaves focus in the PDF frame", async () => {
  const { frame, load, message, state } = mount();
  await load();
  message({ type: "recense:pdf-pick", page: 3, keyboard: false });
  expect(state().picked).toBe(3);
  expect(document.activeElement).toBe(frame);
});

test.each(["Cancel", "Save comment"])("%s keeps phone focus inside the open Comments sheet", async (action) => {
  const existing = { ...thread, id: crypto.randomUUID() };
  const { load, message, update } = mount({ width: 390, height: 844, threads: [existing] });
  await load();
  const opener = screen.getByRole("button", { name: "Open comments" });
  message({ type: "recense:pdf-pick", page: 3, keyboard: false });
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  const input = within(sheet).getByRole("textbox", { name: "Comment" });
  expect(document.activeElement).toBe(input);
  const outsideFocus = vi.spyOn(opener, "focus");
  if (action === "Save comment") fireEvent.change(input, { target: { value: "Explain the table" } });
  fireEvent.click(within(sheet).getByRole("button", { name: action }));
  if (action === "Save comment") update([existing, thread]);
  await waitFor(() => expect(input.isConnected).toBe(false));
  expect(outsideFocus).not.toHaveBeenCalled();
  expect(sheet.contains(document.activeElement)).toBe(true);
  if (action === "Save comment") expect(document.activeElement?.id).toBe(`thread-${id}`);
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test.each([
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
])("pick, comment and read the reply at $width × $height", async ({ width, height }) => {
  const { requests, message, load, state, jumps, update } = mount({ width, height });
  await load();
  const pick = { type: "recense:pdf-pick", page: 3, keyboard: false };
  message(pick);
  expect(state().picked).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(state().picked).toBeNull();
  message(pick);
  const bar = within(screen.getByRole("region", { name: "Comment actions" }));
  expect(bar.getByText("1 page picked")).toBeTruthy();
  expect(bar.getByText("Page 3")).toBeTruthy();
  expect(bar.queryByRole("button", { name: "Copy link" })).toBeNull();
  const comment = bar.getByRole("button", { name: "Comment" });
  tabTo(comment);
  expect((await screen.findByRole("tooltip")).textContent).toContain("Comment on the picked page");
  fireEvent.click(comment);
  expect(state().picked).toBeNull();
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  expect(!!sheet.querySelector("[data-sheet-grab]")).toBe(width === 390);
  expect(within(sheet).getByText("No comments on this PDF yet.")).toBeTruthy();
  const input = within(sheet).getByRole("textbox", { name: "Comment" });
  expect(document.activeElement === input).toBe(true);
  fireEvent.change(input, { target: { value: "Explain the table" } });
  fireEvent.click(within(sheet).getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(requests).toEqual([{ revision: 1, target, body: "Explain the table" }]));
  await waitFor(() => expect(within(sheet).queryByRole("textbox")).toBeNull());
  if (width === 390) expect(sheet.contains(document.activeElement)).toBe(true);
  update([thread]);
  expect(state()).toEqual({
    type: "recense:pdf-comments",
    commenting: true,
    picked: null,
    marks: [{ page: 3, count: 1 }],
  });
  expect(within(sheet).getByText("Explain the table")).toBeTruthy();
  update([
    {
      ...thread,
      state: "answered",
      comments: [
        { id, author: "user", body: "Explain the table", sent: true, sentOn: 1 },
        {
          id: crypto.randomUUID(),
          author: "agent",
          body: "The units are seconds.",
          outcome: "explained",
          sent: false,
          sentOn: null,
        },
      ],
    },
  ]);
  expect(within(sheet).getByText("The units are seconds.")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Show page 3" }));
  expect(jumps()).toEqual([3]);
  if (width === 390) await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  else expect(screen.getByRole("dialog", { name: "Comments" })).toBe(sheet);
});

test("the viewer marks a missing page unplaced when the server had no page count", async () => {
  const { load, state, jumps } = mount({
    threads: [thread],
    pages: null,
    loadedPages: 2,
    navigation: { threadId: id, openCard: true, intent: {} },
  });
  await load();
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  expect(within(sheet).getByText("The page this comment was on is no longer in the PDF.")).toBeTruthy();
  expect(within(sheet).queryByRole("button", { name: "Show page 3" })).toBeNull();
  expect(state().marks).toEqual([]);
  expect(jumps()).toEqual([]);
});

test.each([true, false])("PDF Resolve follows Radix focus repair (next=%s)", async (next) => {
  const first: ThreadView = {
    ...thread,
    comments: [{ id, author: "user", body: "Check the table", sent: true, sentOn: 1 }],
  };
  const rest = next ? [{ ...first, id: "next" }] : [];
  const view = mount({ threads: [first, ...rest] });
  await view.load();
  fireEvent.click(screen.getByText("Open comments"));
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  await resolveInSheet(sheet, () => view.update([{ ...first, state: "resolved" }, ...rest]));
  if (next) expect(document.activeElement?.id).toBe("thread-next");
  else expect(sheet.isConnected).toBe(false);
});

test.each([1280, 390])("Resolve follows page order and closes the PDF Comments sheet at %i px", async (width) => {
  const first = { ...target, page: 1 };
  const comments: ThreadView["comments"] = [{ id, author: "user", body: "Check the table", sent: true, sentOn: 1 }];
  const { load, frame } = mount({
    width,
    threads: [
      { ...thread, comments },
      { ...thread, id: "first", target: first, placement: { status: "placed", location: first }, comments },
      {
        ...thread,
        id: "done",
        target: first,
        placement: { status: "placed", location: first },
        comments,
        state: "resolved",
      },
    ],
  });
  await load();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open comments" }));
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  const resolve = within(sheet).getAllByRole("button", { name: "Resolve" });
  fireEvent.click(resolve[0] as HTMLElement);
  await waitFor(() => expect(document.activeElement?.id).toBe(`thread-${id}`));
  fireEvent.click(resolve[1] as HTMLElement);
  await waitFor(() => expect(sheet.isConnected).toBe(false));
  await waitFor(() => expect(document.activeElement === document.body).toBe(false));
  expect(document.activeElement === frame).toBe(true);
  expect(screen.getByText("Thread resolved")).toBeTruthy();
  const opener = screen.getByText("Open comments");
  fireEvent.click(opener);
  const again = await screen.findByRole("dialog", { name: "Comments" });
  fireEvent.click(within(again).getByRole("button", { name: width === 390 ? "Show page 3" : "Close" }));
  await waitFor(() => expect(document.activeElement === opener).toBe(true));
});

test("read-only PDFs still open marks, sorted and focused on the first thread for the page", async () => {
  const first = { ...target, page: 1 };
  const { message, load, state } = mount({
    readOnly: true,
    threads: [
      thread,
      {
        ...thread,
        id: crypto.randomUUID(),
        state: "resolved",
        target: first,
        placement: { status: "placed", location: first },
      },
      { ...thread, id: crypto.randomUUID(), placement: { status: "unplaced", reason: "block-gone" } },
      {
        ...thread,
        id: crypto.randomUUID(),
        placement: { status: "placed", location: { ...target, path: "other.pdf" } },
      },
    ],
  });
  await load();
  expect(state()).toMatchObject({ commenting: false, marks: [{ page: 3, count: 1 }] });
  message({ type: "recense:pdf-pick", page: 3, keyboard: true });
  expect(screen.queryByRole("region", { name: "Comment actions" })).toBeNull();
  message({ type: "recense:pdf-mark", page: 3 });
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  expect(
    within(sheet)
      .getAllByRole("button", { name: /Show page/ })
      .map((el) => el.textContent),
  ).toEqual(["Show page 1", "Show page 3"]);
  expect(within(sheet).getAllByRole("article")).toHaveLength(3);
  await waitFor(() => expect(document.activeElement?.id).toBe(`thread-${id}`));
});

test("a mark cannot reopen the Comments sheet while it is open", async () => {
  const onCommentsOpenChange = vi.fn();
  const { load, message } = mount({ threads: [thread], onCommentsOpenChange });
  await load();
  fireEvent.click(screen.getByRole("button", { name: "Open comments" }));
  await screen.findByRole("dialog", { name: "Comments" });
  message({ type: "recense:pdf-mark", page: 3 });
  expect(onCommentsOpenChange).not.toHaveBeenCalled();
});

test("a mark cannot open the sheet over an open composer", async () => {
  const { load, message } = mount({ threads: [thread], composerOpen: true });
  await load();
  message({ type: "recense:pdf-mark", page: 3 });
  expect(screen.queryByRole("dialog", { name: "Comments" })).toBeNull();
});

test("a mark cannot interrupt a page composer waiting for the sheet to open", async () => {
  const onCommentsOpenChange = vi.fn();
  const { load, message } = mount({ threads: [thread], onCommentsOpenChange });
  await load();
  message({ type: "recense:pdf-pick", page: 2, keyboard: false });
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  expect(onCommentsOpenChange).toHaveBeenCalledExactlyOnceWith(true);
  message({ type: "recense:pdf-mark", page: 3 });
  expect(onCommentsOpenChange).toHaveBeenCalledOnce();
});

test.each(["hidden", "inert"])("a mark is ignored while the PDF has a %s ancestor", async (attribute) => {
  const { load, message } = mount({ threads: [thread] });
  await load();
  const ancestor = document.getElementById(`doc-${path}`)?.parentElement;
  if (!ancestor) throw new Error("Missing PDF container");
  ancestor.setAttribute(attribute, "");
  message({ type: "recense:pdf-mark", page: 3 });
  expect(screen.queryByRole("dialog", { name: "Comments" })).toBeNull();
  ancestor.removeAttribute(attribute);
  message({ type: "recense:pdf-mark", page: 3 });
  expect(await screen.findByRole("dialog", { name: "Comments" })).toBeTruthy();
});

test("thread navigation waits for load, opens the card once and supports repeated jumps", async () => {
  const navigation = { threadId: id, openCard: true, intent: {} };
  const { load, jumps, update } = mount({ threads: [thread], navigation });
  expect(jumps()).toEqual([]);
  await load();
  const sheet = await screen.findByRole("dialog", { name: "Comments" });
  await waitFor(() => expect(document.activeElement?.id).toBe(`thread-${id}`));
  update([{ ...thread }]);
  expect(jumps()).toEqual([3]);
  fireEvent.click(within(sheet).getByRole("button", { name: "Show page 3" }));
  expect(jumps()).toEqual([3, 3]);
});

test("saved page drafts resume in the sheet for this PDF", async () => {
  saveDraft(draftKey(id, target), "Unfinished page comment");
  saveDraft(draftKey(id, { ...target, path: "other.pdf", page: 2 }), "Another draft");
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Open comments" }));
  expect(screen.queryByText("Resume page 2 comment")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Resume page 3 comment" }));
  expect(screen.getByDisplayValue("Unfinished page comment")).toBeTruthy();
});
