import assert from "node:assert/strict";
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { commands } from "./history.ts";
import { localBuildNote } from "./local-build.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import {
  approvedReview,
  commitFile,
  fakeCalls,
  fixtureReviewDiff,
  gitIn,
  installFake,
  installFakeRecense,
  makeFixture,
  makeTestEnv,
  type TestEnv,
} from "./test-support.ts";
import { setup } from "./worktree.ts";

function fixture(t: TestContext, cloneName?: string) {
  const env = makeTestEnv({ ports: false });
  t.after(env.cleanup);
  const fx = makeFixture(env);
  const main = cloneName === undefined ? fx.main : join(env.root, cloneName);
  if (cloneName !== undefined) gitIn(env.root, "clone", "--quiet", fx.origin, main);
  return { ...fx, main, repo: resolveRepo(main), first: gitIn(main, "rev-parse", "main") };
}

function writeManifest(folder: string, repo: Repo | undefined, built?: string): void {
  const manifest = {
    name: "@shllg/recense",
    recenseLocalBuild: built,
    recenseLocalRepository: repo && realpathSync.native(repo.commonDir),
  };
  writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
}

function fakeInstall(env: TestEnv, repo: Repo | undefined, built?: string, kind: "npm" | "mise" = "npm"): string {
  const base = join(env.root, kind === "npm" ? "npm" : "data/mise/linked-installs/npm-shllg-recense-local");
  const folder = join(base, "lib/node_modules/@shllg/recense");
  const bin = join(folder, "bin/recense");
  mkdirSync(dirname(bin), { recursive: true });
  writeManifest(folder, repo, built);
  writeFileSync(bin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  symlinkSync(bin, join(env.fakeBin, "recense"));
  return bin;
}

function expected(built: string, main: string, instruction: string): string {
  return `note: the installed recense is a local build of ${built.slice(0, 12)}, behind main at ${main.slice(0, 12)}. To make it current, the owner ${instruction}`;
}

const checkoutInstruction =
  "frees main from any linked worktree, checks it out in the main checkout with a clean working tree, and runs there: pnpm install:local --npm";

for (const kind of ["npm", "mise"] as const) {
  test(`a stale ${kind} build prints the command for that install`, (t) => {
    const { env, main, first, repo } = fixture(t);
    fakeInstall(env, repo, first, kind);
    const tip = commitFile(main, "a.txt", "a\n");
    const install = kind === "npm" ? "pnpm install:local --npm" : "pnpm install:local";
    assert.equal(localBuildNote(repo), expected(first, tip, `runs: cd '${main}' && ${install}`));
  });
}

test("a release install prints no note", (t) => {
  const { env, repo } = fixture(t);
  fakeInstall(env, repo);
  assert.equal(localBuildNote(repo), undefined);
});

test("a stale build without a repository stamp prints no note", (t) => {
  const { env, main, repo, first } = fixture(t);
  fakeInstall(env, undefined, first);
  commitFile(main, "a.txt", "a\n");
  assert.equal(localBuildNote(repo), undefined);
});

test("a stale build from another clone of the same origin prints no note", (t) => {
  const { env, main, origin, repo, first } = fixture(t);
  const other = join(env.root, "other");
  gitIn(env.root, "clone", "--quiet", origin, other);
  fakeInstall(env, resolveRepo(other), first);
  commitFile(main, "a.txt", "a\n");
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of current main prints no note", (t) => {
  const { env, repo, first } = fixture(t);
  fakeInstall(env, repo, first);
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of an unknown commit prints no note", (t) => {
  const { env, repo } = fixture(t);
  fakeInstall(env, repo, "a".repeat(40));
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of a side branch prints no note", (t) => {
  const { env, main, repo } = fixture(t);
  gitIn(main, "switch", "-c", "side");
  fakeInstall(env, repo, commitFile(main, "side.txt", "side\n"));
  gitIn(main, "switch", "main");
  assert.equal(localBuildNote(repo), undefined);
});

test("the note asks for a checkout when main is not checked out", (t) => {
  const { env, main, first, repo } = fixture(t);
  fakeInstall(env, repo, first);
  const tip = commitFile(main, "a.txt", "a\n");
  gitIn(main, "switch", "-c", "side");
  assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
});

test("the note asks for a checkout when a linked worktree holds main", (t) => {
  const { env, main, first, repo } = fixture(t);
  fakeInstall(env, repo, first);
  const tip = commitFile(main, "a.txt", "a\n");
  gitIn(main, "switch", "-c", "side");
  gitIn(main, "worktree", "add", join(env.root, "linked"), "main");
  assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
});

for (const file of ["tracked.txt", "untracked.txt"]) {
  test(`the note asks for a clean checkout when ${file} has local changes`, (t) => {
    const { env, main, first, repo } = fixture(t);
    fakeInstall(env, repo, first);
    const tip = commitFile(main, "tracked.txt", "committed\n");
    writeFileSync(join(main, file), "local change\n");
    assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
  });
}

test("the note shell-quotes the main checkout path", (t) => {
  const { env, main, first, repo } = fixture(t, "it's main");
  fakeInstall(env, repo, first);
  const tip = commitFile(main, "a.txt", "a\n");
  assert.equal(
    localBuildNote(repo),
    expected(first, tip, `runs: cd '${env.root}/it'\\''s main' && pnpm install:local --npm`),
  );
});

for (const char of ["\n", "\u007f", "\u0085", "\u200e", "\u2028", "\u2029"]) {
  test(`the note omits a main checkout path containing character ${char.charCodeAt(0)}`, (t) => {
    const { env, main, first, repo } = fixture(t, `repo${char}main`);
    fakeInstall(env, repo, first);
    const tip = commitFile(main, "a.txt", "a\n");
    assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
  });
}

test("a mise shim prints no note and never runs mise", (t) => {
  const { env, main, first, repo } = fixture(t);
  const bin = fakeInstall(env, repo, first, "mise");
  commitFile(main, "a.txt", "a\n");
  installFake(env, "mise", [{ match: ["which", "recense"], stdout: `${bin}\n` }]);
  rmSync(join(env.fakeBin, "recense"));
  symlinkSync(join(env.fakeBin, "mise"), join(env.fakeBin, "recense"));
  assert.equal(localBuildNote(repo), undefined);
  assert.deepEqual(fakeCalls(env, "mise"), []);
});

test("a package in a linked worktree with a newline in its path is ignored", (t) => {
  const { env, main, first, repo } = fixture(t);
  const bin = fakeInstall(env, repo, first);
  commitFile(main, "a.txt", "a\n");
  const linked = join(env.root, "linked\nworktree");
  gitIn(main, "worktree", "add", "-b", "side", linked);
  const folder = dirname(dirname(bin));
  renameSync(folder, join(linked, "package"));
  symlinkSync(join(linked, "package"), folder);
  assert.equal(localBuildNote(repo), undefined);
});

test("no recense on PATH prints no note", (t) => {
  const { repo } = fixture(t);
  assert.equal(localBuildNote(repo), undefined);
});

test("a malformed build marker never reaches git", (t) => {
  const { env, main, repo } = fixture(t);
  fakeInstall(env, repo, "--all");
  rmSync(join(env.fakeBin, "git")); // Replace only the fixture symlink.
  installFake(env, "git", [
    { match: ["worktree", "list", "--porcelain", "-z"], stdout: `worktree ${main}\0branch refs/heads/main\0\0` },
  ]);
  assert.equal(localBuildNote(repo), undefined);
  const calls = fakeCalls(env, "git");
  assert.ok(calls.length > 0);
  assert.ok(calls.every((args) => args.includes("worktree") && !args.includes("--all")));
});

async function capture(name: "sync-main" | "land", repo: Repo, args: string[] = []) {
  const command = commands[name];
  assert.ok(command);
  const writeOut = process.stdout.write;
  const writeErr = process.stderr.write;
  let stdout = "";
  let stderr = "";
  try {
    process.stdout.write = (chunk) => {
      stdout += chunk;
      return true;
    };
    process.stderr.write = (chunk) => {
      stderr += chunk;
      return true;
    };
    const code = await command({ repo, args });
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
}

test("sync-main reports a stale build after each success until the build is current", async (t) => {
  const { env, main, origin, first, repo } = fixture(t);
  const bin = fakeInstall(env, repo, first);
  const other = join(env.root, "other");
  gitIn(env.root, "clone", "--quiet", origin, other);
  const tip = commitFile(other, "a.txt", "a\n");
  gitIn(other, "push", "--quiet", "origin", "main");

  const stderr = `${expected(first, tip, `runs: cd '${main}' && pnpm install:local --npm`)}\n`;
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "fast-forwarded\n", stderr });
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "up-to-date\n", stderr });
  writeManifest(dirname(dirname(bin)), repo, tip);
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "up-to-date\n", stderr: "" });
});

test("land prints the landed commit on stdout and the stale build note on stderr", async (t) => {
  const { env, main, first, repo } = fixture(t);
  const branch = "feat-a";
  const wt = setup(repo, { branch, busy: new Set<number>() }).path;
  const head = commitFile(wt, "a.txt", "a\n");
  installFakeRecense(env, head, [approvedReview(branch, head, fixtureReviewDiff(wt, "main", head))]);
  writeManifest(env.root, repo, first);

  const result = await capture("land", resolveRepo(wt), [
    "--match-head",
    head,
    "--subject",
    "feat: a",
    "--body",
    "Body.",
  ]);
  const tip = gitIn(main, "rev-parse", "main");
  assert.equal(result.code, undefined);
  assert.ok(result.stdout.endsWith(`landed ${tip}\n`));
  assert.equal(result.stderr, `${expected(first, tip, `runs: cd '${main}' && pnpm install:local --npm`)}\n`);
});
