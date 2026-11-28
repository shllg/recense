import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { commands } from "./history.ts";
import { localBuildNote } from "./local-build.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import {
  approvedReview,
  commitFile,
  fakeCalls,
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

function writeManifest(folder: string, built?: string): void {
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "@shllg/recense", recenseLocalBuild: built }));
}

function fakeInstall(env: TestEnv, built?: string, kind: "npm" | "mise" = "npm"): string {
  const base = join(env.root, kind === "npm" ? "npm" : "data/mise/linked-installs/npm-shllg-recense-local");
  const folder = join(base, "lib/node_modules/@shllg/recense");
  const bin = join(folder, "bin/recense");
  mkdirSync(dirname(bin), { recursive: true });
  writeManifest(folder, built);
  writeFileSync(bin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  symlinkSync(bin, join(env.fakeBin, "recense"));
  return bin;
}

function expected(built: string, main: string, instruction: string): string {
  return `note: the installed recense is a local build of ${built.slice(0, 12)}, behind main at ${main.slice(0, 12)}. To make it current, the owner ${instruction}`;
}

const checkoutInstruction =
  "checks out main in the main checkout, freeing it from any linked worktree, and runs there: pnpm install:local --npm";

for (const kind of ["npm", "mise"] as const) {
  test(`a stale ${kind} build prints the command for that install`, (t) => {
    const { env, main, first, repo } = fixture(t);
    fakeInstall(env, first, kind);
    const tip = commitFile(main, "a.txt", "a\n");
    const install = kind === "npm" ? "pnpm install:local --npm" : "pnpm install:local";
    assert.equal(localBuildNote(repo), expected(first, tip, `runs: cd '${main}' && ${install}`));
  });
}

test("a release install prints no note", (t) => {
  const { env, repo } = fixture(t);
  fakeInstall(env);
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of current main prints no note", (t) => {
  const { env, repo, first } = fixture(t);
  fakeInstall(env, first);
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of an unknown commit prints no note", (t) => {
  const { env, repo } = fixture(t);
  fakeInstall(env, "a".repeat(40));
  assert.equal(localBuildNote(repo), undefined);
});

test("a build of a side branch prints no note", (t) => {
  const { env, main, repo } = fixture(t);
  gitIn(main, "switch", "-c", "side");
  fakeInstall(env, commitFile(main, "side.txt", "side\n"));
  gitIn(main, "switch", "main");
  assert.equal(localBuildNote(repo), undefined);
});

test("the note asks for a checkout when main is not checked out", (t) => {
  const { env, main, first, repo } = fixture(t);
  fakeInstall(env, first);
  const tip = commitFile(main, "a.txt", "a\n");
  gitIn(main, "switch", "-c", "side");
  assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
});

test("the note asks for a checkout when a linked worktree holds main", (t) => {
  const { env, main, first, repo } = fixture(t);
  fakeInstall(env, first);
  const tip = commitFile(main, "a.txt", "a\n");
  gitIn(main, "switch", "-c", "side");
  gitIn(main, "worktree", "add", join(env.root, "linked"), "main");
  assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
});

test("the note shell-quotes the main checkout path", (t) => {
  const { env, main, first, repo } = fixture(t, "it's main");
  fakeInstall(env, first);
  const tip = commitFile(main, "a.txt", "a\n");
  assert.equal(
    localBuildNote(repo),
    expected(first, tip, `runs: cd '${env.root}/it'\\''s main' && pnpm install:local --npm`),
  );
});

for (const char of ["\n", "\u007f", "\u0085", "\u200e", "\u2028", "\u2029"]) {
  test(`the note omits a main checkout path containing character ${char.charCodeAt(0)}`, (t) => {
    const { env, main, first, repo } = fixture(t, `repo${char}main`);
    fakeInstall(env, first);
    const tip = commitFile(main, "a.txt", "a\n");
    assert.equal(localBuildNote(repo), expected(first, tip, checkoutInstruction));
  });
}

function staleMiseShim(t: TestContext) {
  const { env, main, first, repo } = fixture(t);
  const bin = fakeInstall(env, first, "mise");
  const tip = commitFile(main, "a.txt", "a\n");
  installFake(env, "mise", [{ match: ["which", "recense"], stdout: `${bin}\n` }]);
  rmSync(join(env.fakeBin, "recense"));
  symlinkSync(join(env.fakeBin, "mise"), join(env.fakeBin, "recense"));
  return { env, main, repo, note: expected(first, tip, `runs: cd '${main}' && pnpm install:local`) };
}

test("a mise shim reports the build selected by mise which recense", (t) => {
  const { env, repo, note } = staleMiseShim(t);
  assert.equal(localBuildNote(repo), note);
  assert.deepEqual(fakeCalls(env, "mise"), [["which", "recense"]]);
});

for (const variable of ["RECENSE_HOME", "XDG_CONFIG_HOME"]) {
  test(`a mise shim reports a stale build when ${variable} is inside the main checkout`, (t) => {
    const { env, main, repo, note } = staleMiseShim(t);
    const folder = join(main, "settings");
    mkdirSync(folder);
    const previous = process.env[variable];
    try {
      process.env[variable] = folder;
      assert.equal(localBuildNote(repo), note);
      assert.deepEqual(fakeCalls(env, "mise"), [["which", "recense"]]);
    } finally {
      if (previous === undefined) delete process.env[variable];
      else process.env[variable] = previous;
    }
  });
}

test("a failed mise lookup prints no note", (t) => {
  const { env, repo } = fixture(t);
  installFake(env, "mise", [{ match: ["which", "recense"], code: 1 }]);
  symlinkSync(join(env.fakeBin, "mise"), join(env.fakeBin, "recense"));
  assert.equal(localBuildNote(repo), undefined);
  assert.deepEqual(fakeCalls(env, "mise"), [["which", "recense"]]);
});

for (const checkout of ["the main checkout", "a linked worktree with a newline in its path"]) {
  test(`a mise shim is never called when HOME is inside ${checkout}`, (t) => {
    const { env, main, repo } = fixture(t);
    installFake(env, "mise", []);
    symlinkSync(join(env.fakeBin, "mise"), join(env.fakeBin, "recense"));
    const root = checkout === "the main checkout" ? main : join(env.root, "linked\nworktree");
    if (root !== main) gitIn(main, "worktree", "add", "-b", "side", root);
    const home = join(root, "home");
    mkdirSync(home);
    process.env.HOME = home;
    assert.equal(localBuildNote(repo), undefined);
    assert.deepEqual(fakeCalls(env, "mise"), []);
  });
}

test("a package in a linked worktree with a newline in its path is ignored", (t) => {
  const { env, main, first, repo } = fixture(t);
  const bin = fakeInstall(env, first);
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
  fakeInstall(env, "--all");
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
  const bin = fakeInstall(env, first);
  const other = join(env.root, "other");
  gitIn(env.root, "clone", "--quiet", origin, other);
  const tip = commitFile(other, "a.txt", "a\n");
  gitIn(other, "push", "--quiet", "origin", "main");

  const stderr = `${expected(first, tip, `runs: cd '${main}' && pnpm install:local --npm`)}\n`;
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "fast-forwarded\n", stderr });
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "up-to-date\n", stderr });
  writeManifest(dirname(dirname(bin)), tip);
  assert.deepEqual(await capture("sync-main", repo), { code: undefined, stdout: "up-to-date\n", stderr: "" });
});

test("land prints the landed commit on stdout and the stale build note on stderr", async (t) => {
  const { env, main, first, repo } = fixture(t);
  const branch = "feat-a";
  const wt = setup(repo, { branch, busy: new Set<number>() }).path;
  const head = commitFile(wt, "a.txt", "a\n");
  installFakeRecense(env, head, [approvedReview(branch, head)]);
  writeManifest(env.root, first);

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
