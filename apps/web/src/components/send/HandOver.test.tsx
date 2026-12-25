import { onlineManager, QueryClient, QueryClientProvider, type QueryFunction, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../../api/client.ts";
import { reconnectReviewEvents } from "../../lib/event-stream.ts";
import { getHandoffNotice, openHandoffNotice } from "../../lib/handoff-notices.ts";
import { shortDate } from "../../lib/time.ts";
import { ToastProvider } from "../ui/Toast.tsx";
import { HANDOFF_REFETCH_MS, HANDOFF_WAIT_MS, ReviewArrival, type SendAgent } from "./HandOver.tsx";
import type { ReviewLifecycle } from "./ReviewActions.tsx";
import { SendBar } from "./SendBar.tsx";

// The live stream is not under test here: by default no stream reopens, as with no subscription.
vi.mock("../../lib/event-stream.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/event-stream.ts")>()),
  reconnectReviewEvents: vi.fn(() => Promise.resolve(false)),
}));

const reviewId = "11111111-1111-4111-8111-111111111111";
const command = `/recense:recense-feedback ${reviewId}`;
const idle: SendAgent = {
  agentWaiting: false,
  pendingSend: true,
  pickedUpAt: null,
  releasedAt: null,
  newestRevision: 3,
};
const waiting: SendAgent = { ...idle, agentWaiting: true };
const lifecycle: ReviewLifecycle = {
  title: "Synthetic review",
  state: "open",
  snoozed: false,
  snoozedUntil: null,
  groupId: null,
  tags: [],
  pinned: false,
  onDeleted: () => {},
};
const deadlineText = "No agent has picked this up yet.";
const idleText = "No agent is waiting. recense keeps this until one picks it up.";
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let invalidate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reconnectReviewEvents).mockReset().mockResolvedValue(false);
  probe.mode = "ok";
  localStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  invalidate = vi.spyOn(client, "invalidateQueries");
  fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function ReviewBar(props: Partial<ComponentProps<typeof SendBar>>) {
  return (
    <main>
      <SendBar reviewId={reviewId} revision={3} newestRevision={3} unsentCount={1} {...props} />
    </main>
  );
}
function tree(props: Partial<ComponentProps<typeof SendBar>>): ReactNode {
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReviewBar {...props} />
      </ToastProvider>
    </QueryClientProvider>
  );
}
function mount(props: Partial<ComponentProps<typeof SendBar>> = {}) {
  const view = render(tree(props));
  return { ...view, update: (next: Partial<ComponentProps<typeof SendBar>>) => view.rerender(tree(next)) };
}
async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function send(phone = false) {
  if (phone) fireEvent.click(screen.getByRole("button", { name: "Send" }));
  fireEvent.click(screen.getByRole("button", { name: phone ? /^Send 1 comment/ : "Send" }));
  await settle();
}
function openResume() {
  const trigger = screen.getByRole("button", { name: "How to resume" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  return screen.getByRole("alertdialog", { name: "How to resume" });
}
async function openActions() {
  fireEvent.keyDown(screen.getByRole("button", { name: "More review actions" }), { key: "ArrowDown" });
  await settle();
  return screen.getByRole("menu", { name: "More review actions" });
}
const refetches = (key: string) =>
  invalidate.mock.calls.filter((call: unknown[]) => (call[0] as { queryKey?: string[] })?.queryKey?.[0] === key).length;
const reviewRefetches = () => refetches("review");
const inboxRefetches = () => refetches("inbox");

test("the desktop status says an agent is waiting without a resume action or an extra row", async () => {
  mount({ agent: waiting, lifecycle });
  expect(screen.getByText("An agent is waiting").parentElement?.tabIndex).toBe(-1);
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  expect(screen.queryByText(command)).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(screen.getByRole("region", { name: "Send feedback" }).children).toHaveLength(1);
  expect(
    within(await openActions())
      .getByRole("menuitem", { name: "How to resume" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
});

test("the desktop status opens the resume command in a dialog and Close returns focus to the link", async () => {
  mount({ agent: idle });
  const trigger = screen.getByRole("button", { name: "How to resume" });
  expect(trigger.parentElement?.textContent).toBe("No agent waiting · How to resume");
  expect(trigger.getAttribute("type")).toBe("button");
  expect(screen.queryByText(command)).toBeNull();
  expect(screen.getByRole("region", { name: "Send feedback" }).children).toHaveLength(1);
  const dialog = within(openResume());
  expect(dialog.getByText("No agent is waiting. recense keeps this until an agent picks it up.")).toBeTruthy();
  expect(dialog.getByText(command)).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(dialog.getByText(`recense feedback ${reviewId}`).tagName).toBe("CODE");
  expect(dialog.getByText(/and handle the result with the recense-feedback skill\.$/)).toBeTruthy();
  const close = dialog.getByRole("button", { name: "Close" });
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each<[string, Partial<ReviewLifecycle>, string]>([
  ["a snoozed review", { snoozed: true }, "The agent stopped waiting when you snoozed this on"],
  ["a retired review", { state: "settled" }, "The agent stopped waiting when you retired this on"],
  ["any other review", {}, "The agent stopped waiting on"],
])("the desktop status dates the ended wait of %s and its dialog explains why", (_name, change, text) => {
  const releasedAt = "2026-03-05T12:00:00.000Z";
  const date = shortDate(releasedAt);
  mount({ agent: { ...idle, releasedAt }, lifecycle: { ...lifecycle, ...change } });
  expect(screen.getByText(`The agent stopped waiting on ${date} ·`)).toBeTruthy();
  expect(screen.queryByText(command)).toBeNull();
  const dialog = within(openResume());
  expect(dialog.getByText(`${text} ${date}.`)).toBeTruthy();
  expect(screen.queryByText(/No agent is waiting/)).toBeNull();
  expect(dialog.getByText(command)).toBeTruthy();
});

test.each([
  { name: "without agent data", props: { lifecycle } },
  { name: "after approval", props: { agent: idle, approved: true, lifecycle } },
  {
    name: "after retirement without a release date",
    props: { agent: idle, lifecycle: { ...lifecycle, state: "settled" as const } },
  },
])("the desktop bar omits agent status and the resume link $name", async ({ props }) => {
  mount(props);
  expect(screen.queryByText(/agent is waiting|No agent|stopped waiting/)).toBeNull();
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  expect(screen.getByText("1 unsent comment").parentElement?.children).toHaveLength(1);
  const menu = within(await openActions());
  if ("agent" in props) {
    expect(menu.getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).toBe("true");
  } else {
    expect(menu.queryByRole("menuitem", { name: "How to resume" })).toBeNull();
  }
});

test("an invalid release date uses the no-agent status and explanation", () => {
  mount({ agent: { ...idle, releasedAt: "invalid" } });
  expect(screen.getByText("No agent waiting ·")).toBeTruthy();
  expect(
    within(openResume()).getByText("No agent is waiting. recense keeps this until an agent picks it up."),
  ).toBeTruthy();
});

test("the first more-actions item opens the resume dialog after the menu closes", async () => {
  mount({ agent: idle, lifecycle });
  const menu = within(await openActions());
  const resume = menu.getByRole("menuitem", { name: "How to resume" });
  expect(menu.getAllByRole("menuitem")[0]).toBe(resume);
  expect(resume.nextElementSibling?.getAttribute("role")).toBe("separator");
  fireEvent.click(resume);
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  const dialog = within(screen.getByRole("alertdialog", { name: "How to resume" }));
  expect(dialog.getByText(command)).toBeTruthy();
  expect(dialog.getByText("No agent is waiting. recense keeps this until an agent picks it up.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  await settle();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "More review actions" }));
  expect(document.body.style.pointerEvents).not.toBe("none");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("How to resume opens at the More review actions menu and then centred from the status link", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  mount({ agent: idle, lifecycle });
  const trigger = screen.getByRole("button", { name: "More review actions" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(1238, 24, 32, 32));
  const menu = await openActions();
  vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(new DOMRect(1050, 60, 220, 180));
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "How to resume" }));
  await settle();
  const placed = screen.getByRole("alertdialog", { name: "How to resume" });
  expect([placed.style.left, placed.style.top]).toEqual(["830px", "60px"]);
  const centringClasses = ["top-1/2", "left-1/2", "-translate-x-1/2", "-translate-y-1/2"];
  for (const name of centringClasses) expect(placed.classList.contains(name)).toBe(false);

  fireEvent.click(within(placed).getByRole("button", { name: "Close" }));
  await settle();
  const centred = openResume();
  for (const name of centringClasses) expect(centred.classList.contains(name)).toBe(true);
  expect([centred.style.left, centred.style.top]).toEqual(["", ""]);
});

test("agent wait changes preserve the focused more-actions item", async () => {
  const { update } = mount({ agent: idle, lifecycle });
  const menu = within(await openActions());
  const move = menu.getByRole("menuitem", { name: "Move to group…" });
  act(() => move.focus());
  update({ agent: waiting, lifecycle });
  await settle();
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
  expect(document.activeElement?.textContent).toBe("Move to group…");
  expect(document.activeElement).toBe(move);
  expect(menu.getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).toBe("true");
  update({ agent: idle, lifecycle });
  await settle();
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
  expect(document.activeElement?.textContent).toBe("Move to group…");
  expect(document.activeElement).toBe(move);
  expect(menu.getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).not.toBe("true");
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each([
  { name: "without more actions", lifecycle: undefined },
  { name: "with more actions", lifecycle },
])("a pending Send blocks resume $name until acceptance", async ({ lifecycle }) => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementation(() => pending.promise);
  mount({ agent: idle, unsentCount: 1, lifecycle });
  try {
    await send();
    const resume = screen.getByRole<HTMLButtonElement>("button", { name: "How to resume" });
    expect(resume.disabled).toBe(true);
    fireEvent.click(resume);
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    if (lifecycle) {
      const menu = await openActions();
      const item = within(menu).getByRole("menuitem", { name: "How to resume" });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(item);
      await settle();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      fireEvent.keyDown(menu, { key: "Escape" });
      await settle();
      expect(screen.queryByRole("menu")).toBeNull();
    }
    await act(async () => pending.resolve(new Response(null, { status: 201 })));
    await settle();
    fireEvent.click(within(sentNotice()).getByRole("button", { name: "Dismiss" }));
    expect(sentNotice().textContent).toBe("");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "How to resume" }).disabled).toBe(false);
    if (lifecycle) {
      expect(
        within(await openActions())
          .getByRole("menuitem", { name: "How to resume" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true");
    }
    expect(fetchMock).toHaveBeenCalledOnce();
  } finally {
    // Release the in-flight Send even if a regression assertion fails.
    await act(async () => pending.resolve(new Response(null, { status: 201 })));
    await settle();
  }
});

test("switching to phone closes the resume dialog and switching back leaves it closed", async () => {
  const { update } = mount({ agent: idle });
  openResume();
  update({ agent: idle, phone: true });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  update({ agent: idle });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("button", { name: "How to resume" })).toBeTruthy();
});

test("switching to phone before the resume menu callback runs keeps the dialog closed on desktop", async () => {
  const { update } = mount({ agent: idle, lifecycle });
  const menu = within(await openActions());
  fireEvent.click(menu.getByRole("menuitem", { name: "How to resume" }));
  // The menu's unmount autofocus runs its selected handler on the next timer tick.
  update({ agent: idle, lifecycle, phone: true });
  await settle();
  update({ agent: idle, lifecycle });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("approval closes the resume dialog and returns focus to the status column", async () => {
  const { update } = mount({ agent: idle });
  openResume();
  update({ agent: idle, approved: true });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  const status = screen.getByText("1 unsent comment").parentElement;
  expect(status?.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(status);
});

test("an agent starting to wait closes the resume dialog and returns focus to the status column", async () => {
  const { update } = mount({ agent: idle });
  openResume();
  update({ agent: waiting });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const status = screen.getByText("1 unsent comment").parentElement;
  expect(status?.tabIndex).toBe(-1);
  expect(status?.textContent).toContain("An agent is waiting");
  expect(document.activeElement).toBe(status);
});

test("an agent starting to wait closes the resume dialog opened from the menu and returns focus to its trigger", async () => {
  const { update } = mount({ agent: idle, lifecycle });
  const menu = within(await openActions());
  fireEvent.click(menu.getByRole("menuitem", { name: "How to resume" }));
  await settle();
  expect(screen.getByRole("alertdialog", { name: "How to resume" })).toBeTruthy();
  update({ agent: waiting, lifecycle });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "More review actions" }));
});

test("the phone bar and more-actions menu have no resume action", async () => {
  mount({ agent: idle, phone: true, lifecycle });
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  expect(within(await openActions()).queryByRole("menuitem", { name: "How to resume" })).toBeNull();
});

test("the phone puts the longer text in the Send sheet, not in the bar", () => {
  mount({ agent: idle, phone: true });
  expect(screen.queryByText(command)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByText(command)).toBeTruthy();
});

const sentNotice = () => document.querySelector("[data-recense-toast]") as HTMLElement;
const resumeAction = () => within(sentNotice()).getByRole("button", { name: "How to resume" });

test.each([false, true])(
  "the toast opens the resume command and returns focus to the previous control (phone %s)",
  async (phone) => {
    mount({ agent: idle, phone });
    await send(phone);
    const control = screen.getByRole("button", { name: "Send" });
    act(() => control.focus());
    const action = resumeAction();
    act(() => action.focus());
    fireEvent.click(action);
    await settle();
    expect(sentNotice().textContent).toBe("");
    const dialog = within(screen.getByRole("alertdialog", { name: "How to resume" }));
    expect(dialog.getByText(command)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await settle();
    expect(document.activeElement).toBe(control);
  },
);

test("when the previous control is gone the resume dialog returns to the bar status", async () => {
  mount({ agent: idle });
  await send();
  const previous = document.body.appendChild(document.createElement("button"));
  act(() => previous.focus());
  const action = resumeAction();
  act(() => action.focus());
  previous.remove();
  fireEvent.click(action);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await settle();
  expect(document.activeElement).toBe(screen.getByText("1 unsent comment").parentElement);
});

test("with an agent waiting the toast confirms the Send and a pick-up replaces it without taking focus", async () => {
  const { update } = mount({ agent: waiting });
  await send();
  expect(within(sentNotice()).getByText("Sent")).toBeTruthy();
  expect(within(sentNotice()).getByText("Waiting for the agent to pick this up.")).toBeTruthy();
  expect(within(sentNotice()).queryByRole("button", { name: "How to resume" })).toBeNull();
  const before = screen.getByRole("textbox", { name: "Instructions" });
  act(() => before.focus());
  act(() => within(sentNotice()).getByRole("button", { name: "Dismiss" }).focus());
  update({ agent: { ...waiting, pickedUpAt: pickedAt } });
  expect(within(sentNotice()).getByText(pickedText)).toBeTruthy();
  expect(document.activeElement).toBe(before);
  await settle(3199);
  expect(within(sentNotice()).getByText(pickedText)).toBeTruthy();
  await settle(1);
  expect(sentNotice().textContent).toBe("");
  expect(fetchMock).toHaveBeenCalledOnce();
});

test("with no agent waiting, the notice shows the fallback at once and asks the server once", async () => {
  mount({ agent: idle });
  await send();
  const notice = sentNotice();
  expect(within(notice).getByText("Sent")).toBeTruthy();
  expect(within(notice).getByText(idleText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
  expect(screen.queryByText(command)).toBeNull();
  // The Send's own success refetches once; the notice adds one more, and no further one.
  expect(reviewRefetches()).toBe(2);
  expect(inboxRefetches()).toBe(2);
  await settle(HANDOFF_WAIT_MS * 2);
  expect(reviewRefetches()).toBe(2);
});

test("an approved review keeps How to resume after Sent expires until the agent picks up", async () => {
  const props = { agent: idle, approved: true, lifecycle: { ...lifecycle, state: "approved" as const } };
  const { update } = mount(props);
  await send();
  const toast = within(sentNotice());
  expect(toast.getByText("Sent")).toBeTruthy();
  expect(toast.getByText(idleText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
  await settle(8000);
  expect(sentNotice().textContent).toBe("");
  expect(screen.getByRole("button", { name: "How to resume" })).toBeTruthy();
  fireEvent.click(within(await openActions()).getByRole("menuitem", { name: "How to resume" }));
  await settle();
  expect(within(screen.getByRole("alertdialog", { name: "How to resume" })).getByText(command)).toBeTruthy();

  update({ ...props, agent: { ...idle, pendingSend: false, pickedUpAt: pickedAt } });
  await settle();
  expect(toast.getByText(pickedText)).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  expect(screen.queryByText(/No agent waiting/)).toBeNull();
  expect(
    within(await openActions())
      .getByRole("menuitem", { name: "How to resume" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
});

test("the phone Send sheet keeps the resume command after Sent expires on an approved review", async () => {
  mount({ agent: idle, approved: true, phone: true });
  await send(true);
  await settle(8000);
  expect(sentNotice().textContent).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const sheet = within(screen.getByRole("dialog", { name: "Send feedback" }));
  expect(sheet.getByText(idleText)).toBeTruthy();
  expect(sheet.getByText(command)).toBeTruthy();
});

test("Sent keeps the wait status at Send time while its resume action follows the bar", async () => {
  const { update } = mount({ agent: idle });
  await send();
  expect(resumeAction()).toBeTruthy();
  update({ agent: waiting });
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
  expect(within(sentNotice()).getByText(idleText)).toBeTruthy();
  update({ agent: idle });
  expect(resumeAction()).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "How to resume" })).toHaveLength(2);
  fireEvent.click(within(sentNotice()).getByRole("button", { name: "Dismiss" }));
  update({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
});

test("after 15 seconds without a pick-up the notice refetches once, then shows the fallback", async () => {
  mount({ agent: waiting });
  await send();
  const review = reviewRefetches();
  const inbox = inboxRefetches();
  await settle(HANDOFF_WAIT_MS - 1);
  expect(reviewRefetches()).toBe(review);
  expect(screen.queryByText(deadlineText)).toBeNull();
  await settle(1);
  expect(reviewRefetches()).toBe(review + 1);
  expect(inboxRefetches()).toBe(inbox + 1);
  expect(screen.getByText(deadlineText)).toBeTruthy();
  await settle(HANDOFF_WAIT_MS * 2);
  expect(reviewRefetches()).toBe(review + 1);
});

test("a late pick-up switches the open notice and then closes it", async () => {
  const { update } = mount({ agent: idle });
  await send();
  expect(screen.getByText(idleText)).toBeTruthy();
  update({ agent: { ...idle, pickedUpAt: "2026-03-05T12:00:00.000Z" } });
  expect(screen.getByText("The agent picked up your feedback.")).toBeTruthy();
  expect(within(sentNotice()).queryByText(command)).toBeNull();
  await settle(3200);
  expect(sentNotice().textContent).toBe("");
});

test.each(["visible", "expired", "dismissed"])("a pick-up toasts when the deadline toast is %s", async (status) => {
  const { update } = mount({ agent: waiting });
  await send();
  await settle(HANDOFF_WAIT_MS);
  const notice = sentNotice();
  expect(within(notice).getByText(deadlineText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
  if (status === "expired") await settle(8000);
  if (status === "dismissed") fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
  if (status !== "visible") expect(notice.textContent).toBe("");
  update({ agent: { ...waiting, pickedUpAt: pickedAt } });
  expect(getHandoffNotice(reviewId)?.pickedUp).toBe(true);
  expect(notice.textContent).toBe(pickedText);
});

test("a pickedUpAt from an earlier Send never counts as a pick-up", async () => {
  const earlier = { ...waiting, pickedUpAt: "2026-03-01T09:00:00.000Z" };
  const { update } = mount({ agent: earlier });
  await send();
  update({ agent: { ...earlier } });
  expect(screen.queryByText("The agent picked up your feedback.")).toBeNull();
  await settle(HANDOFF_WAIT_MS);
  expect(screen.getByText(deadlineText)).toBeTruthy();
  update({ agent: { ...earlier, pickedUpAt: "2026-03-05T12:00:00.000Z" } });
  expect(screen.getByText("The agent picked up your feedback.")).toBeTruthy();
});

/** Approving asks first: the bar's Approve opens a dialog, and its Approve sends. */
function approve(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
}

test("Approve opens no Sent notice", async () => {
  mount({ agent: waiting, unsentCount: 0 });
  approve("Approve revision 3");
  await settle();
  expect(screen.getByText("Approved revision 3")).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Sent" })).toBeNull();
  expect(screen.queryByText(/pick this up/)).toBeNull();
});

test("dismissing Sent leaves the deadline and the single background ask intact", async () => {
  const view = mount({ agent: waiting });
  await send();
  const review = reviewRefetches();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await settle(HANDOFF_WAIT_MS);
  expect(within(sentNotice()).getByText(deadlineText)).toBeTruthy();
  expect(within(sentNotice()).getByText("recense keeps it until one does.")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(reviewRefetches()).toBe(review + 1);
  fireEvent.click(resumeAction());
  await settle();
  expect(screen.getByText(command)).toBeTruthy();
  view.unmount();
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
});

test("Copy writes the command, reads Copied for 2 seconds and announces it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
  await settle();
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  expect(screen.getByText("Command copied").closest('[role="status"]')).toBeTruthy();
  await settle(1999);
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  await settle(1);
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
});

test("a late refusal leaves the newer Copy click showing Copied", async () => {
  const pending = Promise.withResolvers<void>();
  const writeText = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const execCommand = vi.fn(() => false);
  Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true, writable: true });
  try {
    mount({ agent: idle });
    openResume();
    const copy = screen.getByRole("button", { name: "Copy" });
    fireEvent.click(copy);
    fireEvent.click(copy);
    await settle();
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();

    pending.reject(new Error("denied"));
    await settle();
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(screen.queryByText("Select and copy the command")).toBeNull();
    expect(execCommand).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});

test("a failed Copy selects the command text and asks the reader to copy it", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await settle();
  expect(screen.getByText("Select and copy the command")).toBeTruthy();
  expect(window.getSelection()?.toString()).toBe(command);
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
});

test("a missing clipboard counts as a failed Copy", async () => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await settle();
  expect(screen.getByText("Select and copy the command")).toBeTruthy();
});

test("the command renders as text, never HTML", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  mount({ reviewId: hostile, agent: idle });
  const dialog = openResume();
  expect(dialog.querySelector("img")).toBeNull();
  expect(screen.getByText(`/recense:recense-feedback ${hostile}`)).toBeTruthy();
});

const pickedAt = "2026-03-05T12:00:00.000Z";
const pickedText = "The agent picked up your feedback.";
const nextRevision = (pendingSend: boolean): SendAgent => ({ ...waiting, pendingSend, newestRevision: 4 });

/** A registered review query: its fetch answers, never settles or fails, by `probe.mode`. */
const probe: { mode: "ok" | "hang" | "fail" } = { mode: "ok" };
function fetchProbeReview(): Promise<null> {
  if (probe.mode === "hang") return new Promise<never>(() => {});
  if (probe.mode === "fail") return Promise.reject(new TypeError("Failed to fetch"));
  return Promise.resolve(null);
}
function Probe({ queryFn }: { queryFn: QueryFunction<unknown> }) {
  useQuery({ queryKey: ["review", reviewId], queryFn });
  return null;
}
function mountProbe(queryFn: QueryFunction<unknown> = fetchProbeReview) {
  return render(
    <QueryClientProvider client={client}>
      <Probe queryFn={queryFn} />
    </QueryClientProvider>,
  );
}

test("the fallback shows at 15 seconds even when the refetch never settles", async () => {
  probe.mode = "ok";
  mountProbe();
  mount({ agent: waiting });
  await send();
  probe.mode = "hang";
  await settle(HANDOFF_WAIT_MS);
  expect(screen.getByText(deadlineText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
});

test("a pick-up is latched: later data never switches the notice back", async () => {
  const { update } = mount({ agent: waiting });
  await send();
  update({ agent: { ...waiting, pickedUpAt: pickedAt } });
  expect(screen.getByText(pickedText)).toBeTruthy();
  // The agent publishes: the revision is newer, pickedUpAt is cleared, a Send is pending again.
  update({ agent: nextRevision(true) });
  expect(screen.getByText(pickedText)).toBeTruthy();
  await settle(HANDOFF_WAIT_MS);
  expect(screen.queryByText(deadlineText)).toBeNull();
});

test("a newer revision with nothing pending counts as picked up", async () => {
  const { update } = mount({ agent: waiting });
  await send();
  update({ agent: nextRevision(false) });
  expect(screen.getByText(pickedText)).toBeTruthy();
});

test("a newer revision with the Send still pending does not count as picked up", async () => {
  const { update } = mount({ agent: waiting });
  await send();
  update({ agent: nextRevision(true) });
  expect(screen.queryByText(pickedText)).toBeNull();
  expect(screen.getByText("Waiting for the agent to pick this up.")).toBeTruthy();
});

test("the review changing revision while the notice is open leaves it waiting", async () => {
  const { update } = mount({ agent: waiting });
  await send();
  update({ agent: nextRevision(true), revision: 4, newestRevision: 4 });
  expect(sentNotice().textContent).not.toBe("");
  expect(screen.getByText("Waiting for the agent to pick this up.")).toBeTruthy();
});

test("a refetch that lands before the Send response opens the notice already picked up", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  const { update } = mount({ agent: waiting });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await settle();
  // The baseline was read at click time: this snapshot differs from it.
  update({ agent: { ...waiting, pickedUpAt: pickedAt } });
  await act(async () => pending.resolve(new Response(null, { status: 201 })));
  expect(sentNotice().textContent).not.toBe("");
  expect(screen.getByText(pickedText)).toBeTruthy();
});

test("unmounting during the 15 second wait leaves no timer and no refetch", async () => {
  const view = mount({ agent: waiting });
  await send();
  const review = reviewRefetches();
  const errors = vi.spyOn(console, "error");
  view.unmount();
  await settle(HANDOFF_WAIT_MS * 2);
  expect(reviewRefetches()).toBe(review);
  expect(errors).not.toHaveBeenCalled();
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
  await settle();
  expect(reviewRefetches()).toBe(review + 1);
  await settle(HANDOFF_WAIT_MS);
  expect(reviewRefetches()).toBe(review + 1);
});

test("returning before the fallback deadline waits only the time left since Send", async () => {
  const view = mount({ agent: waiting });
  await send();
  view.unmount();
  await settle(HANDOFF_WAIT_MS - 1000);
  mount({ agent: waiting });
  await settle(999);
  expect(sentNotice().textContent).toBe("");
  expect(reconnectReviewEvents).not.toHaveBeenCalled();
  await settle(1);
  expect(within(sentNotice()).getByText(deadlineText)).toBeTruthy();
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
});

const cachedReview = { ...waiting, id: reviewId, state: "open", revisions: [{ seq: 3 }] };
const pickedReview = { ...cachedReview, agentWaiting: false, pendingSend: false, pickedUpAt: pickedAt };

function ReturningReview({ queryFn }: { queryFn: QueryFunction<typeof cachedReview> }) {
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["review", reviewId],
    queryFn,
    initialData: cachedReview,
    initialDataUpdatedAt: 0,
  });
  return (
    <ReviewArrival reviewId={reviewId} dataUpdatedAt={dataUpdatedAt}>
      <ReviewBar agent={data} approved={data.state === "approved"} unsentCount={0} />
    </ReviewArrival>
  );
}

function returnToReview(queryFn: QueryFunction<typeof cachedReview>) {
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReturningReview queryFn={queryFn} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

test.each(["in the same millisecond", "later"])(
  "after a failed mount refetch, an approval leaves a pick-up fetched %s silent",
  async (when) => {
    openHandoffNotice(reviewId, { waited: true, pickedUpAt: null, newestRevision: 3 });
    const retry = Promise.withResolvers<typeof cachedReview>();
    returnToReview(vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockReturnValue(retry.promise));
    await settle(1);
    expect(client.getQueryState(["review", reviewId])?.status).toBe("error");
    if (when === "in the same millisecond") vi.spyOn(Date, "now").mockReturnValue(Date.now());
    approve("Approve revision 3");
    await settle(1);
    expect(screen.getByRole("button", { name: "Approved" })).toBeTruthy();
    expect(sentNotice().textContent).toBe("Approved revision 3");
    await act(async () => retry.resolve({ ...pickedReview, state: "approved" }));
    await settle(1);
    expect(getHandoffNotice(reviewId)?.pickedUp).toBe(true);
    expect(sentNotice().textContent).toBe("Approved revision 3");
  },
);

test("a successful refetch in the same millisecond as mounting lets a later pick-up toast", async () => {
  vi.setSystemTime(new Date("2026-03-05T11:59:59.000Z"));
  const mountedAt = Date.now();
  openHandoffNotice(reviewId, { waited: true, pickedUpAt: null, newestRevision: 3 });
  returnToReview(vi.fn().mockResolvedValueOnce(cachedReview).mockResolvedValue(pickedReview));
  await settle(1);
  expect(client.getQueryState(["review", reviewId])?.dataUpdatedAt).toBe(mountedAt);
  expect(sentNotice().textContent).toBe("");
  await act(() => client.refetchQueries({ queryKey: ["review", reviewId] }));
  await settle(1);
  expect(sentNotice().textContent).toBe(pickedText);
});

test("a deadline passed while away stays silent but a pick-up after the return fetch toasts", async () => {
  openHandoffNotice(reviewId, { waited: true, pickedUpAt: null, newestRevision: 3 });
  await settle(HANDOFF_WAIT_MS);
  const refetch = Promise.withResolvers<typeof cachedReview>();
  const fetchReview = vi.fn().mockReturnValue(refetch.promise);
  returnToReview(fetchReview);
  await settle(1);
  expect(sentNotice().textContent).toBe("");
  await act(async () => refetch.resolve(cachedReview));
  await settle(1);
  expect(sentNotice().textContent).toBe("");
  fetchReview.mockResolvedValue(pickedReview);
  await act(() => client.refetchQueries({ queryKey: ["review", reviewId] }));
  await settle(1);
  expect(sentNotice().textContent).toBe(pickedText);
});

test.each(["before", "after"])(
  "returning %s the deadline with a stalled refetch announces only warnings reached during this visit",
  async (when) => {
    openHandoffNotice(reviewId, { waited: true, pickedUpAt: null, newestRevision: 3 });
    if (when === "after") await settle(HANDOFF_WAIT_MS);
    const refetch = Promise.withResolvers<typeof cachedReview>();
    returnToReview(() => refetch.promise);
    await settle();
    expect(sentNotice().textContent).toBe("");
    if (when === "before") {
      await settle(HANDOFF_WAIT_MS);
      expect(within(sentNotice()).getByText(deadlineText)).toBeTruthy();
    }
    await settle(HANDOFF_REFETCH_MS);
    expect(within(sentNotice()).getByText(lostText)).toBeTruthy();
    expect(resumeAction()).toBeTruthy();
    await act(async () => refetch.resolve(pickedReview));
    await settle(1);
    expect(getHandoffNotice(reviewId)?.pickedUp).toBe(true);
    expect(sentNotice().textContent).toBe("");
  },
);

test("returning after the fallback asked stays quiet without reconnecting or invalidating queries", async () => {
  mountProbe();
  const first = mount({ agent: waiting });
  await send();
  await settle(HANDOFF_WAIT_MS);
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  first.unmount();
  invalidate.mockClear();
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
  await settle(HANDOFF_WAIT_MS);
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  expect(invalidate).not.toHaveBeenCalled();
});

test("leaving before the fallback ask starts lets the next visit ask once", async () => {
  mountProbe();
  const first = mount({ agent: waiting });
  await send();
  first.unmount();
  await settle(HANDOFF_WAIT_MS);
  mount({ agent: waiting }).unmount();
  await settle();
  expect(getHandoffNotice(reviewId)?.asked).toBe(false);
  expect(reconnectReviewEvents).not.toHaveBeenCalled();
  render(tree({ agent: waiting }), { reactStrictMode: true });
  await settle();
  expect(getHandoffNotice(reviewId)?.asked).toBe(true);
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
});

test("a pick-up while away is recorded without replaying either toast", async () => {
  const view = mount({ agent: waiting });
  await send();
  view.unmount();
  await settle(HANDOFF_WAIT_MS);
  const agent = { ...waiting, pickedUpAt: pickedAt };
  const returned = mount({ agent });
  await settle();
  expect(sentNotice().textContent).toBe("");
  expect(getHandoffNotice(reviewId)?.pickedUp).toBe(true);
  expect(reconnectReviewEvents).not.toHaveBeenCalled();
  returned.unmount();
  mount({ agent });
  expect(sentNotice().textContent).toBe("");
});

test("a second Send starts a fresh wait and each stage appears once in StrictMode", async () => {
  const view = render(tree({ agent: waiting }), { reactStrictMode: true });
  await send();
  expect(within(sentNotice()).getByText("Sent")).toBeTruthy();
  await settle(HANDOFF_WAIT_MS - 1);
  const agent = { ...waiting, pickedUpAt: pickedAt };
  view.rerender(tree({ agent }));
  expect(within(sentNotice()).getByText(pickedText)).toBeTruthy();
  expect(getHandoffNotice(reviewId)?.stages).toEqual(["sent", "pickedUp"]);
  await send();
  expect(within(sentNotice()).getByText("Waiting for the agent to pick this up.")).toBeTruthy();
  await settle(HANDOFF_WAIT_MS - 1);
  expect(sentNotice().textContent).toBe("");
  await settle(1);
  expect(within(sentNotice()).getByText(deadlineText)).toBeTruthy();
  expect(getHandoffNotice(reviewId)?.stages).toEqual(["sent", "deadline"]);
});

test.each(["body", "review", "sidebar", "header"] as const)("Sent opens while focus is on the %s", (target) => {
  render(
    <>
      <aside>
        <button type="button">Inbox</button>
      </aside>
      <header>
        <button type="button">Settings</button>
      </header>
    </>,
  );
  mount({ agent: waiting });
  const controls = {
    body: document.body,
    review: screen.getByRole("textbox", { name: "Instructions" }),
    sidebar: screen.getByRole("button", { name: "Inbox" }),
    header: screen.getByRole("button", { name: "Settings" }),
  };
  const active = controls[target];
  act(() => active.focus());
  expect(document.activeElement).toBe(active);
  act(() => openHandoffNotice(reviewId, { waited: true, pickedUpAt: null, newestRevision: 3 }));
  expect(within(sentNotice()).getByText("Sent")).toBeTruthy();
  expect(document.activeElement).toBe(active);
  fireEvent.keyDown(active, { key: "Escape" });
  expect(within(sentNotice()).getByText("Sent")).toBeTruthy();
  expect(document.activeElement).toBe(active);
});

test("Copy after unmount sets no state and starts no timer", async () => {
  const pending = Promise.withResolvers<void>();
  Object.defineProperty(navigator, "clipboard", { value: { writeText: () => pending.promise }, configurable: true });
  const view = mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  view.unmount();
  await act(async () => {
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(vi.getTimerCount()).toBe(0);
});

test("when the clipboard fails, an execCommand copy that succeeds reads as Copied", async () => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    configurable: true,
  });
  const execCommand = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true, writable: true });
  mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await settle();
  expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
  expect(window.getSelection()?.toString()).toBe(command);
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  expect(screen.queryByText("Select and copy the command")).toBeNull();
  Reflect.deleteProperty(document, "execCommand");
});

test("a repeated failure changes the announcement text so it is announced again", async () => {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    configurable: true,
  });
  Object.defineProperty(document, "execCommand", { value: () => false, configurable: true, writable: true });
  mount({ agent: idle });
  openResume();
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await settle();
  const first = screen.getByText("Select and copy the command").textContent;
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await settle();
  const second = screen.getByText("Select and copy the command").textContent;
  expect(second).not.toBe(first);
  expect(`${first}|${second}`).toContain(String.fromCharCode(0xa0));
  Reflect.deleteProperty(document, "execCommand");
});

test("on the phone, Sent appears during the sheet exit and leaves focus with the Send trigger", async () => {
  // Happy DOM runs no animations: report one on the Send sheet, with a different name once closed, so
  // the name changes on close and the sheet stays mounted until its animationend.
  let lastName = "";
  const real = globalThis.getComputedStyle.bind(globalThis);
  vi.spyOn(globalThis, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = real(element, pseudo);
    const sheet = element.getAttribute("role") === "dialog" && element.textContent?.includes("Send feedback");
    if (!sheet) return style;
    // A live object, like a real computed style: Radix keeps it and reads it again on close.
    return {
      get animationName() {
        lastName = element.getAttribute("data-state") === "closed" ? "sheet-exit" : "sheet-enter";
        return lastName;
      },
      getPropertyValue: () => "",
      display: "block",
    } as unknown as CSSStyleDeclaration;
  });
  mount({ agent: idle, phone: true });
  await send(true);
  await settle();
  const sheet = screen.getByRole("dialog", { name: "Send feedback", hidden: true });
  expect(within(sentNotice()).getByText("Sent")).toBeTruthy();
  fireEvent.animationEnd(sheet, { animationName: lastName });
  await settle();
  expect(screen.queryByRole("dialog", { name: "Send feedback" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send" }));
});

const lostText = "recense cannot reach its server.";

test("an approved review offers resume at the deadline and on connection loss after the toast expires", async () => {
  const reconnect = Promise.withResolvers<boolean>();
  vi.mocked(reconnectReviewEvents).mockReturnValueOnce(reconnect.promise);
  probe.mode = "hang";
  mountProbe();
  mount({ agent: waiting, approved: true });
  await send();
  expect(within(sentNotice()).queryByRole("button", { name: "How to resume" })).toBeNull();
  await settle(HANDOFF_WAIT_MS);
  expect(within(sentNotice()).getByText(deadlineText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
  await settle(7800);
  await act(async () => reconnect.resolve(false));
  await settle(200);
  expect(sentNotice().textContent).toBe("");
  await settle(HANDOFF_REFETCH_MS - 200);
  expect(within(sentNotice()).getByText(lostText)).toBeTruthy();
  expect(resumeAction()).toBeTruthy();
});

test("retirement without a release date keeps the deadline and short lost warnings without a resume action", async () => {
  probe.mode = "hang";
  mountProbe();
  const { update } = mount({ agent: waiting, lifecycle });
  await send();
  update({ agent: idle, lifecycle: { ...lifecycle, state: "settled" } });
  const toast = within(sentNotice());
  await settle(HANDOFF_WAIT_MS);
  expect(toast.getByText(deadlineText)).toBeTruthy();
  expect(toast.queryByRole("button", { name: "How to resume" })).toBeNull();
  await settle(HANDOFF_REFETCH_MS);
  expect(toast.getByText(lostText)).toBeTruthy();
  expect(toast.getByText("A pick-up may not show here.")).toBeTruthy();
  expect(toast.queryByRole("button", { name: "How to resume" })).toBeNull();
});

test.each(["ok", "fail"] as const)(
  "the bar, menu and phone keep resume after the %s deadline toast expires",
  async (mode) => {
    mountProbe();
    const { update } = mount({ agent: waiting, lifecycle });
    await send();
    probe.mode = mode;
    await settle(HANDOFF_WAIT_MS);
    const warning = mode === "fail" ? lostText : deadlineText;
    expect(within(sentNotice()).getByText(warning)).toBeTruthy();
    expect(resumeAction()).toBeTruthy();
    await settle(8000);
    expect(sentNotice().textContent).toBe("");
    const dialog = within(openResume());
    expect(dialog.getByText(warning)).toBeTruthy();
    expect(dialog.getByText(command)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await settle();
    const menu = await openActions();
    expect(within(menu).getByRole("menuitem", { name: "How to resume" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    fireEvent.keyDown(menu, { key: "Escape" });
    await settle();
    update({ agent: waiting, lifecycle, phone: true });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const sheet = within(screen.getByRole("dialog", { name: "Send feedback" }));
    expect(sheet.getByText(warning)).toBeTruthy();
    expect(sheet.getByText(command)).toBeTruthy();
  },
);

test.each([false, true])("the toast opens one live resume dialog that closes on pick-up (phone %s)", async (phone) => {
  mountProbe();
  const { update } = mount({ agent: waiting, phone });
  await send(phone);
  probe.mode = "hang";
  await settle(HANDOFF_WAIT_MS);
  if (!phone) {
    const bar = within(screen.getByRole("region", { name: "Send feedback" }));
    fireEvent.click(bar.getByRole("button", { name: "How to resume" }));
  }
  fireEvent.click(resumeAction());
  const dialog = screen.getByRole("alertdialog", { name: "How to resume" });
  expect(within(dialog).getByText(deadlineText)).toBeTruthy();
  await settle(HANDOFF_REFETCH_MS);
  expect(within(dialog).queryByText(deadlineText)).toBeNull();
  expect(within(dialog).getByText(lostText)).toBeTruthy();
  expect(within(dialog).getByText(command)).toBeTruthy();
  update({ agent: { ...waiting, pickedUpAt: pickedAt }, phone });
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText(command)).toBeNull();
  expect(screen.queryByRole("button", { name: "How to resume" })).toBeNull();
});

test("returning while the server is unreachable keeps the warning through one retry until the review fetch succeeds", async () => {
  mountProbe();
  const first = mount({ agent: waiting });
  await send();
  probe.mode = "fail";
  await settle(HANDOFF_WAIT_MS);
  expect(within(sentNotice()).getByText(lostText)).toBeTruthy();
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  first.unmount();

  const retry = Promise.withResolvers<boolean>();
  vi.mocked(reconnectReviewEvents).mockReturnValueOnce(retry.promise);
  invalidate.mockClear();
  render(tree({ agent: waiting }), { reactStrictMode: true });
  expect(sentNotice().textContent).toBe("");
  await settle();
  expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
  expect(sentNotice().textContent).toBe("");
  expect(getHandoffNotice(reviewId)?.lost).toBe(true);

  probe.mode = "ok";
  await act(async () => retry.resolve(false));
  await settle();
  expect(reviewRefetches()).toBe(1);
  expect(inboxRefetches()).toBe(1);
  expect(sentNotice().textContent).toBe("");
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: false });
  expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
});

test("an offline retry keeps the warning until the paused review fetch succeeds", async () => {
  const fetchReview = vi.fn(fetchProbeReview);
  mountProbe(fetchReview);
  const first = mount({ agent: waiting });
  await send();
  probe.mode = "fail";
  await settle(HANDOFF_WAIT_MS);
  expect(getHandoffNotice(reviewId)?.lost).toBe(true);
  first.unmount();

  const wasOnline = onlineManager.isOnline();
  try {
    onlineManager.setOnline(false);
    probe.mode = "ok";
    fetchReview.mockClear();
    mount({ agent: waiting });
    await settle();
    expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(["review", reviewId])?.fetchStatus).toBe("paused");
    expect(fetchReview).not.toHaveBeenCalled();
    expect(sentNotice().textContent).toBe("");
    expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: true });

    await act(async () => onlineManager.setOnline(true));
    expect(fetchReview).toHaveBeenCalledOnce();
    expect(sentNotice().textContent).toBe("");
    expect(getHandoffNotice(reviewId)?.lost).toBe(false);
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});

test("leaving during the first review fetch cancels it and lets the next visit ask again", async () => {
  const fetchReview = vi.fn<QueryFunction<null>>().mockResolvedValue(null);
  const observer = mountProbe(fetchReview);
  const first = mount({ agent: waiting });
  await send();
  fetchReview.mockClear();
  fetchReview.mockImplementationOnce(
    ({ signal }) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  );
  await settle(HANDOFF_WAIT_MS);
  expect(fetchReview).toHaveBeenCalledOnce();
  expect(getHandoffNotice(reviewId)?.asked).toBe(true);
  first.unmount();
  observer.unmount();
  await settle();
  expect(fetchReview.mock.calls[0]?.[0].signal.aborted).toBe(true);
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: false, lost: false });

  invalidate.mockClear();
  mount({ agent: waiting });
  await settle();
  expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
  expect(reviewRefetches()).toBe(1);
  expect(fetchReview).toHaveBeenCalledTimes(2);
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: false });
});

test("a Send fetch failure during reconnect lets the next visit retry a cancelled first ask", async () => {
  const queryKey = ["review", reviewId];
  const fetchReview = vi.fn<QueryFunction<null>>().mockResolvedValue(null);
  const observer = mountProbe(fetchReview);
  const first = mount({ agent: waiting });
  await settle();

  const background = Promise.withResolvers<null>();
  const reconnect = Promise.withResolvers<boolean>();
  vi.mocked(reconnectReviewEvents).mockReturnValueOnce(reconnect.promise);
  fetchReview
    .mockClear()
    .mockReturnValueOnce(background.promise)
    .mockImplementationOnce(
      ({ signal }) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
  await send();
  await settle(HANDOFF_WAIT_MS);
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  expect(fetchReview).toHaveBeenCalledOnce();
  const error = new TypeError("Failed to fetch");
  await act(async () => background.reject(error));
  expect(client.getQueryState(queryKey)?.error).toBe(error);

  await act(async () => reconnect.resolve(false));
  expect(fetchReview).toHaveBeenCalledTimes(2);
  first.unmount();
  observer.unmount();
  await settle();
  expect(fetchReview.mock.calls[1]?.[0].signal.aborted).toBe(true);
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: false, lost: false });

  fetchReview.mockRejectedValueOnce(error);
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
  await settle();
  expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
  expect(getHandoffNotice(reviewId)?.lost).toBe(true);
  expect(within(sentNotice()).getByText(lostText)).toBeTruthy();
});

test.each(["new data", "HTTP 500"])(
  "a Send fetch returning %s during reconnect still counts after leaving cancels the first ask's refetch",
  async (answer) => {
    const queryKey = ["review", reviewId];
    const fetchReview = vi.fn<QueryFunction<SendAgent | null>>().mockResolvedValue(null);
    const observer = mountProbe(fetchReview);
    const first = mount({ agent: waiting });
    await settle();

    const background = Promise.withResolvers<SendAgent>();
    const reconnect = Promise.withResolvers<boolean>();
    vi.mocked(reconnectReviewEvents).mockReturnValueOnce(reconnect.promise);
    fetchReview
      .mockClear()
      .mockReturnValueOnce(background.promise)
      .mockImplementationOnce(({ signal }) => {
        return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      });
    await send();
    await settle(HANDOFF_WAIT_MS);
    expect(reconnectReviewEvents).toHaveBeenCalledOnce();
    expect(fetchReview).toHaveBeenCalledOnce();
    if (answer === "new data") {
      await act(async () => background.resolve(waiting));
      expect(client.getQueryData(queryKey)).toEqual(waiting);
    } else {
      const error = new ApiError(500, "internal_error", "Internal server error");
      await act(async () => background.reject(error));
      expect(client.getQueryState(queryKey)?.error).toBe(error);
    }

    await act(async () => reconnect.resolve(false));
    expect(fetchReview).toHaveBeenCalledTimes(2);
    first.unmount();
    observer.unmount();
    await settle();
    expect(fetchReview.mock.calls[1]?.[0].signal.aborted).toBe(true);
    expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: false });

    invalidate.mockClear();
    mount({ agent: waiting });
    await settle();
    expect(sentNotice().textContent).toBe("");
    expect(reconnectReviewEvents).toHaveBeenCalledOnce();
    expect(reviewRefetches()).toBe(0);
    expect(fetchReview).toHaveBeenCalledTimes(2);
  },
);

test("a newer cached TypeError alone keeps the warning when the retry resolves", async () => {
  const queryKey = ["review", reviewId];
  mountProbe();
  const first = mount({ agent: waiting });
  await send();
  probe.mode = "fail";
  await settle(HANDOFF_WAIT_MS);
  expect(getHandoffNotice(reviewId)?.lost).toBe(true);
  first.unmount();

  // Let the retry resolve normally while a separate review fetch updates only the cached error.
  const retry = Promise.withResolvers<void>();
  invalidate.mockClear().mockReturnValue(retry.promise);
  mount({ agent: waiting });
  await settle();
  expect(reviewRefetches()).toBe(1);
  const before = client.getQueryState(queryKey);
  await act(async () => {
    await client.refetchQueries({ queryKey });
    retry.resolve();
  });
  expect(client.getQueryState(queryKey)).toMatchObject({
    dataUpdateCount: before?.dataUpdateCount,
    errorUpdateCount: (before?.errorUpdateCount ?? 0) + 1,
    error: expect.any(TypeError),
  });
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: true });
  expect(sentNotice().textContent).toBe("");
});

test("a fallback refetch that times out while the reader is away records the failure for the next visit", async () => {
  mountProbe();
  const first = mount({ agent: waiting });
  await send();
  probe.mode = "hang";
  await settle(HANDOFF_WAIT_MS);
  first.unmount();
  await settle(HANDOFF_REFETCH_MS);
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: true });
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
});

async function leaveBeforeFirstReviewRefetch() {
  const fetchReview = vi.fn<typeof fetchProbeReview>().mockResolvedValue(null);
  const observer = mountProbe(fetchReview);
  const first = mount({ agent: waiting });
  await send();
  const reconnect = Promise.withResolvers<boolean>();
  vi.mocked(reconnectReviewEvents).mockReturnValueOnce(reconnect.promise);
  await settle(HANDOFF_WAIT_MS);
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  first.unmount();
  observer.unmount();
  expect(
    client
      .getQueryCache()
      .find({ queryKey: ["review", reviewId] })
      ?.getObserversCount(),
  ).toBe(0);
  fetchReview.mockClear();
  return { fetchReview, reconnect };
}

test("a review that answers the first ask while unobserved does not toast or ask again", async () => {
  const { fetchReview, reconnect } = await leaveBeforeFirstReviewRefetch();
  await act(async () => reconnect.resolve(false));
  expect(fetchReview).toHaveBeenCalledOnce();
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: false });
  invalidate.mockClear();
  mount({ agent: waiting });
  await settle(HANDOFF_WAIT_MS);
  expect(sentNotice().textContent).toBe("");
  expect(reconnectReviewEvents).toHaveBeenCalledOnce();
  expect(reviewRefetches()).toBe(0);
  expect(fetchReview).toHaveBeenCalledOnce();
});

test("a network failure while away stays quiet on return when the retry receives an HTTP error", async () => {
  const { fetchReview, reconnect } = await leaveBeforeFirstReviewRefetch();
  fetchReview.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => reconnect.resolve(false));
  expect(fetchReview).toHaveBeenCalledOnce();
  expect(getHandoffNotice(reviewId)).toMatchObject({ asked: true, lost: true });

  fetchReview.mockRejectedValueOnce(new ApiError(500, "internal_error", "Internal server error"));
  mount({ agent: waiting });
  expect(sentNotice().textContent).toBe("");
  await settle(HANDOFF_WAIT_MS);
  expect(reconnectReviewEvents).toHaveBeenCalledTimes(2);
  expect(fetchReview).toHaveBeenCalledTimes(2);
  expect(sentNotice().textContent).toBe("");
  expect(getHandoffNotice(reviewId)?.lost).toBe(false);
});

test("a Send answered by the server opens the notice and frees the button while the refetch never settles", async () => {
  mountProbe();
  await settle();
  probe.mode = "hang";
  mount({ agent: idle });
  await send();
  expect(sentNotice().textContent).not.toBe("");
  const sendButton = screen.getByRole("button", { name: "Send" });
  expect(sendButton.getAttribute("aria-busy")).not.toBe("true");
  expect((sendButton as HTMLButtonElement).disabled).toBe(false);
});

test("an Approve answered by the server shows its toast and frees the button while the refetch never settles", async () => {
  mountProbe();
  await settle();
  probe.mode = "hang";
  mount({ agent: idle, unsentCount: 0 });
  approve("Approve revision 3");
  await settle();
  expect(screen.getByText("Approved revision 3")).toBeTruthy();
  const approveButton = screen.getByRole<HTMLButtonElement>("button", { name: "Approve revision 3" });
  expect(approveButton.getAttribute("aria-busy")).not.toBe("true");
  expect(approveButton.disabled).toBe(false);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test.each(["hang", "fail"] as const)(
  "the notice says the server cannot be reached when the stream stays closed and the refetch %ss",
  async (mode) => {
    mountProbe();
    await settle();
    mount({ agent: waiting });
    await send();
    probe.mode = mode;
    await settle(HANDOFF_WAIT_MS);
    // The fallback never waits on the network: a stalled fetch leaves the usual wording until the
    // refetch's own limit passes, while a failed one is known at once.
    if (mode === "hang") expect(screen.getByText(deadlineText)).toBeTruthy();
    await settle(HANDOFF_REFETCH_MS);
    expect(screen.getByText(lostText)).toBeTruthy();
    const notice = sentNotice();
    expect(
      within(notice).getByText("A pick-up may not show here. If no agent has it yet, hand it over with How to resume."),
    ).toBeTruthy();
    fireEvent.click(resumeAction());
    await settle();
    expect(screen.getByText(command)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  },
);

test("the notice keeps the normal wording when the stream reopens", async () => {
  vi.mocked(reconnectReviewEvents).mockResolvedValue(true);
  mountProbe();
  await settle();
  mount({ agent: waiting });
  await send();
  probe.mode = "hang";
  const review = reviewRefetches();
  await settle(HANDOFF_WAIT_MS + HANDOFF_REFETCH_MS * 2);
  expect(screen.getByText(deadlineText)).toBeTruthy();
  expect(screen.queryByText(lostText)).toBeNull();
  // A reopened stream refetches by itself: the notice adds no refetch of its own.
  expect(reviewRefetches()).toBe(review);
});

test("a late pick-up after the connection-lost wording switches the notice to picked up", async () => {
  mountProbe();
  await settle();
  probe.mode = "fail";
  const { update } = mount({ agent: idle });
  await send();
  await settle(HANDOFF_REFETCH_MS * 2);
  expect(screen.getByText(lostText)).toBeTruthy();
  update({ agent: { ...idle, pickedUpAt: pickedAt } });
  expect(screen.getByText(pickedText)).toBeTruthy();
  expect(screen.queryByText(lostText)).toBeNull();
});
