import { createMemoryHistory } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { createWebRouter, validateReviewSearch } from "../router.tsx";
import { buildReviewLink, type ReviewLinkSpot } from "./review-link.ts";

const reviewId = "11111111-1111-4111-8111-111111111111";
const from = 3;
const path = "docs/seed & soil.md";
const blockId = "doc-12345678-87654321";
function roundTrip(spot: ReviewLinkSpot) {
  const router = createWebRouter(createMemoryHistory({ initialEntries: [`/r/${reviewId}?rev=3&thread=old#old`] }));
  const url = new URL(buildReviewLink(router, reviewId, from, spot));
  expect(url.origin).toBe(location.origin);
  expect(url.pathname).toBe(`/r/${reviewId}`);
  const raw = router.options.parseSearch(url.search);
  expect(raw).not.toHaveProperty("rev");
  expect(raw.from).toBe(from);
  return { raw, search: validateReviewSearch(raw), hash: url.hash };
}

test.each([
  { spot: { kind: "writeup-span", blockId: "overview-12345678" }, search: { tab: "writeup", from } },
  { spot: { kind: "doc-span", blockId, path }, search: { tab: "docs", doc: path, from } },
] as const)("round-trips a $spot.kind link to its block", ({ spot, search }) => {
  const link = roundTrip(spot);
  expect(link.raw).toEqual(search);
  expect(link.search).toMatchObject(search);
  expect(link.hash).toBe(`#block-${spot.blockId}`);
});

test.each(["42", "true", '{"a":1}', "Where?\n土 & café 🌱"])("preserves the HTML quote %j", (quote) => {
  const anchor = { quote, prefix: "", suffix: "false" };
  const doc = "docs/soil.html";
  const link = roundTrip({ kind: "html-span", path: doc, ...anchor });
  const search = { tab: "docs", doc, from, ...anchor };
  expect(link.raw).toEqual(search);
  expect(link.search).toMatchObject(search);
  expect(link.hash).toBe("");
});
