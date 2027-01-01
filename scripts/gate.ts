// Run the local static checks before dispatching a gate's tests and build.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants as fsConstants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, devNull } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { assertNoHistoryOverrides, requireGlobalIdentity, resolveRepo } from "../bin/lib/wt/repo.ts";
import { mainMergeBase } from "./check-bundle.ts";
import { checkPublic } from "./check-public.ts";
import { changedPaths, git, harnessFiles, selectHarness, type HarnessSelection } from "./harness.ts";

const usage = "Usage: pnpm gate [--quick] [--force]\n       node scripts/gate.ts --heavy";
type Mode = "full" | "quick";
type Options = { mode: Mode | "heavy"; force: boolean; help: boolean; quick?: true };
type Command = { step: string; argv: [string, ...string[]]; env?: Record<string, string> };
const boxCheck: Command = { step: "bin/box", argv: ["bin/box", "--check"] };

function withBoxHead(command: Command, head?: string, main?: string): Command {
  if (head === undefined || command.argv[0] !== "bin/box" || command.argv[1] !== "env") return command;
  // Without a packed base the box has nothing to compare with, so it runs every Vitest file.
  const rest = command.argv.slice(2).filter((arg) => main !== undefined || !arg.startsWith("RECENSE_GATE_CHANGED="));
  const ids = [`RECENSE_GATE_HEAD=${head}`, ...(main === undefined ? [] : [`RECENSE_GATE_MAIN=${main}`])];
  return { ...command, argv: ["bin/box", "env", ...ids, ...rest] };
}

export function parseArgs(argv: string[]): Options {
  // --heavy is what the gate dispatches: alone for a full gate, with --quick for a quick one.
  const heavy = argv.includes("--heavy");
  if (argv.some((arg) => !["--quick", "--force", "--heavy", "--help"].includes(arg)) ||
      (heavy && argv.some((arg) => arg !== "--heavy" && arg !== "--quick"))) throw new Error(usage);
  return { mode: heavy ? "heavy" : argv.includes("--quick") ? "quick" : "full",
    force: argv.includes("--force"), help: argv.includes("--help"),
    ...(heavy && argv.includes("--quick") ? { quick: true as const } : {}) };
}

export function commandPlan(mode: Options["mode"], options: {
  checkout?: Checkout; base?: string; harness?: HarnessSelection; workers?: string; boxHead?: string; quick?: boolean;
}): Command[] {
  const verify = (step: string): Command => ({ step, argv: ["pnpm", step] });
  if (mode === "heavy") {
    const install: Command = { step: "install", argv: ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"] };
    const vitest: Command["argv"] = ["pnpm", "exec", "vitest", "run"];
    if (options.base) vitest.push(`--changed=${options.base}`);
    const stages = options.quick
      ? [{ step: "vitest", argv: vitest }, verify("verify:harness")]
      : ["verify:test", "verify:build", "verify:harness"].map(verify);
    if (options.checkout !== "plain" && options.checkout !== "snapshot") return stages;
    // Only a box runs a copy: use every core unless the caller chose. box shares a box only at its limit.
    const env = options.workers === undefined ? { RECENSE_TEST_WORKERS: "100%" } : undefined;
    return [install, ...stages.map((stage) => ({ ...stage, env }))];
  }
  const harness = options.harness ?? "all";
  const env = [`RECENSE_HARNESS=${harness === "all" ? harness : harness.join(",")}`];
  if (options.workers !== undefined) env.push(`RECENSE_TEST_WORKERS=${options.workers}`);
  const quick = mode === "quick";
  if (quick && options.base) env.push(`RECENSE_GATE_CHANGED=${options.base}`);
  const dispatch: Command = { step: "bin/box",
    argv: ["bin/box", "env", ...env, "node", "scripts/gate.ts", "--heavy", ...(quick ? ["--quick"] : [])] };
  return [verify("verify:static"), ...(quick ? [verify("check:budget")] : []), boxCheck,
    withBoxHead(dispatch, options.boxHead)];
}

interface Snapshot { head: string; tree: string; clean: boolean }
interface Receipt {
  version: 1;
  mode: Mode;
  head: string;
  tree: string;
  base: string | null;
  harness: HarnessSelection;
  startedAt: string;
  endedAt: string;
}

function currentHead(): string | undefined {
  try {
    return git("rev-parse", "HEAD").trim();
  } catch {
    return undefined;
  }
}

function preflightGit(cwd: string, ...args: string[]): Buffer {
  return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", ...args], {
    cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, stdio: ["ignore", "pipe", "pipe"],
  });
}

function uncleanTreeReason(cwd: string): string | undefined {
  // Only the ASCII tag matters here. Keep the rest of each NUL-terminated record opaque.
  const tagged = preflightGit(cwd, "ls-files", "-v", "-z").toString("latin1");
  if (tagged.split("\0").some((row) => row !== "" && !row.startsWith("H "))) {
    return "a tracked file has an index flag (assume-unchanged or skip-worktree)";
  }
  if (preflightGit(cwd, "status", "--porcelain", "--untracked-files=all").length) return "the tree has uncommitted changes";
}

function snapshot(head = currentHead()): Snapshot | undefined {
  if (!head) return undefined;
  try {
    const tree = git("rev-parse", `${head}^{tree}`).trim();
    const clean = uncleanTreeReason(process.cwd()) === undefined;
    return { head, tree, clean };
  } catch {
    return undefined;
  }
}

const receiptPath = ".wt/gate.json";
export const validSha = (sha: unknown): sha is string => typeof sha === "string" && /^(?:[\da-f]{40}|[\da-f]{64})$/i.test(sha);
const isoDate = (s: unknown): s is string => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;

export function covers(
  receipt: unknown, state: Snapshot | undefined, mode: Mode, force: boolean, required: HarnessSelection, base: string | null,
): receipt is Receipt {
  if ((base !== null && !validSha(base)) || force || !state?.clean || typeof receipt !== "object" || receipt === null) return false;
  const r = receipt as Partial<Receipt>;
  if (r.version !== 1 || (r.mode !== mode && r.mode !== "full") || !validSha(r.head) || !validSha(r.tree) ||
      r.head !== state.head || r.tree !== state.tree || r.base !== base || !isoDate(r.startedAt) || !isoDate(r.endedAt) || r.startedAt > r.endedAt) return false;
  if (r.harness === "all") return true;
  const files = r.harness;
  return required !== "all" && Array.isArray(files) && files.length > 0 &&
    files.every((p) => harnessFiles.includes(p)) && required.every((p) => files.includes(p));
}

export function canRecord(before?: Snapshot, after?: Snapshot): boolean {
  return !!before?.clean && !!after?.clean && before.head === after.head && before.tree === after.tree;
}

function readReceipt(): unknown {
  try {
    return JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    return undefined;
  }
}

function writeReceipt(receipt: Receipt) {
  mkdirSync(".wt", { recursive: true });
  const temp = `${receiptPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
    renameSync(temp, receiptPath);
  } finally {
    rmSync(temp, { force: true });
  }
}

type Checkout = "worktree" | "snapshot" | "plain";
type Entry = "missing" | "file" | "directory" | "other";
const snapshotMarker = "recense-gate-snapshot";

export function classifyCheckout(probes: {
  localGitDir: string; gitDir?: string; dotGit: Entry; marker: Entry;
}): Checkout {
  const { localGitDir, gitDir, dotGit, marker } = probes;
  if (marker !== "missing") {
    if (marker === "file" && dotGit === "directory" && (!gitDir || gitDir === localGitDir)) return "snapshot";
    throw new Error("the gate snapshot must have a regular marker in this directory's own .git directory");
  }
  if (gitDir && (dotGit === "file" || dotGit === "missing" || (dotGit === "directory" && gitDir === localGitDir))) {
    return "worktree";
  }
  if (!gitDir && dotGit === "missing") return "plain";
  throw new Error("cannot prepare a gate snapshot: the existing .git entry is unmarked and is not a valid work tree");
}

function entry(path: string): Entry {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return "missing";
  if (stat.isFile()) return "file";
  if (stat.isDirectory()) return "directory";
  return "other";
}

// What main holds is public: origin's, or the local branch without it.
function publicMain(cwd: string): string {
  const origin = "refs/remotes/origin/main";
  return spawnSync("git", ["show-ref", "--exists", origin], { cwd, stdio: "ignore" }).status === 2 ? "refs/heads/main" : origin;
}

// Only a base that HEAD builds on and main already holds may send its tree to a box.
function publishedBase(cwd: string, head: string, base: string): boolean {
  const run = (...args: string[]) => spawnSync("git", ["--no-replace-objects", ...args], {
    cwd, env: { ...process.env, GIT_GRAFT_FILE: "/dev/null/recense-no-grafts" }, stdio: "ignore",
  }).status;
  const main = publicMain(cwd);
  return run("merge-base", "--is-ancestor", base, head) === 0 && run("merge-base", "--is-ancestor", base, main) === 0;
}

// verify:static and CI leave identities to the push, and these commits leave the machine before it.
// So they pass the push's checks: no history overrides, the owner's identity and the private terms list.
function checkSentCommits(cwd: string, head: string): void {
  const repo = resolveRepo(cwd);
  assertNoHistoryOverrides(repo, "Nothing was sent to a box.");
  requireGlobalIdentity(repo, cwd);
  const ref = publicMain(cwd);
  const known = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd, stdio: "ignore" }).status === 0;
  const { hits } = checkPublic({ cwd, root: repo.mainRoot, requireTerms: true,
    commits: known ? `${ref}..${head}` : `${head}^!`, identities: true });
  if (!hits.length) return;
  // The hits come first, so that the gate's one line with the reason and the step ends the output.
  console.error(hits.join("\n"));
  throw new Error("check:public refuses commits that would go to a box");
}

/** Writes .gate/head.pack and returns the base it packed with HEAD, if any. */
export function writeHeadPack(cwd: string, head: string, base?: string): string | undefined {
  if (!validSha(head) || (base !== undefined && !validSha(base))) throw new Error("packing HEAD requires a full Git commit id");
  const main = base !== undefined && publishedBase(cwd, head, base) ? base : undefined;
  const dir = join(cwd, ".gate");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (entry(dir) !== "directory") throw new Error(".gate must be a directory in the checkout");

  const list = (...args: string[]) => execFileSync("git", ["--no-replace-objects", "rev-list", ...args], {
    cwd, env: { ...process.env, GIT_GRAFT_FILE: "/dev/null/recense-no-grafts" }, encoding: "utf8",
    maxBuffer: Infinity, stdio: ["ignore", "pipe", "inherit"],
  });
  // Enumerating the pinned tree includes every tree and blob without walking the commit's parents.
  const trees = [head, ...(main === undefined ? [] : [main])].map((commit) => `${commit}^{tree}`);
  const objects = list("--objects", "--no-object-names", ...trees);
  // A merge base needs the commits from it to HEAD. Their parents go along as the shallow boundary.
  const commits = new Set([head]);
  if (main !== undefined) {
    commits.add(main);
    for (const line of list("--parents", `${main}..${head}`).split("\n")) {
      for (const id of line.split(" ")) if (id) commits.add(id);
    }
  }
  const temp = join(dir, `head-${randomUUID()}.tmp`);
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      execFileSync("git", ["--no-replace-objects", "pack-objects", "--stdout"], {
        cwd, input: `${[...commits].join("\n")}\n${objects}`, stdio: ["pipe", fd, "inherit"],
      });
    } finally {
      closeSync(fd);
    }
    renameSync(temp, join(dir, "head.pack"));
  } finally {
    rmSync(temp, { force: true });
  }
  return main;
}

function workTreeGitDir(): string | undefined {
  const result = spawnSync("git", ["rev-parse", "--is-inside-work-tree", "--absolute-git-dir"], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status === 0 && result.stdout.startsWith("true\n")) return result.stdout.slice(5, -1);
  if (result.status === 128 && result.stderr.startsWith("fatal: not a git repository")) return undefined;
  throw new Error(`cannot prepare a gate snapshot: ${result.stderr.trim() || "Git did not identify a work tree"}`);
}

function snapshotEnvironment(gitDir: string) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1",
    GIT_DIR: gitDir, GIT_WORK_TREE: process.cwd(), GIT_NO_REPLACE_OBJECTS: "1",
  };
}

function snapshotGit(gitDir: string, ...args: string[]): string {
  return execFileSync("git", args, { env: snapshotEnvironment(gitDir), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

const mainRef = "refs/remotes/origin/main";
const snapshotRecord = /^head ([\da-f]{40}|[\da-f]{64}) commits ([1-9]\d*)$/m;

function commitsIn(dir: string): string[] {
  const rows = snapshotGit(dir, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)");
  return rows.split("\n").filter((row) => row.startsWith("commit ")).map((row) => row.slice(7));
}

// A shallow boundary is every packed commit with a parent the pack leaves out.
function shallowBoundary(dir: string, commits: string[]): string[] {
  const present = new Set(commits);
  return commits.filter((id) => {
    const headers = snapshotGit(dir, "cat-file", "commit", id).split("\n\n", 1)[0]!;
    return headers.split("\n").some((line) => line.startsWith("parent ") && !present.has(line.slice(7)));
  });
}

function verifyOldSnapshot(dir: string) {
  const marker = join(dir, snapshotMarker);
  const head = join(dir, "HEAD");
  if (entry(marker) === "file" && entry(head) === "file") {
    const id = readFileSync(head, "utf8").trimEnd();
    const record = snapshotRecord.exec(readFileSync(marker, "utf8"));
    // A snapshot without a record holds one commit, which is also its shallow boundary, and no ref.
    const shallow = join(dir, "shallow");
    const single = !record && entry(shallow) === "file" && readFileSync(shallow, "utf8") === `${id}\n`;
    const refs = snapshotGit(dir, "for-each-ref", "--format=%(refname)");
    if (validSha(id) && readFileSync(head, "utf8") === `${id}\n` && (record ? record[1] === id : single) &&
        snapshotGit(dir, "rev-parse", "--verify", "HEAD^{commit}").trim() === id &&
        (refs === "" || (record !== null && refs === `${mainRef}\n`))) {
      // A detached commit can survive a reset only in the reflog or object store.
      if (commitsIn(dir).length === Number(record?.[2] ?? 1)) return;
    }
  }
  throw new Error("refusing to replace .git: expected an unchanged gate snapshot with a detached HEAD");
}

function prepareCheckout(): Checkout {
  const localGitDir = join(process.cwd(), ".git");
  const dotGit = entry(localGitDir);
  const gitDir = workTreeGitDir();
  const markerDir = gitDir ?? (dotGit === "directory" ? localGitDir : undefined);
  const marker = markerDir ? entry(join(markerDir, snapshotMarker)) : "missing";
  const checkout = classifyCheckout({ localGitDir, gitDir, dotGit, marker });
  if (checkout === "worktree") return checkout;

  const head = process.env.RECENSE_GATE_HEAD?.toLowerCase();
  if (!validSha(head)) throw new Error("a box copy needs pnpm gate, which sends HEAD as a full commit id");
  const main = process.env.RECENSE_GATE_MAIN?.toLowerCase();
  if (main !== undefined && !validSha(main)) throw new Error("RECENSE_GATE_MAIN must be a full commit id");
  const pack = join(".gate", "head.pack");
  if (entry(".gate") !== "directory" || entry(pack) !== "file") throw new Error(".gate/head.pack must be a regular file");
  const fd = openSync(pack, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(".gate/head.pack must be a regular file");
    // Prepare off to the side. A failed import leaves the previous checkout usable for a retry.
    const staged = mkdtempSync(join(process.cwd(), ".gate", "snapshot-"));
    try {
      snapshotGit(staged, "init", "-q", `--object-format=${head.length === 64 ? "sha256" : "sha1"}`);
      execFileSync("git", ["index-pack", "--stdin"], { env: snapshotEnvironment(staged), stdio: [fd, "ignore", "inherit"] });
      const commits = commitsIn(staged);
      const boundary = shallowBoundary(staged, commits);
      if (boundary.length) writeFileSync(join(staged, "shallow"), boundary.map((id) => `${id}\n`).join(""));
      snapshotGit(staged, "update-ref", "--no-deref", "HEAD", head);
      if (snapshotGit(staged, "cat-file", "-t", head).trim() !== "commit") throw new Error("the packed HEAD must be a commit");
      // The box has no history of its own: its origin/main is the merge base the sender computed.
      if (main !== undefined) snapshotGit(staged, "update-ref", mainRef, main);
      snapshotGit(staged, "read-tree", "HEAD");
      snapshotGit(staged, "update-index", "-q", "--refresh");
      writeFileSync(join(staged, snapshotMarker),
        "The gate made this shallow snapshot for the checks. Its index comes from HEAD and the gate made no commit.\n" +
        `head ${head} commits ${commits.length}\n`);
      if (checkout === "snapshot") {
        verifyOldSnapshot(localGitDir);
        rmSync(localGitDir, { recursive: true });
      }
      renameSync(staged, localGitDir);
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }
  } finally {
    closeSync(fd);
  }
  return checkout;
}

export function boxExcludes(recipe: string): Set<string> {
  const allowed = ["BOX_APT", "BOX_BOOTSTRAP", "BOX_UPLOAD", "BOX_SYNC_EXCLUDE", "BOX_GIT_REFS"];
  const assignments = new Map<string, string>();
  for (const [index, line] of recipe.split("\n").entries()) {
    if (/^[ \t]*$/.test(line) || /^[ \t]*#/.test(line)) continue;
    const location = `.box.conf line ${index + 1}`;
    const match = /^([a-zA-Z_][a-zA-Z0-9_]*)="([^"$`\\\p{Cc}]*)"$/u.exec(line);
    if (!match) throw new Error(`${location} is not a comment or a NAME="literal" line`);
    const name = match[1]!, value = match[2]!;
    if (!allowed.includes(name)) throw new Error(`${location} uses ${name}. Allowed names are ${allowed.join(", ")}`);
    if (assignments.has(name)) throw new Error(`${location} repeats ${name}`);
    if (name === "BOX_UPLOAD" && value !== "") throw new Error(`${location} must set BOX_UPLOAD=""`);
    // box would send a bundle of these refs' history, which no check covers.
    if (name === "BOX_GIT_REFS" && value !== "") throw new Error(`${location} must set BOX_GIT_REFS=""`);
    assignments.set(name, value);
  }
  if (!assignments.has("BOX_UPLOAD")) throw new Error('missing BOX_UPLOAD=""');
  // The empty value overrides a device config that names refs.
  if (!assignments.has("BOX_GIT_REFS")) throw new Error('missing BOX_GIT_REFS=""');
  const excludes = assignments.get("BOX_SYNC_EXCLUDE");
  if (excludes === undefined) throw new Error("missing BOX_SYNC_EXCLUDE");
  const words = excludes.split(" ").filter(Boolean);
  const valid = (word: string) => {
    if (!word.startsWith("/")) return /^[\w.-]+$/.test(word) && word !== "." && word !== "..";
    const parts = word.slice(1).replace(/\/$/, "").split("/");
    // U+FFFD can stand for an undecodable Git filename byte, which rsync still matches literally.
    return parts.every((part) => part !== "" && part !== "." && part !== ".." && !/[\s\p{Cc}\uFFFD\\$`*?[\]]/u.test(part));
  };
  if (!words.length || !words.every(valid)) {
    throw new Error("BOX_SYNC_EXCLUDE must contain plain names or literal root-anchored paths");
  }
  return new Set(words);
}

function boxExcludesPath(excludes: Set<string>, path: string): boolean {
  if (path.split("/").some((part) => excludes.has(part))) return true;
  const rooted = `/${path}`;
  for (const word of excludes) {
    if (word.startsWith("/") && (rooted === word || rooted.startsWith(word.endsWith("/") ? word : `${word}/`))) return true;
  }
  return false;
}

export function boxSkipReason(cwd = process.cwd()): string | undefined {
  try {
    const dirty = uncleanTreeReason(cwd);
    if (dirty) return dirty;
    const common = preflightGit(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").toString("utf8").replace(/\n$/, "");
    if (!isAbsolute(common)) return "cannot locate the main checkout";
    for (const root of [cwd, dirname(common)]) {
      if (entry(join(root, ".env")) !== "missing" || entry(join(root, ".env.local")) !== "missing") {
        return "the box dispatcher uploads the main checkout's .env files";
      }
    }
    if (entry(join(cwd, ".box.conf")) !== "file") return "cannot read the box sync excludes";
    const excludes = boxExcludes(readFileSync(join(cwd, ".box.conf"), "utf8"));
    const ignored = preflightGit(cwd, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z");
    let names: string;
    try {
      // Even a leading BOM is part of the first filename.
      names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(ignored);
    } catch {
      return "an ignored path name is not valid UTF-8";
    }
    const paths = names.split("\0").filter(Boolean).sort();
    for (const [index, path] of paths.entries()) {
      // --directory also lists untracked parent directories before their ignored descendants.
      if (path.endsWith("/") && paths[index + 1]?.startsWith(path)) continue;
      // Claude Code's write logs appear in any folder, plugin/ too. They are not sent, so the checks that list
      // every untracked plugin file see them here and not on the box.
      if (path.split("/").includes(".cc-writes") && boxExcludesPath(excludes, path)) continue;
      if (path.startsWith("plugin/")) return `${path} is ignored under plugin/ and the build checks untracked plugin files`;
      if (boxExcludesPath(excludes, path)) continue;
      if (path === ".gate/") {
        for (const item of readdirSync(join(cwd, path), { withFileTypes: true })) {
          const child = path + item.name + (item.isDirectory() ? "/" : "");
          if (item.name !== "head.pack" && !boxExcludesPath(excludes, child)) return `${child} is ignored here but would be copied`;
        }
        continue;
      }
      return `${path} is ignored here but would be copied`;
    }
  } catch (error) {
    return `cannot verify box sync excludes (${(error as Error).message.split("\n")[0]})`;
  }
}

type Route = { remote: true } | { remote: false; why: string } | { refused: string; code: number };

// Tests run on a box wherever this device has one set up. They run here only without a recense box
// config or an AWS profile, and RECENSE_GATE_LOCAL=1 is the owner's switch.
function boxRoute(): Route {
  if (process.env.RECENSE_GATE_LOCAL === "1") return { remote: false, why: "RECENSE_GATE_LOCAL=1" };
  const refused = (reason: string, code = 69) => ({ refused: reason, code });
  const check = run(boxCheck);
  if (check === 1) {
    const config = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? "", ".config"), "box", "recense.conf");
    if (entry(config) === "missing") return { remote: false, why: "this device has no recense box config" };
    return refused(process.env.RECENSE_BOX === "0" ? "RECENSE_BOX=0 turns the box off" : "box is not on PATH");
  }
  if (check !== 0) return refused("bin/box --check failed", check);
  const status = spawnSync("bin/box", ["status"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).stdout ?? "";
  const [, route, why] = /^routing:\s+(\w+)(?: \((.*)\))?/m.exec(status) ?? [];
  if (route === "REMOTE") return { remote: true };
  // box reports whether it is enabled before it looks for the profile, so read the profile line too.
  // BLOCKED is the device forbidding local runs.
  const profile = /^profile:\s+(\S+) \(missing\)$/m.exec(status)?.[1];
  if (route === "LOCAL" && profile !== undefined) {
    // box also calls the profile missing when aws cannot run or cannot read it, so ask aws itself.
    const aws = spawnSync("aws", ["configure", "list-profiles"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (aws.error) return refused("the aws command is not on PATH");
    if (aws.status !== 0) return refused("the aws command fails");
    if (aws.stdout.split("\n").includes(profile)) return refused(`box cannot read the AWS profile ${profile}`);
    return { remote: false, why: `this device has no AWS profile ${profile}` };
  }
  return refused(`box would not use a box: ${reasonOnly(why ?? "box status named no routing")}`);
}

// box words some reasons with advice on the owner's setup. The gate names its own step, so it keeps the reason.
function reasonOnly(text: string): string {
  return text.replace(/ \((?:run|see) [^()]*\)|(?: —|;) (?:add|clear|fix|install|lift|reissue|remove|run|set|start|unset) .*$/g, "");
}

// A refusal names the owner step unless it is listed here as a step an agent can do without touching
// anyone else's work or setup. So a new refusal is the owner's until someone decides otherwise.
const ownerStep = "run <main>/bin/wt notify blocked and report this reason";

export function refusalStep(reason: string): string {
  if (reason === "HEAD moved during the run") return "rerun the gate at the new head";
  if (reason === "the tree has uncommitted changes") return `commit your own changes; for any other, ${ownerStep}`;
  if (reason.includes("under plugin/") || reason.endsWith("is ignored here but would be copied") || reason.includes("not valid UTF-8")) {
    return `remove it only if you made it, else ${ownerStep}`;
  }
  if (reason === "the box refused this run" || reason === "the box gave no result twice") {
    return `rerun the gate once later; if it happens again, ${ownerStep}`;
  }
  if (reason.startsWith("install failed")) return `fix what your own change broke, else ${ownerStep}`;
  if (reason.endsWith("head.pack must be a regular file")) {
    return `${ownerStep}, with the note that the device's recense.conf may lack BOX_SYNC_KEEP_IGNORED=".gate/head.pack"`;
  }
  return ownerStep;
}

// Every red line of a run that no box took, or that must not go to one.
function refuse(reason: string, shown = reason): void {
  console.error(`gate: ${shown}; ${refusalStep(reason)}. No tests run here`);
}

function run(command: Command): number {
  const [program, ...args] = command.argv;
  const env = { ...process.env, ...command.env };
  // Only the pack successfully produced by this gate supplies commit ids to the dispatcher.
  if (program === "bin/box") {
    delete env.RECENSE_GATE_HEAD;
    delete env.RECENSE_GATE_MAIN;
  }
  const child = spawnSync(program, args, { stdio: "inherit", env });
  if (child.error) throw child.error;
  return child.status ?? (child.signal ? 128 + constants.signals[child.signal] : 1);
}

type Red = { kind: "red"; step: string; code: number };
type HeavyResult = Red | { kind: "green" } | { kind: "unavailable"; reason: string };
const red = (step: string, code: number): Red => ({ kind: "red", step, code });

function elapsed(start: number): string {
  const seconds = Math.floor((Date.now() - start) / 1000);
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

function heavy(quick: boolean): number {
  const nonce = process.env.RECENSE_GATE_NONCE;
  delete process.env.RECENSE_GATE_NONCE;
  const start = Date.now();
  let step = "prepare";
  let code = 1;
  let result = "green";
  try {
    const changed = process.env.RECENSE_GATE_CHANGED;
    if (changed !== undefined && !validSha(changed)) throw new Error("RECENSE_GATE_CHANGED must be a full commit id");
    const checkout = prepareCheckout();
    // Only a remote dispatch names a HEAD. In a checkout, box ran the command where the gate started.
    if (checkout === "worktree" && process.env.RECENSE_GATE_HEAD !== undefined) {
      throw new Error("expected a box copy, but box ran the command in this checkout");
    }
    const plan = commandPlan("heavy", { checkout, quick, base: changed,
      workers: process.env.RECENSE_TEST_WORKERS });
    for (const command of plan) {
      step = command.step;
      code = run(command);
      if (code !== 0) {
        result = step === "install" ? `unavailable install failed, exit ${code}` : `red ${step} ${code}`;
        break;
      }
    }
  } catch (error) {
    console.error((error as Error).message);
    code = 1;
    if (step === "prepare") {
      const reason = (error as Error).message.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
      result = `unavailable prepare: ${reason || "snapshot setup failed"}`;
    } else if (step === "install") {
      result = (error as NodeJS.ErrnoException).code === "ENOENT" ? "unavailable pnpm missing" : "unavailable install failed";
    } else {
      result = `red ${step} ${code}`;
    }
  }
  if (code === 0) console.log(`gate: heavy green in ${elapsed(start)}`);
  else console.error(`gate: heavy red at ${step} (exit ${code}) in ${elapsed(start)}`);
  // On failure the human summary goes to stderr, and the stage may have left stdout mid-line.
  if (nonce) console.log(`${code === 0 ? "" : "\n"}gate-heavy: ${nonce} ${result}`);
  return code;
}

function parseHeavyResult(line: string): HeavyResult | undefined {
  if (line === "green") return { kind: "green" };
  const failed = /^red ([\w:-]+) ([1-9]\d{0,2})$/.exec(line);
  if (failed && Number(failed[2]) <= 255) return red(failed[1]!, Number(failed[2]));
  const unavailable = /^unavailable ([^\p{Cc}\p{Zl}\p{Zp}]+)$/u.exec(line);
  if (unavailable) return { kind: "unavailable", reason: unavailable[1]! };
}

// Forward the original bytes. Decode lines separately to authenticate exactly one heavy result.
async function dispatch(command: Command, local: boolean): Promise<{ code: number; result?: HeavyResult; refusal?: string }> {
  const nonce = randomUUID();
  const prefix = `gate-heavy: ${nonce} `;
  const env = { ...process.env };
  delete env.RECENSE_GATE_HEAD;
  delete env.RECENSE_GATE_MAIN;
  delete env.RECENSE_GATE_CHANGED;
  delete env.RECENSE_GATE_NONCE;
  if (local) env.RECENSE_BOX = "0";
  // A run meant for a box must not fall back to this machine, whatever box finds out after the probe.
  else env.BOX_NO_LOCAL = "1";
  const child = spawn("bin/box", ["env", `RECENSE_GATE_NONCE=${nonce}`, ...command.argv.slice(2)], {
    stdio: ["inherit", "pipe", local ? "inherit" : "pipe"], env,
  });
  // The box says why on stderr. Its refusal line wins; when that only names box-aws's exit status, the
  // last box-aws line holds the cause. Progress lines and the routing line are not reasons.
  const said: { refusal?: string; aws?: string; box?: string } = {};
  if (child.stderr) {
    child.stderr.pipe(process.stderr, { end: false });
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on("line", (line) => {
      const [, from, text] = /^(box-aws|box): (.+)$/.exec(line.replace(/\p{Cc}/gu, "")) ?? [];
      if (!text) return;
      const refusal = /^not running locally \(BOX_NO_LOCAL\): (.+)$|^(.+); not running locally$/.exec(text);
      // A usage error ends with the usage text, which is not the reason.
      if (from === "box-aws") said.aws = text.startsWith("usage: ") ? said.aws : reasonOnly(text);
      else if (refusal) said.refusal = reasonOnly((refusal[1] ?? refusal[2])!);
      else if (!text.startsWith("routing to ")) said.box = reasonOnly(text);
    });
  }
  let count = 0;
  let result: HeavyResult | undefined;
  const stdout = child.stdout!; // Always a pipe; a conditional stdio entry widens the type.
  stdout.pipe(process.stdout, { end: false });
  const lines = createInterface({ input: stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (line.startsWith(prefix)) {
      count++;
      result = parseHeavyResult(line.slice(prefix.length));
    }
  });
  const code = await new Promise<number>((resolve) => {
    child.once("error", (error) => {
      console.error(error.message);
      resolve(127);
    });
    child.once("close", (status, signal) => resolve(status ?? (signal ? 128 + constants.signals[signal] : 1)));
  });
  let refusal = said.refusal ?? said.box;
  if (said.refusal?.startsWith("no AWS box ")) refusal = said.aws ?? said.refusal;
  // box prints why the command did not start on the line before.
  else if (said.refusal?.startsWith("the command did not start") && said.box) refusal = `${said.box}; ${said.refusal}`;
  // 69 is box's refusal. A line from an earlier run of this dispatch is no verdict then, unless its stage exited 69.
  const told = count === 1 && (code !== 69 || (result !== undefined && ownExit(result, code)));
  return { code, result: told ? result : undefined, refusal };
}

// The result line stands for the exit code itself: the stage, or the install, ended with it.
function ownExit(result: HeavyResult, code: number): boolean {
  return (result.kind === "red" && result.code === code) ||
    (result.kind === "unavailable" && result.reason === `install failed, exit ${code}`);
}

// A lost session or a final spot reclaim ends a remote run with no result line, or after one with 75 or
// 255 instead of the line's own exit. Exit 69 without a line is a refusal.
function lost({ code, result }: { code: number; result?: HeavyResult }): boolean {
  if (!result) return code !== 69;
  return (code === 75 || code === 255) && !ownExit(result, code);
}

async function checkedHeavy(command: Command, local: boolean, head?: string, main?: string): Promise<Red | undefined> {
  const sent = local ? command : withBoxHead(command, head, main);
  let attempt = await dispatch(sent, local);
  // One more run, for which box leases again. It uploads the tree again, so it is checked again.
  if (!local && lost(attempt)) {
    const changed = currentHead() === head ? boxSkipReason() : "HEAD moved during the run";
    if (changed) {
      refuse(changed, `the box gave no result (exit ${attempt.code}) and ${changed}`);
      return red("bin/box", attempt.code || 1);
    }
    console.log(`gate: the box gave no result (exit ${attempt.code}); running once more on a box`);
    attempt = await dispatch(sent, local);
    if (lost(attempt)) {
      refuse("the box gave no result twice", `the box gave no result twice (exit ${attempt.code}: ${attempt.refusal ?? "no reason given"})`);
      return red("bin/box", attempt.code || 1);
    }
  }
  if (attempt.result?.kind === "green" && attempt.code === 0) return;
  if (!local && (!attempt.result || attempt.result.kind === "unavailable")) {
    const said = attempt.refusal ?? "no reason given";
    if (!attempt.result) refuse("the box refused this run", `the box refused this run (${said})`);
    else refuse(attempt.result.reason, `the box could not set up its copy (${attempt.result.reason})`);
    return red("bin/box", attempt.code || 1);
  }
  if (attempt.result?.kind === "unavailable" && attempt.result.reason.startsWith("prepare: ")) return red("prepare", attempt.code || 1);
  if (attempt.result?.kind === "red") {
    if (!local || attempt.result.code === attempt.code) return attempt.result;
    console.error(`gate: local heavy reported exit ${attempt.result.code} but exited ${attempt.code}`);
  }
  return red("bin/box", attempt.code || 1);
}

async function main(options: Options): Promise<number> {
  if (options.help) {
    console.log(usage);
    return 0;
  }
  if (options.mode === "heavy") return heavy(options.quick === true);
  delete process.env.RECENSE_GATE_NONCE;
  const start = Date.now();
  const mode = options.mode;
  const head = currentHead();
  const before = head ? snapshot(head) : undefined;
  const green = () => {
    console.log(`gate: green ${mode} ${head?.slice(0, 7) ?? "unknown"} in ${elapsed(start)}`);
    return 0;
  };
  const failed = (failure: Red) => {
    console.error(`gate: red ${mode} at ${failure.step} (exit ${failure.code}) in ${elapsed(start)}`);
    return failure.code;
  };
  let step = "harness selection";
  try {
    const env = process.env;
    const changes = changedPaths(env.RECENSE_GATE_BASE);
    const base = changes.base ?? null;
    let harness: HarnessSelection;
    let cached = false;
    try {
      const selection = selectHarness({ ...env, RECENSE_HARNESS: env.RECENSE_HARNESS ?? "auto" }, changes);
      harness = selection.harness;
      const receipt = readReceipt();
      if (covers(receipt, before, mode, options.force, harness, base)) {
        cached = true;
        console.log(`gate: green on record for tree ${receipt.tree.slice(0, 7)} (${receipt.mode}, ${receipt.endedAt})`);
        return green();
      }
      console.log(selection.line);
    } finally {
      if (!cached) rmSync(receiptPath, { force: true });
    }

    let local = true;
    let main: string | undefined;
    for (const command of commandPlan(mode, { base: changes.base, harness, workers: env.RECENSE_TEST_WORKERS })) {
      step = command.step;
      if (command === boxCheck) {
        const route = boxRoute();
        if ("refused" in route) {
          refuse(route.refused);
          return failed(red(step, route.code));
        }
        if (!route.remote) {
          console.log(`gate: running the tests here: ${route.why}`);
          continue;
        }
        const skip = boxSkipReason() ?? (!head ? "HEAD has no commit" : currentHead() === head ? undefined : "HEAD moved during the run");
        if (skip || !head) {
          refuse(skip ?? "", `the box cannot take this tree: ${skip}`);
          return failed(red(step, 1));
        }
        // A quick gate's box needs the base its Vitest selection compares with.
        if (mode === "quick") main = changes.base;
        else {
          try {
            main = mainMergeBase(process.cwd());
          } catch (error) {
            // check:bundle fails on the box then, so say here why it will.
            console.error(`gate: no merge base for check:bundle: ${(error as Error).message}`);
          }
        }
        try {
          checkSentCommits(process.cwd(), head);
          main = writeHeadPack(process.cwd(), head, main);
        } catch (error) {
          // bin/wt's own messages go on to say what to remove. Keep what they found.
          refuse((error as Error).message.replace(/\. (?:bin\/wt does not|Remove).*$/s, "").replace(/\.$/, ""));
          return failed(red(step, 1));
        }
        local = false;
      } else if (step === "bin/box") {
        const failure = await checkedHeavy(command, local, local ? undefined : head, main);
        if (failure) return failed(failure);
      } else {
        const code = run(command);
        if (code !== 0) return failed(red(step, code));
      }
    }
    step = "receipt";
    const afterHead = currentHead();
    const after = before?.clean && afterHead ? snapshot(afterHead) : undefined;
    if (head !== afterHead || (before?.clean && !canRecord(before, after))) {
      console.error(`gate: red ${mode} at receipt: HEAD or the tree changed during the run`);
      return 1;
    }
    if (after) writeReceipt({ version: 1, mode, tree: after.tree, head: after.head, base,
      harness, startedAt: new Date(start).toISOString(), endedAt: new Date().toISOString() });
    return green();
  } catch (error) {
    console.error((error as Error).message);
    return failed(red(step, step === "harness selection" ? 2 : 1));
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(parseArgs(process.argv.slice(2)));
  } catch {
    console.error(usage);
    process.exitCode = 2;
  }
}
