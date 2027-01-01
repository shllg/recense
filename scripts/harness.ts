// Select the repository checks that can observe a product change. Tooling changes always run every check.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { availableParallelism, constants, hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pidNamespace, processAlive } from "./process-liveness.ts";
import { parseTestWorkers } from "./test-workers.mjs";

export const harnessFiles = [
  ...readdirSync(new URL("../bin/lib/wt/", import.meta.url)).filter((name) => name.endsWith(".test.ts")).sort()
    .map((name) => `bin/lib/wt/${name}`),
  ...readdirSync(new URL("../bin/lib/gemini/", import.meta.url)).filter((name) => name.endsWith(".test.ts")).sort()
    .map((name) => `bin/lib/gemini/${name}`),
  "scripts/agent-files.test.ts",
  "scripts/box.test.ts",
  "scripts/bundle-diff.test.ts",
  "scripts/check-budget.test.ts",
  "scripts/check-bundle.test.ts",
  "scripts/check-public.test.ts",
  "scripts/check-sync.test.ts",
  "scripts/check-ui-scope.test.ts",
  "scripts/enforce-subagent-model.test.ts",
  "scripts/gate.test.ts",
  "scripts/guard-github-writes.test.ts",
  "scripts/harness.test.ts",
  "scripts/install-local.test.ts",
  "scripts/isolated-env.test.ts",
  "scripts/media-seek.test.ts",
  "scripts/perf.test.ts",
  "scripts/polling-waits.test.ts",
  "scripts/release.test.ts",
  "scripts/release-workflow.test.ts",
  "scripts/screenshots.test.ts",
  "scripts/ui-browser-mcp.test.ts",
  "scripts/ui-demo.test.ts",
  "scripts/verify-layout.test.ts",
];

export function workerCount(env: NodeJS.ProcessEnv, cores = availableParallelism()): number | undefined {
  if (env.CI !== undefined) return undefined;
  const workers = parseTestWorkers(env.RECENSE_TEST_WORKERS);
  return typeof workers === "number" ? workers : Math.max(1, Math.floor(cores * parseInt(workers, 10) / 100));
}

const productFiles = new Set(["README.md", "CONTRIBUTING.md", "VISION.md", "SECURITY.md", "LICENSE", "CHANGELOG.md"]);

export function isProductPath(path: string): boolean {
  if (/^(apps|packages)\/[^/]+\/(package\.json|tsconfig[^/]*\.json)$/.test(path)) return false;
  if (/^apps\/[^/]+\/vit(e|est)\.config\.[^/]*$/.test(path)) return false;
  return productFiles.has(path) || /^(apps|packages|docs|plugin\/skills|test|sync)\//.test(path);
}

const productChecks = [
  { file: "bin/lib/wt/hygiene.test.ts", reason: "Scans tracked and untracked files." },
  { file: "scripts/polling-waits.test.ts", reason: "Scans product tests, Vitest config and package.json." },
  { file: "scripts/ui-demo.test.ts", when: /^(apps\/recense|packages)\//, reason: "Bundles the CLI sources." },
  { file: "scripts/screenshots.test.ts", when: /^(apps\/web|apps\/recense\/src\/state|packages)\//, reason: "Reads web sources and imports CLI state paths and core render code." },
  { file: "scripts/check-bundle.test.ts", when: /^apps\/web\//, reason: "Reads the web bundle budget." },
  { file: "scripts/check-public.test.ts", when: /^apps\/web\/src\/fonts\//, reason: "Reads a bundled font." },
  { file: "scripts/agent-files.test.ts", when: /^(apps|packages)\//, reason: "Reads server imports and the paths that start the performance reviewer." },
];

export function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

type Git = typeof git;
type Changes = { base: string; paths: string[] } | { base?: string; reason: string };

export function mergeBase(override: string | undefined, run: Git = git): string {
  if (override !== undefined) {
    const commit = run("rev-parse", "--verify", "--end-of-options", `${override}^{commit}`).trim();
    return run("merge-base", "HEAD", commit).trim();
  }
  const refs = ["refs/remotes/origin/main", "refs/heads/main"];
  const present = run("for-each-ref", "--format=%(refname)", ...refs).trim().split("\n");
  const bases = refs.filter((ref) => present.includes(ref)).map((ref) => run("merge-base", "HEAD", ref).trim());
  const [a, b] = bases;
  if (!a) throw new Error("no origin/main or main ref");
  if (!b || a === b) return a;
  const common = run("merge-base", a, b).trim();
  if (common === a) return b;
  if (common === b) return a;
  throw new Error("main and origin/main merge bases have diverged");
}

export function changedPaths(override?: string, run: Git = git): Changes {
  let base: string | undefined;
  try {
    base = mergeBase(override, run);
    const diff = run("diff", "--name-only", "--no-renames", "-z", base, "--");
    const others = run("ls-files", "--others", "--exclude-standard", "-z");
    return { base, paths: (diff + others).split("\0").filter(Boolean) };
  } catch (error) {
    const detail = error instanceof Error && "stderr" in error && typeof error.stderr === "string"
      ? error.stderr : error instanceof Error ? error.message : "";
    return { base, reason: detail.trim().split(/\r?\n/)[0] || "git lookup failed" };
  }
}

export type HarnessSelection = "all" | string[];
export type Selection = { harness: HarnessSelection; line: string };

export function selectHarness(env: NodeJS.ProcessEnv, changes?: Changes): Selection {
  const all = (reason: string): Selection => ({ harness: "all", line: `harness: all files (${reason})` });
  const subset = (files: string[], reason: string): Selection => ({
    harness: files,
    line: `harness: ${files.length} of ${harnessFiles.length} files (${reason}; RECENSE_HARNESS=all runs every file)`,
  });
  if (env.CI !== undefined) return all("CI");
  const setting = env.RECENSE_HARNESS;
  if (setting === undefined) return all("default");
  if (setting === "all") return all("RECENSE_HARNESS=all");
  if (setting !== "auto") {
    const files = [...new Set(setting.split(","))];
    for (const file of files) {
      if (!harnessFiles.includes(file)) throw new Error(`unknown harness test path: ${JSON.stringify(file)}`);
    }
    return subset(files, "RECENSE_HARNESS list");
  }
  if (!changes) throw new Error("automatic harness selection requires changed paths");
  if ("reason" in changes) return all(changes.reason);
  if (changes.paths.some((path) => !isProductPath(path))) return all("tooling changes");
  return subset(productChecks.filter(({ when }) => !when || changes.paths.some((path) => when.test(path)))
    .map(({ file }) => file), `product changes only since ${changes.base.slice(0, 7)}`);
}

export function runScope(host = hostname(), pidns?: string | null): string | undefined {
  // An explicitly undefined namespace means the caller could not read it.
  if (arguments.length < 2) pidns = pidNamespace();
  if (pidns === undefined) return undefined;
  return createHash("sha256").update(JSON.stringify([host, pidns])).digest("hex").slice(0, 12);
}

function compileCacheParent(root: string, uid: number): string {
  const rootStat = statSync(root);
  if (!rootStat.isDirectory()) throw new Error(`${root} is not a directory`);
  if ((rootStat.mode & 0o022) !== 0 && (rootStat.mode & 0o1000) === 0) {
    throw new Error(`${root} is writable by its group or by others without the sticky bit`);
  }
  const dir = join(root, `recense-harness-${uid}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink()) throw new Error(`${dir} is a symbolic link`);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (stat.uid !== uid) throw new Error(`${dir} is owned by uid ${stat.uid}, expected uid ${uid}`);
  if (stat.mode & 0o022) throw new Error(`${dir} is writable by its group or by others`);
  return dir;
}

function removeLeftoverCaches(parent: string, scope: string, alive: (pid: number) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    console.error(`harness: could not list the compile cache folder ${parent} (${code})`);
    return;
  }
  for (const name of names) {
    const match = /^([0-9a-f]{12})-([1-9][0-9]{0,9})-[A-Za-z0-9]{6}$/.exec(name);
    if (!match || match[1] !== scope) continue;
    const pid = Number(match[2]);
    if (pid === process.pid || alive(pid)) continue;
    const folder = join(parent, name);
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      console.error(`harness: could not remove the leftover compile cache ${folder} (${code})`);
    }
  }
}

// The private parent lets later runs clean up after interrupted or killed runs. In a root-owned sticky temp
// folder or one private to this user, other users cannot replace the parent or take a freed name in it.
// We check only the temp folder's mode. If cache setup fails, the run only loses speed.
export function withCompileCache<T>(
  run: (env: NodeJS.ProcessEnv) => T,
  env: NodeJS.ProcessEnv = process.env,
  options: { root?: string; uid?: number; scope?: string | undefined; alive?: (pid: number) => boolean } = {},
): T {
  let cache: string | undefined;
  try {
    if (!process.getuid) throw new Error("the compile cache needs a POSIX system");
    const parent = compileCacheParent(options.root ?? tmpdir(), options.uid ?? process.getuid());
    const scope = "scope" in options ? options.scope : runScope();
    cache = mkdtempSync(join(parent, `${scope ?? "unknown"}-${process.pid}-`));
    if (scope !== undefined) removeLeftoverCaches(parent, scope, options.alive ?? processAlive);
  } catch (error) {
    if (cache !== undefined) rmSync(cache, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : String(error);
    console.error(`harness: running without a compile cache: ${message.replace(/[\r\n]+/g, " ")}`);
    const uncachedEnv = { ...env };
    delete uncachedEnv.NODE_COMPILE_CACHE;
    return run(uncachedEnv);
  }
  try {
    return run({ ...env, NODE_COMPILE_CACHE: cache });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function main(): number {
  try {
    const env = process.env;
    const concurrency = workerCount(env);
    const auto = env.CI === undefined && env.RECENSE_HARNESS === "auto";
    const { harness, line } = selectHarness(env, auto ? changedPaths(env.RECENSE_GATE_BASE) : undefined);
    console.log(line);
    const flags = concurrency === undefined ? [] : [`--test-concurrency=${concurrency}`];
    const args = ["--test", ...flags, ...(harness === "all" ? harnessFiles : harness)];
    const child = withCompileCache((env) => spawnSync(process.execPath, args, { env, stdio: "inherit" }));
    if (child.error) throw child.error;
    return child.status ?? (child.signal ? 128 + constants.signals[child.signal] : 1);
  } catch (error) {
    console.error(`harness: ${(error as Error).message}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main();
