import { z } from "zod";
import { ITEM_KINDS } from "./item-kinds.ts";
import { LIMITS } from "./limits.ts";
import { FilePath } from "./review.ts";
import { MAX_REVIEW_LINK_HREF_LENGTH, ReviewLink, ReviewLinkFrom } from "./review-link.ts";

export const LINK_READ_FEATURE = "link-read";
export const LINK_READ_MARKDOWN_BYTES = 1048576;
export const LINK_READ_RUN_MS = 10_000;
export const LINK_READ_WAITING = 2;
export const LINK_READ_CLIENT_TIMEOUT_MS = (LINK_READ_WAITING + 1) * LINK_READ_RUN_MS + 5_000;
export const ITEM_READ_FEATURE = "item-read";
export const ITEM_READ_PAGE_BYTES = 24576;

export const ItemReadCursor = z
  .string()
  .regex(/^[1-9]\d{0,15}\.[1-9]\d{0,15}\.(?:0|[1-9]\d{0,15})\.(?:0|[1-9]\d{0,15})$/)
  .refine((value) => value.split(".", 4).every((part) => Number.isSafeInteger(Number(part))));
export type ItemReadCursor = z.infer<typeof ItemReadCursor>;

export function parseItemReadCursor(cursor: ItemReadCursor) {
  const fields = ItemReadCursor.parse(cursor).split(".");
  return { revision: Number(fields[0]), page: Number(fields[1]), part: Number(fields[2]), offset: Number(fields[3]) };
}

export const ItemReadRequest = z.strictObject({
  linkedRevision: ReviewLinkFrom.optional(),
  next: ItemReadCursor.optional(),
});
export type ItemReadRequest = z.infer<typeof ItemReadRequest>;
export const ReadLinkInput = z.strictObject({
  link: z.string().max(MAX_REVIEW_LINK_HREF_LENGTH + 2048),
  next: ItemReadCursor.optional(),
});
export type ReadLinkInput = z.infer<typeof ReadLinkInput>;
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

export const ItemRead = z.strictObject({
  reviewId: z.uuid(),
  title: LinkRead.shape.title,
  kind: z.enum(ITEM_KINDS.map(({ key }) => key)),
  spot: z.literal("item"),
  linkedRevision: ReviewLinkFrom.optional(),
  latestRevision: ReviewLinkFrom,
  revision: ReviewLinkFrom,
  page: z.int().positive(),
  next: ItemReadCursor.optional(),
  note: z.string().optional(),
  markdown: z.string().refine((value) => new TextEncoder().encode(value).length <= ITEM_READ_PAGE_BYTES),
});
export type ItemRead = z.infer<typeof ItemRead>;
export const ReadResult = z.union([LinkRead, ItemRead]);
export type ReadResult = z.infer<typeof ReadResult>;
