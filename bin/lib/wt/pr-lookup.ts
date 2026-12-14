import { asObject, GH_TIMEOUT_MS, gh, ghFailure, ghTry, originRepository, parseJson } from "./gh.ts";
import { run } from "./proc.ts";
import { requirePublicText } from "./public.ts";
import type { Repo } from "./repo.ts";
import { branchName, issueFromBranch, prNumber, WtError } from "./validate.ts";

// ---------------------------------------------------------------------------------------------
// Pull request lookup

const BASE_FIELDS = "number,state,headRefName,isCrossRepository";
const NO_OPEN_PR = "No open pull request for this branch.";

export interface Pr {
  number: number;
  data: Record<string, unknown>;
}

function toPr(data: Record<string, unknown>): Pr {
  const n = data.number;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
    throw new WtError(1, "gh returned a pull request number bin/wt does not accept.");
  }
  return { number: n, data };
}

export function callerBranch(repo: Repo): string {
  if (!repo.callerBranch) throw new WtError(2, "HEAD is detached: there is no branch to find a pull request for.");
  const b = branchName(repo.callerBranch);
  // gh reads an all-digit argument as a pull request number, not as a branch.
  if (/^[0-9]+$/.test(b)) throw new WtError(2, "Invalid branch name.");
  return b;
}

type PrState = "OPEN" | "MERGED" | "CLOSED";

/** Optional worktree lookups can report a skipped privacy check without exposing the name. */
export class PrLookupPrivacyError extends WtError {}

/**
 * Exact, fully paginated lookup. Search-backed `pr list` can lag and match head prefixes.
 * Supplying localHead selects a worktree's PR; otherwise ambiguous matches are refused.
 */
export function prForBranch(
  repo: Repo,
  branch: string,
  states: readonly PrState[] = ["OPEN"],
  extraFields: string[] = [],
  timeoutMs = GH_TIMEOUT_MS,
  localHead?: string | null,
  repository?: ReturnType<typeof originRepository>,
): Pr | null {
  branchName(branch);
  try {
    requirePublicText(repo, { branch });
  } catch (error) {
    if (error instanceof WtError) throw new PrLookupPrivacyError(error.code, error.message);
    throw error;
  }
  const fields = [BASE_FIELDS, ...extraFields, ...(localHead === undefined ? [] : ["headRefOid"])].join(",");
  const identity = repository ?? originRepository(repo);
  const name = identity.nameWithOwner.slice(identity.owner.length + 1);
  const query = `query($owner: String!, $name: String!, $head: String!, $cursor: String) {
    viewer { login }
    repository(owner: $owner, name: $name) { nameWithOwner
      pullRequests(headRefName: $head, states: [${states.join(", ")}], first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { ${fields.replaceAll(",", " ")} author { login } }
      }
    }
  }`;
  const matches: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const what = "gh api pull requests";
    const result = run(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `owner=${identity.owner}`,
        "-f",
        `name=${name}`,
        "-f",
        `head=${branch}`,
        ...(cursor === null ? [] : ["-f", `cursor=${cursor}`]),
        "--hostname",
        "github.com",
      ],
      { cwd: repo.mainRoot, timeoutMs },
    );
    if (result.code !== 0) ghFailure(repo, result, what);
    const response = asObject(parseJson(result.stdout, what), what);
    if (response.errors !== undefined)
      throw new WtError(1, "Could not read a complete pull request list for this branch.");
    const data = asObject(response.data, what);
    const viewer = asObject(data.viewer, what).login;
    const repository = asObject(data.repository, what);
    if (
      typeof viewer !== "string" ||
      !viewer ||
      typeof repository.nameWithOwner !== "string" ||
      repository.nameWithOwner.toLowerCase() !== identity.nameWithOwner.toLowerCase()
    )
      throw new WtError(1, "Could not verify the pull request repository or author.");
    const connection = asObject(repository.pullRequests, what);
    const page = asObject(connection.pageInfo, what);
    if (!Array.isArray(connection.nodes) || typeof page.hasNextPage !== "boolean")
      throw new WtError(1, "Could not read a complete pull request list for this branch.");
    for (const node of connection.nodes) {
      const pr = asObject(node, what);
      if (pr.isCrossRepository === true) continue;
      if (pr.isCrossRepository !== false || typeof pr.headRefName !== "string" || typeof pr.state !== "string")
        throw new WtError(1, "gh api pull requests returned output bin/wt could not read.");
      if (pr.author === null) continue;
      const login = asObject(pr.author, what).login;
      if (typeof login !== "string") throw new WtError(1, "Could not read the pull request author.");
      if (
        login.toLowerCase() === viewer.toLowerCase() &&
        pr.headRefName === branch &&
        states.some((s) => s === pr.state)
      )
        matches.push(pr);
    }
    if (page.hasNextPage === false) break;
    if (typeof page.endCursor !== "string" || !page.endCursor || seen.has(page.endCursor))
      throw new WtError(1, "Could not read a complete pull request list for this branch.");
    cursor = page.endCursor;
    seen.add(cursor);
  }
  if (localHead !== undefined) {
    // Reused worktree branches prefer their tip, then a current PR, then the newest historical PR.
    const prs = matches.map(toPr).sort((a, b) => b.number - a.number);
    return (
      prs.find((pr) => localHead !== null && pr.data.headRefOid === localHead) ??
      prs.find((pr) => pr.data.state === "OPEN") ??
      prs[0] ??
      null
    );
  }
  if (matches.length > 1) {
    const kind = states.length === 1 ? `${states[0]?.toLowerCase()} ` : "";
    throw new WtError(1, `More than one ${kind}pull request matches this branch.`);
  }
  return matches[0] ? toPr(matches[0]) : null;
}

export function requireOpenPr(
  repo: Repo,
  extraFields: string[] = [],
  identity?: ReturnType<typeof originRepository>,
): Pr {
  const pr = prForBranch(repo, callerBranch(repo), ["OPEN"], extraFields, GH_TIMEOUT_MS, undefined, identity);
  if (!pr) throw new WtError(1, NO_OPEN_PR);
  return pr;
}

/**
 * The PR a command acts on. Without `prArg`: the caller branch's open PR. With it: from any checkout, only
 * for an open PR into main whose head is in this repository (exit 1 else).
 */
export function resolvePr(repo: Repo, prArg: string | undefined, extraFields: string[] = []): Pr {
  if (prArg === undefined) return requireOpenPr(repo, extraFields);
  const n = prNumber(prArg);
  const fields = [BASE_FIELDS, "baseRefName", ...extraFields].join(",");
  const r = ghTry(repo, ["pr", "view", String(n), "--json", fields]);
  if (r.code !== 0) {
    if (/no pull requests? found|could not resolve to a pullrequest/i.test(r.stderr)) {
      throw new WtError(1, "That pull request does not exist.");
    }
    ghFailure(repo, r, "gh pr view");
  }
  const data = asObject(parseJson(r.stdout, "gh pr view"), "gh pr view");
  if (data.number !== n) throw new WtError(1, "gh returned a different pull request than the one asked for.");
  if (data.state !== "OPEN") throw new WtError(1, NO_OPEN_PR);
  if (data.baseRefName !== "main") throw new WtError(1, "The pull request does not target main.");
  if (data.isCrossRepository !== false) throw new WtError(1, "The pull request comes from a fork.");
  return toPr(data);
}

const CLOSING_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    mergeQueue(branch: "main") { id }
    pullRequest(number: $number) {
      body createdAt lastEditedAt
      autoMergeRequest { enabledAt }
      closingIssuesReferences(first: 20) {
        nodes { number repository { nameWithOwner } }
        pageInfo { hasNextPage }
      }
    }
  }
}`;
const CLOSING_MISMATCH = "GitHub's closing issues do not match this branch. Fix the PR body with bin/wt pr edit.";
const CLOSING_UNREADABLE = "Could not read GitHub's closing issues.";
/** A readable mismatch must keep its diagnostic when the caller handles query failures. */
export class ClosingMismatchError extends WtError {
  readonly pr: Record<string, unknown> | undefined;
  constructor(message: string, pr: unknown) {
    super(1, message);
    // Preserve readable body metadata even when the closing set itself cannot be trusted.
    if (typeof pr === "object" && pr !== null && !Array.isArray(pr)) this.pr = pr as Record<string, unknown>;
  }
}

// GitHub documents no parsing bound; field reports range from seconds to over an hour.
// The window compares the local clock with GitHub's timestamps and narrows the race.
// The post-merge check covers only the PR's closing set; the squash message rests on the pre-merge text scan.
const CLOSING_SETTLE_MS = 10 * 60 * 1000;

interface ClosingState {
  pr: Record<string, unknown>;
  repository: string;
  mergeQueue: unknown;
  issues: { number: number; repository: string }[];
}

/** Read the body and parsed closing set together, pinned to the original repository through a merge. */
export function readGithubClosing(
  repo: Repo,
  number: number,
  identity?: ReturnType<typeof originRepository>,
): ClosingState {
  function refuse(): never {
    throw new WtError(1, CLOSING_UNREADABLE);
  }
  let expected: string;
  try {
    expected = (identity ?? originRepository(repo)).nameWithOwner.toLowerCase();
  } catch {
    refuse();
  }
  const what = "GitHub closing issues query";
  const result = gh(
    repo,
    [
      "api",
      "graphql",
      "-f",
      `query=${CLOSING_QUERY}`,
      "-f",
      `owner=${expected.split("/")[0]}`,
      "-f",
      `name=${expected.split("/")[1]}`,
      "-F",
      `number=${number}`,
    ],
    what,
  );
  const response = asObject(parseJson(result, what), what);
  if (response.errors !== undefined) refuse();
  const repository = asObject(asObject(response.data, what).repository, what);
  if (typeof repository.nameWithOwner !== "string" || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu.test(repository.nameWithOwner))
    refuse();
  if (repository.nameWithOwner.toLowerCase() !== expected)
    throw new ClosingMismatchError(
      "GitHub's closing query returned a different repository than origin.",
      repository.pullRequest,
    );
  const pr = asObject(repository.pullRequest, what);
  const connection = asObject(pr.closingIssuesReferences, what);
  const hasNextPage = asObject(connection.pageInfo, what).hasNextPage;
  if (typeof hasNextPage !== "boolean" || !Array.isArray(connection.nodes)) refuse();
  if (hasNextPage || connection.nodes.length > 20)
    throw new ClosingMismatchError("GitHub's closing query returned more than 20 closing issues.", pr);
  const issues: ClosingState["issues"] = [];
  for (const node of connection.nodes) {
    const ref = asObject(node, what);
    const owner = asObject(ref.repository, what).nameWithOwner;
    if (
      typeof ref.number !== "number" ||
      !Number.isSafeInteger(ref.number) ||
      ref.number <= 0 ||
      typeof owner !== "string" ||
      !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu.test(owner)
    )
      refuse();
    issues.push({ number: ref.number, repository: owner });
  }
  return { pr, repository: expected, mergeQueue: repository.mergeQueue, issues };
}

export function foreignClosingIssues(closing: ClosingState, branch: string): string[] {
  const issue = issueFromBranch(branch);
  return closing.issues
    .filter((ref) => ref.number !== issue || ref.repository.toLowerCase() !== closing.repository)
    .map((ref) => `${ref.repository}#${ref.number}`);
}

/** GitHub's parsed closing set is authoritative. Creation/editing may precede its own-issue link. */
export function githubClosingGuard(
  repo: Repo,
  branch: string,
  number: number,
  phase: "merge" | "created" | "edited",
  identity?: ReturnType<typeof originRepository>,
  now: () => number = Date.now,
): Record<string, unknown> {
  function refuseMismatch(message: string): never {
    throw new WtError(
      1,
      phase === "merge"
        ? `${message} Nothing was merged.`
        : `Pull request #${number} was ${phase}, but its closing check failed. ${message} Check it before retrying.`,
    );
  }
  let closing: ClosingState;
  try {
    closing = readGithubClosing(repo, number, identity);
  } catch (error) {
    if (error instanceof ClosingMismatchError) refuseMismatch(error.message);
    throw new WtError(
      error instanceof WtError ? error.code : 1,
      phase === "merge"
        ? `${CLOSING_UNREADABLE} Nothing was merged.`
        : `Pull request #${number} was ${phase}, but its closing check could not be read. Check it before retrying.`,
    );
  }
  if (foreignClosingIssues(closing, branch).length) refuseMismatch(CLOSING_MISMATCH);
  if (phase === "merge") {
    // GitHub returns null for no queue or one the token cannot see, so refusal relies on token visibility.
    // The QUEUED path still stops the workflow if the merge is queued after submission.
    if (closing.mergeQueue === undefined)
      throw new WtError(1, "Could not read the repository's merge queue. Nothing was merged.");
    if (closing.mergeQueue !== null) throw new WtError(1, "Merge queues are not supported. Nothing was merged.");
    if (closing.pr.autoMergeRequest === undefined)
      throw new WtError(1, "Could not read whether auto-merge is enabled. Nothing was merged.");
    if (closing.pr.autoMergeRequest !== null)
      throw new WtError(1, "Auto-merge is enabled on this PR. Nothing was merged.");
    requireSettledClosing(closing.pr, now);
    if (issueFromBranch(branch) !== null && closing.issues.length === 0) refuseMismatch(CLOSING_MISMATCH);
  }
  return closing.pr;
}

function requireSettledClosing(pr: Record<string, unknown>, now: () => number): void {
  const edited = pr.lastEditedAt ?? pr.createdAt;
  const time = typeof edited === "string" ? Date.parse(edited) : Number.NaN;
  const retry = time + CLOSING_SETTLE_MS;
  if (!Number.isFinite(retry) || !Number.isFinite(new Date(retry).getTime()))
    throw new WtError(1, "Could not read when the pull request body last changed. Nothing was merged.");
  if (now() < retry)
    throw new WtError(
      1,
      `GitHub may not have parsed the body yet. Retry at ${new Date(retry).toISOString()} (UTC). Nothing was merged.`,
    );
}
