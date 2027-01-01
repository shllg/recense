import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { prMerge } from "./github.ts";
import { land, syncMain } from "./history.ts";
import { commands, waitForPasses, whenNoPass } from "./pass.ts";
import { lockPath, readRegistry, registryPath, setAfterLockHookForTests, withRegistry } from "./registry.ts";
import { type Repo, resolveRepo } from "./repo.ts";
import { setup } from "./setup.ts";
import {
  approvedReview,
  commitFile,
  type Fixture,
  fakeCalls,
  fakeGithubOrigin,
  fixtureReviewDiff,
  githubPage,
  gitIn,
  installFake,
  installFakeRecense,
  makeFixture,
  makeTestEnv,
  runWt,
  sh,
} from "./test-support.ts";
import { WtError } from "./validate.ts";

function fixture(t: TestContext, { linkWorktrees = false } = {}) {
  const env = makeTestEnv({ ports: false });
  t.after(env.cleanup);
  const fx = makeFixture(env, { withBin: true });
  const repo = resolveRepo(fx.main);
  const wt = join(fx.main, "bin", "wt");
  if (linkWorktrees) {
    const target = join(env.root, "elsewhere");
    mkdirSync(target);
    mkdirSync(join(fx.main, ".claude"), { recursive: true });
    symlinkSync(target, repo.worktreesDir, "dir");
  }
  const ui = setup(repo, { branch: "ui" }).path;
  const pass = (cwd: string, ...args: string[]) => sh(cwd, wt, ["pass", ...args]);
  return { ...fx, repo, wt, ui, pass };
}

function threeHoursAgo(): string {
  return new Date(Date.now() - 3 * 60 * 60_000).toISOString();
}

function setStart(repo: Repo, start: string): void {
  withRegistry(repo, ({ worktrees }) => {
    assert.ok(worktrees.ui);
    worktrees.ui.passStartedAt = start;
  });
}

test("a registered worktree can start, resume and end a pass without changing the UI scope", (t) => {
  const { env, repo, main, ui, pass } = fixture(t);
  const script = join(import.meta.dirname, "../../../scripts/check-ui-scope.ts");
  const file = join(env.root, "snapshot.json");
  const head = gitIn(ui, "rev-parse", "HEAD");
  const digest = sh(ui, process.execPath, [script, "--snapshot", file]).replace("snapshot sha256: ", "");
  const check = () =>
    sh(ui, process.execPath, [script, "--since", head, "--snapshot", file, "--snapshot-sha256", digest]);

  assert.equal(pass(ui, "start"), "pass started");
  check();
  setStart(repo, threeHoursAgo());
  const before = Date.now();
  assert.equal(pass(ui, "start"), "pass started");
  const start = readRegistry(repo).worktrees.ui?.passStartedAt;
  assert.ok(start && Date.parse(start) >= before && Date.parse(start) <= Date.now());
  assert.equal(pass(ui, "end"), "pass ended");
  assert.equal(pass(ui, "end"), "no pass was open");
  assert.equal(pass(main, "wait"), "no pass is open");
  check();
});

test("restarting outside both tools drops the previous backend and ending removes both pass fields", async (t) => {
  const { repo, ui, wt, pass } = fixture(t);
  const before = readRegistry(repo).worktrees.ui;
  const startInBoth = async () => {
    const result = await runWt(wt, ["pass", "start"], { cwd: ui, env: { HC_TERMINAL_ID: "t2", HERDR_ENV: "1" } });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(readRegistry(repo).worktrees.ui?.passBackend, "both");
  };
  await startInBoth();
  pass(ui, "start");
  const restarted = readRegistry(repo).worktrees.ui;
  assert.ok(restarted?.passStartedAt);
  assert.equal(restarted.passBackend, undefined);
  await startInBoth();
  assert.equal(pass(ui, "end"), "pass ended");
  assert.deepEqual(readRegistry(repo).worktrees.ui, before);
});

test("pass recognises its own worktree through a symlinked .claude/worktrees", async (t) => {
  const { repo, ui, wt, pass } = fixture(t, { linkWorktrees: true });
  assert.equal(pass(ui, "start"), "pass started");
  setStart(repo, threeHoursAgo()); // A missed match must fail immediately instead of waiting.
  const result = await runWt(wt, ["pass", "wait"], { cwd: ui });
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /own UI finisher pass is still open/);
  assert.match(pass(ui, "clear", "ui"), /cleared pass/);
  pass(ui, "start");
  assert.equal(pass(ui, "end"), "pass ended");
});

test("pass refuses invalid commands, unregistered callers and waiting for one's own pass", async (t) => {
  const { env, main, repo, ui, wt, pass } = fixture(t);
  const other = join(env.root, "unregistered");
  gitIn(main, "worktree", "add", "--quiet", "-b", "other", other);
  for (const action of ["start", "end"]) {
    assert.equal((await runWt(wt, ["pass", action], { cwd: main })).code, 2);
    assert.equal((await runWt(wt, ["pass", action], { cwd: other })).code, 1);
  }
  for (const args of [[], ["stop"], ["clear"], ["clear", "constructor"], ["wait", "extra"]]) {
    assert.equal((await runWt(wt, ["pass", ...args], { cwd: main })).code, 2);
  }
  pass(ui, "start");
  const result = await runWt(wt, ["pass", "wait"], { cwd: ui });
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes(`${wt} pass end`));
  setStart(repo, threeHoursAgo());
  const old = await runWt(wt, ["pass", "wait"], { cwd: ui });
  assert.equal(old.code, 1);
  assert.match(old.stderr, /3h .*pass end/);
});

test("only main can clear another worktree's fresh pass, a linked worktree can clear one left behind", async (t) => {
  const { env, main, repo, ui, wt, pass } = fixture(t);
  const other = setup(repo, { branch: "other" }).path;
  installFake(env, "herdr", [
    { match: ["agent", "list"], stdout: JSON.stringify([{ cwd: other, status: "working" }]) },
  ]);
  pass(ui, "start");
  assert.equal((await runWt(wt, ["pass", "clear", "ui"], { cwd: other })).code, 1);
  assert.deepEqual(fakeCalls(env, "herdr"), []);
  assert.match(pass(main, "clear", "ui"), /ui.*\d/);
  assert.deepEqual(fakeCalls(env, "herdr"), [["agent", "list"]]);
  assert.equal(pass(main, "clear", "ui"), "no pass was open");
  setStart(repo, threeHoursAgo());
  assert.match(pass(other, "clear", "ui"), /ui.*3h/);
  assert.equal(pass(ui, "end"), "no pass was open");
});

const emptyHc = { match: ["ls", "--json"], stdout: '{"terminals":[]}' };
const emptyHerdr = { match: ["agent", "list"], stdout: "[]" };

for (const [backend, startEnv, reason] of [
  ["hc", { HC_TERMINAL_ID: "t2" }, /from herdr desktop \(hc\) is unavailable/],
  ["herdr", { HERDR_ENV: "1" }, /from herdr is unavailable/],
] as const) {
  test(`clear from main requires ${backend} to list agents when the pass started there`, async (t) => {
    const { env, main, repo, ui, wt, pass } = fixture(t);
    const before = readRegistry(repo).worktrees.ui;
    const started = await runWt(wt, ["pass", "start"], { cwd: ui, env: startEnv });
    assert.equal(started.code, 0, started.stderr);
    const open = readRegistry(repo).worktrees.ui;
    assert.ok(open?.passStartedAt);
    assert.equal(open.passBackend, backend);
    if (backend === "hc") installFake(env, "herdr", [emptyHerdr]);
    else installFake(env, "hc", [emptyHc]);
    const refused = await runWt(wt, ["pass", "clear", "ui"], { cwd: main });
    assert.equal(refused.code, 69, refused.stderr);
    assert.match(refused.stderr, reason);
    assert.deepEqual(readRegistry(repo).worktrees.ui, open);
    installFake(env, backend, [backend === "hc" ? emptyHc : emptyHerdr]);
    assert.match(pass(main, "clear", "ui"), /cleared pass/);
    assert.deepEqual(readRegistry(repo).worktrees.ui, before);
  });
}

test("clear from main keeps a pass while an agent is present or cannot be ruled out", async (t) => {
  const { env, main, repo, ui, wt, pass } = fixture(t);
  const start = threeHoursAgo();
  setStart(repo, start);
  const list = { match: ["ls", "--json"], stdout: JSON.stringify({ terminals: [{ address: "t2", state: "live" }] }) };
  const live = (info: object) => [
    list,
    { match: ["get", "t2", "--json"], stdout: JSON.stringify({ address: "t2", ...info }) },
  ];
  const incomplete = /could not list every agent.*may still be working/;
  for (const [herdr, hc, code, reason] of [
    [null, null, 69, incomplete],
    [null, live({ foreground: { cwd: ui }, status: { state: "idle" } }), 1, /agent is still/],
    [null, live({ cwd: ui, foreground: { cwd: main } }), 1, /agent is still/],
    [null, live({}), 1, /location is unknown/],
    [null, [{ code: 1 }], 69, /hc.*unavailable/],
    [{ code: 1 }, [emptyHc], 69, incomplete],
    [{ stdout: "{}" }, [emptyHc], 69, incomplete],
  ] as const) {
    if (herdr) installFake(env, "herdr", [herdr]);
    if (hc) installFake(env, "hc", [...hc]);
    const result = await runWt(wt, ["pass", "clear", "ui"], { cwd: main });
    assert.equal(result.code, code, result.stderr);
    assert.match(result.stderr, reason);
    assert.ok(result.stderr.includes(`Only the session in ${ui} or the owner may end the pass`));
    assert.match(result.stderr, /by running bin\/wt pass end there\./);
    assert.doesNotMatch(result.stderr, /run bin\/wt pass end/i);
    assert.equal(readRegistry(repo).worktrees.ui?.passStartedAt, start);
  }
  assert.match(pass(ui, "clear", "ui"), /cleared pass/);
  installFake(env, "herdr", [{ code: 1, stderr: '{"error":{"code":"server_not_running"}}' }]);
  installFake(env, "hc", [emptyHc]);
  setStart(repo, start);
  assert.match(pass(main, "clear", "ui"), /cleared pass/);
  installFake(env, "hc", live({ pid: 3, argv: ["sh"], foreground: { pid: 3, name: "sh", cwd: ui } }));
  setStart(repo, start);
  assert.match(pass(main, "clear", "ui"), /cleared pass/);
});

test("clear checks agents before locking and leaves a restarted pass alone", (t) => {
  const { env, repo } = fixture(t);
  setStart(repo, threeHoursAgo());
  installFake(env, "herdr", [emptyHerdr]);
  const restarted = new Date().toISOString();
  setAfterLockHookForTests(() => {
    assert.deepEqual(fakeCalls(env, "herdr"), [["agent", "list"]]);
    const registry = readRegistry(repo);
    assert.ok(registry.worktrees.ui);
    registry.worktrees.ui.passStartedAt = restarted;
    writeFileSync(registryPath(repo), JSON.stringify(registry));
  });
  t.after(() => setAfterLockHookForTests(null));
  const pass = commands.pass;
  assert.ok(pass);
  assert.throws(() => pass({ repo, args: ["clear", "ui"] }), { code: 1, message: /pass changed.*Nothing was cleared/ });
  assert.equal(readRegistry(repo).worktrees.ui?.passStartedAt, restarted);
});

test("an unreadable start time counts as left behind and registry data cannot steer the terminal", async (t) => {
  const { main, repo, wt } = fixture(t);
  const path = join(repo.worktreesDir, "odd\npath");
  mkdirSync(path);
  const branch = "odd\u001bbranch";
  withRegistry(repo, ({ worktrees }) => {
    assert.ok(worktrees.ui);
    worktrees[branch] = { ...worktrees.ui, path, passStartedAt: "unreadable" };
  });
  const result = await runWt(wt, ["pass", "wait"], { cwd: main });
  assert.equal(result.code, 69);
  assert.match(result.stderr, /unknown age/i);
  assert.ok(result.stderr.includes("odd?path") && result.stderr.includes("odd?branch"));
  assert.equal(result.stderr.trim().split("\n").length, 1);
});

test("a missing directory blocks neither the wait nor the move under the registry lock", (t) => {
  const { env, repo, main, ui, pass } = fixture(t);
  pass(ui, "start");
  assert.equal(
    whenNoPass(repo, () => assert.fail("moved during a pass")),
    null,
  );
  rmSync(ui, { recursive: true });
  assert.equal(pass(main, "wait"), "no pass is open");
  assert.deepEqual(
    whenNoPass(repo, () => readFileSync(lockPath(repo), "utf8").trim()),
    { value: String(process.pid) },
  );
  installFake(env, "hc", [{ code: 1 }]);
  assert.match(pass(main, "clear", "ui"), /cleared pass/);
  assert.deepEqual(fakeCalls(env, "hc"), []);
});

test("waiting for two worktrees continues after one ends and reports each start once", (t) => {
  const { repo, ui, pass } = fixture(t);
  const other = setup(repo, { branch: "other" }).path;
  pass(ui, "start");
  pass(other, "start");
  const stderr = t.mock.method(process.stderr, "write", () => true);
  let polls = 0;
  t.mock.method(Atomics, "wait", () => {
    polls++;
    if (polls === 1) pass(ui, "end");
    else if (polls === 2) pass(other, "start");
    else if (polls === 3) pass(other, "end");
    else assert.fail("wait continued with no open passes");
    return "timed-out";
  });
  assert.equal(waitForPasses(repo, "Stopped."), true);
  assert.equal(waitForPasses(repo, "Stopped."), false);
  assert.equal(polls, 3);
  const lines = stderr.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(lines.filter((line) => line.includes(ui)).length, 1);
  assert.equal(lines.filter((line) => line.includes(other)).length, 2);
});

function prepareMerge(fx: Fixture, head: string): void {
  gitIn(fx.main, "push", "--quiet", fx.origin, `${head}:refs/pull/7/head`);
  fakeGithubOrigin(fx.env, fx);
  const pr = {
    number: 7,
    baseRefName: "main",
    headRefName: "feature",
    isCrossRepository: false,
    state: "OPEN",
    headRefOid: head,
    title: "Add a file",
    body: "Description",
  };
  const pullRequest = {
    body: pr.body,
    createdAt: "2020-01-01T00:00:00Z",
    lastEditedAt: null,
    autoMergeRequest: null,
    closingIssuesReferences: { nodes: [], pageInfo: { hasNextPage: false } },
  };
  installFake(fx.env, "gh", [
    { match: ["pr", "view", "7"], times: 1, stdout: JSON.stringify(pr) },
    { match: ["api", "graphql"], stdout: githubPage({ mergeQueue: null, pullRequest }) },
    { match: ["pr", "merge", "7"] },
    {
      match: ["pr", "view", "7"],
      stdout: JSON.stringify({ state: "MERGED", headRefOid: head, mergeCommit: { oid: head } }),
    },
  ]);
}

function change(t: TestContext) {
  const fx = fixture(t);
  const cwd = setup(fx.repo, { branch: "feature" }).path;
  const head = commitFile(cwd, "feature.txt", "a change\n");
  const review = approvedReview("feature", head, fixtureReviewDiff(cwd, "main", head));
  installFakeRecense(fx.env, head, [review]);
  return { ...fx, cwd, head, review };
}

for (const [command, outcome] of [
  ["sync-main", "main did not move."],
  ["land", "Nothing was changed."],
  ["pr merge", "Nothing was merged."],
] as const) {
  test(`${command} refuses a pass left behind and waits for a live pass before changing anything`, async (t) => {
    const fx = change(t);
    const { env, main, repo, wt, ui, cwd, head, pass } = fx;
    const args = command === "pr merge" ? ["pr", "merge", "--pr", "7"] : [command];
    if (command === "sync-main") gitIn(cwd, "push", "--quiet", fx.origin, "HEAD:refs/heads/main");
    else args.push("--match-head", head, "--subject", "Add a file", "--body", "Body");
    if (command === "pr merge") prepareMerge(fx, head);
    const before = gitIn(main, "show-ref");
    const unchanged = () => {
      assert.equal(gitIn(main, "show-ref"), before);
      assert.equal(readRegistry(repo).worktrees.feature?.landedAs, undefined);
      assert.deepEqual(fakeCalls(env, "gh"), []);
      assert.deepEqual(fakeCalls(env, "recense"), []);
    };

    setStart(repo, threeHoursAgo());
    const stale = await runWt(wt, args, { cwd });
    assert.equal(stale.code, 69, stale.stderr);
    assert.ok(stale.stderr.includes(ui) && stale.stderr.includes("3h"));
    assert.ok(stale.stderr.includes(`${wt} pass clear ui`));
    assert.ok(stale.stderr.trimEnd().endsWith(outcome));
    unchanged();
    installFake(env, "hc", [emptyHc]);
    pass(main, "clear", "ui");

    pass(ui, "start");
    const waiting = Promise.withResolvers<string>();
    const done = runWt(wt, args, {
      cwd,
      onStderr(text) {
        if (text.includes("\n")) waiting.resolve(text);
      },
    });
    try {
      const line = await Promise.race([
        waiting.promise,
        done.then((r) => assert.fail(`exited before waiting: ${r.stderr}`)),
      ]);
      assert.match(line, /^waiting: /);
      assert.ok(line.includes(ui) && line.includes(`${wt} pass clear ui`));
      unchanged();
    } finally {
      pass(ui, "end");
    }
    let result = await done;
    assert.equal(result.stderr.match(/^waiting: /gm)?.length, 1);
    if (command !== "sync-main") {
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /pass is over.*checks .*may be stale.*run .*checks.*command again/i);
      assert.ok(result.stderr.trimEnd().endsWith(outcome));
      unchanged();
      result = await runWt(wt, args, { cwd });
    }
    assert.equal(result.code, 0, result.stderr);
    if (command === "pr merge") {
      assert.equal(result.stdout.trim(), `MERGED ${head}`);
      assert.equal(gitIn(main, "show-ref"), before);
    } else {
      assert.equal(gitIn(main, "rev-parse", "main^{tree}"), gitIn(cwd, "rev-parse", "HEAD^{tree}"));
    }
  });
}

test("pr merge waits for a pass started during the closing check and never calls gh pr merge", (t) => {
  const fx = change(t);
  const { env, cwd, head, ui, pass } = fx;
  prepareMerge(fx, head);
  const args = { pr: "7", matchHead: head, subject: "Add a file", body: "Body" };
  const now = () => {
    pass(ui, "start");
    return Date.now();
  };
  t.mock.method(process.stderr, "write", () => true);
  t.mock.method(Atomics, "wait", () => {
    assert.equal(fakeCalls(env, "recense").length, 2);
    pass(ui, "end");
    return "timed-out";
  });
  assert.throws(() => prMerge(resolveRepo(cwd), args, now), { code: 1, message: /stale.*Nothing was merged/ });
  assert.ok(!fakeCalls(env, "gh").some((args) => args.includes("merge")));
});

test("land refuses an approval withdrawn while waiting for the registry lock", (t) => {
  const { env, repo, main, cwd, head, review } = change(t);
  const before = gitIn(main, "rev-parse", "main");
  setAfterLockHookForTests(() => {
    if (readRegistry(repo).worktrees.feature?.landedAs) {
      installFakeRecense(env, head, [{ ...review, state: "open", approved: null }]);
    }
  });
  t.after(() => setAfterLockHookForTests(null));
  assert.throws(() => land(resolveRepo(cwd), cwd, "Add a file", "", head), {
    code: 1,
    message: /published, not approved.*main did not move\. landedAs .*backup:/,
  });
  assert.equal(gitIn(main, "rev-parse", "main"), before);
});

test("sync-main refuses a local hooks path set during the wait before fetching", (t) => {
  const { main, repo, origin, cwd, ui, pass } = change(t);
  gitIn(cwd, "push", "--quiet", origin, "HEAD:refs/heads/main");
  const before = gitIn(main, "show-ref");
  pass(ui, "start");
  t.mock.method(process.stderr, "write", () => true);
  t.mock.method(Atomics, "wait", () => {
    pass(ui, "end");
    gitIn(main, "config", "--local", "core.hooksPath", "/dev/null");
    return "timed-out";
  });
  assert.throws(() => syncMain(repo), { code: 69, message: /core\.hooksPath/ });
  assert.equal(gitIn(main, "show-ref"), before);
  assert.equal(waitForPasses(repo, "Stopped."), false);
});

for (const [command, setHooksPath] of [
  ["sync-main", false],
  ["land", false],
  ["land", true],
] as const) {
  const name = setHooksPath
    ? "land reports the created commit when core.hooksPath is set during a late wait"
    : `${command} checks again under the lock when a pass starts just before main can move`;
  test(name, (t) => {
    const { env, main, origin, repo, ui, cwd, head, pass } = change(t);
    if (command === "sync-main") gitIn(cwd, "push", "--quiet", origin, "HEAD:refs/heads/main");
    const before = gitIn(main, "rev-parse", "main");
    let attempts = 0;
    setAfterLockHookForTests(() => {
      const registry = readRegistry(repo);
      if (command === "land" && !registry.worktrees.feature?.landedAs) return;
      assert.ok(registry.worktrees.ui);
      // Simulate a start that won the lock. The second pass is already too old to wait for.
      registry.worktrees.ui.passStartedAt = ++attempts === 1 ? new Date().toISOString() : threeHoursAgo();
      writeFileSync(registryPath(repo), JSON.stringify(registry));
    });
    t.after(() => setAfterLockHookForTests(null));
    t.mock.method(process.stderr, "write", () => true);
    t.mock.method(Atomics, "wait", () => {
      assert.equal(attempts, 1);
      assert.equal(gitIn(main, "rev-parse", "main"), before);
      pass(ui, "end");
      if (setHooksPath) gitIn(main, "config", "--local", "core.hooksPath", "/dev/null");
      return "timed-out";
    });
    const run = command === "land" ? () => land(resolveRepo(cwd), cwd, "Add a file", "", head) : () => syncMain(repo);
    assert.throws(run, (error: unknown) => {
      assert.ok(error instanceof WtError);
      if (command === "land") {
        assert.equal(error.code, setHooksPath ? 69 : 1);
        assert.match(error.message, setHooksPath ? /core\.hooksPath/ : /stale/);
        assert.match(error.message, /The commit was created\. main did not move\. landedAs .*backup:/);
        assert.doesNotMatch(error.message, /Nothing was changed\./);
        assert.equal(fakeCalls(env, "recense").length, 1);
      } else {
        assert.equal(error.code, 69);
        assert.ok(error.message.includes(ui));
      }
      return true;
    });
    assert.equal(attempts, command === "land" ? 1 : 2);
    assert.equal(gitIn(main, "rev-parse", "main"), before);
  });
}
