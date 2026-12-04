import { type DocSpanTarget, type HtmlSpanTarget, ReviewLinkSearch, type WriteupSpanTarget } from "@recense/contract";
import type { RegisteredRouter } from "@tanstack/react-router";
import type { ToastMessage } from "../components/ui/Toast.tsx";
import type { ReviewSearch } from "../router.tsx";

export function leaveReviewSpot({
  from: _from,
  quote: _quote,
  prefix: _prefix,
  suffix: _suffix,
  ...search
}: ReviewSearch) {
  return search;
}

export type ReviewLinkSpot =
  | Pick<WriteupSpanTarget, "kind" | "blockId">
  | Pick<DocSpanTarget, "kind" | "path" | "blockId">
  | HtmlSpanTarget;

export function buildReviewLink(router: RegisteredRouter, reviewId: string, from: number, spot: ReviewLinkSpot) {
  const search: ReviewLinkSearch =
    spot.kind === "writeup-span"
      ? { tab: "writeup", from }
      : spot.kind === "doc-span"
        ? { tab: "docs", doc: spot.path, from }
        : { tab: "docs", doc: spot.path, from, quote: spot.quote, prefix: spot.prefix, suffix: spot.suffix };
  const link = router.buildLocation({
    to: "/r/$reviewId",
    params: { reviewId },
    search: ReviewLinkSearch.parse(search),
    hash: spot.kind === "html-span" ? "" : `block-${spot.blockId}`,
  });
  return location.origin + link.href;
}

export async function copyLink(
  url: () => string,
  show: (toast: ToastMessage) => void,
  failure = "Could not copy the link.",
) {
  try {
    await navigator.clipboard.writeText(url());
    show({ title: "Link copied" });
  } catch {
    show({ title: failure, tone: "danger" });
  }
}
