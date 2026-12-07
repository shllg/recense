import { expect, test } from "vitest";
import { decodeReviewLink, ReviewLinkSpan } from "./review-link.ts";

const digest = "0123456789abcdef.0123456789abcdef0123456789abcdef";
test.each(["0.1.0", "32.2000.32"])("allows bounded lengths %s", (lengths) => {
  expect(ReviewLinkSpan.parse(`${lengths}.${digest}`)).toBe(`${lengths}.${digest}`);
});
test.each(["0.0.0", "33.1.0", "0.1.33", "0.2001.0", "-1.2.0", "0.02.0"])("rejects invalid lengths %s", (lengths) => {
  expect(ReviewLinkSpan.safeParse(`${lengths}.${digest}`).success).toBe(false);
});
test("decodes the typed search and matching hash as one link", () => {
  const hash = "#block-doc-12345678-00000001";
  const params = new URLSearchParams("tab=docs&doc=%22123%22&from=2");
  expect(decodeReviewLink(params, hash)).toEqual({ search: { tab: "docs", doc: "123", from: 2 }, hash });
  expect(decodeReviewLink(params, "#topic-seed")).toBeUndefined();
  params.set("span", `1.2.0.${digest}`);
  expect(decodeReviewLink(params, hash)).toBeUndefined();
  expect(decodeReviewLink(params, "")?.search).toHaveProperty("span");
  params.append("doc", "other");
  expect(decodeReviewLink(params, "")).toBeUndefined();
  expect(decodeReviewLink(new URLSearchParams("tab=writeup&from=1"), "#topic-seed")).toBeDefined();
});

test("decodes a thread UUID only with the Comments search", () => {
  const hash = "#thread-11111111-1111-4111-8111-111111111111";
  const comments = new URLSearchParams("tab=comments&from=2");
  expect(decodeReviewLink(comments, hash)).toEqual({ search: { tab: "comments", from: 2 }, hash });
  expect(decodeReviewLink(comments, "#thread-seed")).toBeUndefined();
  expect(decodeReviewLink(comments, "#block-overview-12345678")).toBeUndefined();
  expect(decodeReviewLink(new URLSearchParams("tab=writeup&from=2"), hash)).toBeUndefined();
  expect(decodeReviewLink(new URLSearchParams("tab=docs&doc=seed.md&from=2"), hash)).toBeUndefined();
});

test.each(["", ".abc", `.${"A".repeat(32)}`, `.${"a".repeat(33)}`])("rejects an absent or invalid tag %j", (ending) => {
  const span = `0.1.0.0123456789abcdef${ending}`;
  expect(decodeReviewLink(new URLSearchParams({ tab: "docs", doc: "seed", from: "1", span }), "")).toBeUndefined();
});
