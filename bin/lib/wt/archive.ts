import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Repo } from "./repo.ts";
import { branchName, readFileBytes, WtError } from "./validate.ts";

const FILES = ["issue.md", "bundle.json", "review-log.md", "review-findings.json", "decisions.md", "bundle-reason.md"];
const MAX_BYTES = 16 * 1024 * 1024;

function failed(name: string, reason: string): never {
  throw new WtError(1, `Could not archive ${name} (${reason}). Nothing was removed.`);
}

function inspect(path: string, name: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (e) {
    failed(name, (e as NodeJS.ErrnoException).code ?? "could not inspect entry");
  }
}

function archiveFolder(repo: Repo, branch: string): string {
  try {
    branchName(branch);
  } catch {
    failed("the review folder", "invalid branch name");
  }
  let folder = repo.mainRoot;
  for (const part of [".wt", "ledger", "archive", branch.replaceAll("/", "%2F")]) {
    folder = join(folder, part);
    try {
      mkdirSync(folder, { mode: 0o700 });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") failed(part, code ?? "could not create folder");
    }
    if (!inspect(folder, part)?.isDirectory()) failed(part, "not a real folder");
  }
  return folder;
}

function highestRun(folder: string): bigint {
  let highest = 0n;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!/^run-[1-9]\d*$/.test(entry.name)) continue;
    if (!entry.isDirectory()) failed(entry.name, "not a real folder");
    const number = BigInt(entry.name.slice(4));
    if (number > highest) highest = number;
  }
  return highest;
}

function sameRun(run: string, files: Map<string, Buffer>): boolean {
  const names = readdirSync(run);
  let same = names.length === files.size;
  for (const name of names) {
    const path = join(run, name);
    const entry = lstatSync(path);
    const bytes = files.get(name);
    // Check every entry even after a mismatch. Only report names from the allowlist.
    if (!entry.isFile()) failed(bytes ? name : "an archived entry", "not a regular file");
    same &&= bytes !== undefined && entry.size === bytes.length && readFileBytes(path, bytes.length).equals(bytes);
  }
  return same;
}

function saveRun(folder: string, files: Map<string, Buffer>): string {
  const highest = highestRun(folder);
  if (highest > 0n) {
    const latest = join(folder, `run-${highest}`);
    if (sameRun(latest, files)) return latest;
  }

  const run = join(folder, `run-${highest + 1n}`);
  const temp = mkdtempSync(join(folder, ".run-"));
  let writing: string | undefined;
  try {
    for (const [name, bytes] of files) {
      writing = name;
      writeFileSync(join(temp, name), bytes, { flag: "wx", mode: 0o600, flush: true });
    }
    writing = undefined;
    renameSync(temp, run);
    return run;
  } catch (e) {
    try {
      rmSync(temp, { recursive: true, force: true });
    } catch {
      // Keep the original write or rename failure.
    }
    failed(writing ?? "the review record", (e as NodeJS.ErrnoException).code ?? "could not save run");
  }
}

/** Only the named files can leave a worktree. An empty record needs no archive at all. */
export function archiveReview(repo: Repo, worktree: string, branch: string): string | null {
  const source = join(worktree, ".wt");
  const directory = inspect(source, ".wt");
  if (!directory) return null;
  if (!directory.isDirectory()) {
    process.stderr.write("note: skipped the worktree's .wt because it is not a real folder.\n");
    return null;
  }
  const files = new Map<string, Buffer>();
  for (const name of FILES) {
    const path = join(source, name);
    const entry = inspect(path, name);
    if (!entry) continue;
    if (!entry.isFile()) {
      process.stderr.write(`note: skipped .wt/${name} because it is not a regular file.\n`);
      continue;
    }
    if (entry.size > MAX_BYTES) failed(name, "larger than 16 MiB");
    try {
      // readFileBytes allocates its limit. Keep only the space needed by each source file.
      files.set(name, readFileBytes(path, entry.size));
    } catch (e) {
      failed(name, (e as NodeJS.ErrnoException).code ?? "expected a regular file of at most 16 MiB");
    }
  }
  if (files.size === 0) return null;
  try {
    return saveRun(archiveFolder(repo, branch), files);
  } catch (e) {
    if (e instanceof WtError) throw e;
    failed("the review record", (e as NodeJS.ErrnoException).code ?? "could not save run");
  }
}
