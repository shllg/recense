import { expect, test } from "vitest";
import {
  ITEM_READ_MAX_PAGE,
  ITEM_READ_PAGE_BYTES,
  ItemRead,
  ItemReadRequest,
  ReadLinkInput,
  ReadResult,
} from "./link-read.ts";
import { parseItemUrl } from "./review-link.ts";

const reviewId = "11111111-1111-4111-8111-111111111111";
const link = `/r/${reviewId}`;

test("accepts a plain item URL and the reader's view fields", () => {
  expect(parseItemUrl(link)).toEqual({ reviewId });
  expect(
    parseItemUrl(`https://example.com${link}?tab=docs&doc=%22123%22&view=reading&rev=3&thread=${reviewId}`),
  ).toEqual({
    reviewId,
    linkedRevision: 3,
  });
  for (const tab of ["writeup", "files", "diff", "comments"])
    expect(parseItemUrl(`http://localhost:3636${link}?tab=${tab}#`)).toEqual({ reviewId });
  for (const view of ["source", "original"])
    expect(parseItemUrl(`${link}?view=${view}&doc=notes%2Fplan.md&rev=%222%22`)).toEqual({
      reviewId,
      linkedRevision: 2,
    });
});

test("refuses spots, ambiguous addresses and invalid view state", () => {
  for (const bad of [
    `//example.com${link}`,
    `file://example.com${link}`,
    `${link}/`,
    `${link}/../${reviewId}`,
    "/r/bad",
    `${link}\n`,
    `${link}?tab=do\tcs`,
    `${link}?rev=${"%20".repeat(3000)}1`,
    ...[
      "#topic-seeds",
      "?tab=writeup&from=1#topic-plan",
      "?from=1",
      "?span=bad",
      "?unexpected=1",
      "?__proto__=x",
      "?rev=1&%72ev=1",
      "?tab=files&tab=diff",
      "?doc=../plan",
      "?tab=other",
      "?thread=bad",
      "?view=rendered",
      "?rev=0",
      "?rev=-1",
      "?rev=true",
      "?rev=1.5",
      "?rev=9007199254740992",
    ].map((suffix) => link + suffix),
  ])
    expect(parseItemUrl(bad), bad).toBeUndefined();
});

test("bounds read inputs and rejects extra item request fields", () => {
  for (const input of [{ link }, { link, page: ITEM_READ_MAX_PAGE, revision: 1 }])
    expect(ReadLinkInput.parse(input)).toEqual(input);
  for (const bad of [
    { page: 0 },
    { page: 1.5 },
    { page: ITEM_READ_MAX_PAGE + 1 },
    { revision: -1 },
    { revision: "1" },
  ]) {
    expect(ReadLinkInput.safeParse({ link, ...bad }).success).toBe(false);
    expect(ItemReadRequest.safeParse(bad).success).toBe(false);
  }
  expect(ItemReadRequest.safeParse({ link }).success).toBe(false);
});

test("an item page is limited in UTF-8 bytes", () => {
  const page = {
    reviewId,
    title: "Plan",
    kind: "publish",
    spot: "item",
    latestRevision: 1,
    revision: 1,
    page: 1,
    markdown: "🌱".repeat(ITEM_READ_PAGE_BYTES / 4),
  };
  expect(ReadResult.parse(page)).toEqual(page);
  expect(ItemRead.safeParse({ ...page, markdown: `${page.markdown}!` }).success).toBe(false);
});
