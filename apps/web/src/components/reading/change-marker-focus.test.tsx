import { type RenderedBlock, SHORTCUT_DEFAULTS, type ThreadView } from "@recense/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShortcutHintKeys, ShortcutProvider } from "../../lib/use-shortcut.tsx";
import { CommentSurface } from "../../test/comment-surface.tsx";
import { BlockReader } from "./BlockReader.tsx";

const block: RenderedBlock = {
  id: "overview-12345678",
  section: "overview",
  kind: "paragraph",
  text: "Plant a seed today.",
  html: "<p>Plant a seed today.</p>",
};
const thread: ThreadView = {
  id: "11111111-1111-4111-8111-111111111111",
  createdOn: 1,
  state: "answered",
  target: { kind: "writeup-span", blockId: block.id, quote: "seed", prefix: "Plant a ", suffix: " today." },
  placement: { status: "placed", location: { kind: "writeup-span", blockId: block.id, start: 8, end: 12 } },
  comments: [
    { id: "22222222-2222-4222-8222-222222222222", author: "user", body: "Dig deeper", sent: true, sentOn: 1 },
    {
      id: "33333333-3333-4333-8333-333333333333",
      author: "agent",
      body: "Done",
      outcome: "fixed",
      sent: false,
      sentOn: null,
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("Highlight", class extends Set<Range> {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(
    () => [new DOMRect(50, 100, 200, 20)] as unknown as DOMRectList,
  );
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [new DOMRect(50, 100, 200, 20)] as unknown as DOMRectList,
  );
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CommentSurface>
        <ShortcutProvider>
          <ShortcutHintKeys value={SHORTCUT_DEFAULTS}>
            <BlockReader
              reviewId={thread.id}
              revision={2}
              changedBlocks={[{ blockId: block.id, revision: 2 }]}
              threads={[thread]}
              groups={[{ key: "overview", blocks: [block] }]}
            />
          </ShortcutHintKeys>
        </ShortcutProvider>
      </CommentSurface>
    </QueryClientProvider>,
  );
}

test.each(["Close", "Escape"])("%s after the Changed marker returns focus to the marker", async (way) => {
  mount();
  const marker = screen.getByRole("button", { name: /asked for this change/ });
  fireEvent.click(marker);
  const dialog = screen.getByRole("dialog", { name: "Comment thread" });
  if (way === "Close") fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  else fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(marker);
});

test("a press on a toast leaves the thread view open", () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: /asked for this change/ }));
  const toast = document.body.appendChild(document.createElement("div"));
  toast.setAttribute("data-recense-toast", "");
  fireEvent.pointerDown(toast);
  expect(screen.getByRole("dialog", { name: "Comment thread" })).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  toast.remove();
});
