import { z } from "zod";
import { LIMITS } from "./limits.ts";

const storedName = z
  .string()
  .min(1, "Enter a tag name.")
  .refine((name) => [...name].length <= LIMITS.tagNameChars, `Use at most ${LIMITS.tagNameChars} characters.`);

const characterMessage = "Use letters, numbers, spaces, - _ and .";
export const TagName = z
  .string()
  .refine((name) => !/\p{DI}/u.test(name), characterMessage)
  .transform((name) => name.normalize("NFC").replace(/\s+/gu, " ").trim())
  .pipe(
    storedName.refine(
      (name) => /[\p{L}\p{N}]/u.test(name) && /^(?:[\p{L}\p{N}]\p{M}*|[ ._-])+$/u.test(name),
      characterMessage,
    ),
  );
export type TagName = z.infer<typeof TagName>;

/** Compare NFC tag names by full Unicode case folding, preserving dotless i. */
export function tagNameKey(name: string): string {
  return name
    .normalize("NFC")
    .split("\u0131")
    .map((part) => part.toLowerCase().toUpperCase().toLowerCase())
    .join("\u0131")
    .normalize("NFC");
}

export const AGENT_TAGS_FEATURE = "agent-tags";
export const TagContributor = z.enum(["reviewer", "agent"]);
export type TagContributor = z.infer<typeof TagContributor>;
const contributors = z
  .array(TagContributor)
  .min(1)
  .max(2)
  .refine((values) => values.length === 1 || (values[0] === "reviewer" && values[1] === "agent"));
export const TagIdentity = z.object({ id: z.uuid(), name: storedName });
export type TagIdentity = z.infer<typeof TagIdentity>;
export const ItemTag = TagIdentity.extend({ addedBy: contributors });
export type ItemTag = z.infer<typeof ItemTag>;
export const TagView = TagIdentity.extend({ createdBy: TagContributor, items: z.int().nonnegative() });
export type TagView = z.infer<typeof TagView>;
export const TagList = z.object({ tags: z.array(TagView).max(LIMITS.tags) });
export type TagList = z.infer<typeof TagList>;
export const TagRequest = z.strictObject({ name: TagName });
export type TagRequest = z.infer<typeof TagRequest>;

export const ItemTagsChange = z
  .strictObject({
    add: z.array(z.uuid()).max(LIMITS.itemTags),
    remove: z.array(z.uuid()).max(LIMITS.tags),
  })
  .refine(({ add, remove }) => {
    const ids = [...add, ...remove];
    return new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
  }, "Each tag id may appear only once.");
export type ItemTagsChange = z.infer<typeof ItemTagsChange>;

export const AgentItemTag = ItemTag.omit({ id: true });
export type AgentItemTag = z.infer<typeof AgentItemTag>;
export const AgentItemTags = z.object({ tags: z.array(AgentItemTag).max(LIMITS.itemTags) });
export type AgentItemTags = z.infer<typeof AgentItemTags>;

const uniqueNames = (names: string[]) => new Set(names.map(tagNameKey)).size === names.length;
const additions = z.array(TagName).max(LIMITS.agentItemTags);
export const PublishTags = additions.refine(uniqueNames, "Each tag name may appear only once.");
export const AgentItemTagsChange = z
  .strictObject({
    add: additions.default([]),
    remove: z.array(TagName).max(LIMITS.itemTags).default([]),
  })
  .refine(({ add, remove }) => add.length + remove.length > 0, "Add or remove at least one tag.")
  .refine(({ add, remove }) => uniqueNames([...add, ...remove]), "Each tag name may appear only once.");
export type AgentItemTagsChange = z.infer<typeof AgentItemTagsChange>;
