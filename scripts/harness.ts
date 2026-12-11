// Select the repository checks that can observe a product change. Tooling changes always run every check.
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { availableParallelism, constants, tmpdir } from "node:os";
import { join } from "node:path";
import { parseTestWorkers } from "./test-workers.mjs";

export const harnessFiles = [
  ...readdirSync(new URL("../bin/lib/wt/", import.meta.url)).filter((name) => name.endsWith(".test.ts")).sort()
    .map((name) => `bin/lib/wt/${name}`),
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
  { file: "scripts/screenshots.test.ts", when: /^apps\/(web\/|recense\/src\/state\/)/, reason: "Reads web sources and imports CLI state paths." },
  { file: "scripts/check-bundle.test.ts", when: /^apps\/web\//, reason: "Reads the web bundle budget." },
  { file: "scripts/check-public.test.ts", when: /^apps\/web\/src\/fonts\//, reason: "Reads a bundled font." },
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

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code !== "ESRCH";
  }
}

// A killed harness cannot clean up, so the next run removes its cache while live runs keep theirs.
export function sweepCompileCaches(dir: string, alive: (pid: number) => boolean = isAlive): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^recense-harness-compile-cache-([1-9]\d*)-[A-Za-z0-9]{6}$/.exec(name);
    if (!match) continue;
    try {
      if (alive(Number(match[1]))) continue;
      const path = join(dir, name);
      const entry = lstatSync(path);
      if (!entry.isDirectory() || (process.getuid && entry.uid !== process.getuid())) continue;
      rmSync(path, { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

// Each spawned hook and bin/wt process would otherwise strip and compile the same TypeScript again.
export function withCompileCache<T>(
  run: (env: NodeJS.ProcessEnv) => T, parent: NodeJS.ProcessEnv = process.env, dir = tmpdir(),
): T {
  sweepCompileCaches(dir);
  const cache = mkdtempSync(join(dir, `recense-harness-compile-cache-${process.pid}-`));
  try {
    return run({ ...parent, NODE_COMPILE_CACHE: cache });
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
