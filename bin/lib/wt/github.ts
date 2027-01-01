import { isatty } from "node:tty";
import { stripVTControlCharacters } from "node:util";
import {
  checkPublicChange,
  checkPublicPush,
  PublicCheckError,
  type PushDestination,
  readPushDestination,
  readPushRemote,
} from "../../../scripts/check-public.ts";
import { readApproval, recheckApproval, reportHashOnlySides } from "./approval.ts";
import { closingGuard } from "./closing.ts";
import type { Command, CommandTable } from "./command.ts";
import { gitLocalDiagnostic, repoDiagnostic } from "./diagnostics.ts";
import { changeDigest } from "./digest.ts";
import { resolveMergedFindings } from "./findings.ts";
import { asObject, gh, ghFailure, ghTry, githubRepository, originRepository, parseJson } from "./gh.ts";
import { checkIssue } from "./issues.ts";
import { refuseAfterWait } from "./pass.ts";
import {
  ClosingMismatchError,
  callerBranch,
  foreignClosingIssues,
  githubClosingGuard,
  type Pr,
  prForBranch,
  readGithubClosing,
  requireOpenPr,
  resolvePr,
} from "./pr-lookup.ts";
import type { RunResult } from "./proc.ts";
import { requirePublic, requirePublicText } from "./public.ts";
import { readRegistry } from "./registry.ts";
import { assertNoHistoryOverrides, fetchOrigin, gitTry, type Repo, requireGlobalIdentity } from "./repo.ts";
import { hasTerminal, readTerminalLine } from "./terminal.ts";
import {
  branchName,
  commitSha,
  isFixerBranch,
  issueFromBranch,
  oneLine,
  parseFlags,
  prNumber,
  textArg,
  WtError,
} from "./validate.ts";

// ---------------------------------------------------------------------------------------------
// fetch and push

export function fetch(repo: Repo): void {
  fetchOrigin(repo);
}

/** Push the checked local branch, with a lease pinned to origin's advertised branch tip. */
export function pushArgs(branch: string, forceWithLease: boolean, expected = ""): string[] {
  const args = ["push", "-u", "--no-follow-tags"];
  if (forceWithLease) args.push(`--force-with-lease=refs/heads/${branch}:${expected}`);
  args.push("--", "origin", `refs/heads/${branch}:refs/heads/${branch}`);
  return args;
}

/** The tracking ref or origin's advertised branch must confirm the checked commit after a push. */
export function requireCheckedPush(checked: string, received: RunResult): void {
  if (received.code !== 0 || !/^[0-9a-f]{40,64}$/.test(received.stdout)) {
    throw new WtError(1, "Could not confirm what origin received. Check the branch on GitHub.");
  }
  if (received.stdout !== checked) {
    throw new WtError(1, "origin received a commit other than the checked one. Check the branch on GitHub.");
  }
}

/** Preserve the force-if-includes guard: the advertised tip must have been integrated on this branch. */
function requireIntegrated(repo: Repo, top: string, branch: string, expected: string): void {
  if (!expected) return;
  const pins = ["--no-replace-objects", "-c", "i18n.logOutputEncoding=UTF-8"];
  const reflog = gitTry(
    repo,
    [...pins, "reflog", "show", "--no-show-signature", "--format=%H", `refs/heads/${branch}`],
    { cwd: top },
  );
  if (reflog.code !== 0)
    throw new WtError(1, `git reflog failed: ${gitLocalDiagnostic(repo, reflog.stderr, top) || `exit ${reflog.code}`}`);
  for (const sha of new Set(reflog.stdout.split("\n").filter(Boolean))) {
    const result = gitTry(repo, [...pins, "merge-base", "--is-ancestor", expected, sha], { cwd: top });
    if (result.code === 0) return;
    if (result.code !== 1)
      throw new WtError(
        1,
        `git merge-base failed: ${gitLocalDiagnostic(repo, result.stderr, top) || `exit ${result.code}`}`,
      );
  }
  throw new WtError(1, "The destination branch has changes that were never integrated. Nothing was pushed.");
}

const MARKER_TERMINAL_MESSAGE = "--accept-new-markers needs an interactive terminal: the owner runs it there.";
// This terminal check is friction against agents, not proof that the owner is present.
export const markerTerminal = {
  stdinTTY: () => isatty(0),
  stderrTTY: () => isatty(2),
  available: hasTerminal,
  readLine(prompt: string): string {
    try {
      return readTerminalLine(prompt);
    } catch {
      throw new WtError(1, MARKER_TERMINAL_MESSAGE);
    }
  },
};

export function push(
  repo: Repo,
  top: string,
  o: { forceWithLease: boolean; acceptNewMarkers?: boolean; beforePush?: () => void },
): void {
  if (o.acceptNewMarkers && (!markerTerminal.stdinTTY() || !markerTerminal.stderrTTY() || !markerTerminal.available()))
    throw new WtError(1, MARKER_TERMINAL_MESSAGE);
  assertNoHistoryOverrides(repo, "Nothing was pushed.");
  requireGlobalIdentity(repo, top);
  const head = gitTry(repo, ["symbolic-ref", "--quiet", "HEAD"], { cwd: top });
  if (head.code !== 0 || head.stdout === "") throw new WtError(2, "HEAD is detached. Nothing was pushed.");
  if (!head.stdout.startsWith("refs/heads/")) throw new WtError(2, "HEAD is not a local branch. Nothing was pushed.");
  const branch = branchName(head.stdout.slice("refs/heads/".length));
  requirePublicText(repo, { branch });
  // Resolve HEAD once and recheck the branch immediately before either kind of push.
  const sha = gitTry(repo, ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: top });
  if (sha.code !== 0 || !/^[0-9a-f]{40}$/.test(sha.stdout)) {
    throw new WtError(1, "Could not resolve HEAD. Nothing was pushed.");
  }
  let destination: PushDestination | undefined;
  let markerCount = 0;
  requirePublic(() => {
    destination = readPushDestination(top);
    const result = checkPublicPush(top, sha.stdout, { root: repo.mainRoot, requireTerms: true, destination, branch });
    markerCount = result.newMarkers?.length ?? 0;
    if (markerCount && !o.acceptNewMarkers)
      result.hits.push("Only the owner may push new allow markers. Nothing was pushed.");
    return result;
  });
  if (
    o.acceptNewMarkers &&
    markerTerminal.readLine(
      "Only the owner may approve new allow markers. Type the number of new allow marker notes printed above to push: ",
    ) !== String(markerCount)
  )
    throw new WtError(1, "The new allow marker count was not confirmed. Nothing was pushed.");
  if (!destination) throw new WtError(69, "check:public: could not read destination refs");
  const checkedUrl = destination.url;
  const expected = destination.refs.get(`refs/heads/${branch}`) ?? "";
  if (o.forceWithLease) requireIntegrated(repo, top, branch, expected);
  o.beforePush?.();
  requirePublic(() => {
    if (readPushRemote(top).url !== checkedUrl) {
      throw new PublicCheckError(1, "origin changed after the check. Nothing was pushed.");
    }
    return { hits: [], notes: [] };
  });
  // A commit can still land between this recheck and git push's own ref read.
  // The post-push tracking-ref check detects whether origin received a different commit.
  const current = gitTry(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: top });
  if (current.code !== 0 || current.stdout !== sha.stdout) {
    throw new WtError(1, "The branch moved after HEAD was resolved. Nothing was pushed.");
  }
  const r = gitTry(repo, pushArgs(branch, o.forceWithLease, expected), { cwd: top });
  if (r.code !== 0) {
    const unreachable =
      /could not resolve|unable to access|could not read from remote|connection (timed out|refused|reset)|network is unreachable/i.test(
        r.stderr,
      );
    const diagnostic = repoDiagnostic(repo, r.stderr);
    throw new WtError(
      unreachable ? 69 : 1,
      `git push failed: could not publish the checked commit.${diagnostic ? `\n${diagnostic}` : ""}`,
    );
  }
  let received = gitTry(repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], { cwd: top });
  if (received.code === 1 && received.stdout === "" && received.stderr === "") {
    const ref = `refs/heads/${branch}`;
    const advertised = gitTry(repo, ["ls-remote", "--quiet", "--", "origin", ref], { cwd: top });
    const fields = advertised.stdout.split("\t");
    received = { ...advertised, stdout: fields.length === 2 && fields[1] === ref ? (fields[0] ?? "") : "" };
  }
  requireCheckedPush(sha.stdout, received);
}

// ---------------------------------------------------------------------------------------------
// pr subcommands. Each returns the text for stdout (possibly empty).

export function prCreate(repo: Repo, o: { title: string; body: string; draft: boolean }): string {
  const branch = callerBranch(repo);
  const title = oneLine(o.title, "title");
  requirePublicText(repo, { title, body: o.body, branch });
  closingGuard(repo, branch, o.body);
  closingGuard(repo, branch, `${title}\n\n${o.body}`, false);
  fetchOrigin(repo);
  requireNoUnpushedMain(repo, "HEAD", repo.callerTop ?? repo.mainRoot, "Nothing was created.");
  if (prForBranch(repo, branch)) throw new WtError(3, "An open pull request already exists for this branch.");
  const args = ["pr", "create", "--head", branch, "--base", "main", `--title=${title}`];
  if (o.draft) args.push("--draft");
  const out = gh(repo, [...args, "--body-file", "-"], "gh pr create", o.body);
  const printed = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/pull\/([1-9][0-9]*)\/?$/iu.exec(out.trim());
  if (!printed?.[1] || !printed[2])
    throw new WtError(
      1,
      "Pull request creation succeeded, but gh did not print a valid PR URL. Check it before retrying.",
    );
  if (originRepository(repo).nameWithOwner.toLowerCase() !== printed[1].toLowerCase())
    throw new WtError(1, "Pull request creation returned a URL for a different repository. Check it before retrying.");
  const number = prNumber(printed[2]);
  let confirmed: Pr | null;
  try {
    confirmed = prForBranch(repo, branch);
  } catch (error) {
    const detail = error instanceof WtError ? ` ${error.message}` : "";
    throw new WtError(
      1,
      `Pull request #${number} was created, but its exact branch lookup could not confirm it. Check it before retrying.${detail}`,
    );
  }
  if (confirmed?.number !== number)
    throw new WtError(
      1,
      `Pull request #${number} was created, but its exact branch lookup could not confirm it. Check it before retrying.`,
    );
  githubClosingGuard(repo, branch, number, "created");
  return out;
}

function validatedPrBranch(repo: Repo, head: unknown, prArg: string | undefined, outcome: string): string {
  const branch = head;
  if (typeof branch !== "string") throw new WtError(1, `Could not read the pull request head branch. ${outcome}`);
  try {
    branchName(branch);
  } catch {
    throw new WtError(1, `The pull request head branch is invalid. ${outcome}`);
  }
  if (branch !== repo.callerBranch && !(prArg !== undefined && repo.callerTop === repo.mainRoot))
    throw new WtError(1, `The pull request head branch does not match the caller's branch. ${outcome}`);
  return branch;
}

export function prEdit(repo: Repo, o: { pr?: string; title?: string; body?: string }): string {
  if (o.title === undefined && o.body === undefined) {
    throw new WtError(2, "Nothing to change: give --title, --title-file, --body or --body-file.");
  }
  const title = o.title === undefined ? null : oneLine(o.title, "title");
  requirePublicText(repo, { title: o.title, body: o.body, branch: repo.callerBranch ?? undefined });
  const pr = resolvePr(repo, o.pr, ["title", "body"]);
  const branch = validatedPrBranch(repo, pr.data.headRefName, o.pr, "Nothing was changed.");
  const body = o.body ?? prText(pr.data, "body");
  requirePublicText(repo, { title: title ?? prText(pr.data, "title"), body, branch });
  closingGuard(repo, branch, body);
  closingGuard(repo, branch, `${title ?? prText(pr.data, "title")}\n\n${body}`, false);
  const args = ["pr", "edit", String(pr.number)];
  if (title !== null) args.push(`--title=${title}`);
  if (o.body !== undefined) args.push("--body-file", "-");
  const out = gh(repo, args, "gh pr edit", o.body);
  // This read may precede GitHub parsing the edit; the merge re-reads under the settle window.
  githubClosingGuard(repo, branch, pr.number, "edited");
  return out;
}

function prText(pr: Record<string, unknown>, field: "title" | "body"): string {
  const text = pr[field];
  if (typeof text !== "string") throw new WtError(1, "Could not read the pull request text.");
  return text;
}

const LOCAL_MAIN_MESSAGE = "This branch holds commits of local main that origin/main lacks. Push main first.";

/**
 * Exit 1 when `head` is built on commits of local main that origin/main lacks: a squash merge would carry them
 * into origin/main and local main would diverge. Reads refs only; it never pushes main. Skipped without a local main.
 */
function requireNoUnpushedMain(repo: Repo, head: string, cwd: string, outcome: string): void {
  if (gitTry(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/main"], { cwd }).code !== 0) return;
  const mb = gitTry(repo, ["merge-base", head, "refs/heads/main"], { cwd });
  const ok =
    mb.code === 0 &&
    mb.stdout !== "" &&
    gitTry(repo, ["merge-base", "--is-ancestor", mb.stdout, "refs/remotes/origin/main"], { cwd }).code === 0;
  if (!ok) throw new WtError(1, `${LOCAL_MAIN_MESSAGE} ${outcome}`);
}

/** The PR head, fetched as a temporary ref, must be the reviewed commit; then the unpushed-main check runs on it. */
function checkMergeBase(repo: Repo, n: number, sha: string): void {
  fetchOrigin(repo);
  const ref = `refs/wt-pr-merge/${n}`;
  const fetched = gitTry(repo, ["fetch", "--quiet", "origin", `+refs/pull/${n}/head:${ref}`]);
  try {
    const head = gitTry(repo, ["--no-replace-objects", "cat-file", "-t", sha]);
    if (head.code !== 0 || head.stdout !== "commit") {
      throw new WtError(1, "The reviewed head commit is not available locally. Nothing was merged.");
    }
    if (fetched.code !== 0) throw new WtError(69, "Could not fetch the pull request head. Nothing was merged.");
    if (gitTry(repo, ["rev-parse", "--verify", ref]).stdout !== sha) {
      throw new WtError(1, "The pull request head is not the reviewed commit. Nothing was merged.");
    }
    requireNoUnpushedMain(repo, sha, repo.mainRoot, "Nothing was merged.");
    const base = gitTry(repo, ["--no-replace-objects", "merge-base", "refs/remotes/origin/main", sha]);
    if (base.code !== 0 || !/^[0-9a-f]{40}$/.test(base.stdout)) {
      throw new WtError(1, "Could not resolve the pull request merge base. Nothing was merged.");
    }
    requirePublic(() =>
      checkPublicChange(repo.mainRoot, base.stdout, sha, { root: repo.mainRoot, requireTerms: true }),
    );
  } finally {
    gitTry(repo, ["update-ref", "-d", ref]);
  }
}

/** Deletes only the remote head branch. The local branch is never touched; a failure is one stderr line. */
function deleteRemoteBranch(repo: Repo, head: unknown, mergedHead: string, identity: string): void {
  const keep = (why: string) => process.stderr.write(`remote branch kept: ${why}\n`);
  let branch: string;
  try {
    branch = branchName(String(head));
  } catch {
    keep("the head branch name is not one bin/wt deletes");
    return;
  }
  let destination: ReturnType<typeof readPushRemote>;
  try {
    destination = readPushRemote(repo.mainRoot);
  } catch {
    keep("origin must have exactly one push destination equal to its fetch destination");
    return;
  }
  let repository: string;
  try {
    repository = githubRepository(destination.url).nameWithOwner;
  } catch {
    keep("origin's push destination is not a GitHub repository");
    return;
  }
  if (repository.toLowerCase() !== identity.toLowerCase()) {
    keep("origin no longer identifies the merged repository");
    return;
  }
  const advertised = gitTry(repo, ["ls-remote", "--quiet", "--", "origin", `refs/heads/${branch}`], {
    timeoutMs: 5000,
  });
  // GitHub may already have deleted it. An unreadable remote is not proof that the branch is gone.
  if (advertised.code === 0 && advertised.stdout === "") return;
  // The lease keeps a branch that moved after the merge: only the merged head is deleted.
  const r = gitTry(repo, [
    "push",
    `--force-with-lease=refs/heads/${branch}:${mergedHead}`,
    "origin",
    "--delete",
    `refs/heads/${branch}`,
  ]);
  if (r.code !== 0) keep(repoDiagnostic(repo, r.stderr).split("\n").slice(-1)[0] || `git exited ${r.code}`);
}

/**
 * Squash-merges the PR. Requires base `main`, a same-repository head, state OPEN and a head commit equal to
 * `matchHead`. Returns `MERGED <mergeCommit>`; uncertain outcomes print their state and throw a warning.
 */
export function prMerge(
  repo: Repo,
  o: { pr?: string; matchHead: string; approvedHead?: string; subject: string; body: string },
  now: () => number = Date.now,
): string {
  const sha = commitSha(o.matchHead);
  const subject = oneLine(o.subject, "subject");
  refuseAfterWait(repo, "Nothing was merged.");
  assertNoHistoryOverrides(repo, "Nothing was merged.");
  requirePublicText(repo, { message: `${subject}\n\n${o.body}`, branch: repo.callerBranch ?? undefined });
  const identity = originRepository(repo);
  const n = o.pr !== undefined ? prNumber(o.pr) : requireOpenPr(repo, [], identity).number;
  const r = ghTry(
    repo,
    ["pr", "view", String(n), "--json", "number,baseRefName,headRefName,isCrossRepository,state,headRefOid,title,body"],
    undefined,
    identity.nameWithOwner,
  );
  if (r.code !== 0) {
    if (/no pull requests? found|could not resolve to a pullrequest/i.test(r.stderr))
      throw new WtError(1, "That pull request does not exist.");
    ghFailure(repo, r, "gh pr view");
  }
  const pr = asObject(parseJson(r.stdout, "gh pr view"), "gh pr view");
  if (pr.baseRefName !== "main") throw new WtError(1, "The pull request does not target main. Nothing was merged.");
  if (pr.isCrossRepository !== false) throw new WtError(1, "The pull request comes from a fork. Nothing was merged.");
  if (pr.state !== "OPEN") throw new WtError(1, "The pull request is not open. Nothing was merged.");
  if (pr.headRefOid !== sha)
    throw new WtError(1, "The pull request head is not the reviewed commit. Nothing was merged.");

  const branch = validatedPrBranch(repo, pr.headRefName, o.pr, "Nothing was merged.");
  requirePublicText(repo, { title: prText(pr, "title"), body: prText(pr, "body"), branch });
  const issue = issueFromBranch(branch);
  if (issue !== null && checkIssue(repo) !== issue)
    throw new WtError(1, "The checked issue does not match the pull request head. Nothing was merged.");
  closingGuard(repo, branch, `${prText(pr, "title")}\n\n${prText(pr, "body")}`, false);
  closingGuard(repo, branch, `${subject}\n\n${o.body}`, false);
  checkMergeBase(repo, n, sha);
  const approved = commitSha(o.approvedHead ?? sha);
  if (approved !== sha) {
    const head = gitTry(repo, ["--no-replace-objects", "cat-file", "-t", approved]);
    if (head.code !== 0 || head.stdout !== "commit") {
      throw new WtError(1, "The approved head commit is not available locally. Nothing was merged.");
    }
  }
  const approval = readApproval(repo, branch, approved, "origin/main");
  if (!approval.ok) {
    throw new WtError(
      1,
      `recense shows no approval of ${approved} on ${branch}: ${approval.reason}. Nothing was merged.`,
    );
  }
  if (
    approved !== sha &&
    changeDigest(repo, "refs/remotes/origin/main", approved) !== changeDigest(repo, "refs/remotes/origin/main", sha)
  ) {
    throw new WtError(1, "The pull request head changes the approved change. Nothing was merged.");
  }
  const closingPr = githubClosingGuard(repo, branch, n, "merge", identity, now);
  const closingBody = prText(closingPr, "body");
  requirePublicText(repo, { title: prText(pr, "title"), body: closingBody, branch });
  closingGuard(repo, branch, `${prText(pr, "title")}\n\n${closingBody}`, false);

  reportHashOnlySides(approval.hashOnlyNewPaths);
  const recheck = recheckApproval(repo, branch, approved, approval);
  if (!recheck.ok) {
    throw new WtError(
      1,
      `recense shows no approval of ${approved} on ${branch}: ${recheck.reason}. Nothing was merged.`,
    );
  }
  // Check again without holding the registry lock across the network call. The merge changes only
  // GitHub, and sync-main checks again under the lock before moving the main checkout.
  refuseAfterWait(repo, "Nothing was merged.");
  const merge = ghTry(
    repo,
    ["pr", "merge", String(n), "--squash", "--match-head-commit", sha, `--subject=${subject}`, "--body-file", "-"],
    o.body,
    identity.nameWithOwner,
  );
  // gh can fail after the merge succeeded (for example when the merge is queued or the read races), so read the state back.
  const after = ghTry(
    repo,
    ["pr", "view", String(n), "--json", "state,mergeCommit,headRefOid"],
    undefined,
    identity.nameWithOwner,
  );
  if (after.code !== 0) {
    if (merge.code !== 0) ghFailure(repo, merge, "gh pr merge");
    throw new WtError(
      1,
      "gh pr merge succeeded, but the pull request could not be read back. The merge may have happened: check with gh pr view.",
    );
  }
  const state = asObject(parseJson(after.stdout, "gh pr view"), "gh pr view");
  if (state.state === "MERGED") {
    const oid =
      typeof state.mergeCommit === "object" && state.mergeCommit !== null
        ? (state.mergeCommit as Record<string, unknown>).oid
        : undefined;
    if (typeof oid !== "string" || !/^[0-9a-f]{40}$/.test(oid))
      throw new WtError(1, "The pull request is merged, but its merge commit could not be read.");
    const warnings: string[] = [];
    if (typeof state.headRefOid !== "string" || !/^[0-9a-f]{40}$/.test(state.headRefOid))
      warnings.push("Warning: the merged head could not be read. Check the merged changes with the owner.");
    else if (state.headRefOid !== sha)
      warnings.push("Warning: the merged head is not the approved one. Check the merged changes with the owner.");
    const alreadyMerged = /^\W*Pull request\b.*\bwas already merged\W*$/mu;
    if (
      alreadyMerged.test(stripVTControlCharacters(merge.stdout)) ||
      alreadyMerged.test(stripVTControlCharacters(merge.stderr))
    )
      warnings.push(
        "Warning: gh reported that the PR was already merged. This squash message was not used. Check the result.",
      );
    else if (merge.code !== 0 && state.headRefOid === sha)
      warnings.push("Warning: gh pr merge reported an error, but the PR is merged. Check the result.");
    else if (merge.code === 0 && merge.stderr !== "")
      warnings.push("Warning: gh pr merge reported a warning, but the PR is merged. Check the result.");
    let closingAfterPr: Record<string, unknown> | undefined;
    try {
      const closingAfter = readGithubClosing(repo, n, identity);
      closingAfterPr = closingAfter.pr;
      const foreign = foreignClosingIssues(closingAfter, branch);
      if (foreign.length)
        warnings.push(`Warning: the merge may have closed ${foreign.join(", ")}. Check and reopen each issue.`);
    } catch (error) {
      if (error instanceof ClosingMismatchError) {
        closingAfterPr = error.pr;
        warnings.push(`Warning: ${error.message} Check the PR's closed issues and reopen any foreign ones.`);
      } else {
        warnings.push(
          "Warning: the post-merge closing check could not run. Check the PR's closed issues and reopen any foreign ones.",
        );
      }
    }
    if (closingAfterPr && closingAfterPr.lastEditedAt !== closingPr.lastEditedAt)
      warnings.push(
        "Warning: the PR body was edited during the merge. Check its closed issues and reopen any foreign ones.",
      );
    if (warnings.length) {
      print(`MERGED ${oid}`);
      throw new WtError(1, warnings.join("\n"));
    }
    if (isFixerBranch(branch)) {
      let fixed: string[];
      let recovery = "Resolve none by hand without checking which findings this PR fixed.";
      try {
        const entry = readRegistry(repo).worktrees[branch];
        if (!entry?.findings) throw new WtError(1, `The worktree registry lists no findings for ${branch}.`);
        recovery =
          `From the main checkout, run bin/wt fetch, then bin/findings resolve <id> --fixed ${oid} ` +
          `for each of ${entry.findings.join(", ")} that bin/findings show still shows claimed by ${branch}.`;
        fixed = resolveMergedFindings(repo, entry.findings, { branch, worktree: entry.path }, oid);
      } catch (error) {
        print(`MERGED ${oid}`);
        const reason = error instanceof Error ? error.message.replace(/\.$/, "") : "unknown error";
        throw new WtError(
          1,
          `Warning: the merge is done, but its findings were not recorded as fixed: ${reason}. ${recovery}`,
        );
      }
      for (const id of fixed) print(`FIXED ${id}`);
    }
    deleteRemoteBranch(repo, pr.headRefName, sha, identity.nameWithOwner);
    return `MERGED ${oid}`;
  }
  if (merge.code !== 0) ghFailure(repo, merge, "gh pr merge");
  if (state.state === "OPEN") {
    print("QUEUED");
    throw new WtError(
      1,
      "Warning: the eventual queued merge is not checked. The owner must check the PR's closed issues after it merges.",
    );
  }
  throw new WtError(1, "The pull request was closed without a merge.");
}

// ---------------------------------------------------------------------------------------------
// Commands

function print(text: string): void {
  if (text !== "") process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function str(v: string | boolean | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function need(v: string | boolean | undefined): string {
  if (typeof v !== "string") throw new WtError(2, "A required option is missing.");
  return v;
}

const fetchCommand: Command = ({ repo, args }) => {
  parseFlags(args, {}, 0);
  fetch(repo);
};

const pushCommand: Command = ({ repo, args }) => {
  const { flags } = parseFlags(args, { "force-with-lease": "boolean", "accept-new-markers": "boolean" }, 0);
  if (!repo.callerTop) throw new WtError(2, "Run this inside a checkout.");
  push(repo, repo.callerTop, {
    forceWithLease: flags["force-with-lease"] === true,
    acceptNewMarkers: flags["accept-new-markers"] === true,
  });
};

const prCommand: Command = ({ repo, args }) => {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case "number": {
      const { flags } = parseFlags(rest, { branch: "string", state: "string" });
      const state = str(flags.state) ?? "open";
      if (state !== "open" && state !== "merged") throw new WtError(2, "PR state must be open or merged.");
      const branch = str(flags.branch) ?? callerBranch(repo);
      const pr = prForBranch(repo, branch, [state === "open" ? "OPEN" : "MERGED"]);
      if (!pr) throw new WtError(1, `No ${state} pull request for this branch.`);
      print(String(pr.number));
      return;
    }
    case "create": {
      const { flags } = parseFlags(rest, {
        title: "string",
        "title-file": "string",
        body: "string",
        "body-file": "string",
        draft: "boolean",
      });
      print(
        prCreate(repo, {
          title: textArg(str(flags.title), str(flags["title-file"]), "title", true) as string,
          body: textArg(str(flags.body), str(flags["body-file"]), "body", true) as string,
          draft: flags.draft === true,
        }),
      );
      return;
    }
    case "edit": {
      const { flags } = parseFlags(rest, {
        pr: "string",
        title: "string",
        "title-file": "string",
        body: "string",
        "body-file": "string",
      });
      print(
        prEdit(repo, {
          pr: str(flags.pr),
          title: textArg(str(flags.title), str(flags["title-file"]), "title", false) ?? undefined,
          body: textArg(str(flags.body), str(flags["body-file"]), "body", false) ?? undefined,
        }),
      );
      return;
    }
    case "merge": {
      const { flags } = parseFlags(rest, {
        pr: "string",
        "match-head": "string",
        "approved-head": "string",
        subject: "string",
        "subject-file": "string",
        body: "string",
        "body-file": "string",
      });
      print(
        prMerge(repo, {
          pr: str(flags.pr),
          matchHead: need(flags["match-head"]),
          approvedHead: str(flags["approved-head"]),
          subject: textArg(str(flags.subject), str(flags["subject-file"]), "subject", true) as string,
          body: textArg(str(flags.body), str(flags["body-file"]), "body", true) as string,
        }),
      );
      return;
    }
    default:
      throw new WtError(2, "Unknown pr subcommand. Use number, create, edit or merge.");
  }
};

const repoCommand: Command = ({ repo, args }) => {
  parseFlags(args, {}, 0);
  try {
    print(originRepository(repo).nameWithOwner);
  } catch (error) {
    if (error instanceof WtError) throw new WtError(69, error.message);
    throw error;
  }
};

export const commands: CommandTable = {
  repo: repoCommand,
  fetch: fetchCommand,
  push: pushCommand,
  pr: prCommand,
};
