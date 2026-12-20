import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { copyPromisedText, copyText } from "./clipboard.ts";

const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

afterEach(() => {
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

function stubClipboard(clipboard?: Pick<Clipboard, "writeText">) {
  vi.stubGlobal("navigator", { clipboard });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

function stubCopyCommand(run: () => boolean) {
  const execCommand = vi.fn(run);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

function selectPassage(anchorOffset = 1, focusOffset = 4) {
  const node = document.createTextNode("A passage");
  document.body.append(node);
  const selection = window.getSelection();
  if (!selection) throw new Error("Missing test selection");
  selection.setBaseAndExtent(node, anchorOffset, node, focusOffset);
  return { node, selection };
}

test("writing to the clipboard succeeds without touching the selection", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  stubClipboard({ writeText });
  const { node, selection } = selectPassage();
  const range = selection.getRangeAt(0);
  const select = vi.fn(() => node);
  const execCommand = stubCopyCommand(() => false);
  const settle = vi.fn();

  copyText("some text", settle, select);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("some text");
  expect(settle).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(settle).toHaveBeenCalledExactlyOnceWith(true);
  expect(select).not.toHaveBeenCalled();
  expect(execCommand).not.toHaveBeenCalled();
  expect(selection.getRangeAt(0)).toBe(range);
});

test("a clipboard that rejects promised items falls back to copying the resolved text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const write = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText, write } });
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor() {
        throw new TypeError("Only immediate values are supported");
      }
    },
  );
  const pending = Promise.withResolvers<string>();
  const copied = copyPromisedText(pending.promise);
  expect(writeText).not.toHaveBeenCalled();
  pending.resolve("Ready");
  expect(await copied).toBe(true);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("Ready");
  expect(write).not.toHaveBeenCalled();
});

test("a delayed clipboard fallback cannot overwrite a newer copy", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  stubClipboard({ writeText });
  const pending = Promise.withResolvers<string>();
  const copied = copyPromisedText(pending.promise);
  copyText("Newer", vi.fn());
  pending.resolve("Earlier");
  expect(await copied).toBe(false);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("Newer");
});

test("an early clipboard refusal still handles a rejected text promise", async () => {
  const write = vi.fn().mockRejectedValue(new Error("Clipboard unavailable"));
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal("ClipboardItem", class {});
  const pending = Promise.withResolvers<string>();
  const copied = copyPromisedText(pending.promise);
  expect(write).toHaveBeenCalledTimes(1);
  pending.reject(new Error("Request failed"));
  await expect(copied).rejects.toThrow("Request failed");
});

test.each(["supplied node", "temporary node"])(
  "a late refusal skips the %s fallback after a newer copy",
  async (path) => {
    const pending = Promise.withResolvers<void>();
    stubClipboard({ writeText: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined) });
    const { node, selection } = selectPassage();
    const range = selection.getRangeAt(0);
    const select = vi.fn(() => node);
    const createElement = vi.spyOn(document, "createElement");
    onTestFinished(() => createElement.mockRestore());
    const execCommand = stubCopyCommand(() => true);
    const first = vi.fn();
    const second = vi.fn();

    copyText("first", first, path === "supplied node" ? select : undefined);
    copyText("second", second);
    await Promise.resolve();
    expect(second).toHaveBeenCalledExactlyOnceWith(true);
    expect(first).not.toHaveBeenCalled();

    pending.reject(new Error("Clipboard unavailable"));
    await Promise.resolve();
    expect(first).toHaveBeenCalledExactlyOnceWith(false);
    expect(execCommand).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
    expect(selection.getRangeAt(0)).toBe(range);
  },
);

test("a refusal before the next copy still runs the fallback", async () => {
  const pending = Promise.withResolvers<void>();
  stubClipboard({ writeText: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined) });
  const execCommand = stubCopyCommand(() => true);
  const first = vi.fn();
  const second = vi.fn();

  copyText("first", first);
  pending.reject(new Error("Clipboard unavailable"));
  await Promise.resolve();
  expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
  expect(first).toHaveBeenCalledExactlyOnceWith(true);

  copyText("second", second);
  await Promise.resolve();
  expect(second).toHaveBeenCalledExactlyOnceWith(true);
});

test.each([
  { api: "missing", command: true },
  { api: "throws", command: false },
  { api: "rejects", command: "throws" },
])(
  "keeps the node selected and reports the command result (clipboard: $api, command: $command)",
  async ({ api, command }) => {
    const writeText = vi.fn(() => {
      if (api === "throws") throw new Error("Clipboard unavailable");
      return Promise.reject(new Error("Clipboard unavailable"));
    });
    stubClipboard(api === "missing" ? undefined : { writeText });
    const node = document.createElement("code");
    node.textContent = "text to copy";
    document.body.append(node);
    const settle = vi.fn();
    let selected: string | undefined;
    const execCommand = stubCopyCommand(() => {
      selected = window.getSelection()?.toString();
      if (command === "throws") throw new Error("Copy failed");
      return command === true;
    });

    copyText(node.textContent, settle, () => node);
    if (api === "rejects") {
      expect(settle).not.toHaveBeenCalled();
      await Promise.resolve();
    }
    expect(settle).toHaveBeenCalledExactlyOnceWith(command === true);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(selected).toBe(node.textContent);
    expect(window.getSelection()?.toString()).toBe(node.textContent);
  },
);

test("a caller that no longer wants the copy leaves the reader's selection untouched", () => {
  stubClipboard();
  const { selection } = selectPassage();
  const range = selection.getRangeAt(0);
  const execCommand = stubCopyCommand(() => true);
  const settle = vi.fn();

  copyText("some text", settle, () => null);
  expect(settle).toHaveBeenCalledExactlyOnceWith(false);
  expect(execCommand).not.toHaveBeenCalled();
  expect(selection.getRangeAt(0)).toBe(range);
});

test.each([
  { direction: "forward", anchor: 1, focus: 6, text: "  <b>two  spaces</b>", throws: false },
  {
    direction: "backward",
    anchor: 6,
    focus: 1,
    text: `https://review.example/r/?doc=${"a".repeat(8000)}`,
    throws: false,
  },
  { direction: "backward", anchor: 6, focus: 1, text: "copy fails", throws: true },
])(
  "restores a $direction selection after the temporary copy (command throws: $throws)",
  ({ anchor, focus, text, throws }) => {
    stubClipboard();
    const { node, selection } = selectPassage(anchor, focus);
    const settle = vi.fn();
    const observed: { text?: string; span?: HTMLSpanElement | null } = {};
    const execCommand = stubCopyCommand(() => {
      observed.text = selection.toString();
      observed.span = document.body.querySelector("span");
      if (throws) throw new Error("Copy failed");
      return true;
    });

    copyText(text, settle);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(observed.text).toBe(text);
    expect(observed.span?.getAttribute("aria-hidden")).toBe("true");
    expect(observed.span?.childElementCount).toBe(0);
    expect(observed.span?.classList.contains("whitespace-pre")).toBe(true);
    expect(document.body.childNodes).toHaveLength(1);
    expect(document.body.firstChild).toBe(node);
    expect(selection.anchorNode).toBe(node);
    expect(selection.anchorOffset).toBe(anchor);
    expect(selection.focusNode).toBe(node);
    expect(selection.focusOffset).toBe(focus);
    expect(settle).toHaveBeenCalledExactlyOnceWith(!throws);
  },
);

test("an empty selection stays empty after a temporary copy", () => {
  stubClipboard();
  stubCopyCommand(() => true);
  const settle = vi.fn();
  copyText("some text", settle);
  expect(settle).toHaveBeenCalledExactlyOnceWith(true);
  expect(document.body.childNodes).toHaveLength(0);
  expect(window.getSelection()?.rangeCount).toBe(0);
});

test("an invalid saved selection is cleared and the copy still settles", () => {
  stubClipboard();
  const { node, selection } = selectPassage();
  stubCopyCommand(() => {
    node.data = "";
    return true;
  });
  const settle = vi.fn();
  copyText("some text", settle);
  expect(settle).toHaveBeenCalledExactlyOnceWith(true);
  expect(selection.rangeCount).toBe(0);
  expect(document.body.childNodes).toHaveLength(1);
});

test("a missing copy command reports failure", () => {
  stubClipboard();
  Object.defineProperty(document, "execCommand", { configurable: true, value: undefined });
  const settle = vi.fn();
  copyText("some text", settle);
  expect(settle).toHaveBeenCalledExactlyOnceWith(false);
});

test("a missing selection skips the command", () => {
  stubClipboard();
  const getSelection = vi.spyOn(window, "getSelection").mockReturnValue(null);
  onTestFinished(() => getSelection.mockRestore());
  const execCommand = stubCopyCommand(() => true);
  const settle = vi.fn();
  copyText("some text", settle);
  expect(settle).toHaveBeenCalledExactlyOnceWith(false);
  expect(execCommand).not.toHaveBeenCalled();
  expect(document.body.childNodes).toHaveLength(0);
});
