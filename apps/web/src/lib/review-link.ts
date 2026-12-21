import {
  type DocSpanTarget,
  type HtmlSpanTarget,
  MAX_REVIEW_LINK_HREF_LENGTH,
  ReviewLinkSearch,
  type TopicTarget,
  type WriteupSpanTarget,
} from "@recense/contract";
import type { RegisteredRouter } from "@tanstack/react-router";
import { createContext } from "react";
import { passageFingerprint } from "../../../../packages/core/src/passage/passage.ts";
import type { ToastMessage } from "../components/ui/Toast.tsx";
import type { ReviewSearch } from "../router.tsx";
import { copyText } from "./clipboard.ts";

// A reader is available once settings settle. Returning undefined selects the page origin.
export const PublicOrigin = createContext<(() => string | undefined) | null>(null);
export const absoluteReviewLink = (href: string, publicOrigin?: string) => (publicOrigin ?? location.origin) + href;

export function itemLink(router: RegisteredRouter, reviewId: string, publicOrigin?: string) {
  const { pathname } = router.buildLocation({ to: "/r/$reviewId", params: { reviewId } });
  return absoluteReviewLink(pathname, publicOrigin);
}

export function leaveReviewSpot({ from: _from, span: _span, ...search }: ReviewSearch) {
  return search;
}

export type ReviewLinkSpot =
  | Pick<WriteupSpanTarget, "kind" | "blockId">
  | Pick<DocSpanTarget, "kind" | "path" | "blockId">
  | Pick<TopicTarget, "kind" | "slug">
  | { kind: "thread"; threadId: string }
  | HtmlSpanTarget;

export function buildReviewLink(
  router: RegisteredRouter,
  reviewId: string,
  from: number,
  spot: ReviewLinkSpot,
  publicOrigin?: string,
) {
  let search: ReviewLinkSearch;
  let hash: string;
  if (spot.kind === "html-span") {
    const {
      prefixLength,
      quoteLength,
      suffixLength,
      hash: digest,
      tag,
    } = passageFingerprint(spot.prefix, spot.quote, spot.suffix);
    search = {
      tab: "docs",
      doc: spot.path,
      from,
      span: `${prefixLength}.${quoteLength}.${suffixLength}.${digest}.${tag}`,
    };
    hash = "";
  } else if (spot.kind === "thread") {
    search = { tab: "comments", from };
    hash = `thread-${spot.threadId}`;
  } else {
    search = spot.kind === "doc-span" ? { tab: "docs", doc: spot.path, from } : { tab: "writeup", from };
    hash = spot.kind === "topic" ? `topic-${spot.slug}` : `block-${spot.blockId}`;
  }
  const link = router.buildLocation({
    to: "/r/$reviewId",
    params: { reviewId },
    search: ReviewLinkSearch.parse(search),
    hash,
  });
  if (link.href.length > MAX_REVIEW_LINK_HREF_LENGTH) throw new RangeError("Review link is too long");
  return absoluteReviewLink(link.href, publicOrigin);
}

export function copyLink(
  url: (origin?: string) => string,
  show: (toast: ToastMessage) => void,
  getOrigin: () => string | undefined,
  failure = "Could not copy the link.",
): Promise<void> {
  return new Promise<void>((resolve) => {
    let link: string;
    try {
      link = url(getOrigin());
    } catch {
      show({ title: failure, tone: "danger" });
      resolve();
      return;
    }
    copyText(link, (copied) => {
      show(copied ? { title: "Link copied" } : { title: failure, tone: "danger" });
      resolve();
    });
  });
}
