import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { DocRootError, rootRules, validateDocRoot } from "../config.ts";
import { escapeReference } from "../escape.ts";
import { GitFailed, type GitRunner } from "../git.ts";
import { CliError } from "../http.ts";
import { worktreeRoot } from "./root.ts";

export async function originRemote(root: string, git: GitRunner): Promise<string> {
  try {
    // Drop only git's line terminator. Whitespace in the value makes a project key unusable.
    return (await git(root, ["config", "--get", "remote.origin.url"])).toString().replace(/\n$/, "");
  } catch (error) {
    if (error instanceof GitFailed && error.exitCode === 1) return "";
    throw error;
  }
}

/** Find and validate the code root without loading the publish pipeline. */
export async function codeRoot(cwd: string, stateDir: string, git: GitRunner) {
  const worktree = await worktreeRoot(cwd);
  if (worktree) {
    try {
      await validateDocRoot(worktree, homedir(), stateDir);
    } catch (error) {
      if (error instanceof DocRootError)
        throw new CliError(
          `the repository at ${escapeReference(worktree)} ${rootRules[error.reason].publish}, so recense does not publish from it`,
        );
      throw error;
    }
    const configured = await realpath(
      (await git(cwd, ["rev-parse", "--show-toplevel"])).toString().replace(/\r?\n$/, ""),
    );
    if (configured !== worktree) throw new CliError("the repository's worktree is configured elsewhere");
  }
  const root = worktree ?? (await realpath(cwd));
  return { worktree, root };
}
