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
    { topic: "limits", text: "Updated limits.", quote: "four" },
  ];
  const lines = quoteNotices(items, [
    { index: 4, jump: "none" },
    { index: 3, jump: "none" },
    { index: 6, jump: "none" },
    { index: 2, jump: "section" },
    { index: 5, jump: "files" },
    { index: 0, jump: "topic" },
    { index: 3, jump: "none" },
  ]);
  expect(lines).toEqual([
    'recense: writeup.newInRevision.0 "Updated search.": quote "retry" matches no block in topic search; the line jumps to the topic instead',
    'recense: writeup.newInRevision.2 "Added a check.": quote "passed" matches no block in section checked; the line jumps to the section instead',
    'recense: writeup.newInRevision.3 "Corrected the count.": quote "three" matches no block in the writeup; the line has no jump',
    'recense: writeup.newInRevision.5 "Updated limits.": quote "four" matches no block in topic limits; the line jumps to the topic\'s files in the diff instead',
  ]);
  expect(quoteNotices(items, undefined)).toEqual([]);
  expect(quoteNotices(items, [])).toEqual([]);
  expect(quoteNotices(undefined, [{ index: 0, jump: "none" }])).toEqual([]);
});

test("keeps the local scope when there is no jump and skips incompatible jumps", () => {
  const items: NewInRevisionItem[] = [
    { topic: "search", text: "Updated search.", quote: "retry" },
    { section: "checked", text: "Added a check.", quote: "passed" },
    { text: "Updated the plan.", quote: "three" },
  ];
  expect(
    quoteNotices(items, [
      { index: 0, jump: "none" },
      { index: 1, jump: "none" },
    ]),
  ).toEqual([
    'recense: writeup.newInRevision.0 "Updated search.": quote "retry" matches no block in topic search; the line has no jump',
    'recense: writeup.newInRevision.1 "Added a check.": quote "passed" matches no block in section checked; the line has no jump',
  ]);
  expect(
    quoteNotices(items, [
      { index: 0, jump: "section" },
      { index: 1, jump: "topic" },
      { index: 2, jump: "files" },
    ]),
  ).toEqual([]);
});

test("shows the plain text of an indented line and quote", () => {
  const items = [{ text: "    retry limit", quote: "    retry limit" }];
  expect(quoteNotices(items, [{ index: 0, jump: "none" }])).toEqual([
    'recense: writeup.newInRevision.0 "retry limit": quote "retry limit" matches no block in the writeup; the line has no jump',
  ]);
});

test("cuts plain excerpts to 48 code points and keeps a whole astral character at the cut", () => {
  const prefix = `${"a".repeat(46)}🌱`;
  const items = [{ text: `**${prefix}bc**`, quote: `${prefix}b` }];
  expect(quoteNotices(items, [{ index: 0, jump: "none" }])).toEqual([
    `recense: writeup.newInRevision.0 "${prefix}…": quote "${prefix}b" matches no block in the writeup; the line has no jump`,
  ]);
});

test("prints plain Markdown and inline HTML text and escapes terminal controls", () => {
  const items = [{ text: "**Fix** _the_ `loop`", quote: "[retry](https://example.test) <b>x</b>\u202e" }];
  expect(quoteNotices(items, [{ index: 0, jump: "none" }])).toEqual([
    'recense: writeup.newInRevision.0 "Fix the loop": quote "retry x\\u{202e}" matches no block in the writeup; the line has no jump',
  ]);
});

test("uses a placeholder when the line or quote has no plain text", () => {
  const items = [{ text: "<!-- note -->", quote: "<script>ignored()</script>" }];
  expect(quoteNotices(items, [{ index: 0, jump: "none" }])).toEqual([
    "recense: writeup.newInRevision.0 (no plain text): quote (no plain text) matches no block in the writeup; the line has no jump",
  ]);
});
