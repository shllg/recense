import type { NewInRevisionItem } from "@recense/contract";
import { expect, test } from "vitest";
import { quoteNotices } from "./quote-notice.ts";

test("reports each requested quote once in manifest order with its jump fallback", () => {
  const items: NewInRevisionItem[] = [
    { topic: "search", text: "Updated search.", quote: "retry" },
    { text: "Matching line.", quote: "found" },
    { section: "checked", text: "Added a check.", quote: "passed" },
    { text: "Corrected the count.", quote: "three" },
    { text: "Line without a quote." },
  ];
  expect(quoteNotices(items, [4, 3, 5, 2, 0, 3])).toEqual([
    'recense: writeup.newInRevision.0 "Updated search.": quote "retry" matches no block in topic search; the line jumps to the topic instead\n',
    'recense: writeup.newInRevision.2 "Added a check.": quote "passed" matches no block in section checked; the line jumps to the section instead\n',
    'recense: writeup.newInRevision.3 "Corrected the count.": quote "three" matches no block in the writeup; the line has no jump\n',
  ]);
  expect(quoteNotices(items, undefined)).toEqual([]);
  expect(quoteNotices(items, [])).toEqual([]);
  expect(quoteNotices(undefined, [0])).toEqual([]);
});

test("cuts plain excerpts to 48 code points and keeps a whole astral character at the cut", () => {
  const prefix = `${"a".repeat(46)}🌱`;
  const items = [{ text: `**${prefix}bc**`, quote: `${prefix}b` }];
  expect(quoteNotices(items, [0])).toEqual([
    `recense: writeup.newInRevision.0 "${prefix}…": quote "${prefix}b" matches no block in the writeup; the line has no jump\n`,
  ]);
});

test("prints plain Markdown and inline HTML text and escapes terminal controls", () => {
  const items = [{ text: "**Fix** _the_ `loop`", quote: "[retry](https://example.test) <b>x</b>\u202e" }];
  expect(quoteNotices(items, [0])).toEqual([
    'recense: writeup.newInRevision.0 "Fix the loop": quote "retry x\\u{202e}" matches no block in the writeup; the line has no jump\n',
  ]);
});

test("uses a placeholder when the line or quote has no plain text", () => {
  const items = [{ text: "<!-- note -->", quote: "<script>ignored()</script>" }];
  expect(quoteNotices(items, [0])).toEqual([
    "recense: writeup.newInRevision.0 (no plain text): quote (no plain text) matches no block in the writeup; the line has no jump\n",
  ]);
});
