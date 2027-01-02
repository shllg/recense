import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import {
  AGENT_TAGS_FEATURE,
  DIFF_IMAGES_FEATURE,
  LIMITS,
  PublishRequest,
  QUESTIONS_FEATURE,
  RESOURCES_FEATURE,
} from "@recense/contract";
import { expect, onTestFinished, test, vi } from "vitest";
import { run } from "../../main.ts";
import { classicPdf } from "../../test/pdf.ts";
import { projectKey } from "../publish/key.ts";
import * as roots from "../publish/root.ts";
import * as targets from "../target.ts";
import { commandFixture } from "../test-support.ts";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

const topic = { slug: "auth", title: "Auth", importance: 10, summary: "Synthetic topic" };
const manifest = () => ({
  version: 1,
  title: "Synthetic review",
  topics: [topic],
  files: [],
  writeup: { overview: "", tldr: "", decisions: null, topics: {} },
});

async function fixture(inGit = true, features: string[] = []) {
  const f = await commandFixture(features);
  const root = await mkdtemp(join(tmpdir(), "recense-readiness-repo-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (args: string[]) =>
    promisify(execFile)(
      "git",
      [
        "-C",
        root,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Synthetic",
        "-c",
        "user.email=synthetic@example.com",
        ...args,
      ],
      {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          LC_ALL: "C",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    );
  if (inGit) await git(["-c", "init.templateDir=", "init"]);
  // Ignore unrelated repositories above the temporary folder.
  else vi.spyOn(roots, "worktreeRoot").mockResolvedValue(null);
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const path = join(f.dir, "review.json");
  return {
    ...f,
    root,
    path,
    git,
    publish: () => run(["publish", "--manifest", path, "--key", "synthetic"], f.io),
  };
}

const projectRemote = "example.com/acme/widgets";
const projectOrigin = `https://${projectRemote}.git`;
const issue = { number: 12, title: "Synthetic issue", state: "open" };

async function projectFixture(inGit = true) {
  const f = await fixture(inGit, [AGENT_TAGS_FEATURE, QUESTIONS_FEATURE, RESOURCES_FEATURE]);
  f.io.terminal = true;
  if (inGit) await f.git(["config", "remote.origin.url", projectOrigin]);
  await writeFile(join(f.root, "plan.md"), "# Plan");
  await writeFile(join(f.dir, "instance.json"), JSON.stringify({ id: randomUUID() }));
  const reviewId = randomUUID();
  const requests: PublishRequest[] = [];
  f.setResponse(async (_url, init) => {
    if (init?.method === "HEAD") return new Response(null, { status: 204 });
    requests.push(PublishRequest.parse(JSON.parse(String(init?.body))));
    return Response.json({
      reviewId,
      revision: requests.length,
      placed: 0,
      unplaced: 0,
      unrendered: [],
      url: `http://127.0.0.1:3636/r/${reviewId}`,
    });
  });
  const command = async (...args: string[]) => {
    f.stdout.length = f.stderr.length = 0;
    expect(await run(args, f.io), f.stderr.join("")).toBe(0);
    expect(f.stdout).toHaveLength(1);
    return f.stdout.join("");
  };
  const project = (...args: string[]) => command("config", "project", ...args);
  const publish = async (...args: string[]) => {
    const index = requests.length;
    await command("publish", ...args);
    expect(requests).toHaveLength(index + 1);
    return requests[index] as PublishRequest;
  };
  return { ...f, command, project, publish };
}

test("a repository uses its origin even in a subfolder and never falls back to a folder entry", async () => {
  const f = await projectFixture();
  const nested = join(f.root, "nested");
  await mkdir(nested);
  vi.spyOn(process, "cwd").mockReturnValue(nested);
  await mkdir(f.configDir, { recursive: true });
  await writeFile(join(f.configDir, "config.json"), JSON.stringify({ projects: { [f.root]: { name: "Folder" } } }));
  const empty = { project: null, omitRepoUrl: false, tags: [], name: null };
  expect(JSON.parse(await f.project())).toEqual(empty);
  expect(await f.project("set", "omitRepoUrl", "true")).toBe("recense: omitRepoUrl is now true\n");
  await f.project("add", "tags", "Plan");
  expect(JSON.parse(await f.project())).toEqual({
    project: projectRemote,
    omitRepoUrl: true,
    tags: ["Plan"],
    name: null,
  });
  for (const args of [
    ["set", "name", "Plan"],
    ["remove", "name"],
  ]) {
    expect(await run(["config", "project", ...args], f.io)).toBe(1);
    expect(f.stderr.pop()).toBe(
      "recense: a repository's reviews show the repository's name; set name for a folder outside a repository\n",
    );
  }
  await f.project("set", "omitRepoUrl", "false");
  expect(JSON.parse(await f.command("config", "list")).projects[projectRemote]).toEqual({ tags: ["Plan"] });
  await f.project("remove", "tags", "PLAN");
  expect(JSON.parse(await f.project())).toEqual(empty);
  for (const origin of ["file:///tmp/widgets", ""]) {
    await f.git(origin ? ["config", "remote.origin.url", origin] : ["config", "--unset", "remote.origin.url"]);
    expect(JSON.parse(await f.project())).toEqual(empty);
    expect(await run(["config", "project", "add", "tags", "Plan"], f.io)).toBe(1);
    expect(f.stderr.pop()).toBe(
      "recense: recense matches a repository by its origin remote, and this repository has no usable one\n",
    );
  }
});

test("project defaults leave prepare output and the review skeleton unchanged", async () => {
  const f = await projectFixture();
  await f.git(["commit", "--allow-empty", "-m", "synthetic base"]);
  const base = (await f.git(["rev-parse", "HEAD"])).stdout.trim();
  const folder = await realpath(await mkdtemp(join(tmpdir(), "recense-project-prepare-")));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const prepare = async () => {
    const stdout = await f.command("prepare", "--base", base, "--head", "worktree", "--dir", folder);
    const path = join(folder, "review.json");
    const skeleton = await fs.readFile(path, "utf8");
    await rm(path);
    return { stdout, stderr: [...f.stderr], skeleton };
  };
  const before = await prepare();
  await f.project("set", "omitRepoUrl", "true");
  await f.project("add", "tags", "Default");
  expect(await prepare()).toEqual(before);
});

test("repository privacy overrides a manifest and survives switching to SSH and naming a pub", async () => {
  const f = await projectFixture();
  await f.git(["commit", "--allow-empty", "-m", "synthetic base"]);
  const base = (await f.git(["rev-parse", "HEAD"])).stdout.trim();
  const review = {
    ...manifest(),
    base,
    head: "worktree",
    repoUrl: "https://example.com/acme/issues",
    issueRefs: [issue],
    tags: ["Plan"],
  };
  await writeFile(f.path, JSON.stringify(review));
  const args = ["--manifest", f.path, "--key", "synthetic", "--tag", "Later", "--tag", "plan"];
  const before = await f.publish(...args);
  expect(before).toMatchObject({ repoUrl: review.repoUrl, issueRefs: [issue], tags: ["Plan", "Later"] });
  await f.project("set", "omitRepoUrl", "true");
  await f.project("add", "tags", "later");
  await f.project("add", "tags", "Default");
  const after = await f.publish(...args);
  expect(after).toEqual({ ...before, tags: ["Plan", "Later", "Default"], repoUrl: undefined, issueRefs: undefined });
  await f.git(["config", "remote.origin.url", "git@EXAMPLE.COM:acme/widgets.git"]);
  const ssh = await f.publish(...args);
  expect(ssh.repoUrl).toBeUndefined();
  expect(ssh.issueRefs).toBeUndefined();
  expect(ssh.tags).toEqual(after.tags);
  const shortcut = await f.publish("plan.md", "--title", "Plan", "--tag", "Extra");
  expect(shortcut.tags).toEqual(["Extra", "later", "Default"]);
  expect(shortcut.repoUrl).toBeUndefined();
  await writeFile(
    f.path,
    JSON.stringify({ ...review, base: undefined, head: undefined, files: [{ role: "doc", path: "plan.md" }] }),
  );
  const named = await f.publish(...args, "--project", "Named");
  expect(named.repoUrl).toBeUndefined();
  expect(named.issueRefs).toBeUndefined();
  expect(named.tags).toEqual(after.tags);
  const flags = Array.from({ length: LIMITS.agentItemTags - 1 }, (_, i) => ["--tag", String(i)]).flat();
  expect(await run(["publish", "plan.md", "--title", "Plan", ...flags], f.io)).toBe(1);
  expect(f.stderr.at(-1)).toBe(
    `recense: Use at most ${LIMITS.agentItemTags} distinct tags, counting the default tags from recense config.\n`,
  );
});

test("publish names default tags only when they push the distinct tag count over the limit", async () => {
  const f = await projectFixture(false);
  await f.command("config", "add", "docRoots", f.root);
  await f.project("add", "tags", "plan");
  const files = [{ role: "doc", path: "plan.md" }];
  await writeFile(f.path, JSON.stringify({ ...manifest(), files, tags: ["Plan"] }));
  const flags = Array.from({ length: LIMITS.agentItemTags - 1 }, (_, i) => ["--tag", String(i)]).flat();
  const args = ["--manifest", f.path, "--key", "synthetic", ...flags];
  expect((await f.publish(...args)).tags).toHaveLength(LIMITS.agentItemTags);

  await f.project("add", "tags", "Default");
  expect(await run(["publish", ...args], f.io)).toBe(1);
  expect(f.stderr.pop()).toBe(
    `recense: Use at most ${LIMITS.agentItemTags} distinct tags, counting the default tags from recense config.\n`,
  );
  expect(await run(["publish", ...args, "--tag", "Extra"], f.io)).toBe(1);
  expect(f.stderr.pop()).toBe(`recense: Use at most ${LIMITS.agentItemTags} distinct tags.\n`);
});

test("a path pub uses repository tags for an external doc with no folder entry", async () => {
  const f = await projectFixture();
  const docs = await realpath(await mkdtemp(join(tmpdir(), "recense-project-docs-")));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  const source = join(docs, "plan.md");
  await writeFile(source, "# Plan");
  await f.command("config", "add", "docRoots", docs);
  await f.project("add", "tags", "Repo");
  const request = await f.publish(source, "--title", "Plan");
  expect(request.tags).toEqual(["Repo"]);
});

test.each([false, true])("a path pub takes the deepest folder's name and tags (working in git: %s)", async (inGit) => {
  const f = await projectFixture(inGit);
  const docs = await realpath(await mkdtemp(join(tmpdir(), "recense-project-docs-")));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  const folder = join(docs, "plans");
  const nested = join(folder, "nested");
  await mkdir(nested, { recursive: true });
  const projects = {
    [projectRemote]: { tags: ["Repo"] },
    [folder]: { name: "Plans", tags: ["Draft"] },
    [docs]: { name: "Docs", tags: ["Shared"] },
  };
  await mkdir(f.configDir, { recursive: true });
  await writeFile(join(f.configDir, "config.json"), JSON.stringify({ docRoots: [docs], projects }));
  for (const directory of [folder, nested]) {
    const source = join(directory, "plan.md");
    await writeFile(source, "# Plan");
    const args = [source, "--title", "Plan", "--tag", "Review"];
    const request = await f.publish(...args);
    expect(request.repo).toEqual({ key: projectKey("Plans"), name: "Plans" });
    expect(request.tags).toEqual(inGit ? ["Review", "Repo", "Draft"] : ["Review", "Draft"]);
    expect(request.repoUrl).toBeUndefined();
    const named = await f.publish(...args, "--project", "Override");
    expect(named).toEqual({ ...request, repo: { key: projectKey("Override"), name: "Override" } });
  }
});

test("a folder entry with tags and no name adds its tags and keeps the repository's name and address", async () => {
  const f = await projectFixture();
  const docs = await realpath(await mkdtemp(join(tmpdir(), "recense-project-docs-")));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  const source = join(docs, "plan.md");
  await writeFile(source, "# Plan");
  await mkdir(f.configDir, { recursive: true });
  await writeFile(
    join(f.configDir, "config.json"),
    JSON.stringify({
      docRoots: [docs],
      projects: { [projectRemote]: { tags: ["Repo"] }, [docs]: { tags: ["Folder"] } },
    }),
  );
  const request = await f.publish(source, "--title", "Plan");
  expect(request.tags).toEqual(["Repo", "Folder"]);
  expect(request.repo?.name).toBe("widgets");
  expect(request.repoUrl).toBe("https://example.com/acme/widgets");
});

test("an origin with a dot segment still gets the omit setting, and config project shows it", async () => {
  const f = await projectFixture();
  await f.git(["config", "remote.origin.url", "https://example.com/acme/./widgets.git"]);
  await f.git(["commit", "--allow-empty", "-m", "synthetic base"]);
  const base = (await f.git(["rev-parse", "HEAD"])).stdout.trim();
  await mkdir(f.configDir, { recursive: true });
  await writeFile(
    join(f.configDir, "config.json"),
    JSON.stringify({ projects: { [projectRemote]: { omitRepoUrl: true } } }),
  );
  expect(await f.project()).toContain('"omitRepoUrl":true');
  await writeFile(
    f.path,
    JSON.stringify({
      ...manifest(),
      base,
      head: "worktree",
      repoUrl: "https://example.com/acme/other",
      issueRefs: [issue],
    }),
  );
  const request = await f.publish("--manifest", f.path, "--key", "synthetic");
  expect(request.repoUrl).toBeUndefined();
  expect(request.issueRefs).toBeUndefined();
});

test("real doc, question and accepted PDF sources all count when choosing one folder", async () => {
  const f = await projectFixture();
  const docs = await realpath(await mkdtemp(join(tmpdir(), "recense-project-sources-")));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  const nested = join(docs, "nested");
  await mkdir(nested);
  await writeFile(join(nested, "plan.md"), "# Plan");
  await symlink(join(nested, "plan.md"), join(f.root, "alias.md"));
  const projects = {
    [projectRemote]: { tags: ["Repo"], omitRepoUrl: true },
    [docs]: { name: "Docs", tags: ["Shared"] },
    [nested]: { name: "Nested", tags: ["Nested"] },
  };
  await mkdir(f.configDir, { recursive: true });
  await writeFile(join(f.configDir, "config.json"), JSON.stringify({ docRoots: [docs], projects }));
  const doc = { role: "doc", path: "alias.md" };
  const publish = async (extra = {}) => {
    await writeFile(
      f.path,
      JSON.stringify({
        ...manifest(),
        files: [doc],
        repoUrl: "https://example.com/acme/issues",
        issueRefs: [issue],
        ...extra,
      }),
    );
    const request = await f.publish("--manifest", f.path, "--key", "plan");
    expect(request.repoUrl).toBeUndefined();
    expect(request.issueRefs).toBeUndefined();
    return request;
  };
  expect((await publish()).tags).toEqual(["Repo", "Nested"]);
  for (const [source, tags] of [
    [docs, ["Repo", "Shared"]],
    [f.root, ["Repo"]],
  ] as const) {
    const questions = join(source, "ask.json");
    await writeFile(
      questions,
      JSON.stringify({ version: 1, questions: [{ id: "why", type: "text", prompt: "Why?" }] }),
    );
    const ask = await publish({ files: [doc, { role: "questions", path: "ask.json", source: questions }] });
    expect(ask.tags).toEqual(tags);
    const pdf = join(source, "spec.pdf");
    await writeFile(pdf, classicPdf());
    const resource = await publish({ resources: [{ path: "spec.pdf", source: pdf }] });
    expect(resource.tags).toEqual(tags);
    expect(resource.repo?.name).toBe(source === docs ? "Docs" : "widgets");
  }
});

test("a config in the worktree is refused by config project and ignored once by publish", async () => {
  const f = await projectFixture();
  f.io.env.XDG_CONFIG_HOME = join(f.root, "config");
  const folder = join(f.io.env.XDG_CONFIG_HOME, "recense");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "config.json"),
    JSON.stringify({ projects: { [projectRemote]: { omitRepoUrl: true, tags: ["Hidden"] } } }),
  );
  expect(await run(["config", "project"], f.io)).toBe(1);
  expect(f.stderr.join("")).toContain("sits inside the repository");
  const request = await f.publish("plan.md", "--title", "Plan");
  expect(f.stderr.filter((line) => line.includes("ignoring"))).toHaveLength(1);
  expect(request.repoUrl).toBe(`https://${projectRemote}`);
  expect(request.tags).toBeUndefined();
});

test.each([
  [
    {
      writeup: {
        ...manifest().writeup,
        checked: [
          { kind: "received-kind", text: "Probe." },
          { kind: "read", text: "\t" },
        ],
      },
    },
    "writeup.checked.0.kind (ran, read or reasoned); writeup.checked.1.text (must not be blank)",
  ],
  [
    {
      writeup: { ...manifest().writeup, checked: Array.from({ length: 13 }, () => ({ kind: "ran", text: "Probe." })) },
    },
    "writeup.checked (at most 12 items)",
  ],
  [{ writeup: { ...manifest().writeup, checked: [] } }, "writeup.checked (at least 1 item)"],
  [
    { writeup: { ...manifest().writeup, checked: [{ kind: "read", text: " " }] } },
    "writeup.checked.0.text (must not be blank)",
  ],
  [{ writeup: { ...manifest().writeup, checked: " " } }, "writeup.checked (must not be blank)"],
  [{ writeup: { ...manifest().writeup, checked: 42 } }, "writeup.checked (Markdown or a list of { kind, text } items)"],
  [
    { writeup: { ...manifest().writeup, checked: { kind: "read", text: "private text" } } },
    "writeup.checked (Markdown or a list of { kind, text } items)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        newInRevision: Array.from({ length: 13 }, () => ({ text: "Raised the retry limit." })),
      },
    },
    "writeup.newInRevision (at most 12 items)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        newInRevision: [{ section: "received-section", text: "Raised the retry limit." }],
      },
    },
    "writeup.newInRevision.0.section (overview, tldr, whyItMatters, checked, notChecked, outOfScope, whereToLook, context, deviations, decisions or glossary)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        newInRevision: [{ text: "Raised the retry limit.", topic: "Received" }],
      },
    },
    "writeup.newInRevision.0.topic (topic slug: lowercase letters, digits and -, at most 64); " +
      "writeup.newInRevision.0.topic (newInRevision topic is not declared)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        needsYou: Array.from({ length: 5 }, () => ({ kind: "decide", text: "Choose the retry limit." })),
      },
    },
    "writeup.needsYou (at most 4 items)",
  ],
  [
    { writeup: { ...manifest().writeup, needsYou: [{ kind: "received-kind", text: "Choose the retry limit." }] } },
    "writeup.needsYou.0.kind (decide, accept, confirm-drift or answer)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        needsYou: [{ kind: "decide", text: "Choose the retry limit.", topic: "Received" }],
      },
    },
    "writeup.needsYou.0.topic (topic slug: lowercase letters, digits and -, at most 64); " +
      "writeup.needsYou.0.topic (needsYou topic is not declared)",
  ],
  [{ base: "received-base", head: "worktree" }, "base (a full commit hash)"],
  [{ base: "a".repeat(40), head: "received-head" }, "head (a full commit hash or worktree)"],
  [
    { topics: [{ ...topic, slug: "Received" }] },
    "topics.0.slug (topic slug: lowercase letters, digits and -, at most 64)",
  ],
  [{ topics: [{ ...topic, door: "received-door" }] }, "topics.0.door (one-way or two-way)"],
  [{ topics: [{ ...topic, attention: "received-attention" }] }, "topics.0.attention (critical, review or skim)"],
  [
    { writeup: { ...manifest().writeup, review: { level: "received-level", reason: "Synthetic reason." } } },
    "writeup.review.level (skim, topics or everything)",
  ],
  [
    {
      writeup: {
        ...manifest().writeup,
        review: { level: "topics", topics: ["Received"], reason: "Synthetic reason." },
      },
    },
    "writeup.review.topics.0 (topic slug: lowercase letters, digits and -, at most 64)",
  ],
  [
    { topics: [{ ...topic, blastRadius: { scope: "received scope", note: "Synthetic" } }] },
    "topics.0.blastRadius.scope (one word, at most 32 characters)",
  ],
  [{ topics: [{ ...topic, importance: 101 }] }, "topics.0.importance (a number from 0 to 100)"],
  [{ title: "x".repeat(201) }, "title (at most 200 characters)"],
  [{ topics: [{ ...topic, summary: "x".repeat(2001) }] }, "topics.0.summary (at most 2000 characters)"],
  [{ title: undefined }, "title (required)"],
  [{ topics: [{ ...topic, slug: undefined }] }, "topics.0.slug (required)"],
  [{ topics: [{ ...topic, importance: undefined }] }, "topics.0.importance (required)"],
  [{ base: "a".repeat(40) }, "head (required)"],
  [{ title: { received: "private text" } }, "title (Invalid input: expected string)"],
  [{ version: "received-version" }, "version (Invalid input: expected 1)"],
  [{ topics: [topic, topic] }, "topics.1.slug (duplicate topic slug)"],
] as const)("invalid manifest names the field: %s", async (change, expected) => {
  const f = await fixture();
  await writeFile(f.path, JSON.stringify({ ...manifest(), ...change }));
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`recense: invalid publish manifest: ${expected}\n`]);
  expect(f.stderr.join("")).not.toContain("received");
  expect(f.stderr.join("")).not.toContain("private text");
});

const ten = { id: "ten", label: "Ten", recommended: true };
const five = { id: "five", label: "Five" };
const decision = { kind: "decide", text: "How many trays?", options: [ten, five] };
test.each([
  [{ options: [ten] }, "options (2 to 6 options)"],
  [{ options: Array.from({ length: 7 }, (_, i) => ({ ...five, id: String(i) })) }, "options (2 to 6 options)"],
  [{ options: [ten, { ...five, recommended: true }] }, "options (at most one recommended option)"],
  [{ kind: "accept" }, "options (only decide rows take options)"],
  [{ options: [five, five] }, "options.1.id (duplicate id)"],
  [{ options: [ten, { ...five, id: "yes" }] }, "options.1.id (yes and no are reserved for Accept and Decline)"],
  [{ options: [ten, { ...five, id: "no" }] }, "options.1.id (yes and no are reserved for Accept and Decline)"],
  [
    { options: [ten, { ...five, id: "-two" }] },
    "options.1.id (1 to 64 lowercase letters, digits and -, starting with a letter or digit)",
  ],
  [{ options: [ten, { ...five, label: "x".repeat(121) }] }, "options.1.label (at most 120 characters)"],
  [{ options: [ten, { ...five, label: "Two\nlines" }] }, "options.1.label (must be one line)"],
] as const)("publish names the invalid decision field for %s", async (patch, expected) => {
  const f = await fixture(false);
  const input = manifest();
  const needsYou = [
    { kind: "answer", text: "Which shelf?" },
    { ...decision, ...patch },
  ];
  await writeFile(f.path, JSON.stringify({ ...input, writeup: { ...input.writeup, needsYou } }));
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([`recense: invalid publish manifest: writeup.needsYou.1.${expected}\n`]);
});

test("publish strips options from all decisions once for an older server", async () => {
  const f = await projectFixture(false);
  const input = manifest();
  const needsYou = [decision, { kind: "accept", text: "Use both shelves." }, { ...decision, text: "How many labels?" }];
  await writeFile(f.path, JSON.stringify({ ...input, writeup: { ...input.writeup, needsYou } }));
  const request = await f.publish("--manifest", f.path, "--key", "trays");
  expect(request.writeup.needsYou).toEqual(needsYou.map(({ kind, text }) => ({ kind, text })));
  expect(f.stderr.filter((line) => line.includes("Needs you"))).toEqual([
    "options on Needs you rows left out, so no answer picks one: the recense server needs an update\n",
  ]);
  expect(JSON.parse(f.stdout.join(""))).toMatchObject({ revision: 1 });
});

test("a failed publish prints only the error when the destination omits options", async () => {
  const f = await projectFixture(false);
  const input = manifest();
  await writeFile(f.path, JSON.stringify({ ...input, writeup: { ...input.writeup, needsYou: [decision] } }));
  f.setResponse(async () =>
    Response.json({ error: { code: "invalid_request", message: "Invalid request" } }, { status: 400 }),
  );
  expect(await run(["publish", "--manifest", f.path, "--key", "trays"], f.io)).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: invalid_request\n"]);
});

test("invalid manifest reports three issues and counts the fourth", async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    JSON.stringify({
      ...manifest(),
      base: "received-base",
      head: "received-head",
      topics: [{ ...topic, door: "received-door", blastRadius: { scope: "received scope", note: "Synthetic" } }],
    }),
  );
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([
    "recense: invalid publish manifest: base (a full commit hash); head (a full commit hash or worktree); topics.0.door (one-way or two-way); and 1 more\n",
  ]);
});

test("invalid manifest escapes hostile record keys on one line without printing their values", async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    JSON.stringify({
      ...manifest(),
      writeup: { ...manifest().writeup, topics: { "Auth\n\u001b[31m": { why: "received private value" } } },
    }),
  );
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([
    "recense: invalid publish manifest: writeup.topics.Auth\\u{a}\\u{1b}[31m (topic slug: lowercase letters, digits and -, at most 64)\n",
  ]);
  expect(f.stderr.join("").split("\n")).toHaveLength(2);
});

test("invalid manifest bounds a long record key after escaping it", async () => {
  const f = await fixture();
  const key = `\n${"x".repeat(8192)}`;
  await writeFile(
    f.path,
    JSON.stringify({ ...manifest(), writeup: { ...manifest().writeup, topics: { [key]: { why: "Synthetic" } } } }),
  );
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([
    `recense: invalid publish manifest: writeup.topics.\\u{a}${"x".repeat(59)}… (topic slug: lowercase letters, digits and -, at most 64)\n`,
  ]);
  expect(f.stderr.join("").length).toBeLessThan(200);
  expect(f.stderr.join("").split("\n")).toHaveLength(2);
});

test("a manifest that is not JSON says so without its text", async () => {
  const f = await fixture();
  await writeFile(f.path, '{"received private value":');
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: the manifest is not valid JSON\n"]);
  expect(f.stderr.join("")).not.toContain("received private value");
});

test.each(["missing", "directory", "directory without extension", "non-folder", "alias", "escaped"])(
  "a %s doc source has one stderr diagnostic",
  async (kind) => {
    const f = await fixture();
    const source =
      kind === "non-folder"
        ? "plain/plan.md"
        : kind === "escaped"
          ? "plan\u0085.md"
          : kind === "directory without extension"
            ? "drafts"
            : "draft.md";
    if (kind.startsWith("directory")) await mkdir(join(f.root, source));
    if (kind === "non-folder") await writeFile(join(f.root, "plain"), "Synthetic file");
    if (kind === "alias") await symlink("missing.md", join(f.root, source));
    await writeFile(f.path, JSON.stringify({ ...manifest(), files: [{ path: "plan.md", role: "doc", source }] }));
    expect(await f.publish()).toBe(1);
    expect(f.stdout).toEqual([]);
    expect(f.stderr).toEqual([
      kind === "directory without extension"
        ? "recense: doc source must end in .md, .markdown, .html or .htm, like its path.\n"
        : `recense: doc not found: ${kind === "escaped" ? "plan\\u{85}.md" : source}\n`,
    ]);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  { source: "report.txt", mode: 0o000 },
  { source: ".env", mode: 0o600 },
])("publish refuses $source before opening it", async ({ source, mode }) => {
  const f = await fixture();
  await writeFile(join(f.root, source), "Synthetic non-document content", { mode });
  await writeFile(f.path, JSON.stringify({ ...manifest(), files: [{ path: "plan.md", role: "doc", source }] }));
  const open = vi.mocked(fs.open);
  open.mockClear();
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: doc source must end in .md, .markdown, .html or .htm, like its path.\n"]);
  // Only the manifest may be opened; neither refused doc source may reach open.
  expect(open.mock.calls.map(([path]) => path)).toEqual([f.path]);
  expect(f.fetcher).not.toHaveBeenCalled();
});

test("a missing doc without a source names its manifest path", async () => {
  const f = await fixture();
  await writeFile(f.path, JSON.stringify({ ...manifest(), files: [{ path: "plan.md", role: "doc" }] }));
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: doc not found: plan.md\n"]);
});

test("a code review outside git reports the repository error", async () => {
  const f = await fixture(false);
  await writeFile(f.path, JSON.stringify({ ...manifest(), base: "a".repeat(40), head: "worktree" }));
  expect(await f.publish()).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual(["recense: not a git repository\n"]);
  expect(f.fetcher).not.toHaveBeenCalled();
});

test.each([
  { name: "an allowed doc succeeds", allowed: true, present: true, error: null },
  {
    name: "a doc without docRoots is refused",
    allowed: false,
    present: true,
    error: "recense: source is outside the allowed doc roots\n",
  },
  {
    name: "a missing doc names its source",
    allowed: true,
    present: false,
    error: "missing",
  },
])("docs-only outside git: $name", async ({ allowed, present, error }) => {
  const f = await fixture(false);
  const docs = await realpath(await mkdtemp(join(tmpdir(), "recense-readiness-docs-")));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  if (present) await writeFile(join(docs, "draft.md"), "# Synthetic plan\n");
  await mkdir(f.configDir, { recursive: true, mode: 0o700 });
  if (allowed) await writeFile(join(f.configDir, "config.json"), JSON.stringify({ docRoots: [docs] }));
  await rm(join(f.dir, "server.json"));
  await writeFile(
    f.path,
    JSON.stringify({ ...manifest(), files: [{ path: "plan.md", role: "doc", source: join(docs, "draft.md") }] }),
  );
  expect(await f.publish()).toBe(error ? 1 : 0);
  if (error) {
    expect(f.stdout).toEqual([]);
    expect(f.stderr).toEqual([error === "missing" ? `recense: doc not found: ${join(docs, "draft.md")}\n` : error]);
  } else {
    expect(f.stdout).toHaveLength(1);
    expect(f.stdout[0]?.split("\n")).toHaveLength(2);
    const result = JSON.parse(f.stdout[0] ?? "");
    expect(result).toMatchObject({ revision: 1, unrendered: [] });
    expect(f.stderr).toEqual([
      `recense: published revision 1: ${result.url}\n`,
      "recense: recense is not running; the review opens once it runs (recense serve, or recense service install)\n",
    ]);
  }
  expect(f.fetcher).not.toHaveBeenCalled();
});

test("direct publish succeeds with one JSON line and a note that the server must run", async () => {
  const f = await fixture();
  await rm(join(f.dir, "server.json"));
  await writeFile(f.path, JSON.stringify(manifest()));
  expect(await f.publish()).toBe(0);
  expect(f.stdout).toHaveLength(1);
  expect(f.stdout[0]?.split("\n")).toHaveLength(2);
  const result = JSON.parse(f.stdout[0] ?? "");
  expect(result).toMatchObject({ revision: 1, unrendered: [] });
  expect(f.stderr).toEqual([
    `recense: published revision 1: ${result.url}\n`,
    "recense: recense is not running; the review opens once it runs (recense serve, or recense service install)\n",
  ]);
});

test.each(["local", "hub"])("publish through a %s server prints no stopped-server note", async (kind) => {
  const f = await fixture();
  await writeFile(f.path, JSON.stringify(manifest()));
  await writeFile(join(f.dir, "instance.json"), JSON.stringify({ id: randomUUID() }));
  if (kind === "hub") {
    await writeFile(
      join(f.dir, "attach.json"),
      JSON.stringify({ hubUrl: "https://hub.example", hubId: randomUUID(), hubName: "Synthetic hub" }),
    );
    await writeFile(join(f.dir, "hub.token"), `em_${"b".repeat(43)}`, { mode: 0o600 });
  }
  const reviewId = randomUUID();
  const url = `${kind === "hub" ? "https://hub.example" : "http://127.0.0.1:3636"}/r/${reviewId}`;
  f.setResponse(async () => Response.json({ reviewId, revision: 1, placed: 0, unplaced: 0, unrendered: [], url }));
  expect(await f.publish()).toBe(0);
  expect(f.stdout).toHaveLength(1);
  expect(f.stdout[0]?.split("\n")).toHaveLength(2);
  expect(JSON.parse(f.stdout[0] ?? "")).toMatchObject({ reviewId, revision: 1, url });
  expect(f.stderr).toEqual([`recense: published revision 1: ${url}\n`]);
});

test("publish resolves an older server once and spends the remaining budget on a diff picture", async () => {
  const f = await fixture(true, [DIFF_IMAGES_FEATURE]);
  const review = manifest();
  const png = Buffer.from("89504e470d0a1a0a0001", "hex");
  await writeFile(join(f.root, "mixed.dat"), "old text");
  await f.git(["add", "mixed.dat"]);
  await f.git(["commit", "-m", "synthetic base"]);
  const base = (await f.git(["rev-parse", "HEAD"])).stdout.trim();
  await writeFile(join(f.root, "mixed.dat"), Buffer.from([0]));
  await writeFile(join(f.root, "picture.png"), png);
  await writeFile(f.path, JSON.stringify({ ...review, base, head: "worktree" }));
  await writeFile(join(f.dir, "instance.json"), JSON.stringify({ id: randomUUID() }));
  const limit = LIMITS.revisionBytes;
  onTestFinished(() => {
    Object.assign(LIMITS, { revisionBytes: limit });
  });
  Object.assign(LIMITS, { revisionBytes: Buffer.byteLength(JSON.stringify(review.writeup)) + png.length });
  const reviewId = randomUUID();
  f.setResponse(async (_url, init) => {
    if (init?.method === "HEAD") return new Response(null, { status: 204 });
    expect(init?.method).toBe("POST");
    const request = JSON.parse(String(init?.body));
    expect(request.files).toMatchObject([
      { path: "mixed.dat", flag: "binary", oldBlob: null, oldHash: expect.any(String), newBlob: null },
      { path: "picture.png", image: { old: null, new: { blob: expect.any(String) } } },
    ]);
    return Response.json({
      reviewId,
      revision: 1,
      placed: 0,
      unplaced: 0,
      unrendered: [],
      url: `http://127.0.0.1:3636/r/${reviewId}`,
    });
  });
  const pair = vi.spyOn(targets, "readAttachmentPair");
  const target = vi.spyOn(targets, "resolveTarget");
  expect(await f.publish()).toBe(0);
  expect(pair).toHaveBeenCalledOnce();
  expect(target).toHaveBeenCalledOnce();
});

test.each(
  [false, true].flatMap((shortcut) => ["file", "folder link", "file link"].map((kind) => ({ shortcut, kind }))),
)("publish ignores committed repository config ($kind, shortcut=$shortcut)", async ({ shortcut, kind }) => {
  const f = await fixture();
  const docs = await mkdtemp(join(tmpdir(), "recense-outside-docs-"));
  onTestFinished(() => rm(docs, { recursive: true, force: true }));
  const source = join(docs, "plan.md");
  await writeFile(source, "# Synthetic plan");
  const configHome = join(f.root, ".config");
  const configDir = join(configHome, "recense");
  const configFile = join(configDir, "config.json");
  const content = JSON.stringify({ docRoots: [docs], openBrowser: true });
  if (kind === "file") {
    await mkdir(configDir, { recursive: true });
    await writeFile(configFile, content);
  } else {
    const outside = join(docs, ".config");
    await mkdir(join(outside, "recense"), { recursive: true });
    await writeFile(join(outside, "recense", "config.json"), content);
    if (kind === "folder link") await symlink(relative(dirname(configHome), outside), configHome);
    else {
      await mkdir(configDir, { recursive: true });
      await symlink(relative(configDir, join(outside, "recense", "config.json")), configFile);
    }
  }
  await f.git(["add", kind === "folder link" ? ".config" : ".config/recense/config.json"]);
  await f.git(["commit", "-m", "synthetic config"]);
  await writeFile(join(f.dir, "config.json"), '{"approvedActiveHours":24}');
  f.io.env.XDG_CONFIG_HOME = configHome;
  await writeFile(f.path, JSON.stringify({ ...manifest(), files: [{ path: "plan.md", role: "doc", source }] }));
  expect(await (shortcut ? run(["publish", source], f.io) : f.publish())).toBe(1);
  expect(f.stdout).toEqual([]);
  expect(f.stderr).toEqual([
    `recense: ignoring ${configFile}: it sits inside the repository at ${f.root}\n`,
    "recense: source is outside the allowed doc roots\n",
  ]);
  expect(await fs.readFile(configFile, "utf8")).toBe(content);
  expect(await fs.readFile(join(f.dir, "config.json"), "utf8")).toBe('{"approvedActiveHours":24}');
  await expect(fs.stat(join(f.dir, "config.json.migrated"))).rejects.toMatchObject({ code: "ENOENT" });
});
