import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { inside, recenseProgram } from "./approval.ts";
import { gitTry, listGitWorktrees, type Repo } from "./repo.ts";

function worktreeRoots(repo: Repo): string[] {
  const list = gitTry(repo, ["worktree", "list", "--porcelain", "-z"]);
  if (list.code !== 0) throw new Error("Could not list worktrees.");
  const roots = new Set([repo.mainRoot]);
  for (const field of list.stdout.split("\0")) {
    if (field.startsWith("worktree ")) roots.add(resolve(field.slice("worktree ".length)));
  }
  for (const path of [...roots]) {
    try {
      roots.add(realpathSync.native(path));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }
  return [...roots];
}

function installedRealpath(roots: string[], path: string): string | undefined {
  const real = realpathSync.native(path);
  return inside(roots, real) ? undefined : real;
}

function mainCheckoutPath(repo: Repo): string | undefined {
  const checkout = listGitWorktrees(repo).find((w) => w.branch === "main");
  if (!checkout || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(checkout.path)) return undefined;
  // The line-based worktree list can truncate a path containing a newline.
  const path = gitTry(repo, ["for-each-ref", "--format=%(worktreepath)", "refs/heads/main"]);
  if (path.code !== 0 || path.stdout !== checkout.path) return undefined;
  try {
    if (realpathSync.native(checkout.path) !== realpathSync.native(repo.mainRoot)) return undefined;
  } catch {
    // Git can still list a removed worktree.
    return undefined;
  }
  const status = gitTry(repo, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=all"], {
    cwd: checkout.path,
  });
  return status.code === 0 && status.stdout === "" ? checkout.path : undefined;
}

/** One `note:` line when the recense bin/wt runs is a local build behind main; otherwise undefined. Never throws. */
export function localBuildNote(repo: Repo): string | undefined {
  try {
    const roots = worktreeRoots(repo);
    const program = recenseProgram(roots);
    const real = installedRealpath(roots, program);
    if (!real || basename(real) !== "recense" || basename(dirname(real)) !== "bin") return undefined;
    const folder = dirname(dirname(real));
    const manifestPath = join(folder, "package.json");
    const stat = statSync(manifestPath);
    if (!stat.isFile() || stat.size > 65536) return undefined;
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (
      manifest === null ||
      typeof manifest !== "object" ||
      Array.isArray(manifest) ||
      !("name" in manifest) ||
      manifest.name !== "@shllg/recense" ||
      !("recenseLocalBuild" in manifest)
    )
      return undefined;
    const built = manifest.recenseLocalBuild;
    if (typeof built !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(built)) return undefined;
    if (
      !("recenseLocalRepository" in manifest) ||
      typeof manifest.recenseLocalRepository !== "string" ||
      manifest.recenseLocalRepository !== realpathSync.native(repo.commonDir)
    )
      return undefined;

    const { code, stdout: main } = gitTry(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/main^{commit}"]);
    if (code !== 0 || !main || main === built) return undefined;
    if (gitTry(repo, ["merge-base", "--is-ancestor", built, main]).code !== 0) return undefined;

    const mise = folder
      .split(sep)
      .some((part, i, parts) => part === "linked-installs" && parts[i + 1] === "npm-shllg-recense-local");
    const install = `pnpm install:local${mise ? "" : " --npm"}`;
    const note = `note: the installed recense is a local build of ${built.slice(0, 12)}, behind main at ${main.slice(0, 12)}. To make it current, the owner `;
    const path = mainCheckoutPath(repo);
    if (path) return `${note}runs: cd '${path.replaceAll("'", "'\\''")}' && ${install}`;
    return `${note}frees main from any linked worktree, checks it out in the main checkout with a clean working tree, and runs there: ${install}`;
  } catch {
    return undefined;
  }
}
