import { lstatSync, mkdirSync, renameSync } from "node:fs";
import { join, parse } from "node:path";
import { replaceFile } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { worktreeDirName } from "./setup.ts";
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
  for (const part of [".wt", "ledger", "archive", worktreeDirName(branch)]) {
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

function save(folder: string, file: string, bytes: Buffer): void {
  const target = join(folder, file);
  const entry = lstatSync(target, { throwIfNoEntry: false });
  if (entry) {
    if (!entry.isFile()) failed(file, "archive target is not a regular file");
    if (entry.size === bytes.length && readFileBytes(target, MAX_BYTES).equals(bytes)) return;
    // A branch name can be reused. Keep every earlier version, even across a cleanup retry.
    const { name, ext } = parse(file);
    for (let n = 1; ; n++) {
      const previous = join(folder, `${name}.${n}${ext}`);
      if (lstatSync(previous, { throwIfNoEntry: false })) continue;
      renameSync(target, previous);
      break;
    }
  }
  replaceFile(folder, file, bytes);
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
  let folder: string | null = null;
  for (const name of FILES) {
    const path = join(source, name);
    const entry = inspect(path, name);
    if (!entry) continue;
    if (!entry.isFile()) {
      process.stderr.write(`note: skipped .wt/${name} because it is not a regular file.\n`);
      continue;
    }
    if (entry.size > MAX_BYTES) failed(name, "larger than 16 MiB");
    let bytes: Buffer;
    try {
      bytes = readFileBytes(path, MAX_BYTES);
    } catch (e) {
      failed(name, (e as NodeJS.ErrnoException).code ?? "expected a regular file of at most 16 MiB");
    }
    folder ??= archiveFolder(repo, branch);
    try {
      save(folder, name, bytes);
    } catch (e) {
      if (e instanceof WtError) throw e;
      failed(name, (e as NodeJS.ErrnoException).code ?? "could not save file");
    }
  }
  return folder;
}
