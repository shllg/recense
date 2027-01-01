import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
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
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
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
  fn: (ctx: {
    env: TestEnv;
    repo: Repo;
    path: string;
    source: string;
    folder: string;
    run: string;
  }) => void | Promise<void>,
): Promise<void> {
  const env = makeTestEnv();
  try {
    const fx = makeFixture(env, { withBin: true });
    const repo = resolveRepo(fx.main);
    const { path } = setup(repo, { branch });
    const folder = join(fx.main, ".wt", "ledger", "archive", "fix%2Fselection");
    await fn({ env, repo, path, source: join(path, ".wt"), folder, run: join(folder, "run-1") });
  } finally {
    env.cleanup();
  }
}

function runCleanup(repo: Repo) {
  return runWt(join(repo.mainRoot, "bin", "wt"), ["cleanup", branch], { cwd: repo.mainRoot });
}

test("cleanup archives only the six review files with private modes and unchanged bytes", () =>
  scenario(async ({ repo, path, source, folder, run }) => {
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
    assert.ok(result.stdout.split("\n").includes(`Archived the review record in ${run}.`));
    assert.equal(existsSync(path), false);
    assert.deepEqual(readdirSync(folder), ["run-1"]);
    assert.deepEqual(readdirSync(run).sort(), names.sort());
    const wt = join(repo.mainRoot, ".wt");
    for (const dir of [wt, join(wt, "ledger"), dirname(folder), folder, run]) {
      assert.equal(statSync(dir).mode & 0o777, 0o700, dir);
    }
    for (const name of names) {
      assert.equal(statSync(join(run, name)).mode & 0o777, 0o600, name);
      assert.deepEqual(readFileSync(join(run, name)), bytes(name));
    }
  }));

test("cleanup notes each symlink, folder and FIFO and still copies regular files", () =>
  scenario(async ({ env, repo, source, run }) => {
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
    assert.deepEqual(readdirSync(run), ["decisions.md"]);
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
  ["symlinked branch folder", /fix%2Fselection .*not a real folder/],
  ["symlinked earlier run", /run-1 .*not a real folder/],
  ["symlinked file", /review-log\.md .*not a regular file/],
  ["extra directory in latest run", /not a regular file/],
  ["oversized source", /review-log\.md .*16 MiB/],
] as const) {
  test(`cleanup keeps the worktree, registration, branch and review after a failed archive (${problem})`, () =>
    scenario(async ({ env, repo, path, source, folder, run }) => {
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
      if (problem === "symlinked earlier run") {
        mkdirSync(join(folder, "run-2"), { recursive: true });
        symlinkSync(outside, run);
      }
      if (problem === "symlinked file") {
        mkdirSync(run, { recursive: true });
        symlinkSync(join(outside, "other"), join(run, "review-log.md"));
      }
      if (problem === "extra directory in latest run") {
        mkdirSync(join(run, "extra"), { recursive: true });
        writeFileSync(join(run, "review-log.md"), "different");
      }
      if (problem === "oversized source") {
        writeFileSync(join(source, "issue.md"), "read first");
        truncateSync(log, 16 * 1024 * 1024 + 1);
      }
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
      if (problem === "oversized source") assert.equal(existsSync(ledger), false);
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

test("retrying cleanup after git refused removal leaves an identical run untouched", () =>
  scenario(async ({ repo, path, source, folder, run }) => {
    writeFileSync(join(source, "review-log.md"), "unchanged");
    gitIn(repo.mainRoot, "worktree", "lock", path);
    const first = await runCleanup(repo);
    assert.equal(first.code, 1);
    assert.doesNotMatch(first.stdout, /Archived/);
    const file = join(run, "review-log.md");
    const before = statSync(file);
    const folderTime = statSync(folder).mtimeMs;
    gitIn(repo.mainRoot, "worktree", "unlock", path);
    const next = await runCleanup(repo);
    assert.equal(next.code, 0, next.stderr);
    assert.ok(next.stdout.split("\n").includes(`Archived the review record in ${run}.`));
    assert.deepEqual(readdirSync(folder), ["run-1"]);
    assert.equal(statSync(folder).mtimeMs, folderTime);
    assert.deepEqual(readdirSync(run), ["review-log.md"]);
    assert.equal(statSync(file).ino, before.ino);
    assert.equal(statSync(file).mtimeMs, before.mtimeMs);
  }));

test("a changed file on retry saves a second complete run", () =>
  scenario(async ({ repo, path, source, folder, run }) => {
    writeFileSync(join(source, "issue.md"), "unchanged");
    writeFileSync(join(source, "review-log.md"), "first");
    gitIn(repo.mainRoot, "worktree", "lock", path);
    const first = await runCleanup(repo);
    assert.equal(first.code, 1);
    gitIn(repo.mainRoot, "worktree", "unlock", path);
    writeFileSync(join(source, "review-log.md"), "later");
    const next = await runCleanup(repo);
    assert.equal(next.code, 0, next.stderr);
    const second = join(folder, "run-2");
    assert.ok(next.stdout.split("\n").includes(`Archived the review record in ${second}.`));
    assert.deepEqual(readdirSync(folder).sort(), ["run-1", "run-2"]);
    for (const dir of [run, second]) {
      assert.deepEqual(readdirSync(dir).sort(), ["issue.md", "review-log.md"]);
      assert.equal(readFileSync(join(dir, "issue.md"), "utf8"), "unchanged");
    }
    assert.equal(readFileSync(join(run, "review-log.md"), "utf8"), "first");
    assert.equal(readFileSync(join(second, "review-log.md"), "utf8"), "later");
  }));

test("reusing a branch keeps files missing from the new run only in the first run", () =>
  scenario(({ repo, source, folder, run }) => {
    writeFileSync(join(source, "issue.md"), "first issue");
    writeFileSync(join(source, "decisions.md"), "first decision");
    writeFileSync(join(source, "review-log.md"), "same log");
    cleanup(repo, options);
    const next = setup(repo, { branch });
    writeFileSync(join(next.path, ".wt", "review-log.md"), "same log");
    cleanup(repo, options);
    const second = join(folder, "run-2");
    assert.deepEqual(readdirSync(folder).sort(), ["run-1", "run-2"]);
    assert.deepEqual(readdirSync(run).sort(), ["decisions.md", "issue.md", "review-log.md"]);
    assert.deepEqual(readdirSync(second), ["review-log.md"]);
    assert.equal(readFileSync(join(run, "issue.md"), "utf8"), "first issue");
    assert.equal(readFileSync(join(run, "decisions.md"), "utf8"), "first decision");
    for (const dir of [run, second]) assert.equal(readFileSync(join(dir, "review-log.md"), "utf8"), "same log");
  }));

test("branches with the same worktree directory name have separate archives", () =>
  scenario(({ repo, source, folder, run }) => {
    writeFileSync(join(source, "issue.md"), "slash");
    cleanup(repo, options);
    const other = "fix--selection";
    const next = setup(repo, { branch: other });
    writeFileSync(join(next.path, ".wt", "issue.md"), "dashes");
    cleanup(repo, { ...options, target: other });
    const archive = dirname(folder);
    assert.deepEqual(readdirSync(archive).sort(), ["fix%2Fselection", other]);
    assert.equal(readFileSync(join(run, "issue.md"), "utf8"), "slash");
    assert.equal(readFileSync(join(archive, other, "run-1", "issue.md"), "utf8"), "dashes");
  }));

test("cleanup compares only the highest numbered run and leaves gaps alone", () =>
  scenario(({ repo, source, folder }) => {
    for (const dir of ["run-2", "run-10"]) mkdirSync(join(folder, dir), { recursive: true });
    writeFileSync(join(folder, "run-2", "issue.md"), "same");
    writeFileSync(join(folder, "run-10", "decisions.md"), "same");
    writeFileSync(join(source, "issue.md"), "same");
    cleanup(repo, options);
    assert.deepEqual(readdirSync(folder).sort(), ["run-10", "run-11", "run-2"]);
    assert.equal(readFileSync(join(folder, "run-11", "issue.md"), "utf8"), "same");
  }));

test("a failure on the second write removes the temporary folder and keeps the worktree", (t) =>
  scenario(({ repo, path, source, folder }) => {
    for (const name of ["issue.md", "review-log.md", "decisions.md"]) writeFileSync(join(source, name), name);
    const review = join(reviewRoot(repo, branch), "review.abc");
    mkdirSync(review, { recursive: true });
    const before = readRegistry(repo);
    const head = gitIn(path, "rev-parse", "HEAD");
    const write = fs.writeFileSync;
    let writes = 0;
    const spy = t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
      const [file] = args;
      if (typeof file === "string" && dirname(dirname(file)) === folder && ++writes === 2) {
        assert.match(dirname(file), /\/\.[^/]+$/);
        assert.equal(readdirSync(dirname(file)).length, 1);
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      }
      write(...args);
    });
    syncBuiltinESMExports();
    try {
      assert.throws(() => cleanup(repo, options), { code: 1, message: /ENOSPC.*Nothing was removed\.$/ });
    } finally {
      spy.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(writes, 2);
    assert.deepEqual(readdirSync(folder), []);
    assert.ok(existsSync(join(source, "issue.md")));
    assert.deepEqual(readRegistry(repo), before);
    assert.equal(gitIn(repo.mainRoot, "rev-parse", `refs/heads/${branch}`), head);
    assert.ok(existsSync(review));
  }));

test("cleanup archives discarded work only after the guard and confirmation", (t) =>
  scenario(({ repo, path, source, folder, run }) => {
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
    assert.equal(readFileSync(join(run, "issue.md"), "utf8"), "keep");
  }));
