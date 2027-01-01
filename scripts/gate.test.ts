import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { mainMergeBase } from "./check-bundle.ts";
import { boxExcludes, boxSkipReason, canRecord, classifyCheckout, commandPlan, covers, parseArgs, validSha, refusalStep, writeHeadPack } from "./gate.ts";

test("gate arguments default to full and distinguish the public and internal modes", () => {
  assert.deepEqual(parseArgs([]), { mode: "full", force: false, help: false });
  assert.deepEqual(parseArgs(["--force", "--quick"]), { mode: "quick", force: true, help: false });
  assert.deepEqual(parseArgs(["--heavy"]), { mode: "heavy", force: false, help: false });
  assert(parseArgs(["--help"]).help);
  assert.deepEqual(parseArgs(["--heavy", "--quick"]), { mode: "heavy", force: false, help: false, quick: true });
  for (const args of [["--other"], ["quick"], ["--heavy", "--force"]])
    assert.throws(() => parseArgs(args), /Usage: pnpm gate/);
});

test("full keeps static here and dispatches one command with the exact selection and override", () => {
  const harness = ["scripts/box.test.ts", "scripts/gate.test.ts"];
  const steps = commandPlan("full", { harness, workers: "40%" });
  assert.deepEqual(steps.map((step) => step.argv), [["pnpm", "verify:static"], ["bin/box", "--check"],
    ["bin/box", "env", `RECENSE_HARNESS=${harness.join(",")}`, "RECENSE_TEST_WORKERS=40%", "node", "scripts/gate.ts", "--heavy"]]);
  assert.deepEqual(commandPlan("full", { harness: "all", boxHead: head }).at(-1)?.argv,
    ["bin/box", "env", `RECENSE_GATE_HEAD=${head}`, "RECENSE_HARNESS=all", "node", "scripts/gate.ts", "--heavy"]);
});

test("a gate head must be a full hexadecimal SHA-1 or SHA-256 id", () => {
  for (const id of ["aB01".repeat(10), "F".repeat(64)]) assert(validSha(id));
  for (const id of [undefined, "", "HEAD", "a".repeat(39), "b".repeat(41), "c".repeat(63), "d".repeat(65),
    "x".repeat(40), ` ${head}`, `${head}\n`]) assert(!validSha(id));
});

test("heavy installs before the verify steps on both fresh and previously indexed copies", () => {
  const stages = ["verify:test", "verify:build", "verify:harness"].map((name) => ["pnpm", name]);
  assert.deepEqual(commandPlan("heavy", { checkout: "worktree" }).map((step) => step.argv), stages);
  for (const checkout of ["plain", "snapshot"] as const) {
    assert.deepEqual(commandPlan("heavy", { checkout }).map((step) => step.argv),
      [["pnpm", "install", "--frozen-lockfile", "--prefer-offline"], ...stages]);
  }
});

test("heavy uses every core on a box copy unless the caller chose, and keeps the default elsewhere", () => {
  const workers = (checkout: "worktree" | "plain" | "snapshot", chosen?: string) =>
    commandPlan("heavy", { checkout, workers: chosen }).filter((step) => step.argv[1] !== "install").map((step) => step.env);
  for (const checkout of ["plain", "snapshot"] as const) {
    assert.deepEqual(workers(checkout), Array(3).fill({ RECENSE_TEST_WORKERS: "100%" }));
    assert.deepEqual(workers(checkout, "3"), Array(3).fill(undefined));
  }
  assert.deepEqual(workers("worktree"), Array(3).fill(undefined));
});

test("heavy classifies plain directories, real repositories, gitfiles and gate-owned snapshots", () => {
  const localGitDir = "/copy/.git";
  const plain = { localGitDir, dotGit: "missing", marker: "missing" } as const;
  const repo = { ...plain, gitDir: localGitDir, dotGit: "directory" } as const;
  assert.equal(classifyCheckout(plain), "plain");
  assert.equal(classifyCheckout(repo), "worktree");
  assert.equal(classifyCheckout({ ...repo, dotGit: "file", gitDir: "/main/.git/worktrees/linked" }), "worktree");
  assert.equal(classifyCheckout({ ...plain, gitDir: "/parent/.git" }), "worktree");
  assert.equal(classifyCheckout({ ...repo, marker: "file" }), "snapshot");
  assert.equal(classifyCheckout({ ...repo, marker: "file", gitDir: undefined }), "snapshot");
  for (const dotGit of ["directory", "file", "other"] as const) {
    assert.throws(() => classifyCheckout({ ...plain, dotGit }), /existing .git entry/);
    assert.throws(() => classifyCheckout({ ...repo, dotGit, gitDir: "/other/.git", marker: "file" }), /own .git/);
  }
  assert.throws(() => classifyCheckout({ ...plain, gitDir: "/parent/.git", marker: "file" }), /own .git/);
  assert.throws(() => classifyCheckout({ ...repo, gitDir: "/other/.git" }), /existing .git entry/);
  for (const marker of ["other", "directory"] as const) {
    assert.throws(() => classifyCheckout({ ...repo, marker }), /regular marker/);
  }
});

test("quick keeps static here and dispatches its tests with the base Vitest compares with", () => {
  const harness = ["scripts/box.test.ts"];
  for (const base of [undefined, "abc1234"]) {
    const steps = commandPlan("quick", { base, harness });
    assert.deepEqual(steps.map((step) => step.argv), [["pnpm", "verify:static"], ["pnpm", "check:budget"],
      ["bin/box", "--check"], ["bin/box", "env", `RECENSE_HARNESS=${harness[0]}`,
        ...(base ? [`RECENSE_GATE_CHANGED=${base}`] : []), "node", "scripts/gate.ts", "--heavy", "--quick"]]);
    assert.deepEqual(commandPlan("heavy", { checkout: "worktree", quick: true, base }).map((step) => step.argv),
      [["pnpm", "exec", "vitest", "run", ...(base ? [`--changed=${base}`] : [])], ["pnpm", "verify:harness"]]);
  }
});

const head = "1".repeat(40), tree = "2".repeat(40);
const before = { head, tree, clean: true };
const stamp = "2026-01-01T00:00:00.000Z";
const receipt = { version: 1, mode: "full", head, tree, base: head, startedAt: stamp, endedAt: stamp, harness: "all" };

test("reusable receipts match clean tree content and cover the requested mode", () => {
  for (const mode of ["full", "quick"] as const) {
    assert(!covers(receipt, { ...before, head: "3".repeat(40) }, mode, false, ["scripts/box.test.ts"], head));
    assert(!covers(receipt, before, mode, true, "all", head));
    assert(!covers(receipt, { ...before, clean: false }, mode, false, ["scripts/box.test.ts"], head));
    assert(!covers(receipt, { ...before, tree: "4".repeat(40) }, mode, false, ["scripts/box.test.ts"], head));
  }
  assert(covers(receipt, before, "full", false, "all", head));
  assert(!covers({ ...receipt, harness: ["scripts/box.test.ts"] }, before, "full", false, "all", head));
  assert(!covers({ ...receipt, mode: "quick" }, before, "full", false, ["scripts/box.test.ts"], head));
  assert(covers({ ...receipt, mode: "quick", harness: ["scripts/box.test.ts"] }, before, "quick", false, ["scripts/box.test.ts"], head));
  assert.equal(covers(receipt, before, "full", false, "all", tree), false);
  assert.equal(covers(receipt, before, "full", false, "all", null), false);
  assert(covers({ ...receipt, base: null }, before, "full", false, "all", null));
  assert(!covers({ ...receipt, base: undefined }, before, "full", false, "all", null));
  for (const invalid of [null, {}, { ...receipt, version: 2 }, { ...receipt, head: "" }, { ...receipt, mode: "other" },
    { ...receipt, startedAt: 8 }, { ...receipt, endedAt: "invalid" }, { ...receipt, harness: ["nope"] }])
    assert(!covers(invalid, before, "quick", false, ["scripts/box.test.ts"], head));
});

test("write receipts only for a tree that was clean at both ends and stayed on the same content", () => {
  assert(canRecord(before, before));
  assert(!canRecord(undefined, before));
  assert(!canRecord(before, undefined));
  assert(!canRecord({ ...before, clean: false }, before));
  assert(!canRecord(before, { ...before, clean: false }));
  assert(!canRecord(before, { ...before, head: "3".repeat(40) }));
  assert(!canRecord(before, { ...before, tree: "3".repeat(40) }));
});

function fixture(t: TestContext, { realGit = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "recense-gate-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  if (!realGit) writeFileSync(join(bin, "git"), `#!/bin/sh
if [ "$1 $2 $3 $4" = "-c core.fsmonitor=false -c core.untrackedCache=false" ]; then
  shift 4
  case "$1 $2" in
    "ls-files -v") printf 'H tracked\\0'; exit 0;;
    "status --porcelain") [ ! -f dirty ] || echo ' M test'; exit 0;;
  esac
fi
case "$1 $2" in
  "rev-parse HEAD") if [ -f moved ]; then echo ${"3".repeat(40)}; else echo ${head}; fi;;
  "rev-parse ${head}^{tree}") if [ -f changed-tree ]; then echo ${head}; else echo ${tree}; fi;;
  "rev-parse --is-inside-work-tree")
    printf 'true\\n%s/.git\\n' "$PWD";;
  "for-each-ref "*) echo refs/heads/main;;
  "merge-base HEAD") echo "\${BASE_ID:-${head}}";;
  "diff --name-only") printf 'README.md\\0';;
  "ls-files --others") ;;
  *) exit 1;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "pnpm"), `#!/bin/sh
echo "$* $RECENSE_HARNESS" >> steps
if [ "$1" = "$FAIL" ]; then printf '%s' "$PARTIAL_OUTPUT"; exit 41; fi
if [ "$1" = "$DIRTY_STEP" ]; then : > dirty; fi
if [ "$1" = "$MOVE_STEP" ]; then : > moved; fi
if [ "$1" = "$COMMIT_STEP" ]; then git -c user.name=Fixture -c user.email=fixture@example.test -c commit.gpgsign=false commit -q --allow-empty -m moved; fi
if [ "$1" = "$TREE_STEP" ]; then : > changed-tree; fi
if [ "\${RECENSE_GATE_NONCE+x}" = x ]; then exit 56; fi
`, { mode: 0o755 });
  if (!realGit) {
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync("/usr/bin/env", join(bin, "env"));
    symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(cwd, "scripts"), "dir");
    writeFileSync(join(bin, "box"), '#!/bin/sh\nif [ "$1" = --check ]; then exit 1; fi\nexec "$@"\n', { mode: 0o755 });
  }
  const env = {
    ...(realGit ? {
      PATH: [bin, process.env.PATH].join(delimiter), HOME: cwd,
      GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: tmpdir(),
    } : { PATH: bin, HOME: cwd }),
    ...(process.env.NODE_COMPILE_CACHE === undefined ? {} : { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }),
  };
  const gitBytes = (...args: string[]) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  return {
    cwd, env, receiptPath: join(cwd, ".wt/gate.json"),
    gitBytes, git: (...args: string[]) => gitBytes(...args).toString("utf8"),
    steps: () => readFileSync(join(cwd, "steps"), "utf8").trimEnd().split("\n"),
    run: (args: string[], extraEnv = {}) => {
      const script = fileURLToPath(new URL("./gate.ts", import.meta.url));
      const child = spawnSync("/bin/sh", ["-c", 'exec "$@" >stdout 2>stderr', "sh", process.execPath, script, ...args], {
        cwd, env: { ...env, ...extraEnv }, stdio: "ignore",
      });
      assert.ifError(child.error);
      return { status: child.status, stdout: readFileSync(join(cwd, "stdout"), "utf8"),
        stderr: readFileSync(join(cwd, "stderr"), "utf8") };
    },
  };
}

test("the gate environment forwards the compile cache only when present", (t) => {
  for (const realGit of [false, true]) {
    const { env } = fixture(t, { realGit });
    assert.equal(Object.hasOwn(env, "NODE_COMPILE_CACHE"), Object.hasOwn(process.env, "NODE_COMPILE_CACHE"));
    assert.equal(env.NODE_COMPILE_CACHE, process.env.NODE_COMPILE_CACHE);
  }
});

test("quick writes a receipt, uses it on a clean tree and ignores it when forced or malformed", (t) => {
  const gate = fixture(t);
  const first = gate.run(["--quick"]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout.trimEnd(), /gate: green quick 1111111 in \d+m\d+s$/);
  assert.deepEqual(gate.steps(), ["verify:static ", "check:budget ", `exec vitest run --changed=${head} bin/lib/wt/hygiene.test.ts,scripts/polling-waits.test.ts`,
    "verify:harness bin/lib/wt/hygiene.test.ts,scripts/polling-waits.test.ts"]);
  const cached = JSON.parse(readFileSync(gate.receiptPath, "utf8"));
  assert(covers(cached, before, "quick", false, cached.harness, head));
  assert.deepEqual(cached.harness, ["bin/lib/wt/hygiene.test.ts", "scripts/polling-waits.test.ts"]);
  assert.match(gate.run(["--quick"]).stdout, /green on record for tree 2222222 \(quick, /);
  assert.equal(gate.steps().length, 4);
  assert.equal(gate.run(["--quick", "--force"]).status, 0);
  writeFileSync(gate.receiptPath, "{");
  assert.equal(gate.run(["--quick"]).status, 0);
  assert.equal(gate.steps().length, 12);
});

test("the full gate dispatches heavy once and a scoped receipt cannot satisfy a request for all files", (t) => {
  const gate = fixture(t);
  const bin = join(gate.cwd, "bin");
  writeFileSync(join(bin, "box"), `#!/bin/sh
if [ "$1" = --check ]; then exit 1; fi
echo dispatched >> boxes
printf '%s\\n' "$@" > local-argv
printf '%s' "\${RECENSE_GATE_HEAD-unset}" > inherited-head
exec "$@"
`, { mode: 0o755 });
  assert.equal(gate.run([], { RECENSE_GATE_HEAD: "stale" }).status, 0);
  const scoped = "bin/lib/wt/hygiene.test.ts,scripts/polling-waits.test.ts";
  assert.equal(readFileSync(join(gate.cwd, "inherited-head"), "utf8"), "unset");
  const argv = readFileSync(join(gate.cwd, "local-argv"), "utf8").trimEnd().split("\n");
  assert.match(argv[1]!, /^RECENSE_GATE_NONCE=[a-f0-9-]+$/);
  assert.deepEqual(argv.toSpliced(1, 1),
    ["env", `RECENSE_HARNESS=${scoped}`, "node", "scripts/gate.ts", "--heavy"]);
  assert.deepEqual(gate.steps(), ["verify:static ", `verify:test ${scoped}`, `verify:build ${scoped}`, `verify:harness ${scoped}`]);
  assert.match(gate.run(["--quick"]).stdout, /green on record for tree 2222222 \(full, /);
  assert.equal(gate.run([], { RECENSE_HARNESS: "all" }).status, 0);
  assert.deepEqual(gate.steps().slice(4), ["verify:static all", "verify:test all", "verify:build all", "verify:harness all"]);
  assert.equal(readFileSync(join(gate.cwd, "boxes"), "utf8"), "dispatched\ndispatched\n");
  assert(!existsSync(join(gate.cwd, ".gate")));
});

test("red and dirty runs leave no receipt", (t) => {
  const gate = fixture(t);
  assert.equal(gate.run(["--quick"]).status, 0);
  const failed = gate.run(["--quick", "--force"], { FAIL: "exec" });
  assert.equal(failed.status, 41, failed.stderr);
  assert.match(failed.stderr.trimEnd(), /gate: red quick at vitest \(exit 41\) in \d+m\d+s$/);
  assert.equal(gate.steps().length, 7);
  assert(!existsSync(gate.receiptPath));
  const dirtied = gate.run(["--quick"], { DIRTY_STEP: "verify:static" });
  assert.equal(dirtied.status, 1);
  assert.match(dirtied.stderr, /red quick at receipt: HEAD or the tree changed during the run/);
  assert(!existsSync(gate.receiptPath));
  assert.equal(gate.run(["--quick"]).status, 0);
  assert(!existsSync(gate.receiptPath));
});

test("heavy stops at the failing step and never writes a receipt", (t) => {
  const gate = fixture(t, { realGit: true });
  gate.git("init", "-q");
  const result = gate.run(["--heavy"], { FAIL: "verify:build" });
  assert.equal(result.status, 41);
  assert.deepEqual(gate.steps().map((row) => row.trim()), ["verify:test", "verify:build"]);
  assert(!existsSync(gate.receiptPath));
});

function committedFixture(t: TestContext, format: "sha1" | "sha256") {
  const source = fixture(t, { realGit: true });
  source.git("init", "-q", `--object-format=${format}`);
  const commit = (subject: string) => source.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
    "-c", "commit.gpgsign=false", "commit", "-qm", subject);
  writeFileSync(join(source.cwd, ".gitignore"), "/.gate/\n/bin/\nsteps\nstdout\nstderr\n");
  mkdirSync(join(source.cwd, "nested"));
  writeFileSync(join(source.cwd, "nested/file"), "old version\n");
  source.git("add", "-A");
  commit("first");
  const parent = source.git("rev-parse", "HEAD").trim();
  writeFileSync(join(source.cwd, "nested/file"), "committed version\n");
  source.git("add", "-A");
  commit("second");
  const id = source.git("rev-parse", "HEAD").trim();
  writeFileSync(join(source.cwd, "nested/file"), "working version\n");
  writeFileSync(join(source.cwd, "new"), "untracked\n");
  return { source, parent, id };
}

for (const format of ["sha1", "sha256"] as const) {
  test(`heavy restores the exact ${format} HEAD and tree, and keeps HEAD as the index on each run`, (t) => {
    const { source, parent, id } = committedFixture(t, format);
    const index = readFileSync(join(source.cwd, ".git/index"));
    const real = source.run(["--heavy"]);
    assert.equal(real.status, 0, real.stderr);
    assert.deepEqual(readFileSync(join(source.cwd, ".git/index")), index);
    assert(!existsSync(join(source.cwd, ".gate")));
    assert(!existsSync(join(source.cwd, ".git/recense-gate-snapshot")));
    const stages = ["verify:test", "verify:build", "verify:harness"];
    assert.deepEqual(source.steps().map((row) => row.trim()), stages);
    rmSync(join(source.cwd, "steps"));

    // Local replacement refs must not change the bytes sent for the real HEAD.
    const commit = source.gitBytes("cat-file", "commit", "HEAD");
    source.git("replace", id, parent);
    writeHeadPack(source.cwd, id);
    const copy = fixture(t, { realGit: true });
    cpSync(source.cwd, copy.cwd, { recursive: true, filter: (path) => basename(path) !== ".git" });
    const prepare = () => {
      const run = copy.run(["--heavy"], { RECENSE_GATE_HEAD: id });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /gate: heavy green in/);
      assert.doesNotMatch(run.stdout, /gate-heavy:/);
      assert.equal(copy.git("rev-parse", "HEAD").trim(), id);
      assert.deepEqual(copy.gitBytes("cat-file", "commit", "HEAD"), commit);
      assert.equal(copy.git("show", "HEAD:nested/file"), "committed version\n");
      assert.equal(copy.git("show", ":nested/file"), "committed version\n");
      assert.equal(copy.git("diff", "--name-only"), "nested/file\n");
      assert.equal(copy.git("rev-parse", "--is-shallow-repository").trim(), "true");
      assert.equal(copy.git("log", "--oneline").trim().split("\n").length, 1);
      assert.throws(() => copy.git("cat-file", "-e", parent));
      assert.match(readFileSync(join(copy.cwd, ".git/recense-gate-snapshot"), "utf8"), /shallow.*index.*made no commit/);
    };
    prepare();
    assert.equal(copy.git("ls-files"), ".gitignore\nnested/file\n");
    assert.equal(copy.git("ls-files", "--others", "--exclude-standard"), "new\n");
    writeFileSync(join(copy.cwd, ".git/previous-run"), "previous\n");
    rmSync(join(copy.cwd, "new"));
    writeFileSync(join(copy.cwd, "another"), "added later\n");
    prepare();
    assert(!existsSync(join(copy.cwd, ".git/previous-run")));
    assert.equal(copy.git("ls-files"), ".gitignore\nnested/file\n");
    assert.equal(copy.git("ls-files", "--others", "--exclude-standard"), "another\n");
    const withInstall = ["install --frozen-lockfile --prefer-offline", ...stages];
    assert.deepEqual(copy.steps().map((row) => row.trim()), [...withInstall, ...withInstall]);
  });
}

test("a box copy finds the same merge base with main as the checkout it came from, also on a rerun", (t) => {
  const source = fixture(t, { realGit: true });
  const git = (...args: string[]) => source.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
    "-c", "commit.gpgsign=false", ...args).trim();
  const commit = (name: string) => {
    writeFileSync(join(source.cwd, name), `${name}\n`);
    git("add", name);
    git("commit", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(source.cwd, ".git/info/exclude"), "/.gate/\n/bin/\nsteps\nstdout\nstderr\n");
  const old = commit("base-file");
  git("checkout", "-qb", "topic");
  commit("topic-file");
  git("checkout", "-q", "main");
  const merged = commit("main-file");
  git("checkout", "-q", "topic");
  git("merge", "-q", "--no-ff", "-m", "merge main", "main");
  git("checkout", "-q", "main");
  commit("later-main-file");
  git("checkout", "-q", "topic");
  const head = commit("after-merge");
  const base = mainMergeBase(source.cwd);
  assert.equal(base, merged);
  writeHeadPack(source.cwd, head, base);
  const copy = fixture(t, { realGit: true });
  cpSync(source.cwd, copy.cwd, { recursive: true, filter: (path) => basename(path) !== ".git" });
  for (const run of ["first", "second"]) {
    const result = copy.run(["--heavy"], { RECENSE_GATE_HEAD: head, RECENSE_GATE_MAIN: base });
    assert.equal(result.status, 0, `${run}: ${result.stderr}`);
    assert.equal(copy.git("rev-parse", "HEAD").trim(), head);
    assert.equal(copy.git("rev-parse", "origin/main").trim(), base);
    assert.equal(mainMergeBase(copy.cwd), base);
    assert.equal(copy.git("show", `${base}:main-file`), "main-file\n");
    // Nothing older than the boundary, and nothing main gained since, leaves the source.
    assert.throws(() => copy.git("cat-file", "-e", `${old}^{tree}`));
    assert.throws(() => copy.git("cat-file", "-e", git("rev-parse", "main")));
  }
});

test("the pack takes a base only when HEAD builds on it and main already holds it", (t) => {
  const gate = dispatcherFixture(t);
  const head = gate.git("rev-parse", "HEAD").trim(), parent = gate.git("rev-parse", "HEAD~1").trim();
  const side = gate.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false",
    "commit-tree", "-p", parent, "-m", "side", `${parent}^{tree}`).trim();
  assert.equal(writeHeadPack(gate.cwd, head, parent), undefined, "no main ref");
  gate.git("update-ref", "refs/heads/main", head);
  assert.equal(writeHeadPack(gate.cwd, head, parent), parent);
  gate.git("update-ref", "refs/heads/main", side);
  assert.equal(writeHeadPack(gate.cwd, head, side), undefined, "main holds it and HEAD does not build on it");
  gate.git("update-ref", "refs/heads/main", head);
  gate.git("update-ref", "refs/remotes/origin/main", parent);
  assert.equal(writeHeadPack(gate.cwd, head, parent), parent);
  assert.equal(writeHeadPack(gate.cwd, head, head), undefined, "only local main holds it");
});

test("nothing is packed for commits that a push would refuse", (t) => {
  const email = ["someone", "private.invalid-host.io"].join("@");
  const commit = (gate: ReturnType<typeof dispatcherFixture>) => gate.git("-c", "user.name=Someone", "-c", `user.email=${email}`,
    "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "other");
  for (const [spoil, reason] of [
    [commit, "author email"],
    // The repository's own identity would exempt the same address from the check.
    [(gate) => { commit(gate); gate.git("config", "user.email", email); }, "a git identity with local scope is set"],
    [(gate) => { gate.git("replace", "HEAD~1", "HEAD~2"); }, "Found replace refs"],
    [(gate) => { rmSync(join(gate.cwd, ".private-terms")); }, "private terms list required"],
  ] as [(gate: ReturnType<typeof dispatcherFixture>) => void, string][]) {
    const gate = dispatcherFixture(t);
    gate.git("update-ref", "refs/heads/main", "HEAD");
    gate.git("checkout", "-qb", "topic");
    spoil(gate);
    const result = gate.run(["--force"]);
    assert.equal(result.status, 1, `${reason}: ${result.stderr}`);
    assert(result.stderr.includes(reason), result.stderr);
    assert(result.stderr.includes("No tests run here"), result.stderr);
    assert(!result.stderr.includes(".."), result.stderr);
    assert(result.stderr.includes("; run <main>/bin/wt notify blocked and report this reason. No tests run here\n"), result.stderr);
    assert.doesNotMatch(result.stderr, /Remove |remove |global git config/);
    if (reason === "author email") {
      const line = "gate: check:public refuses commits that would go to a box; run <main>/bin/wt notify blocked and report this reason. No tests run here\n";
      assert(result.stderr.includes(line), result.stderr);
      assert(result.stderr.indexOf(reason) < result.stderr.indexOf(line), result.stderr);
    }
    assert.deepEqual(dispatched(gate), []);
    assert(!existsSync(join(gate.cwd, ".gate/head.pack")));
  }
});

test("a HEAD that moves during the static checks is not sent", (t) => {
  const gate = dispatcherFixture(t);
  const result = gate.run(["--force"], { COMMIT_STEP: "verify:static" });
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes("gate: the box cannot take this tree: HEAD moved during the run; rerun the gate at the new head. No tests run here\n"), result.stderr);
  assert.deepEqual(dispatched(gate), []);
});

test("a quick gate whose base main does not hold sends HEAD alone", (t) => {
  const gate = dispatcherFixture(t);
  const head = gate.git("rev-parse", "HEAD").trim();
  gate.git("update-ref", "refs/remotes/origin/main", gate.git("rev-parse", "HEAD~1").trim());
  const sent = gate.run(["--quick", "--force"], { RECENSE_GATE_BASE: head, RECENSE_HARNESS: "all" });
  assert.equal(sent.status, 0, sent.stderr);
  const argv = readFileSync(join(gate.cwd, ".wt/box-argv"), "utf8");
  assert(argv.includes(`RECENSE_GATE_HEAD=${head}\n`));
  assert.doesNotMatch(argv, /RECENSE_GATE_(MAIN|CHANGED)=/);
});

test("heavy refuses a Vitest base that is not a commit id before any stage", (t) => {
  const gate = fixture(t);
  const result = gate.run(["--heavy", "--quick"], { RECENSE_GATE_CHANGED: "--reporter=verbose" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RECENSE_GATE_CHANGED must be a full commit id/);
  assert(!existsSync(join(gate.cwd, "steps")));
});

test("a box copy refuses a main that is not a commit id before any stage", (t) => {
  const { copy, env } = copiedFixture(t);
  const result = copy.run(["--heavy"], { ...env, RECENSE_GATE_MAIN: "--all" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RECENSE_GATE_MAIN must be a full commit id/);
  assert(!existsSync(join(copy.cwd, "steps")));
  assert(!existsSync(join(copy.cwd, ".git")));
});

test("a box copy stops before install for a missing or invalid id, unusable pack or absent commit", (t) => {
  const copy = fixture(t, { realGit: true });
  for (const env of [{}, { RECENSE_GATE_HEAD: "HEAD" }]) {
    const result = copy.run(["--heavy"], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /box copy needs pnpm gate, which sends HEAD/);
    assert(!existsSync(join(copy.cwd, ".git")));
  }
  const { source, id, parent } = committedFixture(t, "sha1");
  const missing = copy.run(["--heavy"], { RECENSE_GATE_HEAD: id, RECENSE_GATE_NONCE: "fixture-nonce" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /head.pack must be a regular file/);
  assert.equal(missing.stdout.trim(), "gate-heavy: fixture-nonce unavailable prepare: .gate/head.pack must be a regular file");
  assert(!existsSync(join(copy.cwd, ".git")));
  writeHeadPack(source.cwd, id);
  const dir = join(copy.cwd, ".gate");
  mkdirSync(dir);
  const pack = join(dir, "head.pack");
  const original = join(source.cwd, ".gate/head.pack");
  symlinkSync(original, pack);
  assert.equal(copy.run(["--heavy"], { RECENSE_GATE_HEAD: id }).status, 1);
  rmSync(pack);
  cpSync(original, pack);
  for (const wrong of [parent, source.git("rev-parse", "HEAD:nested/file").trim()]) {
    assert.equal(copy.run(["--heavy"], { RECENSE_GATE_HEAD: wrong }).status, 1);
  }
  assert(!existsSync(join(copy.cwd, "steps")));
});

test("heavy stops before running stages or replacing invalid or externally marked Git metadata", (t) => {
  const invalid = fixture(t, { realGit: true });
  writeFileSync(join(invalid.cwd, ".git"), "gitdir: missing-directory\n");
  assert.equal(invalid.run(["--heavy"]).status, 1);
  assert.equal(readFileSync(join(invalid.cwd, ".git"), "utf8"), "gitdir: missing-directory\n");
  const unmarked = fixture(t, { realGit: true });
  mkdirSync(join(unmarked.cwd, ".git"));
  writeFileSync(join(unmarked.cwd, ".git/keep"), "unmarked\n");
  assert.equal(unmarked.run(["--heavy"]).status, 1);
  assert.equal(readFileSync(join(unmarked.cwd, ".git/keep"), "utf8"), "unmarked\n");

  const gate = fixture(t, { realGit: true });
  const local = join(gate.cwd, ".git");
  const foreign = join(gate.cwd, "separate-git-dir");
  gate.git("init", "-q", `--separate-git-dir=${foreign}`);
  const gitfile = readFileSync(local, "utf8");
  const marker = join(foreign, "recense-gate-snapshot");
  writeFileSync(marker, "from another copy\n");
  const result = gate.run(["--heavy"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /own .git directory/);
  assert.equal(readFileSync(local, "utf8"), gitfile);
  assert.equal(readFileSync(marker, "utf8"), "from another copy\n");
  for (const checkout of [invalid, unmarked, gate]) assert(!existsSync(join(checkout.cwd, "steps")));
});

test("help and invalid arguments have distinct channels and exit codes", (t) => {
  const gate = fixture(t);
  const help = gate.run(["--help"]), invalid = gate.run(["unexpected"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /Usage:/);
});

const fixtureExcludes = "bin steps stdout stderr .git .wt scripts dist node_modules .env .env.local /.claude/settings.local.json .private-terms /root-cache";
const recipe = `BOX_UPLOAD=""\nBOX_GIT_REFS=""\nBOX_SYNC_EXCLUDE="${fixtureExcludes}"\n`;

function dispatcherFixture(t: TestContext, boxRecipe = recipe) {
  const { source } = committedFixture(t, "sha1");
  source.git("restore", "nested/file");
  rmSync(join(source.cwd, "new"));
  writeFileSync(join(source.cwd, ".box.conf"), boxRecipe);
  writeFileSync(join(source.cwd, ".gitignore"), "/.gate/\n/.wt/\nbin/\nscripts\nsteps\nstdout\nstderr\ndist/\n*.local-only\n.env\n.env.local\nsettings.local.json\n.private-terms\n");
  source.git("add", ".gitignore", ".box.conf");
  source.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "box recipe");
  mkdirSync(join(source.cwd, ".wt"));
  // A dispatch needs the list a push needs. This one is the fixture's own.
  writeFileSync(join(source.cwd, ".private-terms"), "synthetic-private-term\n");
  symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(source.cwd, "scripts"), "dir");
  writeFileSync(join(source.cwd, "bin/box"), `#!/bin/sh
if [ "$1" = --check ]; then echo probe >> steps; exit "\${PROBE:-0}"; fi
if [ "$1" = status ]; then
  echo "profile:  boxes (\${PROFILE:-present})"; echo "routing:  \${ROUTING:-REMOTE (AWS box leased per run)}"; exit 0
fi
for arg do
  case "$arg" in RECENSE_GATE_NONCE=*) nonce=\${arg#*=};; esac
done
if [ "$RECENSE_BOX" = 0 ]; then
  echo "local $nonce" >> .wt/dispatch
  if [ "$LOCAL_SILENT" = 1 ]; then exit 0; fi
  if [ "$REPLY" = local-mismatch ]; then echo "gate-heavy: $nonce red verify:test 41"; exit 23; fi
  exec "$@"
fi
echo "remote $nonce" >> .wt/dispatch
if [ -n "$DIRTY" ]; then echo "written during the run" > during-run; fi
if [ -n "$MOVE" ]; then git -c user.name=Fixture -c user.email=fixture@example.test -c commit.gpgsign=false commit -q --allow-empty -m moved; fi
printf '%s\\n' "$@" > .wt/box-argv
if [ -n "$ONCE" ] && [ -f .wt/once ]; then REPLY=; fi
if [ -n "$ONCE" ]; then : > .wt/once; fi
case "$REPLY" in
  refused) echo "box-aws: started i-synthetic (test), waiting for SSH" >&2
    echo "box-aws: the account is at its box limit" >&2
    echo "box: no AWS box (box-aws exit 69); not running locally" >&2; exit 69;;
  setup) echo "box-aws: started i-synthetic (test), waiting for SSH" >&2
    echo "box: routing to 192.0.2.1 — env synthetic command" >&2
    echo "box: mise install failed" >&2
    echo "box: the command did not start on i-synthetic; not running locally" >&2; exit 69;;
  blocked) echo "box: invalid config/recipe: synthetic; not running locally" >&2; exit 69;;
  no-local) echo "box: not running locally (BOX_NO_LOCAL): the box stayed silent; start the box or fix the connection" >&2; exit 69;;
  budget) echo "box-aws: AWS refused run-instances: UnauthorizedOperation: the budget stop is active; lift it from the other account (a readme)" >&2
    echo "box: no AWS box (box-aws exit 69); not running locally" >&2; exit 69;;
  reclaimed) echo "box: spot box was reclaimed, run again" >&2; exit 75;;
  missing) exit 0;;
  forged) echo "gate-heavy: wrong-nonce green"; exit 0;;
  duplicate) echo "gate-heavy: $nonce green"; echo "gate-heavy: $nonce green"; exit 0;;
  unavailable) echo "gate-heavy: $nonce unavailable install failed"; exit 0;;
  green-lost) echo "gate-heavy: $nonce green"; exit 255;;
  red-reclaimed) echo "gate-heavy: $nonce red verify:test 143"; exit 75;;
  green-refused|red-refused)
    if [ "$REPLY" = green-refused ]; then echo "gate-heavy: $nonce green"; else echo "gate-heavy: $nonce red verify:test 143"; fi
    echo "box-aws: the account is at its box limit" >&2
    echo "box: no AWS box (box-aws exit 69); not running locally" >&2; exit 69;;
  red-69) echo "gate-heavy: $nonce red verify:build 69"; exit 69;;
  install-69) echo "gate-heavy: $nonce unavailable install failed, exit 69"; exit 69;;
  install-255) echo "gate-heavy: $nonce unavailable install failed, exit 255"; exit 255;;
  inconsistent) echo "gate-heavy: $nonce green"; exit 23;;
esac
echo "\${BOX_NO_LOCAL:-unset}" >> .wt/no-local
if [ -n "$BOX_COPY" ]; then
  cp .gate/head.pack "$BOX_COPY/.gate/head.pack" && cd "$BOX_COPY" || exit 1
elif [ -z "$RAN_HERE" ]; then
  # The stub runs the command in the checkout, so it drops the ids a box copy would read.
  for arg do
    shift
    case "$arg" in RECENSE_GATE_HEAD=*|RECENSE_GATE_MAIN=*) ;; *) set -- "$@" "$arg";; esac
  done
fi
"$@" || :
`, { mode: 0o755 });
  return source;
}

test("a failed box probe is red and a successful probe sends the checked HEAD only after static", (t) => {
  const gate = dispatcherFixture(t);
  assert.equal(gate.run(["--force"], { FAIL: "verify:static" }).status, 41);
  assert.deepEqual(gate.steps(), ["verify:static"]);
  const bad = gate.run(["--force"], { PROBE: "37" });
  assert.equal(bad.status, 37);
  assert.match(bad.stderr, /red full at bin\/box \(exit 37\)/);
  assert(!existsSync(join(gate.cwd, ".gate")));
  const sent = gate.run(["--force"], { RECENSE_HARNESS: "all", RECENSE_TEST_WORKERS: "3" });
  assert.equal(sent.status, 0, sent.stderr);
  const argv = readFileSync(join(gate.cwd, ".wt/box-argv"), "utf8").trimEnd().split("\n");
  assert.match(argv[1]!, /^RECENSE_GATE_NONCE=[a-f0-9-]+$/);
  assert.deepEqual(argv.toSpliced(1, 1), ["env", `RECENSE_GATE_HEAD=${gate.git("rev-parse", "HEAD").trim()}`,
    "RECENSE_HARNESS=all", "RECENSE_TEST_WORKERS=3", "node", "scripts/gate.ts", "--heavy"]);
  assert.equal(sent.stdout.match(/^gate: green full /gm)?.length, 1);
  assert.equal(sent.stdout.match(/^gate-heavy: .* green$/gm)?.length, 1);
  assert(existsSync(gate.receiptPath));
});

test("the gate sends the box the merge base with main beside HEAD", (t) => {
  const gate = dispatcherFixture(t);
  const main = gate.git("rev-parse", "HEAD~1").trim();
  gate.git("update-ref", "refs/remotes/origin/main", main);
  const sent = gate.run(["--force"], { RECENSE_GATE_MAIN: "stale" });
  assert.equal(sent.status, 0, sent.stderr);
  const argv = readFileSync(join(gate.cwd, ".wt/box-argv"), "utf8").split("\n");
  assert(argv.includes(`RECENSE_GATE_MAIN=${main}`), argv.join(" "));
});

test("the quick gate sends its tests to the box with the base they compare with, and stops on their failure", (t) => {
  const gate = dispatcherFixture(t);
  const base = gate.git("rev-parse", "HEAD~1").trim();
  gate.git("update-ref", "refs/remotes/origin/main", base);
  const sent = gate.run(["--quick", "--force"], { RECENSE_HARNESS: "all", RECENSE_GATE_CHANGED: "stale" });
  assert.equal(sent.status, 0, sent.stderr);
  const argv = readFileSync(join(gate.cwd, ".wt/box-argv"), "utf8").trimEnd().split("\n");
  assert.deepEqual(argv.toSpliced(1, 1), ["env", `RECENSE_GATE_HEAD=${gate.git("rev-parse", "HEAD").trim()}`,
    `RECENSE_GATE_MAIN=${base}`, "RECENSE_HARNESS=all", `RECENSE_GATE_CHANGED=${base}`,
    "node", "scripts/gate.ts", "--heavy", "--quick"]);
  assert(existsSync(join(gate.cwd, ".gate/head.pack")));
  assert.deepEqual(gate.steps().map((row) => row.split(" ").slice(0, 2).join(" ")),
    ["verify:static all", "check:budget all", "probe", "exec vitest", "verify:harness all"]);
  const failed = gate.run(["--quick", "--force"], { FAIL: "exec", RECENSE_HARNESS: "all" });
  assert.equal(failed.status, 41);
  assert.match(failed.stderr, /gate: red quick at vitest \(exit 41\)/);
  assert(!failed.stdout.includes("running the heavy checks here"));
});

const dispatched = (gate: { cwd: string }) => existsSync(join(gate.cwd, ".wt/dispatch"))
  ? readFileSync(join(gate.cwd, ".wt/dispatch"), "utf8").trim().split("\n") : [];

function assertNoTests(gate: ReturnType<typeof dispatcherFixture>) {
  assert(!gate.steps().some((step) => /^(verify:test|verify:build|verify:harness|exec vitest)/.test(step)));
  assert(!existsSync(gate.receiptPath));
}

// A device whose box is set up has this file; the fixtures' own HOME has none.
function boxConfig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "recense-gate-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "box"));
  writeFileSync(join(dir, "box/recense.conf"), "");
  return { XDG_CONFIG_HOME: dir };
}

test("a box that refuses the run makes both gates red with its reason and runs no tests here", (t) => {
  for (const args of [["--force"], ["--quick", "--force"]]) {
    for (const [reply, reason] of [["refused", "the account is at its box limit"], ["blocked", "invalid config/recipe: synthetic"],
      ["setup", "mise install failed; the command did not start on i-synthetic"],
      ["no-local", "the box stayed silent"],
      ["budget", "AWS refused run-instances: UnauthorizedOperation: the budget stop is active"]] as const) {
      const gate = dispatcherFixture(t);
      const result = gate.run(args, { REPLY: reply });
      assert.equal(result.status, 69, result.stderr);
      assert(result.stderr.includes(`gate: the box refused this run (${reason}); rerun the gate once later; if it happens again, run <main>/bin/wt notify blocked and report this reason. No tests run here\n`), result.stderr);
      assert.match(result.stderr, /gate: red (full|quick) at bin\/box \(exit 69\)/);
      assert.match(result.stderr, /^box: .*not running locally/m, "the box's own lines still show");
      assert.match(readFileSync(join(gate.cwd, ".wt/dispatch"), "utf8"), /^remote \S+\n$/);
      assert(!gate.steps().some((step) => /^(verify:test|verify:build|verify:harness|exec vitest)/.test(step)));
      assert(!existsSync(gate.receiptPath));
    }
  }
});

test("a dispatcher swallowing a real failing stage's exit still gives a red gate and invalidates the receipt", (t) => {
  const gate = dispatcherFixture(t);
  assert.equal(gate.run([]).status, 0);
  assert(existsSync(gate.receiptPath));
  const failed = gate.run(["--force"], { FAIL: "verify:build", PARTIAL_OUTPUT: "partial stdout" });
  assert.equal(failed.status, 41);
  assert.match(failed.stderr, /gate: red full at verify:build \(exit 41\)/);
  assert.match(failed.stdout, /^partial stdout\ngate-heavy: \S+ red verify:build 41$/m);
  assert(!failed.stdout.includes("running the heavy checks here"));
  assert(!existsSync(gate.receiptPath));
});

for (const [reply, exit, status] of [["missing", 0, 1], ["forged", 0, 1], ["duplicate", 0, 1], ["reclaimed", 75, 75],
  ["green-lost", 255, 255], ["red-reclaimed", 75, 75]] as const) {
  test(`${reply} box result runs once more on a box, then is red in both gates`, (t) => {
    for (const args of [["--force"], ["--quick", "--force"]]) {
      const gate = dispatcherFixture(t);
      const result = gate.run(args, { REPLY: reply });
      assert.equal(result.status, status, result.stderr);
      assert(result.stdout.includes(`gate: the box gave no result (exit ${exit}); running once more on a box\n`), result.stdout);
      assert(result.stderr.includes(`gate: the box gave no result twice (exit ${exit}: `), result.stderr);
      assert(result.stderr.includes("); rerun the gate once later; if it happens again, run <main>/bin/wt notify blocked and report this reason. No tests run here\n"));
      const attempts = dispatched(gate);
      assert.equal(attempts.length, 2);
      assert(attempts.every((row) => row.startsWith("remote ")));
      assert.notEqual(attempts[0], attempts[1]);
      assertNoTests(gate);
    }
  });
}

test("a refusal after an earlier result line is a refusal, unless the line's own stage exited 69", (t) => {
  for (const reply of ["green-refused", "red-refused"]) {
    const gate = dispatcherFixture(t);
    const result = gate.run(["--force"], { REPLY: reply });
    assert.equal(result.status, 69, result.stderr);
    assert(result.stderr.includes("gate: the box refused this run (the account is at its box limit); rerun the gate once later; if it happens again, run <main>/bin/wt notify blocked and report this reason. No tests run here\n"), result.stderr);
    assert.match(result.stderr, /gate: red full at bin\/box \(exit 69\)/);
    assert.equal(dispatched(gate).length, 1);
    assert(!existsSync(gate.receiptPath));
  }
  const stage = dispatcherFixture(t).run(["--force"], { REPLY: "red-69" });
  assert.match(stage.stderr, /gate: red full at verify:build \(exit 69\)/);
  const install = dispatcherFixture(t).run(["--force"], { REPLY: "install-69" });
  assert.equal(install.status, 69, install.stderr);
  assert(install.stderr.includes("gate: the box could not set up its copy (install failed, exit 69); "), install.stderr);
  // 255 and 75 also end a lost session. With the install's own line they are the install's.
  const gate = dispatcherFixture(t);
  const failed = gate.run(["--force"], { REPLY: "install-255" });
  assert.equal(failed.status, 255, failed.stderr);
  assert(failed.stderr.includes("gate: the box could not set up its copy (install failed, exit 255); "), failed.stderr);
  assert.equal(dispatched(gate).length, 1);
});

test("a dispatch meant for a box never counts a run in this checkout", (t) => {
  const gate = dispatcherFixture(t);
  const result = gate.run(["--force"], { RAN_HERE: "1" });
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes("expected a box copy, but box ran the command in this checkout"), result.stderr);
  assert.equal(readFileSync(join(gate.cwd, ".wt/no-local"), "utf8"), "1\n");
  assertNoTests(gate);
});

test("a tree that changes during the first run is not sent a second time", (t) => {
  const gate = dispatcherFixture(t);
  const result = gate.run(["--force"], { REPLY: "missing", DIRTY: "1" });
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes("gate: the box gave no result (exit 0) and the tree has uncommitted changes; commit your own changes; for any other, run <main>/bin/wt notify blocked and report this reason. No tests run here\n"), result.stderr);
  assert.equal(dispatched(gate).length, 1);
  assertNoTests(gate);
});

test("a HEAD that moves during the first run is not sent a second time", (t) => {
  const gate = dispatcherFixture(t);
  const result = gate.run(["--force"], { REPLY: "missing", MOVE: "1" });
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes("gate: the box gave no result (exit 0) and HEAD moved during the run; rerun the gate at the new head. No tests run here\n"), result.stderr);
  assert.equal(dispatched(gate).length, 1);
  assertNoTests(gate);
});

test("a second run on a box that gives its result counts", (t) => {
  const gate = dispatcherFixture(t);
  const result = gate.run([], { REPLY: "reclaimed", ONCE: "1" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(dispatched(gate).length, 2);
  assert(existsSync(gate.receiptPath));
});

test("a box that cannot set up its copy makes both gates red with its reason", (t) => {
  for (const args of [["--force"], ["--quick", "--force"]]) {
    const gate = dispatcherFixture(t);
    const result = gate.run(args, { REPLY: "unavailable" });
    assert.equal(result.status, 1, result.stderr);
    assert(result.stderr.includes("gate: the box could not set up its copy (install failed); fix what your own change broke, else run <main>/bin/wt notify blocked and report this reason. No tests run here\n"), result.stderr);
    assert.equal(dispatched(gate).length, 1);
    assertNoTests(gate);
  }
});

test("a box copy without the pack names the device setting that sends it", (t) => {
  const gate = dispatcherFixture(t);
  const copy = fixture(t, { realGit: true });
  cpSync(gate.cwd, copy.cwd, { recursive: true, filter: (path) => !/\/(\.git|\.gate|scripts)(\/|$)/.test(path) });
  symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(copy.cwd, "scripts"), "dir");
  mkdirSync(join(copy.cwd, ".gate"));
  // The stub copies the pack to the box; a directory in its place stands for a device that never sent it.
  mkdirSync(join(copy.cwd, ".gate/head.pack"));
  writeFileSync(join(gate.cwd, "bin/box"), readFileSync(join(gate.cwd, "bin/box"), "utf8")
    .replace('cp .gate/head.pack "$BOX_COPY/.gate/head.pack" && ', ""));
  gate.git("add", "-f", "bin/box");
  gate.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "stub");
  const result = gate.run(["--force"], { BOX_COPY: copy.cwd });
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes('.gate/head.pack must be a regular file); run <main>/bin/wt notify blocked and report this reason, with the note that the device\'s recense.conf may lack BOX_SYNC_KEEP_IGNORED=".gate/head.pack". No tests run here\n'), result.stderr);
});

test("a device with a box set up never runs the tests here, unless the owner's switch says so", (t) => {
  const gate = dispatcherFixture(t);
  const config = boxConfig(t);
  for (const [env, reason] of [
    [{ PROBE: "1", RECENSE_BOX: "0" }, "RECENSE_BOX=0 turns the box off"],
    [{ PROBE: "1" }, "box is not on PATH"],
    [{ ROUTING: "LOCAL (recense not enabled on this machine (run box up))" },
      "box would not use a box: recense not enabled on this machine"],
    [{ ROUTING: "BLOCKED (rsync missing)" }, "box would not use a box: rsync missing"],
  ] as const) {
    for (const args of [["--force"], ["--quick", "--force"]]) {
      const result = gate.run(args, { ...config, ...env });
      assert.equal(result.status, 69, result.stderr);
      assert(result.stderr.includes(`gate: ${reason}; run <main>/bin/wt notify blocked and report this reason. No tests run here\n`), result.stderr);
      assert.deepEqual(dispatched(gate), []);
      assertNoTests(gate);
    }
  }
  writeFileSync(join(gate.cwd, "new-file"), "local change\n");
  const owner = gate.run(["--force"], { ...config, RECENSE_GATE_LOCAL: "1", ROUTING: "BLOCKED (rsync missing)" });
  assert.equal(owner.status, 0, owner.stderr);
  assert(owner.stdout.includes("gate: running the tests here: RECENSE_GATE_LOCAL=1\n"));
  assert.match(dispatched(gate).join("\n"), /^local \S+$/);
});

test("a device without a box config or without an AWS profile runs the tests here and says why", (t) => {
  const noProfile = "this device has no AWS profile boxes";
  for (const [env, why] of [
    [{ PROBE: "1" }, "this device has no recense box config"],
    [{ PROFILE: "missing", ROUTING: "LOCAL (no AWS profile boxes)" }, noProfile],
    [{ PROFILE: "missing", ROUTING: "LOCAL (recense not enabled on this machine (run box up))" }, noProfile],
  ] as const) {
    const gate = dispatcherFixture(t);
    writeFileSync(join(gate.cwd, "bin/aws"), "#!/bin/sh\n", { mode: 0o755 });
    const result = gate.run([], env);
    assert.equal(result.status, 0, result.stderr);
    assert(result.stdout.includes(`gate: running the tests here: ${why}\n`), result.stdout);
    assert.match(dispatched(gate).join("\n"), /^local \S+$/);
    assert(!existsSync(join(gate.cwd, ".gate")));
  }
});

test("a missing aws command or a device that forbids local runs is not read as no AWS profile", (t) => {
  const gate = dispatcherFixture(t);
  // Only the tools the gate needs before the refusal, and no aws.
  const tools = mkdtempSync(join(tmpdir(), "recense-gate-tools-"));
  t.after(() => rmSync(tools, { recursive: true, force: true }));
  for (const tool of ["git", "sh"]) {
    symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(tools, tool));
  }
  const broken = mkdtempSync(join(tmpdir(), "recense-gate-aws-"));
  t.after(() => rmSync(broken, { recursive: true, force: true }));
  writeFileSync(join(broken, "aws"), '#!/bin/sh\n[ "$AWS_REPLY" = fails ] && exit 255\necho boxes\n', { mode: 0o755 });
  const withAws = { PATH: [broken, join(gate.cwd, "bin"), process.env.PATH].join(delimiter), PROFILE: "missing",
    ROUTING: "LOCAL (no AWS profile boxes)" };
  for (const [env, reason] of [
    [{ ...withAws, AWS_REPLY: "fails" }, "the aws command fails"],
    [withAws, "box cannot read the AWS profile boxes"],
    [{ PATH: [join(gate.cwd, "bin"), tools].join(delimiter), PROFILE: "missing", ROUTING: "LOCAL (no AWS profile boxes)" },
      "the aws command is not on PATH"],
    [{ PROFILE: "missing", ROUTING: "BLOCKED (no AWS profile boxes; BOX_NO_LOCAL)" },
      "box would not use a box: no AWS profile boxes; BOX_NO_LOCAL"],
  ] as const) {
    const result = gate.run(["--force"], env);
    assert.equal(result.status, 69, result.stderr);
    assert(result.stderr.includes(`gate: ${reason}; run <main>/bin/wt notify blocked and report this reason. No tests run here\n`), result.stderr);
    assert.deepEqual(dispatched(gate), []);
  }
});

test("green requires a matching result and zero exit, including on the local path", (t) => {
  const gate = dispatcherFixture(t);
  assert.equal(gate.run([], { REPLY: "inconsistent" }).status, 23);
  assert.equal(gate.run([], { PROBE: "1", LOCAL_SILENT: "1" }).status, 1);
  const mismatch = gate.run([], { PROBE: "1", REPLY: "local-mismatch" });
  assert.equal(mismatch.status, 23);
  assert.match(mismatch.stderr, /local heavy reported exit 41 but exited 23/);
  assert(!existsSync(gate.receiptPath));
});

test("the recipe resets uploads and gives rsync literal component names or root-anchored excludes", () => {
  const actual = boxExcludes(readFileSync(new URL("../.box.conf", import.meta.url), "utf8"));
  assert.deepEqual(actual, new Set(["node_modules", ".git", ".wt", ".tsbuild", "dist", "coverage", ".env", ".env.local",
    ".mcp.json", ".private-terms", ".sync-counterpart-path", "/.claude/settings.local.json", ".cc-writes",
    "/.claude/scheduled_tasks.lock", "/.claude/worktrees/", "/apps/web/.claude/", "/.ovis/", "/.pnpm-store/",
    "/.superpowers/", "/spikes/"]));
  assert.deepEqual(boxExcludes(" \t\n\t # comment ends in a backslash \\\n" + recipe), new Set(fixtureExcludes.split(" ")));
  for (const bad of ["nested/file", "*.log", "name?", "name[1]", "..", "two\u00a0names", "/a/*", "/a/../b", "/a/\uFFFD"])
    assert.throws(() => boxExcludes(`BOX_UPLOAD=""\nBOX_GIT_REFS=""\nBOX_SYNC_EXCLUDE="${bad}"`), /plain names or literal root-anchored paths/);
  assert.throws(() => boxExcludes('BOX_UPLOAD=""\nBOX_GIT_REFS=""'), /missing BOX_SYNC_EXCLUDE/);
  assert.throws(() => boxExcludes('BOX_UPLOAD=""\nBOX_SYNC_EXCLUDE="dist"'), /missing BOX_GIT_REFS=""/);
  assert.throws(() => boxExcludes('BOX_UPLOAD=""\nBOX_GIT_REFS="HEAD"'), /line 2 must set BOX_GIT_REFS=""/);
});

test("every non-comment recipe line must be a unique literal assignment to an allowed name", () => {
  for (const line of ['BOX_APT="git rsync"; BOX_UPLOAD="x"', ': "${BOX_UPLOAD:=x}"', ". other.conf",
    "declare BOX_UPLOAD=x", 'export BOX_UPLOAD=""', 'BOX_BOOTSTRAP="$other"', "BOX_APT='git'",
    'BOX_APT="git"\r', 'BOX_APT="git\trs"', 'BOX_APT="git\\rs"', 'BOX_APT="`other`"', 'BOX_APT="git" ',
    'BOX_SYNC_EXCLUDE="dist" && false', 'BOX_SYNC_EXCLUDE="/a/$other"']) {
    assert.throws(() => boxExcludes(recipe + line), /\.box\.conf line 4 is not a comment or a NAME="literal" line/);
  }
  assert.throws(() => boxExcludes(recipe + 'OTHER="value"'),
    /\.box\.conf line 4 uses OTHER\. Allowed names are BOX_APT, BOX_BOOTSTRAP, BOX_UPLOAD, BOX_SYNC_EXCLUDE, BOX_GIT_REFS/);
  for (const name of ["BOX_APT", "BOX_BOOTSTRAP", "BOX_UPLOAD", "BOX_SYNC_EXCLUDE"]) {
    assert.throws(() => boxExcludes(`${name}=""\n${name}=""`), { message: `.box.conf line 2 repeats ${name}` });
  }
  assert.throws(() => boxExcludes(recipe.replaceAll("\n", "\r\n")), /\.box\.conf line 1 /);
});

function assertRefusesTree(gate: ReturnType<typeof dispatcherFixture>, reason: string, fix: string) {
  const result = gate.run(["--force"]);
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes(`gate: the box cannot take this tree: ${reason}; ${fix}. No tests run here\n`), result.stderr);
  assert.deepEqual(dispatched(gate), []);
  assert(!existsSync(join(gate.cwd, ".gate/head.pack")));
  assert(!existsSync(gate.receiptPath));
}

test("a missing, non-empty or reassigned BOX_UPLOAD makes a clean gate red", (t) => {
  for (const [upload, reason] of [
    ["", 'missing BOX_UPLOAD=""'],
    ['BOX_UPLOAD="extra"', '.box.conf line 1 must set BOX_UPLOAD=""'],
    ['BOX_UPLOAD=""\nexport BOX_UPLOAD="extra"', '.box.conf line 2 is not a comment or a NAME="literal" line'],
    ["BOX_UPLOAD=''", '.box.conf line 1 is not a comment or a NAME="literal" line'],
  ] as const) {
    const gate = dispatcherFixture(t, recipe.replace('BOX_UPLOAD=""', upload));
    assertRefusesTree(gate, `cannot verify box sync excludes (${reason})`, "run <main>/bin/wt notify blocked and report this reason");
  }
});

test("modified, untracked and staged files each make the gate red", (t) => {
  for (const change of ["modified", "untracked", "staged"]) {
    const gate = dispatcherFixture(t);
    writeFileSync(join(gate.cwd, change === "modified" ? "nested/file" : "new-file"), "local change\n");
    if (change === "staged") gate.git("add", "new-file");
    assertRefusesTree(gate, "the tree has uncommitted changes", "commit your own changes; for any other, run <main>/bin/wt notify blocked and report this reason");
  }
});

for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
  test(`an edited ${flag} file makes the gate red and prevents receipt reuse`, (t) => {
    const gate = dispatcherFixture(t);
    assert.equal(gate.run(["--quick"]).status, 0);
    assert(existsSync(gate.receiptPath));
    gate.git("update-index", flag, "nested/file");
    writeFileSync(join(gate.cwd, "nested/file"), "hidden edit\n");
    assert.equal(gate.git("status", "--porcelain", "--untracked-files=all"), "");
    const quick = gate.run(["--quick"]);
    assert.equal(quick.status, 1, quick.stderr);
    assert(!quick.stdout.includes("green on record"));
    assert(!existsSync(gate.receiptPath));
    // Drop what the first, clean quick run sent, so only this run's dispatch counts.
    rmSync(join(gate.cwd, ".gate"), { recursive: true });
    rmSync(join(gate.cwd, ".wt/dispatch"));
    assertRefusesTree(gate, "a tracked file has an index flag (assume-unchanged or skip-worktree)",
      "run <main>/bin/wt notify blocked and report this reason");
    assert(!existsSync(gate.receiptPath));
  });
}

for (const collision of [false, true]) {
  const scenario = collision ? "next to a different invalid name with a tracked file" : "on its own";
  test(`an ignored directory with invalid UTF-8 ${scenario} makes the gate red`, { skip: process.platform !== "linux" }, (t) => {
    const gate = dispatcherFixture(t);
    const ignoredName = Buffer.from([0x61, 0xfe]);
    const neighborName = Buffer.from([0x61, 0xff]);
    const path = (name: Buffer, suffix = "") => Buffer.concat([Buffer.from(gate.cwd + "/"), name, Buffer.from(suffix)]);
    writeFileSync(join(gate.cwd, ".git/info/exclude"), Buffer.concat([Buffer.from("/"), ignoredName, Buffer.from("/\nnode_modules/\n")]));
    mkdirSync(path(ignoredName));
    writeFileSync(path(ignoredName, "/file"), "ignored\n");
    if (collision) {
      mkdirSync(path(neighborName, "/node_modules"), { recursive: true });
      writeFileSync(path(neighborName, "/tracked"), "tracked\n");
      writeFileSync(path(neighborName, "/node_modules/file"), "ignored\n");
      gate.git("add", "-A");
      gate.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false",
        "commit", "-qm", "tracked neighbor");
    }
    const entries = gate.gitBytes("ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z");
    assert(entries.includes(Buffer.concat([ignoredName, Buffer.from("/\0")])));
    if (collision) {
      assert(entries.includes(Buffer.concat([neighborName, Buffer.from("/node_modules/\0")])));
      assert(gate.gitBytes("ls-files", "-z").includes(Buffer.concat([neighborName, Buffer.from("/tracked\0")])));
    }
    assertRefusesTree(gate, "an ignored path name is not valid UTF-8", "remove it only if you made it, else run <main>/bin/wt notify blocked and report this reason");
  });
}

test("an ignored entry under plugin makes the gate red even when rsync would exclude it", (t) => {
  const gate = dispatcherFixture(t);
  mkdirSync(join(gate.cwd, "plugin/skills/dist"), { recursive: true });
  writeFileSync(join(gate.cwd, "plugin/skills/dist/output"), "ignored\n");
  assertRefusesTree(gate, "plugin/skills/dist/ is ignored under plugin/ and the build checks untracked plugin files", "remove it only if you made it, else run <main>/bin/wt notify blocked and report this reason");
});

test("ignored descendants of untracked directories are checked against the anchored transfer path", (t) => {
  const gate = dispatcherFixture(t);
  for (const dir of [".claude", "root-cache/part", "nested/.claude", "root-cache-other"]) {
    mkdirSync(join(gate.cwd, dir), { recursive: true });
  }
  writeFileSync(join(gate.cwd, ".claude/settings.local.json"), "{}");
  writeFileSync(join(gate.cwd, "root-cache/part/output.local-only"), "ignored\n");
  assert.equal(boxSkipReason(gate.cwd), undefined);
  for (const file of ["nested/.claude/settings.local.json", "root-cache-other/output.local-only"]) {
    writeFileSync(join(gate.cwd, file), "ignored\n");
    const entries = gate.git("ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z").split("\0");
    assert(entries.includes(file), JSON.stringify(entries));
    assert.equal(boxSkipReason(gate.cwd), `${file} is ignored here but would be copied`);
    rmSync(join(gate.cwd, file));
  }
});

test("the committed recipe lets Claude Code state and local folders of a main checkout go unsent", (t) => {
  const committed = readFileSync(new URL("../.box.conf", import.meta.url), "utf8");
  // The fixture's own stubs and logs need their excludes too.
  const gate = dispatcherFixture(t, committed.replace('BOX_SYNC_EXCLUDE="', 'BOX_SYNC_EXCLUDE="bin scripts steps stdout stderr '));
  writeFileSync(join(gate.cwd, ".git/info/exclude"),
    ".cc-writes\n/.claude/scheduled_tasks.lock\n/.claude/worktrees/\n/apps/web/.claude/\n/.ovis/\n/.pnpm-store/\n/.superpowers/\n/spikes/\n/bin/\n/scripts\n");
  for (const dir of [".claude/.cc-writes", ".claude/worktrees/one", "apps/web/.claude/.cc-writes", "apps/web/src/.claude/.cc-writes",
    ".ovis", ".pnpm-store", ".superpowers", "spikes", "plugin/skills/one/.claude/.cc-writes"]) {
    mkdirSync(join(gate.cwd, dir), { recursive: true });
    writeFileSync(join(gate.cwd, dir, "file"), "local\n");
  }
  writeFileSync(join(gate.cwd, ".claude/scheduled_tasks.lock"), "local\n");
  assert.equal(boxSkipReason(gate.cwd), undefined);
});

test("covered ignored components and the HEAD pack can be synced, uncovered ignored files make the gate red", (t) => {
  const gate = dispatcherFixture(t);
  mkdirSync(join(gate.cwd, "nested/dist"), { recursive: true });
  writeFileSync(join(gate.cwd, "nested/dist/output"), "ignored\n");
  mkdirSync(join(gate.cwd, ".gate"));
  writeFileSync(join(gate.cwd, ".gate/head.pack"), "previous pack\n");
  mkdirSync(join(gate.cwd, ".gate/dist"));
  assert.equal(boxSkipReason(gate.cwd), undefined);
  writeFileSync(join(gate.cwd, ".gate/extra"), "ignored\n");
  assert.equal(boxSkipReason(gate.cwd), ".gate/extra is ignored here but would be copied");
  rmSync(join(gate.cwd, ".gate/extra"));
  writeFileSync(join(gate.cwd, "nested/file.local-only"), "ignored\n");
  const result = gate.run([]);
  assert.equal(result.status, 1, result.stderr);
  assert(result.stderr.includes("gate: the box cannot take this tree: nested/file.local-only is ignored here but would be copied; remove it only if you made it, else run <main>/bin/wt notify blocked and report this reason. No tests run here"));
  assert.equal(readFileSync(join(gate.cwd, ".gate/head.pack"), "utf8"), "previous pack\n");
  assert.deepEqual(dispatched(gate), []);
});

test("both dispatcher env files in either the main checkout or worktree make the box ineligible", (t) => {
  const main = dispatcherFixture(t);
  const worker = mkdtempSync(join(tmpdir(), "recense-gate-linked-"));
  t.after(() => rmSync(worker, { recursive: true, force: true }));
  main.git("worktree", "add", "--quiet", "--detach", worker, "HEAD");
  assert.equal(boxSkipReason(worker), undefined);
  for (const root of [main.cwd, worker]) {
    for (const file of [".env", ".env.local"]) {
      const path = join(root, file);
      // A dangling link exercises existence-only inspection without creating any env contents.
      symlinkSync("absent", path);
      assert.equal(boxSkipReason(worker), "the box dispatcher uploads the main checkout's .env files");
      rmSync(path);
    }
  }
});

test("moving HEAD, even from a dirty start, or changing an initially clean tree makes the run red", (t) => {
  for (const [variable, dirty] of [["MOVE_STEP", true], ["MOVE_STEP", false], ["TREE_STEP", false]] as const) {
    const gate = fixture(t);
    assert.equal(gate.run(["--quick"]).status, 0);
    if (dirty) writeFileSync(join(gate.cwd, "dirty"), "");
    const result = gate.run(["--quick", "--force"], { [variable]: "verify:harness" });
    assert.equal(result.status, 1);
    assert.match(result.stderr.trimEnd(), /gate: red quick at receipt: HEAD or the tree changed during the run$/);
    assert(!existsSync(gate.receiptPath));
  }
});

test("a changed merge base reruns a clean quick gate and records the new base", (t) => {
  const gate = fixture(t);
  assert.equal(gate.run(["--quick"]).status, 0);
  const result = gate.run(["--quick"], { BASE_ID: tree });
  assert.equal(result.status, 0);
  assert(!result.stdout.includes("green on record"));
  assert(gate.steps().some((row) => row.startsWith(`exec vitest run --changed=${tree} `)));
  assert.equal(JSON.parse(readFileSync(gate.receiptPath, "utf8")).base, tree);
});

function copiedFixture(t: TestContext) {
  const { source, id } = committedFixture(t, "sha1");
  writeHeadPack(source.cwd, id);
  const copy = fixture(t, { realGit: true });
  cpSync(source.cwd, copy.cwd, { recursive: true, filter: (path) => basename(path) !== ".git" });
  return { copy, env: { RECENSE_GATE_HEAD: id, RECENSE_GATE_NONCE: "fixture-nonce" }, id };
}

test("a refused box snapshot is preserved and makes the full gate red", (t) => {
  const gate = dispatcherFixture(t);
  const { copy, env, id } = copiedFixture(t);
  assert.equal(copy.run(["--heavy"], env).status, 0);
  copy.git("branch", "keep");
  const previousSteps = copy.steps();
  symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(copy.cwd, "scripts"), "dir");

  const result = gate.run([], { BOX_COPY: copy.cwd });
  const reason = "prepare: refusing to replace .git: expected an unchanged gate snapshot with a detached HEAD";
  assert.equal(result.status, 1, result.stderr);
  assert(result.stdout.split("\n").some((line) => /^gate-heavy: \S+ unavailable /.test(line) && line.endsWith(reason)));
  assert(result.stderr.includes(`gate: the box could not set up its copy (${reason}); run <main>/bin/wt notify blocked and report this reason. No tests run here`));
  assert.match(readFileSync(join(gate.cwd, ".wt/dispatch"), "utf8"), /^remote \S+\n$/);
  assert.deepEqual(gate.steps().map((step) => step.split(" ")[0]), ["verify:static", "probe"]);
  assert.deepEqual(copy.steps(), previousSteps);
  assert.equal(copy.git("rev-parse", "keep").trim(), id);
  assert(!existsSync(gate.receiptPath));
});

test("a box copy reports unavailable for a failed install or missing pnpm", (t) => {
  const { copy, env } = copiedFixture(t);
  const failed = copy.run(["--heavy"], { ...env, FAIL: "install" });
  assert.equal(failed.status, 41);
  assert.equal(failed.stdout.trim(), "gate-heavy: fixture-nonce unavailable install failed, exit 41");
  const bin = join(copy.cwd, "bin");
  rmSync(join(bin, "pnpm"));
  const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  symlinkSync(gitPath, join(bin, "git"));
  const missing = copy.run(["--heavy"], { ...env, PATH: bin });
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout.trim(), "gate-heavy: fixture-nonce unavailable pnpm missing");
  assert.deepEqual(copy.steps(), ["install --frozen-lockfile --prefer-offline"]);
});

test("a marked snapshot with a branch or an additional commit is retained", (t) => {
  const { copy, env, id } = copiedFixture(t);
  assert.equal(copy.run(["--heavy"], env).status, 0);
  const entries = copy.steps();
  const sentinel = join(copy.cwd, ".git/previous-run");
  writeFileSync(sentinel, "keep");
  const refuse = () => {
    const result = copy.run(["--heavy"], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refusing to replace .git/);
    assert.equal(readFileSync(sentinel, "utf8"), "keep");
    assert.deepEqual(copy.steps(), entries);
  };
  copy.git("branch", "keep");
  refuse();
  assert.equal(copy.git("rev-parse", "keep").trim(), id);
  copy.git("branch", "-D", "keep");
  copy.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false",
    "commit", "--allow-empty", "-qm", "additional commit");
  const second = copy.git("rev-parse", "HEAD");
  refuse();
  assert.equal(copy.git("rev-parse", "HEAD"), second);
  copy.git("update-ref", "--no-deref", "HEAD", id);
  refuse();
  assert.equal(copy.git("cat-file", "-t", second.trim()), "commit\n");
});

test("every refusal names the owner step, unless the step is harmless and the agent's own", () => {
  const owner = "run <main>/bin/wt notify blocked and report this reason";
  const mine = `remove it only if you made it, else ${owner}`;
  const again = `rerun the gate once later; if it happens again, ${owner}`;
  for (const [reason, step] of [
    ["HEAD moved during the run", "rerun the gate at the new head"],
    ["the tree has uncommitted changes", `commit your own changes; for any other, ${owner}`],
    ["plugin/x is ignored under plugin/ and the build checks untracked plugin files", mine],
    ["x.local is ignored here but would be copied", mine],
    ["an ignored path name is not valid UTF-8", mine],
    ["the box refused this run", again],
    ["the box gave no result twice", again],
    ["install failed, exit 41", `fix what your own change broke, else ${owner}`],
    ["prepare: .gate/head.pack must be a regular file",
      `${owner}, with the note that the device's recense.conf may lack BOX_SYNC_KEEP_IGNORED=".gate/head.pack"`],
    ["prepare: refusing to replace .git: expected an unchanged gate snapshot with a detached HEAD", owner],
    ["prepare: expected a box copy, but box ran the command in this checkout", owner],
    ["pnpm missing", owner],
    ["HEAD has no commit", owner],
    ["the box dispatcher uploads the main checkout's .env files", owner],
    ["a tracked file has an index flag (assume-unchanged or skip-worktree)", owner],
    ["cannot locate the main checkout", owner],
    ["cannot read the box sync excludes", owner],
    ["cannot verify box sync excludes (.box.conf line 1 is not a comment)", owner],
    ["RECENSE_BOX=0 turns the box off", owner],
    ["box is not on PATH", owner],
    ["bin/box --check failed", owner],
    ["the aws command is not on PATH", owner],
    ["the aws command fails", owner],
    ["box cannot read the AWS profile boxes", owner],
    ["box would not use a box: recense not enabled on this machine", owner],
    ["a git identity with local scope is set; bin/wt checks only global and system identities", owner],
    ["Found replace refs", owner],
    ["Found a graft file", owner],
    ["check:public: private terms list required", owner],
    ["check:public refuses commits that would go to a box", owner],
    [".gate must be a directory in the checkout", owner],
    ["Found GIT_REPLACE_REF_BASE", owner],
    ["Found GIT_GRAFT_FILE", owner],
    ["Found GIT_SHALLOW_FILE", owner],
    ["Could not check for history overrides. Nothing was sent to a box", owner],
    ["a git identity with worktree scope is set; bin/wt checks only global and system identities", owner],
    ["a git identity with command scope is set; bin/wt checks only global and system identities", owner],
    ["Could not check the scope of the git identity. Nothing was changed", owner],
    ["This is not inside a git repository", owner],
    ["This repository layout is not supported: the git directory is not <checkout>/.git", owner],
    ["The repository layout is not trusted. Nothing was changed", owner],
    ["check:public: could not read git data", owner],
    ["check:public: could not read private terms list", owner],
    ["check:public: invalid line separator in private terms list at line 1", owner],
    ["check:public: inline comment in private terms list at line 1", owner],
    ["check:public: the private terms list holds no terms", owner],
    ["check:public: invalid commit range", owner],
    ["packing HEAD requires a full Git commit id", owner],
    ["prepare: RECENSE_GATE_CHANGED must be a full commit id", owner],
    ["prepare: a box copy needs pnpm gate, which sends HEAD as a full commit id", owner],
    ["prepare: RECENSE_GATE_MAIN must be a full commit id", owner],
    ["prepare: the packed HEAD must be a commit", owner],
    ["prepare: the gate snapshot must have a regular marker in this directory's own .git directory", owner],
    ["prepare: cannot prepare a gate snapshot: Git did not identify a work tree", owner],
    ["prepare: snapshot setup failed", owner],
    ["box would not use a box: box status named no routing", owner],
    ["install failed, exit 69", `fix what your own change broke, else ${owner}`],
  ] as const) {
    assert.equal(refusalStep(reason), step, reason);
    // No step but the owner's, or one on the agent's own work.
    assert(step.includes(owner) || step === "rerun the gate at the new head", reason);
  }
});
