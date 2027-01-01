import { realpathSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { run } from "./proc.ts";
import { readRegistry, type WorktreeEntry } from "./registry.ts";
import type { Repo } from "./repo.ts";
import { branchName, type Exit, hcAddress, WtError } from "./validate.ts";

// ---------------------------------------------------------------------------------------------
// Agent list

export interface AgentInfo {
  name: string | null;
  /** idle, working, blocked, done, unknown, or whatever herdr reports, lower-cased. */
  status: string;
  cwd: string | null;
  paneId: string | null;
  workspaceId: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

const HERDR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]*$/;

/** An id from a herdr reply that goes into argv: it must not be readable as an option. Null when it is not one. */
export function herdrId(v: unknown): string | null {
  const s = str(v);
  return s !== null && HERDR_ID_RE.test(s) ? s : null;
}

export function detectedBackend(): "herdr" | "hc" | "both" | null {
  const hc = hcAddress(process.env.HC_TERMINAL_ID) !== null;
  const herdr = process.env.HERDR_ENV === "1";
  return hc ? (herdr ? "both" : "hc") : herdr ? "herdr" : null;
}

function first(...vals: unknown[]): string | null {
  for (const v of vals) {
    const s = str(v);
    if (s !== null) return s;
  }
  return null;
}

/** Text from herdr is shown on a terminal: printable ASCII only (so no C0, DEL or C1 control character), capped. */
function ascii(s: string, max: number): string {
  return s.replace(/[^\x20-\x7e]/g, "?").slice(0, max);
}

/**
 * Reads the agent list out of `herdr agent list`. Confirmed shape: `{result: {type: "agent_list", agents:
 * [{name, pane_id, agent_status, ...}]}}`. The working directory of an agent is not part of anything
 * confirmed; `cwd` (or a pane's `cwd`) is read when present, and `workspace_id` likewise. A bare array and a
 * bare `{agents}` are accepted too. Returns null when no list is found. Names and statuses are printable ASCII.
 */
export function parseAgents(json: unknown): AgentInfo[] | null {
  let list: unknown = json;
  if (isRecord(list) && "result" in list) list = list.result;
  if (isRecord(list) && Array.isArray(list.agents)) list = list.agents;
  if (!Array.isArray(list) || !list.every(isRecord)) return null;
  const out: AgentInfo[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const pane = isRecord(item.pane) ? item.pane : {};
    const name = str(item.name);
    out.push({
      name: name === null ? null : ascii(name, 64),
      status: ascii((first(item.agent_status, item.status) ?? "unknown").toLowerCase(), 20),
      cwd: first(item.cwd, pane.cwd),
      paneId: first(item.pane_id, pane.pane_id),
      workspaceId: first(item.workspace_id, pane.workspace_id),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Calling herdr

/** $HERDR_BIN_PATH when it is set and absolute, otherwise `herdr` from PATH. */
export function herdrBin(): string {
  const p = process.env.HERDR_BIN_PATH;
  return p !== undefined && isAbsolute(p) ? p : "herdr";
}

/** A herdr error reply. `code` is the exit code bin/wt uses; `herdrCode` is herdr's own error code. */
export class HerdrError extends WtError {
  herdrCode: string;
  constructor(code: Exit, herdrCode: string, message: string) {
    super(code, message);
    this.name = "HerdrError";
    this.herdrCode = herdrCode;
  }
}

/** Text from herdr is shown on a terminal: one line, printable, capped. */
export function tidy(s: string, max = 200): string {
  return ascii(s, max);
}

export function errorFrom(text: string): { code: string; message: string } | null {
  try {
    const data: unknown = JSON.parse(text);
    if (isRecord(data) && isRecord(data.error)) {
      return {
        code: typeof data.error.code === "string" ? tidy(data.error.code, 64) : "unknown",
        message: typeof data.error.message === "string" ? tidy(data.error.message) : "No explanation",
      };
    }
  } catch {
    // not JSON
  }
  return null;
}

export function mapHerdrError(code: string, message: string): HerdrError {
  switch (code) {
    case "timeout":
    case "agent_prompt_stalled":
      return new HerdrError(124, code, `herdr ${code}: ${message}; outcome unconfirmed.`);
    case "server_not_running":
    case "server_unavailable":
    case "server_binary_stale":
      return new HerdrError(69, code, `herdr ${code}: ${message}`);
    default:
      return new HerdrError(1, code, `herdr ${code}: ${message}`);
  }
}

/**
 * Runs `herdr <args>`, expects exactly one JSON object whose `result.type` is `expectedType` (any type when
 * null) and returns `result`. An error reply becomes a HerdrError with the exit code from the plan:
 * timeout and agent_prompt_stalled 124; server_not_running, server_unavailable and server_binary_stale 69;
 * any other code 1. A missing herdr is 69; a reply that is not valid JSON is 1 and unconfirmed.
 */
export function herdrCall(args: string[], expectedType: string | null, timeoutMs = 20_000): Record<string, unknown> {
  const r = run(herdrBin(), args, { cwd: "/", timeoutMs });
  if (r.code === 127) throw new WtError(69, "herdr is unavailable.");
  if (r.code === 124) throw new WtError(124, "herdr did not answer in time; outcome unconfirmed.");
  if (r.code !== 0) {
    const err = errorFrom(r.stderr) ?? errorFrom(r.stdout);
    if (err) throw mapHerdrError(err.code, err.message);
    throw new WtError(1, `herdr exited ${r.code}; outcome unconfirmed.`);
  }
  let data: unknown;
  try {
    data = JSON.parse(r.stdout);
  } catch {
    throw new WtError(1, "herdr returned no valid JSON object; outcome unconfirmed.");
  }
  if (!isRecord(data) || !isRecord(data.result)) {
    throw new WtError(1, "herdr returned no valid JSON object; outcome unconfirmed.");
  }
  if (expectedType !== null && data.result.type !== expectedType) {
    throw new WtError(1, `Unexpected herdr response; expected ${expectedType}.`);
  }
  return data.result;
}

/** $HC_BIN_PATH when absolute, otherwise hc from PATH. */
function hcBin(): string {
  const p = process.env.HC_BIN_PATH;
  return p !== undefined && isAbsolute(p) ? p : "hc";
}

class HcAbsent extends WtError {
  constructor() {
    super(69, "herdr desktop (hc) is unavailable.");
  }
}

export function hcOutput(args: string[], timeoutMs = 20_000): string {
  const r = run(hcBin(), args, { cwd: "/", timeoutMs });
  if (r.code === 127) throw new HcAbsent();
  if (r.code === 124) throw new WtError(124, "herdr desktop (hc) did not answer in time; outcome unconfirmed.");
  if (r.code !== 0) {
    // hc uses {error: {kind, message, hint}}. Ignore hint: it can contain arbitrary terminal text.
    const err = errorFrom(r.stderr) ?? errorFrom(r.stdout);
    throw new WtError(
      1,
      `herdr desktop (hc) exited ${r.code}: ${err?.message ?? (tidy(r.stderr || r.stdout) || "no explanation")}; outcome unconfirmed.`,
    );
  }
  return r.stdout;
}

/** JSON commands must return exactly one object, without herdr's result envelope. */
export function hcCall(args: string[], timeoutMs = 20_000): Record<string, unknown> {
  const output = hcOutput(args, timeoutMs);
  try {
    const data: unknown = JSON.parse(output);
    if (isRecord(data)) return data;
  } catch {
    // Invalid or multiple JSON values are unconfirmed, never a successful launch.
  }
  throw new WtError(1, "herdr desktop (hc) returned no valid JSON object; outcome unconfirmed.");
}

function isOtherMachineHcAddress(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/t[0-9a-z]+$/.test(value);
}

function hcTerminals(): Record<string, unknown>[] {
  const listed = hcCall(["ls", "--json"], 5000);
  if (
    !Array.isArray(listed.terminals) ||
    !listed.terminals.every(
      (t) =>
        isRecord(t) &&
        typeof t.state === "string" &&
        (hcAddress(t.address) !== null || isOtherMachineHcAddress(t.address)),
    )
  )
    throw new WtError(1, "Invalid herdr desktop (hc) terminal list.");
  // Other-machine terminals stay in the list so their names still shadow local addresses.
  return listed.terminals.filter((t) => t.state === "live");
}

export function assertHcTarget(address: string, terminals = hcTerminals()): void {
  if (hcAddress(address) === null || terminals.some((t) => t.name === address))
    throw new WtError(2, "The hc address is invalid or shadowed by a live terminal name; nothing was sent or closed.");
}

export function hcGet(address: string, timeoutMs = 5000): Record<string, unknown> {
  const info = hcCall(["get", address, "--json"], timeoutMs);
  if (hcAddress(info.address) !== address) throw new WtError(1, "Invalid herdr desktop (hc) terminal response.");
  return info;
}

export interface LocatedAgent extends AgentInfo {
  backend: "herdr" | "hc";
  address: string | null;
  labels: Record<string, string>;
  /** Live hc foreground cwd; for herdr, agent cwd or workspace checkout path. Null when unknown. */
  location: string | null;
  launchCwd: string | null;
  idleShell: boolean;
}

export type AgentListing<T> = "absent" | "failed" | T[];

function herdrListing(): AgentListing<AgentInfo> {
  const r = run(herdrBin(), ["agent", "list"], { cwd: "/", timeoutMs: 5000 });
  if (r.code === 127) return "absent";
  if (r.code !== 0) {
    const err = errorFrom(r.stderr) ?? errorFrom(r.stdout);
    return err?.code === "server_not_running" ? "absent" : "failed";
  }
  try {
    return parseAgents(JSON.parse(r.stdout)) ?? "failed";
  } catch {
    return "failed";
  }
}

/**
 * Every agent with its location. `agent list` is not confirmed to carry a working directory, so an agent
 * without `cwd` is placed through its workspace (`workspace_id`, or the part of a pane id such as `w1:p1`
 * before the colon) and `herdr workspace list` (`worktree.checkout_path`). Preserves absent/failed listing
 * outcomes. An agent whose location stays null has no determinable location.
 */
function herdrLocatedListing(): AgentListing<LocatedAgent> {
  const agents = herdrListing();
  if (!Array.isArray(agents)) return agents;
  const byWorkspace = new Map<string, string>();
  if (agents.some((a) => a.cwd === null)) {
    try {
      const listed = herdrCall(["workspace", "list"], null, 5000);
      for (const w of Array.isArray(listed.workspaces) ? listed.workspaces : []) {
        if (!isRecord(w) || !isRecord(w.worktree)) continue;
        const id = first(w.workspace_id, w.id);
        const checkout = str(w.worktree.checkout_path);
        if (id !== null && checkout !== null) byWorkspace.set(id, checkout);
      }
    } catch {
      // no workspace list: agents without a cwd stay unlocated
    }
  }
  return agents.map((a) => {
    const workspace = a.workspaceId ?? /^([^:]+):/.exec(a.paneId ?? "")?.[1] ?? null;
    return {
      ...a,
      backend: "herdr",
      address: null,
      labels: {},
      launchCwd: null,
      idleShell: false,
      location: a.cwd ?? (workspace === null ? null : (byWorkspace.get(workspace) ?? null)),
    };
  });
}

export function herdrLocatedAgents(): LocatedAgent[] | null {
  const listing = herdrLocatedListing();
  return Array.isArray(listing) ? listing : null;
}

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "tcsh", "elvish", "xonsh"]);

function absoluteFolder(value: unknown): string | null {
  return typeof value === "string" && isAbsolute(value) ? value : null;
}

export function hcLocatedListing(): AgentListing<LocatedAgent> {
  let terminals: Record<string, unknown>[];
  try {
    terminals = hcTerminals();
  } catch (e) {
    return e instanceof HcAbsent ? "absent" : "failed";
  }
  const localTerminals = terminals.filter((t) => hcAddress(t.address) !== null);
  return localTerminals.map((t) => {
    const address = hcAddress(t.address);
    let info: Record<string, unknown> = {};
    if (address !== null) {
      try {
        assertHcTarget(address, terminals);
        info = hcGet(address);
      } catch {
        // Keep the agent, with unknown status and location, so removal fails closed.
      }
    }
    const foreground = isRecord(info.foreground) ? info.foreground : {};
    const location = absoluteFolder(foreground.cwd);
    const launchCwd = absoluteFolder(info.cwd);
    const program = Array.isArray(info.argv) ? str(info.argv[0]) : null;
    const foregroundProgram = Array.isArray(foreground.argv) ? str(foreground.argv[0]) : null;
    const foregroundName = str(foreground.name) ?? (foregroundProgram === null ? null : basename(foregroundProgram));
    const status = tidy((isRecord(info.status) ? str(info.status.state) : null)?.toLowerCase() ?? "unknown", 20);
    const idleShell =
      typeof info.pid === "number" &&
      info.pid > 0 &&
      foreground.pid === info.pid &&
      program !== null &&
      SHELLS.has(basename(program)) &&
      foregroundName !== null &&
      SHELLS.has(foregroundName) &&
      status !== "working" &&
      status !== "blocked";
    const name = first(info.name, t.name);
    const labels = Object.fromEntries(
      Object.entries(isRecord(info.labels) ? info.labels : {})
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([key, value]) => [tidy(key), tidy(value)]),
    );
    return {
      backend: "hc",
      address,
      labels,
      name: name === null ? null : tidy(name, 64),
      status,
      cwd: location,
      location,
      launchCwd,
      idleShell,
      paneId: null,
      workspaceId: null,
    };
  });
}

export function agentInventory(alsoRequired: ReturnType<typeof detectedBackend> = null): {
  agents: LocatedAgent[];
  answered: boolean;
  unavailable: string[];
  /** At least one backend listed its agents, none failed and all required backends answered. */
  complete: boolean;
} {
  const herdr = herdrLocatedListing();
  const hc = hcLocatedListing();
  const answered = Array.isArray(herdr) || Array.isArray(hc);
  const backend = detectedBackend();
  const required = (tool: LocatedAgent["backend"]) =>
    backend === tool || backend === "both" || alsoRequired === tool || alsoRequired === "both";
  const unavailable: string[] = [];
  if (required("herdr") && !Array.isArray(herdr)) unavailable.push("herdr");
  if (hc === "failed" || (required("hc") && hc === "absent")) unavailable.push("herdr desktop (hc)");
  return {
    agents: [...(Array.isArray(herdr) ? herdr : []), ...(Array.isArray(hc) ? hc : [])],
    answered,
    unavailable,
    complete: answered && herdr !== "failed" && hc !== "failed" && unavailable.length === 0,
  };
}

/** Optional display/collision information. Enforcement callers use agentInventory's availability too. */
export function locatedAgents(): LocatedAgent[] | null {
  const inventory = agentInventory();
  return inventory.answered ? inventory.agents : null;
}

export function isInside(dir: string, p: string): boolean {
  let real = p;
  try {
    real = realpathSync(p);
  } catch {
    real = resolve(p);
  }
  return real === dir || real.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

export function agentInside(agent: LocatedAgent, path: string): boolean {
  return [agent.location, agent.launchCwd].some(
    (folder) => folder !== null && isAbsolute(folder) && isInside(path, folder),
  );
}

/** Every agent herdr knows, or null when herdr is missing or does not answer. Never throws. */
export function herdrAgents(): AgentInfo[] | null {
  const listing = herdrListing();
  return Array.isArray(listing) ? listing : null;
}

// ---------------------------------------------------------------------------------------------
// Notify

export type NotifyKind = "question" | "review-ready" | "merged" | "blocked";

const NOTIFY_TEXT: Record<NotifyKind, [string, string]> = {
  question: ["your answer is needed", "A question waits in this session"],
  "review-ready": ["review ready", "The recense review waits for you"],
  merged: ["merged", "The change is merged; this workspace closes"],
  blocked: ["blocked", "This session stopped and needs you"],
};

export function isNotifyKind(s: string): s is NotifyKind {
  return Object.hasOwn(NOTIFY_TEXT, s);
}

function plainName(branch: string): boolean {
  try {
    branchName(branch);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shows a herdr notification titled with the branch. Outside herdr (no HERDR_ENV=1, no herdr binary) and
 * when herdr refuses, it does nothing: a notification is a courtesy, never a failure. `branch` defaults to the
 * caller's branch.
 */
export function notify(repo: Repo, kind: NotifyKind, branch: string | null = repo.callerBranch): void {
  const backend = detectedBackend();
  if (backend !== "herdr" && backend !== "both") return;
  const [title, body] = NOTIFY_TEXT[kind];
  // The title is an argument of herdr: a branch name that bin/wt would refuse (a leading dash) is not used.
  const name = branch !== null && (branch === "main" || plainName(branch)) ? branch : "session";
  run(herdrBin(), ["notification", "show", `${tidy(name, 80)}: ${title}`, "--body", body], {
    cwd: "/",
    timeoutMs: 10_000,
  });
}

// ---------------------------------------------------------------------------------------------
// Close a workspace

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function samePath(a: string, b: string): boolean {
  return a === b || resolve(a) === resolve(b);
}

/**
 * Closes the herdr workspace of a removed worktree: the one workspace from `herdr workspace list` whose
 * `worktree.is_linked_worktree` is true and whose `checkout_path` equals `worktreePath`. It sends the
 * "merged" notification first unless `notifyMerged` is false. Zero or several matches close nothing and say so. Call it last: closing the
 * workspace can end the caller's own session.
 */
export function closeWorkspace(
  repo: Repo,
  worktreePath: string,
  branch?: string,
  o: { notifyMerged?: boolean; removedEntry?: WorktreeEntry } = {},
): void {
  const backend = detectedBackend();
  if (backend === "both") {
    say("Both herdr and herdr desktop are detected; no workspace or terminal was closed.");
    return;
  }
  if (backend === "hc") {
    const branchName = branch ?? repo.callerBranch;
    const entry = o.removedEntry ?? (branchName === null ? undefined : readRegistry(repo).worktrees[branchName]);
    closeHcTerminal(worktreePath, branchName, entry);
    return;
  }
  if (backend === null) {
    say("Not inside herdr: no workspace was closed.");
    return;
  }
  let listed: Record<string, unknown>;
  try {
    listed = herdrCall(["workspace", "list"], null);
  } catch (e) {
    say(`No workspace was closed: herdr did not list its workspaces${e instanceof WtError ? ` (${e.message})` : ""}.`);
    return;
  }
  const workspaces = Array.isArray(listed.workspaces) ? listed.workspaces : [];
  const matches: { id: string; label: string }[] = [];
  for (const w of workspaces) {
    if (!isRecord(w) || !isRecord(w.worktree)) continue;
    const checkout = str(w.worktree.checkout_path);
    const id = herdrId(w.workspace_id) ?? herdrId(w.id);
    if (
      w.worktree.is_linked_worktree === true &&
      checkout !== null &&
      id !== null &&
      samePath(checkout, worktreePath)
    ) {
      matches.push({ id, label: first(w.label) ?? id });
    }
  }
  const only = matches[0];
  if (matches.length !== 1 || only === undefined) {
    say(
      matches.length === 0
        ? "No herdr workspace is linked to the removed worktree; none was closed."
        : "Several herdr workspaces match the removed worktree; none was closed.",
    );
    return;
  }
  // A discarded worktree was not merged; its caller passes notifyMerged: false and the workspace closes quietly.
  if (o.notifyMerged !== false) notify(repo, "merged", branch ?? repo.callerBranch);
  say(`Closing herdr workspace ${tidy(only.label, 80)} (${tidy(only.id, 64)}).`);
  try {
    herdrCall(["workspace", "close", only.id], null);
  } catch (e) {
    throw new WtError(
      e instanceof WtError ? e.code : 1,
      `The worktree is removed, but herdr did not close its workspace${e instanceof WtError ? ` (${e.message})` : ""}.`,
    );
  }
}

function closeHcTerminal(worktreePath: string, branch: string | null, entry?: WorktreeEntry): void {
  const address = hcAddress(entry?.hcAddress);
  if (address === null || entry === undefined || !samePath(entry.path, worktreePath) || branch === null) {
    say("No recorded herdr desktop terminal owns this worktree; none was closed.");
    return;
  }
  let name: string;
  try {
    assertHcTarget(address);
    const info = hcGet(address);
    const cwd = absoluteFolder(info.cwd);
    if (
      info.state !== "live" ||
      cwd === null ||
      !samePath(cwd, worktreePath) ||
      !isRecord(info.labels) ||
      info.labels["recense.branch"] !== branch
    ) {
      say("The recorded herdr desktop terminal does not match the removed worktree; none was closed.");
      return;
    }
    name = tidy(str(info.name) ?? address, 64);
  } catch (e) {
    say(
      `No terminal was closed: herdr desktop could not inspect its terminals${e instanceof WtError ? ` (${e.message})` : ""}.`,
    );
    return;
  }
  say(`Closing herdr desktop terminal ${name} (${address}).`);
  try {
    // Last external call: killing this terminal may end the caller's session.
    hcCall(["kill", address]);
  } catch (e) {
    throw new WtError(
      e instanceof WtError ? e.code : 1,
      `The worktree is removed, but herdr desktop did not close its terminal${e instanceof WtError ? ` (${e.message})` : ""}.`,
    );
  }
}
