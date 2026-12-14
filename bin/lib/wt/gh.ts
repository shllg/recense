import { repoDiagnostic } from "./diagnostics.ts";
import { type RunResult, run } from "./proc.ts";
import { gitTry, type Repo } from "./repo.ts";
import { WtError } from "./validate.ts";

// ---------------------------------------------------------------------------------------------
// gh plumbing

export const GH_TIMEOUT_MS = 90_000;

/** Pin GitHub calls to origin and github.com, never gh defaults or caller overrides. */
export function ghTry(repo: Repo, args: string[], input?: string, identity?: string): RunResult {
  const pinned =
    args[0] === "pr"
      ? [...args, "--repo", `github.com/${identity ?? originRepository(repo).nameWithOwner}`]
      : args[0] === "api"
        ? [...args, "--hostname", "github.com"]
        : args;
  return run("gh", pinned, { cwd: repo.mainRoot, input, timeoutMs: GH_TIMEOUT_MS });
}

/** Maps a failed gh call to an exit code: 69 for a missing tool, no login or no network, 1 otherwise. */
export function ghFailure(repo: Repo, r: RunResult, what: string): never {
  const err = r.stderr;
  if (r.code === 127) throw new WtError(69, "gh is not installed or not runnable.");
  if (r.code === 124) throw new WtError(69, `${what} timed out.`);
  if (r.code === 4 || /not logged in|gh auth login|bad credentials|http 401|authentication/i.test(err)) {
    throw new WtError(69, "gh is not logged in. The owner must run gh auth login.");
  }
  if (/error connecting|could not resolve host|network is unreachable|dial tcp|i\/o timeout/i.test(err)) {
    throw new WtError(69, "GitHub is not reachable.");
  }
  const first = repoDiagnostic(repo, err).split("\n")[0] ?? "";
  throw new WtError(1, `${what} failed${first ? `: ${first}` : ` (exit ${r.code})`}`);
}

export function gh(repo: Repo, args: string[], what: string, input?: string): string {
  const r = ghTry(repo, args, input);
  if (r.code !== 0) ghFailure(repo, r, what);
  return r.stdout;
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new WtError(1, `${what} returned output bin/wt could not read.`);
  }
}

export function asObject(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new WtError(1, `${what} returned output bin/wt could not read.`);
  }
  return v as Record<string, unknown>;
}

/** Only github.com SSH and HTTPS origins establish a repository identity. */
export function githubRepository(url: string): { owner: string; nameWithOwner: string } {
  const match =
    /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com(?::22)?\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)\/?$/i.exec(
      url,
    );
  const name = match?.[2]?.replace(/\.git$/i, "");
  if (!match?.[1] || !name) throw new WtError(2, "origin must identify a github.com repository (SSH or HTTPS).");
  return { owner: match[1], nameWithOwner: `${match[1]}/${name}` };
}

/** The checkout origin is the only source of GitHub repository identity. */
export function originRepository(repo: Repo): { owner: string; nameWithOwner: string } {
  const remote = gitTry(repo, ["remote", "get-url", "origin"]);
  if (remote.code !== 0) throw new WtError(2, "Could not read git origin's repository identity.");
  return githubRepository(remote.stdout);
}
