import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  ClearContributorRequest,
  ClearContributorResult,
  CommentAuthor,
  ContributionRefusal,
  ContributionRequest,
  ContributionResult,
  Contributor,
  ContributorComment,
  ContributorLabel,
  ContributorTarget,
  GrantCode,
  GrantIssued,
  GrantList,
  GrantScope,
  IssueGrantRequest,
  SECOND_OPINION_FEATURE,
} from "./index.ts";

const code = `op_${"A".repeat(39)}z2-_`;
const contributor = { name: "Synthetic laptop", label: "Routing" };
const grant = {
  id: randomUUID(),
  scopes: ["comment"],
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-02T00:00:00.000Z",
  contributors: 0,
};

test("only the issuing response carries a second-opinion code", () => {
  expect(SECOND_OPINION_FEATURE).toBe("second-opinion");
  expect(GrantCode.parse(code)).toBe(code);
  for (const invalid of [
    "",
    code.slice(1),
    code.slice(0, -1),
    `${code}a`,
    code.replace("-", "+"),
    code.replace("_", "/"),
    code.replace("-", "="),
  ])
    expect(GrantCode.safeParse(invalid).success).toBe(false);
  expect(GrantIssued.parse({ grant, code })).toEqual({ grant, code });
  expect(GrantList.parse({ grants: [grant] })).toEqual({ grants: [grant] });
  expect(GrantList.safeParse({ grants: [{ ...grant, code }] }).success).toBe(false);
  expect(GrantList.safeParse({ grants: [grant], code }).success).toBe(false);
  expect(GrantIssued.safeParse({ grant, code, hash: "secret" }).success).toBe(false);
});

test("grant requests require unique scopes and reject extra fields", () => {
  expect(GrantScope.options).toEqual(["comment", "pick"]);
  const request = { scopes: ["comment"] };
  expect(IssueGrantRequest.parse(request)).toEqual(request);
  for (const input of [{ scopes: [] }, { scopes: ["reply"] }, { scopes: ["comment", "comment"] }, { ...request, code }])
    expect(IssueGrantRequest.safeParse(input).success).toBe(false);
});

test("grant lists bound active grants and contributor counts", () => {
  const grants = Array.from({ length: 10 }, () => ({ ...grant, id: randomUUID(), contributors: 12 }));
  expect(GrantList.parse({ grants }).grants).toEqual(grants);
  expect(GrantList.safeParse({ grants: [...grants, grant] }).success).toBe(false);
  for (const contributors of [-1, 0.5, 13])
    expect(GrantList.safeParse({ grants: [{ ...grant, contributors }] }).success).toBe(false);
});

test("clearing requires just a contributor identity and returns a positive comment count", () => {
  expect(ClearContributorRequest.parse(contributor)).toEqual(contributor);
  for (const input of [
    { ...contributor, code },
    { ...contributor, name: "!" },
    { ...contributor, label: " A" },
  ])
    expect(ClearContributorRequest.safeParse(input).success).toBe(false);
  expect(ClearContributorResult.parse({ deleted: 2 })).toEqual({ deleted: 2 });
  for (const deleted of [0, -1, 0.5]) expect(ClearContributorResult.safeParse({ deleted }).success).toBe(false);
});

test("labels keep well-formed, trimmed text and names follow machine registration", () => {
  for (const label of ["A", "Projet été 🚲", "x".repeat(60)]) expect(ContributorLabel.parse(label)).toBe(label);
  for (const label of ["", " ", "  \t", " A", "A ", "x".repeat(61), "\ud800", "\udfff"])
    expect(ContributorLabel.safeParse(label).success).toBe(false);
  for (const control of [
    "\0",
    "\t",
    "\n",
    "\r",
    "\u001f",
    "\u007f",
    "\u0085",
    "\u009f",
    "\u2028",
    "\u2029",
    "\u202a",
    "\u202e",
    "\u2066",
    "\u2069",
  ])
    expect(ContributorLabel.safeParse(`A${control}B`).success).toBe(false);
  expect(Contributor.parse({ ...contributor, name: "x".repeat(200) }).name).toHaveLength(200);
  expect(Contributor.parse({ ...contributor, name: "  Laptop (work)/1;._-  " }).name).toBe("Laptop (work)/1;._-");
  for (const name of ["", " ", "x".repeat(201), "Desk\n", "Desk\u202e", "Desk\u200d", "Desk!"])
    expect(Contributor.safeParse({ ...contributor, name }).success).toBe(false);
});

const quote = "Retry";
const spans = [
  { kind: "writeup-span", blockId: "overview-1234abcd", quote },
  { kind: "doc-span", path: "plan.md", blockId: "doc-1234abcd-abcd1234", quote },
  { kind: "html-span", path: "plan.html", quote },
  { kind: "topic", slug: "routing", part: "title", quote },
];
const lines = { path: "router.ts", start: 2, end: 2, lines: ["retry()"], before: ["start()"], after: [] };
const topic = { kind: "topic", slug: "routing" };
const comment = { target: { kind: "file", path: lines.path }, body: "Check retries." };
const batch = { code, revision: 1, label: contributor.label, comments: [comment] };

test.each([
  ...spans,
  { kind: "lines", side: "old", ...lines },
  { kind: "source-lines", ...lines },
  comment.target,
  topic,
  { ...topic, part: "summary", quote },
])("accepts a contributor comment on $kind", (target) => {
  const input = { target, body: comment.body };
  expect(ContributorComment.parse(input)).toEqual(input);
});

test("span and topic context comes only from the server", () => {
  for (const target of [...spans, topic])
    for (const field of ["prefix", "suffix"])
      expect(ContributorTarget.safeParse({ ...target, [field]: "" }).success).toBe(false);
});

test.each([
  { kind: "question", path: "options.json", questionId: "choice" },
  { kind: "pdf-page", path: "plan.pdf", page: 1 },
  { kind: "review" },
  { ...topic, quote },
  { ...topic, part: "title" },
  { ...topic, part: "summary", quote: "" },
  { kind: "lines", side: "new", ...lines, end: 3 },
  { kind: "source-lines", ...lines, start: 3 },
])("rejects a forbidden or incomplete $kind target", (target) => {
  expect(ContributionRequest.safeParse({ ...batch, comments: [{ ...comment, target }] }).success).toBe(false);
});

test("a strict batch needs a summary or a comment on a positive revision", () => {
  expect(ContributionRequest.parse(batch)).toEqual(batch);
  const summary = { ...batch, comments: [], summary: comment.body };
  expect(ContributionRequest.parse(summary)).toEqual(summary);
  for (const patch of [
    { comments: [] },
    { comments: undefined, summary: comment.body },
    { summary: " " },
    { revision: 0 },
    { revision: 1.5 },
    { code: undefined },
    { code: "bad" },
    { label: " A" },
    { name: contributor.name },
    { comments: [{ ...comment, outcome: "held" }] },
    { comments: [{ ...comment, body: "" }] },
    { summary: "x".repeat(20001) },
  ])
    expect(ContributionRequest.safeParse({ ...batch, ...patch }).success).toBe(false);
});

test.each([
  [0x0000, 0x0008],
  [0x000b, 0x000c],
  [0x000e, 0x001f],
  [0x007f, 0x009f],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
])("rejects hidden characters in contributor bodies, summaries and labels (code points %i–%i)", (first, last) => {
  for (let point = first; point <= last; point++) {
    const text = `Check${String.fromCodePoint(point)}retries.`;
    const comments = [comment, { ...comment, body: text }];
    expect(ContributionRequest.safeParse({ ...batch, comments }).success).toBe(false);
    expect(ContributionRequest.safeParse({ ...batch, summary: text }).success).toBe(false);
    expect(ContributionRequest.safeParse({ ...batch, label: text }).success).toBe(false);
  }
});

test("keeps script joiners, emoji presentation, tabs and line breaks in contributor text", () => {
  const label = "👩\u200d💻 ☀\ufe0f می\u200cروم";
  const body = `${label}\tRetry\r\nNext\nDone`;
  const input = { ...batch, label, summary: body, comments: [{ ...comment, body }] };
  expect(ContributionRequest.parse(input)).toEqual(input);
});

test("a batch allows 30 comments plus one summary and counts their bodies together", () => {
  const comments = Array.from({ length: 30 }, () => comment);
  expect(ContributionRequest.parse({ ...batch, summary: "Summary", comments }).comments).toHaveLength(30);
  expect(ContributionRequest.safeParse({ ...batch, comments: [...comments, comment] }).success).toBe(false);
  const full = { ...batch, comments: Array.from({ length: 10 }, () => ({ ...comment, body: "a".repeat(20000) })) };
  expect(ContributionRequest.safeParse(full).success).toBe(true);
  expect(ContributionRequest.safeParse({ ...full, summary: "x" }).success).toBe(false);
  expect(ContributionRequest.safeParse({ ...full, comments: [...full.comments, comment] }).success).toBe(false);
});

test("results identify the summary and zero-based comment indexes and explain refusals", () => {
  expect(CommentAuthor.options).toEqual(["user", "agent", "contributor"]);
  expect(ContributionRefusal.options).toEqual([
    "quote-missing",
    "quote-repeated",
    "lines-mismatch",
    "target-missing",
    "pick-invalid",
  ]);
  const result = {
    reviewId: randomUUID(),
    revision: 2,
    contributor,
    posted: ["summary", 29].map((at) => ({ at, threadId: randomUUID(), commentId: randomUUID() })),
    refused: [{ at: 0, reason: "quote-repeated", message: "The quote occurs twice." }],
  };
  expect(ContributionResult.parse(result)).toEqual(result);
  for (const patch of [{ at: -1 }, { at: 30 }, { at: 1.5 }, { reason: "unknown" }])
    expect(ContributionResult.safeParse({ ...result, refused: [{ ...result.refused[0], ...patch }] }).success).toBe(
      false,
    );
  expect(ContributionResult.safeParse({ ...result, code }).success).toBe(false);
});
