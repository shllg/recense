// Deterministic gzip budgets for each route's static-import closure.
// New and raised ceilings must be at least 110% of measured bytes, rounded up to a multiple of 1,000.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export type Manifest = Record<string, { file: string; imports?: string[]; assets?: string[] }>;
export type Budgets = Record<string, { roots: string[]; gzipBytes: number }>;
export interface BundleSize {
  route: string;
  gzipBytes: number;
  budget: number;
  files: string[];
}

const CLASSIC_SCRIPT_TYPES = new Set([
  "application/ecmascript", "application/javascript", "application/x-ecmascript", "application/x-javascript",
  "text/ecmascript", "text/javascript", "text/javascript1.0", "text/javascript1.1", "text/javascript1.2",
  "text/javascript1.3", "text/javascript1.4", "text/javascript1.5", "text/jscript", "text/livescript",
  "text/x-ecmascript", "text/x-javascript",
]);

export function measureBundles(dist: string, manifest: Manifest, budgets: Budgets): BundleSize[] {
  const root = realpathSync(dist);
  return Object.entries(budgets).map(([route, budget]) => {
    const visited = new Set<string>();
    const files = new Set<string>();
    function buildPath(file: string): string {
      const path = resolve(root, file);
      const contained = (path: string) => {
        const fromRoot = relative(root, path);
        return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
      };
      if (!contained(path)) throw new Error(`${route}: script path outside build folder`);
      const real = realpathSync(path);
      if (!contained(real)) throw new Error(`${route}: script path outside build folder`);
      return real;
    }
    function addFile(file: string): void {
      files.add(relative(root, buildPath(file)));
    }
    function visit(key: string): void {
      if (visited.has(key)) return;
      visited.add(key);
      const chunk = manifest[key];
      if (!chunk) throw new Error(`${route}: missing manifest root or import ${key}`);
      if (/\.[cm]?js$/.test(chunk.file)) addFile(chunk.file);
      for (const asset of chunk.assets ?? []) if (/\.[cm]?js$/.test(asset)) addFile(asset);
      for (const dependency of chunk.imports ?? []) visit(dependency);
    }
    if (!budget.roots.length || !Number.isSafeInteger(budget.gzipBytes) || budget.gzipBytes < 0)
      throw new Error(`${route}: invalid bundle budget`);
    budget.roots.forEach(visit);
    if (budget.roots.includes("index.html")) {
      const html = readFileSync(buildPath("index.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
      for (const script of html.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
        const attributes = new Map<string, string | undefined>();
        const tag = script[1];
        if (tag === undefined) throw new Error("Missing script attributes");
        for (const match of tag.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
          const name = match[1];
          if (name === undefined) throw new Error("Missing attribute name");
          attributes.set(name.toLowerCase(), match[2] ?? match[3] ?? match[4]);
        }
        const type = (attributes.get("type") ?? "").trim().toLowerCase();
        if (type && !CLASSIC_SCRIPT_TYPES.has(type.split(";", 1).join("").trim())) continue;
        const src = attributes.get("src");
        if (src?.startsWith("/") && !src.startsWith("//")) {
          const path = decodeURIComponent(src.split(/[?#]/, 1).join(""));
          addFile(`.${path}`);
        }
      }
    }
    const gzipBytes = [...files].reduce(
      (total, file) => total + gzipSync(readFileSync(join(root, file)), { level: 9 }).length,
      0,
    );
    return { route, gzipBytes, budget: budget.gzipBytes, files: [...files].sort() };
  });
}

export function suggestedCeiling(gzipBytes: number): number {
  return Math.ceil((gzipBytes * 11) / 10_000) * 1000;
}

export function checkBundles(sizes: BundleSize[], mainBudgets: Record<string, number>): string {
  const errors: string[] = [];
  for (const { route, gzipBytes, budget } of sizes) {
    const suggested = suggestedCeiling(gzipBytes);
    if (gzipBytes > budget) {
      errors.push(`${route}: ${gzipBytes} gzip bytes exceeds budget ${budget}; set it to at least ${suggested}`);
      continue;
    }
    if (budget >= suggested) continue;
    const mainCeiling = Object.hasOwn(mainBudgets, route) ? mainBudgets[route] : undefined;
    if (mainCeiling !== undefined && budget <= mainCeiling) continue;
    const change = mainCeiling === undefined
      ? `new ceiling ${budget}`
      : `ceiling ${budget} is raised from ${mainCeiling} but`;
    errors.push(
      `${route}: ${change} must be at least ${suggested} (${gzipBytes} gzip bytes plus ten percent, rounded up to a multiple of 1,000)`,
    );
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return `Bundles: ${sizes.map((s) => `${s.route} ${s.gzipBytes}/${s.budget} gzip bytes`).join(", ")}`;
}

// The commit whose ceilings HEAD is compared with, and a hardened Git to read it with.
function compareBase(root: string) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    // Grafts still rewrite parents with replace refs disabled. Git cannot open a file below /dev/null.
    GIT_GRAFT_FILE: "/dev/null/recense-no-grafts",
  };
  for (const key of [
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE",
    "GIT_SHALLOW_FILE", "GIT_REPLACE_REF_BASE",
    "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS",
  ]) delete env[key];
  function spawnGit(...args: string[]) {
    return spawnSync("git", ["--no-replace-objects", "-c", "core.fsmonitor=false", "-C", root, ...args], {
      env, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8",
    });
  }
  function gitOutput(command: string, result: ReturnType<typeof spawnGit>): string {
    if (!result.error && result.status === 0) return result.stdout;
    const reason = result.stderr?.trim() || result.error?.message || `exit status ${result.status}`;
    throw new Error(`git ${command} failed: ${reason}`);
  }
  function git(command: string, ...args: string[]): string {
    return gitOutput(command, spawnGit(command, ...args));
  }
  function resolveMain() {
    for (const { ref, name } of [
      { ref: "refs/remotes/origin/main", name: "origin/main" },
      { ref: "refs/heads/main", name: "main" },
    ]) {
      const result = spawnGit("show-ref", "--exists", ref);
      if (!result.error && result.status === 2) continue;
      try {
        gitOutput("show-ref", result);
        const commit = git("rev-parse", "--verify", `${ref}^{commit}`).trim();
        return { name, commit };
      } catch (error) {
        throw new Error(`cannot resolve ${name}: ${(error as Error).message}`);
      }
    }
    throw new Error("cannot find origin/main or main to compare ceilings with");
  }
  const main = resolveMain();
  const result = spawnGit("merge-base", main.commit, "HEAD");
  if (!result.error && result.status === 1 && result.stdout === "")
    throw new Error(`cannot find the merge base of HEAD and ${main.name}`);
  return { base: gitOutput("merge-base", result).trim(), git };
}

/** The merge base of HEAD and origin/main, or local main. The gate packs it for a box copy. */
export function mainMergeBase(root: string): string {
  return compareBase(root).base;
}

export function mainBudgets(root: string): Record<string, number> {
  const { base, git } = compareBase(root);
  const path = "apps/web/bundle-budget.json";
  if (git("ls-tree", "-z", base, "--", path) === "") return {};
  const source = `main's bundle-budget.json at ${base.slice(0, 7)}`;
  let blob: string;
  try {
    blob = git("cat-file", "blob", `${base}:${path}`);
  } catch (error) {
    throw new Error(`cannot read ${source}: ${(error as Error).message}`);
  }
  let budgets: unknown;
  try {
    budgets = JSON.parse(blob);
  } catch {
    budgets = null;
  }
  if (!budgets || typeof budgets !== "object" || Array.isArray(budgets))
    throw new Error(`${source} is not valid JSON`);
  return Object.fromEntries(
    Object.entries(budgets)
      .filter(([, budget]) => Number.isSafeInteger(budget?.gzipBytes) && budget.gzipBytes >= 0)
      .map(([route, budget]) => [route, budget.gzipBytes]),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const web = join(root, "apps/web");
    console.log(
      checkBundles(
        measureBundles(
          join(web, "dist"),
          JSON.parse(readFileSync(join(web, "dist/.vite/manifest.json"), "utf8")),
          JSON.parse(readFileSync(join(web, "bundle-budget.json"), "utf8")),
        ),
        mainBudgets(root),
      ),
    );
  } catch (error) {
    console.error(`check:bundle: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
