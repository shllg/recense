import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { FilePath } from "./review.ts";
import { MAX_REVIEW_LINK_HREF_LENGTH, ReviewLink, ReviewLinkFrom } from "./review-link.ts";

export const LINK_READ_FEATURE = "link-read";
export const LINK_READ_MARKDOWN_BYTES = 1048576;
export const LINK_READ_RUN_MS = 10_000;
export const LINK_READ_WAITING = 2;
export const LINK_READ_CLIENT_TIMEOUT_MS = (LINK_READ_WAITING + 1) * LINK_READ_RUN_MS + 5_000;
export const ReadLinkInput = z.object({ link: z.string().max(MAX_REVIEW_LINK_HREF_LENGTH + 2048) });
export const LinkReadRequest = ReviewLink;
export type LinkReadRequest = z.infer<typeof LinkReadRequest>;

export const LinkRead = z
  .object({
    reviewId: z.uuid(),
    title: z.string().max(LIMITS.titleChars),
    linkedRevision: ReviewLinkFrom,
    latestRevision: ReviewLinkFrom,
    revision: ReviewLinkFrom,
    spot: z.enum(["paragraph", "section", "topic", "passage", "thread"]),
    where: z.discriminatedUnion("area", [
      z.object({ area: z.literal("writeup"), section: z.string() }),
      z.object({ area: z.literal("doc"), path: FilePath }),
      z.object({ area: z.literal("diff"), path: FilePath }),
      z.object({ area: z.literal("review") }),
    ]),
    note: z.string().optional(),
    markdown: z.string().refine((value) => new TextEncoder().encode(value).length <= LINK_READ_MARKDOWN_BYTES),
    truncated: z.literal(true).optional(),
  })
  .refine(
    (value) => value.spot === "thread" || value.where.area === "writeup" || value.where.area === "doc",
    "Only threads can refer to a diff or the whole review.",
  );
export type LinkRead = z.infer<typeof LinkRead>;
