// Keeps the agent instructions small and wired (AGENTS.md, "Who does what") and skill files small.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Codex silently truncates the AGENTS.md chain at 32 KiB; 16 KiB leaves room for the user's global
// file (about 11 KiB today).
const AGENTS_MAX_BYTES = 16384;
const CLAUDE_MAX_BYTES = 1024;
const RULE_MAX_BYTES = 7168;

// Agents load these files on every review, feedback round or publish, so growth costs context
// each time. The limits sit 10 to 15 percent above the 2026-12-17 sizes, rounded to whole KiB.
// recense-publish keeps the bound from test/skills.test.ts. Raise a limit only on purpose.
// Every file shipped from plugin/skills/ needs an entry. The build skips dot-named files and folders.
export const SKILL_MAX_BYTES: Readonly<Record<string, number>> = {
  "plugin/skills/recense-feedback/SKILL.md": 20480,
  "plugin/skills/recense-opinion/SKILL.md": 6000,
  "plugin/skills/recense-opinion/references/example.md": 2200,
  "plugin/skills/recense-publish/SKILL.md": 6143,
  "plugin/skills/recense-publish/references/asks.md": 7168,
  "plugin/skills/recense-review/SKILL.md": 36864,
  "plugin/skills/recense-review/references/manifest.md": 30720,
  "plugin/skills/recense-review/references/writing.md": 38912,
};

export interface BudgetResult {
  errors: string[];
  summary: string;
}

/** The lines between the first two `---` lines, or null when there is no frontmatter. */
function frontmatter(text: string): string[] | null {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  return end === -1 ? null : lines.slice(1, end);
}

function pathsEntries(front: string[]): string[] | null {
  const index = front.findIndex((line) => /^paths:/.test(line));
  const header = front[index];
  if (header === undefined) return null;
  const inline = header.replace(/^paths:\s*/, "").trim();
  if (inline.startsWith("[")) {
    return inline
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
      .filter((entry) => entry !== "");
  }
  const entries: string[] = [];
  for (const line of front.slice(index + 1)) {
    const match = /^\s*-\s+(.+?)\s*$/.exec(line);
    if (!match?.[1]) break;
    entries.push(match[1].replace(/^["']|["']$/g, ""));
  }
  return entries;
}

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => path.join(dir, name));
}

function skillFiles(root: string): string[] {
  const dir = "plugin/skills";
  if (!existsSync(path.join(root, dir))) return [];
  const files: string[] = [];
  function visit(relativeDir: string): void {
    for (const entry of readdirSync(path.join(root, relativeDir), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = path.posix.join(relativeDir, entry.name);
      if (entry.isDirectory()) visit(rel);
      else if (entry.isFile()) files.push(rel);
    }
  }
  visit(dir);
  return files.sort();
}

export function checkBudget(root: string): BudgetResult {
  const errors: string[] = [];

  const agentsPath = path.join(root, "AGENTS.md");
  let agentsText = "";
  let agentsBytes = 0;
  if (!existsSync(agentsPath)) {
    errors.push("AGENTS.md is missing");
  } else {
    agentsBytes = statSync(agentsPath).size;
    agentsText = readFileSync(agentsPath, "utf8");
    if (agentsBytes > AGENTS_MAX_BYTES) {
      errors.push(`AGENTS.md is ${agentsBytes} bytes; the limit is ${AGENTS_MAX_BYTES}`);
    }
  }

  const claudePath = path.join(root, "CLAUDE.md");
  if (!existsSync(claudePath)) {
    errors.push("CLAUDE.md is missing");
  } else {
    const claudeBytes = statSync(claudePath).size;
    if (claudeBytes > CLAUDE_MAX_BYTES) {
      errors.push(`CLAUDE.md is ${claudeBytes} bytes; the limit is ${CLAUDE_MAX_BYTES}`);
    }
    if (!readFileSync(claudePath, "utf8").split(/\r?\n/).includes("@AGENTS.md")) {
      errors.push("CLAUDE.md must contain a line that is exactly @AGENTS.md");
    }
  }

  const rules = markdownFiles(path.join(root, ".claude", "rules"));
  for (const file of rules) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const bytes = statSync(file).size;
    if (bytes > RULE_MAX_BYTES) {
      errors.push(`${rel} is ${bytes} bytes; the limit is ${RULE_MAX_BYTES}`);
    }
    const front = frontmatter(readFileSync(file, "utf8"));
    const entries = front === null ? null : pathsEntries(front);
    if (entries === null) {
      errors.push(`${rel} needs frontmatter with a paths: key`);
    } else if (entries.length === 0) {
      errors.push(`${rel} has an empty paths: list`);
    }
    if (!agentsText.includes(rel)) {
      errors.push(`${rel} is not named in AGENTS.md, so Codex is never pointed to it`);
    }
  }

  const agents = markdownFiles(path.join(root, ".claude", "agents"));
  for (const file of agents) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const front = frontmatter(readFileSync(file, "utf8"));
    const modelLine = front?.find((line) => /^model:/.test(line));
    const model = modelLine?.replace(/^model:\s*/, "").replace(/["']/g, "").trim();
    if (!model || model === "inherit") {
      errors.push(`${rel} needs a pinned model: in its frontmatter (not inherit)`);
    }
    const nameLine = front?.find((line) => /^name:/.test(line));
    const agentName = nameLine?.replace(/^name:\s*/, "").replace(/["']/g, "").trim();
    const fileName = path.basename(file, ".md");
    if (agentName !== fileName) {
      errors.push(`${rel} needs name: ${fileName} in its frontmatter, so the model pin finds it`);
    }
  }

  const skills = skillFiles(root);
  for (const rel of skills) {
    const limit = SKILL_MAX_BYTES[rel];
    if (limit === undefined) {
      errors.push(`${rel} has no byte limit; add one to SKILL_MAX_BYTES in scripts/check-budget.ts`);
      continue;
    }
    const bytes = statSync(path.join(root, rel)).size;
    if (bytes > limit) errors.push(`${rel} is ${bytes} bytes; the limit is ${limit}`);
  }
  for (const rel of Object.keys(SKILL_MAX_BYTES)) {
    if (!skills.includes(rel)) errors.push(`${rel} has a byte limit but is missing`);
  }

  const summary = `check:budget ok: AGENTS.md ${agentsBytes}/${AGENTS_MAX_BYTES} bytes, ${rules.length} rules, ${agents.length} agents, ${skills.length} skill files`;
  return { errors, summary };
}

function main(): void {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const { errors, summary } = checkBudget(root);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    process.exit(1);
  }
  console.log(summary);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
