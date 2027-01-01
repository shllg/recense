import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import type { BundleFinding } from "./findings.ts";
import { branchClaims, indexClaims, issueSnapshot, issueSnapshotText, type PickedIssue, pickIssue } from "./issues.ts";
import { allocatePort, validFindingIds, type WorktreeEntry, withRegistry } from "./registry.ts";
import {
  assertNoGitlinksInRef,
  assertRefFormat,
  fetchOrigin,
  git,
  gitTry,
  listGitWorktrees,
  type Repo,
  refExists,
} from "./repo.ts";
import { branchName, issueNumber, refName, requireIssueBranch, WtError } from "./validate.ts";

// ---------------------------------------------------------------------------------------------
// Setup

/** `fix/inbox` -> `fix--inbox`. */
export function worktreeDirName(branch: string): string {
  return branch.replaceAll("/", "--");
}

/**
 * Holds a worktree's review folders outside the worktree and its git folders.
 * The lifecycle skills create one folder per hand-off with `mktemp -d`.
 */
export function reviewRoot(repo: Repo, branch: string): string {
  return join(repo.mainRoot, ".wt", "reviews", worktreeDirName(branch));
}

export interface SetupOptions {
  branch: string;
  from?: string;
  /** A number is approved here; spawn supplies its freshly approved issue to share the same snapshot. */
  issue?: number | PickedIssue;
  findings?: BundleFinding[];
  mode?: "github" | "local";
  /** Ports with a listener, from busyPorts(), taken before the lock. Default: none. */
  busy?: ReadonlySet<number>;
}

export interface SetupResult {
  path: string;
  branch: string;
  port: number;
  recenseHome: string;
}

function pathExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Makes `dir` a real directory (never a symlink): creates it when absent, tightens its mode when asked. */
function ensureRealDir(dir: string, mode?: number): void {
  let st: ReturnType<typeof lstatSync> | null = null;
  try {
    st = lstatSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (st === null) mkdirSync(dir, { mode: mode ?? 0o755 });
  else if (!st.isDirectory()) throw new Error("a path that must be a plain directory is not one");
  if (mode !== undefined) chmodSync(dir, mode);
}

/** Creates `file` exclusively and never through a symlink (O_EXCL, O_NOFOLLOW). Returns after writing. */
function createNew(file: string, data: string | Buffer, mode: number): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try {
    writeSync(fd, Buffer.from(data));
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

/** Writes `.wt/worktree.json`, `.wt/.gitignore` and `.wt/home`. Refuses a symlink anywhere on the way. */
export function writeWtFiles(entry: WorktreeEntry, branch: string): string {
  const wt = join(entry.path, ".wt");
  const recenseHome = join(wt, "home");
  ensureRealDir(wt, 0o700);
  ensureRealDir(recenseHome, 0o700);
  // .wt holds this checkout's private state; ignore it even where the repository's .gitignore does not.
  createNew(join(wt, ".gitignore"), "*\n", 0o600);
  const info = {
    branch,
    port: entry.port,
    recenseHome,
    issue: entry.issue,
    mode: entry.mode,
    findings: entry.findings,
  };
  createNew(join(wt, "worktree.json"), `${JSON.stringify(info, null, 2)}\n`, 0o600);
  return recenseHome;
}

/** Creates `dir/name` exclusively, never following a symlink. `dir` must be a real directory. */
export function writeNew(dir: string, name: string, text: string, mode: number): void {
  if (!lstatSync(dir).isDirectory()) throw new Error("not a plain directory");
  const fd = openSync(
    join(dir, name),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    mode,
  );
  try {
    writeFileSync(fd, text);
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

export function writeIssueSnapshot(dir: string, issue: PickedIssue): void {
  writeNew(dir, "issue.md", issueSnapshotText(issue), 0o600);
  writeNew(dir, "issue.json", `${JSON.stringify(issueSnapshot(issue), null, 2)}\n`, 0o600);
}

export function writeFindingsBundle(dir: string, findings: BundleFinding[]): void {
  const snapshot = findings.map(({ id, title, detail, path, line, kind, rule, severity, size, commit, createdAt }) => ({
    id,
    title,
    detail,
    path,
    line,
    kind,
    rule,
    severity,
    size,
    commit,
    createdAt,
  }));
  writeNew(dir, "bundle.json", `${JSON.stringify({ version: 1, findings: snapshot }, null, 2)}\n`, 0o600);
}

/** The gitignored files a new worktree needs (such as the MCP server registration) are listed in this file. */
const INCLUDE_FILE = ".worktreeinclude";

/** A path from git, made safe to print on one line. */
function shown(p: string): string {
  return p.replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
}

/**
 * The files `<main>/.worktreeinclude` selects: untracked files that match its patterns (gitignore syntax) and
 * that the repository's own ignore rules also ignore. Git does the matching. Empty when the file is missing.
 */
function worktreeIncludePaths(repo: Repo, note: (what: string, why: string) => void): string[] {
  const list = join(repo.mainRoot, INCLUDE_FILE);
  try {
    if (!lstatSync(list).isFile()) {
      note(INCLUDE_FILE, "it is not a regular file");
      return [];
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") note(INCLUDE_FILE, "it could not be read");
    return [];
  }
  const matched = gitTry(repo, ["ls-files", "-z", "--others", "--ignored", `--exclude-from=${list}`]);
  if (matched.code !== 0) {
    note(INCLUDE_FILE, "git could not match it");
    return [];
  }
  const candidates = matched.stdout.split("\0").filter((p) => p !== "");
  if (candidates.length === 0) return [];
  const ignored = gitTry(repo, ["check-ignore", "-z", "--stdin"], { input: `${candidates.join("\0")}\0` });
  if (ignored.code === 1) return [];
  if (ignored.code !== 0) {
    note(INCLUDE_FILE, "git could not check which files are ignored");
    return [];
  }
  return ignored.stdout.split("\0").filter((p) => p !== "");
}

/** Reads a regular file below `root` (every parent a real directory, the file not a symlink) with its mode. */
function readSource(root: string, parts: string[]): { data: Buffer; mode: number } | string {
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    try {
      if (!lstatSync(dir).isDirectory()) return "a parent folder in the main checkout is not a plain directory";
    } catch {
      return "a parent folder in the main checkout could not be read";
    }
  }
  let fd: number | null = null;
  try {
    fd = openSync(join(dir, parts[parts.length - 1] as string), constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile()) return "the main checkout's file is not a regular file";
    return { data: readFileSync(fd), mode: st.mode & 0o7777 };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ELOOP" ? "the main checkout's file is a symlink" : "the main checkout's file could not be read";
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Copies the gitignored files that `<main>/.worktreeinclude` lists into a new worktree, with their mode.
 * Paths that are empty, absolute, hold `..`, or lie under `.git/` or `.wt/` are skipped. So are symlinked sources
 * and folders, and an existing target is kept. Each skip is one stderr line. A failure here never fails setup.
 */
export function copyLocalFiles(repo: Repo, worktree: string): void {
  const note = (what: string, why: string) => process.stderr.write(`Skipped ${shown(what)}: ${why}.\n`);
  let paths: string[];
  try {
    paths = worktreeIncludePaths(repo, note);
  } catch {
    note(INCLUDE_FILE, "it could not be processed");
    return;
  }
  for (const rel of paths) {
    try {
      const parts = rel.split("/");
      if (rel === "" || isAbsolute(rel) || parts.some((p) => p === "" || p === "." || p === "..")) {
        note(rel, "the path is not a plain relative path");
        continue;
      }
      if (parts[0] === ".git" || parts[0] === ".wt") {
        note(rel, `${parts[0]} is not copied`);
        continue;
      }
      const target = join(worktree, ...parts);
      if (!target.startsWith(worktree + sep)) {
        note(rel, "the destination lies outside the worktree");
        continue;
      }
      const source = readSource(repo.mainRoot, parts);
      if (typeof source === "string") {
        note(rel, source);
        continue;
      }
      let dir = worktree;
      let blocked = false;
      for (const part of parts.slice(0, -1)) {
        dir = join(dir, part);
        try {
          ensureRealDir(dir);
        } catch {
          blocked = true;
          break;
        }
      }
      if (blocked) {
        note(rel, "a parent folder in the worktree is not a plain directory");
        continue;
      }
      try {
        createNew(target, source.data, source.mode);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") note(rel, "the worktree already has it");
        else throw e;
      }
    } catch {
      note(rel, "it could not be copied");
    }
  }
}

let beforeWorktreeAdd: ((branch: string) => void) | null = null;

/** Test seam: runs just before `git worktree add`, to simulate a ref that moves after it was checked. */
export function setBeforeWorktreeAddHookForTests(hook: ((branch: string) => void) | null): void {
  beforeWorktreeAdd = hook;
}

/** True when the caller stands in a linked worktree rather than the main checkout (or outside any). */
function fromLinkedWorktree(repo: Repo): boolean {
  return repo.callerTop !== null && repo.callerTop !== repo.mainRoot;
}

export function originHasBranch(repo: Repo, branch: string): boolean {
  const remote = gitTry(repo, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`]);
  if (remote.code === 0) return true;
  if (remote.code === 2) return false;
  throw new WtError(69, "Could not reach origin to check the branch.");
}

/** Creates a worktree for `branch` with a port and a private RECENSE_HOME. Exit 3 when the branch or directory is taken. */
export function setup(repo: Repo, o: SetupOptions): SetupResult {
  if (o.issue !== undefined && o.findings !== undefined)
    throw new WtError(2, "Give either an issue or findings. Nothing was created.");
  const ids = o.findings?.map((finding) => finding.id);
  if (ids !== undefined && !validFindingIds(ids)) throw new WtError(2, "Invalid finding ids. Nothing was created.");
  const branch = branchName(o.branch);
  const from = o.from === undefined ? undefined : refName(o.from);
  const prepared = typeof o.issue === "object" && o.issue !== null ? o.issue : undefined;
  const issue = o.issue === undefined ? undefined : issueNumber(String(prepared?.number ?? o.issue));
  requireIssueBranch(branch, issue);
  const mode = o.mode ?? "github";
  if (ids && mode !== "github") throw new WtError(2, "A fixer uses the github mode. Nothing was created.");
  if (issue !== undefined && mode === "local")
    throw new WtError(2, "A local landing does not close the issue; use the github mode.");
  if (mode !== "github" && mode !== "local") throw new WtError(2, "Invalid mode.");
  const approved = issue === undefined ? undefined : (prepared ?? pickIssue(repo, issue));
  assertRefFormat(repo, branch);

  const path = join(repo.worktreesDir, worktreeDirName(branch));
  const localExists = refExists(repo, `refs/heads/${branch}`);
  let originExists = false;
  if (!localExists) {
    fetchOrigin(repo);
    if (issue === undefined)
      originExists = ids ? originHasBranch(repo, branch) : refExists(repo, `refs/remotes/origin/${branch}`);
  }
  if (ids && (localExists || originExists)) throw new WtError(3, "The branch already exists. Nothing was created.");
  if ((localExists || originExists) && from !== undefined) {
    throw new WtError(2, "--from applies only to a new branch. Nothing was created.");
  }
  if ((localExists || originExists) && fromLinkedWorktree(repo)) {
    throw new WtError(
      2,
      "From a worktree, bin/wt setup creates only new branches; run it from the main checkout to check out an existing one. Nothing was created.",
    );
  }
  // The owner lands work on local main and pushes later, so a new branch starts from local main.
  const start = from ?? "refs/heads/main";
  if (!localExists && !originExists && !refExists(repo, start)) {
    throw new WtError(2, "The source ref was not found. Nothing was created.");
  }
  // The ref that gets checked out: a gitlink in it must never be checked out, and neither may a tracked .wt.
  const checkedOut = localExists ? `refs/heads/${branch}` : originExists ? `refs/remotes/origin/${branch}` : start;
  // Resolve once: the checks and `worktree add` must see the same commit even if a fetch moves the ref meanwhile.
  const resolved = gitTry(repo, ["rev-parse", "--verify", "--quiet", `${checkedOut}^{commit}`]);
  if (resolved.code !== 0 || !/^[0-9a-f]{40,64}$/.test(resolved.stdout)) {
    throw new WtError(2, "The source ref was not found. Nothing was created.");
  }
  const sha = resolved.stdout;
  if (gitTry(repo, ["ls-tree", `${sha}^{tree}`, "--", ".wt"]).stdout !== "") {
    throw new WtError(2, "The ref tracks a .wt entry, which bin/wt keeps for its own state. Nothing was created.");
  }
  if (localExists || originExists || from !== undefined) {
    try {
      assertNoGitlinksInRef(repo, sha);
    } catch (e) {
      throw e instanceof WtError ? new WtError(e.code, `${e.message} Nothing was created.`) : e;
    }
  }

  const outcome = withRegistry(repo, (r) => {
    if (issue !== undefined && indexClaims(branchClaims(repo, r)).has(issue)) {
      throw new WtError(3, `Issue #${issue} is already taken. Nothing was created.`);
    }
    if (Object.hasOwn(r.worktrees, branch)) {
      throw new WtError(3, "A worktree is already registered for this branch. Nothing was created.");
    }
    if (listGitWorktrees(repo).some((w) => w.branch === branch)) {
      throw new WtError(3, "This branch is already checked out in another worktree. Nothing was created.");
    }
    if (pathExists(path)) {
      throw new WtError(3, "The worktree directory already exists. Nothing was created.");
    }
    const port = allocatePort(r, o.busy ?? new Set());
    mkdirSync(repo.worktreesDir, { recursive: true });
    beforeWorktreeAdd?.(branch);
    const add = ["worktree", "add", "--quiet"];
    if (localExists) add.push(path, branch);
    else add.push("--no-track", "-b", branch, path, sha);
    git(repo, add);
    if (localExists) {
      // The branch is checked out by name: it must still be the commit that was checked.
      const head = gitTry(repo, ["rev-parse", "HEAD"], { cwd: path });
      if (head.code !== 0 || head.stdout !== sha) {
        gitTry(repo, ["worktree", "remove", "--force", "--", path]);
        throw new WtError(
          1,
          "The branch moved while the worktree was being created, so it was removed. Nothing was created.",
        );
      }
    } else if (originExists) {
      git(repo, ["branch", "--quiet", `--set-upstream-to=origin/${branch}`, branch]);
    }

    const entry: WorktreeEntry = { path, port, issue, mode, createdAt: new Date().toISOString() };
    if (!localExists && !originExists) entry.newBranch = true;
    if (ids) entry.findings = ids;
    r.worktrees[branch] = entry;
    try {
      const recenseHome = writeWtFiles(entry, branch);
      if (approved) writeIssueSnapshot(join(path, ".wt"), approved);
      if (o.findings) writeFindingsBundle(join(path, ".wt"), o.findings);
      return { entry, recenseHome, failure: null as WtError | null };
    } catch (e) {
      const why = e instanceof Error ? e.message : "unknown error";
      const failure = new WtError(
        1,
        `The worktree exists at ${path} but its .wt files could not be written (${why}). ` +
          `Registered with port ${port}. Remove it with: bin/wt cleanup ${branch}`,
      );
      return { entry, recenseHome: join(path, ".wt", "home"), failure };
    }
  });
  if (outcome.failure) throw outcome.failure;
  copyLocalFiles(repo, path);
  return { path, branch, port: outcome.entry.port, recenseHome: outcome.recenseHome };
}
