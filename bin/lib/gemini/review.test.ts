import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Duplex, duplexPair } from "node:stream";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { answer, reviewArgs, signInValues, stored, unavailable } from "./answer.ts";
import { destination, proxy } from "./proxy.ts";
import { main, realOptions, snapshot } from "./review.ts";
import { bundle, type Options } from "./sandbox.ts";
import { tunnel } from "./tunnel.ts";

const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
}).trim();
const finding = {
  file: "note",
  line: 1,
  class: "blocking",
  claim: "Lost edit",
  evidence: "First line",
  inChange: true,
};
const success = { status: "SUCCESS", structured_output: { findings: [finding] } };
const loginName = "antigravity-oauth-token";
const sandboxHome = join("/home", "reviewer");
const reviewer = join(sandboxHome, ".gemini/config/agents/reviewer.md");
const linkTarget = join("/proc/self/root", sandboxHome, ".gemini/antigravity-cli", loginName);
const fake = `#!${process.execPath}
const fs = require("node:fs");
const root = __dirname + "/";
const args = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(root + "plan"));
const settings = JSON.parse(fs.readFileSync(3, "utf8"));
if (args.at(-1) === "") {
  fs.writeFileSync(root + "probes", JSON.stringify(args));
  process.exit(plan.probe ?? 0);
}
const login = args.includes("login");
const review = args[args.indexOf("/review") - 1];
const home = args[args.indexOf("--bind") + 1];
const snapshot = login ? {home} : {
  review, tokenSize: fs.readFileSync(4).length,
  diff: fs.readFileSync(review + "/change.diff", "utf8"),
  list: fs.readFileSync(review + "/files.txt", "utf8"),
  note: fs.readFileSync(review + "/files/note", "utf8"),
  files: fs.readdirSync(review + "/files"),
  contents: (plan.inspect ?? []).map(name => {
    const path = review + "/files/" + name;
    if (!fs.lstatSync(path).isFile()) throw new Error("Expected a regular file");
    return fs.readFileSync(path).toString("hex");
  }),
};
fs.appendFileSync(root + "runs", JSON.stringify({args, settings, ...snapshot}) + "\\n");
if (login && plan.login) {
  const dir = home + "/.gemini/antigravity-cli";
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(dir + "/${loginName}", plan.login);
  fs.writeFileSync(dir + "/other", "discard");
}
if (plan.hang) setInterval(() => {}, 1000);
else if (plan.large) process.stdout.write(" ".repeat(4 * 1024 * 1024) + "{}");
else {
  if (!login) console.log(plan.raw ?? JSON.stringify(plan.output));
  process.exitCode = plan.code ?? 0;
}
`;

function scratch(t: TestContext, check?: (root: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gem-test-")));
  t.after(() => {
    try {
      check?.(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  return root;
}

function fixture(t: TestContext) {
  const root = scratch(t, (path) => {
    assert(!existsSync(join(path, "owner/wrong")));
    assert(!readdirSync(path).some((entry) => entry.startsWith("gemini-")));
  });
  const home = join(root, "owner");
  const cwd = join(root, "tree");
  const bwrap = join(root, "bwrap.cjs");
  const ca = join(root, "bundle.crt");
  const program = join(home, ".local/bin/agy");
  const token = join(home, ".local/state/recense-gemini", loginName);
  const rounds = join(cwd, ".wt/gemini");
  for (const dir of [cwd, dirname(program), dirname(token)]) mkdirSync(dir, { recursive: true });
  writeFileSync(program, Buffer.from([127, 69, 76, 70]), { mode: 0o600 });
  writeFileSync(token, "sample", { mode: 0o600 });
  writeFileSync(bwrap, fake, { mode: 0o700 });
  writeFileSync(ca, "fixture");
  writeFileSync(join(root, "agy"), '#!/bin/sh\necho wrong > "$HOME/wrong"\nexit 1\n', { mode: 0o700 });

  // Give git a private, empty configuration too. Only disposable fixture repositories live here.
  const env = process.env;
  const tmp = env.TMPDIR;
  env.TMPDIR = root;
  process.env = {
    HOME: home,
    TMPDIR: root,
    PATH: `${root}:${dirname(gitPath)}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOST_ONLY: "sample",
  };
  t.after(() => {
    process.env = env;
    if (tmp === undefined) delete env.TMPDIR;
    else env.TMPDIR = tmp;
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env: process.env, encoding: "utf8", stdio: "pipe" }).trim();
  function commit(text: string) {
    writeFileSync(join(cwd, "note"), text);
    git("add", "note");
    git("-c", "user.name=Tester", "-c", "user.email=test@example.invalid", "commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  }
  function repository(withBase = true) {
    git("init", "--quiet", "-b", "main");
    const base = commit("before\n");
    if (withBase) git("update-ref", "refs/remotes/origin/main", base);
    const head = commit("after\n");
    writeFileSync(join(cwd, "note"), "unstaged");
    writeFileSync(join(cwd, "untracked"), "private");
    return { base, head };
  }
  const plan = (data: object) => writeFileSync(join(root, "plan"), JSON.stringify(data));
  plan({ output: success });
  const runs = () => {
    const path = join(root, "runs");
    return existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  };
  const stdout = t.mock.method(console, "log", () => {});
  const stderr = t.mock.method(console, "error", () => {});
  const diagnostics = () => stderr.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
  const options = { home, cwd, bwrap, ca };
  async function review(round = "1", overrides: Partial<Options> = {}) {
    const before = stdout.mock.callCount();
    assert.equal(await main(["review", "--round", round], { ...options, ...overrides }), 0);
    assert.equal(stdout.mock.callCount(), before + 1);
    return JSON.parse(stdout.mock.calls[before]?.arguments[0]);
  }
  return {
    ...options,
    root,
    program,
    token,
    rounds,
    plan,
    options,
    git,
    commit,
    repository,
    runs,
    review,
    diagnostics,
  };
}

test("fixtures put the caller's git directory immediately after their own", (t) => {
  const f = fixture(t);
  assert.deepEqual(process.env.PATH?.split(":").slice(0, 2), [f.root, dirname(gitPath)]);
});

test("the real sandbox needs Linux, bubblewrap and a system CA bundle", () => {
  assert.equal(realOptions("darwin"), undefined);
  const bwrap = "/usr/bin/bwrap";
  const ca = [bundle, "/etc/pki/tls/certs/ca-bundle.crt"].find(existsSync);
  assert.deepEqual(
    realOptions("linux"),
    existsSync(bwrap) && ca ? { home: homedir(), cwd: process.cwd(), bwrap, ca } : undefined,
  );
});

type Fixture = ReturnType<typeof fixture>;
const preflight: [string, Parameters<typeof unavailable>[0], (f: Fixture) => void][] = [
  [
    "switched off",
    "off",
    (f) => {
      process.env.RECENSE_GEMINI = "0";
      rmSync(f.bwrap);
    },
  ],
  [
    "missing sandbox",
    "sandbox",
    (f) => {
      rmSync(f.bwrap);
      rmSync(f.program);
    },
  ],
  ["missing CA bundle", "sandbox", (f) => rmSync(f.ca)],
  ["missing program", "program", (f) => rmSync(f.program)],
  ["script in place of the binary", "program", (f) => writeFileSync(f.program, "#!/bin/sh\nexit 0")],
  ["writable program", "program", (f) => chmodSync(f.program, 0o622)],
  [
    "symlinked program",
    "program",
    (f) => {
      rmSync(f.program);
      symlinkSync(process.execPath, f.program);
    },
  ],
  ["missing sign-in", "login", (f) => rmSync(f.token)],
  ["empty sign-in", "login", (f) => writeFileSync(f.token, "")],
  ["whitespace sign-in", "login", (f) => writeFileSync(f.token, " \t\n")],
  ["sign-in without values", "login", (f) => writeFileSync(f.token, "{}")],
  ["public sign-in", "login", (f) => chmodSync(f.token, 0o640)],
  [
    "symlinked sign-in",
    "login",
    (f) => {
      rmSync(f.token);
      symlinkSync(f.program, f.token);
    },
  ],
  ["sandbox cannot start", "probe", (f) => f.plan({ probe: 1 })],
];

for (const [label, key, change] of preflight) {
  test(`${label} leaves no claim and starts no program`, async (t) => {
    const f = fixture(t);
    change(f);
    assert.deepEqual(await f.review(), unavailable(key));
    assert.deepEqual(f.runs(), []);
    assert.equal(existsSync(join(f.root, "probes")), key === "probe");
    assert(!existsSync(f.rounds));
  });
}

test("one review per round uses the pinned program, committed change, settings and schema", async (t) => {
  const f = fixture(t);
  const ids = f.repository();
  const result = await f.review();
  assert.deepEqual(
    result,
    { status: "REVIEWED", model: "gemini-4-neon-high", ...ids, findings: [finding] },
    f.diagnostics(),
  );
  assert.deepEqual(await f.review(), result);
  assert.equal(f.runs().length, 1);
  const { args, tokenSize, settings, diff, files, note, review } = f.runs()[0];
  assert.equal(args[args.indexOf("/opt/agy") - 1], f.program);
  assert.equal(args[args.indexOf(bundle) - 1], f.ca);
  assert.equal(args[args.indexOf("--agent") + 1], "reviewer");
  const mount = args.indexOf(reviewer);
  assert.deepEqual(args.slice(mount - 2, mount), ["--ro-bind", join(import.meta.dirname, "reviewer.md")]);
  const probe = JSON.parse(readFileSync(join(f.root, "probes"), "utf8"));
  assert(!probe.includes(reviewer) && !probe.includes("--agent"));
  const helper = probe.indexOf("/opt/tunnel.ts");
  assert.deepEqual(probe.slice(helper - 2, helper), ["--ro-bind", join(import.meta.dirname, "tunnel.ts")]);
  assert.equal(args[args.indexOf("--model") + 1], "gemini-4-neon-high");
  assert.equal(args[args.indexOf("--output-format") + 1], "json");
  assert.equal(JSON.parse(args.at(-1)).properties.findings.maxItems, 50);
  assert.match(args[args.indexOf("-p") + 1], /files\/AGENTS.md/);
  assert(args.includes("--new-session"));
  assert.equal(tokenSize, 6);
  assert(!args.includes(f.token));
  const folder = join(sandboxHome, ".gemini/antigravity-cli");
  for (const [fd, file] of [
    ["3", "settings.json"],
    ["4", loginName],
  ] as const) {
    const index = args.indexOf(join(folder, file));
    assert.deepEqual(args.slice(index - 4, index), ["--perms", "0600", "--file", fd]);
  }
  assert.deepEqual(settings, {
    agentMode: "",
    permissions: {
      allow: ["read_file(*)"],
      deny: [
        "command(*)",
        "read_url(*)",
        "execute_url(*)",
        "mcp(*)",
        "write_file(*)",
        `read_file(${sandboxHome})`,
        "read_file(/proc)",
        "read_file(/etc)",
        "read_file(/dev)",
      ],
    },
  });
  assert.match(diff, /-before\n\+after/);
  assert.deepEqual(files, ["note"]);
  assert.equal(note, "after\n");
  assert(!existsSync(review));
  const head = f.commit("later\n");
  assert.deepEqual(await f.review(), unavailable("started"));
  assert.deepEqual(await f.review("final"), { ...result, head });
  assert.equal(f.runs().length, 2);
});

test("the reviewer has only read_file and finish and cannot start subagents", () => {
  const header = readFileSync(join(import.meta.dirname, "reviewer.md"), "utf8").split(/^---$/m)[1];
  assert(header);
  assert.match(header, /^name: reviewer$/m);
  assert.match(header, /^excludeDefaultComponents: true$/m);
  assert.match(header, /^mainAgent: true$/m);
  assert.match(header, /^subagent: false$/m);
  assert.match(header, /^model: inherit$/m);
  const tools = header.match(/^tools:\n((?: +-.+\n)+)/m)?.[1];
  assert.equal(tools, "  - read_file\n  - finish\n");
});

test("the review prompt uses absolute paths for the diff, file list and snapshot", () => {
  const prompt = reviewArgs[reviewArgs.indexOf("-p") + 1];
  assert(prompt);
  assert(prompt.includes("When the diff only says that a file is binary, open that file and judge it yourself."));
  for (const path of ["change.diff", "files.txt", "files/AGENTS.md", "files/.claude/rules/"])
    assert(prompt.includes(`/review/${path}`), path);
  assert.doesNotMatch(prompt, /(?<!\/review\/)(?:change\.diff|files\.txt|files\/)/);
});

for (const source of ["branch", "worktree", "info/attributes", "core.attributesFile", "XDG_CONFIG_HOME"]) {
  test(`attributes in the ${source} cannot hide or rewrite the committed change`, async (t) => {
    const f = fixture(t);
    f.repository();
    const attrs = "note export-ignore export-subst -diff\nexpanded export-subst\n";
    const text = "full line $Format:%H$\n";
    const path = join(f.cwd, ".gitattributes");
    if (source === "branch") {
      writeFileSync(path, attrs);
      f.git("add", ".gitattributes");
    }
    writeFileSync(join(f.cwd, "expanded"), text);
    f.git("add", "expanded");
    f.commit(text);
    if (source === "worktree") writeFileSync(path, attrs);
    if (source === "info/attributes") {
      mkdirSync(join(f.cwd, ".git/info"), { recursive: true });
      writeFileSync(join(f.cwd, ".git/info/attributes"), attrs);
    }
    if (source === "core.attributesFile") {
      const file = join(f.root, "attributes");
      writeFileSync(file, attrs);
      f.git("config", "core.attributesFile", file);
    }
    if (source === "XDG_CONFIG_HOME") {
      process.env.XDG_CONFIG_HOME = f.root;
      mkdirSync(join(f.root, "git"));
      writeFileSync(join(f.root, "git/attributes"), attrs);
    }
    f.plan({ output: success, inspect: ["expanded"] });
    assert.equal((await f.review()).status, "REVIEWED", f.diagnostics());
    const [{ note, diff, contents, files }] = f.runs();
    assert.equal(note, text);
    assert.deepEqual(contents, [Buffer.from(text).toString("hex")]);
    assert.equal(files.includes(".gitattributes"), source === "branch");
    assert(diff.includes(`-before\n+${text}`));
  });
}

test("the snapshot preserves bytes and writes links as text, with ignored gitlinks only in the diff", async (t) => {
  const f = fixture(t);
  const { head } = f.repository();
  mkdirSync(join(f.cwd, "sub"));
  const files = {
    ".gitmodules": Buffer.from('[submodule "module"]\n\tpath = module\n\turl = ./module\n\tignore = all\n'),
    executable: Buffer.from("#!/bin/sh\nexit 0\n"),
    "sub/empty": Buffer.alloc(0),
    binary: Buffer.from([0, 10, 255, 13, 0, 128]),
    "café notes": Buffer.from("one\r\ntwo"),
  };
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(f.cwd, name), content, { mode: name === "executable" ? 0o700 : 0o600 });
  symlinkSync(linkTarget, join(f.cwd, "shortcut"));
  f.git("add", ...Object.keys(files), "shortcut");
  f.git("update-index", "--add", "--cacheinfo", `160000,${head},module`);
  f.commit("with files\n");
  f.plan({ output: success, inspect: [...Object.keys(files), "shortcut"] });
  assert.equal((await f.review()).status, "REVIEWED", f.diagnostics());
  const [run] = f.runs();
  assert(run.diff.includes(`+Subproject commit ${head}`));
  assert(!run.files.includes("module"));
  assert.equal(run.list, ".gitmodules\nbinary\ncafé notes\nexecutable\nnote\nshortcut\nsub/empty\n");
  assert.deepEqual(
    run.contents,
    [...Object.values(files), Buffer.from(linkTarget)].map((bytes) => bytes.toString("hex")),
  );
});

test("one batch supplies exact byte counts for ordinary, empty and symlink blobs", (t) => {
  const root = scratch(t);
  const id = "a".repeat(40);
  const other = "b".repeat(40);
  const empty = "c".repeat(40);
  const tree = Buffer.from(
    `100755 blob ${id}\tsub/café notes\0` +
      `100644 blob ${empty}\tempty\0` +
      `160000 commit ${id}\tmodule\0` +
      `120000 blob ${other}\tlink\0`,
  );
  const binary = Buffer.from([0, 10, 255, 13]);
  const batch = t.mock.fn((input: Buffer) => {
    assert.equal(input.toString(), `${id}\n${empty}\n${other}\n`);
    return Buffer.concat([
      Buffer.from(`${id} blob 4\n`),
      binary,
      Buffer.from(`\n${empty} blob 0\n\n${other} blob ${linkTarget.length}\n${linkTarget}\n`),
    ]);
  });
  assert.deepEqual(snapshot(root, tree, batch), ["sub/café notes", "empty", "link"]);
  assert.equal(batch.mock.callCount(), 1);
  assert.deepEqual(readFileSync(join(root, "sub/café notes")), binary);
  assert.equal(statSync(join(root, "empty")).size, 0);
  assert(!existsSync(join(root, "module")));
  assert(lstatSync(join(root, "link")).isFile());
  assert.equal(readFileSync(join(root, "link"), "utf8"), linkTarget);
});

test("unsafe paths, missing objects and malformed batches stop the snapshot", (t) => {
  const root = scratch(t);
  const id = "a".repeat(40);
  const tree = (name: string) => Buffer.from(`100644 blob ${id}\t${name}\0`);
  for (const name of ["", "/absolute", "a//b", "a/", "./file", "a/../file", "../file"]) {
    assert.throws(() => snapshot(root, tree(name), () => assert.fail("read an unsafe path")), /Unsafe tree path/);
  }
  for (const reply of [`${id} missing\n`, `${id} blob 2\na\n`, `${"b".repeat(40)} blob 0\n\n`, ""]) {
    assert.throws(() => snapshot(root, tree("note"), () => Buffer.from(reply)), /blob/);
  }
  assert.deepEqual(readdirSync(root), []);
});

test("incomplete, corrupt or untrusted claims never permit retries or contribute public text", async (t) => {
  const f = fixture(t);
  const { head, base } = f.repository();
  mkdirSync(f.rounds, { recursive: true });
  for (const data of [
    "{",
    JSON.stringify({ head, base }),
    JSON.stringify({ head, base, answer: { status: "UNAVAILABLE", reason: "private" } }),
  ]) {
    writeFileSync(join(f.rounds, "1.json"), data);
    assert.deepEqual(await f.review(), unavailable("started"));
  }
  assert.deepEqual(f.runs(), []);
});

test("a missing merge base leaves the round unclaimed", async (t) => {
  const f = fixture(t);
  const { base } = f.repository(false);
  assert.deepEqual(await f.review(), unavailable("error"));
  assert(!existsSync(join(f.rounds, "1.json")));
  assert.deepEqual(f.runs(), []);
  f.git("update-ref", "refs/remotes/origin/main", base);
  assert.equal((await f.review()).status, "REVIEWED", f.diagnostics());
});

test("a new merge base at the same head blocks replay and another run", async (t) => {
  const f = fixture(t);
  const { head } = f.repository();
  assert.equal((await f.review()).status, "REVIEWED", f.diagnostics());
  f.plan({ code: 1 });
  assert.deepEqual(await f.review("final"), unavailable("failed"));
  f.git("update-ref", "refs/remotes/origin/main", head);
  for (const round of ["1", "final"]) assert.deepEqual(await f.review(round), unavailable("started"));
  assert.equal(f.runs().length, 2);
});

const malformed = "The Gemini findings have the wrong shape.";
const failures: [string, Parameters<typeof unavailable>[0], object][] = [
  ["nonzero exit", "failed", { code: 1, output: { ...success, error: "private" } }],
  ["zero exit with ERROR", "failed", { output: { status: "ERROR", error: "private" } }],
  ["wrong shape", "shape", { output: { status: "SUCCESS", structured_output: { findings: ["private"] } } }],
  ["oversize answer", "shape", { large: true }],
  ["timeout", "timeout", { hang: true }],
];

for (const [name, key, plan] of failures) {
  test(`${name} gives a fixed reason and is stored without retry`, async (t) => {
    const f = fixture(t);
    const ids = f.repository();
    f.plan(plan);
    const result = await f.review("1", key === "timeout" ? { timeoutMs: 500 } : {});
    assert.deepEqual(result, unavailable(key));
    assert(!result.reason.includes("private"));
    if (key === "failed") assert.equal(f.diagnostics(), "private");
    if (name === "wrong shape") assert.equal(f.diagnostics(), malformed);
    assert.deepEqual(JSON.parse(readFileSync(join(f.rounds, "1.json"), "utf8")), { ...ids, answer: result });
    const runs = f.runs().length;
    if (key === "timeout") assert(runs === 0 || runs === 1);
    else assert.equal(runs, 1);
    f.plan({ output: success });
    assert.deepEqual(await f.review(), result);
    assert.equal(f.runs().length, runs);
  });
}

const sampleValue = "synthetic sign-in value";
const escapedValue = sampleValue.replace("s", "\\u0073");
const rejected = "The Gemini answer held sign-in data.";

test("program errors are bounded and malformed findings give only a fixed diagnostic", (t) => {
  const stderr = t.mock.method(console, "error", () => {});
  const error = `unknown\nmodel\u202e${"x".repeat(300)}`;
  const expected = `unknown model ${"x".repeat(286)}`;
  const run = (output: object, failure?: "failed") => answer("a", "b", JSON.stringify(output), [], failure);
  assert.deepEqual(run({ ...success, error }, "failed"), unavailable("failed"));
  assert.deepEqual(run({ status: "ERROR", error }), unavailable("failed"));
  assert.deepEqual(run({ status: "SUCCESS", structured_output: { findings: [null] }, error }), unavailable("shape"));
  assert.equal(run({ ...success, error }).status, "REVIEWED");
  assert.deepEqual(run({ status: "ERROR", error: "" }), unavailable("failed"));
  assert.deepEqual(run({ status: "ERROR", error: { message: "private" } }), unavailable("failed"));
  assert.deepEqual(
    stderr.mock.calls.map((call) => call.arguments),
    [[expected], [expected], [malformed]],
  );
});

const access = `ya29.${"Aa0-.".repeat(4)}`;
const refresh = `1//${"Bb1_-".repeat(4)}`;
const withEvidence = (value: string) => JSON.stringify(success).replace(finding.evidence, value);
const withError = (value: string) => JSON.stringify({ status: "ERROR", error: `invalid ${value}` });

for (const [name, raw] of [
  ["plain sign-in data", withEvidence(sampleValue)],
  ["JSON-escaped sign-in data", withEvidence(escapedValue)],
  ["access token in error", withError(access)],
  ["refresh token in error", withError(refresh)],
  ["access token in evidence", withEvidence(access)],
  ["refresh token in evidence", withEvidence(refresh)],
] as const) {
  test(`${name} never reaches the answer, diagnostics or cache`, async (t) => {
    const f = fixture(t);
    const ids = f.repository();
    writeFileSync(f.token, JSON.stringify({ nested: [{ value: sampleValue }] }));
    f.plan({ raw });
    const failure = unavailable("failed");
    assert.deepEqual(await f.review(), failure);
    assert.equal(f.diagnostics(), rejected);
    assert.deepEqual(JSON.parse(readFileSync(join(f.rounds, "1.json"), "utf8")), { ...ids, answer: failure });
    assert.deepEqual(await f.review(), failure);
    assert.equal(f.runs().length, 1);
  });
}

test("refreshed tokens are rejected without known secrets, but short prefixes pass", (t) => {
  const path = join(scratch(t), "1.json");
  const stderr = t.mock.method(console, "error", () => {});
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const cached = JSON.stringify({ head, base, answer: answer(head, base, JSON.stringify(success)) });
  for (const token of [access, refresh]) {
    const escaped = token.replace("-", "\\u002d");
    for (const raw of [`invalid ${token}`, withError(token), withEvidence(token), withEvidence(escaped)]) {
      assert.deepEqual(answer(head, base, raw), unavailable("failed"));
    }
    writeFileSync(path, cached.replace(finding.evidence, escaped));
    assert.deepEqual(stored(path, head, base), unavailable("failed"));
  }
  for (const short of ["ya29.", "1//", access.slice(0, -1), refresh.slice(0, -1)]) {
    assert.equal(answer(head, base, withEvidence(short)).status, "REVIEWED");
  }
  assert.equal(stderr.mock.callCount(), 10);
  for (const call of stderr.mock.calls) assert.deepEqual(call.arguments, [rejected]);
});

test("positional sign-in reads keep the descriptor at byte zero and collect only qualifying values", (t) => {
  const path = join(scratch(t), "sample");
  function read(text: string) {
    writeFileSync(path, text);
    const fd = openSync(path, "r");
    try {
      const values = signInValues(fd);
      assert.equal(readFileSync(fd, "utf8"), text);
      return values;
    } finally {
      closeSync(fd);
    }
  }
  assert.deepEqual(read(JSON.stringify({ [sampleValue]: ["a".repeat(15), 42, false] })), []);
  assert.deepEqual(read(JSON.stringify(["a".repeat(16), { nested: sampleValue }])), ["a".repeat(16), sampleValue]);
  assert.deepEqual(read(` \n${sampleValue}\n`), [sampleValue]);
});

test("sign-in checks precede diagnostics, truncation and cache replay", (t) => {
  const path = join(scratch(t), "1.json");
  const stderr = t.mock.method(console, "error", () => {});
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const secrets = [sampleValue];
  for (const raw of [
    `invalid ${sampleValue}`,
    JSON.stringify({ ...success, response: sampleValue }),
    JSON.stringify({ status: "ERROR", error: sampleValue }),
    JSON.stringify({ status: "ERROR", error: sampleValue.replace(" ", "\t") }),
    `{"status":"ERROR","error":"${escapedValue}"}`,
    JSON.stringify(success).replace(finding.claim, "a".repeat(1200) + escapedValue),
    JSON.stringify(success).replace(finding.evidence, escapedValue),
    JSON.stringify(success).replace(finding.file, escapedValue),
  ]) {
    assert.deepEqual(answer(head, base, raw, secrets), unavailable("failed"));
    assert.deepEqual(stderr.mock.calls.at(-1)?.arguments, [rejected]);
  }
  const cached = JSON.stringify({ head, base, answer: answer(head, base, JSON.stringify(success)) });
  writeFileSync(path, cached.replace(finding.claim, escapedValue));
  assert.deepEqual(stored(path, head, base, secrets), unavailable("failed"));
  for (const call of stderr.mock.calls) assert.deepEqual(call.arguments, [rejected]);
});

test("findings are checked, cleaned and bounded", async (t) => {
  const f = fixture(t);
  f.repository();
  const dirty = {
    ...finding,
    file: "/review/files/a\tb",
    claim: `\u202e${"c".repeat(1100)}`,
    evidence: `\n${"e".repeat(2100)}`,
    class: "defect",
    inChange: false,
  };
  f.plan({
    output: { status: "SUCCESS", structured_output: { findings: [dirty, { ...finding, file: "./files/note" }] } },
  });
  assert.deepEqual((await f.review()).findings, [
    { ...dirty, file: "a b", claim: ` ${"c".repeat(999)}`, evidence: ` ${"e".repeat(1999)}` },
    finding,
  ]);
});

test("only fresh findings with unusable paths are dropped, with just their count reported", (t) => {
  const path = join(scratch(t), "1.json");
  const stderr = t.mock.method(console, "error", () => {});
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const check = (findings: unknown[]) =>
    answer(head, base, JSON.stringify({ status: "SUCCESS", structured_output: { findings } }));
  const bad = { ...finding, file: "../private" };
  const good = { status: "REVIEWED", model: "gemini-4-neon-high", head, base, findings: [finding] };
  assert.deepEqual(check([bad, finding]), good);
  assert.deepEqual(check([bad, bad]), unavailable("shape"));
  assert.deepEqual(check([]), { ...good, findings: [] });
  assert.deepEqual(
    stderr.mock.calls.map((call) => call.arguments),
    [["1 Gemini finding had no usable file path."], ["2 Gemini findings had no usable file path."]],
  );
  writeFileSync(path, JSON.stringify({ head, base, answer: { ...good, findings: [finding, bad] } }));
  assert.deepEqual(stored(path, head, base), unavailable("started"));
});

test("finding shape and count are checked again before returning or replaying an answer", (t) => {
  const path = join(scratch(t), "1.json");
  const stderr = t.mock.method(console, "error", () => {});
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const check = (findings: unknown) =>
    answer(head, base, JSON.stringify({ status: "SUCCESS", structured_output: { findings } }));
  const cleaned = check([{ ...finding, file: "./files/note", claim: "a\tline", evidence: "a\u2067line" }]);
  assert.deepEqual(cleaned, {
    status: "REVIEWED",
    model: "gemini-4-neon-high",
    base,
    head,
    findings: [{ ...finding, claim: "a line", evidence: "a line" }],
  });
  writeFileSync(path, JSON.stringify({ head, base, answer: cleaned }));
  assert.deepEqual(stored(path, head, base), cleaned);
  assert.deepEqual(stored(path, base, base), unavailable("started"));
  assert.deepEqual(stored(path, head, head), unavailable("started"));
  writeFileSync(path, JSON.stringify({ head, base, answer: { ...cleaned, base: head } }));
  assert.deepEqual(stored(path, head, base), unavailable("started"));
  writeFileSync(path, JSON.stringify({ head, base, answer: { ...cleaned, findings: ["private"] } }));
  assert.deepEqual(stored(path, head, base), unavailable("started"));
  assert.deepEqual(
    stderr.mock.calls.map((call) => call.arguments),
    [[malformed]],
  );
  assert.deepEqual(answer(head, base, "{"), unavailable("shape"));
  assert.deepEqual(answer(head, base, '{"status":"ERROR","error":"private"}'), unavailable("failed"));
  for (const [file, expected] of [
    ["note", "note"],
    ["./note", "note"],
    ["files/note", "note"],
    ["./files/note", "note"],
    ["/files/note", "note"],
    ["/review/note", "note"],
    ["/review/./note", "note"],
    ["/review/./files/note", "note"],
    ["/review/files/note", "note"],
    ["/review/files/./note", "note"],
    ["/review/change.diff", "change.diff"],
    ["/note", null],
    ["/other/files/note", null],
    ["/files/../note", null],
    ["../a", null],
    ["/review//files/note", null],
  ] as const) {
    const result = check([{ ...finding, file }]);
    if (expected === null) assert.deepEqual(result, unavailable("shape"), file);
    else assert.deepEqual(result, { ...cleaned, findings: [{ ...finding, file: expected }] }, file);
  }
  assert.equal(check(Array(50).fill(finding)).status, "REVIEWED");
  assert.deepEqual(check(Array(51).fill(finding)), unavailable("shape"));
  for (const bad of [
    { file: 1 },
    { file: undefined },
    { line: 0 },
    { line: 1.5 },
    { class: "style" },
    { inChange: 1 },
    { claim: null },
    { evidence: 4 },
  ])
    assert.deepEqual(check([finding, { ...finding, file: "../private", ...bad }]), unavailable("shape"));
});

test("the launcher explains usage and refuses invalid commands", (t) => {
  const root = scratch(t);
  const launcher = join(import.meta.dirname, "../../gemini-review");
  const invoke = (...args: string[]) =>
    spawnSync(launcher, args, {
      cwd: root,
      env: { HOME: root, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
      stdio: "pipe",
      encoding: "utf8",
    });
  const help = invoke("help");
  assert.ifError(help.error);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /RECENSE_GEMINI=0/);
  assert(help.stdout.includes(loginName));
  for (const args of [
    [],
    ["unknown"],
    ["review"],
    ["review", "--round", "2"],
    ["review", "--round", "1", "extra"],
    ["help", "extra"],
  ])
    assert.equal(invoke(...args).status, 2);
});

function terminal(t: TestContext, isTTY: boolean) {
  for (const stream of [process.stdin, process.stdout]) {
    const original = Object.getOwnPropertyDescriptor(stream, "isTTY");
    Object.defineProperty(stream, "isTTY", { value: isTTY, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(stream, "isTTY", original);
      else Reflect.deleteProperty(stream, "isTTY");
    });
  }
}

test("sign-in refuses extra arguments and nonterminal input", async (t) => {
  const f = fixture(t);
  terminal(t, false);
  assert.equal(await main(["sign-in", "extra"], f.options), 2);
  assert.equal(await main(["sign-in"], f.options), 2);
  assert.deepEqual(f.runs(), []);
});

test("only a successful fake sign-in replaces the private file and discards the temporary home", async (t) => {
  const f = fixture(t);
  terminal(t, true);
  f.plan({ login: "replacement" });
  assert.equal(await main(["sign-in"], f.options), 0, f.diagnostics());
  const [{ args, home }] = f.runs();
  assert(!args.includes("--new-session") && !args.includes("/review"));
  assert(!args.includes(reviewer) && !args.includes("--agent"));
  assert.deepEqual(args.slice(-2), ["login", "--no-browser"]);
  assert(!existsSync(home));
  assert.equal(statSync(dirname(f.token)).mode & 0o777, 0o700);
  assert.equal(statSync(f.token).mode & 0o777, 0o600);
  for (const plan of [{ login: "discard", code: 1 }, { login: "" }, { login: " \t\n" }, { login: "{}" }]) {
    f.plan(plan);
    assert.equal(await main(["sign-in"], f.options), 1);
    assert.equal(readFileSync(f.token, "utf8"), "replacement");
    assert.deepEqual(readdirSync(dirname(f.token)), [loginName]);
  }
});

test("CONNECT authorities require the exact port and a complete Google domain suffix", (t) => {
  scratch(t);
  assert.equal(destination("ACCOUNTS.GOOGLE.COM:443"), "accounts.google.com");
  assert.equal(destination("a.b.googleapis.com:443"), "a.b.googleapis.com");
  for (const authority of [
    "googleapis.com:443",
    "badgoogleapis.com:443",
    "googleapis.com.example.org:443",
    "a.googleapis.com:80",
    "accounts.google.com",
    "accounts.google.com:443/path",
    ["example.org", "a.googleapis.com:443"].join("@"),
    "a..googleapis.com:443",
  ])
    assert.equal(destination(authority), undefined, authority);
});

async function slowTransfer(writer: Duplex, reader: Duplex) {
  const data = Buffer.alloc(3_000_000);
  for (let offset = 0; offset < data.length; offset += 32768) {
    const chunk = data.subarray(offset, offset + 32768);
    writer.write(chunk.fill(offset / 32768));
  }
  writer.end();
  const chunks: Buffer[] = [];
  for await (const chunk of reader.iterator({ destroyOnReturn: false })) {
    chunks.push(chunk);
    await delay(1);
  }
  const received = Buffer.concat(chunks);
  assert.equal(received.length, data.length);
  assert(received.equals(data));
}

test("the relay and proxy drain both directions for slow readers", { timeout: 10000 }, async () => {
  // Leave several writes queued when the remote closes, so destroying the client would truncate the reply.
  const [client, left] = duplexPair({
    allowHalfOpen: false,
    readableHighWaterMark: 16 * 1024,
    writableHighWaterMark: 256 * 1024,
  });
  const [right, server] = duplexPair();
  tunnel(left, right);
  await slowTransfer(client, server);
  await slowTransfer(server, client);
});

test("an error on either side of the tunnel destroys both streams", () => {
  for (const index of [0, 1]) {
    const [left] = duplexPair();
    const [right] = duplexPair();
    tunnel(left, right);
    (index === 0 ? left : right).emit("error", new Error("broken pipe"));
    assert(left.destroyed && right.destroyed);
  }
});

test("CONNECT drains a large request and reply and stop closes an idle tunnel", { timeout: 10000 }, async (t) => {
  const root = scratch(t);
  const path = join(root, "proxy");
  const echo = join(root, "peer");
  const target = createServer({ allowHalfOpen: true });
  await once(target.listen(echo), "listening");
  t.after(() => {
    target.close();
  });
  const remotes: Socket[] = [];
  const stop = await proxy(path, () => {
    const remote = connect(echo);
    remotes.push(remote);
    return remote;
  });
  async function open() {
    const connected = once(target, "connection");
    const client = connect(path);
    t.after(() => client.destroy());
    client.write("CONNECT accounts.google.com:443 HTTP/1.1\r\nHost: accounts.google.com\r\n\r\n");
    const [peer] = await connected;
    t.after(() => peer.destroy());
    const [response] = await once(client, "data");
    assert.match(response.toString(), /^HTTP\/1\.1 200 /);
    return { client, peer };
  }
  try {
    const { client, peer } = await open();
    await slowTransfer(client, peer);
    await slowTransfer(peer, client);
    await open();
    assert.equal(remotes.at(-1)?.destroyed, false);
  } finally {
    stop();
  }
  assert(remotes.every((socket) => socket.destroyed));
});

test("the proxy only tunnels CONNECT to approved hosts on 443", async (t) => {
  const root = scratch(t);
  const path = join(root, "proxy");
  const echo = join(root, "echo");
  const target = createServer((socket) => socket.pipe(socket));
  await once(target.listen(echo), "listening");
  const calls: string[] = [];
  const stop = await proxy(path, (host) => {
    calls.push(host);
    return connect(echo);
  });
  async function send(request: string) {
    const client = connect(path);
    try {
      client.write(`${request} HTTP/1.1\r\nHost: accounts.google.com\r\n\r\n`);
      const [response] = await once(client, "data");
      const code = response.toString().split(" ")[1];
      if (code === "200") {
        client.write("sample");
        const [echoed] = await once(client, "data");
        assert.equal(echoed.toString(), "sample");
      }
      return code;
    } finally {
      client.destroy();
    }
  }
  try {
    for (const host of ["accounts.google.com", "example.googleapis.com", "a.b.googleapis.com"])
      assert.equal(await send(`CONNECT ${host}:443`), "200");
    for (const host of [
      "googleapis.com",
      "googleapis.com.example.org",
      "example.org",
      "badgoogleapis.com",
      "127.0.0.1",
      "x.accounts.google.com",
    ])
      assert.equal(await send(`CONNECT ${host}:443`), "403");
    assert.equal(await send("CONNECT accounts.google.com:80"), "403");
    assert.equal(await send("GET http://accounts.google.com/"), "403");
    assert.deepEqual(calls, ["accounts.google.com", "example.googleapis.com", "a.b.googleapis.com"]);
  } finally {
    stop();
    target.close();
  }
});

test("bubblewrap exposes only the committed snapshot, sandbox home and filtered network", async (t) => {
  const f = fixture(t);
  const options = realOptions(process.platform);
  if (!options) return t.skip("requires Linux, bubblewrap and a CA bundle");
  const { bwrap, ca } = options;
  const check = spawnSync(
    bwrap,
    [
      "--unshare-all",
      "--unshare-user",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--ro-bind",
      "/usr/lib",
      "/usr/lib",
      "--ro-bind-try",
      "/usr/lib64",
      "/usr/lib64",
      "--symlink",
      "usr/lib",
      "/lib",
      "--symlink",
      "usr/lib64",
      "/lib64",
      "--ro-bind",
      "/usr/bin/true",
      "/true",
      "/true",
    ],
    { env: {}, encoding: "utf8", timeout: 5000 },
  );
  if (check.error || check.status !== 0)
    return t.skip(`bubblewrap cannot start: ${check.error?.message ?? check.stderr.trim()}`);
  const ids = f.repository();
  symlinkSync(linkTarget, join(f.cwd, "shortcut"));
  f.git("add", "shortcut");
  ids.head = f.commit("after\n");
  writeFileSync(join(f.cwd, "note"), "unstaged");
  copyFileSync(process.execPath, f.program);
  chmodSync(f.program, 0o700);
  const host = createServer((socket) => socket.destroy());
  await once(host.listen(0, "127.0.0.1"), "listening");
  t.after(() => {
    host.close();
  });
  const address = host.address();
  assert(address && typeof address !== "string");
  const inspect = `
    import assert from "node:assert/strict";
    import { once } from "node:events";
    import { existsSync, lstatSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
    import { connect } from "node:net";
    assert.equal(process.cwd(), "/review");
    assert.equal(process.env.HOME, ${JSON.stringify(sandboxHome)});
    const reviewer = ${JSON.stringify(reviewer)};
    assert.match(readFileSync(reviewer, "utf8"), /^name: reviewer$/m);
    assert.throws(() => openSync(reviewer, "r+"));
    for (const path of [${JSON.stringify(f.home)}, ${JSON.stringify(f.cwd)}, "files/.git", ".git", "files/untracked"])
      assert(!existsSync(path), path);
    assert.deepEqual(readdirSync(".").sort(), ["change.diff", "files", "files.txt"]);
    assert(lstatSync("files/shortcut").isFile());
    assert.equal(readFileSync("files/shortcut", "utf8"), ${JSON.stringify(linkTarget)});
    assert.equal(readFileSync("files/note", "utf8"), "after\\n");
    assert.match(readFileSync("change.diff", "utf8"), /-before\\n\\+after/);
    assert.throws(() => writeFileSync("files/note", "overwrite"));
    assert.throws(() => writeFileSync("new", "write"));
    for (const pid of readdirSync("/proc").filter((name) => /^\\d+$/.test(name))) {
      const environ = readFileSync("/proc/" + pid + "/environ");
      assert(!environ.includes("HOST_ONLY="));
    }
    const token = process.env.HOME + "/.gemini/antigravity-cli/${loginName}";
    assert.equal(statSync(token).mode & 0o777, 0o600);
    assert.equal(readFileSync(token, "utf8"), "sample");
    writeFileSync(token, "refreshed");
    assert.equal(readFileSync(token, "utf8"), "refreshed");
    const direct = connect(${address.port}, "127.0.0.1");
    await assert.rejects(once(direct, "connect"), { code: "ECONNREFUSED" });
    assert.equal(process.env.HTTP_PROXY, process.env.HTTPS_PROXY);
    const url = new URL(process.env.HTTPS_PROXY);
    assert.equal(url.hostname, "127.0.0.1");
    const client = connect(Number(url.port), url.hostname);
    client.write("CONNECT example.invalid:443 HTTP/1.1\\r\\nHost: example.invalid\\r\\n\\r\\n");
    const [response] = await once(client, "data");
    client.destroy();
    assert.match(response.toString(), /^HTTP\\/1\\.1 403 /);
    console.log(JSON.stringify(${JSON.stringify(success)}));
  `;
  const result = await f.review("1", { bwrap, ca, args: ["--input-type=module", "-e", inspect], timeoutMs: 5000 });
  assert.deepEqual(
    result,
    { status: "REVIEWED", model: "gemini-4-neon-high", ...ids, findings: [finding] },
    f.diagnostics(),
  );
  assert.equal(readFileSync(f.token, "utf8"), "sample");
  assert.equal(readFileSync(join(f.cwd, "note"), "utf8"), "unstaged");
});
