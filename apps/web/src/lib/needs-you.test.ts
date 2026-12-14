import { expect, test } from "vitest";
import { decisionCountText, needsYouStatus } from "./needs-you.ts";

test("the row and writeup share counted decision wording", () => {
  for (const [list, text] of [
    [["First"], "1 decision"],
    [["First", "Second"], "2 decisions"],
  ] as const) {
    expect(decisionCountText(list.length)).toBe(text);
    expect(needsYouStatus(list)).toBe(text);
  }
});

test("an empty list has a short row label and the writeup's approval prompt", () => {
  expect(decisionCountText(0)).toBe("Nothing needs a decision");
  expect(needsYouStatus([])).toBe("Nothing needs a decision. Approve on the proof.");
  expect(needsYouStatus(undefined)).toBeUndefined();
});
