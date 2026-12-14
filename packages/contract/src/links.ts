import { z } from "zod";
import { ISSUE_REFS } from "./issue-refs.ts";

import { isRepoUrl, LINKS, parseHttps } from "./url-rules.ts";

export { LINKS } from "./url-rules.ts";
/** An absolute https URL without credentials, as the reviewer's browser should open it. */
export const HttpsUrl = z.string().refine((value) => parseHttps(value) !== null, "expected an https URL");

export const RepoUrl = z.string().refine((value) => isRepoUrl(value), "expected https://host/owner/name");
export type RepoUrl = z.infer<typeof RepoUrl>;

/**
 * Issue titles also refuse what renders as nothing: control and format characters, default-ignorable
 * code points (fillers, variation selectors, tag characters) and the braille blank U+2800.
 */
const invisibleTitleChar = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;
const invisibleTitleChars = new RegExp(invisibleTitleChar.source, "gu");

const isPlainVisible = (value: string): boolean => value.trim() !== "" && !/[\p{Cc}\p{Cf}]/u.test(value);

const isPlainIssueTitle = (value: string): boolean => value.trim() !== "" && !invisibleTitleChar.test(value);

export const PublishLink = z.object({
  url: HttpsUrl,
  label: z.string().min(1).max(LINKS.labelChars).refine(isPlainVisible, "label must be plain visible text"),
  kind: z.enum(["pr", "issue", "other"]).optional(),
});
export type PublishLink = z.infer<typeof PublishLink>;

export const PublishLinks = z.array(PublishLink).max(LINKS.perRevision);
export type PublishLinks = z.infer<typeof PublishLinks>;

export { ISSUE_REFS } from "./issue-refs.ts";

export const IssueState = z.enum(["open", "closed", "merged"]);
export type IssueState = z.infer<typeof IssueState>;

const issueTitle = z
  .string()
  .min(1)
  .max(ISSUE_REFS.titleChars)
  .refine(isPlainIssueTitle, "title must be plain visible text");

const issueNumber = z.int().min(1).max(ISSUE_REFS.maxNumber);

function issueRefsOf<T extends z.ZodType<{ number: number }>>(entry: T) {
  return z
    .array(entry)
    .max(ISSUE_REFS.perRevision)
    .refine((refs) => new Set(refs.map((ref) => ref.number)).size === refs.length, "each issue number at most once");
}

/** The title and state of one issue or pull request the writeup names as `#123`. */
export const IssueRef = z.object({ number: issueNumber, title: issueTitle, state: IssueState });
export type IssueRef = z.infer<typeof IssueRef>;

export const IssueRefs = issueRefsOf(IssueRef);
export type IssueRefs = z.infer<typeof IssueRefs>;

/**
 * Control and whitespace runs become one space, format characters and characters that render as nothing go,
 * then spaces collapse, and the result is trimmed and cut to the limit.
 */
export function plainIssueTitle(value: string): string {
  const flat = value
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(invisibleTitleChars, "")
    .replace(/ +/g, " ")
    .trim();
  if (flat.length <= ISSUE_REFS.titleChars) return flat;
  let end = ISSUE_REFS.titleChars;
  const last = flat.charCodeAt(end - 1);
  // Do not end on the high half of a surrogate pair.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return flat.slice(0, end).trim();
}

/** A manifest cleans each title to plain text first; an entry still invalid after that fails the manifest. */
export const ManifestIssueRef = z.object({
  number: issueNumber,
  title: z.preprocess((value) => (typeof value === "string" ? plainIssueTitle(value) : value), issueTitle),
  state: IssueState,
});
export const ManifestIssueRefs = issueRefsOf(ManifestIssueRef);

/** The publish-level fields that ride beside the writeup: in its source blob and its rendered blob. */
export const PublishMeta = z.object({
  links: PublishLinks.optional(),
  repoUrl: RepoUrl.optional(),
  issueRefs: IssueRefs.optional(),
});
export type PublishMeta = z.infer<typeof PublishMeta>;

/** Copy the populated publish-level fields in their stored key order. */
export function filledPublishMeta(meta: PublishMeta): PublishMeta {
  const filled: Record<string, unknown> = {};
  for (const key of Object.keys(PublishMeta.shape) as (keyof PublishMeta)[]) {
    const value = meta[key];
    if (value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0))
      filled[key] = value;
  }
  return filled;
}
