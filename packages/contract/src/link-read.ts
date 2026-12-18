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

const positive = "[1-9][0-9]{0,15}";
const index = `(?:0|${positive})`;
const time = `(?:0|-?${positive})`;
const uuid = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const uuidSchema = z.uuid();
const position = `(?:([hn])|(${time})-(${uuid}))`;
const threadKey = `(${time})-(${uuid})-${position}(?:-(${positive})-([0-9a-f]{12}))?`;
const cursorPattern = new RegExp(`^(${positive})[.](${positive})[.](${index})[.](?:(${index})|${threadKey})$`);

export type ItemThreadKey = {
  threadTime: number;
  threadId: string;
  at: "h" | "n" | { createdAt: number; id: string };
  piece: number;
  hash?: string;
};

function cursorFields(value: string) {
  const match = cursorPattern.exec(value);
  if (!match) return;
  const [, revision, page, part, unit, threadTime, threadId, marker, commentTime, commentId, piece, hash] = match;
  const numbers = [revision, page, part, unit, threadTime, commentTime, piece];
  if (numbers.some((field) => field !== undefined && !Number.isSafeInteger(Number(field)))) return;
  const base = { revision: Number(revision), page: Number(page), part: Number(part) };
  if (unit !== undefined) return { ...base, unit: Number(unit) };
  if (!threadId || !uuidSchema.safeParse(threadId).success) return;
  let at: ItemThreadKey["at"];
  if (marker === "h" || marker === "n") at = marker;
  else {
    if (!commentId || !uuidSchema.safeParse(commentId).success) return;
    at = { createdAt: Number(commentTime), id: commentId };
  }
  const key: ItemThreadKey = {
    threadTime: Number(threadTime),
    threadId,
    at,
    piece: Number(piece ?? 0),
    ...(hash && { hash }),
  };
  return { ...base, unit: key };
}

export const ItemReadCursor = z
  .string()
  .max(190)
  .regex(cursorPattern)
  .refine((value) => cursorFields(value) !== undefined);
export type ItemReadCursor = z.infer<typeof ItemReadCursor>;

export function parseItemReadCursor(cursor: ItemReadCursor) {
  const fields = cursorFields(cursor);
  if (!fields) throw new Error("Invalid item read cursor");
  return fields;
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
