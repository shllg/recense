import { afterEach, expect, test, vi } from "vitest";
import { menuOriginOf, placeDialog } from "./menu-origin.ts";

const rect = { left: 400, top: 350, right: 600, bottom: 500 };
const size = { width: 440, height: 240 };
const viewport = { left: 0, top: 0, width: 1440, height: 900 };

afterEach(() => vi.restoreAllMocks());

test.each([
  ["bottom", "start", 400, 350],
  ["bottom", "end", 160, 350],
  ["bottom", "center", 280, 350],
  ["top", "start", 400, 260],
  ["right", "start", 400, 350],
  ["left", "end", 160, 260],
  ["left", "center", 160, 305],
] as const)("%s/%s keeps the dialog against the menu's opener", (side, align, left, top) => {
  expect(placeDialog({ rect, side, align }, size, viewport, viewport)).toEqual({ left, top });
});

test("the dialog shifts inside the right and bottom edges", () => {
  const rect = { left: 1200, top: 730, right: 1400, bottom: 880 };
  expect(placeDialog({ rect, side: "bottom", align: "start" }, size, viewport, viewport)).toEqual({
    left: 992,
    top: 652,
  });
});

test("the dialog shifts inside the left and top edges", () => {
  const rect = { left: 20, top: 24, right: 220, bottom: 180 };
  expect(placeDialog({ rect, side: "top", align: "end" }, size, viewport, viewport)).toEqual({ left: 8, top: 8 });
});

test("the dialog shifts inside the right and bottom edges of an offset viewport", () => {
  const visible = { left: 100, top: 80, width: 600, height: 400 };
  expect(placeDialog({ rect, side: "bottom", align: "start" }, size, visible, viewport)).toEqual({
    left: 252,
    top: 232,
  });
});

test.each([
  { left: 100, top: 80, width: 450, height: 250 },
  { left: 300, top: 200, width: 450, height: 250 },
])("an oversized dialog stays in place when the visible area pans to ($left, $top)", (visible) => {
  expect(placeDialog({ rect, side: "right", align: "start" }, size, visible, viewport)).toEqual({
    left: 400,
    top: 350,
  });
});

test("a dialog that fits only vertically shifts inside the visible bottom edge", () => {
  const visible = { left: 100, top: 80, width: 450, height: 400 };
  expect(placeDialog({ rect, side: "right", align: "start" }, size, visible, viewport)).toEqual({
    left: 400,
    top: 232,
  });
});

test("a dialog larger than the layout viewport stays at its inset", () => {
  const layout = { left: 0, top: 0, width: 420, height: 230 };
  expect(placeDialog({ rect, side: "right", align: "start" }, size, layout, layout)).toEqual({ left: 8, top: 8 });
});

test("menuOriginOf snapshots the menu rectangle and resolved Radix placement", () => {
  const menu = document.createElement("div");
  vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 350, 200, 150));
  menu.dataset.side = "top";
  menu.dataset.align = "end";
  expect(menuOriginOf(menu)).toEqual({ rect, side: "top", align: "end" });
});

test.each([undefined, "unknown"])("menuOriginOf defaults %s side and align to bottom/start", (value) => {
  const menu = document.createElement("div");
  if (value) {
    menu.dataset.side = value;
    menu.dataset.align = value;
  }
  expect(menuOriginOf(menu)).toMatchObject({ side: "bottom", align: "start" });
});
