import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { z } from "zod";
import { FrameToParent, ParentToFrame } from "./frame-messages.ts";
import { PDF_PAGE_LIMIT, PDF_THUMB_LIMITS } from "./frame-pdf.ts";
import { LIMITS } from "./limits.ts";
import { FilePath } from "./review.ts";
import { FRAME_THEME_MODES, FRAME_UUID, isFilePath, isThemeColor, PDF_EMBED_REQUEST_MAX } from "./rules.ts";
import { ThemeBase, ThemeColor } from "./themes.ts";

test("the API defines asked.on across Sends preceding the latest agent reply", () => {
  const api = readFileSync(new URL("../../../docs/api.md", import.meta.url), "utf8");
  const highlight = api.split('The parent sends `{ type: "recense:highlight", anchors }`')[1]?.split("\n\n")[0];
  expect(highlight?.replace(/\s+/g, " ")).toContain(
    "`on` is the highest revision among the Sends of the thread's user comments that precede the latest agent reply",
  );
});

test("a highlight accepts only complete, exact asked records and rejects the whole invalid message", () => {
  const anchor = { threadId: "11111111-1111-4111-8111-111111111111", quote: "text", prefix: "", suffix: "" };
  const message = { type: "recense:highlight", anchors: [anchor, { ...anchor, asked: { on: 1, resolved: false } }] };
  expect(ParentToFrame.parse(message)).toEqual(message);
  for (const asked of [
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null, undefined].map((on) => ({ on, resolved: true })),
    null,
    undefined,
    1,
    { on: 1 },
    { resolved: false },
    { on: 1, resolved: 0 },
    { on: 1, resolved: true, extra: true },
  ])
    expect(ParentToFrame.safeParse({ ...message, anchors: [anchor, { ...anchor, asked }] }).success).toBe(false);
});

test("the frame UUID check matches zod's default UUID format", () => {
  expect(FRAME_UUID.source).toBe(z.regexes.uuid().source);
  expect(FRAME_UUID.flags).toBe(z.regexes.uuid().flags);
});

test.each([
  ["\ud800", "path must be well-formed UTF-16"],
  ["a".repeat(LIMITS.pathSegmentChars + 1), "path segment exceeds the character limit"],
  ["../doc", "expected a relative path without traversal or control characters"],
])("FilePath preserves the error for %s", (path, message) => {
  expect(FilePath.safeParse(path).error?.issues.map((issue) => issue.message)).toEqual([message]);
  expect(isFilePath(path)).toBe(false);
});

test("ThemeColor preserves its format and length errors", () => {
  const format = "Expected a normalized theme colour";
  expect(ThemeColor.safeParse("red").error?.issues.map((issue) => issue.message)).toEqual([format]);
  const long = "f".repeat(65);
  expect(ThemeColor.safeParse(long).error?.issues.map((issue) => issue.message)).toEqual([
    z.string().max(64).safeParse(long).error?.issues[0]?.message,
    format,
  ]);
  expect(isThemeColor(long)).toBe(false);
});

test("the frame accepts every theme base", () => {
  expect(FRAME_THEME_MODES).toEqual(ThemeBase.options);
});

const repo = { type: "recense:repo", url: "https://example.org/o/r" };
const issue = { number: 42, title: "Fix the gate timeout", state: "open" };

test("HTML PDF preview requests and replies are strict, bounded and directional", () => {
  const paths = Array.from({ length: LIMITS.resourcesPerRevision }, (_, i) => `guide-${i}.pdf`);
  const job = { type: "recense:pdf-embeds", request: PDF_EMBED_REQUEST_MAX, paths };
  expect(FrameToParent.parse(job)).toEqual(job);
  expect(ParentToFrame.safeParse(job).success).toBe(false);
  for (const invalid of [[], ["a.pdf", "a.pdf"], ["../a.pdf"], [...paths, "more.pdf"]])
    expect(FrameToParent.safeParse({ ...job, paths: invalid }).success).toBe(false);
  const reply = {
    type: "recense:pdf-embed",
    request: 1,
    path: "guide.PDF",
    title: null,
    pages: null,
    state: "drawing",
  };
  const png = new Uint8Array(PDF_THUMB_LIMITS.pngBytes);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const drawn = { ...reply, state: "drawn", png: png.buffer, title: "Garden", pages: PDF_PAGE_LIMIT };
  for (const message of [reply, drawn, { ...reply, state: "failed" }]) {
    expect(ParentToFrame.safeParse(message).success).toBe(true);
    expect(FrameToParent.safeParse(message).success).toBe(false);
  }
  for (const patch of [{ extra: true }, ...[0, 0.5, PDF_EMBED_REQUEST_MAX + 1].map((request) => ({ request }))]) {
    expect(FrameToParent.safeParse({ ...job, ...patch }).success).toBe(false);
    expect(ParentToFrame.safeParse({ ...drawn, ...patch }).success).toBe(false);
  }
  for (const patch of [
    { state: "failed" },
    { state: "drawing" },
    { png },
    { png: new ArrayBuffer(8) },
    { png: png.buffer.slice(0, 7) },
    { png: new ArrayBuffer(PDF_THUMB_LIMITS.pngBytes + 1) },
    { path: "notes.md" },
    { pages: 0 },
    { pages: PDF_PAGE_LIMIT + 1 },
    { title: "Bad\u202etitle" },
  ])
    expect(ParentToFrame.safeParse({ ...drawn, ...patch }).success).toBe(false);
});

test("a repo message accepts a URL alone or with a list of issue refs", () => {
  for (const message of [repo, { ...repo, issues: [] }, { ...repo, issues: [issue] }])
    expect(ParentToFrame.parse(message)).toEqual(message);
});

test.each([
  [256, true],
  [257, false],
] as const)("a repo issue title with %i astral code points has validity %s", (length, accepted) => {
  const issues = [{ ...issue, title: "🌱".repeat(length) }];
  expect(ParentToFrame.safeParse({ ...repo, issues }).success).toBe(accepted);
});

test.each([
  ["extra message key", { issues: [issue], extra: true }],
  ["extra entry key", { issues: [{ ...issue, extra: true }] }],
  ["unknown state", { issues: [{ ...issue, state: "draft" }] }],
  ["number zero", { issues: [{ ...issue, number: 0 }] }],
  ["eight-digit number", { issues: [{ ...issue, number: 10_000_000 }] }],
  ["repeated number", { issues: [issue, issue] }],
  ["65 entries", { issues: Array.from({ length: 65 }, (_, i) => ({ ...issue, number: i + 1 })) }],
  ["non-array", { issues: issue }],
  ["undefined", { issues: undefined }],
  ...[" ", "x\ny", "x\u202ey", "x\u200by", "x\u3164y", "x\u2800y"].map(
    (title, i) => [`invalid title ${i + 1}`, { issues: [{ ...issue, title }] }] as const,
  ),
] as const)("a repo message refuses %s", (_, fields) => {
  expect(ParentToFrame.safeParse({ ...repo, ...fields }).success).toBe(false);
});
