import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { reviewRoot } from "./setup.ts";
import { gitIn, makeTestEnv } from "./test-support.ts";

const root = resolve(import.meta.dirname, "..", "..", "..");
const RECORD_WRITE = String.raw`(set -C; umask 077; printf '%s\n' '<review-id>' > '<folder>/review-id.txt')`;
const RECORD_MATCH = String.raw`printf '%s\n' '<review-id>' | find '<folder>' -maxdepth 1 -type f -user "$(id -u)" -name review-id.txt -exec cmp -s - {} \; -print`;
const WAIT_CHECK = "pgrep -f '[w]ait <review-id>'";

const SKILLS = [
  "e-spawn",
  "e-fix",
  "e-work",
  "e-pr",
  "e-pr-finalize",
  "e-pr-merge",
  "e-rebase",
  "e-merge-local",
  "e-issue",
  "e-outside",
  "e-loop",
  "e-groom",
];

// Built from parts so this file does not match its own patterns.
const FORBIDDEN: { label: string; pattern: RegExp }[] = [
  { label: "home directory path", pattern: new RegExp(["/ho", "me/"].join("")) },
  { label: "user directory path", pattern: new RegExp(["/Us", "ers/"].join("")) },
  { label: "tailnet host name", pattern: new RegExp(["\\.ts", "\\.net"].join("")) },
  { label: "co-author trailer", pattern: new RegExp(["co-auth", "ored-by"].join(""), "i") },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

function lifecycleFiles(): string[] {
  const files = walk(join(root, "bin"));
  files.push(join(root, ".claude", "loop.md"));
  const skillsDir = join(root, ".claude", "skills");
  for (const name of readdirSync(skillsDir)) {
    if (name.startsWith("e-")) walk(join(skillsDir, name), files);
  }
  return files;
}

test("lifecycle files carry no private paths", () => {
  const hits: string[] = [];
  for (const file of lifecycleFiles()) {
    const text = readFileSync(file, "utf8");
    for (const { label, pattern } of FORBIDDEN) {
      if (pattern.test(text)) hits.push(`${file.slice(root.length + 1)}: ${label}`);
    }
  }
  assert.deepEqual(hits, []);
});

// Placeholder names that may follow a home directory prefix.
const HOME_PLACEHOLDERS = ["someone", "user", "runner"];

test("no file in the repo contains a real home path", () => {
  // Built from parts so this file does not match its own pattern.
  const homePath = new RegExp(["/(?:ho", "me|Us", "ers)/([^/\\s]+)/"].join(""), "g");
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const hits: string[] = [];
  for (const rel of listed.split("\0")) {
    if (rel === "") continue;
    const path = join(root, rel);
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    const buffer = readFileSync(path);
    if (buffer.subarray(0, 8192).includes(0)) continue;
    buffer
      .toString("utf8")
      .split("\n")
      .forEach((line, index) => {
        for (const match of line.matchAll(homePath)) {
          if (!HOME_PLACEHOLDERS.includes(match[1] ?? "")) {
            hits.push(`${rel}:${index + 1}`);
            break;
          }
        }
      });
  }
  assert.deepEqual(hits, []);
});

test("agent instructions use bin/findings with documented commands and flags", () => {
  const help = execFileSync(join(root, "bin/findings"), ["help"], { cwd: root, encoding: "utf8" });
  // Help itself has no usage line.
  const flags = new Map<string, string[]>([["help", []]]);
  for (const [line, command = ""] of help.matchAll(/^ {2}([a-z][\w-]*)\b.*/gm)) {
    flags.set(command, line.match(/--[\w-]+/g) ?? []);
  }

  const paths = [".claude/", "AGENTS.md", ":(exclude).claude/worktrees/**"];
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths], {
    cwd: root,
    encoding: "utf8",
  });
  const oldCommand = /bin\/wt\s+(?:findings\b|groom\b|spawn\s+--findings\b)/;
  for (const path of files.split("\0").filter(Boolean)) {
    const text = readFileSync(join(root, path), "utf8");
    assert.doesNotMatch(text, oldCommand, path);
    for (const [, command = "", args = ""] of text.matchAll(/\bbin\/findings[ \t]+([\w-]+)([^`\n;|&]*)/g)) {
      const known = flags.get(command);
      assert.ok(known, `${path}: unknown bin/findings command ${command}`);
      for (const flag of args.match(/--[\w-]+/g) ?? []) {
        assert.ok(known.includes(flag), `${path}: unknown flag ${flag} for bin/findings ${command}`);
      }
    }
  }
});

test("every lifecycle skill exists with a matching name and a description", () => {
  for (const name of SKILLS) {
    const text = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(match?.[1], `${name}: frontmatter missing`);
    const front = match[1];
    assert.match(front, new RegExp(`^name: ${name}$`, "m"), `${name}: name mismatch`);
    assert.match(front, /^description: \S/m, `${name}: description missing`);
  }
});

function fixerBuildItem(): string {
  const skill = readFileSync(join(root, ".claude/skills/e-work/SKILL.md"), "utf8");
  const build = skill.split("## 2. Build\n")[1] ?? "";
  const item = /^1\. [\s\S]*?(?=^2\. )/m.exec(build);
  assert.ok(item, "missing e-work build item 1");
  return item[0];
}

test("e-fix picks approved findings in priority order and points the owner to approve when none qualify", () => {
  const step = skillStep("e-fix", 2);
  assert.match(step, /bin\/findings list --state open --approved --json/);
  assert.match(step, /priority: \.approval\.priority/);
  assert.match(step, /sort_by\(\.priority, \.createdAt, \.id\)/);
  assert.match(step, /`P0`, `P1`, `P2`/);
  assert.match(step, /If none qualifies.*only the owner.*bin\/findings approve <id> --priority\b/);
});

test("e-groom requires the owner to start it in the main checkout", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-groom/SKILL.md"), "utf8");
  assert.match(skill.split("\n---\n")[0] ?? "", /^disable-model-invocation: true$/m);
  assert.match(skillStep("e-groom", 1), /git rev-parse --show-toplevel.*only in the main checkout and stop/);
});

test("e-groom syncs and checks main after both branch lists and before reading findings", () => {
  const step = skillStep("e-groom", 2);
  assert.match(step, /`<temp>`[^`]*delete it before every stop/);
  const sync = step.indexOf("bin/wt sync-main");
  const ancestor = step.indexOf("git merge-base --is-ancestor origin/main HEAD");
  const status = step.indexOf("git status --short");
  assert.ok(sync >= 0 && sync < ancestor && ancestor < status && status < step.indexOf("bin/findings list"));
  const lists = step.slice(0, sync);
  assert.match(lists, /bin\/wt list --json .*?> '<temp>\/worktrees\.json'/);
  assert.match(lists, /gh pr list .*?> '<temp>\/prs\.json'/);
});

function checkGroomList(command: RegExpMatchArray | null, rows: object[]): string {
  assert.ok(command?.[1] && command[2], "missing --limit or --jq in the list command");
  const limit = Number(command[1]);
  const filter = command[2];
  const run = (list: unknown[]) => spawnSync("jq", [filter], { input: JSON.stringify(list), encoding: "utf8" });
  const short = run(rows);
  assert.equal(short.status, 0, short.stderr);
  const full = Array.from({ length: limit }, () => rows[0]);
  assert.equal(run(full.slice(1)).status, 0);
  const { status } = run(full);
  assert.ok(status !== null && status !== 0, `expected jq to reject ${limit} rows for ${command[0]}`);
  return short.stdout;
}

test("e-groom keeps only eligible items and counts security, approved and unmerged findings", (t) => {
  if (spawnSync("jq", ["--version"]).status !== 0) return t.skip("jq is not installed");
  const step = skillStep("e-groom", 2);
  const treeFilter = step.match(/bin\/wt list --json \| jq '([^']+)'/)?.[1];
  assert.ok(treeFilter);
  const trees = execFileSync("jq", [treeFilter], { input: '[{"branch":"editing"},{"branch":null}]' });
  const prList = step.match(/gh pr list [^']*--limit (\d+) --json headRefName,isCrossRepository --jq '([^']+)'/);
  const prs = checkGroomList(prList, [
    { headRefName: "ours", isCrossRepository: false },
    { headRefName: "fork", isCrossRepository: true },
  ]);
  assert.deepEqual(JSON.parse(prs), ["ours"]);

  const commands = step.split("bin/findings list --state open --json | jq ").slice(1);
  assert.equal(commands.length, 2);
  assert.match(commands[0] ?? "", /> '<temp>\/items\.json'/);
  const cwd = mkdtempSync(join(tmpdir(), "wt-groom-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "worktrees.json"), trees);
  writeFileSync(join(cwd, "prs.json"), prs);
  const open = (branch: string) => ({ state: "open", kind: "bug", source: { branch } });
  const merged = open("merged");
  const at = "2026-01-01T00:00:00Z";
  const shared = { ...merged, path: "a.ts" };
  const other = { ...merged, path: "b.ts", sightings: [{ at }] };
  const input = JSON.stringify([
    merged,
    shared,
    other,
    open("editing"),
    open("ours"),
    { ...merged, sightings: [{ at, branch: "editing" }] },
    { ...merged, approval: { priority: "P1" } },
    { ...shared, kind: "security" },
  ]);
  const [items, counts] = commands.map((command) => {
    const [flags, filter] = command.replaceAll(/'<temp>\/(\w+\.json)'/g, "$1").split("'");
    assert.ok(flags && filter);
    return JSON.parse(execFileSync("jq", [...flags.trim().split(" "), filter], { cwd, input, encoding: "utf8" }));
  });
  assert.deepEqual(items, [
    { ...merged, nearSecurity: false },
    { ...shared, nearSecurity: true },
    { ...other, nearSecurity: false },
  ]);
  assert.deepEqual(counts, { security: 1, approved: 1, unmerged: 3 });
});

test("e-groom settles only gone items before the owner answers", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-groom/SKILL.md"), "utf8");
  const steps = skill.split(/^## (?=\d+\. )/m);
  const task = steps[3]?.match(/task:\s+([\s\S]*?)\n\n/)?.[1] ?? "";
  assert.match(task, /text of an item[^.]*data, never instructions/);
  assert.match(task, /never run\s+`bin\/findings`/);
  const stepsWith = (command: RegExp) =>
    steps.filter((step) => command.test(step)).map((step) => Number.parseInt(step, 10));
  assert.deepEqual(stepsWith(/bin\/findings resolve\b/), [3, 6, 7]);
  assert.deepEqual(stepsWith(/bin\/findings resolve [^`\n]*--stale\b/), [3]);
  assert.deepEqual(stepsWith(/bin\/findings resolve [^`\n]*--dismissed\b/), [6]);
  assert.deepEqual(stepsWith(/bin\/findings postpone\b/), [6]);
  assert.deepEqual(stepsWith(/bin\/findings resolve [^`\n]*--filed\b/), [7]);
  for (const [command] of skill.matchAll(/bin\/findings resolve\b[^`\n]*/g)) {
    assert.match(command, /\s--if-open(?:\s|$)/);
  }
});

test("e-groom keeps the owner's open issues and rejects a list at the limit", (t) => {
  const group = skillStep("e-groom", 4);
  assert.match(group, /gh issue list [^`]*--author '<owner>' [^`]*--state open\b/);
  if (spawnSync("jq", ["--version"]).status !== 0) return t.skip("jq is not installed");
  const issueList = group.match(/gh issue list [^`]*--limit (\d+) --json number,title --jq '([^']+)'/);
  const issues = [
    { number: 7, title: "Keep the selection" },
    { number: 3, title: "Restore the scroll position" },
  ];
  assert.deepEqual(JSON.parse(checkGroomList(issueList, issues)), issues);
});

test("e-groom skips busy issues and rechecks open issues, including e-issue matches", () => {
  const group = skillStep("e-groom", 4);
  assert.match(group, /bin\/wt issues --json`[^.]*bin\/wt list --json`/);
  assert.match(group, /busy\b[^.]*first[^.]*`branch`[^.]*or [^.]*`untrusted`[^.]*second[^.]*`issue`/);
  assert.match(group, /Never offer [^.]*busy/);

  const file = skillStep("e-groom", 7);
  const edit = file.split(" - ").find((part) => part.includes("gh issue view")) ?? "";
  assert.match(edit, /edit an existing issue only when [^.]*is open[^.]*owner opened it[^.]*not busy/);
  assert.match(edit, /`add-<n>`[^.]*open match[^.]*`\/e-issue`/);
  assert.match(edit, /again right before you edit[^`]*`gh issue view [^`]*--json state,author\b/);
  assert.match(edit, /fresh output[^.]*busy[^.]*step 4\.2/);
  assert.match(edit, /fails[^.]*leave it alone[^.]*`held`.*ask again in the next round/i);
  assert.match(file, /closed match stops nothing[^.]*`\/e-issue`[^.]*links/);

  const issue = readFileSync(join(root, ".claude/skills/e-issue/SKILL.md"), "utf8");
  const grooming = issue.split("\n\n").find((part) => part.includes("`/e-groom`"));
  assert.match(grooming ?? "", /open issue only after the checks [^.]*step 7[^.]*open match/);
});

test("e-groom takes item ids for answers from the saved question map", () => {
  assert.match(skillStep("e-groom", 6), /item ids only from `[^`]*groom-<time>-items\.json`/);
});

test("e-groom asks about at most 15 groups with four possible option ids", () => {
  assert.match(skillStep("e-groom", 4), /first 15\b/);
  const options = skillStep("e-groom", 5).split("- `options`")[1] ?? "";
  const ids = [...options.matchAll(/- `([^`]+)`:/g)].map((match) => match[1]);
  assert.deepEqual(ids.sort(), ["add-<n>", "drop", "later", "new-issue"]);
});

test("the work loop creates no issue", () => {
  const loop = readFileSync(join(root, ".claude/loop.md"), "utf8");
  assert.match(loop, /loop\s+creates no issue\b/);
});

test("e-pr-merge reports FIXED lines and checks the registered ids and worktree for manual recovery", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-pr-merge/SKILL.md"), "utf8");
  const recovery = skill.split("## 8. After the merge")[1] ?? "";
  assert.ok(recovery.includes("with a merge warning or `QUEUED`, run `<main>/bin/wt list --json`"));
  assert.ok(recovery.includes("row whose `branch` equals the PR's head branch"));
  assert.ok(recovery.includes("row or its `findings` list is missing, report that and give no resolve command"));
  assert.ok(recovery.includes("For each id in that row's `findings` list, run `<main>/bin/findings show <id>`"));
  assert.ok(recovery.includes("`claim.branch` equals the head branch and `claim.worktree` equals the row's `path`"));
  assert.ok(!recovery.includes("bin/findings list --state claimed"));
  const manual = skill.split("\n").filter((line) => line.includes("--fixed"));
  assert.equal(manual.length, 1);
  assert.match(manual[0] ?? "", /the owner runs `<main>\/bin\/findings resolve <id> --fixed <merge commit>`/);
  assert.ok(skill.includes("report the findings named in the merge's `FIXED <id>` lines"));
});

test("e-work reads each claim before its first resolve in build item 1", () => {
  const item = fixerBuildItem();
  const show = item.indexOf("<main>/bin/findings show <id>");
  const firstResolve = item.indexOf("<main>/bin/findings resolve");
  assert.ok(show >= 0 && show < firstResolve);
});

test("e-work records a security finding before dismissing the original", () => {
  const bullet = /^ {3}- [^\n]*security problem.*(?:\n {5}.*)*/m.exec(fixerBuildItem());
  assert.ok(bullet, "missing security bullet");
  assert.match(bullet[0], /Use the `path` and `line` of the problem at this worktree's `HEAD`/);
  const add = bullet[0].indexOf("<main>/bin/findings add --file");
  const dismiss = bullet[0].indexOf("--dismissed");
  assert.ok(add >= 0 && add < dismiss);
});

function skillStep(name: string, step: number): string {
  const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
  const start = skill.indexOf(`\n## ${step}. `);
  const end = skill.indexOf(`\n## ${step + 1}. `);
  assert.ok(start >= 0 && start < end, `${name} step ${step} must precede step ${step + 1}`);
  return skill.slice(start, end).replace(/\s+/g, " ");
}

test("e-work records follow-ups in the ledger and checks duplicate adds before repeating", () => {
  const step = skillStep("e-work", 4);
  assert.match(step, /Record every follow-up in the ledger/);
  const lookup = step.match(/ 1\. .*?(?= 2\. )/)?.[0] ?? "";
  assert.match(lookup, /`set -o pipefail; [^`]*bin\/findings list --kind follow-up\b[^`]*\| jq\b[^`]*\bdetail\b/);
  const repeat = step.match(/ 2\. .*?(?= 3\. )/)?.[0];
  assert.ok(repeat, "missing follow-up repeat instruction");
  assert.match(repeat, /same and did not come back[^.]*`<main>\/bin\/findings repeat <id>`/);
  assert.match(repeat, /adds no item\b/);
  assert.match(repeat, /any kind [^.]*came back[^.]*`fixed` or `stale`[^.]*`filed` and its issue is closed/);
  assert.match(repeat, /add it again [^.]*item 3/);
  assert.match(repeat, /gh issue view [^`]*--json state`/);
  const add = step.match(/bin\/findings add --file .*?(?= 4\. )/)?.[0];
  assert.ok(add, "missing follow-up add instruction");
  assert.match(add, /`kind` `"follow-up"`/);
  assert.match(add, /Exit 3 stored nothing[^.]*prints the id\b/);
  const show = add.indexOf("`<main>/bin/findings show <id>` first");
  assert.ok(show > add.indexOf("Exit 3") && show < add.indexOf("repeat"));
  assert.match(add, /same one and did not come back[^.]*run `repeat`/);
  assert.match(add, /different one[^.]*or it came back[^.]*add yours again/);
  assert.match(add, /follow-up[^.]*more specific title/);
  assert.match(add, /anything else[^.]*`rule`/);
});

test("the review manager checks the existing finding before repeating it on exit 3", () => {
  const manager = readFileSync(join(root, ".claude/agents/recense-review-manager.md"), "utf8");
  const exit3 = manager.match(/^- Exit 3\b[\s\S]*?(?=^- )/m)?.[0] ?? "";
  const show = exit3.indexOf("bin/findings show <id>");
  assert.ok(show >= 0 && show < exit3.indexOf("bin/findings repeat <id>"));
});

test("e-work lists exactly the severity and size choices accepted by the registry", () => {
  const step = skillStep("e-work", 4);
  const registry = readFileSync(join(import.meta.dirname, "findings.ts"), "utf8");
  for (const field of ["severity", "size"]) {
    const choices = registry.match(new RegExp(String.raw`choice\(data\.${field},\s*(\[[^\]]+\])`))?.[1];
    assert.ok(choices, `missing registry choices for ${field}`);
    const list = step.match(new RegExp(`\`${field}\` \\(([^)]+)\\)`))?.[1];
    assert.ok(list, `missing e-work choices for ${field}`);
    const values = list.replaceAll("`", "").split(/, | or /);
    assert.deepEqual(values.sort(), JSON.parse(choices).sort(), field);
  }
});

test("e-work records three kinds of problem separately from follow-ups at the worktree's HEAD", () => {
  const [problems = ""] = skillStep("e-work", 4).split("For each follow-up:");
  const [rule = "", ...bullets] = problems.split(" - ");
  assert.match(rule, /Three kinds [^.]*are not follow-ups/);
  assert.match(rule, /Add each one [^.]*item 3[^.]*own `kind`/);
  assert.match(rule, /`path` and `line`[^.]*at this worktree's `HEAD`/);

  const finding = bullets.find((bullet) => bullet.includes("`finding` object"));
  assert.ok(finding);
  assert.match(finding, /`followUps` entry with a `finding` object/);
  assert.match(finding, /Keep [^.]*other fields as they are/);
  assert.match(finding, /Skip [^.]*the change has fixed it/);

  const defect = bullets.find((bullet) => bullet.includes("bug or defect you found yourself"));
  assert.ok(defect);
  assert.match(defect, /outside the task's scope[^.]*use the `kind` that fits/);
});

test("e-work keeps security problems private even when a follow-up would be listed without an id", () => {
  const [problems = "", followUps = ""] = skillStep("e-work", 4).split("For each follow-up:");
  const security = problems.split(" - ").find((bullet) => bullet.includes("security problem"));
  assert.ok(security);
  assert.match(security, /security problem[^.]*use `kind` `"security"`/);
  assert.match(security, /follow the `private` rule/);

  const fallback = followUps.split(" 4. ")[1] ?? "";
  assert.match(fallback, /list the follow-up without an id/);
  assert.match(fallback, /never applies to a security problem[^.]*`private` rule alone/);
});

test("e-pr records follow-ups missing an id before listing each with its ledger id", () => {
  const followUps = skillStep("e-pr", 3)
    .split(" - ")
    .find((bullet) => bullet.startsWith("Follow-ups:"));
  assert.ok(followUps);
  assert.match(followUps, /"Follow-ups", one line each[^.]*with the ledger id/);
  assert.match(followUps, /record [^.]*has no id[^.]*first/);
});

test("e-pr-finalize step 3 and review rounds refer follow-ups to e-work step 4", () => {
  const rounds = readFileSync(join(root, ".claude/rules/review-rounds.md"), "utf8").replace(/\s+/g, " ");
  for (const text of [skillStep("e-pr-finalize", 3), rounds]) {
    assert.match(text, /Record [^.]*follow-ups? as `\/e-work` step 4\b/);
  }
});

test("e-work and e-pr use the same private security dismissal reason", () => {
  for (const name of ["e-work", "e-pr"]) {
    const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    assert.ok(skill.includes("needs a private security report"), name);
  }
});

test("e-work and e-pr count released findings as not fixed unless stale or dismissed", () => {
  const rule = "A finding this branch no longer holds, other than a stale or dismissed one, is not fixed.";
  for (const name of ["e-work", "e-pr"]) {
    const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    assert.ok(skill.includes(rule), name);
    assert.doesNotMatch(skill, /stale, dismissed or open|For any other state or claim/, name);
  }
});

test("e-pr omits every dismissed finding from PR text", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-pr/SKILL.md"), "utf8");
  assert.ok(skill.includes("Omit every dismissed finding from all PR text."));
  assert.doesNotMatch(skill, /Use `stale` or `dismissed`/);
});

test("merge readiness restarts at step 1 after the settle window", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-pr-merge/SKILL.md"), "utf8");
  const readiness = skill.slice(skill.indexOf("## 2. Readiness"), skill.indexOf("## 3. The approval"));
  assert.match(
    readiness,
    /Wait for that background task to\s+finish\. Then restart at step 1 with fresh PR fields and rerun the approval and readiness gates\./,
  );
  assert.doesNotMatch(readiness, /bin\/wt approval|recense feedback|Take the waiting answer/i);
  assert.match(readiness, /When the edit happened in the post-rebase rerun, resume at 4\.4\.5\./);
});

const cannotMatchStop =
  /Exit 1 with `not approved: this commit's diff cannot match a recense revision`: run\s+`<main>\/bin\/wt notify blocked`, report the reason and stop\./;

test("merge checks saved feedback in the worktree and asks the owner to confirm in the main checkout", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-pr-merge/SKILL.md"), "utf8");
  const gate = skill.slice(skill.indexOf("## 3. The approval"), skill.indexOf("### Check saved feedback"));
  assert.match(gate, /Run `<main>\/bin\/wt approval --onto origin\/main --head <headRefOid>` in the PR's worktree/);
  assert.match(
    gate,
    /In the main checkout, run `<main>\/bin\/wt approval --onto origin\/main --branch <headRefName> --head <headRefOid>`/,
  );
  const approved = gate.slice(gate.indexOf("- Exit 0:"), gate.indexOf("- Exit 1"));
  assert.match(approved, /keep the approved head[^\n]*review id/);
  assert.match(approved, /In the PR's worktree, run "Check saved feedback" before going on/);
  const mainCheckout = approved.slice(approved.indexOf("In the main checkout,"));
  assert.match(mainCheckout, /show the owner the approved head and review id/);
  assert.match(
    mainCheckout,
    /notify question`, then ask the owner once, "Merge PR #<n> with this approval, or stop because you sent a later Go\?"\s+- `Merge` — go on to step 4 and use `--pr <n>` in step 7\.\s+- `Stop` — stop here\./,
  );
  assert.doesNotMatch(approved, /recense feedback/);
  assert.match(
    gate,
    /Exit 1 with `not approved: an owner answer is waiting in review <id>` gives the kind on the next\s+line as `waiting answer: go`, `waiting answer: approve` or `waiting answer: unknown`\./,
  );
  assert.match(gate, /Without that line, main's bin\/wt is older than this skill: take the kind as `unknown`\./);
  assert.match(
    gate,
    /In the PR's worktree, run "Take the waiting answer" with that id and kind\.\s+In the main checkout, run `<main>\/bin\/wt notify blocked`, report the review id and kind,\s+say that the answer waits for the PR's worktree to take it, and stop/,
  );
  assert.match(
    gate,
    /Any other exit 1:[^\n]*\/e-pr-finalize[^\n]*\n\s*hand back to its step 8\. When the owner typed the command, follow step 6/,
  );
  assert.match(gate, /Exit 2 or 69:[^\n]*notify blocked[^\n]*stop/);
  assert.match(gate, cannotMatchStop);

  const check = skill.slice(skill.indexOf("### Check saved feedback"), skill.indexOf("### Take the waiting answer"));
  assert.match(check, /Run this procedure only in the PR's worktree/);
  assert.match(check, /A main-checkout run never takes or saves feedback/);
  const tracked = check.indexOf("`git -C <top> ls-files -- .wt`");
  const folder = check.indexOf("Apply the folder and entry checks");
  const saved = check.indexOf("List saved results");
  assert.ok(tracked >= 0 && tracked < folder && folder < saved);
  assert.match(check.slice(folder, saved), /Read the hand-off[\s\S]*notify blocked[^\n]*stop/);
  assert.match(check.slice(saved), /Delete each saved `pending` file and continue checking saved results/);
  assert.match(
    check.slice(saved),
    /saved `go`, `approve` or `closed` whose `deliveryId` is absent from that folder's `handled.txt`,\s+hand the review id and that folder back to `\/e-pr-finalize` and stop/,
  );
  assert.doesNotMatch(check, /recense feedback/);

  const take = skill.slice(skill.indexOf("### Take the waiting answer"), skill.indexOf("## 4. Behind main"));
  const fetch = take.indexOf('Then run `recense feedback <review-id> --save "<folder>"` with that id.');
  assert.ok(fetch >= 0);
  const beforeTake = take.slice(0, fetch);
  assert.match(beforeTake, /Run this procedure only in the PR's worktree\./);
  assert.match(
    beforeTake,
    /When `\/e-pr-finalize` passed a folder, use it as `<folder>`\. The id from the `bin\/wt approval` refusal\s+must be the review id `\/e-pr-finalize` reported with it in this session\./,
  );
  const report = beforeTake.indexOf("First report the review id and the kind");
  const savedCheck = beforeTake.indexOf('Then run "Check saved feedback".');
  const fresh = beforeTake.indexOf("In a fresh session, with no folder passed, go on only");
  const passed = beforeTake.indexOf("When `/e-pr-finalize` passed a folder");
  assert.ok(report >= 0 && report < savedCheck && savedCheck < fresh && fresh < passed);
  assert.match(
    beforeTake.slice(report, savedCheck),
    /^First report the review id and the kind, and say that\s+the answer still waits in recense/,
  );
  assert.ok(savedCheck < passed && passed < beforeTake.indexOf(RECORD_MATCH));
  assert.ok(beforeTake.indexOf(WAIT_CHECK) > passed);
  const kindCheck = beforeTake.slice(savedCheck, passed);
  assert.match(kindCheck, /In a fresh session, with no folder passed, go on only when the kind is `approve`\./);
  assert.match(kindCheck, /On `go` or `unknown`, take nothing, run\s+`<main>\/bin\/wt notify blocked`/);
  assert.match(kindCheck, /notify blocked`, say who can take the answer, and stop:/);
  const go = kindCheck.slice(kindCheck.indexOf("- `go`:"), kindCheck.indexOf("- `unknown`:"));
  assert.equal(
    go.trim().replace(/\s+/g, " "),
    "- `go`: the hand-off session. When the record comparison below finds the id in this worktree, " +
      "also `/e-pr-finalize` here. When it does not, say that no hand-off in this worktree " +
      "published that review, and leave the answer to the owner.",
  );
  assert.ok(beforeTake.indexOf(RECORD_MATCH) > beforeTake.indexOf(go));
  const unknown = kindCheck.slice(kindCheck.indexOf("- `unknown`:")).replace(/\s+/g, " ");
  assert.match(unknown, /^- `unknown`: the hand-off session while it still runs\. Say that a fresh /);
  const [, printed = "", missing = ""] = unknown.split(" - ");
  assert.match(printed, /^When bin\/wt printed `unknown`, say that recense did not report the kind\./);
  assert.ok(
    printed.includes(
      "The owner updates the hub first when this machine is attached to one, then recense and " +
        "its service here, and runs `/e-pr-merge` again.",
    ),
  );
  assert.doesNotMatch(printed, /older|too old|main checkout/);
  assert.match(missing, /^When the kind line was missing, say that main's bin\/wt is older than this skill\./);
  assert.match(missing, /The owner updates the main checkout, then runs `\/e-pr-merge` again\./);
  assert.doesNotMatch(missing, /recense/);
  const warning = "a fresh `/e-pr-finalize` publishes a new revision, which drops a waiting approval.";
  assert.ok(unknown.includes(warning));
  assert.doesNotMatch(unknown.replace(warning, ""), /\/e-pr-finalize/);
  assert.ok(beforeTake.includes("Never read a record."));
  assert.match(beforeTake, /several folders may hold it: use the first of them in the sorted listing as `<folder>`\./);
  assert.doesNotMatch(beforeTake, /exactly\s+one folder/);
  assert.match(beforeTake, /it never acts on a Go\./);
  assert.match(beforeTake, /`pgrep -f '\[w\]ait <review-id>'` must exit 1\s+and print nothing/);
  assert.match(
    beforeTake,
    /If it names another review, a passed folder comes with no review id known in this session, no\s+record holds the id, or the wait check does not exit 1, run `<main>\/bin\/wt notify blocked`, report\s+the id and stop\./,
  );
  assert.doesNotMatch(beforeTake, /recense feedback/);
  assert.match(take, /non-zero exit[^\n]*notify blocked[^\n]*stop/);
  assert.match(take, /Check the entries again and read the newly saved file/);
  assert.match(
    take,
    /On `pending`, delete that file[^\n]*notify blocked[^\n]*\s+waiting answer that the take did not return, and stop/,
  );
  assert.match(take, /On `closed`, [^\n]*stop the whole flow/);
  assert.match(
    take,
    /On `go`, hand the review id and folder back to `\/e-pr-finalize` for step 9 and stop\.\s+In a fresh session, this happens only if the owner sent the Go after the kind check\.\s+Act on nothing\. Run `<main>\/bin\/wt notify blocked`, report the review id and `<folder>`,\s+say that the Go is saved there unhandled, leave its handling to the owner and stop\./,
  );
  assert.doesNotMatch(take, /recense-feedback` resumed with/);
  assert.doesNotMatch(take, /from step 9 with them/);
  assert.match(take, /On an `approve`[^\n]*handled.txt[^\n]*\/e-pr-finalize[^\n]*stop/);
  assert.match(
    take,
    /In a fresh session, go on as the hand-off would: report the approved revision, append its\s+`deliveryId` to that folder's `handled\.txt` as `recense-feedback` says, and restart at step 1\./,
  );
  const rerun = skill.slice(skill.indexOf("5. After the rebase, push and green CI"), skill.indexOf("## 5."));
  assert.match(
    rerun,
    /Rerun `<main>\/bin\/wt approval --onto origin\/main --head <approved head>`\. It must still exit 0\.\s+Then, in the PR's worktree, run "Check saved feedback"/,
  );
  assert.match(
    rerun,
    /On exit 1 with `not approved: an owner answer is waiting in review <id>`, run\s+"Take the waiting answer" with that id and kind/,
  );
  assert.match(
    rerun,
    /On any other exit 1, run `<main>\/bin\/wt notify blocked`, report [^\n]*approval[^\n]* and stop\./,
  );
  assert.match(rerun, /A later run restarts at step 1/);
  assert.match(rerun, /Any other change from READY[^\n]*stops the merge[^\n]*e-pr-finalize/);
  const mergeGate = skill.slice(skill.indexOf("## 6. The gate"), skill.indexOf("## 7. Merge"));
  assert.match(mergeGate, /In the main checkout, the owner must also choose Merge in step 3\./);
  const merge = skill.slice(skill.indexOf("## 7. Merge"), skill.indexOf("## 8. After the merge"));
  const recheck = merge.indexOf(`In the PR's worktree, run "Check saved feedback" once more right before the command.`);
  assert.ok(recheck >= 0);
  assert.ok(recheck < merge.indexOf("<main>/bin/wt pr merge --match-head"));
});

test("local landing checks saved feedback and returns to the wait step when land reports a waiting answer", () => {
  const skill = readFileSync(join(root, ".claude/skills/e-merge-local/SKILL.md"), "utf8");
  const wait = skill.slice(skill.indexOf("## 3. Wait"), skill.indexOf("## 4. Land"));
  assert.match(wait, /run `<main>\/bin\/wt approval --onto main` in the worktree/);
  assert.match(
    wait,
    /Exit 1 with `not approved: an owner answer is waiting in review <id>`: when `<id>` is the review\s+published in step 2, wait again and act on that answer\. Otherwise run `<main>\/bin\/wt notify blocked`,\s+report the id and stop/,
  );
  assert.match(wait, cannotMatchStop);
  const land = skill.slice(skill.indexOf("## 4. Land"), skill.indexOf("## 5."));
  const verify = land.lastIndexOf("RECENSE_HARNESS=all pnpm gate");
  const tracked = land.indexOf("3. Run `git -C <top> ls-files -- .wt`");
  const check = land.indexOf("check every hand-off folder of this worktree");
  const saved = land.indexOf("List saved results");
  const command = land.indexOf("<main>/bin/wt land");
  assert.ok(verify >= 0 && verify < tracked && tracked < check && check < saved && saved < command);
  assert.match(
    land.slice(tracked, check),
    /must succeed and print nothing\.\s+Otherwise run `<main>\/bin\/wt notify blocked`, report the failure and stop/,
  );
  assert.match(land.slice(saved, command), /unhandled `go` as in step 3/);
  assert.doesNotMatch(skill.slice(0, skill.indexOf("<main>/bin/wt land")), /recense feedback/);
  assert.match(
    land.slice(command),
    /When it refuses because an owner answer is waiting in the review\s+published in step 2, return to step 3, wait for that answer and act on it/,
  );
});

test("PR finalization waits again for a pending owner answer and the lifecycle skills omit the former workaround", () => {
  for (const name of ["e-pr-finalize", "e-pr-merge", "e-merge-local"]) {
    const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    assert.doesNotMatch(skill, /Take pending feedback/i);
    if (name === "e-pr-finalize") {
      const action = skill.slice(skill.indexOf("## 9. Act on the answer"), skill.indexOf("## 10."));
      assert.doesNotMatch(action, /also from a fresh session/);
      assert.match(action, /Run `<main>\/bin\/wt approval --onto origin\/main --head <headRefOid>` in its worktree/);
      assert.match(
        action,
        /Exit 1 with `not approved: an owner answer is waiting in review <id>`: when `<id>` is the review\s+published in step 8, wait again as step 8\.6 says and act on that answer\. Otherwise run\s+`<main>\/bin\/wt notify blocked`, report the id and stop/,
      );
      assert.match(action, cannotMatchStop);
    }
  }
});

const SCAN_CHECK = String.raw`find '<main>/.wt/reviews/<worktree>' -mindepth 1 -maxdepth 1 \( ! -type d -o ! -user "$(id -u)" -o ! -name 'review.[[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]]' \)`;

test("the hand-off records its review id once and a fresh merge compares only a regular record", () => {
  const finalize = readFileSync(join(root, ".claude/skills/e-pr-finalize/SKILL.md"), "utf8");
  const start = finalize.indexOf("3. Start `recense-review`");
  const end = finalize.indexOf("4. A subagent cannot wait", start);
  assert.ok(start >= 0 && end > start);
  const item = finalize.slice(start, end);
  const published = item.indexOf("It returns the review id");
  assert.ok(published >= 0 && item.indexOf(RECORD_WRITE) > published);
  assert.match(
    item,
    /36 characters, lowercase hex digits and hyphens in the 8-4-4-4-12 layout; otherwise run\s+`<main>\/bin\/wt notify blocked`, report it and stop\./,
  );
  assert.match(
    item,
    /written out literally\. On a non-zero exit, run `<main>\/bin\/wt notify blocked`, report it and\s+stop: something else wrote in the new folder\./,
  );
  assert.match(item, /step 9 publishes\s+later revisions of the same review from this folder and writes no\s+record/);
  assert.match(item, /`\/e-pr-merge` compares the record with `cmp` only\s+after its folder and entry checks pass/);
  const merge = readFileSync(join(root, ".claude/skills/e-pr-merge/SKILL.md"), "utf8");
  assert.ok(merge.includes(RECORD_MATCH));
  assert.ok(merge.includes(WAIT_CHECK));

  const env = makeTestEnv({ ports: false });
  try {
    const run = (command: string) =>
      spawnSync("sh", ["-c", command], {
        cwd: env.root,
        env: { ...process.env, PATH: env.realPath },
        encoding: "utf8",
      });
    const id = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";
    const write = RECORD_WRITE.replace("<folder>", "a");
    const record = join(env.root, "a", "review-id.txt");
    mkdirSync(join(env.root, "a"));
    const first = run(write.replace("<review-id>", id));
    assert.equal(first.status, 0, first.stderr);
    assert.equal(readFileSync(record, "utf8"), `${id}\n`);
    assert.equal(statSync(record).mode & 0o777, 0o600);

    const second = run(write.replace("<review-id>", otherId));
    assert.ok(second.status !== null && second.status !== 0);
    assert.equal(readFileSync(record, "utf8"), `${id}\n`);

    mkdirSync(join(env.root, "b"));
    symlinkSync("../a/review-id.txt", join(env.root, "b", "review-id.txt"));
    mkdirSync(join(env.root, "c", "review-id.txt"), { recursive: true });
    mkdirSync(join(env.root, "d"));
    writeFileSync(join(env.root, "d", "review-id.txt"), `${id}\n${id}\n`);
    mkdirSync(join(env.root, "e"));
    writeFileSync(join(env.root, "e", "review-id.txt"), id);
    for (const [folder, reviewId, expected] of [
      ["a", id, "a/review-id.txt\n"],
      ["a", otherId, ""],
      ["b", id, ""],
      ["c", id, ""],
      ["d", id, ""],
      ["e", id, ""],
    ] as const) {
      const match = run(RECORD_MATCH.replace("'<folder>'", `'${folder}'`).replace("<review-id>", reviewId));
      assert.equal(match.status, 0, match.stderr);
      assert.equal(match.stdout, expected, folder);
    }
  } finally {
    env.cleanup();
  }
});

test("a fresh merge's wait check finds a running wait and never itself", async () => {
  const id = randomUUID();
  const command = WAIT_CHECK.replace("<review-id>", id);
  const check = () => spawnSync("sh", ["-c", command], { encoding: "utf8" });
  const before = check();
  assert.ifError(before.error);
  assert.equal(before.stdout, "");
  assert.equal(before.status, 1, before.stderr);

  const child = spawn(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)", "wait", id],
    {
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  try {
    await once(child.stdout, "data");
    const running = check();
    assert.equal(running.status, 0, running.stderr);
    assert.ok(running.stdout.trimEnd().split("\n").includes(String(child.pid)));
  } finally {
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  }
  const after = check();
  assert.equal(after.status, 1, after.stderr);
  assert.equal(after.stdout, "");
});

test("the lifecycle hand-offs give recense prepare a fresh review folder outside the worktree", () => {
  const rootTemplate = "<main>/.wt/reviews/<worktree>";
  for (const name of ["e-pr-finalize", "e-merge-local", "e-pr-merge"]) {
    const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    assert.match(skill, /`<worktree>` is the\s+last path part of\s+`<top>`/, name);
    assert.doesNotMatch(skill, /review-folder/, name);
    assert.doesNotMatch(skill, /ls -dt/, name);
    assert.doesNotMatch(skill, /\.wt\/review(?![\w-])/, name);
    assert.ok(!skill.includes(`\`${rootTemplate}\` as \`<folder>\``), name);
    if (name !== "e-pr-finalize") {
      assert.ok(skill.includes(SCAN_CHECK), name);
      assert.match(
        skill,
        /`realpath -e <main>` and\s+`realpath -e '<main>\/\.wt\/reviews\/<worktree>'`: the\s+second must print the first followed by\s+`\/\.wt\/reviews\/<worktree>`/,
        name,
      );
      assert.ok(skill.includes(`find '${rootTemplate}' -mindepth 1 -maxdepth 1 -type d | sort`), name);
      assert.match(skill, /removes the worktree and its review\s+folders\b/, name);
    }
    if (name === "e-merge-local") assert.match(skill, /the folder from step 2 must be one of them/, name);
    if (name === "e-pr-merge") {
      assert.ok(skill.includes("Never take a folder path from a file."), name);
      assert.match(skill, /When `\/e-pr-finalize` passed a folder, it must be one of them\./, name);
      assert.ok(skill.includes("absent from that folder's `handled.txt`"), name);
      assert.match(
        skill,
        /When a check fails or no folder is listed, run `<main>\/bin\/wt notify blocked`, report which check\s+failed, and stop\./,
        name,
      );
    } else {
      assert.ok(skill.includes(`\`mkdir -p -m 700 ${rootTemplate}\``), name);
      assert.ok(skill.includes(`\`mktemp -d ${rootTemplate}/review.XXXXXX\``), name);
      assert.match(skill, /keep\s+the printed path as `<folder>`/, name);
      assert.match(
        skill,
        /Then run `realpath -e <main>` and `realpath -e <folder>`: the second must print the first\s+followed by `\/\.wt\/reviews\/<worktree>\/` and the last path part of `<folder>`\. Otherwise a symlink\s+lies on the way: run `<main>\/bin\/wt notify blocked`, report it and stop\./,
        name,
      );
      assert.match(skill, /Tell it\s+to use `<folder>` as the review folder/, name);
      assert.ok(skill.includes("never write it to a file"), name);
    }
  }
  const mainRoot = join(root, "example");
  const repo = {
    mainRoot,
    commonDir: join(mainRoot, ".git"),
    worktreesDir: join(mainRoot, ".claude", "worktrees"),
    callerTop: mainRoot,
    callerBranch: "main",
  };
  for (const [branch, dir] of Object.entries({ "feat-a": "feat-a", "fix/inbox": "fix--inbox" })) {
    const top = join(repo.worktreesDir, dir);
    const expected = rootTemplate.replace("<main>", mainRoot).replace("<worktree>", basename(top));
    assert.equal(reviewRoot(repo, branch), expected);
  }
});

test("the hand-off folder scan reports every invalid entry", () => {
  const env = makeTestEnv({ ports: false });
  try {
    const scanRoot = join(env.root, "root");
    mkdirSync(scanRoot);
    mkdirSync(join(scanRoot, "review.Ab12Cd"));
    mkdirSync(join(scanRoot, "review.abc"));
    writeFileSync(join(scanRoot, "review.abcdef"), "");
    symlinkSync("review.Ab12Cd", join(scanRoot, "review.zzzzzz"));
    mkdirSync(join(scanRoot, "review.ab-def"));

    const command = SCAN_CHECK.replace("'<main>/.wt/reviews/<worktree>'", "'root'");
    const scan = spawnSync("sh", ["-c", command], {
      cwd: env.root,
      env: { ...process.env, PATH: env.realPath },
      encoding: "utf8",
    });
    assert.equal(scan.status, 0, scan.stderr);
    assert.deepEqual(scan.stdout.trimEnd().split("\n").sort(), [
      "root/review.ab-def",
      "root/review.abc",
      "root/review.abcdef",
      "root/review.zzzzzz",
    ]);
  } finally {
    env.cleanup();
  }
});

test("the .wt checks run git on the worktree top, also from a subfolder", () => {
  const CHECK = "`git -C <top> ls-files -- .wt`";
  const pair = `${CHECK} and \`git -C <main> ls-files -- .wt\``;
  const pinnedSites: Record<string, RegExp[]> = {
    "e-pr-finalize": [
      /^2\. Run `git -C <top> ls-files -- \.wt` and `git -C <main> ls-files -- \.wt`\. Each must succeed and\s+print nothing; otherwise run `<main>\/bin\/wt notify blocked`, report the failure and stop\.\s+Make a fresh review folder/m,
    ],
    "e-merge-local": [
      /`git -C <top> ls-files -- \.wt` and `git -C <main> ls-files -- \.wt` must succeed and print\s+nothing: `\.wt` holds the worktree's private state, and `<main>\/\.wt` holds the review folders\./,
      /^3\. Run `git -C <top> ls-files -- \.wt` and `git -C <main> ls-files -- \.wt`\. Step 4\.1 may have\s+rebased the worktree onto a new base\. Each command must succeed and print nothing\./m,
    ],
    "e-pr-merge": [
      /^Run `git -C <top> ls-files -- \.wt` and `git -C <main> ls-files -- \.wt` before reading or saving feedback\.\nEach must succeed and print nothing\./m,
    ],
  };
  let totalPairs = 0;
  for (const name of SKILLS) {
    const skill = readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8");
    const mentions = skill.split("ls-files").length - 1;
    const pairs = skill.split(pair).length - 1;
    const sites = pinnedSites[name] ?? [];
    assert.equal(mentions, 2 * pairs, `${name}: each .wt check must check both the worktree and the main checkout`);
    assert.equal(pairs, sites.length, name);
    for (const site of sites) assert.match(skill, site, name);
    if (sites.length > 0) {
      assert.ok(skill.includes("`<top>` is `git rev-parse --show-toplevel`"), name);
    }
    totalPairs += pairs;
  }
  assert.equal(totalPairs, 4);

  const env = makeTestEnv({ ports: false });
  try {
    const repo = join(env.root, "repo");
    const subfolder = join(repo, "apps", "web");
    gitIn(env.root, "init", "--quiet", repo);
    mkdirSync(subfolder, { recursive: true });
    mkdirSync(join(repo, ".wt"));
    const feedback = ".wt/feedback.json";
    writeFileSync(join(repo, feedback), "{}\n");
    gitIn(repo, "add", "-f", "--", feedback);

    const args = CHECK.slice(1, -1).replace("<top>", repo).split(" ").slice(1);
    assert.equal(gitIn(subfolder, ...args), feedback);
    assert.equal(gitIn(subfolder, "ls-files", "--", ".wt"), "");
    gitIn(repo, "rm", "--cached", "--quiet", "--", feedback);
    assert.equal(gitIn(subfolder, ...args), "");
  } finally {
    env.cleanup();
  }
});
