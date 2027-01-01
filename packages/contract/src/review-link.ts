import { z } from "zod";
import { FilePath, TopicSlug } from "./review.ts";
import { FRAME_HASH, FRAME_LIMITS, FRAME_TAG } from "./rules.ts";
import { BlockId } from "./target.ts";

export const MAX_REVIEW_LINK_HREF_LENGTH = 8192;
export const ReviewLinkFrom = z.int().positive();
const contextLength = z.int().min(0).max(FRAME_LIMITS.prefixSuffixChars);
export const PassageFingerprint = z.strictObject({
  prefixLength: contextLength,
  quoteLength: z.int().positive().max(FRAME_LIMITS.quoteChars),
  suffixLength: contextLength,
  hash: z.string().length(16).regex(FRAME_HASH),
  tag: z.string().length(32).regex(FRAME_TAG),
});
export type PassageFingerprint = z.infer<typeof PassageFingerprint>;

export function unpackSpan(span: string): PassageFingerprint {
  const [prefix, quote, suffix, hash, tag] = span.split(".");
  return {
    prefixLength: Number(prefix),
    quoteLength: Number(quote),
    suffixLength: Number(suffix),
    hash: hash ?? "",
    tag: tag ?? "",
  };
}
export const ReviewLinkSpan = z
  .string()
  .regex(/^(0|[1-9]\d?)\.[1-9]\d{0,3}\.(0|[1-9]\d?)\.[0-9a-f]{16}\.[0-9a-f]{32}$/)
  .refine((span) => PassageFingerprint.safeParse(unpackSpan(span)).success);

const writeup = z.strictObject({ tab: z.literal("writeup"), from: ReviewLinkFrom });
const doc = z.strictObject({ tab: z.literal("docs"), doc: FilePath, from: ReviewLinkFrom });
const passage = doc.extend({ span: ReviewLinkSpan });
const comments = z.strictObject({ tab: z.literal("comments"), from: ReviewLinkFrom });
export const ReviewLinkSearch = z.union([writeup, doc, passage, comments]);
export type ReviewLinkSearch = z.infer<typeof ReviewLinkSearch>;
export const ReviewLinkThreadId = z.uuid();
const threadHash = z
  .string()
  .refine((hash) => hash.startsWith("#thread-") && ReviewLinkThreadId.safeParse(hash.slice(8)).success);
const blockHash = z.string().refine((hash) => hash.startsWith("#block-") && BlockId.safeParse(hash.slice(7)).success);
const topicHash = z.string().refine((hash) => hash.startsWith("#topic-") && TopicSlug.safeParse(hash.slice(7)).success);
export const ReviewLink = z.union([
  z.strictObject({ search: writeup, hash: blockHash.or(topicHash) }),
  z.strictObject({ search: doc, hash: blockHash }),
  z.strictObject({ search: passage, hash: z.literal("") }),
  z.strictObject({ search: comments, hash: threadHash }),
]);

export type ReviewLink = z.infer<typeof ReviewLink>;

/** The origin identifies no transport. Only the exact copied path and spot are used. */
function reviewUrl(href: string) {
  const match = /^(?:https?:\/\/[^/?#\\\s]+)?(\/r\/[^/?#\\\s]+)(?:[?#].*)?$/i.exec(href);
  if (!match || /[\r\n\t]/.test(href)) return;
  let url: URL;
  try {
    url = new URL(href, "http://localhost");
  } catch {
    return;
  }
  if (match[1] !== url.pathname || !url.pathname.startsWith("/r/")) return;
  if (url.pathname.length + url.search.length + url.hash.length > MAX_REVIEW_LINK_HREF_LENGTH) return;
  const reviewId = z.uuid().safeParse(url.pathname.slice(3)).data;
  if (reviewId) return { reviewId, url };
}

export function parseReviewUrl(href: string): { reviewId: string; link: ReviewLink } | undefined {
  const parsed = reviewUrl(href);
  if (!parsed) return;
  const { reviewId, url } = parsed;
  const link = decodeReviewLink(url.searchParams, url.hash);
  if (link) return { reviewId, link };
}

function decodeSearch(params: URLSearchParams) {
  const search: Record<string, unknown> = Object.create(null);
  for (const [key, value] of params) {
    if (Object.hasOwn(search, key)) return undefined;
    try {
      search[key] = JSON.parse(value);
    } catch {
      search[key] = value;
    }
  }
  return search;
}

/** Decode a copied spot link. Each query field occurs exactly once. */
export function decodeReviewLink(params: URLSearchParams, hash: string) {
  return ReviewLink.safeParse({ search: decodeSearch(params), hash }).data;
}

export const ItemTab = z.enum(["writeup", "files", "diff", "docs", "questions", "comments"]);
export type ItemTab = z.infer<typeof ItemTab>;

// Accept the address bar's view state, refusing unknown or invalid fields instead of dropping them.
const itemSearch = z.strictObject({
  rev: z.union([z.number(), z.string()]).transform(Number).pipe(ReviewLinkFrom).optional(),
  tab: ItemTab.optional(),
  doc: FilePath.optional(),
  view: z.enum(["reading", "original", "source"]).optional(),
  thread: z.guid().optional(),
});

export function parseItemUrl(href: string): { reviewId: string; linkedRevision?: number } | undefined {
  const parsed = reviewUrl(href);
  if (!parsed || parsed.url.hash) return;
  const search = itemSearch.safeParse(decodeSearch(parsed.url.searchParams)).data;
  if (search) return { reviewId: parsed.reviewId, ...(search.rev !== undefined && { linkedRevision: search.rev }) };
}
