import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { inside, recenseProgram } from "./approval.ts";
import { run } from "./proc.ts";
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
    return realpathSync.native(checkout.path) === realpathSync.native(repo.mainRoot) ? checkout.path : undefined;
  } catch {
    // Git can still list a removed worktree.
    return undefined;
  }
}

/** One `note:` line when the recense bin/wt runs is a local build behind main; otherwise undefined. Never throws. */
export function localBuildNote(repo: Repo): string | undefined {
  try {
    const roots = worktreeRoots(repo);
    const program = recenseProgram(roots);
    let real = installedRealpath(roots, program);
    if (!real) return undefined;
    if (basename(real) === "mise") {
      const home = homedir();
      if (!isAbsolute(home) || inside(roots, resolve(home)) || inside(roots, realpathSync.native(home)))
        return undefined;
      const which = run(real, ["which", "recense"], { cwd: home, timeoutMs: 10_000 });
      const path = which.stdout.trim();
      if (which.code !== 0 || !isAbsolute(path) || /[\r\n\u2028\u2029]/u.test(path)) return undefined;
      real = installedRealpath(roots, path);
      if (!real) return undefined;
    }
    if (basename(dirname(real)) !== "bin") return undefined;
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
    return `${note}checks out main in the main checkout, freeing it from any linked worktree, and runs there: ${install}`;
  } catch {
    return undefined;
  }
}
