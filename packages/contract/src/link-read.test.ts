import { expect, test } from "vitest";
import {
  ITEM_READ_PAGE_BYTES,
  ItemRead,
  ItemReadCursor,
  ItemReadRequest,
  parseItemReadCursor,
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
  for (const tab of ["writeup", "files", "diff", "questions", "comments"])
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

test("only canonical cursors of safe integers can resume a read", () => {
  const next = "42.1025.0.9007199254740991";
  expect(parseItemReadCursor(next)).toEqual({ revision: 42, page: 1025, part: 0, unit: Number.MAX_SAFE_INTEGER });
  for (const input of [{ link }, { link, next }]) expect(ReadLinkInput.parse(input)).toEqual(input);
  expect(ItemReadRequest.parse({ linkedRevision: 1, next })).toEqual({ linkedRevision: 1, next });
  for (const bad of [
    { page: 1 },
    { revision: 1 },
    { next: 1 },
    ...[
      "1.1.0",
      "1.1.0.0.0",
      "0.1.0.0",
      "1.0.0.0",
      "01.1.0.0",
      "1.01.0.0",
      "1.1.00.0",
      "1.1.0.01",
      "1.1.-1.0",
      "1.1.0.0\n",
      "1.1.0.9007199254740992",
      "10000000000000000.1.0.0",
    ].map((next) => ({ next })),
  ]) {
    expect(ReadLinkInput.safeParse({ link, ...bad }).success).toBe(false);
    expect(ItemReadRequest.safeParse(bad).success).toBe(false);
  }
  expect(ItemReadRequest.safeParse({ link }).success).toBe(false);
});

test("thread cursors bound both timestamps, IDs and any source piece", () => {
  const nil = "00000000-0000-0000-0000-000000000000";
  const prefix = `1.2.3.-123-${reviewId}-`;
  expect(parseItemReadCursor(`${prefix}0-${nil}`).unit).toEqual({
    threadTime: -123,
    threadId: reviewId,
    at: { createdAt: 0, id: nil },
    piece: 0,
  });
  const hash = "012345abcdef";
  for (const at of ["h", "n"]) {
    expect(parseItemReadCursor(prefix + at).unit).toEqual({ threadTime: -123, threadId: reviewId, at, piece: 0 });
    expect(parseItemReadCursor(`${prefix}${at}-2-${hash}`).unit).toMatchObject({ at, piece: 2, hash });
  }
  const comment = `${prefix}-456-${reviewId}`;
  expect(parseItemReadCursor(`${comment}-3-${hash}`).unit).toMatchObject({
    at: { createdAt: -456, id: reviewId },
    piece: 3,
    hash,
  });
  for (const next of [
    `1.2.3.-0-${reviewId}-h`,
    `1.2.3.-9007199254740992-${reviewId}-h`,
    `${prefix}x`,
    `${prefix}-0-${nil}`,
    `${prefix}-01-${nil}`,
    `${prefix}00-${nil}`,
    `${prefix}9007199254740992-${reviewId}`,
    `${prefix}1-bad`,
    `${prefix}h-1`,
    `${comment}-1`,
    `${comment}-${hash}`,
    `${comment}-0-${hash}`,
    `${comment}-01-${hash}`,
    `${comment}-9007199254740992-${hash}`,
    `${comment}-2-3`,
    `${comment}-2-${hash.toUpperCase()}`,
    `${comment}-2-${hash}0`,
    comment.replace(reviewId, "bad"),
  ])
    expect(ItemReadRequest.safeParse({ next }).success).toBe(false);
});

test("the cursor length bound admits both signed times and the largest piece", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const key = `-${max}-${reviewId}`;
  const cursor = `${max}.${max}.${max}.${key}-${key}-${max}-012345abcdef`;
  expect(cursor).toHaveLength(190);
  expect(ItemReadCursor.maxLength).toBe(cursor.length);
  expect(parseItemReadCursor(ItemReadCursor.parse(cursor)).unit).toEqual({
    threadTime: -max,
    threadId: reviewId,
    at: { createdAt: -max, id: reviewId },
    piece: max,
    hash: "012345abcdef",
  });
});

test("an item page is limited in UTF-8 bytes", () => {
  const page = {
    reviewId,
    title: "Plan",
    kind: "publish",
    spot: "item",
    latestRevision: 1,
    revision: 1,
    page: 1025,
    next: "1.1026.1.0",
    markdown: "🌱".repeat(ITEM_READ_PAGE_BYTES / 4),
  };
  expect(ReadResult.parse(page)).toEqual(page);
  expect(ItemRead.safeParse({ ...page, next: 2 }).success).toBe(false);
  expect(ItemRead.safeParse({ ...page, truncated: true }).success).toBe(false);
  expect(ItemRead.safeParse({ ...page, markdown: `${page.markdown}!` }).success).toBe(false);
});
