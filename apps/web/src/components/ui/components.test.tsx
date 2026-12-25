import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Check, ChevronRight, Search } from "lucide-react";
import { createRef, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, expect, test, vi } from "vitest";
import { keyAlreadyHandled } from "../../lib/tooltip-escape.ts";
import { tabTo } from "../../test/tab-to.ts";
import { Banner } from "./Banner.tsx";
import { Button } from "./Button.tsx";
import { Checkbox } from "./Checkbox.tsx";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";
import { IconButton } from "./IconButton.tsx";
import { AnchoredMenu, Menu } from "./Menu.tsx";
import type { MenuOrigin } from "./menu-origin.ts";
import { PairingCodeInput } from "./PairingCodeInput.tsx";
import { RadioGroup } from "./RadioGroup.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { Select } from "./Select.tsx";
import { Sheet } from "./Sheet.tsx";
import { Tabs } from "./Tabs.tsx";
import { Textarea } from "./Textarea.tsx";
import { TextField } from "./TextField.tsx";
import { ToastProvider, useToast } from "./Toast.tsx";
import { Tooltip, TooltipProvider } from "./Tooltip.tsx";
import { cn } from "./utils.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function mount(children: ReactNode) {
  return render(children, { wrapper: TooltipProvider });
}

test("class merging keeps numeric type sizes, text colors, font families and the custom shadow scale distinct", () => {
  expect(cn("text-13 text-fg-1", "text-12 text-success-fg")).toBe("text-12 text-success-fg");
  expect(cn("font-sans font-medium", "font-mono")).toBe("font-medium font-mono");
  expect(cn("shadow-1", "shadow-3")).toBe("shadow-3");
  expect(cn("shadow-inset", "shadow-none")).toBe("shadow-none");
});

test.each(["sm", "md", "lg"] as const)("primary Button retains inverse colours and the %s type size", (size) => {
  mount(
    <Button variant="primary" size={size}>
      Save
    </Button>,
  );
  const classes = screen.getByRole("button", { name: "Save" }).classList;
  expect(classes.contains("bg-inverse")).toBe(true);
  expect(classes.contains("text-fg-inverse")).toBe(true);
  expect(classes.contains(size === "sm" ? "text-12" : size === "lg" ? "text-14" : "text-13")).toBe(true);
  expect(classes.contains("leading-(--lh-snug)")).toBe(true);
});

test("icons are decorative by default and labelled icons have an image role", () => {
  const { container, rerender } = render(<Icon icon={Check} />);
  const svg = container.querySelector("svg");
  expect(svg?.getAttribute("aria-hidden")).toBe("true");
  expect(svg?.getAttribute("width")).toBe("16");
  expect(svg?.getAttribute("stroke-width")).toBe("1.75");
  rerender(<Icon icon={Check} label="Approved" size={18} />);
  expect(screen.getByRole("img", { name: "Approved" }).getAttribute("aria-hidden")).toBeNull();
});

test("Button defaults to type button, supports submit, and loading disables activation", () => {
  const onClick = vi.fn();
  const { rerender } = mount(<Button onClick={onClick}>Save</Button>);
  const button = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(button.type).toBe("button");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
  rerender(
    <Button loading type="submit" onClick={onClick}>
      Save
    </Button>,
  );
  expect(button.type).toBe("submit");
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});

test("Button asChild decorates a link, including icons and shortcut, and blocks loading links", () => {
  const onClick = vi.fn((event) => event.preventDefault());
  const { rerender } = mount(
    <Button asChild icon={Check} iconRight={ChevronRight} kbd="J">
      <a href="/devices" onClick={onClick}>
        Devices
      </a>
    </Button>,
  );
  const link = screen.getByRole("link", { name: "Devices J" });
  expect(link.className).toContain("inline-flex");
  expect(link.querySelectorAll("svg")).toHaveLength(2);
  expect(link.getAttribute("type")).toBeNull();
  fireEvent.click(link);
  expect(onClick).toHaveBeenCalledOnce();
  rerender(
    <Button asChild loading>
      <a href="/devices" onClick={onClick}>
        Devices
      </a>
    </Button>,
  );
  expect(link.getAttribute("aria-busy")).toBe("true");
  expect(link.getAttribute("aria-disabled")).toBe("true");
  expect(link.tabIndex).toBe(-1);
  fireEvent.click(link);
  expect(onClick).toHaveBeenCalledOnce();
});

test("IconButton uses its label and toggle state, and forwards its ref through Tooltip", () => {
  const ref = createRef<HTMLButtonElement>();
  mount(<IconButton ref={ref} icon={Check} label="Show inbox" pressed badge={3} />);
  const button = screen.getByRole("button", { name: "Show inbox, 3" });
  expect(button.getAttribute("aria-label")).toBe("Show inbox");
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(ref.current).toBe(button);
  expect(within(button).getByText("3").getAttribute("aria-hidden")).toBe("true");
});

test("IconButton asChild preserves the link and supplies its icon", () => {
  mount(
    <IconButton asChild icon={Check} label="Inbox">
      <a href="/">Inbox</a>
    </IconButton>,
  );
  expect(screen.getByRole("link", { name: "Inbox" }).querySelector("svg")).toBeTruthy();
});

test("IconButton keeps caller label ids alongside its badge label", () => {
  mount(
    <>
      <span id="review-name">Review</span>
      <span id="review-number">2</span>
      <IconButton icon={Check} label="Comments" badge={3} aria-labelledby="review-name review-number" />
    </>,
  );
  const button = screen.getByRole("button", { name: "Review 2 Comments, 3" });
  const ids = button.getAttribute("aria-labelledby")?.split(" ");
  expect(ids?.slice(0, 2)).toEqual(["review-name", "review-number"]);
  expect(ids).toHaveLength(3);
  expect(ids?.[2] && document.getElementById(ids[2])?.textContent).toBe("Comments, 3");
});

test("Tooltip shows its content and key cap on keyboard focus", async () => {
  mount(
    <Tooltip content="Next file" kbd="J">
      <Button>Next</Button>
    </Tooltip>,
  );
  tabTo(screen.getByRole("button", { name: "Next" }));
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip.textContent).toBe("Next fileJ");
});

test("Escape returns focus from a comment thread without a tooltip, then Tab shows it", async () => {
  mount(
    <Sheet title="Comment thread" trigger={<IconButton label="Open comment" icon={Check} />}>
      One comment
    </Sheet>,
  );
  const button = screen.getByRole("button", { name: "Open comment" });
  fireEvent.click(button);
  const thread = await screen.findByRole("dialog", { name: "Comment thread" });
  fireEvent.keyDown(thread, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => button.blur());
  tabTo(button);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Open comment");
});

test("releasing Tab after Escape closes a Dialog keeps the opener's tooltip closed", async () => {
  mount(<ControlledModalExample kind="dialog" />);
  const opener = screen.getByRole("button", { name: "Open modal" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const dialog = screen.getByRole("alertdialog");
  fireEvent.keyDown(dialog, { key: "Tab" });
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
  fireEvent.keyUp(opener, { key: "Tab" });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test.each([false, true])("a pointer press during Tab keeps the tooltip closed (from a frame %s)", (fromFrame) => {
  mount(
    <>
      <iframe title="Document" />
      <IconButton icon={Check} label="Next" />
    </>,
  );
  const button = screen.getByRole("button", { name: "Next" });
  fireEvent.keyDown(document, { key: "Tab" });
  if (fromFrame) act(() => screen.getByTitle("Document").focus());
  fireEvent.pointerDown(button);
  act(() => button.focus());
  fireEvent.pointerUp(button);
  fireEvent.keyUp(button, { key: "Tab" });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test.each(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Tab"])(
  "%s permits keyboard focus until the end of the key press",
  (key) => {
    mount(<IconButton icon={Check} label="Next" />);
    const button = screen.getByRole("button", { name: "Next" });
    fireEvent.keyDown(document, { key, shiftKey: key === "Tab" });
    act(() => button.focus());
    expect(screen.getByRole("tooltip").textContent).toBe("Next");
    fireEvent.keyUp(button, { key });
    act(() => button.blur());
    act(() => button.focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
  },
);

test.each(["pointer", "task", "blur", "Escape", "Enter"])(
  "%s clears keyboard navigation before a returned focus",
  (end) => {
    vi.useFakeTimers();
    mount(<IconButton icon={Check} label="Next" />);
    const button = screen.getByRole("button", { name: "Next" });
    fireEvent.keyDown(document, { key: "Tab" });
    if (end === "pointer") fireEvent.pointerDown(document);
    else if (end === "task") act(() => vi.advanceTimersByTime(0));
    else if (end === "blur") fireEvent.blur(window);
    else fireEvent.keyDown(document, { key: end });
    act(() => button.focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
  },
);

test("Tooltip keeps its button across disabled changes and shows only the action on disabled hover", async () => {
  const control = (disabled: boolean) => (
    <Tooltip content="Next file" kbd="N">
      <Button disabled={disabled}>Next</Button>
    </Tooltip>
  );
  const { rerender } = mount(control(true));
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Next" });
  rerender(control(false));
  expect(screen.getByRole("button", { name: "Next" })).toBe(button);
  tabTo(button);
  const enabled = await screen.findByRole("tooltip");
  expect(button.getAttribute("aria-describedby")).toBe(enabled.id);
  expect(enabled.textContent).toBe("Next fileN");
  act(() => button.blur());
  rerender(control(true));
  expect(screen.getByRole("button", { name: "Next" })).toBe(button);
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole("tooltip")).toBeNull();
  if (!button.parentElement) throw new Error("Missing disabled hover target");
  fireEvent.pointerMove(button.parentElement, { pointerType: "mouse" });
  expect((await screen.findByRole("tooltip")).textContent).toBe("Next file");
});

test("Escape closes a Tooltip inside a Sheet before the Sheet or the app can act", async () => {
  mount(
    <Sheet title="Inbox" trigger={<Button>Open inbox</Button>}>
      <Tooltip content="Open this review">
        <Button>Review</Button>
      </Tooltip>
    </Sheet>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open inbox" }));
  const sheet = await screen.findByRole("dialog", { name: "Inbox" });
  const trigger = within(sheet).getByRole("button", { name: "Review" });
  tabTo(trigger);
  expect((await screen.findByRole("tooltip", { hidden: true })).textContent).toBe("Open this review");

  const dismissOffer = vi.fn();
  const appListener = vi.fn((event: KeyboardEvent) => {
    if (event.key === "Escape" && !keyAlreadyHandled(event)) dismissOffer();
  });
  document.addEventListener("keydown", appListener, { once: true });
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Inbox" })).toBe(sheet);
  expect(appListener).toHaveBeenCalledOnce();
  expect(dismissOffer).not.toHaveBeenCalled();

  fireEvent.keyDown(trigger, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Tooltip content is hidden for a trigger with no box and visible for a trigger inside the viewport", async () => {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(600);
  mount(
    <Tooltip content="Mark as viewed">
      <Button>Viewed</Button>
    </Tooltip>,
  );
  const trigger = screen.getByRole("button", { name: "Viewed" });
  const bounds = vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect());
  tabTo(trigger);
  const tooltip = await screen.findByRole("tooltip", { hidden: true });
  const wrapper = tooltip.closest<HTMLElement>("[data-radix-popper-content-wrapper]");
  await waitFor(() => expect(wrapper?.style.visibility).toBe("hidden"));
  bounds.mockReturnValue(new DOMRect(100, 100, 80, 32));
  fireEvent.resize(window);
  await waitFor(() => expect(wrapper?.style.visibility).toBe(""));
  expect(screen.getByRole("tooltip")).toBe(tooltip);
});

test("IconButton works without a TooltipProvider", async () => {
  const onClick = vi.fn();
  render(<IconButton icon={Check} label="Approve" onClick={onClick} />);
  const button = screen.getByRole("button", { name: "Approve" });
  tabTo(button);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Approve");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});

test("Sheet works without a TooltipProvider and one Escape closes it with Close focused", async () => {
  render(
    <Sheet title="Inbox" trigger={<Button>Open inbox</Button>}>
      Reviews
    </Sheet>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open inbox" }));
  expect(screen.getByRole("dialog", { name: "Inbox" })).toBeTruthy();
  const close = screen.getByRole("button", { name: "Close" });
  act(() => close.focus());
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.keyDown(close, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Menu works without a TooltipProvider", async () => {
  const onSelect = vi.fn();
  render(<Menu label="More" items={[{ label: "Copy link", onSelect }]} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const item = await screen.findByRole("menuitem", { name: "Copy link" });
  fireEvent.click(item);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith();
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("a dialog item receives the menu's last placement after the menu unmounts", async () => {
  const onSelect = vi.fn(() => expect(screen.queryByRole("menu")).toBeNull());
  mount(<Menu label="More" items={[{ label: "Rename", opensDialog: true, onSelect }]} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(new DOMRect(670, 320, 220, 100));
  const { side, align } = menu.dataset;
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
  await waitFor(() =>
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({
      rect: { left: 670, top: 320, right: 890, bottom: 420 },
      side,
      align,
    }),
  );
});

function RadioMenuExample({ onValueChange }: { onValueChange: (value: string) => void }) {
  const [value, setValue] = useState("one");
  return (
    <Menu
      label="Choose revision"
      items={[
        {
          radioGroup: {
            value,
            onValueChange: (next) => {
              setValue(next);
              onValueChange(next);
            },
            items: [
              { value: "one", label: "First", hint: "Earlier" },
              { value: "two", label: "Second", hint: "Newest" },
            ],
          },
        },
      ]}
    />
  );
}

test("Menu radio groups expose checked items with hints and select by keyboard", async () => {
  const onValueChange = vi.fn();
  mount(<RadioMenuExample onValueChange={onValueChange} />);
  const trigger = screen.getByRole("button", { name: "Choose revision" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const first = await screen.findByRole("menuitemradio", { name: "First Earlier" });
  const second = screen.getByRole("menuitemradio", { name: "Second Newest" });
  expect(first.getAttribute("aria-checked")).toBe("true");
  expect(second.getAttribute("aria-checked")).toBe("false");
  act(() => second.focus());
  fireEvent.keyDown(second, { key: "Enter" });
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith("two");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect((await screen.findByRole("menuitemradio", { name: "Second Newest" })).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.getByRole("menuitemradio", { name: "First Earlier" }).getAttribute("aria-checked")).toBe("false");
});

test("neighbouring tooltips retain their shared provider skip delay", () => {
  vi.useFakeTimers();
  mount(
    <>
      <IconButton label="First" icon={Check} />
      <IconButton label="Second" icon={Check} />
    </>,
  );
  fireEvent.pointerMove(screen.getByRole("button", { name: "First" }), { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(349));
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("tooltip").textContent).toBe("First");
  fireEvent.pointerMove(screen.getByRole("button", { name: "Second" }), { pointerType: "mouse" });
  expect(screen.getByRole("tooltip").textContent).toBe("Second");
});

function TabsExample({ onChange }: { onChange: (value: string) => void }) {
  const [value, setValue] = useState("writeup");
  return (
    <Tabs
      label="Reading pane"
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
      items={[
        { id: "writeup", label: "Writeup", count: 0, "aria-controls": "writeup-panel" },
        { id: "docs", label: "Docs", hidden: true },
        { id: "diff", label: "Diff", count: 2 },
        { id: "comments", label: "Comments", count: 3, accent: true },
      ]}
    />
  );
}

test("Tabs select and focus with arrows, wrap, Home and End, skipping hidden items", () => {
  const onChange = vi.fn();
  mount(<TabsExample onChange={onChange} />);
  const tabs = screen.getAllByRole("tab");
  expect(screen.queryByRole("tab", { name: "Docs" })).toBeNull();
  expect(screen.queryByText("0")).toBeNull();
  expect(tabs[0]?.classList.contains("aria-selected:after:bg-fg-1")).toBe(true);
  expect(tabs[0]?.classList.contains("focus-visible:shadow-[inset_0_0_0_2px_var(--focus-color)]")).toBe(true);
  expect(tabs[0]?.getAttribute("aria-controls")).toBe("writeup-panel");
  expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  const steps = [
    ["ArrowRight", 1, "diff"],
    ["ArrowRight", 2, "comments"],
    ["ArrowRight", 0, "writeup"],
    ["ArrowLeft", 2, "comments"],
    ["Home", 0, "writeup"],
    ["End", 2, "comments"],
  ] as const;
  act(() => tabs[0]?.focus());
  for (const [key, index, value] of steps) {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
    expect(onChange).toHaveBeenLastCalledWith(value);
    expect(document.activeElement).toBe(tabs[index]);
    expect(tabs[index]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[index]]);
  }
});

test("Tabs generate unique ids across multiple panes", () => {
  const items = [{ id: "writeup", label: "Writeup" }];
  mount(
    <>
      <Tabs label="First" value="writeup" items={items} />
      <Tabs label="Second" value="writeup" items={items} />
    </>,
  );
  const ids = screen.getAllByRole("tab").map((tab) => tab.id);
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(2);
});

test("Tabs describe a text count with a tooltip and keep numeric counts unchanged", async () => {
  const description = "2 unsent, 5 not resolved, 9 threads in all";
  mount(
    <Tabs
      label="Reading pane"
      value="comments"
      items={[
        { id: "docs", label: "Docs", count: 2 },
        { id: "comments", label: "Comments", count: "2 / 5 / 9", countLabel: description, accent: true },
      ]}
    />,
  );
  const docs = screen.getByRole("tab", { name: "Docs 2" });
  const numeric = within(docs).getByText("2");
  expect(numeric.hasAttribute("aria-hidden")).toBe(false);
  expect(numeric.className).toContain("bg-active");
  const comments = screen.getByRole("tab", { name: `Comments ${description}` });
  const bubble = within(comments).getByText("2 / 5 / 9");
  expect(bubble.getAttribute("aria-hidden")).toBe("true");
  expect(bubble.className).toContain("bg-accent");
  fireEvent.pointerMove(bubble, { pointerType: "mouse" });
  expect((await screen.findByRole("tooltip")).textContent).toBe(description);
  expect(screen.getByRole("tab", { name: `Comments ${description}` })).toBe(comments);
});

test.each(["missing", "docs"])("Tabs keep a visible tab stop when value %s is not visible", (value) => {
  mount(
    <Tabs
      label="Reading pane"
      value={value}
      items={[
        { id: "docs", label: "Docs", hidden: true },
        { id: "writeup", label: "Writeup" },
        { id: "diff", label: "Diff" },
      ]}
    />,
  );
  expect(screen.getAllByRole("tab").map((tab) => tab.tabIndex)).toEqual([0, -1]);
  expect(screen.getByRole("tab", { name: "Writeup" }).getAttribute("aria-selected")).toBe("false");
});

function SegmentedExample({ onChange }: { onChange: (value: string) => void }) {
  const [value, setValue] = useState("split");
  return (
    <SegmentedControl
      label="Diff layout"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      options={[
        { value: "split", label: "Split" },
        { value: "unified", label: "Unified" },
      ]}
    />
  );
}

test("SegmentedControl follows value and changes selection and focus with all arrows", () => {
  const onChange = vi.fn();
  mount(<SegmentedExample onChange={onChange} />);
  const split = screen.getByRole("radio", { name: "Split" });
  const unified = screen.getByRole("radio", { name: "Unified" });
  expect(split.getAttribute("aria-checked")).toBe("true");
  for (const key of ["ArrowRight", "ArrowDown"]) {
    fireEvent.keyDown(split, { key });
    expect(onChange).toHaveBeenLastCalledWith("unified");
    expect(document.activeElement).toBe(unified);
    expect(unified.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(unified, { key });
    expect(onChange).toHaveBeenLastCalledWith("split");
  }
  for (const key of ["ArrowLeft", "ArrowUp"]) {
    fireEvent.keyDown(split, { key });
    expect(onChange).toHaveBeenLastCalledWith("unified");
    fireEvent.keyDown(unified, { key });
    expect(onChange).toHaveBeenLastCalledWith("split");
  }
});

test("SegmentedControl skips disabled segments and still calls onChange for selected Home/End", () => {
  const onChange = vi.fn();
  const { rerender } = mount(
    <SegmentedControl
      label="Layout"
      value="first"
      onChange={onChange}
      options={[
        { value: "first", label: "First" },
        { value: "disabled", label: "Disabled", disabled: true },
        { value: "last", label: "Last" },
      ]}
    />,
  );
  const first = screen.getByRole("radio", { name: "First" });
  const disabled = screen.getByRole<HTMLButtonElement>("radio", { name: "Disabled" });
  const last = screen.getByRole("radio", { name: "Last" });
  expect([first.tabIndex, disabled.tabIndex, last.tabIndex]).toEqual([0, -1, -1]);
  expect(disabled.disabled).toBe(true);
  expect(disabled.classList.contains("disabled:hover:text-fg-3")).toBe(true);
  fireEvent.keyDown(first, { key: "Home" });
  expect(onChange).toHaveBeenLastCalledWith("first");
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement).toBe(last);
  expect(onChange).toHaveBeenLastCalledWith("last");
  fireEvent.keyDown(last, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(first);
  rerender(
    <SegmentedControl
      label="Layout"
      value="last"
      onChange={onChange}
      options={[
        { value: "first", label: "First" },
        { value: "last", label: "Last" },
      ]}
    />,
  );
  onChange.mockClear();
  fireEvent.keyDown(screen.getByRole("radio", { name: "Last" }), { key: "End" });
  expect(onChange).toHaveBeenCalledExactlyOnceWith("last");
});

test("Menu opens from the keyboard, skips headings, separators and disabled items, and selects", async () => {
  const onSelect = vi.fn();
  mount(
    <Menu
      label="More"
      items={[
        { heading: "Review" },
        { label: "Unavailable", disabled: true },
        { label: "Copy link", icon: Check, onSelect },
        { separator: true },
        { label: "Devices" },
      ]}
    />,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  const menu = await screen.findByRole("menu");
  expect(within(menu).getAllByRole("menuitem")).toHaveLength(3);
  expect(within(menu).getByRole("separator")).toBeTruthy();
  expect(within(menu).getByText("Review").hasAttribute("tabindex")).toBe(false);
  const copy = within(menu).getByRole("menuitem", { name: "Copy link" });
  await waitFor(() => expect(document.activeElement).toBe(copy));
  fireEvent.keyDown(copy, { key: "Enter" });
  expect(onSelect).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("Menu asChild navigation retains the link and its decorations", async () => {
  const onClick = vi.fn((event) => event.preventDefault());
  mount(
    <Menu
      label="Navigate"
      defaultOpen
      items={[
        {
          label: "Devices",
          icon: Check,
          hint: "Manage",
          asChild: true,
          children: (
            <a href="/devices" onClick={onClick}>
              Devices
            </a>
          ),
        },
      ]}
    />,
  );
  const item = await screen.findByRole("menuitem", { name: "Devices Manage" });
  expect(item.tagName).toBe("A");
  expect(item.getAttribute("href")).toBe("/devices");
  expect(item.querySelector("svg")).toBeTruthy();
  fireEvent.click(item);
  expect(onClick).toHaveBeenCalledOnce();
});

test("Menu preserves the browser context menu inside its content", async () => {
  mount(
    <Menu
      label="Navigate"
      defaultOpen
      items={[{ label: "Devices", asChild: true, children: <a href="/devices">Devices</a> }]}
    />,
  );
  const menu = await screen.findByRole("menu");
  expect(fireEvent.contextMenu(menu)).toBe(true);
  expect(fireEvent.contextMenu(within(menu).getByRole("menuitem", { name: "Devices" }))).toBe(true);
});

function AnchoredMenuExample({
  focusFirstItem = false,
  onSelect,
  onOutside,
}: {
  focusFirstItem?: boolean;
  onSelect?: () => void;
  onOutside?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const row = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button ref={row} onClick={() => setOpen(true)}>
        Row
      </Button>
      <Button onClick={onOutside}>Outside</Button>
      <AnchoredMenu
        label="Row actions"
        open={open}
        onOpenChange={setOpen}
        anchor={{ x: 20, y: 40, width: 0, height: 0 }}
        focusFirstItem={focusFirstItem}
        returnFocus={() => row.current}
        items={[
          { heading: "Review" },
          { label: "Unavailable", disabled: true },
          { separator: true },
          { label: "Copy link", onSelect },
          { label: "Devices" },
        ]}
      />
    </>
  );
}

test.each([false, true])(
  "AnchoredMenu chooses initial focus for its opening gesture (keyboard: %s)",
  async (keyboard) => {
    const onSelect = vi.fn();
    mount(<AnchoredMenuExample focusFirstItem={keyboard} onSelect={onSelect} />);
    const menu = await screen.findByRole("menu", { name: "Row actions" });
    const first = within(menu).getByRole("menuitem", { name: "Copy link" });
    await waitFor(() => expect(document.activeElement).toBe(keyboard ? first : menu));
    expect(fireEvent.contextMenu(menu)).toBe(false);
    if (keyboard) {
      fireEvent.keyDown(first, { key: "Enter" });
      expect(onSelect).toHaveBeenCalledOnce();
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Row" })));
    }
  },
);

test("AnchoredMenu focuses the first item only once per keyboard opening", async () => {
  mount(<AnchoredMenuExample focusFirstItem />);
  const menu = await screen.findByRole("menu", { name: "Row actions" });
  const first = within(menu).getByRole("menuitem", { name: "Copy link" });
  const second = within(menu).getByRole("menuitem", { name: "Devices" });
  await waitFor(() => expect(document.activeElement).toBe(first));
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(second));
  act(() => menu.focus());
  await waitFor(() => expect(document.activeElement).not.toBe(first));
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  const row = screen.getByRole("button", { name: "Row" });
  await waitFor(() => expect(document.activeElement).toBe(row));
  fireEvent.click(row);
  const reopened = await screen.findByRole("menu", { name: "Row actions" });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(reopened).getByRole("menuitem", { name: "Copy link" })),
  );
});

test("AnchoredMenu lets an outside button receive its click and keep focus", async () => {
  const onOutside = vi.fn();
  mount(<AnchoredMenuExample onOutside={onOutside} />);
  await screen.findByRole("menu");
  expect(document.body.style.pointerEvents).not.toBe("none");
  const button = screen.getByRole("button", { name: "Outside" });
  fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
  // happy-dom does not perform the browser's pointerdown focus default.
  act(() => button.focus());
  fireEvent.click(button, { detail: 1 });
  expect(onOutside).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(button));
});

test("AnchoredMenu closes on outside scroll, preserves inside scroll, and cleans up after closing", async () => {
  mount(<AnchoredMenuExample />);
  const menu = await screen.findByRole("menu");
  fireEvent.scroll(menu);
  fireEvent.scroll(within(menu).getByRole("menuitem", { name: "Copy link" }));
  expect(screen.getByRole("menu")).toBe(menu);
  fireEvent.scroll(document);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  const row = screen.getByRole("button", { name: "Row" });
  await waitFor(() => expect(document.activeElement).toBe(row));
  fireEvent.scroll(document);
  fireEvent.click(row);
  await screen.findByRole("menu");
  fireEvent.scroll(row);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test("Menu opened inside a Sheet is above the modal content", async () => {
  mount(
    <Sheet open title="Inbox">
      <Menu label="More" items={[{ label: "Open" }]} />
    </Sheet>,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "ArrowDown" });
  expect((await screen.findByRole("menu")).classList.contains("z-[calc(var(--z-sheet)+2)]")).toBe(true);
});

test("Menu supports duplicate item and heading labels with distinct keys", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    mount(
      <Menu
        label="More"
        defaultOpen
        items={[
          { heading: "Files" },
          { label: "Open" },
          { separator: true },
          { heading: "Files" },
          { label: "Open" },
          { separator: true },
        ]}
      />,
    );
    expect(await screen.findAllByRole("menuitem", { name: "Open" })).toHaveLength(2);
    expect(screen.getAllByText("Files")).toHaveLength(2);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

test("controlled bottom Sheet has a labelled dialog, description and grab handle; Escape closes it", () => {
  const onOpenChange = vi.fn();
  mount(
    <Sheet
      open
      onOpenChange={onOpenChange}
      side="bottom"
      title="Send feedback"
      description="Review the instructions."
      footer={<Button>Continue</Button>}
    >
      Contents
    </Sheet>,
  );
  const dialog = screen.getByRole("dialog", { name: "Send feedback" });
  expect(dialog.querySelector("[data-sheet-grab]")).toBeTruthy();
  const descriptionId = dialog.getAttribute("aria-describedby");
  expect(descriptionId && document.getElementById(descriptionId)?.textContent).toBe("Review the instructions.");
  expect(within(dialog).getByRole("button", { name: "Continue" })).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("Sheet keeps its uncontrolled trigger API and restores focus on close", async () => {
  mount(
    <Sheet title="Inbox" trigger={<Button>Open inbox</Button>}>
      Reviews
    </Sheet>,
  );
  const trigger = screen.getByRole("button", { name: "Open inbox" });
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog", { name: "Inbox" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("Sheet closes from an overlay pointer interaction", async () => {
  const onOpenChange = vi.fn();
  mount(
    <Sheet open onOpenChange={onOpenChange} title="Inbox">
      Reviews
    </Sheet>,
  );
  // Radix registers outside pointer listeners on the next task.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const overlay = document.querySelector(".bg-overlay");
  expect(overlay).toBeTruthy();
  if (overlay) {
    fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(overlay, { button: 0, pointerType: "mouse" });
    fireEvent.click(overlay);
  }
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("Dialog exposes alertdialog, title and description", () => {
  mount(
    <Dialog
      open
      onOpenChange={vi.fn()}
      title="Revoke this phone?"
      description="It will need a new code."
      actions={<Button>Cancel</Button>}
    />,
  );
  const dialog = screen.getByRole("alertdialog", { name: "Revoke this phone?" });
  const id = dialog.getAttribute("aria-describedby");
  expect(id && document.getElementById(id)?.textContent).toBe("It will need a new code.");
});

const menuOrigin: MenuOrigin = {
  rect: { left: 1000, top: 600, right: 1220, bottom: 740 },
  side: "top",
  align: "end",
};
const dialogProps = {
  title: "Rename",
  description: "Choose a name.",
  actions: <Button>Cancel</Button>,
  onOpenChange: vi.fn(),
};

test("Dialog subscribes to layout changes only while open", () => {
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener, removeEventListener }));
  const view = mount(<Dialog {...dialogProps} origin={menuOrigin} open={false} />);
  expect(addEventListener).not.toHaveBeenCalled();

  view.rerender(<Dialog {...dialogProps} origin={menuOrigin} open />);
  expect(addEventListener).toHaveBeenCalledTimes(2);
  expect(removeEventListener).not.toHaveBeenCalled();
  view.rerender(<Dialog {...dialogProps} origin={menuOrigin} open={false} />);
  expect(removeEventListener.mock.calls).toEqual(addEventListener.mock.calls);
});

test.each([
  { layout: "desktop", origin: undefined },
  { layout: "phone", origin: menuOrigin },
])("Dialog stays centred on $layout with origin $origin", ({ layout, origin }) => {
  vi.stubGlobal("matchMedia", () => ({
    matches: layout === "desktop",
    addEventListener() {},
    removeEventListener() {},
  }));
  mount(<Dialog {...dialogProps} origin={origin} open />);
  const dialog = screen.getByRole("alertdialog");
  for (const name of ["top-1/2", "left-1/2", "-translate-x-1/2", "-translate-y-1/2"]) {
    expect(dialog.classList.contains(name)).toBe(true);
  }
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
});

test("an open menu Dialog takes its menu's place when leaving the phone layout and centres when returning", () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => media);
  vi.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(() => (media.matches ? 1440 : 390));
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  mount(<Dialog {...dialogProps} origin={menuOrigin} open />);
  const dialog = screen.getByRole("alertdialog");
  function expectCentringClasses(centred: boolean) {
    for (const name of ["top-1/2", "left-1/2", "-translate-x-1/2", "-translate-y-1/2"]) {
      expect(dialog.classList.contains(name)).toBe(centred);
    }
  }
  function setDesktop(matches: boolean) {
    act(() => {
      media.matches = matches;
      media.dispatchEvent(new Event("change"));
    });
  }

  expectCentringClasses(true);
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
  setDesktop(true);
  expectCentringClasses(false);
  expect([dialog.style.left, dialog.style.top]).toEqual(["780px", "540px"]);
  setDesktop(false);
  expectCentringClasses(true);
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
});

test("a desktop Dialog keeps its menu corner as its content or viewport resizes", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let contentResized: () => void = () => {};
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(update: () => void) {
        contentResized = update;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const width = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
  const height = vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  const contentHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  const view = mount(<Dialog {...dialogProps} origin={menuOrigin} open={false} />);
  view.rerender(<Dialog {...dialogProps} origin={menuOrigin} open />);
  const dialog = screen.getByRole("alertdialog");
  expect([dialog.style.left, dialog.style.top]).toEqual(["780px", "540px"]);
  expect(observe).toHaveBeenCalledWith(dialog, { box: "border-box" });
  for (const name of ["top-1/2", "left-1/2", "-translate-x-1/2", "-translate-y-1/2"]) {
    expect(dialog.classList.contains(name)).toBe(false);
  }
  contentHeight.mockReturnValue(300);
  act(contentResized);
  expect([dialog.style.left, dialog.style.top]).toEqual(["780px", "440px"]);
  width.mockReturnValue(960);
  height.mockReturnValue(680);
  fireEvent(window, new Event("resize"));
  expect([dialog.style.left, dialog.style.top]).toEqual(["512px", "372px"]);
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test("a placed Dialog follows the visual viewport as it scrolls and resizes", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const viewport = Object.assign(new EventTarget(), { offsetLeft: 100, offsetTop: 80, width: 600, height: 400 });
  vi.stubGlobal("visualViewport", viewport);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  const view = mount(<Dialog {...dialogProps} origin={menuOrigin} open />);
  const dialog = screen.getByRole("alertdialog");
  expect([dialog.style.left, dialog.style.top]).toEqual(["252px", "272px"]);

  viewport.offsetLeft = 160;
  viewport.offsetTop = 90;
  viewport.dispatchEvent(new Event("scroll"));
  expect([dialog.style.left, dialog.style.top]).toEqual(["312px", "282px"]);
  viewport.width = 750;
  viewport.height = 350;
  viewport.dispatchEvent(new Event("resize"));
  expect([dialog.style.left, dialog.style.top]).toEqual(["462px", "232px"]);

  view.rerender(<Dialog {...dialogProps} origin={menuOrigin} open={false} />);
  viewport.dispatchEvent(new Event("scroll"));
  viewport.dispatchEvent(new Event("resize"));
  expect([dialog.style.left, dialog.style.top]).toEqual(["", ""]);
});

test("a Dialog wider than the visual viewport stays put horizontally as the user pans", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const viewport = Object.assign(new EventTarget(), { offsetLeft: 900, offsetTop: 500, width: 320, height: 400 });
  vi.stubGlobal("visualViewport", viewport);
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
  mount(<Dialog {...dialogProps} origin={menuOrigin} open />);
  const dialog = screen.getByRole("alertdialog");
  expect([dialog.style.left, dialog.style.top]).toEqual(["780px", "540px"]);

  viewport.offsetLeft = 1000;
  viewport.offsetTop = 560;
  viewport.dispatchEvent(new Event("scroll"));
  expect([dialog.style.left, dialog.style.top]).toEqual(["780px", "568px"]);
});

function ControlledModalExample({
  kind,
  markCancel = false,
  removeOpener = false,
}: {
  kind: "sheet" | "dialog";
  markCancel?: boolean;
  removeOpener?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showOpener, setShowOpener] = useState(true);
  const remove = removeOpener && <Button onClick={() => setShowOpener(false)}>Remove opener</Button>;
  return (
    <>
      {showOpener && <IconButton label="Open modal" icon={Check} onClick={() => setOpen(true)} />}
      {kind === "sheet" ? (
        <Sheet open={open} onOpenChange={setOpen} title="Inbox">
          Reviews
          {remove}
        </Sheet>
      ) : (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Revoke this phone?"
          description="It will need a new code."
          actions={
            <>
              <Button variant="danger">Revoke</Button>
              <Button data-autofocus={markCancel ? "" : undefined} onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </>
          }
        >
          {remove}
        </Dialog>
      )}
    </>
  );
}

test.each(["sheet", "dialog"] as const)("controlled %s restores opener focus after Escape", async (kind) => {
  mount(<ControlledModalExample kind={kind} />);
  const opener = screen.getByRole("button", { name: "Open modal" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const modal = screen.getByRole(kind === "sheet" ? "dialog" : "alertdialog");
  fireEvent.keyDown(modal, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole(kind === "sheet" ? "dialog" : "alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test.each(["sheet", "dialog"] as const)("controlled %s falls back when its opener was removed", async (kind) => {
  mount(<ControlledModalExample kind={kind} removeOpener />);
  const opener = screen.getByRole("button", { name: "Open modal" });
  act(() => opener.focus());
  fireEvent.click(opener);
  const modal = screen.getByRole(kind === "sheet" ? "dialog" : "alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Remove opener" }));
  expect(opener.isConnected).toBe(false);
  fireEvent.keyDown(modal, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole(kind === "sheet" ? "dialog" : "alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(document.body));
});

test("Dialog initially focuses the marked Cancel action", async () => {
  mount(<ControlledModalExample kind="dialog" markCancel />);
  fireEvent.click(screen.getByRole("button", { name: "Open modal" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })));
});

test("Dialog keeps Radix's default initial focus when no action is marked", async () => {
  mount(<ControlledModalExample kind="dialog" />);
  fireEvent.click(screen.getByRole("button", { name: "Open modal" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revoke" })));
});

function ToastExample() {
  const { show } = useToast();
  return (
    <>
      <Button onClick={() => show({ title: "Link copied", tone: "success" })}>Notify</Button>
      <Button onClick={() => show({ title: "Saved", description: "Draft saved" })}>Replace</Button>
    </>
  );
}

test("Toast updates a persistent status region and expires after exactly 3.2 seconds", () => {
  vi.useFakeTimers();
  mount(
    <ToastProvider>
      <ToastExample />
    </ToastProvider>,
  );
  const region = screen.getByRole("status");
  expect(region.textContent).toBe("");
  expect(region.classList.contains("pointer-events-none")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  expect(screen.getByRole("status")).toBe(region);
  expect(region.textContent).toContain("Link copied");
  act(() => vi.advanceTimersByTime(3199));
  expect(screen.getByRole("status")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("status")).toBe(region);
  expect(region.textContent).toBe("");
});

test("a toast handle reports whether it replaced a visible toast and cannot revive an expired one", () => {
  vi.useFakeTimers();
  const { result } = renderHook(useToast, { wrapper: ToastProvider });
  let toast: ReturnType<typeof result.current.show>;
  act(() => {
    const previous = result.current.show({ title: "Editing" });
    toast = result.current.show({ title: "Saving" });
    expect(previous.replace({ title: "Discarded" })).toBe(false);
    previous.close();
  });
  act(() => {
    expect(toast.replace({ title: "Saved" })).toBe(true);
  });
  const region = screen.getByRole("status");
  expect(region.textContent).toBe("Saved");
  act(() => vi.advanceTimersByTime(3200));
  expect(region.textContent).toBe("");
  act(() => {
    expect(toast.replace({ title: "Too late" })).toBe(false);
  });
  expect(region.textContent).toBe("");
});

test("Toast replaces the previous toast, restarts expiry, and can be dismissed", () => {
  vi.useFakeTimers();
  mount(
    <ToastProvider>
      <ToastExample />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  act(() => vi.advanceTimersByTime(3000));
  fireEvent.click(screen.getByRole("button", { name: "Replace" }));
  expect(screen.getAllByRole("status")).toHaveLength(1);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.getByRole("status").textContent).toContain("Draft saved");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.getByRole("status").textContent).toBe("");
});

function ActionToast({ onSelect }: { onSelect: () => void }) {
  const { show } = useToast();
  return (
    <Button onClick={() => show({ title: "Resolved", action: { label: "Reopen", onSelect } })}>Show action</Button>
  );
}

test("a toast action closes before invoking its handler, restoring focus even after moving between buttons", () => {
  const select = vi.fn(() => expect(screen.queryByText("Resolved")).toBeNull());
  mount(
    <ToastProvider>
      <ActionToast onSelect={select} />
    </ToastProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Show action" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  const action = screen.getByRole("button", { name: "Reopen" });
  expect(action.className).toContain("[@media(pointer:coarse)]:min-h-(--touch-min)");
  tabTo(screen.getByRole("button", { name: "Dismiss" }));
  tabTo(action);
  fireEvent.click(action);
  expect(select).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
});

test.each(["focus", "hover"])("an action toast restarts its full eight seconds when %s leaves last", (last) => {
  vi.useFakeTimers();
  mount(
    <ToastProvider>
      <ActionToast onSelect={vi.fn()} />
    </ToastProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Show action" });
  fireEvent.click(trigger);
  const action = screen.getByRole("button", { name: "Reopen" });
  act(() => vi.advanceTimersByTime(7999));
  fireEvent.pointerEnter(action);
  act(() => action.focus());
  const leave = () => fireEvent.pointerLeave(action);
  const blur = () => act(() => trigger.focus());
  if (last === "focus") leave();
  else blur();
  act(() => vi.advanceTimersByTime(9000));
  expect(action.isConnected).toBe(true);
  if (last === "focus") blur();
  else leave();
  act(() => vi.advanceTimersByTime(7999));
  expect(action.isConnected).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(action.isConnected).toBe(false);
});

test.each(["Dismiss", "Replace"])("%s returns focus from a paused plain toast", (name) => {
  vi.useFakeTimers();
  mount(
    <ToastProvider>
      <ToastExample />
    </ToastProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Notify" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  tabTo(screen.getByRole("button", { name: "Dismiss" }));
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.getByText("Link copied")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name }));
  expect(screen.queryByText("Link copied")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

function ToastModalExample({
  kind,
  onInteractOutside,
}: {
  kind: "sheet" | "dialog";
  onInteractOutside?: (event: Event) => void;
}) {
  const [open, setOpen] = useState(true);
  const content = (
    <>
      <ToastExample />
      <ActionToast onSelect={() => {}} />
    </>
  );
  return kind === "sheet" ? (
    <Sheet open={open} onOpenChange={setOpen} onInteractOutside={onInteractOutside} title="Inbox">
      {content}
    </Sheet>
  ) : (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onInteractOutside={onInteractOutside}
      title="Revoke this phone?"
      description="It will need a new code."
      actions={<Button>Cancel</Button>}
    >
      {content}
    </Dialog>
  );
}

test.each(
  (["sheet", "dialog"] as const).flatMap((kind) =>
    ["mouse", "pen", "touch"].flatMap((pointerType) =>
      ["Dismiss", "Reopen"].map((name) => ({ kind, pointerType, name })),
    ),
  ),
)("Toast $name with $pointerType leaves the modal $kind open", async ({ kind, pointerType, name }) => {
  const onInteractOutside = vi.fn();
  mount(
    <ToastProvider>
      <ToastModalExample kind={kind} onInteractOutside={onInteractOutside} />
    </ToastProvider>,
  );
  // Radix installs outside-interaction listeners on the next task.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.click(screen.getByRole("button", { name: "Show action" }));
  const region = screen.getByRole("status");
  expect(region.textContent).toContain("Resolved");
  expect(document.body.style.pointerEvents).toBe("none");
  expect(region.firstElementChild?.classList.contains("pointer-events-auto")).toBe(true);
  const button = screen.getByRole("button", { name });
  fireEvent.pointerDown(button, { button: 0, pointerType });
  fireEvent.pointerUp(button, { button: 0, pointerType });
  // A browser can commit Dismiss between React's body listener and Radix's
  // document listener. Testing Library otherwise batches it until after click.
  const beforeDocument = vi.fn(() => {
    flushSync(() => {});
    return button.isConnected;
  });
  document.body.addEventListener("click", beforeDocument, { once: true });
  fireEvent.click(button);
  expect(beforeDocument).toHaveReturnedWith(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(region.textContent).toBe("");
  expect(onInteractOutside).not.toHaveBeenCalled();
  expect(screen.getByRole(kind === "sheet" ? "dialog" : "alertdialog")).toBeTruthy();
  const overlay = document.querySelector(".bg-overlay");
  expect(overlay).toBeTruthy();
  if (overlay) {
    fireEvent.pointerDown(overlay, { button: 0, pointerType });
    fireEvent.pointerUp(overlay, { button: 0, pointerType });
    fireEvent.click(overlay);
  }
  await waitFor(() => expect(screen.queryByRole(kind === "sheet" ? "dialog" : "alertdialog")).toBeNull());
  expect(onInteractOutside).toHaveBeenCalledOnce();
});

test.each(["Reopen", "Dismiss"])("Tab includes the toast both ways and %s restores sheet focus", (name) => {
  mount(
    <ToastProvider>
      <button type="button">Outside</button>
      <ToastModalExample kind="sheet" />
    </ToastProvider>,
  );
  const sheet = screen.getByRole("dialog");
  const first = within(sheet).getByRole("button", { name: "Close" });
  const last = within(sheet).getByRole("button", { name: "Show action" });
  act(() => last.focus());
  fireEvent.click(last);
  const action = screen.getByRole("button", { name: "Reopen" });
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  act(() => screen.getByText("Outside").focus());
  expect(document.activeElement).toBe(last);
  const tab = (from: HTMLElement, to: HTMLElement, shiftKey = false) => {
    expect(document.activeElement).toBe(from);
    const native = fireEvent.keyDown(from, { key: "Tab", shiftKey });
    // Only the move between the two toast buttons is native. happy-dom does not perform it.
    if ([action, dismiss].includes(from) && [action, dismiss].includes(to)) {
      expect(native).toBe(true);
      act(() => to.focus());
    } else expect(native).toBe(false);
    expect(document.activeElement).toBe(to);
  };
  tab(last, action);
  tab(action, dismiss);
  tab(dismiss, first);
  tab(first, dismiss, true);
  tab(dismiss, action, true);
  tab(action, last, true);
  tab(last, action);
  if (name === "Dismiss") tab(action, dismiss);
  fireEvent.click(name === "Dismiss" ? dismiss : action);
  expect(document.activeElement).toBe(last);
  expect(sheet.isConnected).toBe(true);
  tab(last, first);
  act(() => screen.getByText("Outside").focus());
  expect(document.activeElement).toBe(first);
});

test.each(["sheet", "dialog"] as const)("modal %s excludes toast focus but forwards other outside focus", (kind) => {
  const onInteractOutside = vi.fn();
  mount(
    <ToastProvider>
      <ToastModalExample kind={kind} onInteractOutside={onInteractOutside} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Notify" }));
  const modal = screen.getByRole(kind === "sheet" ? "dialog" : "alertdialog");
  fireEvent.focusOut(modal);
  fireEvent.focusIn(screen.getByRole("button", { name: "Dismiss" }));
  expect(onInteractOutside).not.toHaveBeenCalled();
  expect(screen.getByRole(kind === "sheet" ? "dialog" : "alertdialog")).toBeTruthy();
  fireEvent.focusOut(modal);
  fireEvent.focusIn(document.body);
  expect(onInteractOutside).toHaveBeenCalledOnce();
});

test("Banner danger is persistent and its action runs", () => {
  const onAction = vi.fn();
  mount(
    <Banner tone="danger" actionLabel="Retry" onAction={onAction}>
      Could not save.
    </Banner>,
  );
  expect(screen.getByRole("alert").textContent).toContain("Could not save.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onAction).toHaveBeenCalledOnce();
});

test("TextField forwards input props and ref and associates its label, hint and error", () => {
  const ref = createRef<HTMLInputElement>();
  const { rerender } = mount(
    <TextField label="Device name" hint="Shown on the devices page" ref={ref} name="device" icon={Search} />,
  );
  const input = screen.getByRole("textbox", { name: "Device name" });
  expect(ref.current).toBe(input);
  expect(input.getAttribute("name")).toBe("device");
  expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Shown on the devices page",
  );
  rerender(<TextField label="Device name" error="Enter a name." />);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Enter a name.");
});

test("Textarea counts controlled input and only announces near its soft limit", () => {
  const { rerender } = mount(<Textarea label="Instructions" maxLength={4000} value={"x".repeat(120)} readOnly />);
  expect(screen.getByText("120 / 4000").getAttribute("aria-live")).toBe("off");
  rerender(<Textarea label="Instructions" maxLength={4000} value={"x".repeat(3600)} readOnly />);
  expect(screen.getByText("3600 / 4000").getAttribute("aria-live")).toBe("polite");
  rerender(<Textarea label="Instructions" maxLength={4000} value={"x".repeat(4001)} readOnly />);
  expect(screen.getByRole("textbox").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("4001 / 4000")).toBeTruthy();
});

test("Textarea forwards ref and input events and counts uncontrolled changes", () => {
  const ref = createRef<HTMLTextAreaElement>();
  const onChange = vi.fn();
  mount(<Textarea label="Instructions" ref={ref} defaultValue="abc" maxLength={10} onChange={onChange} />);
  const input = screen.getByRole("textbox");
  expect(ref.current).toBe(input);
  expect(screen.getByText("3 / 10")).toBeTruthy();
  fireEvent.change(input, { target: { value: "abcdefghi" } });
  expect(screen.getByText("9 / 10").getAttribute("aria-live")).toBe("polite");
  expect(onChange).toHaveBeenCalledOnce();
});

test("uncontrolled Textarea re-reads its value after form reset and removes the listener on unmount", async () => {
  const { unmount } = mount(
    <form aria-label="Instructions form">
      <Textarea label="Instructions" defaultValue="abc" maxLength={5} />
      <Button type="reset">Reset</Button>
    </form>,
  );
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  const form = screen.getByRole("form", { name: "Instructions form" }) as HTMLFormElement;
  const removeListener = vi.spyOn(form, "removeEventListener");
  expect(input.hasAttribute("maxlength")).toBe(false);
  fireEvent.change(input, { target: { value: "abcdef" } });
  expect(screen.getByText("6 / 5")).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  act(() => form.reset());
  await waitFor(() => expect(screen.getByText("3 / 5")).toBeTruthy());
  expect(input.value).toBe("abc");
  expect(input.getAttribute("aria-invalid")).toBeNull();
  unmount();
  expect(removeListener).toHaveBeenCalledWith("reset", expect.any(Function));
  removeListener.mockRestore();
});

test.each(["sm", "md", "lg"] as const)("fields retain the correct %s line height after size overrides", (size) => {
  mount(
    <>
      <TextField label="Name" size={size} />
      <TextField label="Path" size={size} mono />
      <Select label="Layout" size={size} options={["Split"]} />
    </>,
  );
  expect(screen.getByRole("textbox", { name: "Name" }).classList.contains("leading-(--lh-body)")).toBe(true);
  expect(screen.getByRole("textbox", { name: "Path" }).classList.contains("leading-[1.6]")).toBe(true);
  expect(screen.getByRole("combobox", { name: "Layout" }).classList.contains("leading-(--lh-snug)")).toBe(true);
});

test("Select is native, supports string and object options, and keeps disabled options", () => {
  mount(<Select label="Layout" options={["Split", { value: "unified", label: "Unified", disabled: true }]} />);
  expect(screen.getByRole("combobox", { name: "Layout" }).tagName).toBe("SELECT");
  expect((screen.getByRole("option", { name: "Unified" }) as HTMLOptionElement).disabled).toBe(true);
});

test("Checkbox and RadioGroup keep native form semantics and descriptions", () => {
  const onChange = vi.fn();
  mount(
    <>
      <Checkbox label="Hide resolved" description="Keep open threads visible" />
      <RadioGroup
        label="Layout"
        value="split"
        onChange={onChange}
        options={[
          { value: "split", label: "Split", description: "Two panes" },
          { value: "unified", label: "Unified" },
        ]}
      />
    </>,
  );
  const checkbox = screen.getByRole("checkbox", { name: /Hide resolved/ }) as HTMLInputElement;
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(true);
  const group = screen.getByRole("group", { name: "Layout" });
  expect(group.tagName).toBe("FIELDSET");
  expect((within(group).getByRole("radio", { name: /Split/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(within(group).getByRole("radio", { name: "Unified" }));
  expect(onChange).toHaveBeenLastCalledWith("unified");
});

test("RadioGroup onSelect ignores arrow-key moves and fires on tap, Space and Enter", () => {
  const onSelect = vi.fn();
  mount(
    <RadioGroup
      label="View"
      value="a"
      onSelect={onSelect}
      options={[
        { value: "a", label: "All" },
        { value: "b", label: "Reviews" },
      ]}
    />,
  );
  const b = screen.getByRole("radio", { name: "Reviews" });
  const a = screen.getByRole("radio", { name: "All" });
  // An arrow key moves the selection, and the browser then fires a click.
  fireEvent.keyDown(a, { key: "ArrowDown" });
  fireEvent.blur(a);
  fireEvent.click(b);
  fireEvent.keyUp(b, { key: "ArrowDown" });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(b);
  expect(onSelect).toHaveBeenLastCalledWith("b");
  fireEvent.click(a);
  expect(onSelect).toHaveBeenLastCalledWith("a");
  fireEvent.keyDown(b, { key: " " });
  fireEvent.click(b);
  fireEvent.keyUp(b, { key: " " });
  expect(onSelect).toHaveBeenCalledTimes(3);
  fireEvent.keyDown(a, { key: "Enter" });
  expect(onSelect).toHaveBeenCalledTimes(4);
  expect(onSelect).toHaveBeenLastCalledWith("a");
});

test.each([
  ["k7qp2mxd", "K7QP-2MXD"],
  ["oIlO1234", "0110-1234"],
  ["!u@k-7 q/p+2mxd?", "K7QP-2MXD"],
  ["123456789ABCDEFG", "1234-5678"],
])("PairingCodeInput formats %s as %s", (raw, expected) => {
  const onChange = vi.fn();
  mount(<PairingCodeInput onChange={onChange} />);
  const input = screen.getByRole("textbox", { name: "Pairing code" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: raw } });
  expect(input.value).toBe(expected);
  expect(onChange).toHaveBeenLastCalledWith(expected);
  expect(input.value.length).toBeLessThanOrEqual(9);
  expect(input.maxLength).toBe(9);
  expect(new RegExp(`^${input.pattern}$`).test(input.value)).toBe(true);
  expect(input.autocomplete).toBe("one-time-code");
});

function PairingExample() {
  const [value, setValue] = useState("");
  return <PairingCodeInput value={value} onChange={setValue} error="Code expired." />;
}

test("PairingCodeInput formats controlled typing, partial codes and pasted text before length truncation", () => {
  mount(<PairingExample />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  for (const character of "k7qp2mxd") fireEvent.change(input, { target: { value: input.value + character } });
  expect(input.value).toBe("K7QP-2MXD");
  input.setSelectionRange(0, input.value.length);
  fireEvent.paste(input, { clipboardData: { getData: () => "  oi l0-12 34  " } });
  expect(input.value).toBe("0110-1234");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Code expired.");
  fireEvent.change(input, { target: { value: "abcd" } });
  expect(input.value).toBe("ABCD");
  expect(new RegExp(`^${input.pattern}$`).test(input.value)).toBe(false);
});

test("controlled PairingCodeInput keeps its value after repeated rejected paste and typing", () => {
  const onChange = vi.fn();
  mount(<PairingCodeInput value="1234-5678" onChange={onChange} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  for (let i = 0; i < 2; i++) {
    input.setSelectionRange(0, input.value.length);
    fireEvent.paste(input, { clipboardData: { getData: () => "ABCD-EFGH" } });
    expect(input.value).toBe("1234-5678");
  }
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(onChange).toHaveBeenLastCalledWith("ABCD-EFGH");
  fireEvent.change(input, { target: { value: "1234-567" } });
  expect(input.value).toBe("1234-5678");
});

test.each(["readOnly", "disabled"] as const)("PairingCodeInput ignores paste and typing when %s", (flag) => {
  const onChange = vi.fn();
  mount(<PairingCodeInput defaultValue="1234-5678" onChange={onChange} {...{ [flag]: true }} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  input.setSelectionRange(0, input.value.length);
  fireEvent.paste(input, { clipboardData: { getData: () => "ABCD-EFGH" } });
  expect(input.value).toBe("1234-5678");
  fireEvent.change(input, { target: { value: "ABCD-EFGH" } });
  expect(input.value).toBe("1234-5678");
  expect(onChange).not.toHaveBeenCalled();
});

test("PairingCodeInput restores the caret after an accepted controlled edit", () => {
  mount(<PairingExample />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "k7qp2mxd", selectionStart: 3 } });
  expect(input.value).toBe("K7QP-2MXD");
  expect(input.selectionStart).toBe(3);
  input.setSelectionRange(2, 3);
  fireEvent.paste(input, { clipboardData: { getData: () => "z" } });
  expect(input.value).toBe("K7ZP-2MXD");
  expect(input.selectionStart).toBe(3);
  expect(input.selectionEnd).toBe(3);
});

test("PairingCodeInput drops a rejected edit's caret before an unrelated owner update", async () => {
  const onChange = vi.fn();
  const { rerender } = mount(<PairingCodeInput value="1234-5678" onChange={onChange} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  input.setSelectionRange(1, 2);
  fireEvent.paste(input, { clipboardData: { getData: () => "A" } });
  expect(onChange).toHaveBeenCalledWith("1A34-5678");
  expect(input.value).toBe("1234-5678");
  await act(async () => {
    await Promise.resolve();
  });
  input.setSelectionRange(5, 5);
  const selection = vi.spyOn(input, "setSelectionRange");
  try {
    rerender(<PairingCodeInput value="1A34-5678" onChange={onChange} />);
    expect(input.value).toBe("1A34-5678");
    expect(selection).not.toHaveBeenCalled();
  } finally {
    selection.mockRestore();
  }
});

test.each([false, true])("long menus use available height and scroll vertically (radio %s)", (radio) => {
  const entries = Array.from({ length: 150 }, (_, n) => ({ value: String(n), label: `Revision ${n}` }));
  mount(
    <Menu
      label="Long menu"
      defaultOpen
      items={radio ? [{ radioGroup: { value: "0", onValueChange: vi.fn(), items: entries } }] : entries}
    />,
  );
  const menu = screen.getByRole("menu");
  expect(menu.classList.contains("max-h-(--radix-dropdown-menu-content-available-height)")).toBe(true);
  expect(menu.classList.contains("overflow-y-auto")).toBe(true);
  expect(menu.classList.contains("relative")).toBe(true);
  expect(within(menu).getAllByRole(radio ? "menuitemradio" : "menuitem")).toHaveLength(150);
});

function TextSizeMenuExample() {
  const [prose, setProse] = useState("16");
  const [code, setCode] = useState("13");
  return (
    <Menu
      label="Text size"
      items={[
        { heading: "Writeup and docs" },
        {
          radioGroup: {
            segmented: true,
            label: "Writeup and docs",
            value: prose,
            onValueChange: setProse,
            items: [15, 16, 17, 18].map((size) => ({ value: String(size), label: `${size} px` })),
          },
        },
        { heading: "Code in diffs" },
        {
          radioGroup: {
            segmented: true,
            label: "Code in diffs",
            value: code,
            onValueChange: setCode,
            items: [12, 13, 14, 15].map((size) => ({ value: String(size), label: `${size} px` })),
          },
        },
      ]}
    />
  );
}

test("text menu row navigation keeps focus after deferred Radix handlers and starts from the focused option", async () => {
  mount(<TextSizeMenuExample />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Text size" }), { key: "ArrowDown" });
  await screen.findByRole("menu");
  vi.useFakeTimers();
  const prose = within(screen.getByRole("group", { name: "Writeup and docs" }));
  const code = within(screen.getByRole("group", { name: "Code in diffs" }));
  const option = (size: number) => prose.getByRole("menuitemradio", { name: `${size} px` });
  // Focus and selection differ when moving through the menu without choosing a value.
  act(() => option(15).focus());
  fireEvent.keyDown(option(15), { key: "ArrowRight" });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(document.activeElement).toBe(option(16));
  expect(option(16).getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(option(16), { key: "End" });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(document.activeElement).toBe(option(18));
  expect(option(18).getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(option(18), { key: "Home" });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(document.activeElement).toBe(option(15));
  fireEvent.keyDown(option(15), { key: "ArrowLeft" });
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(document.activeElement).toBe(option(18));
  expect(code.getByRole("menuitemradio", { name: "13 px" }).getAttribute("aria-checked")).toBe("true");
});

test("Checkbox keeps React-node descriptions associated with existing help text", () => {
  mount(
    <>
      <span id="doc-help">Choose a document.</span>
      <Checkbox
        label="Include document"
        aria-describedby="doc-help"
        description={
          <>
            <bdi>guide/plan.md</bdi>
            {" · source"}
          </>
        }
      />
    </>,
  );
  const checkbox = screen.getByRole("checkbox", {
    name: /Include document/,
    description: "Choose a document. guide/plan.md · source",
  });
  const ids = checkbox.getAttribute("aria-describedby")?.split(" ") ?? [];
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe("doc-help");
  const description = document.getElementById(ids[1] ?? "");
  expect(description?.querySelector("bdi")?.textContent).toBe("guide/plan.md");
});

test("Checkbox renders a zero description as a React node with its description id", () => {
  mount(<Checkbox label="Include document" description={0} />);
  const checkbox = screen.getByRole("checkbox", { name: /Include document/, description: "0" });
  expect(document.getElementById(checkbox.getAttribute("aria-describedby") ?? "")?.textContent).toBe("0");
});

test.each(["full", "right", "left", "bottom"] as const)("Sheet %s preserves its sizing and body defaults", (side) => {
  mount(
    <Sheet
      side={side}
      title="Seed"
      open
      {...(side === "full" ? { bodyClassName: "p-0 space-y-0", "data-diff-scroll": true } : {})}
    >
      <p>Diff body</p>
    </Sheet>,
  );
  const dialog = screen.getByRole("dialog", { name: "Seed" });
  const body = screen.getByText("Diff body").parentElement;
  expect(dialog.classList.contains("inset-0")).toBe(side === "full");
  expect(dialog.classList.contains("h-[var(--visual-height,100dvh)]")).toBe(side === "full");
  for (const padding of [
    "pt-[env(safe-area-inset-top)]",
    "pr-[env(safe-area-inset-right)]",
    "pl-[env(safe-area-inset-left)]",
  ]) {
    expect(dialog.classList.contains(padding)).toBe(side === "full");
  }
  expect(dialog.classList.contains("pb-[var(--sheet-safe-bottom,env(safe-area-inset-bottom))]")).toBe(
    side === "full" || side === "bottom",
  );
  expect(body?.hasAttribute("data-diff-scroll")).toBe(side === "full");
  expect(body?.classList.contains("p-4")).toBe(side !== "full");
  expect(body?.classList.contains("p-0")).toBe(side === "full");
  expect(dialog.querySelector("[data-sheet-grab]") !== null).toBe(side === "bottom");
  if (side === "full") expect(dialog.className).not.toContain("rounded");
});
