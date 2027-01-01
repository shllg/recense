import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readRegistry, withRegistry } from "./registry.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import { reviewRoot, setup } from "./setup.ts";
import { terminal } from "./terminal.ts";
import { gitIn, makeFixture, makeTestEnv, runWt, type TestEnv } from "./test-support.ts";
import { WtError } from "./validate.ts";
import { cleanup } from "./worktree.ts";

const branch = "fix/selection";
const options = { target: branch, closeWorkspace: false, discard: false };

async function scenario(
  fn: (ctx: { env: TestEnv; repo: Repo; path: string; source: string; folder: string }) => void | Promise<void>,
): Promise<void> {
  const env = makeTestEnv();
  try {
    const fx = makeFixture(env, { withBin: true });
    const repo = resolveRepo(fx.main);
    const { path } = setup(repo, { branch });
    const folder = join(fx.main, ".wt", "ledger", "archive", "fix--selection");
    await fn({ env, repo, path, source: join(path, ".wt"), folder });
  } finally {
    env.cleanup();
  }
}

function runCleanup(repo: Repo) {
  return runWt(join(repo.mainRoot, "bin", "wt"), ["cleanup", branch], { cwd: repo.mainRoot });
}

test("cleanup archives only the six review files with private modes and unchanged bytes", () =>
  scenario(async ({ repo, path, source, folder }) => {
    const names = [
      "issue.md",
      "bundle.json",
      "review-log.md",
      "review-findings.json",
      "decisions.md",
      "bundle-reason.md",
    ];
    const bytes = (name: string) => Buffer.concat([Buffer.from(name), Buffer.from([0, 0xff, 13, 10])]);
    for (const name of names) writeFileSync(join(source, name), bytes(name));
    for (const name of ["issue.json", ".env", "other.md", "review-log.1.md"]) writeFileSync(join(source, name), "");
    for (const dir of ["home", "review", "ui", "review-media"]) {
      mkdirSync(join(source, dir), { recursive: true });
      writeFileSync(join(source, dir, "issue.md"), "nested");
    }
    const result = await runCleanup(repo);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.split("\n").includes(`Archived the review record in ${folder}.`));
    assert.equal(existsSync(path), false);
    assert.deepEqual(readdirSync(folder).sort(), names.sort());
    for (const dir of [".wt", ".wt/ledger", ".wt/ledger/archive", ".wt/ledger/archive/fix--selection"]) {
      assert.equal(statSync(join(repo.mainRoot, dir)).mode & 0o777, 0o700, dir);
    }
    for (const name of names) {
      assert.equal(statSync(join(folder, name)).mode & 0o777, 0o600, name);
      assert.deepEqual(readFileSync(join(folder, name)), bytes(name));
    }
  }));

test("cleanup notes each symlink, folder and FIFO and still copies regular files", () =>
  scenario(async ({ env, repo, source, folder }) => {
    symlinkSync("worktree.json", join(source, "issue.md"));
    mkdirSync(join(source, "bundle.json"));
    execFileSync("mkfifo", [join(source, "review-findings.json")], { env: { PATH: env.realPath } });
    writeFileSync(join(source, "decisions.md"), "keep");
    const result = await runCleanup(repo);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.stderr.trimEnd().split("\n"), [
      "note: skipped .wt/issue.md because it is not a regular file.",
      "note: skipped .wt/bundle.json because it is not a regular file.",
      "note: skipped .wt/review-findings.json because it is not a regular file.",
    ]);
    assert.deepEqual(readdirSync(folder), ["decisions.md"]);
  }));

test("cleanup with no review files ignores an odd main .wt and creates no archive", () =>
  scenario(async ({ env, repo, path }) => {
    const outside = join(env.root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(repo.mainRoot, ".wt"));
    const result = await runCleanup(repo);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /Archived/);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(existsSync(path), false);
  }));

test("cleanup silently skips a missing worktree .wt", () =>
  scenario(async ({ repo, source }) => {
    rmSync(source, { recursive: true });
    const result = await runCleanup(repo);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /Archived/);
    assert.equal(existsSync(join(repo.mainRoot, ".wt")), false);
  }));

test("cleanup never descends into a symlinked worktree .wt", (t) =>
  scenario(({ env, repo, source }) => {
    const outside = join(env.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "issue.md"), "outside");
    rmSync(source, { recursive: true });
    symlinkSync(outside, source);
    t.mock.method(terminal, "isTTY", () => true);
    t.mock.method(terminal, "readLine", () => branch);
    const stderr = t.mock.method(process.stderr, "write", () => true);
    cleanup(repo, { ...options, discard: true });
    assert.equal(stderr.mock.callCount(), 1);
    assert.match(String(stderr.mock.calls[0]?.arguments[0]), /^note: .*\.wt .*not a real folder/);
    assert.equal(existsSync(join(repo.mainRoot, ".wt")), false);
    assert.equal(readFileSync(join(outside, "issue.md"), "utf8"), "outside");
  }));

for (const [problem, reason] of [
  ["symlinked ledger", /ledger .*not a real folder/],
  ["symlinked branch folder", /fix--selection .*not a real folder/],
  ["symlinked file", /review-log\.md .*not a regular file/],
  ["oversized source", /review-log\.md .*16 MiB/],
] as const) {
  test(`cleanup keeps the worktree, registration, branch and review after a failed archive (${problem})`, () =>
    scenario(async ({ env, repo, path, source, folder }) => {
      const review = join(reviewRoot(repo, branch), "review.abc");
      mkdirSync(review, { recursive: true });
      const log = join(source, "review-log.md");
      writeFileSync(log, "record");
      const outside = join(env.root, "outside");
      mkdirSync(outside);
      const ledger = join(repo.mainRoot, ".wt", "ledger");
      if (problem === "symlinked ledger") symlinkSync(outside, ledger);
      if (problem === "symlinked branch folder") {
        mkdirSync(join(ledger, "archive"), { recursive: true });
        symlinkSync(outside, folder);
      }
      if (problem === "symlinked file") {
        mkdirSync(folder, { recursive: true });
        symlinkSync(join(outside, "other"), join(folder, "review-log.md"));
      }
      if (problem === "oversized source") truncateSync(log, 16 * 1024 * 1024 + 1);
      const before = readRegistry(repo);
      const head = gitIn(path, "rev-parse", "HEAD");
      const result = await runCleanup(repo);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, reason);
      assert.match(result.stderr.trim(), /Nothing was removed\.$/);
      assert.doesNotMatch(result.stdout, /Archived/);
      assert.ok(existsSync(log));
      assert.deepEqual(readRegistry(repo), before);
      assert.equal(gitIn(repo.mainRoot, "rev-parse", `refs/heads/${branch}`), head);
      assert.ok(existsSync(review));
      assert.deepEqual(readdirSync(outside), []);
    }));
}

test("a refused branch cannot name an archive folder and stays out of the error", () =>
  scenario(({ repo, path, source }) => {
    const refused = "Uppercase";
    gitIn(path, "branch", "-m", refused);
    withRegistry(repo, (registry) => {
      const entry = registry.worktrees[branch];
      assert.ok(entry);
      registry.worktrees[refused] = entry;
      delete registry.worktrees[branch];
    });
    writeFileSync(join(source, "issue.md"), "keep");
    assert.throws(() => cleanup(repo, { ...options, target: refused }), {
      code: 1,
      message: "Could not archive the review folder (invalid branch name). Nothing was removed.",
    });
    assert.ok(existsSync(source));
    assert.equal(existsSync(join(repo.mainRoot, ".wt")), false);
  }));

test("retrying cleanup after git refused removal leaves an identical archive file alone", () =>
  scenario(async ({ repo, path, source, folder }) => {
    writeFileSync(join(source, "review-log.md"), "unchanged");
    gitIn(repo.mainRoot, "worktree", "lock", path);
    const first = await runCleanup(repo);
    assert.equal(first.code, 1);
    assert.doesNotMatch(first.stdout, /Archived/);
    const file = join(folder, "review-log.md");
    const before = statSync(file);
    gitIn(repo.mainRoot, "worktree", "unlock", path);
    const next = await runCleanup(repo);
    assert.equal(next.code, 0, next.stderr);
    assert.ok(next.stdout.split("\n").includes(`Archived the review record in ${folder}.`));
    assert.deepEqual(readdirSync(folder), ["review-log.md"]);
    assert.equal(statSync(file).ino, before.ino);
    assert.equal(statSync(file).mtimeMs, before.mtimeMs);
  }));

test("reusing a branch keeps each distinct review log at the first free number", () =>
  scenario(({ repo, source, folder }) => {
    for (const text of ["first", "later", "third"]) {
      if (text !== "first") setup(repo, { branch });
      writeFileSync(join(source, "review-log.md"), text);
      cleanup(repo, options);
    }
    assert.deepEqual(readdirSync(folder).sort(), ["review-log.1.md", "review-log.2.md", "review-log.md"]);
    assert.equal(readFileSync(join(folder, "review-log.1.md"), "utf8"), "first");
    assert.equal(readFileSync(join(folder, "review-log.2.md"), "utf8"), "later");
    assert.equal(readFileSync(join(folder, "review-log.md"), "utf8"), "third");
  }));

test("cleanup archives discarded work only after the guard and confirmation", (t) =>
  scenario(({ repo, path, source, folder }) => {
    writeFileSync(join(path, "dirty.md"), "unfinished");
    writeFileSync(join(source, "issue.md"), "keep");
    assert.throws(() => cleanup(repo, options), WtError);
    assert.equal(existsSync(folder), false);
    t.mock.method(terminal, "isTTY", () => true);
    let answer = "wrong";
    t.mock.method(terminal, "readLine", () => answer);
    assert.throws(() => cleanup(repo, { ...options, discard: true }), /Not confirmed/);
    assert.equal(existsSync(folder), false);
    answer = branch;
    cleanup(repo, { ...options, discard: true });
    assert.equal(existsSync(path), false);
    assert.equal(readFileSync(join(folder, "issue.md"), "utf8"), "keep");
  }));
