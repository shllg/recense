import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  LIMITS,
  OTHER_TOPIC,
  type RevisionView,
  type Target,
  type ThreadView,
  type UnplacedReason,
} from "@recense/contract";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { AnswerControls } from "../../api/use-answer-write.ts";
import { claimDraft } from "../../lib/composer-owner.ts";
import { plural } from "../../lib/count.ts";
import { canResumeEdit, draftKey, editDraftKey, hasDraft, loadDraft, saveDraft } from "../../lib/drafts.ts";
import { createLayoutStore, layoutKey } from "../../lib/layout-store.ts";
import { unsentFeedback } from "../../lib/questions.ts";
import { cancelThreadActionFocus, useThreadActionFocus } from "../../lib/thread-action-focus.ts";
import { ShortcutProvider } from "../../lib/use-shortcut.tsx";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { OutcomeBadge } from "../status/OutcomeBadge.tsx";
import { shownThreadState, ThreadStateBadge, threadCounts, threadListGroup } from "../status/ThreadStateBadge.tsx";
import { ToastProvider } from "../ui/Toast.tsx";
import { AnchoredComposer, Composer } from "./Composer.tsx";
import { DraftList } from "./DraftList.tsx";
import { ThreadCard, threadPlaceLink } from "./ThreadCard.tsx";
import { ThreadList } from "./ThreadList.tsx";

const id = "11111111-1111-4111-8111-111111111111";
const target: Target = { kind: "writeup-span", blockId: "overview-12345678", quote: "Seed", prefix: "", suffix: "" };
const base: ThreadView = {
  id,
  target,
  state: "sent",
  createdOn: 1,
  placement: { status: "placed", location: { kind: "writeup-span", blockId: target.blockId, start: 0, end: 4 } },
  comments: [{ id, author: "user", body: "A synthetic comment", sent: true, sentOn: 1 }],
};
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;
let width: number;
beforeEach(() => {
  width = 1280;
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  fetchMock = vi.fn(async () => Response.json({ threadId: id, commentId: id }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(query.match(/\d+/)?.[0] ?? Infinity),
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cancelThreadActionFocus();
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function mount(children: ReactNode) {
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>, { wrapper: ToastProvider });
}
function card(thread = base) {
  return <ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} />;
}

const opinion: ThreadView = {
  ...base,
  state: "open",
  comments: [
    {
      id,
      author: "contributor",
      contributor: { name: "Workshop", label: "<img src=x onerror=alert(1)>" },
      body: "Check the route",
      sent: false,
      sentOn: null,
    },
  ],
};

test("a contributor starts an open thread with a literal byline and only the reviewer can reply or resolve", () => {
  mount(card(opinion));
  const article = screen.getByRole("article");
  expect(article.dataset.state).toBe("open");
  expect(screen.getByText("Open")).toBeTruthy();
  expect(screen.queryByText(/^(Unsent|Sent|You|Agent)$/)).toBeNull();
  const byline = screen.getByTitle("Workshop · <img src=x onerror=alert(1)>");
  expect(byline.textContent).toBe("Workshop · <img src=x onerror=alert(1)>");
  expect(Array.from(byline.querySelectorAll("bdi"), (part) => part.textContent)).toEqual([
    "Workshop",
    "<img src=x onerror=alert(1)>",
  ]);
  expect(article.querySelector("img, [data-agent]")).toBeNull();
  expect(screen.getByText("Check the route")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Edit|Delete/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
  expect(threadCounts([opinion])).toEqual({ unsent: 0, open: 1, all: 1 });
  expect(unsentFeedback([opinion])).toEqual({ total: 0, answers: 0 });
});

test("only the reviewer's draft reply to a contributor counts as unsent and offers editing", () => {
  const thread: ThreadView = {
    ...opinion,
    comments: [...opinion.comments, { id: "reply", author: "user", body: "Will check", sent: false, sentOn: null }],
  };
  mount(card(thread));
  expect(screen.getByText("Unsent")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" }).closest("li")?.textContent).toContain("Will check");
  expect(screen.getByRole("button", { name: "Delete" }).closest("li")?.textContent).toContain("Will check");
  expect(unsentFeedback([thread])).toEqual({ total: 1, answers: 0 });
});

test("a local edit cannot resume on a contributor comment", () => {
  const key = editDraftKey(id, id);
  saveDraft(key, "A local edit");
  expect(canResumeEdit(key, opinion.comments[0])).toBe(false);
  mount(<DraftList reviewId={id} threads={[opinion]} onResume={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
});

test.each([
  ["review-12345678", "overview-12345678"],
  ["overview-12345678", "review-12345678"],
])("omits the quote for a thread from %s placed on %s", (source, blockId) => {
  const { container } = mount(
    card({
      ...base,
      target: { ...target, blockId: source },
      placement: { status: "placed", location: { kind: "writeup-span", blockId, start: 0, end: 4 } },
    }),
  );
  expect(container.querySelector(".em-thread-quote")).toBeNull();
  expect(screen.queryByText(target.quote)).toBeNull();
  expect(screen.getByText("A synthetic comment")).toBeTruthy();
});

test.each(["Reply", "Edit"])(
  "the phone %s sheet omits the quote when the thread is placed on a hidden block",
  async (action) => {
    width = 390;
    const thread: ThreadView = {
      ...base,
      placement: { status: "placed", location: { kind: "writeup-span", blockId: "review-12345678", start: 0, end: 4 } },
      comments: [...base.comments, { id: "draft", author: "user", body: "Unsent reply", sent: false, sentOn: null }],
    };
    mount(<ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="comments" />);
    fireEvent.click(screen.getByRole("button", { name: action }));
    const sheet = await screen.findByRole("dialog", { name: action === "Reply" ? "Reply" : "Edit comment" });
    expect(within(sheet).getByRole("textbox")).toBeTruthy();
    expect(within(sheet).queryByText(target.quote)).toBeNull();
  },
);

test.each(["unsent", "open", "sent", "answered", "resolved"] as const)(
  "%s cards share the head, body, footer and state pill",
  (state) => {
    const thread: ThreadView = {
      ...base,
      state: state === "unsent" ? "open" : state,
      comments:
        state === "unsent"
          ? base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null }))
          : state === "answered"
            ? [...base.comments, { id: "agent", author: "agent", body: "A reply", sent: false, sentOn: null }]
            : base.comments,
    };
    mount(card(thread));
    const element = screen.getByRole("article");
    expect(element.classList.contains("em-card")).toBe(true);
    expect(element.dataset.state).toBe(state);
    for (const part of ["head", "body"]) expect(element.querySelector(`:scope > .em-card__${part}`)).toBeTruthy();
    expect(!!element.querySelector(":scope > .em-card__foot")).toBe(state !== "unsent");
    expect(element.querySelector(".em-card__head .em-card__pill")?.textContent).toBe(
      state[0]?.toUpperCase() + state.slice(1),
    );
    expect(element.querySelector(".em-card__body > .em-thread-quote")).toBeTruthy();
    expect(element.querySelector(".em-card__body > .em-thread__comments")).toBeTruthy();
  },
);

test.each([
  { pill: "New comment", prefix: "", props: {} },
  { pill: "Reply", prefix: "Reply · ", props: { threadId: id } },
  { pill: "Editing", prefix: "Edit · ", props: { commentId: id } },
])("standalone $pill composer shares the card anatomy", ({ pill, prefix, props }) => {
  mount(<Composer reviewId={id} revision={2} target={target} {...props} />);
  const form = screen.getByRole("textbox").closest("form");
  expect(form?.classList.contains("em-card")).toBe(true);
  expect(form?.hasAttribute("data-anchored")).toBe(false);
  expect(screen.getByText("Draft kept in this browser")).toBeTruthy();
  expect(form?.dataset.state).toBe("draft");
  for (const part of ["head", "body", "foot"]) expect(form?.querySelector(`:scope > .em-card__${part}`)).toBeTruthy();
  expect(form?.querySelector(".em-card__pill")?.textContent).toBe(pill);
  expect(form?.querySelector(".em-composer__target")?.textContent).toBe(`${prefix}Writeup · Overview`);
  expect(screen.getByText(target.quote).tagName).toBe("MARK");
});

test("only the anchored field grows from two lines up to 24 and uses scrollHeight without field-sizing", () => {
  vi.stubGlobal("CSS", { supports: () => false });
  mount(<AnchoredComposer reviewId={id} revision={2} target={target} />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
  const selector = ".em-composer--inline[data-anchored] .em-composer__input";
  expect(field.matches(selector)).toBe(true);
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  const rule = css.slice(css.indexOf(selector)).split("}")[0];
  for (const style of ["field-sizing: content", "min-height: 2lh", "max-height: 24lh", "overflow-y: auto"])
    expect(rule).toContain(style);
  vi.spyOn(field, "scrollHeight", "get").mockReturnValueOnce(400).mockReturnValueOnce(40);
  fireEvent.change(field, { target: { value: Array(20).fill("A line").join("\n") } });
  expect(field.style.height).toBe("400px");
  fireEvent.change(field, { target: { value: "Short" } });
  expect(field.style.height).toBe("40px");
});

test("a resumed reply composer omits the quote of a hidden target without a known placement", () => {
  mount(
    <Composer
      surface="resumed"
      reviewId={id}
      revision={2}
      threadId={id}
      target={{ ...target, blockId: "review-12345678" }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Reply" })).toBeTruthy();
  expect(screen.queryByText(target.quote)).toBeNull();
});

test.each([
  { pill: "New comment", props: {} },
  { pill: "Reply", props: { threadId: id } },
  { pill: "Editing", props: { commentId: id } },
])("phone $pill composer keeps the anatomy inside its Sheet without a card border", ({ pill, props }) => {
  width = 390;
  mount(<Composer embedded reviewId={id} revision={2} target={target} {...props} />);
  const form = within(screen.getByRole("dialog")).getByRole("textbox").closest("form");
  expect(form?.classList.contains("em-composer--sheet")).toBe(true);
  expect(form?.classList.contains("em-card")).toBe(false);
  expect(form?.dataset.state).toBe("draft");
  for (const part of ["head", "body", "foot"]) expect(form?.querySelector(`:scope > .em-card__${part}`)).toBeTruthy();
  expect(form?.querySelector(".em-card__pill")?.textContent).toBe(pill);
});

test("a comment with server html renders it through CommentHtml; null or absent html stays plain text", () => {
  const html = '<p>Use <strong>bold</strong> and <a href="https://example.test/x" target="_blank">a link</a></p>';
  const thread: ThreadView = {
    ...base,
    comments: [
      { id, author: "user", body: "**raw** one", html, sent: true, sentOn: 1 },
      { id: "second", author: "agent", body: "**plain** two", html: null, sent: false, sentOn: null },
      { id: "third", author: "agent", body: "**plain** three", sent: false, sentOn: null },
    ],
  };
  mount(card(thread));
  const rendered = document.querySelector(".em-comment-html");
  expect(rendered?.classList.contains("em-prose")).toBe(true);
  expect(rendered?.querySelector("strong")?.textContent).toBe("bold");
  expect(rendered?.querySelector("a")?.getAttribute("target")).toBe("_blank");
  expect(screen.queryByText("**raw** one")).toBeNull();
  // The fallback shows the Markdown source as text, never as markup.
  expect(screen.getByText("**plain** two").tagName).toBe("P");
  expect(screen.getByText("**plain** three").classList.contains("em-comment__body")).toBe(true);
  expect(document.querySelectorAll(".em-comment-html")).toHaveLength(1);
});

test("an agent reply with html renders it, and the raw body still seeds an edit draft", () => {
  const thread: ThreadView = {
    ...base,
    comments: [
      {
        id,
        author: "user",
        body: "Please **fix** it",
        html: "<p>Please <strong>fix</strong> it</p>",
        sent: false,
        sentOn: null,
      },
    ],
  };
  mount(card(thread));
  expect(document.querySelector(".em-comment-html strong")?.textContent).toBe("fix");
  fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Please **fix** it");
});

test("card CSS distinguishes idle composer, hover, focus and jump, and respects reduced motion", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  const rule = (selector: string) => css.slice(css.indexOf(`\n  ${selector}`)).split("}")[0];
  expect(rule(".em-composer {")).not.toContain("box-shadow");
  expect(rule(".em-card.em-composer {")).toContain("0 0 0 3px var(--accent-tint)");
  expect(rule(".em-card.em-composer {")).not.toContain("--accent-tint-2");
  expect(css).toMatch(/\.em-card:focus-within,\s*\.em-card\[data-focus-within\]\s*\{[^}]*--accent-tint-2/);
  expect(rule(".em-card[data-jump] {")).toContain("0 0 0 3px var(--bg-active)");
  expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*?transition: none/);
  expect(rule(".em-card__foot {")).toContain("justify-content: flex-end");
  expect(rule(".em-card__foot {")).toContain("padding: 6px 8px 8px 12px");
  expect(rule(".em-card::before {")).toContain("width: 3px");
  expect(rule('.em-card[data-state="sent"] {')).toContain("--thread-sent");
  expect(rule('.em-card[data-state="answered"] {')).toContain("--thread-answered");
  expect(css).not.toContain('.em-card[data-state="resolved"]');
});

test.each(["composer", "thread"])(
  "%s card focus events work without highlights and preserve internal transfers",
  (kind) => {
    vi.stubGlobal("CSS", {});
    mount(
      <>
        <button type="button">Outside</button>
        {kind === "composer" ? <Composer reviewId={id} revision={2} target={target} /> : card()}
      </>,
    );
    const first = kind === "composer" ? screen.getByRole("textbox") : screen.getByRole("button", { name: "Reply" });
    if (kind === "composer") fireEvent.change(first, { target: { value: "A focused draft" } });
    const second = screen.getByRole("button", { name: kind === "composer" ? "Save comment" : "Resolve" });
    const element = first.closest(".em-card");
    if (!element) throw new Error("Missing card");
    expect(element.hasAttribute("data-focus-within")).toBe(false);
    act(() => first.focus());
    expect(element.hasAttribute("data-focus-within")).toBe(true);
    const changes = new MutationObserver(() => {});
    changes.observe(element, { attributes: true, attributeFilter: ["data-focus-within"] });
    try {
      fireEvent.focusOut(first, { relatedTarget: second });
      expect(element.hasAttribute("data-focus-within")).toBe(true);
      act(() => second.focus());
      expect(element.hasAttribute("data-focus-within")).toBe(true);
      expect(changes.takeRecords()).toEqual([]);
      const outside = screen.getByRole("button", { name: "Outside" });
      // During focusout activeElement can still be the departing control.
      fireEvent.focusOut(second, { relatedTarget: outside });
      expect(element.hasAttribute("data-focus-within")).toBe(false);
      act(() => outside.focus());
      expect(element.hasAttribute("data-focus-within")).toBe(false);
      act(() => first.focus());
      fireEvent.focusOut(first, { relatedTarget: null });
      expect(element.hasAttribute("data-focus-within")).toBe(false);
    } finally {
      changes.disconnect();
    }
  },
);

test("draft targets use the shared path styling", () => {
  saveDraft(draftKey(id, target), "A draft");
  mount(<DraftList reviewId={id} onResume={() => {}} />);
  const label = screen.getByText("Writeup · Overview").parentElement;
  expect(label?.classList.contains("em-card__target")).toBe(true);
  expect(label?.classList.contains("em-thread__target")).toBe(false);
  expect(label?.querySelector("svg")).toBeTruthy();
});

test.each(["loading", "unsent"])("an edit keeps its preview and Resume while the comment is %s", (state) => {
  const key = editDraftKey(id, id);
  saveDraft(key, "A draft edit");
  const unsent = { ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) };
  const onResume = vi.fn();
  mount(<DraftList reviewId={id} threads={state === "loading" ? undefined : [unsent]} onResume={onResume} />);
  expect(screen.getByText("A draft edit").closest(".line-clamp-2")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(onResume).toHaveBeenCalledWith({ key, commentId: id, target: null });
});

test.each(["sent", "deleted"])("the full edit remains visible when the comment was %s", (reason) => {
  const body = "First line\nSecond line\nLast line";
  saveDraft(editDraftKey(id, id), body);
  mount(
    <ThreadList
      reviewId={id}
      revision={2}
      threads={reason === "sent" ? [{ ...base, state: "resolved" }] : []}
      changedBlocks={[]}
      onResume={() => {}}
    />,
  );
  if (reason === "sent") {
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
    expect(screen.getByText("1 hidden")).toBeTruthy();
  }
  const text = screen.getByText(/First line/);
  expect(text.textContent).toBe(body);
  expect(text.closest(".line-clamp-2")).toBeNull();
  expect(screen.getByText(new RegExp(`This comment was ${reason}`))).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  if (reason === "sent") fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
});

test("an unsent thread has no empty footer but retains a resumed reply editor", () => {
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  const element = screen.getByRole("article");
  expect(element.querySelector(":scope > footer")).toBeNull();
  act(() => claimDraft(draftKey(id, target, id), "reading"));
  const foot = element.querySelector(":scope > .em-card__foot");
  expect(foot?.contains(screen.getByRole("textbox", { name: "Reply" }))).toBe(true);
  expect(foot?.querySelector(":scope > .em-card__foot")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(element.querySelector(":scope > footer")).toBeNull();
});

test("collapsed resolved cards keep their flat shadow and surface head", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  expect(css).toMatch(/\.em-thread\[data-collapsed\]\s*\{\s*box-shadow: none;/);
  expect(css).toMatch(/\.em-thread\[data-collapsed\] \.em-thread__head\s*\{[^}]*background: var\(--bg-surface\)/);
});

test("only hover-capable pointers get the card hover glow", () => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  const hover = css.match(/@media \(hover: hover\)\s*\{\s*\.em-card:hover\s*\{[^}]*\}\s*\}/)?.[0];
  expect(hover).toContain("0 0 0 3px var(--bg-hover)");
  expect(css.replace(hover ?? "", "")).not.toContain(".em-card:hover");
});

test.each(["new", "reply", "edit", "phone"])("textarea focus ring is suppressed only inside a card (%s)", (mode) => {
  const css = readFileSync(resolve(import.meta.dirname, "../../styles/threads.css"), "utf8");
  const baseCss = readFileSync(resolve(import.meta.dirname, "../../styles/base.css"), "utf8");
  const selector = ".em-card .em-composer__input";
  expect(css).toMatch(/\.em-card \.em-composer__input:focus-visible\s*\{\s*box-shadow: none;\s*\}/);
  expect(baseCss).toMatch(/:focus-visible\s*\{[^}]*box-shadow: var\(--focus-ring\)/);
  if (mode === "reply") {
    mount(card());
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  } else if (mode === "edit") {
    mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false })) }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  } else {
    if (mode === "phone") width = 390;
    mount(<Composer reviewId={id} revision={2} target={target} />);
  }
  expect(screen.getByRole("textbox").matches(selector)).toBe(mode !== "phone");
  expect(
    screen.getByRole("button", { name: mode === "edit" ? "Save changes" : "Save comment" }).matches(selector),
  ).toBe(false);
  if (mode === "phone") expect(within(screen.getByRole("dialog")).getByRole("textbox")).toBeTruthy();
});

test("router hash replacement transfers the persistent jump marker between card surfaces", async () => {
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        {card()}
        <ThreadCard reviewId={id} revision={2} thread={base} changedBlocks={[]} surface="diff" />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: [`/#thread-${id}`] }),
  });
  const view = render(<RouterProvider router={router} />, { wrapper: ToastProvider });
  await waitFor(() => expect(view.container.querySelector("[data-jump]")?.id).toBe(`thread-${id}`));
  const reading = document.getElementById(`thread-${id}`);
  fireEvent.pointerLeave(reading as HTMLElement);
  expect(reading?.hasAttribute("data-jump")).toBe(true);
  await act(() => router.navigate({ hash: `diff-thread-${id}`, replace: true }));
  expect(reading?.hasAttribute("data-jump")).toBe(false);
  expect(view.container.querySelector("[data-jump]")?.id).toBe(`diff-thread-${id}`);
  await act(() => router.navigate({ hash: "", replace: true }));
  expect(view.container.querySelector("[data-jump]")).toBeNull();
});

test.each(["unsent", "open", "sent", "answered", "resolved"] as const)("thread badge labels %s", (state) => {
  const { container } = render(<ThreadStateBadge state={state} />);
  expect(screen.getByText(state[0]?.toUpperCase() + state.slice(1))).toBeTruthy();
  expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
});
test.each(["fixed", "explained", "held", "declined"] as const)("outcome badge labels %s", (outcome) => {
  render(<OutcomeBadge outcome={outcome} />);
  expect(screen.getByText(outcome[0]?.toUpperCase() + outcome.slice(1))).toBeTruthy();
});
test.each(["open", "sent", "answered", "resolved"] as const)(
  "shown state derives unsent over %s only for user comments",
  (state) => {
    const thread: ThreadView = {
      ...base,
      state,
      comments: [
        ...base.comments,
        { id: "agent", author: "agent", body: "Explained", sent: false, sentOn: null, outcome: "explained" },
      ],
    };
    expect(shownThreadState(thread)).toBe(state);
    thread.comments.push({ id: "unsent", author: "user", body: "Follow-up", sent: false, sentOn: null });
    expect(shownThreadState(thread)).toBe("unsent");
  },
);
test("never-sent comments have Edit and Delete, with no reply or resolution actions", () => {
  mount(
    card({
      ...base,
      state: "open",
      comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })),
    }),
  );
  expect(screen.getByText("Unsent")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});
test("Reply focuses one editor; Cancel keeps its draft under Unsaved comments; a fresh claim reopens it", async () => {
  mount(
    <>
      {card()}
      <DraftList reviewId={id} onResume={(draft) => claimDraft(draft.key, "reading")} />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const input = screen.getByRole("textbox", { name: "Reply" });
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  expect(input.closest("form")?.querySelector(".em-card__head")).toBeNull();
  expect(input.closest("form")?.classList.contains("em-card")).toBe(false);
  expect(input.closest(".em-card")).toBe(screen.getByRole("article"));
  expect(screen.getByRole("article").querySelector(".em-card")).toBeNull();
  expect(screen.getByRole("article").querySelector(":scope > .em-card__foot")?.contains(input)).toBe(true);
  fireEvent.change(input, { target: { value: "Follow-up draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(within(screen.getByRole("region", { name: "Unsaved comments" })).getByText("Follow-up draft")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply" })));
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(hasDraft(draftKey(id, target, id))).toBe(false);
});
test("a reply draft opens on mount and a claim can arrive before the card mounts", async () => {
  const key = draftKey(id, target, id);
  saveDraft(key, "Saved locally");
  const view = mount(card());
  expect((screen.getByRole("textbox", { name: "Reply" }) as HTMLTextAreaElement).value).toBe("Saved locally");
  view.unmount();
  act(() => claimDraft(key, "reading"));
  mount(card());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply" })));
});
test("resolved cards expose only Reopen and the Comments copy starts collapsed", () => {
  mount(
    <ThreadCard
      reviewId={id}
      revision={2}
      thread={{ ...base, state: "resolved" }}
      changedBlocks={[]}
      surface="comments"
    />,
  );
  expect(screen.queryByText("A synthetic comment")).toBeNull();
  expect(screen.getByText("Seed").closest(".em-thread-quote")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  expect(screen.getByRole("button", { name: "Expand thread" }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Expand thread" }));
  expect(screen.getByText("A synthetic comment")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Collapse thread" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
});
const addressed: ThreadView = {
  ...base,
  state: "answered",
  addressedIn: 2,
  placement: { status: "unplaced", reason: "block-gone" },
  comments: [
    ...base.comments,
    { id: "fixed", author: "agent", body: "Rewrote this paragraph.", outcome: "fixed", sent: false, sentOn: null },
  ],
};

test.each([1280, 390])(
  "Addressed precedes Unplaced and keeps the original exchange without a warning at %i px",
  (size) => {
    width = size;
    const lost: ThreadView = { ...base, id: "lost", placement: addressed.placement };
    mount(<ThreadList reviewId={id} revision={2} threads={[lost, addressed]} changedBlocks={[]} onResume={vi.fn()} />);
    expect(screen.getAllByRole("heading").map((node) => node.textContent)).toEqual(["Addressed1", "Unplaced1"]);
    expect(threadListGroup(addressed)).toBe("addressed");
    expect(threadCounts([lost, addressed])).toEqual({ unsent: 0, open: 2, all: 2 });
    const group = screen.getByRole("region", { name: "Addressed" });
    const fixed = within(group);
    expect(fixed.getByText("Addressed in rev 2").getAttribute("aria-hidden")).toBe("true");
    expect(fixed.getByText("Addressed in revision 2").className).toBe("sr-only");
    expect(group.querySelector('[class*="warning"], .lucide-unlink')).toBeNull();
    expect(group.querySelector(".lucide-check")).toBeTruthy();
    expect(fixed.getByRole("link", { name: "revision 1" }).getAttribute("href")).toBe(
      `/r/${id}?rev=1&tab=comments&thread=${id}#thread-${id}`,
    );
    for (const text of ["Seed", "A synthetic comment", "Fixed", "Rewrote this paragraph."])
      expect(fixed.getByText(text)).toBeTruthy();
    const warning = screen.getByText(/^The block this comment was on is gone/);
    expect(warning.closest(".bg-warning-bg")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Unplaced" }).contains(warning)).toBe(true);
  },
);

test("the revision's placement alone decides Addressed, even with a Fixed reply visible", () => {
  const { addressedIn: _, ...late } = addressed;
  const declining: ThreadView = {
    ...late,
    id: "declined",
    comments: [
      ...late.comments,
      { id: "later", author: "agent", body: "Leaving this alone.", outcome: "declined", sent: false, sentOn: null },
    ],
  };
  const ambiguous: ThreadView = { ...late, id: "ambiguous", placement: { status: "unplaced", reason: "ambiguous" } };
  const list = (revision: number, threads: ThreadView[]) => (
    <ThreadList reviewId={id} revision={revision} threads={threads} changedBlocks={[]} onResume={vi.fn()} />
  );
  const view = mount(list(2, [late, declining, ambiguous]));
  expect(screen.queryByRole("region", { name: "Addressed" })).toBeNull();
  expect(screen.getAllByText(/^The block this comment was on is gone/)).toHaveLength(2);
  expect(screen.getByText(/^The quoted text now appears more than once/)).toBeTruthy();
  view.rerender(
    <QueryClientProvider client={client}>
      {list(3, [{ ...late, addressedIn: 3 }, declining, ambiguous])}
    </QueryClientProvider>,
  );
  expect(screen.getByText("Addressed in rev 3")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Unplaced" })).getAllByRole("article")).toHaveLength(2);
  view.rerender(
    <QueryClientProvider client={client}>{list(1, [{ ...late, placement: base.placement }])}</QueryClientProvider>,
  );
  expect(screen.queryByText(/Addressed in/)).toBeNull();
  expect(screen.getByText("Fixed")).toBeTruthy();
});

test.each(["lines", "source-lines"] as const)(
  "addressed %s show the old lines as text on all card surfaces",
  (kind) => {
    const old = '<img src=x onerror="evil()">';
    const target: Target = {
      kind,
      path: "garden.ts",
      side: "new",
      start: 1,
      end: 1,
      lines: [old],
      before: [],
      after: [],
    };
    const { container } = mount(
      (["reading", "comments", "diff"] as const).map((surface) => (
        <ThreadCard
          key={surface}
          surface={surface}
          reviewId={id}
          revision={3}
          changedBlocks={[]}
          thread={{ ...addressed, id: surface, target }}
        />
      )),
    );
    expect(screen.getAllByText("Addressed in rev 2")).toHaveLength(3);
    expect(screen.getAllByText(old, { selector: "pre" })).toHaveLength(3);
    expect(container.querySelector("img")).toBeNull();
  },
);

const reasons: [UnplacedReason, string][] = [
  ["block-gone", "The block this comment was on is gone."],
  ["ambiguous", "The quoted text now appears more than once."],
  ["topic-gone", "The topic this comment was on is gone."],
  ["file-gone", "The file this comment was on is no longer in the diff."],
  ["lines-gone", "The lines this comment was on are gone."],
  ["not-placed", "This comment has no place in this revision."],
];
test.each(reasons)("unplaced %s explains its reason and links only across revisions", (reason, sentence) => {
  const thread: ThreadView = { ...base, placement: { status: "unplaced", reason } };
  const view = mount(card(thread));
  expect(
    screen.getByText(
      (_, element) => element?.tagName === "SPAN" && element.textContent === `${sentence} Made on revision 1.`,
    ),
  ).toBeTruthy();
  const href = screen.getByRole("link", { name: "revision 1" }).getAttribute("href");
  expect(href).toBe(`/r/${id}?rev=1&tab=comments&thread=${id}#thread-${id}`);
  view.unmount();
  mount(<ThreadCard reviewId={id} revision={1} thread={thread} changedBlocks={[]} />);
  expect(screen.getByText(sentence)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
test("a question thread unplaced with block-gone says No longer asked", () => {
  mount(
    card({
      ...base,
      target: { kind: "question", path: "garden.json", questionId: "season" },
      placement: { status: "unplaced", reason: "block-gone" },
      comments: base.comments.map((comment) => ({ ...comment, answer: { choices: [] } })),
    }),
  );
  expect(screen.getByText(/^No longer asked\b/)).toBeTruthy();
});
test("Comments groups follow place order, retain state badges, hide empties and keep drafts first", () => {
  const threads: ThreadView[] = (["resolved", "open", "answered", "sent"] as const).map((state, index) => ({
    ...base,
    id: `thread-${index}`,
    state,
  }));
  threads.push({ ...base, id: "unsent", comments: base.comments.map((comment) => ({ ...comment, sent: false })) });
  threads.push({ ...base, id: "unplaced", state: "resolved", placement: { status: "unplaced", reason: "block-gone" } });
  threads.push({ ...base, id: "review", placement: { status: "placed", location: { kind: "review" } } });
  threads.push({
    ...base,
    id: "topic",
    placement: { status: "placed", location: { kind: "topic", slug: "garden", part: "title", start: 0, end: 4 } },
  });
  threads.push({
    ...base,
    id: "doc",
    placement: {
      status: "placed",
      location: { kind: "doc-span", path: "garden.md", blockId: "doc-11111111-11111111", start: 0, end: 4 },
    },
  });
  threads.push({ ...base, id: "file", placement: { status: "placed", location: { kind: "file", path: "garden.ts" } } });
  const writeup: RevisionView["writeup"] = {
    sections: [
      { key: "overview", topic: null, label: "Overview", blocks: [] },
      { key: "t-garden-body", topic: "garden", label: "Garden", blocks: [] },
    ],
  };
  saveDraft(draftKey(id, { kind: "review" }), "Review draft");
  const view = mount(
    <ThreadList
      reviewId={id}
      revision={2}
      threads={threads}
      changedBlocks={[]}
      writeup={writeup}
      topics={[{ slug: "garden", title: "Garden", importance: 1, summary: "" }]}
      search={{ rev: 2, tab: "comments" }}
      onResume={() => {}}
    />,
  );
  expect(screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent)).toEqual([
    "Unsaved comments1",
    "Whole review1",
    "Writeup · Overview5",
    "Topic 01 · Garden1",
    "garden.md1",
    "garden.ts1",
    "Unplaced1",
  ]);
  const overview = within(screen.getByRole("region", { name: "Writeup · Overview" }));
  for (const state of ["Resolved", "Open", "Answered", "Sent", "Unsent"])
    expect(overview.getByText(state)).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Topic 01 · Garden" }))
      .getByRole("link", { name: "Show in place" })
      .getAttribute("href"),
  ).toBe(`/r/${id}?rev=2&tab=writeup#thread-topic`);
  view.unmount();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  mount(<ThreadList reviewId={id} revision={2} threads={[]} changedBlocks={[]} onResume={() => {}} />);
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Hide resolved" })).toBeNull();
  expect(screen.getByText("No comments yet.")).toBeTruthy();
  expect(screen.queryByText("Select text to comment.")).toBeNull();
  expect(
    screen.getByText("Pick a paragraph or select text in the writeup or a doc, or click a line in the diff."),
  ).toBeTruthy();
});
test.each(["review-12345678", "overview-12345678"])(
  "Comments change markers link to the visible target for %s",
  (blockId) => {
    const thread: ThreadView = {
      ...base,
      state: "answered",
      target: { ...target, blockId },
      placement: { status: "placed", location: { kind: "writeup-span", blockId, start: 0, end: 4 } },
      comments: [
        ...base.comments,
        {
          id: "22222222-2222-4222-8222-222222222222",
          author: "agent",
          body: "A synthetic reply",
          sent: false,
          sentOn: null,
        },
      ],
    };
    mount(
      <ThreadList
        reviewId={id}
        revision={3}
        threads={[thread]}
        changedBlocks={[{ blockId, revision: 3 }]}
        search={{ rev: 3, tab: "comments" }}
        onResume={() => {}}
      />,
    );
    const href = screen.getByRole("link", { name: "Changed in revision 3" }).getAttribute("href");
    expect(href).toContain("tab=writeup");
    if (blockId === "review-12345678") expect(href?.endsWith(`#thread-${thread.id}`)).toBe(true);
    else expect(href).toBe(`/r/${id}?rev=3&tab=writeup#block-${blockId}`);
    expect(document.querySelector('a[href*="#block-review-"]')).toBeNull();
    expect(screen.queryByRole("link", { name: "Show in place" })).toBeNull();
  },
);

test("Hide resolved persists and keeps unsent and directly linked resolved threads visible", () => {
  const threads: ThreadView[] = [
    { ...base, id: "hidden", state: "resolved" },
    { ...base, id: "hidden-unplaced", state: "resolved", placement: { status: "unplaced", reason: "block-gone" } },
    { ...base, id: "linked", state: "resolved" },
    {
      ...base,
      id: "unsent",
      state: "resolved",
      comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })),
    },
    { ...base, id: "open" },
  ];
  const list = (
    <ThreadList
      reviewId={id}
      revision={2}
      threads={threads}
      changedBlocks={[]}
      search={{ thread: "linked" }}
      onResume={() => {}}
    />
  );
  const view = mount(list);
  expect(screen.getAllByRole("article")).toHaveLength(5);
  expect(screen.queryByText(/hidden$/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
  expect(screen.getAllByRole("article").map((card) => card.id)).toEqual([
    "thread-linked",
    "thread-unsent",
    "thread-open",
  ]);
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Writeup · Overview3");
  expect(screen.queryByRole("region", { name: "Unplaced" })).toBeNull();
  expect(screen.getByText("2 hidden")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(layoutKey) ?? "{}").hideResolved).toBe(true);
  expect(createLayoutStore().getSnapshot().hideResolved).toBe(true);
  view.unmount();
  mount(list);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Hide resolved" }).checked).toBe(true);
  expect(screen.getAllByRole("article")).toHaveLength(3);
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
  expect(screen.getAllByRole("article")).toHaveLength(5);
  expect(screen.queryByText("2 hidden")).toBeNull();
});
test.each([1280, 390])(
  "Resolve follows Comments order across groups even if Hide resolved removes the whole group at %i px",
  async (size) => {
    width = size;
    const whole: ThreadView = {
      ...base,
      id: "whole",
      target: { kind: "review" },
      placement: { status: "placed", location: { kind: "review" } },
    };
    const question: ThreadView = {
      ...base,
      id: "question",
      target: { kind: "question", path: "garden.json", questionId: "season" },
      placement: { status: "placed", location: { kind: "question", path: "garden.json", questionId: "season" } },
    };
    const items = (threads: ThreadView[]) => (
      <ThreadList reviewId={id} revision={2} threads={threads} changedBlocks={[]} onResume={vi.fn()} />
    );
    const threads = [addressed, question, whole];
    client.setQueryData(["revision", id, 2], { threads });
    const view = mount(items(threads));
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const resolve = (label: string) =>
      within(screen.getByRole("region", { name: label })).getByRole("button", { name: "Resolve" });
    fireEvent.click(resolve("Whole review"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.rerender(
      <QueryClientProvider client={client}>
        {items([addressed, question, { ...whole, state: "resolved" }])}
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("region", { name: "Whole review" })).toBeNull();
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    await act(async () => pending.resolve(new Response(null, { status: 204 })));
    expect(document.activeElement?.id).toBe("thread-question");
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(screen.getByText("Thread resolved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/threads/whole/reopen",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(screen.queryByText("Thread resolved")).toBeNull();
    expect(document.activeElement?.id).toBe("thread-question");
    fireEvent.click(resolve("Questions"));
    await waitFor(() => expect(document.activeElement?.id).toBe(`thread-${id}`));
    const surface = resolve("Addressed").closest("[data-thread-surface]");
    fireEvent.click(resolve("Addressed"));
    await waitFor(() => expect(document.activeElement).toBe(surface));
  },
);

test("inline Resolve uses the cached revision for resolved and reopened cards before React commits", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  mount(
    <div data-thread-surface tabIndex={-1}>
      {card()}
      {card({ ...base, id: "middle" })}
      {card({ ...base, id: "last", state: "resolved" })}
    </div>,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  client.setQueryData(["revision", id, 2], {
    threads: [
      { ...base, state: "resolved" },
      { ...base, id: "middle", state: "resolved" },
      { ...base, id: "last" },
    ],
  });
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(document.activeElement?.id).toBe("thread-last");
});

test("Resolve leaves focus in place if its revision has left the cache", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const threads = [base, { ...base, id: "next" }];
  client.setQueryData(["revision", id, 2], { threads });
  mount(
    <div data-thread-surface tabIndex={-1}>
      {card(base)}
      {card(threads[1])}
    </div>,
  );
  const first = screen.getAllByRole("article")[0] as HTMLElement;
  act(() => first.focus());
  fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
  client.removeQueries({ queryKey: ["revision", id, 2] });
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(screen.getByText("Thread resolved")).toBeTruthy();
  expect(document.activeElement?.id).toBe(first.id);
});

test("a removed Resolve card resumes after its nearest surviving earlier neighbour", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const list = (ids: string[]) => (
    <div data-thread-surface tabIndex={-1}>
      {ids.map((key) => (
        <ThreadCard key={key} reviewId={id} revision={2} thread={{ ...base, id: key }} changedBlocks={[]} />
      ))}
    </div>
  );
  const view = mount(list(["earlier", "gone", "current", "last"]));
  fireEvent.click(screen.getAllByRole("button", { name: "Resolve" })[2] as HTMLElement);
  const remaining = ["earlier", "new", "last"];
  client.setQueryData(["revision", id, 2], { threads: remaining.map((key) => ({ ...base, id: key })) });
  view.rerender(<QueryClientProvider client={client}>{list(remaining)}</QueryClientProvider>);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(document.activeElement?.id).toBe("thread-new");
});

test.each(["success", "failure", "removal", "text field", "newer Resolve"])(
  "Resolve waits through two interrupted revision reads (%s)",
  async (ending) => {
    const queryKey = ["revision", id, 2];
    const threads = ["first", "second", "last"].map((key) => ({ ...base, id: key }));
    client.setQueryData(queryKey, { threads });
    const reads: PromiseWithResolvers<{ threads: ThreadView[] }>[] = [];
    const observer = new QueryObserver(client, {
      queryKey,
      staleTime: Infinity,
      queryFn: () => {
        const read = Promise.withResolvers<{ threads: ThreadView[] }>();
        reads.push(read);
        return read.promise;
      },
    });
    onTestFinished(observer.subscribe(() => {}));
    mount(
      <div data-thread-surface tabIndex={-1}>
        {threads.map((thread) => (
          <ThreadCard key={thread.id} reviewId={id} revision={2} thread={thread} changedBlocks={[]} />
        ))}
      </div>,
    );
    const [first, second] = screen.getAllByRole("button", { name: "Resolve" });
    if (!first || !second) throw new Error("Missing Resolve buttons");
    const start = first.closest("article") as HTMLElement;
    act(() => start.focus());
    await act(async () => {
      fireEvent.click(first);
    });
    expect(reads).toHaveLength(1);
    // Let each invalidation adopt the next read before interrupting that one too.
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        void client.invalidateQueries({ queryKey });
      });
    }
    expect(reads).toHaveLength(3);
    expect(client.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
    expect(screen.getByText("Thread resolved")).toBeTruthy();
    expect.soft(document.activeElement?.id).toBe("thread-first");

    const later = Promise.withResolvers<Response>();
    if (ending === "text field") {
      const editor = render(<textarea />);
      act(() => screen.getByRole("textbox").focus());
      editor.unmount();
    } else if (ending === "newer Resolve") {
      fetchMock.mockReturnValueOnce(later.promise);
      act(() => second.focus());
      act(() => {
        fireEvent.click(second);
        second.blur();
      });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    }
    const latest = reads[2] as (typeof reads)[number];
    const refreshed = threads.map(
      (thread): ThreadView => (thread.id === "last" ? thread : { ...thread, state: "resolved" }),
    );
    await act(async () => {
      if (ending === "removal") client.removeQueries({ queryKey });
      else if (ending === "failure") latest.reject(new Error("Revision unavailable"));
      else latest.resolve({ threads: refreshed });
    });
    expect(client.getQueryCache().hasListeners()).toBe(false);
    if (ending === "success") expect(document.activeElement?.id).toBe("thread-last");
    else if (ending === "failure") {
      expect(client.getQueryState(queryKey)).toMatchObject({ status: "error", fetchStatus: "idle" });
      expect(document.activeElement?.id).toBe("thread-second");
    } else if (ending === "removal") expect(document.activeElement?.id).toBe(start.id);
    else expect(document.activeElement === document.body).toBe(true);
    if (ending === "newer Resolve") {
      await act(async () => later.resolve(new Response(null, { status: 204 })));
      await act(async () => reads[3]?.resolve({ threads: refreshed }));
      expect(document.activeElement?.id).toBe("thread-last");
      expect(client.getQueryCache().hasListeners()).toBe(false);
    }
  },
);

test("Resolve reads each eligible id before checking the next thread", async () => {
  const reads: string[] = [];
  const threads = ["next", "last"].map((key) => ({
    ...base,
    get state() {
      reads.push(`state ${key}`);
      return base.state;
    },
    get id() {
      reads.push(`id ${key}`);
      return key;
    },
  }));
  client.setQueryData(["revision", id, 2], { threads });
  mount(
    <div data-thread-surface tabIndex={-1}>
      {card()}
      {card({ ...base, id: "next" })}
      {card({ ...base, id: "last" })}
    </div>,
  );
  reads.length = 0;
  fireEvent.click(screen.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
  await screen.findByText("Thread resolved");
  expect(document.activeElement?.id).toBe("thread-next");
  expect(reads).toContain("id next");
  expect(reads.indexOf("id next")).toBeLessThan(reads.indexOf("state last"));
});

function hideResolvedList(threads: ThreadView[]) {
  const list = (items: ThreadView[]) => (
    <ThreadList reviewId={id} revision={2} threads={items} changedBlocks={[]} onResume={vi.fn()} />
  );
  client.setQueryData(["revision", id, 2], { threads });
  const view = mount(list(threads));
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
  return (items: ThreadView[]) => {
    client.setQueryData(["revision", id, 2], { threads: items });
    view.rerender(<QueryClientProvider client={client}>{list(items)}</QueryClientProvider>);
  };
}

test.each([true, false])(
  "Resolve never jumps back to a reopened hidden card (later card survives=%s)",
  async (later) => {
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const earlier = { ...base, id: "earlier" };
    const current = { ...base, id: "current" };
    const next = { ...base, id: "next" };
    const update = hideResolvedList([{ ...earlier, state: "resolved" }, current, next]);
    const first = screen.getAllByRole("article")[0] as HTMLElement;
    expect(first.id).toBe("thread-current");
    const surface = first.closest("[data-thread-surface]");
    fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
    update([earlier, { ...current, state: "resolved" }, { ...next, state: later ? "sent" : "resolved" }]);
    expect(first.isConnected).toBe(false);
    await act(async () => pending.resolve(new Response(null, { status: 204 })));
    expect(document.activeElement?.id).toBe(later ? "thread-next" : "");
    if (!later) expect(document.activeElement).toBe(surface);
  },
);

test.each(["older", "newer"])(
  "only the newest Resolve moves focus when the %s request finishes first",
  async (first) => {
    const older = Promise.withResolvers<Response>();
    const newer = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const threads = ["first", "second", "last"].map((key) => ({ ...base, id: key }));
    const update = hideResolvedList(threads);
    const buttons = screen.getAllByRole("button", { name: "Resolve" });
    for (const index of [1, 0]) {
      const button = buttons[index] as HTMLElement;
      act(() => button.focus());
      act(() => {
        fireEvent.click(button);
        button.blur();
      });
    }
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(document.activeElement === document.body).toBe(true);
    const resolved = new Set<string>();
    const finish = async (request: typeof older) => {
      resolved.add(request === older ? "second" : "first");
      update(threads.map((thread) => (resolved.has(thread.id) ? { ...thread, state: "resolved" } : thread)));
      await act(async () => request.resolve(new Response(null, { status: 204 })));
      expect(screen.getByText("Thread resolved")).toBeTruthy();
    };
    await finish(first === "older" ? older : newer);
    expect.soft(document.activeElement?.id).toBe(first === "older" ? "" : "thread-last");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await finish(first === "older" ? newer : older);
    expect(document.activeElement?.id).toBe("thread-last");
  },
);

test.each(["comments", "diff"] as const)("a late Resolve leaves a new reply focused in %s", async (surface) => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const threads = [base, { ...base, id: "next" }];
  client.setQueryData(["revision", id, 2], { threads });
  mount(
    <div data-thread-surface tabIndex={-1} className={surface === "diff" ? "em-diff-pane" : undefined}>
      {threads.map((thread) => (
        <ThreadCard key={thread.id} reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface={surface} />
      ))}
    </div>,
  );
  const [first, next] = screen.getAllByRole("article");
  if (!first || !next) throw new Error("Missing cards");
  act(() => first.focus());
  fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
  fireEvent.click(within(next).getByRole("button", { name: "Reply" }));
  const field = within(next).getByRole("textbox");
  fireEvent.change(field, { target: { value: "A follow-up" } });
  expect(document.activeElement).toBe(field);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("Thread resolved");
  expect(document.activeElement).toBe(field);
});

test("a late Resolve leaves a reply in the same card focused and r keeps typing", async () => {
  client.setQueryDefaults(["settings"], { enabled: false });
  client.setQueryData(["revision", id, 2], { threads: [base, { ...base, id: "next" }] });
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  mount(
    <CommentSurface>
      <ShortcutProvider>
        <div data-thread-surface tabIndex={-1}>
          {card()}
          {card({ ...base, id: "next" })}
        </div>
      </ShortcutProvider>
    </CommentSurface>,
  );
  const first = screen.getAllByRole("article")[0];
  if (!first) throw new Error("Missing card");
  fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
  fireEvent.click(within(first).getByRole("button", { name: "Reply" }));
  const field = within(first).getByRole("textbox");
  fireEvent.change(field, { target: { value: "A follow-up" } });
  expect(document.activeElement).toBe(field);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("Thread resolved");
  expect(document.activeElement === field).toBe(true);
  expect(scroll).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(document.activeElement ?? document.body, { key: "r" })).toBe(true);
  expect(fetchMock).toHaveBeenCalledOnce();
});

test.each(["textarea", "input", "contenteditable"])(
  "Resolve remembers a focused %s even after the field disappears",
  async (kind) => {
    client.setQueryData(["revision", id, 2], { threads: [base, { ...base, id: "next" }] });
    const pending = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    mount(
      <div data-thread-surface tabIndex={-1}>
        {card()}
        {card({ ...base, id: "next" })}
      </div>,
    );
    const editor = render(
      kind === "contenteditable" ? <div contentEditable /> : kind === "input" ? <input /> : <textarea />,
    );
    const field = editor.container.firstElementChild;
    if (!(field instanceof HTMLElement)) throw new Error("Missing field");
    fireEvent.click(screen.getAllByRole("button", { name: "Resolve" })[0] as HTMLElement);
    act(() => field.focus());
    expect(document.activeElement).toBe(field);
    editor.unmount();
    expect(document.activeElement === document.body).toBe(true);
    await act(async () => pending.resolve(new Response(null, { status: 204 })));
    await screen.findByText("Thread resolved");
    expect(document.activeElement === document.body).toBe(true);
  },
);

test("Resolve and r cannot repeat the write between the server answer and the revision refetch", async () => {
  client.setQueryDefaults(["settings"], { enabled: false });
  const queryKey = ["revision", id, 2];
  client.setQueryData(queryKey, { threads: [base] });
  const read = Promise.withResolvers<{ threads: ThreadView[] }>();
  const observer = new QueryObserver(client, { queryKey, queryFn: () => read.promise, staleTime: Infinity });
  onTestFinished(observer.subscribe(() => {}));
  const answer = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(answer.promise);
  mount(
    <CommentSurface>
      <ShortcutProvider>{card()}</ShortcutProvider>
    </CommentSurface>,
  );
  const article = screen.getByRole("article");
  const resolve = screen.getByRole("button", { name: "Resolve" });
  fireEvent.click(resolve);
  await waitFor(() => expect(resolve.hasAttribute("disabled")).toBe(true));
  await act(async () => answer.resolve(new Response(null, { status: 204 })));
  expect(client.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
  act(() => article.focus());
  await act(async () => {
    fireEvent.click(resolve);
  });
  expect.soft(fetchMock).toHaveBeenCalledOnce();
  await act(async () => {
    fireEvent.keyDown(article, { key: "r" });
  });
  expect.soft(fetchMock).toHaveBeenCalledOnce();
  expect(resolve.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText("Thread resolved")).toBeNull();
  await act(async () => read.resolve({ threads: [{ ...base, state: "resolved" }] }));
  expect(screen.getByText("Thread resolved")).toBeTruthy();
});

test("a pending Resolve also disables the other pane's copy of that thread and its key", async () => {
  client.setQueryDefaults(["settings"], { enabled: false });
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  mount(
    <CommentSurface>
      <ShortcutProvider>
        <ThreadCard reviewId={id} revision={2} thread={base} changedBlocks={[]} surface="diff" />
        <ThreadCard reviewId={id} revision={2} thread={base} changedBlocks={[]} surface="comments" />
      </ShortcutProvider>
    </CommentSurface>,
  );
  const [first, second] = screen.getAllByRole("button", { name: "Resolve" });
  if (!first || !second) throw new Error("Missing thread copies");
  fireEvent.click(first);
  const other = second.closest("article");
  if (!other) throw new Error("Missing card");
  act(() => other.focus());
  await waitFor(() => expect(second.hasAttribute("disabled")).toBe(true));
  expect(second.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(fireEvent.keyDown(other, { key: "r" })).toBe(true);
  expect(fetchMock).toHaveBeenCalledOnce();
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await waitFor(() => expect(second.hasAttribute("disabled")).toBe(false));
});

test.each(["Edit", "Reply"])("Resolve waits for a pending %s on that thread", async (action) => {
  client.setQueryDefaults(["settings"], { enabled: false });
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const draft = { id: "draft", author: "user", body: "First draft", sent: false, sentOn: null } as const;
  mount(
    <CommentSurface>
      <ShortcutProvider>{card({ ...base, comments: [...base.comments, draft] })}</ShortcutProvider>
    </CommentSurface>,
  );
  fireEvent.click(screen.getByRole("button", { name: action }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "A new question" } });
  fireEvent.click(screen.getByRole("button", { name: action === "Edit" ? "Save changes" : "Save comment" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  const article = screen.getByRole("article");
  act(() => article.focus());
  expect(fireEvent.keyDown(article, { key: "r" })).toBe(true);
  const resolve = screen.getByRole("button", { name: "Resolve" });
  expect(resolve.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(resolve.hasAttribute("disabled")).toBe(true);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await waitFor(() => expect(resolve.hasAttribute("disabled")).toBe(false));
  expect(fetchMock).toHaveBeenCalledOnce();
});

test("a focused question inside a sheet gets only Resolve, and no key while locked or editing", async () => {
  client.setQueryDefaults(["settings"], { enabled: false });
  const question: ThreadView = { ...base, target: { kind: "question", path: "garden.json", questionId: "season" } };
  const content = (waiting: boolean) => (
    <QueryClientProvider client={client}>
      <CommentSurface>
        <ShortcutProvider>
          <AnswerControls value={{ waiting }}>
            <div role="dialog" aria-label="Comments" tabIndex={-1}>
              {card(question)}
            </div>
          </AnswerControls>
        </ShortcutProvider>
      </CommentSurface>
    </QueryClientProvider>
  );
  const view = render(content(true));
  const article = screen.getByRole("article");
  const resolve = screen.getByRole("button", { name: "Resolve" });
  act(() => article.focus());
  expect(resolve.hasAttribute("disabled")).toBe(true);
  expect(resolve.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(fireEvent.keyDown(article, { key: "r" })).toBe(true);
  view.rerender(content(false));
  expect(resolve.getAttribute("aria-keyshortcuts")).toBe("R");
  expect(fireEvent.keyDown(article, { key: "?", shiftKey: true })).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  const field = screen.getByRole("textbox");
  expect(fireEvent.keyDown(field, { key: "r" })).toBe(true);
  act(() => resolve.focus());
  expect(fireEvent.keyDown(resolve, { key: "r" })).toBe(false);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
});

test.each([true, false])("a second Resolve cannot race the old toast (card Reopen=%s)", async (reopen) => {
  const view = mount(card());
  fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
  await screen.findByText("Thread resolved");
  // The next action can come from another copy of the card.
  const show = (state: ThreadView["state"]) =>
    view.rerender(
      <QueryClientProvider client={client}>
        <ThreadCard
          key="other"
          reviewId={id}
          revision={2}
          thread={{ ...base, state }}
          changedBlocks={[]}
          surface="diff"
        />
      </QueryClientProvider>,
    );
  const toast = within(screen.getByRole("status"));
  const actions = () => within(screen.getByRole("article"));
  if (reopen) {
    show("resolved");
    fireEvent.click(actions().getByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect.soft(toast.queryByText("Thread resolved") === null).toBe(true);
  }
  show("open");
  const resolve = actions().getByRole("button", { name: "Resolve" });
  await waitFor(() => expect(resolve.hasAttribute("disabled")).toBe(false));
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  fireEvent.click(resolve);
  const stale = toast.queryByRole("button", { name: "Reopen" });
  if (stale) fireEvent.click(stale);
  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
    (reopen ? ["resolve", "reopen", "resolve"] : ["resolve", "resolve"]).map(
      (action) => `/api/v1/threads/${id}/${action}`,
    ),
  );
  expect(stale === null).toBe(true);
  expect(toast.getByText("Thread resolved")).toBeTruthy();
});

test.each(["reply", "reopen"])("toast Reopen skips only a duplicate while a %s is pending", async (action) => {
  mount(card());
  fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
  await screen.findByText("Thread resolved");
  const pending = Promise.withResolvers<void>();
  const path = `/api/v1/threads/${id}`;
  const write = client.getMutationCache().build(client, { mutationFn: (_: { path: string }) => pending.promise });
  const running = write.execute({ path: `${path}/${action === "reply" ? "comments" : "reopen"}` });
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "not_found", message: "Could not reopen." } }, { status: 404 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
  await act(async () => {
    pending.resolve();
    await running;
  });
  expect(fetchMock).toHaveBeenCalledTimes(action === "reply" ? 2 : 1);
  if (action === "reply") {
    expect(fetchMock).toHaveBeenLastCalledWith(`${path}/reopen`, expect.objectContaining({ method: "POST" }));
    const toast = screen.getByRole("status");
    await within(toast).findByText("Could not reopen.");
    expect(toast.querySelector("svg")?.classList.contains("text-(--red-400)")).toBe(true);
  }
});

test("Reopen from a toast reports a failed write, while Reopen on a card stays put without a toast", async () => {
  const threads: ThreadView[] = [base, { ...base, id: "done", state: "resolved" }, { ...addressed, id: "fixed" }];
  client.setQueryData(["revision", id, 2], { threads });
  mount(<ThreadList reviewId={id} revision={2} threads={threads} changedBlocks={[]} onResume={vi.fn()} />);
  const first = screen.getAllByRole("article")[0] as HTMLElement;
  act(() => first.focus());
  fireEvent.click(within(first).getByRole("button", { name: "Resolve" }));
  await screen.findByText("Thread resolved");
  expect(document.activeElement).toBe(screen.getAllByRole("article")[2]);
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { code: "stale_revision", message: "stale" } }, { status: 409 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
  const toast = within(screen.getByRole("status"));
  await toast.findByText("This page is out of date. Reload to see the newest revision.");
  fireEvent.click(toast.getByRole("button", { name: "Dismiss" }));
  fireEvent.click(screen.getByRole("button", { name: "Expand thread" }));
  const done = screen.getAllByRole("article")[1] as HTMLElement;
  act(() => done.focus());
  fireEvent.click(within(done).getByRole("button", { name: "Reopen" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/threads/done/reopen", expect.objectContaining({ method: "POST" })),
  );
  expect(document.activeElement).toBe(done);
  expect(screen.getByRole("status").textContent).toBe("");
});

test("hiding every thread keeps the toolbar and distinguishes resolved threads from an empty review", () => {
  mount(
    <ThreadList
      reviewId={id}
      revision={2}
      threads={[{ ...base, state: "resolved" }]}
      changedBlocks={[]}
      onResume={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
  expect(screen.getByText("Every thread is resolved.")).toBeTruthy();
  expect(screen.getByText("1 hidden")).toBeTruthy();
  expect(screen.queryByText("No comments yet.")).toBeNull();
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.queryByRole("article")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Hide resolved" }));
  expect(screen.queryByText("Every thread is resolved.")).toBeNull();
  expect(screen.getByRole("article")).toBeTruthy();
});

test.each(["lines", "source-lines"] as const)(
  "%s code quotes show three lines only on the Comments surface, including collapsed cards",
  (kind) => {
    const target: Target = {
      kind,
      side: "new",
      path: "garden.ts",
      start: 1,
      end: 5,
      lines: ["one", "  two", "three", "four", "five"],
      before: [],
      after: [],
    };
    const thread = { ...base, target };
    const { container } = mount(
      <>
        <ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="comments" />
        <ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="reading" />
        <ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="diff" />
        <ThreadCard
          reviewId={id}
          revision={2}
          thread={{ ...thread, id: "resolved-code", state: "resolved" }}
          changedBlocks={[]}
          surface="comments"
        />
      </>,
    );
    const quotes = container.querySelectorAll("pre.em-thread-quote--code");
    expect(quotes).toHaveLength(2);
    for (const quote of quotes) expect(quote.textContent).toBe("one\n  two\nthree\n… 2 more lines");
    const collapsed = container.querySelector("[data-collapsed]");
    expect(collapsed?.querySelector(".em-thread-quote")).toBeTruthy();
    expect(collapsed?.querySelector(".em-thread__comments, .em-card__foot")).toBeNull();
    expect(container.querySelectorAll("[data-thread-card]:not([data-collapsed]) .em-thread-quote")).toHaveLength(1);
  },
);
test.each(
  [
    ["<script>evil()</script>", '<img src=x onerror="evil()">', '<a href="javascript:evil()">link</a>'],
    ["<b>raw HTML</b>", '<svg onload="evil()"></svg>', 'graph TD; A-->B; click A "javascript:evil()"'],
  ].flatMap((lines) => (["lines", "source-lines"] as const).map((kind) => ({ kind, lines }))),
)("hostile $kind quotes render only React text: $lines", ({ kind, lines }) => {
  const target: Target = { kind, side: "new", path: "garden.ts", start: 1, end: 3, lines, before: [], after: [] };
  const { container } = mount(
    <ThreadCard reviewId={id} revision={2} thread={{ ...base, target }} changedBlocks={[]} surface="comments" />,
  );
  expect(container.querySelector("pre")?.textContent).toBe(lines.join("\n"));
  const quote = container.querySelector("pre");
  expect(quote?.querySelector("*")).toBeNull();
  expect(container.querySelector('script, img, [onerror], [onload], [href^="javascript:"]')).toBeNull();
});

test.each([false, true])(
  "topic jumps use written cards and preserve the existing links for unwritten topics (phone=%s)",
  (phone) => {
    const writtenTopics = new Set(["garden"]);
    const search = { rev: 2, tab: "comments" as const };
    for (const part of ["title", "summary", undefined] as const) {
      for (const slug of ["garden", "soil", OTHER_TOPIC.slug, "missing"]) {
        const thread: ThreadView = {
          ...base,
          placement: {
            status: "placed",
            location: { kind: "topic", slug, ...(part ? { part, start: 0, end: 4 } : {}) },
          },
        };
        const href = threadPlaceLink(id, thread, search, { phone, hasDiff: true, writtenTopics });
        if (slug === "garden") expect(href).toBe(`/r/${id}?rev=2&tab=writeup#thread-${id}`);
        else expect(href).toBe(`/r/${id}?rev=2&tab=${phone ? "diff" : "comments"}#diff-thread-${id}`);
        expect(threadPlaceLink(id, thread, search, { phone, hasDiff: true })).toBe(
          `/r/${id}?rev=2&tab=${phone ? "diff" : "comments"}#diff-thread-${id}`,
        );
      }
    }
  },
);
const gardenDiffFile: RevisionView["files"][number] = {
  id,
  path: "garden.ts",
  oldPath: null,
  role: "diff",
  topic: "garden",
  order: 0,
  status: "added",
  mediaType: "text/plain",
  flag: null,
  hasOld: false,
  hasNew: true,
};

test.each([false, true].flatMap((phone) => (["title", undefined] as const).map((part) => ({ phone, part }))))(
  "only ranked written topics link to writeup cards (phone=$phone, part=$part)",
  ({ phone, part }) => {
    const slugs = [OTHER_TOPIC.slug, "missing", "garden"];
    const threads: ThreadView[] = slugs.map((slug) => ({
      ...base,
      id: slug,
      target: { kind: "topic", slug, ...(part ? { part, quote: "Seed", prefix: "", suffix: "" } : {}) },
      placement: { status: "placed", location: { kind: "topic", slug, ...(part ? { part, start: 0, end: 4 } : {}) } },
    }));
    const { container } = mount(
      <ThreadList
        reviewId={id}
        revision={2}
        threads={threads}
        changedBlocks={[]}
        topics={[
          { ...OTHER_TOPIC, importance: 3, summary: "" },
          { slug: "garden", title: "Garden", importance: 1, summary: "" },
        ]}
        writeup={{ sections: slugs.map((slug) => ({ key: `t-${slug}-body`, label: slug, topic: slug, blocks: [] })) }}
        files={[gardenDiffFile]}
        search={{ rev: 2, tab: "comments" }}
        phone={phone}
        onResume={() => {}}
      />,
    );
    for (const slug of slugs) {
      const card = container.querySelector(`[id="thread-${slug}"]`);
      expect(card).toBeTruthy();
      const href = within(card as HTMLElement)
        .getByRole("link", { name: "Show in place" })
        .getAttribute("href");
      expect(href).toBe(
        slug === "garden"
          ? `/r/${id}?rev=2&tab=writeup#thread-${slug}`
          : `/r/${id}?rev=2&tab=${phone ? "diff" : "comments"}#diff-thread-${slug}`,
      );
    }
  },
);

test.each([
  [null, `diff#diff-thread-${id}`],
  ["writeup", `writeup#thread-${id}`],
])("Show in place for a topic in an empty writeup uses the visible card when main is %s", (main, destination) => {
  const target = { kind: "topic", slug: "garden" } as const;
  mount(
    <ThreadList
      reviewId={id}
      revision={2}
      threads={[{ ...base, target, placement: { status: "placed", location: target } }]}
      changedBlocks={[]}
      main={main}
      writeupEmpty
      topics={[{ slug: "garden", title: "Garden", importance: 1, summary: "" }]}
      writeup={{ sections: [{ key: "t-garden-body", topic: "garden", label: "Garden", blocks: [] }] }}
      files={[gardenDiffFile]}
      search={{ rev: 2, tab: "comments" }}
      phone
      onResume={() => {}}
    />,
  );
  expect(screen.getByRole("link", { name: "Show in place" }).getAttribute("href")).toBe(
    `/r/${id}?rev=2&tab=${destination}`,
  );
});

test("Comments group headings and collapsed span quotes render hostile input verbatim as text", () => {
  const docPath = "<img src=x onerror=alert(1)>.md";
  const filePath = "<script>alert(1)</script>.ts";
  const title = 'javascript:alert(1) <a href="javascript:alert(1)">link</a>';
  const quote = "<script>alert(1)</script><img src=x onerror=alert(1)><iframe onload=alert(1)></iframe>";
  const threads: ThreadView[] = [
    {
      ...base,
      id: "doc",
      target: {
        kind: "doc-span",
        path: docPath,
        blockId: "doc-11111111-11111111",
        quote: "Seed",
        prefix: "",
        suffix: "",
      },
      placement: {
        status: "placed",
        location: { kind: "doc-span", path: docPath, blockId: "doc-11111111-11111111", start: 0, end: 4 },
      },
    },
    {
      ...base,
      id: "file",
      target: { kind: "file", path: filePath },
      placement: { status: "placed", location: { kind: "file", path: filePath } },
    },
    {
      ...base,
      id: "topic",
      target: { kind: "topic", slug: "garden" },
      placement: { status: "placed", location: { kind: "topic", slug: "garden" } },
    },
    { ...base, id: "collapsed", state: "resolved", target: { ...target, quote } },
  ];
  const { container } = mount(
    <ThreadList
      reviewId={id}
      revision={2}
      threads={threads}
      changedBlocks={[]}
      topics={[{ slug: "garden", title, importance: 1, summary: "" }]}
      onResume={() => {}}
    />,
  );
  for (const label of [docPath, filePath, `Topic 01 · ${title}`]) {
    const group = within(screen.getByRole("region", { name: label }));
    expect(group.getByRole("heading", { level: 2 }).textContent).toBe(`${label}1`);
  }
  const collapsed = container.querySelector("#thread-collapsed[data-collapsed]");
  expect(collapsed?.querySelector(".em-thread-quote")?.textContent).toBe(quote);
  expect(collapsed?.querySelector(".em-thread__comments, .em-card__foot")).toBeNull();
  expect(container.querySelector('script, img, iframe, [onerror], [onload], a[href^="javascript:"]')).toBeNull();
});

test.each([{ metaKey: true }, { ctrlKey: true }])(
  "composer saves with %j Enter, ignoring IME and ordinary Enter",
  async (modifier) => {
    const cancel = vi.fn();
    mount(<Composer reviewId={id} revision={2} target={target} onCancel={cancel} />);
    const input = screen.getByRole("textbox", { name: "Comment" });
    expect((screen.getByRole("button", { name: "Save comment" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "Please explain" } });
    fireEvent.keyDown(input, { key: "Enter", ...modifier, isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", ...modifier, keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", ...modifier });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(loadDraft(draftKey(id, target))).toBe(""));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(cancel).toHaveBeenCalledOnce();
  },
);
test("editing uses a bare editor and save label, and Cancel discards the edit", () => {
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Edit comment" });
  expect(input.getAttribute("placeholder")).toBeNull();
  expect(input.closest("form")?.querySelector(".em-card__head")).toBeNull();
  expect(input.closest("form")?.classList.contains("em-card")).toBe(false);
  expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "An edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(hasDraft(editDraftKey(id, id))).toBe(false);
  expect(screen.queryByRole("textbox")).toBeNull();
});
test.each([
  { phone: false, action: "Escape" },
  { phone: true, action: "Escape" },
  { phone: true, action: "Close" },
  { phone: true, action: "outside" },
])("dismissing an edit with $action preserves its draft (phone $phone)", async ({ phone, action }) => {
  width = phone ? 390 : 1280;
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Edit comment" });
  fireEvent.change(input, { target: { value: "Keep this edited text" } });
  if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
  else if (action === "Close") fireEvent.click(screen.getByRole("button", { name: "Close" }));
  else {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const overlay = document.querySelector(".bg-overlay");
    if (!overlay) throw new Error("Missing sheet overlay");
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.click(overlay);
  }
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(loadDraft(editDraftKey(id, id))).toBe("Keep this edited text");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit comment" }).value).toBe(
    "Keep this edited text",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(hasDraft(editDraftKey(id, id))).toBe(false);
});
test.each([
  { phone: false, action: "Escape" },
  { phone: true, action: "Escape" },
  { phone: true, action: "Close" },
  { phone: true, action: "outside" },
])("fix1 dismissing an unchanged edit with $action leaves no draft (phone $phone)", async ({ phone, action }) => {
  width = phone ? 390 : 1280;
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Edit comment" });
  expect(hasDraft(editDraftKey(id, id))).toBe(true);
  if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
  else if (action === "Close") fireEvent.click(screen.getByRole("button", { name: "Close" }));
  else {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const overlay = document.querySelector(".bg-overlay");
    if (!overlay) throw new Error("Missing sheet overlay");
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.click(overlay);
  }
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(hasDraft(editDraftKey(id, id))).toBe(false);
  expect(localStorage.getItem(editDraftKey(id, id))).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
test("fix1 dismissal compares an edit with the comment's current body", () => {
  const unsent = { ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) };
  const view = mount(card(unsent));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Edit comment" });
  fireEvent.change(input, { target: { value: "Updated body" } });
  view.rerender(
    <QueryClientProvider client={client}>
      {card({ ...unsent, comments: unsent.comments.map((comment) => ({ ...comment, body: "Updated body" })) })}
    </QueryClientProvider>,
  );
  fireEvent.keyDown(input, { key: "Escape" });
  expect(hasDraft(editDraftKey(id, id))).toBe(false);
});
test.each([
  ["Escape", "draft"],
  ["Escape", "baseline"],
  ["unmount", "draft"],
  ["unmount", "baseline"],
  ["microtask", "draft"],
  ["microtask", "baseline"],
])("%s leaves both stored keys intact before a queued %s event", async (when, changed) => {
  const unsent = { ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) };
  const view = mount(card(unsent));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const key = editDraftKey(id, id);
  const name = `recense.answer-baseline.v1.${key}`;
  const original = loadDraft(key);
  const baseline = localStorage.getItem(name);
  if (!baseline) throw new Error("Missing edit baseline");
  const write = () => {
    if (changed === "draft") localStorage.setItem(key, "Newer text");
    else localStorage.setItem(name, "Newer baseline");
  };
  if (when !== "microtask") write();
  if (when === "Escape") fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit comment" }), { key: "Escape" });
  else view.unmount();
  if (when === "microtask") write();
  await act(async () => {});
  expect(localStorage.getItem(key)).toBe(changed === "draft" ? "Newer text" : original);
  expect(localStorage.getItem(name)).toBe(changed === "baseline" ? "Newer baseline" : baseline);
  expect(loadDraft(key)).toBe(original);
});
test("Delete requires the dialog's danger action; Cancel and Escape do not delete", async () => {
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  for (const dismiss of ["Cancel", "Escape"]) {
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("alertdialog", { name: "Delete this comment?" });
    expect(within(dialog).getByText("It has not been sent yet. This cannot be undone.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    if (dismiss === "Cancel") fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    else fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();
  }
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const confirm = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" });
  expect(confirm.className).toContain("text-danger-fg");
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/comments/${id}`,
      expect.objectContaining({ method: "DELETE" }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});
test("closing the dialog after a failed delete returns focus to the Delete button", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  mount(card({ ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) }));
  const opener = screen.getByRole("button", { name: "Delete" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const dialog = within(screen.getByRole("alertdialog", { name: "Delete this comment?" }));
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "Delete" });
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm.disabled).toBe(true));
  await act(async () => pending.resolve(new Response(null, { status: 500 })));
  await dialog.findByRole("alert");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  // Radix restores focus on the next task after the dialog unmounts.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Delete");
  expect(document.activeElement).toBe(opener);
});
test("dismissing an edit closes both copies and an explicit claim resumes its text", async () => {
  const unsent = { ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) };
  mount(
    <>
      <section aria-label="Reading copy">{card(unsent)}</section>
      <section aria-label="Comments copy">
        <ThreadCard reviewId={id} revision={2} thread={unsent} changedBlocks={[]} surface="comments" />
      </section>
    </>,
  );
  const reading = within(screen.getByRole("region", { name: "Reading copy" }));
  fireEvent.click(reading.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Edit comment" });
  fireEvent.change(input, { target: { value: "Shared unsaved edit" } });
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(loadDraft(editDraftKey(id, id))).toBe("Shared unsaved edit");
  act(() => claimDraft(editDraftKey(id, id), "comments"));
  const resumed = within(screen.getByRole("region", { name: "Comments copy" })).getByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Edit comment" },
  );
  expect(resumed.value).toBe("Shared unsaved edit");
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
});
function PhoneComposer() {
  const [open, setOpen] = useState(true);
  return open && <Composer reviewId={id} revision={2} target={target} onCancel={() => setOpen(false)} />;
}
test.each(["Close", "Cancel", "Escape", "overlay"])(
  "phone opens a focused New comment sheet; %s keeps the draft",
  async (action) => {
    width = 390;
    const { container } = mount(<PhoneComposer />);
    const dialog = await screen.findByRole("dialog", { name: "New comment" });
    const input = within(dialog).getByRole("textbox", { name: "Comment" });
    expect(container.contains(dialog)).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(dialog.querySelector("kbd")).toBeNull();
    fireEvent.change(input, { target: { value: "Keep this phone draft" } });
    if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
    else if (action === "overlay") {
      // Radix installs its outside pointer listener after the opening event.
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      const overlay = document.querySelector(".bg-overlay");
      if (!overlay) throw new Error("Missing sheet overlay");
      fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
      fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse" });
      fireEvent.click(overlay);
    } else fireEvent.click(within(dialog).getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(loadDraft(draftKey(id, target))).toBe("Keep this phone draft");
  },
);
test.each(["MacIntel", "Linux x86_64"])("desktop keyboard hint follows %s", (platform) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  mount(<Composer reviewId={id} revision={2} target={target} />);
  expect(screen.getByText(platform === "MacIntel" ? "⌘↵" : "Ctrl ↵")).toBeTruthy();
});
test("comment limits clip without splitting a surrogate pair and mutation errors preserve text", async () => {
  fetchMock.mockResolvedValue(Response.json({ error: { code: "stale_revision", message: "stale" } }, { status: 409 }));
  mount(<Composer reviewId={id} revision={2} target={target} />);
  const input = screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: `${"a".repeat(LIMITS.commentBodyChars - 1)}🌱` } });
  expect(input.value.isWellFormed()).toBe(true);
  expect(input.value.length).toBeLessThanOrEqual(LIMITS.commentBodyChars);
  fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This page is out of date. Reload to see the newest revision.",
  );
  expect(loadDraft(draftKey(id, target))).toBe(input.value);
});
test.each([
  "<script>evil()</script>",
  '<img src=x onerror="evil()">',
  "[link](javascript:evil())",
  "<b>raw HTML</b>",
  '<svg onload="evil()"></svg>',
  'graph TD; A-->B; click A "javascript:evil()"',
])("hostile comment, quote and path remain text: %s", (hostile) => {
  const target: Target = {
    kind: "doc-span",
    blockId: "doc-12345678-12345678",
    quote: hostile,
    prefix: "",
    suffix: "",
    path: hostile,
  };
  const thread: ThreadView = {
    ...base,
    target,
    comments: [{ id, author: "user", sent: false, sentOn: null, body: hostile }],
  };
  const { container } = mount(
    <>
      {card(thread)}
      <Composer reviewId={id} revision={2} target={target} />
    </>,
  );
  expect(screen.getAllByText(hostile).length).toBeGreaterThanOrEqual(4);
  expect(container.querySelector('script, img, [onerror], [onload], a[href^="javascript:"], iframe')).toBeNull();
});
test("Comments shows a PDF page without a quote and links back to the page thread", () => {
  const target = { kind: "pdf-page", path: "plan.pdf", page: 3 } as const;
  const thread: ThreadView = { ...base, target, placement: { status: "placed", location: target } };
  const { container } = mount(
    <ThreadList reviewId={id} revision={2} threads={[thread]} changedBlocks={[]} onResume={() => {}} />,
  );
  expect(screen.getByText("plan.pdf · page 3")).toBeTruthy();
  expect(container.querySelector(".em-thread-quote")).toBeNull();
  expect(screen.getByRole("link", { name: /Show/ }).getAttribute("href")).toContain(
    `tab=docs&doc=plan.pdf&thread=${id}#thread-${id}`,
  );
});

test.each([
  ["block-gone", "The page this comment was on is no longer in the PDF."],
  ["file-gone", "The PDF this comment was on is no longer in this revision."],
] as const)("a PDF page explains %s", (reason, sentence) => {
  mount(
    card({
      ...base,
      createdOn: 2,
      target: { kind: "pdf-page", path: "plan.pdf", page: 3 },
      placement: { status: "unplaced", reason },
    }),
  );
  expect(screen.getByText(sentence)).toBeTruthy();
});

test("Show in place uses placement, preserves revision and encodes doc paths", () => {
  const path = "docs/a b#c.md";
  const options = { phone: false, hasDiff: false };
  for (const kind of ["doc-span", "html-span"] as const) {
    const thread: ThreadView = {
      ...base,
      placement: { status: "placed", location: { kind, path, blockId: "doc-12345678-12345678", start: 0, end: 4 } },
    };
    const url = new URL(threadPlaceLink(id, thread, { rev: 2, tab: "comments" }, options) ?? "", "http://localhost");
    expect(url.searchParams.get("doc")).toBe(path);
    expect(url.searchParams.get("tab")).toBe("docs");
    expect(url.searchParams.get("rev")).toBe("2");
    expect(url.searchParams.get("thread")).toBe(kind === "html-span" ? id : null);
    expect(url.hash).toBe(`#thread-${id}`);
  }
  expect(
    threadPlaceLink(id, { ...base, placement: { status: "placed", location: { kind: "review" } } }, {}, options),
  ).toBeUndefined();
});
test("singular counts include nouns and irregular verb agreement", () => {
  for (const noun of ["comment", "line", "doc", "file", "machine", "open thread"]) {
    expect(`${1} ${plural(1, noun)}`).toBe(`1 ${noun}`);
    expect(`${0} ${plural(0, noun)}`).toBe(`0 ${noun}s`);
    expect(`${2} ${plural(2, noun)}`).toBe(`2 ${noun}s`);
  }
  expect(plural(1, "needs", "need")).toBe("needs");
  expect(plural(2, "needs", "need")).toBe("need");
});

test.each(["Cancel", "Escape"].flatMap((action) => ["", " \n "].map((body) => ({ action, body }))))(
  "fix1 blank reply $action with $body removes its key and stays closed on remount",
  ({ action, body }) => {
    const view = mount(card());
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    const input = screen.getByRole("textbox", { name: "Reply" });
    if (body) fireEvent.change(input, { target: { value: body } });
    if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(hasDraft(draftKey(id, target, id))).toBe(false);
    view.unmount();
    mount(card());
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
  },
);
test("fix1 a persisted blank reply does not open on mount", () => {
  saveDraft(draftKey(id, target, id), " \n ");
  mount(card());
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
});
test("fix2 an open blank reply is released after a commit with no card", async () => {
  const view = mount(card());
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply" }));
  view.unmount();
  await act(async () => {});
  mount(card());
  expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();
});
test.each(["Cancel", "Escape"])("fix1 a blank new composer clears its draft on %s", (action) => {
  mount(<Composer reviewId={id} revision={2} target={target} onCancel={() => {}} />);
  const input = screen.getByRole("textbox", { name: "Comment" });
  fireEvent.change(input, { target: { value: " \n " } });
  if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
  else fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(hasDraft(draftKey(id, target))).toBe(false);
});
test("fix1 phone Escape calls Cancel exactly once", () => {
  width = 390;
  const cancel = vi.fn();
  mount(<Composer reviewId={id} revision={2} target={target} onCancel={cancel} />);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment" }), { key: "Escape" });
  expect(cancel).toHaveBeenCalledTimes(1);
});
test("fix1 Escape without Cancel passes through untouched", () => {
  const keydown = vi.fn();
  const { container } = mount(<Composer reviewId={id} revision={2} target={target} />);
  container.addEventListener("keydown", keydown);
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  fireEvent(screen.getByRole("textbox", { name: "Comment" }), event);
  expect(event.defaultPrevented).toBe(false);
  expect(keydown).toHaveBeenCalledOnce();
});
test.each(["Cancel", "Save comment"])("fix1 %s closes a resumed reply in every mounted copy", async (action) => {
  const view = mount(<ThreadCard reviewId={id} revision={2} thread={base} changedBlocks={[]} surface="diff" />);
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Reply" }), { target: { value: "Shared reply" } });
  mount(
    <>
      <ThreadCard reviewId={id} revision={2} thread={base} changedBlocks={[]} surface="comments" />
      <DraftList reviewId={id} onResume={(draft) => claimDraft(draft.key, "comments")} />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Resume" }));
  expect(view.container.querySelector("textarea")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: action }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull());
  expect(document.querySelectorAll("[data-composer-placeholder]")).toHaveLength(0);
  expect(screen.getAllByRole("button", { name: "Reply" })).toHaveLength(2);
  expect(loadDraft(draftKey(id, target, id))).toBe(action === "Cancel" ? "Shared reply" : "");
});
test.each([false, true])("fix1 resolved card expands for its edit draft or pending claim (claim=%s)", async (claim) => {
  const thread: ThreadView = {
    ...base,
    state: "resolved",
    comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })),
  };
  const key = editDraftKey(id, id);
  if (!claim) saveDraft(key, "Unsent edit draft");
  mount(<ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="comments" />);
  if (claim) {
    expect(screen.getByRole("button", { name: "Expand thread" })).toBeTruthy();
    act(() => {
      saveDraft(key, "Unsent edit draft");
      claimDraft(key, "comments");
    });
  }
  const editor = await screen.findByRole("textbox", { name: "Edit comment" });
  expect((editor as HTMLTextAreaElement).value).toBe("Unsent edit draft");
  if (claim) expect(document.activeElement).toBe(editor);
});
test.each(["reply", "edit"])("fix1 closing a phone %s sheet focuses its new action button", async (kind) => {
  width = 390;
  mount(
    card(
      kind === "reply"
        ? base
        : { ...base, comments: base.comments.map((comment) => ({ ...comment, sent: false, sentOn: null })) },
    ),
  );
  const name = kind === "reply" ? "Reply" : "Edit";
  const opener = screen.getByRole("button", { name });
  act(() => opener.focus());
  fireEvent.click(opener);
  const sheet = await screen.findByRole("dialog", { name: kind === "reply" ? "Reply" : "Edit comment" });
  fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name })));
});

function FocusReturnProbe({ generation = 0, copy = false }: { generation?: number; copy?: boolean }) {
  const action = useThreadActionFocus(id, id, "comments", "reply", false);
  return (
    <>
      <button type="button" key={generation} ref={action.ref}>
        Reply
      </button>
      {copy && (
        <button type="button" ref={action.ref}>
          Reply copy
        </button>
      )}
      <button type="button" onClick={() => action.returnFocus(true)}>
        Return after Save
      </button>
      <button type="button" onClick={() => action.returnFocus(false)}>
        Return after Cancel
      </button>
      <button
        type="button"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        Other action
      </button>
    </>
  );
}
test("fix3 a saved focus handoff ends at its first replacement and clears its timer", async () => {
  vi.useFakeTimers();
  const view = render(<FocusReturnProbe />);
  fireEvent.click(screen.getByRole("button", { name: "Return after Save" }));
  const first = screen.getByRole("button", { name: "Reply" });
  expect(document.activeElement).toBe(first);
  fireEvent.focusIn(first);
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => view.rerender(<FocusReturnProbe generation={1} />));
  expect(first.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reply" }));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => view.rerender(<FocusReturnProbe generation={2} />));
  expect(document.activeElement).toBe(document.body);
});
test("fix3 BODY is insufficient to restore when the last focused button is still connected", async () => {
  vi.useFakeTimers();
  const view = render(<FocusReturnProbe />);
  fireEvent.click(screen.getByRole("button", { name: "Return after Save" }));
  const first = screen.getByRole("button", { name: "Reply" });
  act(() => first.blur());
  await act(async () => view.rerender(<FocusReturnProbe copy />));
  expect(first.isConnected).toBe(true);
  expect(document.activeElement).toBe(document.body);
});
test.each([999, 1000])("fix3 a Save handoff is bounded at 1000 ms (replacement at %s ms)", async (elapsed) => {
  vi.useFakeTimers();
  const view = render(<FocusReturnProbe />);
  fireEvent.click(screen.getByRole("button", { name: "Return after Save" }));
  await act(async () => vi.advanceTimersByTimeAsync(elapsed));
  expect(vi.getTimerCount()).toBe(elapsed < 1000 ? 1 : 0);
  await act(async () => view.rerender(<FocusReturnProbe generation={1} />));
  expect(document.activeElement).toBe(elapsed < 1000 ? screen.getByRole("button", { name: "Reply" }) : document.body);
  expect(vi.getTimerCount()).toBe(0);
});
test.each(["pointer", "keyboard", "focus", "body focus", "navigation"])(
  "fix3 %s retires a Save handoff and clears its timer",
  async (event) => {
    vi.useFakeTimers();
    const view = render(<FocusReturnProbe />);
    fireEvent.click(screen.getByRole("button", { name: "Return after Save" }));
    const other = screen.getByRole("button", { name: "Other action" });
    if (event === "pointer") fireEvent.pointerDown(other);
    else if (event === "keyboard") fireEvent.keyDown(other, { key: "Escape" });
    else if (event === "focus") act(() => other.focus());
    else if (event === "body focus") fireEvent.focusIn(document.body);
    else cancelThreadActionFocus();
    expect(vi.getTimerCount()).toBe(0);
    act(() => (document.activeElement as HTMLElement).blur());
    await act(async () => view.rerender(<FocusReturnProbe generation={1} />));
    expect(document.activeElement).toBe(document.body);
  },
);
test("fix3 Cancel returns focus without scheduling a handoff", async () => {
  vi.useFakeTimers();
  const view = render(<FocusReturnProbe />);
  fireEvent.click(screen.getByRole("button", { name: "Return after Cancel" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reply" }));
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => view.rerender(<FocusReturnProbe generation={1} />));
  expect(document.activeElement).toBe(document.body);
});

function InlineEditor({ returnFocus }: { returnFocus: (saved: boolean) => HTMLElement | null }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button">Edit opener</button>
      {open && (
        <Composer
          inline
          reviewId={id}
          revision={2}
          target={target}
          commentId={id}
          returnFocus={returnFocus}
          onCancel={() => setOpen(false)}
          onDismiss={() => setOpen(false)}
          onSaved={() => setOpen(false)}
        />
      )}
    </>
  );
}

test.each(["Cancel", "Escape", "Save changes"])(
  "an inline phone composer returns focus with the saved flag after %s",
  async (action) => {
    width = 390;
    const returnFocus = vi.fn(() => screen.getByRole<HTMLButtonElement>("button", { name: "Edit opener" }));
    mount(<InlineEditor returnFocus={returnFocus} />);
    const input = screen.getByRole("textbox", { name: "Edit comment" });
    expect(returnFocus).not.toHaveBeenCalled();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Synthetic edited draft" } });
    if (action === "Escape") fireEvent.keyDown(input, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    await waitFor(() => expect(returnFocus).toHaveBeenCalledWith(action === "Save changes"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit opener" }));
  },
);

test.each(["field", "button"])(
  "an inline phone edit unmount after Save preserves focus moved to another %s",
  async (kind) => {
    width = 390;
    let finish = () => {};
    const response = new Promise<Response>((resolve) => {
      finish = () => resolve(new Response(null, { status: 200 }));
    });
    fetchMock.mockImplementation(() => response);
    const returnFocus = vi.fn(() => screen.getByRole<HTMLButtonElement>("button", { name: "Edit opener" }));
    mount(
      <>
        <input aria-label="Another field" />
        <button type="button">Another action</button>
        <InlineEditor returnFocus={returnFocus} />
      </>,
    );
    const input = screen.getByRole("textbox", { name: "Edit comment" });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "Synthetic edited draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const other =
      kind === "field"
        ? screen.getByRole("textbox", { name: "Another field" })
        : screen.getByRole("button", { name: "Another action" });
    act(() => other.focus());
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull());
    expect(document.activeElement).toBe(other);
    expect(returnFocus).not.toHaveBeenCalled();
  },
);

test("question comments display selected and set-aside labels even without a note", () => {
  const question = { kind: "question", path: "round.json", questionId: "first" } as const;
  mount(
    card({
      ...base,
      target: question,
      placement: { status: "placed", location: question },
      comments: [
        {
          id,
          author: "user",
          body: "",
          sent: true,
          sentOn: 1,
          answer: { choices: [{ id: "yes", label: "Yes" }], dropped: [{ id: "seed", label: "Seed" }] },
        },
      ],
    }),
  );
  expect(screen.getByText("Answer: Yes")).toBeTruthy();
  expect(screen.getByText("Set aside: Seed")).toBeTruthy();
});

test("the conflict alert follows the live answer without another save", async () => {
  const target = { kind: "question", path: "round.json", questionId: "first" } as const;
  const saved: ThreadView["comments"][number] = {
    id,
    author: "user",
    body: "Before rain",
    sent: false,
    sentOn: null,
    answer: { choices: [{ id: "seed", label: "Seed" }] },
  };
  const editor = (comment?: ThreadView["comments"][number]) => (
    <QueryClientProvider client={client}>
      <Composer
        reviewId={id}
        revision={2}
        target={target}
        commentId={id}
        commentBody={comment?.body}
        answerEdit={{ target, threadId: id, comment, source: "comments" }}
      />
    </QueryClientProvider>
  );
  client.setQueryData(["revision", id, 2], { threads: [{ id, target, comments: [saved] }] });
  // A restored draft without a baseline gets one refusal.
  saveDraft(editDraftKey(id, id), "My note");
  const view = render(editor(saved));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  const alert = within(await screen.findByRole("alert"));
  expect(alert.getByText("Current answer · Seed · Note: Before rain")).toBeTruthy();

  view.rerender(editor({ ...saved, body: "After rain", answer: { choices: [{ id: "soil", label: "Soil" }] } }));
  expect(alert.getByText("Current answer · Soil · Note: After rain")).toBeTruthy();
  expect(alert.queryByText(/Before rain/)).toBeNull();
  view.rerender(editor());
  expect(alert.queryByText(/Current answer/)).toBeNull();
  expect(alert.getByText("This answer changed elsewhere. Check it and try again.")).toBeTruthy();
  expect(screen.getByDisplayValue("My note")).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("a claimed question reply preserves literal answer text and offers Resolve", () => {
  const target = { kind: "question", path: "round.json", questionId: "first" } as const;
  const thread: ThreadView = {
    ...base,
    target,
    placement: { status: "placed", location: target },
    comments: [
      { id, author: "user", body: "<i>Note</i>", html: "<i>Note</i>", sent: true, sentOn: 1, answer: { choices: [] } },
    ],
  };
  claimDraft(draftKey(id, target, thread.id), "comments");
  mount(<ThreadCard reviewId={id} revision={2} thread={thread} changedBlocks={[]} surface="comments" />);
  expect(screen.getByText("<i>Note</i>")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Reply" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resolve" })).toBeTruthy();
});
