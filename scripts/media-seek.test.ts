import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  assertHandoff,
  assertPlayback,
  keyEvents,
  measuredTime,
  parseArgs,
  pressPoint,
  timelineNodeIds,
  withinTarget,
} from "./media-seek.ts";

test("the sealed folder is disposable and Chromium discovery is automatic by default", () => {
  assert.deepEqual(parseArgs([]), { keep: false, chromium: undefined });
  assert.deepEqual(parseArgs(["--keep"]), { keep: true, chromium: undefined });
  assert.deepEqual(parseArgs(["--chromium", "./bin/chrome", "--keep"]), {
    keep: true,
    chromium: resolve("bin/chrome"),
  });
});

test("unknown flags and missing Chromium paths show the usage", () => {
  for (const args of [["--unknown"], ["--chromium"], ["--chromium", "--keep"]]) {
    assert.throws(() => parseArgs(args), { message: "Usage: node scripts/media-seek.ts [--keep] [--chromium <path>]" });
  }
});

test("the timeline lookup follows children and shadow roots and matches only pseudo attribute pairs", () => {
  const timeline = "-webkit-media-controls-timeline";
  const ids = timelineNodeIds({
    nodeId: 1,
    children: [
      {
        nodeId: 2,
        shadowRoots: [
          {
            nodeId: 3,
            children: [
              { nodeId: 4, attributes: ["pseudo", "-webkit-media-controls-play-button"] },
              { nodeId: 5, attributes: ["type", "range", "pseudo", timeline] },
              { nodeId: 6, attributes: ["title", "pseudo", timeline, ""] },
            ],
          },
        ],
      },
      { nodeId: 7, shadowRoots: [{ nodeId: 8, children: [{ nodeId: 9, attributes: ["pseudo", timeline] }] }] },
    ],
  });
  assert.deepEqual(ids, [5, 9]);
  assert.deepEqual(timelineNodeIds({ nodeId: 1 }), []);
});

test("the lightbox timeline lookup never falls back to the inline player", () => {
  const timeline = ["pseudo", "-webkit-media-controls-timeline"];
  const root = {
    nodeId: 1,
    children: [
      { nodeId: 2, shadowRoots: [{ nodeId: 3, attributes: timeline }] },
      {
        nodeId: 4,
        children: [{ nodeId: 5, shadowRoots: [{ nodeId: 6, children: [{ nodeId: 7, attributes: timeline }] }] }],
      },
    ],
  };
  assert.deepEqual(timelineNodeIds(root, 5), [7]);
  assert.deepEqual(timelineNodeIds(root, 8), []);
});

test("a paused handoff accepts half a second either side and rejects missing or running playback", () => {
  for (const time of [4.5, 5, 5.5]) assertHandoff(time, 5, true);
  for (const time of [4.499, 5.501, Number.NaN]) assert.throws(() => assertHandoff(time, 5, true), /paused at/);
  assert.throws(() => assertHandoff(5, 5, false), /paused=false/);
});

test("only Enter sends a character between key down and key up", () => {
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  assert.deepEqual(keyEvents("Enter"), [
    { type: "rawKeyDown", ...enter },
    { type: "char", ...enter, text: "\r" },
    { type: "keyUp", ...enter },
  ]);
  for (const [key, windowsVirtualKeyCode] of [["Tab", 9], ["Escape", 27]] as const) {
    assert.deepEqual(keyEvents(key), [
      { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode },
      { type: "keyUp", key, code: key, windowsVirtualKeyCode },
    ]);
  }
});

test("the measured time includes the duration and accepts a handoff at zero", () => {
  assert.equal(measuredTime(0, 20), "0.00/20.00");
  assert.equal(measuredTime(14.999, 20), "15.00/20.00");
  assert.throws(() => measuredTime(Number.NaN, 20), /no valid playback/);
  assert.throws(() => measuredTime(0, 0), /no valid playback/);
});

test("the press uses the content width and vertical middle in viewport coordinates", () => {
  const box = [31.5, 200, 431.5, 200, 431.5, 221, 31.5, 221] as const;
  assert.deepEqual(pressPoint(box, 0.2), { x: 111.5, y: 210.5 });
  assert.deepEqual(pressPoint(box, 0.5), { x: 231.5, y: 210.5 });
  assert.deepEqual(pressPoint(box, 0.8), { x: 351.5, y: 210.5 });
  assert.throws(() => pressPoint([1, 2, 1, 2, 1, 3, 1, 3], 0.5), /no visible area/);
});

test("tolerance includes both edges and is a fraction of the full duration", () => {
  for (const time of [14, 16, 18]) assert(withinTarget(time, 20, 0.8, 0.1));
  for (const time of [0, 13.999, 18.001]) assert(!withinTarget(time, 20, 0.8, 0.1));
  assert(withinTarget(5, 10, 0.5, 0));
  assert(!withinTarget(5.001, 10, 0.5, 0));
  for (const duration of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert(!withinTarget(0, duration, 0.5, 0.1));
});

test("clicks and taps preserve pause, and playback may advance past the target", () => {
  const paused = { time: 10, duration: 20, paused: true, blocked: false };
  for (const action of ["click", "touch"] as const) {
    assertPlayback(action, 0.5, paused);
    assert.throws(() => assertPlayback(action, 0.5, { ...paused, paused: false }), /paused=false/);
  }
  const playing = { ...paused, time: 13, paused: false };
  assertPlayback("playing", 0.75, playing);
  assertPlayback("playing", 0.75, { ...playing, time: 19 });
  assert.throws(() => assertPlayback("playing", 0.75, { ...playing, time: 12.999 }), /65%/);
  assert.throws(() => assertPlayback("playing", 0.75, { ...playing, paused: true }), /paused=true/);
});

test("the negative control needs a press on the overlay and no movement", () => {
  const blocked = { time: 0, duration: 20, paused: true, blocked: true };
  assertPlayback("blocked", 0.5, blocked);
  assert.throws(() => assertPlayback("blocked", 0.5, { ...blocked, time: 10 }), /bypassed hit testing/);
  assert.throws(() => assertPlayback("blocked", 0.5, { ...blocked, blocked: false }), /did not receive/);
  assert.throws(() => assertPlayback("click", 0.5, blocked), /Expected 50%/);
});
