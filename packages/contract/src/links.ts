import { z } from "zod";
import { ISSUE_REFS, ISSUE_STATES, isPlainIssueTitle, plainIssueTitle } from "./issue-refs.ts";

import { isRepoUrl, LINKS, parseHttps } from "./url-rules.ts";

export { LINKS } from "./url-rules.ts";
/** An absolute https URL without credentials, as the reviewer's browser should open it. */
export const HttpsUrl = z.string().refine((value) => parseHttps(value) !== null, "expected an https URL");

export const RepoUrl = z.string().refine((value) => isRepoUrl(value), "expected https://host/owner/name");
export type RepoUrl = z.infer<typeof RepoUrl>;

const isPlainVisible = (value: string): boolean => value.trim() !== "" && !/[\p{Cc}\p{Cf}]/u.test(value);

export const PublishLink = z.object({
  url: HttpsUrl,
  label: z.string().min(1).max(LINKS.labelChars).refine(isPlainVisible, "label must be plain visible text"),
  kind: z.enum(["pr", "issue", "other"]).optional(),
});
export type PublishLink = z.infer<typeof PublishLink>;

export const PublishLinks = z.array(PublishLink).max(LINKS.perRevision);
export type PublishLinks = z.infer<typeof PublishLinks>;

export { ISSUE_REFS, plainIssueTitle } from "./issue-refs.ts";

export const IssueState = z.enum(ISSUE_STATES);
export type IssueState = z.infer<typeof IssueState>;

const issueTitle = z
  .string()
  .min(1)
  .max(ISSUE_REFS.titleChars)
  .refine(isPlainIssueTitle, "title must be plain visible text");

const issueNumber = z.int().min(1).max(ISSUE_REFS.maxNumber);

export function issueRefsOf<T extends z.ZodType<{ number: number }>>(entry: T) {
  return z
    .array(entry)
    .max(ISSUE_REFS.perRevision)
    .refine((refs) => new Set(refs.map((ref) => ref.number)).size === refs.length, "each issue number at most once");
}

/** The title and state of one issue or pull request the writeup or a Markdown or HTML doc names as `#123`. */
export const IssueRef = z.object({ number: issueNumber, title: issueTitle, state: IssueState });
export type IssueRef = z.infer<typeof IssueRef>;

export const IssueRefs = issueRefsOf(IssueRef);
export type IssueRefs = z.infer<typeof IssueRefs>;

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
