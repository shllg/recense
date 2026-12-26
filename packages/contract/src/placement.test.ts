import { expect, test } from "vitest";
import { addressedIn, Placement, UnplacedReason } from "./index.ts";

const fixed = { author: "agent", outcome: "fixed", createdAt: 20 } as const;
const gone = (seq: number, reason: UnplacedReason = "block-gone") => ({ seq, createdAt: seq * 10, reason });

test("the first continuous loss after Fixed includes a publish in the same millisecond", () => {
  const history = [gone(5, "lines-gone"), gone(4, "file-gone"), gone(3, "topic-gone"), gone(2)];
  expect(addressedIn(5, [fixed], history)).toBe(2);
  expect(addressedIn(5, [{ ...fixed, createdAt: 21 }], history)).toBe(3);
  expect(addressedIn(5, [{ ...fixed, createdAt: 51 }], history)).toBeUndefined();
  // Clock changes do not break a continuous run of gone text.
  expect(addressedIn(5, [fixed], [{ ...gone(5), createdAt: 19 }, gone(4)])).toBe(4);
});

test("ambiguous, missing and placed revisions interrupt a run of gone text", () => {
  for (const gap of [[gone(3, "ambiguous")], [gone(3, "not-placed")], []]) {
    expect(addressedIn(3, [fixed], [...gap, gone(2)])).toBeUndefined();
    expect(addressedIn(4, [fixed], [gone(4), ...gap, gone(2)])).toBe(4);
  }
});

test("only the last agent reply in insertion order determines whether the text was fixed", () => {
  const others = (["user", "contributor"] as const).map((author) => ({ author, outcome: null, createdAt: 40 }));
  expect(addressedIn(2, others, [gone(2)])).toBeUndefined();
  expect(addressedIn(2, [fixed, ...others], [gone(2)])).toBe(2);
  for (const outcome of ["declined", "held", "explained", null] as const)
    expect(addressedIn(2, [fixed, { ...fixed, outcome, createdAt: 10 }], [gone(2)])).toBeUndefined();
});

test.each([
  { kind: "writeup-span", blockId: "overview-1234abcd", start: 0, end: 5 },
  { kind: "doc-span", path: "docs/plan.md", blockId: "doc-1234abcd-5678abcd", start: 0, end: 5 },
  { kind: "html-span", path: "docs/demo.html", start: 0, end: 5 },
  { kind: "lines", path: "src/router.ts", side: "new", start: 1, end: 1 },
  { kind: "question", path: "round.json", questionId: "format" },
  { kind: "file", path: "src/router.ts" },
  { kind: "topic", slug: "routing" },
  { kind: "topic", slug: "routing", part: "title", start: 0, end: 5 },
  { kind: "topic", slug: "routing", part: "summary", start: 1, end: 5 },
  { kind: "review" },
  { kind: "pdf-page", path: "plan.pdf", page: 3 },
])("describes a placed location: %j", (location) => {
  expect(Placement.parse({ status: "placed", location, extra: true })).toEqual({ status: "placed", location });
});

test("PDF placements require a bounded page and a file path", () => {
  for (const fields of [{ page: 1 }, ...[0, 100001, 1.5].map((page) => ({ page, path: "plan.pdf" }))])
    expect(Placement.safeParse({ status: "placed", location: { kind: "pdf-page", ...fields } }).success).toBe(false);
});

test("accepts the placement reasons and the missing-row fallback", () => {
  const reasons = ["block-gone", "ambiguous", "topic-gone", "file-gone", "lines-gone", "not-placed"];
  expect(UnplacedReason.options).toEqual(reasons);
  for (const reason of reasons)
    expect(Placement.parse({ status: "unplaced", reason })).toEqual({ status: "unplaced", reason });
  expect(Placement.safeParse({ status: "unplaced", reason: "unknown" }).success).toBe(false);
});

test("topic locations require a complete part and valid span range", () => {
  const fields = Object.entries({ part: "title", start: 0, end: 5 });
  for (let mask = 0; mask < 8; mask++) {
    const location = { kind: "topic", slug: "garden", ...Object.fromEntries(fields.filter((_, i) => mask & (1 << i))) };
    expect(Placement.safeParse({ status: "placed", location }).success, `field mask ${mask}`).toBe(
      mask === 0 || mask === 7,
    );
  }
  for (const change of [
    { start: -1 },
    { start: 0.5 },
    { end: 0 },
    { end: 0.5 },
    { start: 5 },
    { start: 6 },
    { part: "blast" },
  ]) {
    expect(
      Placement.safeParse({
        status: "placed",
        location: { kind: "topic", slug: "garden", part: "title", start: 0, end: 5, ...change },
      }).success,
    ).toBe(false);
  }
  expect(
    Placement.parse({
      status: "placed",
      location: {
        kind: "topic",
        slug: "garden",
        part: "title",
        start: 0,
        end: 5,
        quote: "seed",
        prefix: "",
        suffix: "",
      },
    }),
  ).toEqual({ status: "placed", location: { kind: "topic", slug: "garden", part: "title", start: 0, end: 5 } });
});

test("rejects missing locations and invalid span offsets", () => {
  expect(Placement.safeParse({ status: "placed" }).success).toBe(false);
  for (const range of [
    { start: -1, end: 2 },
    { start: 1, end: 1 },
    { start: 2, end: 1 },
    { start: 0.5, end: 2 },
  ]) {
    expect(
      Placement.safeParse({ status: "placed", location: { kind: "html-span", path: "docs/demo.html", ...range } })
        .success,
    ).toBe(false);
  }
});
