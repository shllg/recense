import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CommandTable } from "./command.ts";
import { repoDiagnostic } from "./diagnostics.ts";
import { reviewDiffDigest } from "./digest.ts";
import { run } from "./proc.ts";
import { git, gitTry, linkedTop, listGitWorktrees, type Repo } from "./repo.ts";
import { branchName, commitSha, type Onto, ontoFlag, parseFlags, WtError } from "./validate.ts";

function worktreeRoots(repo: Repo): string[] {
  try {
    const roots = new Set([repo.mainRoot, ...listGitWorktrees(repo).map((worktree) => worktree.path)]);
    for (const path of [...roots]) {
      try {
        roots.add(realpathSync.native(path));
      } catch (error) {
        // A missing worktree still owns its listed path until Git prunes it.
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      }
    }
    return [...roots];
  } catch {
    throw new WtError(69, "Could not determine this repository's worktree paths. bin/wt cannot check the approval.");
  }
}

export function inside(roots: string[], path: string): boolean {
  return roots.some((root) => {
    const rel = relative(root, path);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  });
}

function unavailable(): WtError {
  return new WtError(
    69,
    process.env.RECENSE_BIN
      ? "RECENSE_BIN does not name an executable file."
      : "recense is not on PATH. Install recense, or set RECENSE_BIN to its absolute path.",
  );
}

export function recenseProgram(roots: string[]): string {
  const override = process.env.RECENSE_BIN;
  if (override && !isAbsolute(override)) throw new WtError(2, "RECENSE_BIN must be an absolute path.");
  const candidates = override
    ? [override]
    : (process.env.PATH ?? "")
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => `${dir}${sep}recense`);
  for (const program of candidates) {
    let real: string;
    try {
      if (!statSync(program).isFile()) continue;
      accessSync(program, constants.X_OK);
      real = realpathSync.native(program);
    } catch {
      continue;
    }
    // This catches a recense copy in the repository. A wrapper can still dispatch elsewhere.
    if (inside(roots, program) || inside(roots, real)) {
      throw new WtError(
        69,
        "The recense program lies inside this repository. bin/wt reads approvals only through an installed recense.",
      );
    }
    // Shims dispatch on the invoked name.
    return program;
  }
  throw unavailable();
}

/** Check the nearest existing directory too, since recense can create its state on first use. */
function realpathInside(roots: string[], path: string): boolean {
  let dir = path;
  for (;;) {
    try {
      const real = realpathSync.native(dir);
      // A still-listed worktree may be among the missing directories below this ancestor.
      return inside(roots, real) || (dir !== path && inside(roots, resolve(real, relative(dir, path))));
    } catch (error) {
      const parent = dirname(dir);
      if (parent === dir || (error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      dir = parent;
    }
  }
}

export function assertRecenseEnv(roots: string[]): void {
  // Mirror stateDir and configDir in apps/recense/src/state/paths.ts.
  const home = homedir();
  const { XDG_DATA_HOME, XDG_CONFIG_HOME } = process.env;
  // The command also honours EMEND_HOME, the name before the rename, when RECENSE_HOME is unset.
  const homeName = process.env.RECENSE_HOME ? "RECENSE_HOME" : "EMEND_HOME";
  const RECENSE_HOME = process.env.RECENSE_HOME || process.env.EMEND_HOME;
  if (RECENSE_HOME && !isAbsolute(RECENSE_HOME)) throw new WtError(69, `${homeName} must be an absolute path.`);
  const dataHome = XDG_DATA_HOME && isAbsolute(XDG_DATA_HOME) ? XDG_DATA_HOME : join(home, ".local", "share");
  const configHome = XDG_CONFIG_HOME && isAbsolute(XDG_CONFIG_HOME) ? XDG_CONFIG_HOME : join(home, ".config");
  const state =
    RECENSE_HOME ||
    (process.platform === "darwin"
      ? join(home, "Library", "Application Support", "recense")
      : join(dataHome, "recense"));
  // recense moves the folders of the name before the rename into the new places on its first start, so a
  // link inside the repository at an old name would end up there. Check them as well.
  const legacyState =
    process.platform === "darwin" ? join(home, "Library", "Application Support", "emend") : join(dataHome, "emend");
  const folders: [string, string][] = [
    ["home", home],
    ["state", state],
    ["config", join(configHome, "recense")],
    ["old config", join(configHome, "emend")],
    ...(RECENSE_HOME ? [] : ([["old state", legacyState]] as [string, string][])),
  ];
  for (const [name, path] of folders) {
    const resolved = resolve(path);
    if (
      inside(roots, resolved) ||
      realpathInside(roots, resolved) ||
      (path !== resolved && realpathInside(roots, path))
    ) {
      throw new WtError(
        69,
        `recense's ${name} folder lies inside this repository. bin/wt reads approvals only from your own recense state.`,
      );
    }
  }
}

interface ReviewSide {
  path: string;
  side: "old" | "new";
}

interface ReviewDiff {
  hashDigest?: string | null;
  hashOnly?: ReviewSide[];
  files: number;
  digest: string;
}

interface Revision {
  diff?: ReviewDiff | null;
  revision: number;
  head: string | null;
}

type AnswerKind = "go" | "approve";

interface Review {
  answerWaiting?: boolean | null;
  answerKind?: AnswerKind | null;
  id: string;
  state: string;
  branch: string | null;
  approved: Revision | null;
  newest: Revision | null;
}

const UUID =
  /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReviewSide(value: unknown): value is ReviewSide {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    value.path.length >= 1 &&
    value.path.length <= 4096 &&
    (value.side === "old" || value.side === "new")
  );
}

function isReviewDiff(value: unknown): value is ReviewDiff | null {
  return (
    value === null ||
    (isRecord(value) &&
      typeof value.files === "number" &&
      Number.isSafeInteger(value.files) &&
      value.files >= 0 &&
      value.files <= 10_000 &&
      typeof value.digest === "string" &&
      /^[0-9a-f]{64}$/.test(value.digest) &&
      (!("hashDigest" in value) ||
        value.hashDigest === null ||
        (typeof value.hashDigest === "string" && /^[0-9a-f]{64}$/.test(value.hashDigest))) &&
      (!("hashOnly" in value) ||
        (Array.isArray(value.hashOnly) && value.hashOnly.length <= 20_000 && value.hashOnly.every(isReviewSide))))
  );
}

function isRevision(value: unknown): value is Revision | null {
  return (
    value === null ||
    (isRecord(value) &&
      typeof value.revision === "number" &&
      Number.isSafeInteger(value.revision) &&
      value.revision > 0 &&
      (value.head === null || typeof value.head === "string") &&
      (!("diff" in value) || isReviewDiff(value.diff)))
  );
}

function isReview(value: unknown): value is Review {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    UUID.test(value.id) &&
    (value.branch === null || typeof value.branch === "string") &&
    typeof value.state === "string" &&
    (!("answerWaiting" in value) || value.answerWaiting === null || typeof value.answerWaiting === "boolean") &&
    (!("answerKind" in value) ||
      value.answerKind === null ||
      value.answerKind === "go" ||
      value.answerKind === "approve") &&
    isRevision(value.newest) &&
    isRevision(value.approved)
  );
}

const unreadable = "recense returned a review list bin/wt cannot read.";

function parseReviews(stdout: string): Review[] {
  let list: unknown;
  try {
    list = JSON.parse(stdout);
  } catch {
    throw new WtError(69, unreadable);
  }
  if (!isRecord(list) || !Array.isArray(list.items) || list.items.length > 1000 || !list.items.every(isReview)) {
    throw new WtError(69, unreadable);
  }
  return list.items;
}

type Refusal = { ok: false; reason: string; waitingAnswer?: AnswerKind | "unknown" };

type Approval = { ok: true; reviewId: string; revision: number; hashOnlyNewPaths: string[] } | Refusal;

function unreportedReview(id: string): WtError {
  return new WtError(
    69,
    `recense did not report the approved diff or a waiting answer for review ${id}: its server or hub predates 0.20.0, or this is a local copy of a review that moved to a hub. Update recense, or check the review on its hub.`,
  );
}

function quotedPath(path: string): string {
  const ascii = path.replace(/[^\x20-\x7e]|["`]/gu, "?");
  const shortened = ascii.length > 120 ? `${ascii.slice(0, 117)}...` : ascii;
  return `"${shortened}"`;
}

const HARNESS_PATH = /^\.box\.conf$|^(?:bin|scripts)(?:\/|$)|(?:^|\/)\.(?:claude|codex|github)\//iu;

function hashOnlyRefusal(entries: ReviewSide[], binaryOrLargeSides: Set<string>): string | null {
  for (const { path, side } of entries) {
    if (side === "new" && HARNESS_PATH.test(path))
      return `the approved revision shows ${quotedPath(path)} without its bytes, and bin/wt never merges an unshown file under the harness paths`;
    if (!binaryOrLargeSides.has(`${path}\tnew`) && (side === "new" || !binaryOrLargeSides.has(`${path}\told`)))
      return `the approved revision shows ${quotedPath(path)} without its bytes, but its ${side} side in this commit is text of at most 1 MiB`;
  }
  return null;
}

export function reportHashOnlySides(paths: readonly string[]): void {
  const limit = 20;
  for (const path of paths.slice(0, limit))
    process.stderr.write(`bin/wt: approved without its bytes shown in recense: ${quotedPath(path)}\n`);
  if (paths.length > limit) process.stderr.write(`... and ${paths.length - limit} more\n`);
}

function listReviews(repo: Repo, sha: string): Review[] {
  commitSha(sha);
  const roots = worktreeRoots(repo);
  const program = recenseProgram(roots);
  assertRecenseEnv(roots);
  const { code, stdout, stderr } = run(program, ["ls", "--json", "--head", sha], { cwd: homedir(), timeoutMs: 30_000 });
  if (code === 127) throw unavailable();
  if (code === 124) throw new WtError(69, "recense did not answer within 30 seconds.");
  if (code !== 0) {
    const usage = "Usage: recense ls [--json].";
    if (stdout.includes(usage) || stderr.includes(usage)) {
      const source = process.env.RECENSE_BIN ? "in RECENSE_BIN" : "on PATH";
      throw new WtError(
        69,
        `The recense ${source} is too old to report approvals; it needs 0.20.0 or later. Update it.`,
      );
    }
    const first = repoDiagnostic(repo, stderr).split("\n", 1)[0] ?? "";
    throw new WtError(69, `recense ls failed: ${first.slice(0, 200).replaceAll("\t", " ")}`);
  }

  return parseReviews(stdout);
}

function branchReviews(repo: Repo, branch: string, sha: string) {
  const matches = listReviews(repo, sha).filter((r) => r.approved?.head === sha || r.newest?.head === sha);
  const onBranch = matches.filter((r) => r.branch === branch);
  const candidates = onBranch.filter(
    (r): r is Review & { approved: Revision } =>
      r.state === "approved" && r.approved?.head === sha && r.newest?.revision === r.approved.revision,
  );
  return { matches, onBranch, candidates };
}

type AnswerCheck = { ok: true } | Refusal;

function checkWaitingAnswer(
  { onBranch, candidates }: ReturnType<typeof branchReviews>,
  check: "approval" | "answer",
): AnswerCheck {
  if (
    onBranch.some((r) => r.answerWaiting === undefined) ||
    (check === "approval" && candidates.some((r) => r.approved.diff === undefined))
  ) {
    const source = process.env.RECENSE_BIN ? "in RECENSE_BIN" : "on PATH";
    throw new WtError(
      69,
      `The recense ${source} is too old to report approved diffs and waiting answers; it needs 0.20.0 or later. Update it.`,
    );
  }
  const waiting = candidates.find((r) => r.answerWaiting) ?? onBranch.find((r) => r.answerWaiting);
  if (waiting) {
    return {
      ok: false,
      reason: `an owner answer is waiting in review ${waiting.id}`,
      waitingAnswer: waiting.answerKind ?? "unknown",
    };
  }
  const unknownWaiting = onBranch.find((r) => r.answerWaiting === null);
  if (unknownWaiting) throw unreportedReview(unknownWaiting.id);
  return { ok: true };
}

function noCandidateReason(matches: Review[], onBranch: Review[], sha: string): string {
  if (
    onBranch.some(({ approved, newest }) => approved?.head === sha && newest && newest.revision > approved.revision)
  ) {
    return "a newer revision was published after the approval";
  }
  if (onBranch.some((r) => r.newest?.head === sha)) return "published, not approved";
  if (matches.length && !onBranch.length) return "the review of this commit names another branch";
  return "no review of this commit";
}

/**
 * Reads waiting answers and the gate's approval again just before the merge call or before main moves.
 * Any recense failure throws as at the gate.
 */
export function recheckApproval(
  repo: Repo,
  branch: string,
  sha: string,
  approval: { reviewId: string; revision: number },
): AnswerCheck {
  const reviews = branchReviews(repo, branch, sha);
  const answer = checkWaitingAnswer(reviews, "answer");
  if (!answer.ok) return answer;

  const sameReview = (r: Review) => r.id === approval.reviewId;
  const candidates = reviews.candidates.filter(sameReview);
  if (candidates.some((r) => r.approved.revision === approval.revision)) return { ok: true };
  if (candidates.length) return { ok: false, reason: "the approved revision changed after the approval check" };
  return {
    ok: false,
    reason: noCandidateReason(reviews.matches.filter(sameReview), reviews.onBranch.filter(sameReview), sha),
  };
}

export function readApproval(repo: Repo, branch: string, sha: string, onto: Onto): Approval {
  const reviews = branchReviews(repo, branch, sha);
  const answer = checkWaitingAnswer(reviews, "approval");
  if (!answer.ok) return answer;
  const { matches, onBranch, candidates } = reviews;
  if (!candidates.length) return { ok: false, reason: noCandidateReason(matches, onBranch, sha) };

  const unknownDiff = candidates.find((r) => r.approved.diff === null);
  if (unknownDiff) throw unreportedReview(unknownDiff.id);
  const withFiles = candidates.filter((r) => r.approved.diff && r.approved.diff.files > 0);
  if (!withFiles.length) return { ok: false, reason: "the approved revision shows no diff" };

  const cwd = repo.callerTop ?? repo.mainRoot;
  const commit = gitTry(repo, ["cat-file", "-t", sha], { cwd });
  if (commit.code !== 0 || commit.stdout !== "commit")
    throw new WtError(69, `The commit ${sha} is not available locally. Run bin/wt fetch.`);
  const baseRef = onto === "main" ? "refs/heads/main" : "refs/remotes/origin/main";
  const base = gitTry(repo, ["merge-base", baseRef, sha], { cwd });
  if (base.code !== 0 || !/^[0-9a-f]{40}$/.test(base.stdout))
    throw new WtError(69, `bin/wt found no merge base of ${sha} with ${onto}.`);

  const expected = reviewDiffDigest(repo, base.stdout, sha);
  if (expected === null)
    return {
      ok: false,
      reason: "this commit's diff cannot match a recense revision: it has a path recense cannot show",
    };
  const shown = withFiles.find((review) => review.approved.diff?.digest === expected.digest);
  if (shown) return { ok: true, reviewId: shown.id, revision: shown.approved.revision, hashOnlyNewPaths: [] };

  let approval: Approval | undefined;
  let firstRefusal: string | null = null;
  for (const review of withFiles) {
    const diff = review.approved.diff;
    if (diff?.hashDigest !== expected.digest) continue;
    if (diff.hashOnly === undefined) throw new WtError(69, unreadable);
    if (approval) continue;
    const reason = hashOnlyRefusal(diff.hashOnly, expected.binaryOrLargeSides);
    if (reason === null)
      approval = {
        ok: true,
        reviewId: review.id,
        revision: review.approved.revision,
        hashOnlyNewPaths: diff.hashOnly.filter(({ side }) => side === "new").map(({ path }) => path),
      };
    else firstRefusal ??= reason;
  }
  if (approval) return approval;
  if (firstRefusal) return { ok: false, reason: firstRefusal };
  if (expected.withoutContent !== null) {
    const update = candidates.some((r) => r.approved.diff?.hashDigest != null)
      ? ""
      : "; update recense to one that reports hashDigest";
    return {
      ok: false,
      reason: `the approved revision shows a different diff than this commit has against ${onto}; a binary or large file such as ${quotedPath(expected.withoutContent)} matches only when recense recorded a hash for each of its unshown sides${update}`,
    };
  }
  return { ok: false, reason: `the approved revision shows a different diff than this commit has against ${onto}` };
}

export const commands: CommandTable = {
  approval: ({ repo, args }) => {
    const { flags } = parseFlags(args, { branch: "string", head: "string", onto: "string" });
    const onto = ontoFlag(flags.onto);
    let branch: string;
    let sha: string;
    if (repo.callerTop === repo.mainRoot) {
      if (typeof flags.branch !== "string" || typeof flags.head !== "string") {
        throw new WtError(2, "In the main checkout, run bin/wt approval --branch <name> --head <sha>.");
      }
      branch = branchName(flags.branch);
      sha = flags.head;
    } else {
      const top = linkedTop(repo);
      if (flags.branch !== undefined) throw new WtError(2, "--branch is only for the main checkout.");
      if (!repo.callerBranch) throw new WtError(2, "HEAD is detached. Check out a branch first.");
      branch = repo.callerBranch;
      sha = typeof flags.head === "string" ? flags.head : git(repo, ["rev-parse", "HEAD"], { cwd: top });
    }
    const result = readApproval(repo, branch, sha, onto);
    if (!result.ok) {
      process.stdout.write(`not approved: ${result.reason}\n`);
      if (result.waitingAnswer) process.stdout.write(`waiting answer: ${result.waitingAnswer}\n`);
      return 1;
    }
    reportHashOnlySides(result.hashOnlyNewPaths);
    process.stdout.write(`approved ${sha} review ${result.reviewId} revision ${result.revision}\n`);
  },
};
