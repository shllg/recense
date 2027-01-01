import { type Dirent, existsSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { agentInside, agentInventory, closeWorkspace, detectedBackend, isInside, locatedAgents } from "./agents.ts";
import { archiveReview } from "./archive.ts";
import type { Command, CommandTable } from "./command.ts";
import { listFindings, releaseOrphanedClaim } from "./findings.ts";
import { PrLookupPrivacyError, prForBranch } from "./pr-lookup.ts";
import { run } from "./proc.ts";
import { busyPorts, readRegistry, type WorktreeEntry, withRegistry } from "./registry.ts";
import { assertNoGitlinks, git, gitTry, listGitWorktrees, type Repo } from "./repo.ts";
import { reviewRoot, setup } from "./setup.ts";
import { terminal } from "./terminal.ts";
import { branchName, commitSha, issueNumber, parseFlags, requireIssueBranch, WtError } from "./validate.ts";

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

// ---------------------------------------------------------------------------------------------
// List

export interface ListRow {
  branch: string;
  path: string;
  issue?: number;
  findings: string[] | null;
  port: number;
  mode: "github" | "local";
  /** Commits on the branch that its base lacks (local main for a local-mode entry, origin/main otherwise), or null when unknown. */
  ahead: number | null;
  /** Commits on its base that the branch lacks, or null when unknown. */
  behind: number | null;
  dirty: boolean | null;
  pr: { number: number; state: string } | "?" | null;
  /** herdr status of an agent working inside the worktree, or null. */
  agent: string | null;
  /** The registry lists the worktree but its directory is gone. */
  missing: boolean;
}

/** True when `branch` is a name bin/wt itself could have created. Names from the registry or git output pass through this before git or gh sees them. */
function plainBranch(branch: string): boolean {
  try {
    branchName(branch);
    return true;
  } catch {
    return false;
  }
}

function localBranchHead(repo: Repo, branch: string): string | null {
  const result = gitTry(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  return result.code === 0 && /^[0-9a-f]{40}$/.test(result.stdout) ? result.stdout : null;
}

function noteSkippedPr(): void {
  process.stderr.write("note: PR lookup skipped: a branch failed the public check or the terms list is unavailable.\n");
}

function lookupPr(repo: Repo, branch: string, skipped: () => void): ListRow["pr"] {
  if (!plainBranch(branch)) return null;
  try {
    const pr = prForBranch(repo, branch, ["OPEN", "MERGED", "CLOSED"], [], 15_000, localBranchHead(repo, branch));
    if (pr && typeof pr.data.state === "string") return { number: pr.number, state: pr.data.state };
  } catch (error) {
    if (error instanceof PrLookupPrivacyError) {
      skipped();
      return "?";
    }
    // Optional PR information is unavailable.
  }
  return null;
}

/** One row per registered worktree. gh and agent backends are optional: failed lookups leave columns null. */
export function list(repo: Repo): ListRow[] {
  const reg = readRegistry(repo);
  const agents = locatedAgents();
  const rows: ListRow[] = [];
  let noted = false;
  const skipped = () => {
    if (!noted) noteSkippedPr();
    noted = true;
  };
  for (const [branch, entry] of Object.entries(reg.worktrees)) {
    const missing = !existsSync(entry.path);
    let ahead: number | null = null;
    let behind: number | null = null;
    const counts = gitTry(repo, [
      "rev-list",
      "--left-right",
      "--count",
      `${entry.mode === "local" ? "refs/heads/main" : "refs/remotes/origin/main"}...refs/heads/${branch}`,
    ]);
    if (counts.code === 0) {
      const [b, a] = counts.stdout.split(/\s+/).map(Number);
      if (Number.isInteger(a) && Number.isInteger(b)) {
        ahead = a as number;
        behind = b as number;
      }
    }
    let dirty: boolean | null = null;
    if (!missing) {
      const st = gitTry(repo, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"], {
        cwd: entry.path,
      });
      if (st.code === 0) dirty = st.stdout.trim() !== "";
    }
    const inside = agents?.filter((a) => !a.idleShell && agentInside(a, entry.path)) ?? [];
    rows.push({
      branch,
      path: entry.path,
      issue: entry.issue,
      findings: entry.findings ?? null,
      port: entry.port,
      mode: entry.mode,
      ahead,
      behind,
      dirty,
      pr: lookupPr(repo, branch, skipped),
      agent: inside[0]?.status ?? null,
      missing,
    });
  }
  return rows;
}

export function formatList(rows: ListRow[]): string {
  if (rows.length === 0) return "No worktrees.";
  const head = ["BRANCH", "ISSUE", "PORT", "AHEAD/BEHIND", "DIRTY", "PR", "AGENT"];
  // Branch names, the PR state and the agent status come from outside: no control character (C0, DEL, C1) shows.
  const safe = (s: string) => s.replace(/\p{Cc}/gu, "?");
  const body = rows.map((r) =>
    [
      r.missing ? `${r.branch} (missing)` : r.branch,
      r.issue === undefined ? "-" : `#${r.issue}`,
      String(r.port),
      r.ahead === null || r.behind === null ? "-" : `+${r.ahead}/-${r.behind}`,
      r.dirty === null ? "-" : r.dirty ? "yes" : "no",
      r.pr === "?" ? "?" : r.pr ? `#${r.pr.number} ${r.pr.state}` : "-",
      r.agent ?? "-",
    ].map(safe),
  );
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => (row[i] as string).length)));
  const fmt = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i] as number))
      .join("  ")
      .trimEnd();
  return [fmt(head), ...body.map(fmt)].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Safety guard

/** `detail` names what failed where the name alone is not enough (the agent of "agent-unknown"). */
export type GuardResult = { ok: true } | { ok: false; failed: string; detail?: string };

const IN_PROGRESS = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
  "sequencer",
];

function portListening(port: number): boolean {
  if (!Number.isInteger(port)) return false;
  const script =
    'const s=require("node:net").connect({host:"127.0.0.1",port:Number(process.argv[1])});' +
    "s.setTimeout(500);s.on('connect',()=>process.exit(0));s.on('timeout',()=>process.exit(1));s.on('error',()=>process.exit(1));";
  return run(process.execPath, ["-e", script, String(port)], { cwd: "/", timeoutMs: 5000 }).code === 0;
}

function containedInMergedPr(repo: Repo, branch: string, path: string): boolean {
  if (!plainBranch(branch)) return false;
  const tip = localBranchHead(repo, branch);
  if (tip === null) return false;
  let data: Record<string, unknown>;
  try {
    const pr = prForBranch(repo, branch, ["MERGED"], [], 30_000, tip);
    if (!pr) return false;
    data = pr.data;
  } catch (error) {
    if (error instanceof PrLookupPrivacyError) noteSkippedPr();
    return false;
  }
  if (data.state !== "MERGED" || typeof data.number !== "number" || !Number.isInteger(data.number)) return false;
  if (data.number < 1 || data.number > 9_999_999) return false;
  let head: string;
  try {
    head = commitSha(String(data.headRefOid));
  } catch {
    return false;
  }
  if (head !== tip) return false;
  const ref = `refs/wt-pr/${data.number}`;
  const fetched = gitTry(repo, ["fetch", "--quiet", "origin", `+refs/pull/${data.number}/head:${ref}`]);
  if (fetched.code !== 0) return false;
  try {
    const fetchedHead = gitTry(repo, ["rev-parse", "--verify", ref]);
    if (fetchedHead.code !== 0 || fetchedHead.stdout !== head) return false;
    const current = gitTry(repo, ["rev-parse", "--verify", "HEAD"], { cwd: path });
    return current.code === 0 && current.stdout === head;
  } finally {
    gitTry(repo, ["update-ref", "-d", ref]);
  }
}

function containedInMain(repo: Repo, entry: WorktreeEntry): boolean {
  if (!entry.landedAs) return false;
  let landed: string;
  try {
    landed = commitSha(entry.landedAs);
  } catch {
    return false;
  }
  const mine = gitTry(repo, ["rev-parse", "--verify", "HEAD^{tree}"], { cwd: entry.path });
  const theirs = gitTry(repo, ["rev-parse", "--verify", `${landed}^{tree}`]);
  if (mine.code !== 0 || theirs.code !== 0 || mine.stdout !== theirs.stdout) return false;
  return gitTry(repo, ["merge-base", "--is-ancestor", landed, "refs/heads/main"]).code === 0;
}

function runGuard(repo: Repo, branch: string, skip: ReadonlySet<string>): GuardResult {
  const entry = readRegistry(repo).worktrees[branch];
  if (!entry) return { ok: false, failed: "not-registered" };
  return guardEntry(repo, branch, entry, skip);
}

function guardEntry(repo: Repo, branch: string, entry: WorktreeEntry, skip: ReadonlySet<string>): GuardResult {
  const path = entry.path;
  if (!existsSync(path)) return { ok: false, failed: "missing" };
  const fail = (failed: string, detail?: string): GuardResult =>
    detail === undefined ? { ok: false, failed } : { ok: false, failed, detail };

  // A gitlink makes git look into a repository the agent wrote; refuse before any status or diff runs.
  try {
    assertNoGitlinks(repo, path);
  } catch {
    return fail("gitlink");
  }

  if (!skip.has("not-clean")) {
    const st = gitTry(repo, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"], {
      cwd: path,
    });
    if (st.code !== 0 || st.stdout.trim() !== "") return fail("not-clean");
  }

  const attached = gitTry(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: path });
  if (attached.code !== 0 || attached.stdout !== branch) return fail("branch-mismatch");

  if (!skip.has("unmerged")) {
    const inMain = ["refs/remotes/origin/main", "refs/heads/main"].some(
      (ref) => gitTry(repo, ["merge-base", "--is-ancestor", "HEAD", ref], { cwd: path }).code === 0,
    );
    if (!inMain && !containedInMergedPr(repo, branch, path) && !containedInMain(repo, entry)) {
      return fail("unmerged");
    }
  }

  const gitDir = gitTry(repo, ["rev-parse", "--path-format=absolute", "--git-dir"], { cwd: path });
  if (gitDir.code !== 0) return fail("operation-in-progress");
  if (IN_PROGRESS.some((name) => existsSync(join(gitDir.stdout, name)))) return fail("operation-in-progress");

  const real = realpathSync(path);
  if (listGitWorktrees(repo).some((w) => w.path !== real && w.path.startsWith(real + sep))) {
    return fail("nested-worktree");
  }

  if (portListening(entry.port)) return fail("port-listening");

  const inventory = agentInventory();
  if (inventory.unavailable.length > 0) return fail("agents-unavailable", inventory.unavailable.join(", "));
  // First exempt the caller's own terminal in its detected backend when its live location is inside
  // the caller's linked worktree, regardless of status. For all other terminals, working/blocked
  // overrides the idle/done/idle-shell skips.
  const backend = detectedBackend();
  const own = repo.callerTop !== null && repo.callerTop !== repo.mainRoot ? repo.callerTop : null;
  for (const a of inventory.agents) {
    const ownTerminal =
      backend === a.backend &&
      (backend === "hc" ? a.address === process.env.HC_TERMINAL_ID : a.paneId === process.env.HERDR_PANE_ID);
    if (own !== null && ownTerminal && a.location !== null && isInside(own, a.location)) continue;
    if (a.status !== "working" && a.status !== "blocked") {
      if (a.status === "idle" || a.status === "done" || a.idleShell) continue;
    }
    // An agent that works somewhere unknown may work in this worktree: fail closed.
    if (a.location === null && a.launchCwd === null)
      return fail("agent-unknown", a.name ?? a.address ?? a.paneId ?? "unnamed");
    if (agentInside(a, real)) return fail("agent-active");
  }
  return { ok: true };
}

/**
 * Checks, in order, naming the first that fails: registered, directory present, clean (untracked files
 * included), attached to the registered branch, every commit in origin/main, in local main, in the merged PR head
 * or landed on main, no operation in progress, no nested worktree, no listener on the port, and no other
 * agent active inside it, with all required backends answering.
 */
export function safetyGuard(repo: Repo, branch: string): GuardResult {
  return runGuard(repo, branch, new Set());
}

// ---------------------------------------------------------------------------------------------
// Cleanup

/** True when the caller stands in a linked worktree rather than the main checkout (or outside any). */
function fromLinkedWorktree(repo: Repo): boolean {
  return repo.callerTop !== null && repo.callerTop !== repo.mainRoot;
}

function isSameDir(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

function resolveTarget(repo: Repo, target: string): string {
  const reg = readRegistry(repo);
  if (Object.hasOwn(reg.worktrees, target)) return target;
  const abs = resolve(process.cwd(), target);
  let real = abs;
  try {
    real = realpathSync(abs);
  } catch {
    // keep the absolute path
  }
  for (const [branch, entry] of Object.entries(reg.worktrees)) {
    if (entry.path === abs || entry.path === real) return branch;
  }
  throw new WtError(2, "No worktree managed by bin/wt matches that target.");
}

function removeReviewRoot(repo: Repo, branch: string): boolean {
  if (!plainBranch(branch)) return false;
  const wt = join(repo.mainRoot, ".wt");
  const reviews = join(wt, "reviews");
  const folder = reviewRoot(repo, branch);
  try {
    if (!lstatSync(wt, { throwIfNoEntry: false })?.isDirectory()) return false;
    if (!lstatSync(reviews, { throwIfNoEntry: false })?.isDirectory()) return false;
    if (!lstatSync(folder, { throwIfNoEntry: false })) return false;
    rmSync(folder, { recursive: true, force: true });
    return true;
  } catch {
    process.stderr.write(`note: the review folder ${folder} could not be removed.\n`);
    return false;
  }
}

/**
 * Archives the review record after the safety guard and any discard confirmation. An archive failure
 * stops cleanup before removal. Otherwise removes the worktree, frees its port and registry entry,
 * deletes the local branch (best effort) and removes the worktree's review folders.
 * `discard` needs a terminal and the typed branch name, skips only the clean and containment checks,
 * and never the agent and listener checks. `closeWorkspace` closes the herdr workspace linked to the
 * removed worktree, as the very last step.
 */
export function cleanup(repo: Repo, o: { target: string; closeWorkspace: boolean; discard: boolean }): void {
  const branch = resolveTarget(repo, o.target);
  const entry = readRegistry(repo).worktrees[branch] as WorktreeEntry;
  if (fromLinkedWorktree(repo) && !isSameDir(entry.path, repo.callerTop as string)) {
    throw new WtError(
      2,
      "From a worktree, bin/wt cleans up only its own worktree; run it from the main checkout for others.",
    );
  }

  if (!existsSync(entry.path)) {
    gitTry(repo, ["worktree", "prune"]);
    withRegistry(repo, (r) => {
      delete r.worktrees[branch];
    });
    say(
      `The directory was already gone. Removed the registry entry and freed port ${entry.port}. The branch was kept.`,
    );
    return;
  }

  if (o.discard && !terminal.isTTY()) {
    throw new WtError(2, "--discard needs a terminal. Nothing was removed.");
  }
  const skip = new Set(o.discard ? ["not-clean", "unmerged"] : []);
  const guard = runGuard(repo, branch, skip);
  if (!guard.ok) {
    const who = guard.detail === undefined ? "" : ` (${guard.detail.replace(/[^\x20-\x7e]/g, "?").slice(0, 64)})`;
    throw new WtError(1, `Cleanup refused: the check "${guard.failed}"${who} failed. Nothing was removed.`);
  }
  if (o.discard && terminal.readLine(`Type the branch name to discard ${branch}: `) !== branch) {
    throw new WtError(1, "Not confirmed. Nothing was removed.");
  }

  const archived = archiveReview(repo, entry.path, branch);
  git(repo, ["worktree", "remove", ...(o.discard ? ["--force"] : []), "--", entry.path]);
  try {
    withRegistry(repo, (r) => {
      delete r.worktrees[branch];
    });
  } catch {
    throw new WtError(1, `The worktree was removed; run ${join(repo.mainRoot, "bin", "wt")} gc --prune.`);
  }
  const deleted = plainBranch(branch) && gitTry(repo, ["branch", "-D", "--", branch]).code === 0;
  say(`Removed ${entry.path}; port ${entry.port} is free.`);
  say(deleted ? `Deleted local branch ${branch}.` : `The local branch ${branch} was not deleted.`);
  if (archived) say(`Archived the review record in ${archived}.`);
  if (removeReviewRoot(repo, branch)) say(`Removed the review folders ${reviewRoot(repo, branch)}.`);
  // Last: closing the workspace can end the caller's own session.
  // A discarded worktree was not merged, so the workspace closes without the "merged" notification.
  if (o.closeWorkspace) closeWorkspace(repo, entry.path, branch, { notifyMerged: !o.discard, removedEntry: entry });
}

// ---------------------------------------------------------------------------------------------
// gc

export interface GcItem {
  kind: "missing-directory" | "orphan-directory" | "merged-branch" | "orphaned-claim";
  name: string;
  /**
   * found: reported only. removed/released/kept: after --prune. locked: a locked worktree, never touched.
   * unregistered: a directory without a registry entry, never removed by gc.
   */
  state: "found" | "removed" | "released" | "kept" | "locked" | "unregistered";
  why?: string;
}

export interface GcReport {
  items: GcItem[];
  note?: string;
}

let beforeBranchDelete: ((branch: string) => void) | null = null;

/** Test seam: runs between gc's scan and its locked re-check of a merged branch, to simulate a concurrent setup. */
export function setBeforeBranchDeleteHookForTests(hook: ((branch: string) => void) | null): void {
  beforeBranchDelete = hook;
}

/**
 * Reports registry entries without a directory, directories under .claude/worktrees without an entry
 * (Claude Code's own `worktree-*` branches excluded), local branches merged into origin/main and orphaned
 * finding claims. Pruning retains locked and unregistered worktrees and rechecks each claim before release.
 */
export function gc(repo: Repo, prune: boolean, releaseClaim = releaseOrphanedClaim): GcReport {
  const items: GcItem[] = [];
  const reg = readRegistry(repo);
  const gitWts = listGitWorktrees(repo);
  const lockedPaths = new Set(gitWts.filter((w) => w.locked).map((w) => w.path));
  const wtByPath = new Map(gitWts.map((w) => [w.path, w]));
  const registeredPaths = new Set(Object.values(reg.worktrees).map((e) => e.path));

  // 1. Registry entries whose directory is gone.
  for (const [branch, entry] of Object.entries(reg.worktrees)) {
    if (existsSync(entry.path)) continue;
    const item: GcItem = { kind: "missing-directory", name: branch, state: "found" };
    items.push(item);
    if (lockedPaths.has(entry.path)) {
      item.state = "locked";
    } else if (prune) {
      gitTry(repo, ["worktree", "prune"]);
      withRegistry(repo, (r) => {
        if (r.worktrees[branch]?.path === entry.path && !existsSync(entry.path)) delete r.worktrees[branch];
      });
      item.state = "removed";
      item.why = "registry entry removed, branch kept";
    }
  }

  // 2. Directories under .claude/worktrees that no registry entry owns.
  let dirents: Dirent[] = [];
  try {
    dirents = readdirSync(repo.worktreesDir, { withFileTypes: true });
  } catch {
    // no worktrees directory
  }
  for (const d of dirents) {
    if (!d.isDirectory()) continue;
    const path = join(repo.worktreesDir, d.name);
    if (registeredPaths.has(path)) continue;
    const wt = wtByPath.get(path);
    if (wt?.branch?.startsWith("worktree-")) continue;
    const item: GcItem = { kind: "orphan-directory", name: d.name, state: "found" };
    items.push(item);
    if (lockedPaths.has(path)) {
      item.state = "locked";
      continue;
    }
    // A directory without a registry entry may belong to a setup or spawn that is running right now, so
    // gc never removes it, with or without --prune. The owner removes it by hand.
    item.state = "unregistered";
    item.why = wt ? "not registered; remove it by hand" : "not registered and not a worktree; remove it by hand";
  }

  // 3. Local branches merged into origin/main, unless something still uses them.
  const merged = gitTry(repo, ["branch", "--merged", "refs/remotes/origin/main", "--format=%(refname:short)"]);
  if (merged.code === 0) {
    const inUse = new Set<string>(["main"]);
    for (const w of gitWts) if (w.branch) inUse.add(w.branch);
    for (const b of Object.keys(reg.worktrees)) inUse.add(b);
    if (repo.callerBranch) inUse.add(repo.callerBranch);
    for (const b of merged.stdout.split("\n")) {
      if (b === "" || inUse.has(b) || b.startsWith("worktree-")) continue;
      const item: GcItem = { kind: "merged-branch", name: b, state: "found" };
      items.push(item);
      if (!plainBranch(b)) {
        // Not a name bin/wt creates: report it, never hand it to git.
        item.state = "kept";
        item.why = "invalid-name";
        continue;
      }
      if (!prune) continue;
      beforeBranchDelete?.(b);
      // The lists above are a moment old. Under the registry lock, look again before deleting: a setup or
      // spawn that started since may have registered or checked out this branch.
      const outcome = withRegistry(repo, (r) => {
        if (Object.hasOwn(r.worktrees, b)) return "in-use";
        if (b === repo.callerBranch || listGitWorktrees(repo).some((w) => w.branch === b)) return "in-use";
        const stillMerged = gitTry(repo, [
          "merge-base",
          "--is-ancestor",
          `refs/heads/${b}`,
          "refs/remotes/origin/main",
        ]);
        if (stillMerged.code !== 0) return "in-use";
        return gitTry(repo, ["branch", "-D", "--", b]).code === 0 ? "removed" : "delete-failed";
      });
      if (outcome === "removed") {
        item.state = "removed";
      } else {
        item.state = "kept";
        item.why = outcome;
      }
    }
  }
  // 4. Findings whose claiming worktree has gone. Re-check ownership, the directory and its worktree lock.
  const warnings: string[] = [];
  let claimed: ReturnType<typeof listFindings>;
  try {
    claimed = listFindings(repo, { state: "claimed" }, (message) => warnings.push(message));
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not read findings.";
    return { items, note: `Finding claims were not checked: ${message}` };
  }
  for (const finding of claimed) {
    if (!finding.orphaned || !finding.claim) continue;
    const item: GcItem = { kind: "orphaned-claim", name: finding.id, state: "found" };
    items.push(item);
    if (lockedPaths.has(resolve(finding.claim.worktree))) {
      item.state = "locked";
      continue;
    }
    if (!prune) continue;
    let locked = false;
    const released = releaseClaim(repo, finding.id, finding.claim, (path) => {
      const worktree = resolve(path);
      locked = listGitWorktrees(repo).some((w) => w.locked && w.path === worktree);
      return locked;
    });
    if (released) item.state = "released";
    else if (locked) item.state = "locked";
    else {
      item.state = "kept";
      item.why = "claim changed";
    }
  }
  if (warnings.length) return { items, note: `Some finding records were skipped: ${warnings.join(" ")}` };
  return { items };
}

export function formatGc(report: GcReport, prune: boolean): string {
  const show = (s: string) => s.replace(/[^\x20-\x7e]/g, "?");
  const lines = report.items.map(
    (i) => `${i.state.padEnd(8)} ${i.kind} ${show(i.name)}${i.why ? ` (${show(i.why)})` : ""}`,
  );
  if (!lines.length && !report.note) lines.push("Nothing to clean up.");
  if (!prune && report.items.some((i) => i.state === "found"))
    lines.push("Run bin/wt gc --prune to remove or release them.");
  if (report.items.some((i) => i.state === "unregistered")) {
    lines.push(
      "Directories without a registry entry are never removed by gc. Remove one by hand once you are sure no setup or spawn uses it.",
    );
  }
  if (report.note) lines.push(show(report.note));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Commands

interface InteractiveModule {
  setupWizard?: (repo: Repo) => { branch: string; from?: string } | null;
  cleanupPicker?: (repo: Repo) => string | null;
}

/** The interactive module, loaded only on a terminal. Without one (or without fzf) the handlers fall back to usage errors. */
async function loadInteractive(): Promise<InteractiveModule | null> {
  if (!terminal.isTTY()) return null;
  const file = join(import.meta.dirname, "interactive.ts");
  if (!existsSync(file)) return null;
  return (await import(pathToFileURL(file).href)) as InteractiveModule;
}

const setupCommand: Command = async ({ repo, args }) => {
  const { flags, positionals } = parseFlags(args, { from: "string", issue: "string" }, 1);
  let branch = positionals[0];
  let from = flags.from as string | undefined;
  if (branch === undefined) {
    const picked = (await loadInteractive())?.setupWizard?.(repo) ?? null;
    if (!picked) throw new WtError(2, "Usage: bin/wt setup <branch> [--from <ref>] [--issue <n>]");
    branch = picked.branch;
    from = picked.from ?? from;
  }
  const issue = typeof flags.issue === "string" ? issueNumber(flags.issue) : undefined;
  requireIssueBranch(branchName(branch), issue);
  const busy = await busyPorts();
  const r = setup(repo, { branch, from, issue, busy });
  say(`worktree: ${r.path}`);
  say(`branch: ${r.branch}`);
  say(`port: ${r.port}`);
  say(`RECENSE_HOME: ${r.recenseHome}`);
  say(`next: cd ${r.path} && pnpm install --frozen-lockfile`);
  return 0;
};

const listCommand: Command = ({ repo, args }) => {
  const { flags } = parseFlags(args, { json: "boolean" });
  const rows = list(repo);
  say(flags.json ? JSON.stringify(rows, null, 2) : formatList(rows));
  return 0;
};

const cleanupCommand: Command = async ({ repo, args }) => {
  const { flags, positionals } = parseFlags(args, { discard: "boolean", "close-workspace": "boolean" }, 1);
  let target = positionals[0];
  if (target === undefined) {
    target = (await loadInteractive())?.cleanupPicker?.(repo) ?? undefined;
    if (target === undefined)
      throw new WtError(2, "Usage: bin/wt cleanup [--discard] [--close-workspace] <branch|path>");
  }
  cleanup(repo, { target, closeWorkspace: flags["close-workspace"] === true, discard: flags.discard === true });
  return 0;
};

const gcCommand: Command = ({ repo, args }) => {
  const { flags } = parseFlags(args, { prune: "boolean" });
  const prune = flags.prune === true;
  say(formatGc(gc(repo, prune), prune));
  return 0;
};

export const commands: CommandTable = {
  gc: gcCommand,
  setup: setupCommand,
  list: listCommand,
  status: listCommand,
  cleanup: cleanupCommand,
};
