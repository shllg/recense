import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import {
  type AgentInfo,
  agentInside,
  agentInventory,
  assertHcTarget,
  detectedBackend,
  errorFrom,
  HerdrError,
  hcCall,
  hcGet,
  hcLocatedListing,
  hcOutput,
  herdrBin,
  herdrCall,
  herdrId,
  herdrLocatedAgents,
  isNotifyKind,
  type LocatedAgent,
  mapHerdrError,
  notify,
  parseAgents,
  tidy,
} from "./agents.ts";
import type { Command, CommandTable } from "./command.ts";
import { type BundleFinding, checkedFindingIds, claimFindings, readBundleFindings } from "./findings.ts";
import { originRepository } from "./gh.ts";
import { issueSlug, type PickedIssue, pickIssue } from "./issues.ts";
import { run } from "./proc.ts";
import { allocatePort, busyPorts, readRegistry, withRegistry } from "./registry.ts";
import { listGitWorktrees, type Repo, refExists } from "./repo.ts";
import { originHasBranch, type SetupResult, setup, worktreeDirName, writeNew } from "./setup.ts";
import {
  BRANCH_PREFIX,
  branchName,
  type Exit,
  hcAddress,
  isFixerBranch,
  issueNumber,
  parseFlags,
  readFileBytes,
  requireIssueBranch,
  WtError,
} from "./validate.ts";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function samePath(a: string, b: string): boolean {
  return a === b || resolve(a) === resolve(b);
}

// ---------------------------------------------------------------------------------------------
// Spawn

export type SpawnOptions = {
  mode: "github" | "local";
  model?: string;
  effort?: string;
  issue?: number;
  findings?: string[];
  slug?: string;
};

export interface SpawnResult {
  backend: "herdr" | "hc";
  number?: string;
  slug: string;
  branch: string;
  agent: string;
  path: string;
  port: number;
  recenseHome: string;
  issue?: { number: number; url: string };
  findings?: string[];
  workspaceId: string;
  workspaceLabel: string;
  /** What herdr reported after the prompt: the agent works or waits for an answer. */
  state: "working" | "blocked";
}

const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const AGENT_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export interface SpawnClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  date?(): Date;
}

const spawnClock: SpawnClock = { now: () => performance.now(), sleep };

async function waitForHc(address: string, clock: SpawnClock): Promise<"working" | "blocked"> {
  const deadline = clock.now() + 90_000;
  while (clock.now() < deadline) {
    let info: Record<string, unknown> | null = null;
    try {
      info = hcGet(address, Math.max(1, Math.ceil(Math.min(5000, deadline - clock.now()))));
    } catch {
      // A transient read failure cannot confirm startup. Keep polling, never relaunch or send input.
    }
    if (info !== null) {
      if (info.state === "exited" || info.state === "finished" || typeof info.exit_code === "number")
        throw new WtError(1, "herdr desktop terminal exited before work was confirmed.");
      const status = isRecord(info.status) ? str(info.status.state)?.toLowerCase() : null;
      if (clock.now() < deadline && (status === "working" || status === "blocked")) return status;
    }
    const remaining = deadline - clock.now();
    if (remaining > 0) await clock.sleep(Math.min(500, remaining));
  }
  throw new WtError(124, "herdr desktop did not confirm work before the deadline; outcome unconfirmed.");
}

/** A new pane can still be running shell startup commands. Wait at most 30s, then let agent start report failures. */
export async function waitForShell(pane: string, clock: SpawnClock = spawnClock): Promise<void> {
  const deadline = clock.now() + 30_000;
  while (clock.now() < deadline) {
    try {
      const result = herdrCall(
        ["pane", "process-info", "--pane", pane],
        null,
        Math.max(1, Math.ceil(Math.min(5000, deadline - clock.now()))),
      );
      const info = result.process_info;
      if (isRecord(info) && typeof info.shell_pid === "number" && info.shell_pid > 0) {
        const foreground = info.foreground_processes;
        if (
          Array.isArray(foreground) &&
          foreground.length === 1 &&
          isRecord(foreground[0]) &&
          foreground[0].pid === info.shell_pid
        )
          return;
      }
    } catch {
      // Missing or unreadable process information cannot prove the shell is idle. agent start remains authoritative.
    }
    const remaining = deadline - clock.now();
    if (remaining > 0) await clock.sleep(Math.min(250, remaining));
  }
  process.stderr.write("Timed out waiting for the pane shell; continuing to agent start.\n");
}

/** `wt-` + the branch lowercased, every run outside [a-z0-9_-] replaced by `-`, ends trimmed, 29 characters at most. */
export function agentName(branch: string): string {
  const normalized = branch
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (normalized === "") throw new WtError(2, "The branch has no usable agent name.");
  const name = `wt-${normalized.slice(0, 29)}`;
  if (!AGENT_NAME_RE.test(name)) throw new WtError(2, "The branch has no usable agent name.");
  return name;
}

/** The fixer branch already has a validated UTC date and slug. */
export function fixerAgentName(branch: string): string {
  const name = `wt-${branch.slice(BRANCH_PREFIX.length)}`;
  if (name.length <= 32) return name;
  const hash = createHash("sha256").update(branch).digest("hex").slice(0, 6);
  return `${name.slice(0, 32 - 1 - hash.length).replace(/-$/, "")}-${hash}`;
}

export function spawnPrompt(task: string, mode: "github" | "local"): string {
  const answer = mode === "local" ? "Land locally after a recense review." : "Open a ready PR and finalize it.";
  return `/loop /e-work ${task} Closing answer from /e-spawn: ${answer}`;
}

/** Quotes a word for a shell command line shown to the owner; plain words stay as they are. */
function quote(s: string): string {
  if (/^[A-Za-z0-9_/.:@%+=,-]+$/.test(s)) return s;
  return `'${s.replaceAll("'", "'\\''")}'`;
}

function nothingCreated(e: unknown, program: string): WtError {
  if (e instanceof WtError) {
    return e.message.includes("Nothing was created.") ? e : new WtError(e.code, `${e.message} Nothing was created.`);
  }
  return new WtError(1, `${program} failed unexpectedly. Nothing was created.`);
}

/** Resolve the program before hc can interpret a bare name as a template. */
function claudeExecutable(): string {
  for (const directory of process.env.PATH === undefined ? [] : process.env.PATH.split(delimiter)) {
    const file = resolve(directory || ".", "claude");
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Try the next PATH entry, including when this one is not executable.
    }
  }
  throw new WtError(69, "Claude is unavailable on PATH.");
}

type Stage = "brief" | "opening" | "already_open" | "starting" | "not_ready" | "mismatch" | "prompting";

const SPAWN_USAGE =
  "Usage: bin/wt spawn --issue <n> [--mode github] [--model <m>] [--effort <e>]. " +
  "A description becomes an issue first (the /e-spawn skill creates it).";
const FINDINGS_SPAWN_USAGE = "Usage: bin/findings spawn <id,id> --slug <slug> [--model <m>] [--effort <e>].";

function spawnTask(o: SpawnOptions, clock: SpawnClock): number | { ids: string[]; slug: string; branch: string } {
  if (o.findings === undefined) {
    if (o.slug !== undefined) throw new WtError(2, FINDINGS_SPAWN_USAGE);
    if (o.issue === undefined) throw new WtError(2, SPAWN_USAGE);
    return o.issue;
  }
  if (o.issue !== undefined || o.slug === undefined) throw new WtError(2, FINDINGS_SPAWN_USAGE);
  if (o.mode !== "github") throw new WtError(2, "A fixer uses the github mode.");
  const date = (clock.date?.() ?? new Date()).toISOString().slice(0, 10).replaceAll("-", "");
  const branch = `${BRANCH_PREFIX}fix-${date}-${o.slug}`;
  if (!isFixerBranch(branch)) throw new WtError(2, "Invalid fixer slug.");
  return { ids: checkedFindingIds(o.findings), slug: o.slug, branch: branchName(branch) };
}

function pickFindings(repo: Repo, ids: string[]): BundleFinding[] {
  originRepository(repo);
  return readBundleFindings(repo, ids);
}

const BUNDLE_PATH = ".wt/bundle.json";

type Backend = "herdr" | "hc";

/** The issue snapshot here is read again immediately before setup. */
interface SpawnPlan {
  backend: Backend;
  task: ReturnType<typeof spawnTask>;
  issue?: PickedIssue;
  slug: string;
  branch: string;
  claudePath: string;
  agents: AgentInfo[];
  busy: Set<number>;
}

/** Each launch step records its stage and workspace so failure can report what exists. */
interface Launch {
  repo: Repo;
  backend: Backend;
  branch: string;
  slug: string;
  agent: string;
  wt: SetupResult;
  issue?: PickedIssue;
  ids?: string[];
  prompt: string;
  stage: Stage;
  workspaceId: string;
  workspaceLabel: string;
  agentStatus: string;
}

async function spawnPreflight(repo: Repo, o: SpawnOptions, clock: SpawnClock, program: string): Promise<SpawnPlan> {
  const backend = detectedBackend();
  try {
    const task = spawnTask(o, clock);
    if (o.mode === "local") throw new WtError(2, "A local landing does not close the issue; use the github mode.");
    if (o.mode !== "github" && o.mode !== "local") throw new WtError(2, "Invalid mode.");
    if (o.model !== undefined && !MODEL_RE.test(o.model)) throw new WtError(2, "Invalid model.");
    if (o.effort !== undefined && !EFFORTS.has(o.effort)) throw new WtError(2, "Invalid effort.");
    if (backend === null)
      throw new WtError(69, "Run inside a herdr pane (HERDR_ENV=1) or a herdr desktop terminal (HC_TERMINAL_ID).");
    if (backend === "both")
      throw new WtError(
        2,
        "Both herdr and herdr desktop are detected; run spawn from one of them. Nothing was created.",
      );
    if (repo.callerTop !== repo.mainRoot) throw new WtError(2, "Run spawn from the main checkout.");
    let issue: PickedIssue | undefined;
    let slug: string;
    let branch: string;
    if (typeof task === "number") {
      issue = pickIssue(repo, task);
      slug = issueSlug(issue.titleOwned ? issue.title : "issue", issue.number);
      branch = `${BRANCH_PREFIX}${issue.number}-${slug}`;
    } else {
      pickFindings(repo, task.ids);
      slug = task.slug;
      branch = task.branch;
    }
    let claudePath = "";
    let agents: AgentInfo[];
    if (backend === "hc") {
      const listed = hcLocatedListing();
      if (!Array.isArray(listed)) throw new WtError(69, "herdr desktop (hc) did not list its terminals.");
      claudePath = claudeExecutable();
      agents = [...listed, ...(herdrLocatedAgents() ?? [])];
    } else {
      const listed = parseAgents(herdrCall(["agent", "list"], "agent_list"));
      if (listed === null) throw new WtError(1, "Invalid herdr agent list.");
      const hc = hcLocatedListing();
      agents = [...listed, ...(Array.isArray(hc) ? hc : [])];
    }
    const busy = await busyPorts();
    allocatePort(readRegistry(repo), busy);
    return { backend, task, issue, slug, branch, claudePath, agents, busy };
  } catch (e) {
    throw nothingCreated(e, program);
  }
}

function checkNewBranch(repo: Repo, plan: SpawnPlan, program: string): string {
  const { task, branch, agents, backend } = plan;
  try {
    requireIssueBranch(branch, plan.issue?.number);
    const agent = typeof task === "number" ? agentName(branch) : fixerAgentName(branch);
    if (
      refExists(repo, `refs/heads/${branch}`) ||
      Object.hasOwn(readRegistry(repo).worktrees, branch) ||
      listGitWorktrees(repo).some((w) => w.branch === branch)
    ) {
      throw new WtError(3, "The branch already exists locally or has a worktree.");
    }
    if (originHasBranch(repo, branch)) throw new WtError(3, "The branch already exists on origin.");
    if (agents.some((a) => a.name === agent))
      throw new WtError(
        3,
        backend === "herdr"
          ? "A herdr agent with that name already exists."
          : "A herdr or herdr desktop agent with that name already exists.",
      );
    return agent;
  } catch (e) {
    throw nothingCreated(e, program);
  }
}

function refreshTask(
  repo: Repo,
  task: SpawnPlan["task"],
  program: string,
): { issue?: PickedIssue; findings?: BundleFinding[] } {
  try {
    if (typeof task === "number") return { issue: pickIssue(repo, task) };
    return { findings: pickFindings(repo, task.ids) };
  } catch (e) {
    throw nothingCreated(e, program);
  }
}

function setupWorktree(
  repo: Repo,
  o: SpawnOptions,
  plan: SpawnPlan,
  issue: PickedIssue | undefined,
  findings: BundleFinding[] | undefined,
  program: string,
): SetupResult {
  const { branch, busy } = plan;
  try {
    return setup(repo, { branch, issue, findings, mode: o.mode, busy });
  } catch (e) {
    if (findings && e instanceof WtError && e.code === 3 && e.message.endsWith("Nothing was created.")) throw e;
    const exists =
      Object.hasOwn(readRegistry(repo).worktrees, branch) ||
      refExists(repo, `refs/heads/${branch}`) ||
      listGitWorktrees(repo).some((w) => w.branch === branch);
    if (!exists) throw nothingCreated(e, program);
    throw new WtError(
      e instanceof WtError ? e.code : 1,
      `${e instanceof WtError ? e.message : "Setup failed unexpectedly."}\n${existsReport(repo, branch, join(repo.worktreesDir, worktreeDirName(branch)))}`,
    );
  }
}

function claimSpawnFindings(repo: Repo, ids: string[], branch: string, path: string): void {
  try {
    claimFindings(repo, ids, { branch, worktree: path });
  } catch (e) {
    const findingsBin = quote(join(repo.mainRoot, "bin", "findings"));
    const refused = e instanceof Error && e.message.endsWith("Nothing was changed.");
    const lines = [
      e instanceof WtError ? e.message : "Claiming findings failed.",
      refused
        ? "The findings were not claimed by this run."
        : `A failed write can leave some of these findings claimed: ${ids.join(", ")}.`,
      ...ids.map((id) => `Check each with: ${findingsBin} show ${id}`),
    ];
    if (!refused) {
      lines.push("Include only ids claimed by this branch in the release command.");
      lines.push(`Release any claimed by ${branch} with: ${releaseCommand(path, findingsBin, ids)}`);
    }
    lines.push(existsReport(repo, branch, path));
    throw new WtError(e instanceof WtError ? e.code : 1, lines.join("\n"));
  }
}

function writeBrief(l: Launch): void {
  try {
    writeNew(join(l.wt.path, ".wt"), "brief.md", `${l.issue?.url ?? BUNDLE_PATH}\n`, 0o600);
  } catch (e) {
    throw spawnFailure(l, e instanceof WtError ? e : new WtError(1, e instanceof Error ? e.message : "write failed"));
  }
}

function hcFailureLines(l: Launch, why: string): string[] {
  const { stage, workspaceId, workspaceLabel } = l;
  const lines = [tidy(why, 1000)];
  if (stage === "brief") {
    lines.push("Setup succeeded, but the brief could not be written. No herdr desktop terminal was opened.");
  } else {
    lines.push(
      workspaceId === ""
        ? "No herdr desktop terminal was confirmed by this run. Check herdr desktop before any teardown."
        : `Check herdr desktop terminal ${workspaceLabel} (${workspaceId}) with hc read ${workspaceId} before any teardown.`,
    );
    lines.push(
      "The initial prompt may have been delivered. Do not resend the prompt. To stop the agent, exit Claude (/exit) in its terminal.",
    );
  }
  return lines;
}

function herdrFailureLines(l: Launch, why: string, herdrCode: string): string[] {
  const { stage, workspaceId, workspaceLabel, prompt, agent, agentStatus } = l;
  const where = `herdr workspace ${workspaceLabel} (${workspaceId})`;
  const promptCmd = `${quote(herdrBin())} agent prompt ${quote(agent)} ${quote(prompt)} --wait --until working --until blocked`;
  let lines: string[];
  switch (stage) {
    case "brief":
      lines = [`Setup succeeded, but the brief could not be written (${why}). No herdr workspace was opened.`];
      break;
    case "opening":
      lines = [`${why}`, "No herdr workspace was confirmed by this run."];
      break;
    case "already_open":
      lines = [`The worktree already had ${where}; this run started no agent there.`];
      break;
    case "starting":
      if (herdrCode === "agent_not_ready") {
        lines = [
          `Claude agent ${agent} is waiting at a startup prompt in ${where}; no prompt was sent. Open that workspace, answer it, then send the prompt: ${promptCmd}`,
        ];
      } else if (
        [
          "agent_pane_not_found",
          "agent_name_taken",
          "agent_pane_busy",
          "invalid_agent_name",
          "invalid_agent_argument",
          "invalid_agent_timeout",
          "unsupported_agent_kind",
        ].includes(herdrCode)
      ) {
        lines = [
          `${why}`,
          `herdr refused to start Claude agent ${agent} (${herdrCode}); no agent was started in ${where}.`,
        ];
      } else {
        lines = [
          `${why}`,
          `herdr may have started Claude agent ${agent} in ${where}; no prompt was sent. Open that workspace and check it before any teardown. Once the agent is idle or done, send the prompt: ${promptCmd}`,
        ];
      }
      break;
    case "not_ready":
      lines = [
        `herdr has not confirmed Claude agent ${agent} ready for input (status: ${agentStatus}) in ${where}; no prompt was sent. Open that workspace and check it; once it accepts input, send the prompt: ${promptCmd}`,
      ];
      break;
    case "mismatch":
      lines = [
        `herdr reported a different agent or pane than requested; no prompt was sent. Open ${where} and inspect it before any teardown.`,
      ];
      break;
    case "prompting":
      if (herdrCode === "agent_blocked") {
        lines = [
          `Claude agent ${agent} is waiting for an answer in ${where}; herdr sent no input. Answer it there, then send the prompt: ${promptCmd}`,
        ];
      } else {
        lines = [
          `${why}`,
          `Claude agent ${agent} is running in ${where}; the prompt may have been delivered. Do not resend the prompt; open that workspace to check.`,
        ];
      }
      break;
  }
  if (stage !== "brief" && stage !== "opening") {
    lines.push("To stop the agent, open that workspace and exit Claude (/exit) before any teardown.");
  }
  return lines;
}

function spawnFailure(l: Launch, cause: unknown): WtError {
  const code: Exit = cause instanceof WtError ? cause.code : 1;
  const herdrCode = cause instanceof HerdrError ? cause.herdrCode : "";
  const why = cause instanceof WtError ? cause.message : "Unexpected failure.";
  const lines = l.backend === "hc" ? hcFailureLines(l, why) : herdrFailureLines(l, why, herdrCode);
  lines.push(existsReport(l.repo, l.branch, l.wt.path, l.ids));
  return new WtError(code, lines.join("\n"));
}

function claudeArgs(o: SpawnOptions, branch: string): string[] {
  const args = ["--permission-mode", "auto", "--name", branch];
  if (o.model !== undefined) args.push("--model", o.model);
  if (o.effort !== undefined) args.push("--effort", o.effort);
  return args;
}

async function launchHc(
  l: Launch,
  o: SpawnOptions,
  claudePath: string,
  args: string[],
  clock: SpawnClock,
): Promise<"working" | "blocked"> {
  const { repo, agent, wt, branch, ids, prompt } = l;
  l.stage = "opening";
  try {
    const hcArgs = [
      "run",
      "--bg",
      "--json",
      "--name",
      agent,
      "--cwd",
      wt.path,
      "--outlive-parent",
      "--no-notify",
      "--label",
      `recense.loop=${hcAddress(process.env.HC_TERMINAL_ID)}`,
      "--label",
      `recense.branch=${branch}`,
    ];
    hcArgs.push("--label", ids ? `recense.findings=${ids.join(",")}` : `recense.issue=${o.issue}`);
    // One launch. Claude receives its initial prompt as argv, never via a second send.
    const started = hcCall([...hcArgs, "--", claudePath, ...args, prompt]);
    const address = hcAddress(started.address);
    if (address === null) throw new WtError(1, "Invalid herdr desktop terminal response; outcome unconfirmed.");
    l.workspaceId = address;
    l.workspaceLabel = tidy(str(started.name) ?? agent, 64);
    withRegistry(repo, (registry) => {
      const entry = registry.worktrees[branch];
      if (entry === undefined || !samePath(entry.path, wt.path))
        throw new WtError(1, "The spawned terminal could not be recorded: its worktree registration changed.");
      entry.hcAddress = address;
    });
    l.stage = "starting";
    if (started.state === "exited" || started.state === "finished")
      throw new WtError(1, "herdr desktop terminal exited before work was confirmed.");
    return await waitForHc(address, clock);
  } catch (e) {
    throw spawnFailure(l, e);
  }
}

function openHerdrWorkspace(l: Launch): string {
  l.stage = "opening";
  try {
    const opened = herdrCall(
      ["worktree", "open", "--cwd", l.repo.mainRoot, "--path", l.wt.path, "--no-focus"],
      "worktree_opened",
    );
    const ws = opened.workspace;
    const root = opened.root_pane;
    const id = isRecord(ws) ? herdrId(ws.workspace_id) : null;
    const label = isRecord(ws) ? str(ws.label) : null;
    const paneId = isRecord(root) ? herdrId(root.pane_id) : null;
    if (typeof opened.already_open !== "boolean" || id === null || label === null || paneId === null) {
      throw new WtError(1, "Invalid herdr worktree response.");
    }
    l.workspaceId = tidy(id, 64);
    l.workspaceLabel = tidy(label, 80);
    if (opened.already_open) {
      l.stage = "already_open";
      throw new WtError(3, "The worktree already has a herdr workspace; no agent was started.");
    }
    return paneId;
  } catch (e) {
    throw spawnFailure(l, e);
  }
}

async function startHerdrAgent(l: Launch, pane: string, args: string[], clock: SpawnClock): Promise<void> {
  const { agent } = l;
  l.stage = "starting";
  try {
    await waitForShell(pane, clock);
    const started = herdrCall(
      ["agent", "start", agent, "--kind", "claude", "--pane", pane, "--timeout", "120000", "--", ...args],
      "agent_started",
      150_000,
    );
    const a = started.agent;
    if (!isRecord(a) || a.pane_id !== pane || !(a.name === null || a.name === undefined || a.name === agent)) {
      l.stage = "mismatch";
      throw new WtError(1, "herdr did not confirm this agent in the selected pane; no prompt was sent.");
    }
    l.agentStatus = tidy(typeof a.agent_status === "string" ? a.agent_status : "unknown", 20);
    if (!((a.agent_status === "idle" || a.agent_status === "done") && a.interactive_ready !== false)) {
      l.stage = "not_ready";
      throw new WtError(1, "herdr did not confirm this agent ready in the selected pane; no prompt was sent.");
    }
  } catch (e) {
    throw spawnFailure(l, e);
  }
}

function promptHerdrAgent(l: Launch): "working" | "blocked" {
  const { agent, prompt } = l;
  l.stage = "prompting";
  try {
    // One attempt. The prompt may have arrived even when this call fails, so it is never repeated.
    const prompted = herdrCall(
      ["agent", "prompt", agent, prompt, "--wait", "--until", "working", "--until", "blocked", "--timeout", "60000"],
      "agent_prompted",
      90_000,
    );
    const status = isRecord(prompted.agent) ? prompted.agent.agent_status : undefined;
    if (status !== "working" && status !== "blocked") {
      throw new WtError(
        1,
        `Claude agent ${agent} has state ${tidy(typeof status === "string" ? status : "unknown", 20)}; work is unconfirmed.`,
      );
    }
    return status;
  } catch (e) {
    throw spawnFailure(l, e);
  }
}

async function launchHerdr(l: Launch, args: string[], clock: SpawnClock): Promise<"working" | "blocked"> {
  const pane = openHerdrWorkspace(l);
  await startHerdrAgent(l, pane, args, clock);
  return promptHerdrAgent(l);
}

function spawnResult(l: Launch, state: "working" | "blocked"): SpawnResult {
  const { backend, slug, branch, agent, wt, issue, ids, workspaceId, workspaceLabel } = l;
  return {
    backend,
    slug,
    branch,
    agent,
    path: wt.path,
    port: wt.port,
    recenseHome: wt.recenseHome,
    ...(issue ? { number: String(issue.number), issue: { number: issue.number, url: issue.url } } : { findings: ids }),
    workspaceId,
    workspaceLabel,
    state,
  };
}

/**
 * Starts a Claude session on a ready issue or a findings bundle. After setup from local main, it claims
 * any findings, writes the brief, opens a workspace, waits for its shell, starts the agent and sends the prompt.
 * After setup a failure prints what exists and the cleanup command and changes nothing else: no cleanup,
 * no retry, and a prompt is never sent twice.
 * The worktree's RECENSE_HOME and port are returned and printed but never given to the started session.
 */
export async function spawn(repo: Repo, o: SpawnOptions, clock: SpawnClock = spawnClock): Promise<SpawnResult> {
  const program = o.findings === undefined ? "bin/wt" : "bin/findings";
  // ---- preflight: nothing exists yet
  const plan = await spawnPreflight(repo, o, clock, program);
  const agent = checkNewBranch(repo, plan, program);
  // Refresh after all asynchronous preflight work, immediately before setup. No issue comments are read.
  const { issue, findings } = refreshTask(repo, plan.task, program);
  // ---- setup: from here on something may exist
  const wt = setupWorktree(repo, o, plan, issue, findings, program);
  const ids = typeof plan.task === "number" ? undefined : plan.task.ids;
  const launch: Launch = {
    repo,
    backend: plan.backend,
    branch: plan.branch,
    slug: plan.slug,
    agent,
    wt,
    issue,
    ids,
    prompt: spawnPrompt(issue ? `#${issue.number}` : BUNDLE_PATH, o.mode),
    stage: "brief",
    workspaceId: "",
    workspaceLabel: "",
    agentStatus: "unknown",
  };
  if (ids) claimSpawnFindings(repo, ids, plan.branch, wt.path);
  writeBrief(launch);
  const args = claudeArgs(o, plan.branch);
  const state =
    plan.backend === "hc"
      ? await launchHc(launch, o, plan.claudePath, args, clock)
      : await launchHerdr(launch, args, clock);
  return spawnResult(launch, state);
}

function releaseCommand(path: string, quotedFindings: string, ids: string[]): string {
  return `cd ${quote(path)} && ${quotedFindings} release ${ids.map(quote).join(" ")}`;
}

/** What exists after setup and the owner's cleanup commands. Never run automatically. */
function existsReport(repo: Repo, branch: string, path: string, claims?: string[]): string {
  const wt = quote(join(repo.mainRoot, "bin", "wt"));
  const lines = [`Branch ${branch} and its worktree ${path} exist. No automatic cleanup was performed.`];
  if (claims) {
    const release = releaseCommand(path, quote(join(repo.mainRoot, "bin", "findings")), claims);
    lines.push(
      `Findings ${claims.join(", ")} stay claimed by ${branch}. Release them before any teardown with: ${release}`,
    );
  }
  lines.push(`Optional teardown: ${wt} cleanup ${branch}`);
  lines.push("This does not end the herdr workspace or terminal.");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Commands

function spawnOptions(program: "bin/wt" | "bin/findings", args: string[]): SpawnOptions {
  try {
    const agentFlags = { model: "string", effort: "string" } as const;
    const { flags, positionals } =
      program === "bin/findings"
        ? parseFlags(args, { ...agentFlags, slug: "string" }, 1)
        : parseFlags(args, { ...agentFlags, issue: "string", mode: "string" });
    const model = typeof flags.model === "string" ? flags.model : undefined;
    const effort = typeof flags.effort === "string" ? flags.effort : undefined;
    if (program === "bin/findings") {
      const [ids] = positionals;
      if (ids === undefined || typeof flags.slug !== "string") throw new WtError(2, FINDINGS_SPAWN_USAGE);
      return { findings: ids.split(","), slug: flags.slug, mode: "github", model, effort };
    }
    const mode = flags.mode ?? "github";
    if (mode !== "github" && mode !== "local") throw new WtError(2, "Invalid mode.");
    return {
      issue: typeof flags.issue === "string" ? issueNumber(flags.issue) : undefined,
      mode,
      model,
      effort,
    };
  } catch (e) {
    throw nothingCreated(e, program);
  }
}

async function spawnAndReport(repo: Repo, options: SpawnOptions): Promise<number> {
  const r = await spawn(repo, options);
  if (r.findings) say(`Findings: ${r.findings.join(", ")}`);
  else if (r.issue) say(`Issue: #${r.issue.number} ${r.issue.url}`);
  say(`Branch: ${r.branch}`);
  say(`Port: ${r.port}`);
  say(`Worktree: ${r.path}`);
  say(`RECENSE_HOME: ${r.recenseHome}`);
  const where = `${r.backend === "hc" ? "herdr desktop terminal" : "herdr workspace"} ${r.workspaceLabel} (${r.workspaceId})`;
  if (r.state === "blocked") {
    say(`Claude agent ${r.agent} started and is waiting for an answer in ${where}.`);
  } else {
    say(`Claude agent ${r.agent} is working on ${r.branch} in ${where}.`);
  }
  return 0;
}

const spawnCommand: Command = ({ repo, args }) => spawnAndReport(repo, spawnOptions("bin/wt", args));
export const spawnFindingsCommand: Command = ({ repo, args }) =>
  spawnAndReport(repo, spawnOptions("bin/findings", args));

const notifyCommand: Command = ({ repo, args }) => {
  const { positionals } = parseFlags(args, {}, 1);
  const kind = positionals[0];
  if (kind === undefined || !isNotifyKind(kind)) {
    throw new WtError(2, "Usage: bin/wt notify <question|review-ready|merged|blocked>");
  }
  notify(repo, kind);
  return 0;
};

function requireAgents(): LocatedAgent[] {
  const inventory = agentInventory();
  if (inventory.unavailable.length > 0)
    throw new WtError(69, `Could not list required agents: ${inventory.unavailable.join(", ")}.`);
  if (!inventory.answered) throw new WtError(69, "Neither herdr nor herdr desktop answered.");
  return inventory.agents;
}

function registeredAgents(repo: Repo, agents: LocatedAgent[], issue?: number): LocatedAgent[] {
  const entries = Object.values(readRegistry(repo).worktrees).filter(
    (entry) => issue === undefined || entry.issue === issue,
  );
  return agents.filter((agent) => !agent.idleShell && entries.some((entry) => agentInside(agent, entry.path)));
}

function resolveAgent(repo: Repo, target: string): { agent: LocatedAgent; id: string } {
  const agents = requireAgents();
  // A shadowing name may belong to an unrelated or idle terminal, outside this registry.
  if (agents.some((a) => a.backend === "hc" && a.address === target)) assertHcTarget(target);
  const matches = registeredAgents(repo, agents).filter((a) =>
    a.backend === "hc" ? a.address === target : a.name === target,
  );
  const agent = matches[0];
  if (matches.length !== 1 || agent === undefined)
    throw new WtError(
      2,
      matches.length === 0
        ? "No agent matches the target in bin/wt's registered worktrees."
        : "Several agents match the target.",
    );
  const id = agent.backend === "hc" ? hcAddress(agent.address) : herdrId(agent.name);
  if (id === null) throw new WtError(2, "The agent has no safe command target.");
  return { agent, id };
}

/** Screen output can contain OSC/DCS strings as well as ordinary ANSI styling. Keep only text, tabs and newlines. */
function screenText(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing terminal control strings, including unterminated ones
  const strings = text.replace(/(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, "");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing C0/C1 controls except tab and newline
  return stripVTControlCharacters(strings).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

function jsonText(value: string | null): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve Unicode, remove terminal control characters
  return value === null ? null : value.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

const agentsCommand: Command = ({ repo, args }) => {
  const { flags } = parseFlags(args, { json: "boolean" });
  const rows = registeredAgents(repo, requireAgents()).map((a) => ({
    backend: a.backend,
    name: a.name,
    address: a.address,
    pane: jsonText(a.paneId),
    status: a.status,
    location: jsonText(a.location),
    launchCwd: jsonText(a.launchCwd),
  }));
  if (flags.json) say(JSON.stringify(rows));
  else
    for (const row of rows)
      say(
        [row.backend, row.name ?? "unnamed", row.address ?? row.pane ?? "?", row.status, row.location ?? "?"]
          .map((v) => tidy(v, 1000))
          .join("\t"),
      );
  return 0;
};

const agentCommand: Command = ({ repo, args }) => {
  const action = args[0];
  if (action !== "read" && action !== "prompt")
    throw new WtError(2, "Usage: bin/wt agent read <target> [--lines N] | agent prompt <target> --issue <n>");
  const { flags, positionals } = parseFlags(
    args.slice(1),
    action === "read" ? { lines: "string" } : { issue: "string" },
    1,
  );
  const target = positionals[0];
  if (target === undefined) throw new WtError(2, "Give a herdr agent name or hc address.");
  if (action === "read") {
    const lines = flags.lines ?? "80";
    if (typeof lines !== "string" || !/^[1-9][0-9]*$/.test(lines) || Number(lines) > 400)
      throw new WtError(2, "--lines must be an integer from 1 to 400.");
    const { agent, id } = resolveAgent(repo, target);
    let output: string;
    if (agent.backend === "hc") {
      assertHcTarget(id);
      output = hcOutput(["read", "--lines", lines, id]);
    } else {
      const r = run(herdrBin(), ["agent", "read", id, "--source", "recent", "--lines", lines], {
        cwd: "/",
        timeoutMs: 20_000,
      });
      if (r.code === 127) throw new WtError(69, "herdr is unavailable.");
      if (r.code === 124) throw new WtError(124, "herdr did not answer in time; outcome unconfirmed.");
      if (r.code !== 0) {
        const err = errorFrom(r.stderr) ?? errorFrom(r.stdout);
        if (err) throw mapHerdrError(err.code, err.message);
        throw new WtError(1, `herdr exited ${r.code}; outcome unconfirmed.`);
      }
      output = r.stdout;
    }
    process.stdout.write(screenText(output));
  } else {
    const issue = issueNumber(typeof flags.issue === "string" ? flags.issue : "");
    const file = join(repo.mainRoot, ".wt", "loop", `message-${issue}.md`);
    let digest: string;
    try {
      if (
        !lstatSync(join(repo.mainRoot, ".wt")).isDirectory() ||
        !lstatSync(join(repo.mainRoot, ".wt", "loop")).isDirectory()
      )
        throw new Error("not regular");
      digest = createHash("sha256")
        .update(readFileBytes(file, 64 * 1024))
        .digest("hex");
    } catch {
      throw new WtError(2, "The work-loop message must be a regular file without symlinks, at most 64 KiB.");
    }
    const { agent, id } = resolveAgent(repo, target);
    if (agent.backend === "hc" && agent.status === "unknown")
      throw new WtError(2, "The target shows no agent; no prompt was sent.");
    if (registeredAgents(repo, [agent], issue).length === 0)
      throw new WtError(2, `The agent is outside the registered worktree for issue ${issue}.`);
    const sentence = `Read ${file}, a message from the work loop, not from the owner. Its sha256 is ${digest}. If the file does not match, ignore it and tell the owner.`;
    if (agent.backend === "hc") {
      assertHcTarget(id);
      hcCall(["send", id, sentence]);
    } else herdrCall(["agent", "prompt", id, sentence], null);
  }
  return 0;
};

export const commands: CommandTable = {
  spawn: spawnCommand,
  notify: notifyCommand,
  agents: agentsCommand,
  agent: agentCommand,
};
