import { expect, test } from "vitest";
import { sourceChanges } from "./source-parts.ts";

const part = (hash: string, start: number, end = start) => ({ hash, start, end });
const lines = (...text: string[]) => text.map((value) => [{ text: value }]);
const prefix = "doc-aaaaaaaa-";
const changed = new Map([
  [`${prefix}parent`, 2],
  [`${prefix}child`, 3],
]);

test.each(["<!-- comment -->", "[label]: /url"])("an uncovered %s interrupts the source mark", (gap) => {
  const parts = [part("parent", 1), part("parent", 3)];
  expect(sourceChanges(parts, prefix, changed, lines("before", gap, "after"))).toEqual([
    { start: 1, end: 1, revision: 2 },
    { start: 3, end: 3, revision: 2 },
  ]);
});

test("only interior blank lines join marks of the same revision", () => {
  const parts = [part("child", 6), part("parent", 4), part("parent", 2)];
  expect(sourceChanges(parts, prefix, changed, lines("", "before", " \t", "after", "", "later", ""))).toEqual([
    { start: 2, end: 4, revision: 2 },
    { start: 6, end: 6, revision: 3 },
  ]);
});

test("the changed child keeps its own revision inside a changed parent", () => {
  const parts = [part("child", 2, 3), part("parent", 1, 4)];
  expect(sourceChanges(parts, prefix, changed, lines("parent", "child", "child", "parent"))).toEqual([
    { start: 1, end: 1, revision: 2 },
    { start: 2, end: 3, revision: 3 },
    { start: 4, end: 4, revision: 2 },
  ]);
});

test("a changed parent marks every line of an unchanged child", () => {
  const parts = [part("unchanged", 2, 3), part("parent", 1, 4)];
  expect(sourceChanges(parts, prefix, changed, lines("parent", "child", "child", "parent"))).toEqual([
    { start: 1, end: 4, revision: 2 },
  ]);
});

test("siblings on one line choose their newest change even beside an unchanged sibling", () => {
  const parts = [part("parent", 1), part("child", 1), part("unchanged", 1)];
  expect(sourceChanges(parts, prefix, changed, lines("siblings"))).toEqual([{ start: 1, end: 1, revision: 3 }]);
});
