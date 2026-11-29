import { expect, test } from "vitest";
import { generator, randomTermCase } from "../../../../../../packages/core/src/render/doc-terms.cases.ts";
import {
  certainBoundary,
  docTermMatcher,
  longMarkRun,
  scanDocTerms,
} from "../../../../../../packages/core/src/render/doc-terms.ts";
import { frameTermMatcher, scanTerms } from "./scan.ts";

type Mark = [entry: number, start: number, finish: number];
type Scan = { marks: Mark[]; done: boolean; remaining: number; segments: number };
type ScanEntry = { term: string; aliases: string[] };
type Refuse = (start: number, length: number) => boolean;
function scanInCore(entries: ScanEntry[], view: string, budget: number, refuse: Refuse, seenAtStart: number[]): Scan {
  const matcher = docTermMatcher(entries, budget);
  const seen = new Set(seenAtStart);
  const marks: Mark[] = [];
  let segments = 0;
  const done = scanDocTerms(
    matcher,
    view,
    (start, length) => (refuse(start, length) ? undefined : { start, finish: start + length }),
    seen,
    (entry, { start, finish }) => {
      marks.push([entry, start, finish]);
      seen.add(entry);
      return seen.size === entries.length;
    },
    () => {
      segments++;
    },
    false,
  );
  return { marks, done, remaining: matcher.remaining, segments };
}
function scanInBridge(entries: ScanEntry[], view: string, budget: number, refuse: Refuse, seenAtStart: number[]): Scan {
  const matcher = frameTermMatcher(entries, budget);
  const seen = new Set(seenAtStart);
  const marks: Mark[] = [];
  let segments = 0;
  const done = scanTerms(
    matcher,
    view,
    (start, length) => !refuse(start, length),
    seen,
    (entry, start, length) => {
      marks.push([entry, start, start + length]);
      seen.add(entry);
      return seen.size === entries.length;
    },
    () => {
      segments++;
    },
  );
  return { marks, done, remaining: matcher.remaining, segments };
}
const refuseSome: Refuse = (start, length) => (start * 7 + length * 3) % 5 === 0;
const refuseNone: Refuse = () => false;
function sameScan(entries: ScanEntry[], view: string, budget: number, refuse: Refuse, seenAtStart: number[] = []) {
  const core = scanInCore(entries, view, budget, refuse, seenAtStart);
  expect(scanInBridge(entries, view, budget, refuse, seenAtStart)).toEqual(core);
  return core;
}

test("the bridge's step accounting equals core's on the seeded random cases, with small budgets", () => {
  let spent = 0;
  let marked = 0;
  let segmented = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { entries, values } = randomTermCase(seed);
    const next = generator(seed + 1000);
    for (const view of values) {
      for (const budget of [Number.MAX_SAFE_INTEGER, next(3000), next(9000), next(30000)]) {
        const seenAtStart = entries.flatMap((_, index) => (next(4) === 0 ? [index] : []));
        const result = sameScan(entries, view, budget, next(2) === 0 ? refuseSome : refuseNone, seenAtStart);
        if (!result.done) spent++;
        if (result.marks.length) marked++;
        if (result.segments) segmented++;
      }
    }
  }
  // The comparison is only worth something when the cases cover the budget running out, marks and segmentation.
  expect(spent).toBeGreaterThan(30);
  expect(marked).toBeGreaterThan(100);
  expect(segmented).toBeGreaterThan(30);
});

test("the shared grapheme fast path accepts only the specified boundaries in seeded texts", () => {
  for (let seed = 1; seed <= 60; seed++)
    for (const view of randomTermCase(seed).values)
      for (let index = 0; index <= view.length; index++)
        expect(certainBoundary(view, index)).toBe(
          index === 0 ||
            index === view.length ||
            (view.charCodeAt(index - 1) < 128 &&
              view.charCodeAt(index) < 128 &&
              view.slice(index - 1, index + 1) !== "\r\n"),
        );
});

test("the bridge's step accounting equals core's on the hostile shapes, with budgets that run out on each charge", () => {
  const hostile = (word: string): ScanEntry[] =>
    Array.from({ length: 50 }, (_, term) => {
      const form = (alias: number) => `${Array(48).fill(word).join(" ")} ${String(term * 9 + alias).padStart(3, "0")}`;
      return { term: form(0), aliases: Array.from({ length: 8 }, (_, alias) => form(alias + 1)) };
    });
  const longS = String.fromCodePoint(0x17f);
  const sForms = Array.from({ length: 450 }, (_, index) =>
    Array.from({ length: 9 }, (_, bit) => ((index >> bit) & 1 ? longS : "s")).join(""),
  );
  const onNode: ScanEntry[] = Array.from({ length: 50 }, (_, entry) => ({
    term: sForms[entry * 9] as string,
    aliases: sForms.slice(entry * 9 + 1, entry * 9 + 9),
  }));
  const zebra: ScanEntry = { term: "zebra", aliases: [] };
  const candidate = `abc${String.fromCodePoint(0x3002)}${String.fromCodePoint(0x6f22).repeat(996)}`;
  const shapes: [string, ScanEntry[], string][] = [
    ["one-byte words", hostile("a"), "a ".repeat(500)],
    ["U+3000 words", hostile("a"), `a${String.fromCodePoint(0x3000)}`.repeat(500)],
    ["refused acronyms", hostile("A"), `${"a ".repeat(48)}000 `.repeat(8)],
    ["450 forms on one node", [...onNode, zebra], `${"sssssssssx ".repeat(40)}zebra`],
    [
      "distinct characters",
      [zebra],
      `${Array.from({ length: 600 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join(" ")} zebra`,
    ],
    ["segmentation", [{ term: "abc", aliases: [] }, zebra], `${candidate}${candidate}${candidate} zebra`],
  ];
  const results = new Set<string>();
  for (const [name, entries, view] of shapes) {
    for (const budget of [Number.MAX_SAFE_INTEGER, 200_000, 50_000, 20_000, 5000, 1000, 100, 0]) {
      const result = sameScan(entries, view, budget, budget % 2 === 0 ? refuseNone : refuseSome);
      results.add(`${name} ${result.done}`);
    }
  }
  // Every shape both finishes and runs out of budget somewhere in the list.
  for (const [name] of shapes) expect(results.has(`${name} true`) && results.has(`${name} false`)).toBe(true);
});

// A run of exactly `count` combining marks in NFC order (class 220, then 230) after a letter that does not
// compose with them.
const markRun = (count: number) => `x${"̖".repeat(Math.ceil(count / 2))}${"́".repeat(Math.floor(count / 2))}`;

test("the shared mark-run check counts code points and resets between inputs", () => {
  const samples = [
    "",
    "plain",
    markRun(30),
    markRun(31),
    `${markRun(30)} ${markRun(30)}`,
    `${markRun(30)}x${markRun(30)}`,
    `e${"\u{1d165}".repeat(30)}`,
    `e${"\u{1d165}".repeat(31)}`,
    `e${markRun(30)}\u{1d165}`,
    "́".repeat(100_000),
    `${"̖́".repeat(50_000)} budget`,
  ];
  for (const sample of samples) expect(longMarkRun(sample)).toBe(/\p{M}{31}/u.test(sample));
  expect(longMarkRun(markRun(30))).toBe(false);
  expect(longMarkRun(markRun(31))).toBe(true);
  // The same text on the second call: no state leaks between calls.
  expect(longMarkRun(markRun(31))).toBe(true);
  expect(longMarkRun(markRun(30))).toBe(false);
});

test("NFC expansion past the mark-run limit drops only the expanded form from the frame matcher", () => {
  const raw = `q${"\u0344".repeat(16)}`;
  const term = raw.normalize("NFC");
  expect(longMarkRun(raw)).toBe(false);
  expect(longMarkRun(term)).toBe(true);
  const matcher = frameTermMatcher([{ term, aliases: ["budget"] }]);
  expect(matcher.forms).toHaveLength(1);
  expect(matcher.forms[0]?.codes).toEqual(Array.from("budget", (char) => char.codePointAt(0)));
});
