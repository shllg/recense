import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { agentInside, agentInventory, detectedBackend } from "./agents.ts";
import type { CommandTable } from "./command.ts";
import { type Registry, readRegistry, sleepSync, type WorktreeEntry, withRegistry } from "./registry.ts";
import { assertNoLocalHooksPath, isSameDir, linkedTop, type Repo } from "./repo.ts";
import { printable, quote } from "./terminal.ts";
import { WtError } from "./validate.ts";

const HOUR_MS = 60 * 60_000;
export const LEFT_BEHIND_MS = 2 * HOUR_MS;

function hasDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function openPasses(registry: Registry) {
  return Object.entries(registry.worktrees).filter(
    ([, entry]) => entry.passStartedAt !== undefined && hasDirectory(entry.path),
  );
}

function passAge(start: string | undefined) {
  const started = typeof start === "string" ? Date.parse(start) : NaN;
  if (!Number.isFinite(started)) return { age: "unknown age", leftBehind: true };
  const ms = Math.max(0, Date.now() - started);
  const minutes = Math.floor(ms / 60_000);
  const age =
    minutes >= 60
      ? `${Math.floor(minutes / 60)}h ${minutes % 60}m old`
      : minutes > 0
        ? `${minutes}m old`
        : `${Math.floor(ms / 1000)}s old`;
  return { age, leftBehind: ms > LEFT_BEHIND_MS };
}

/**
 * The scope check compares the main checkout with the UI finisher pass's snapshot.
 * No process lives for the whole pass, so the lock uses its start time instead of a PID.
 * Returns true if we had to wait.
 */
export function waitForPasses(repo: Repo, outcome: string): boolean {
  const seen = new Set<string>();
  const wt = quote(printable(join(repo.mainRoot, "bin", "wt")));
  for (;;) {
    const passes = openPasses(readRegistry(repo));
    if (passes.length === 0) {
      if (seen.size === 0) return false;
      assertNoLocalHooksPath(repo, outcome);
      return true;
    }
    const own = passes.find(([, entry]) => repo.callerTop !== null && isSameDir(entry.path, repo.callerTop));
    if (own) {
      const { age } = passAge(own[1].passStartedAt);
      throw new WtError(
        1,
        `This worktree's own UI finisher pass is still open (${age}). End it with ${wt} pass end first. ${outcome}`,
      );
    }

    const lines: string[] = [];
    for (const [branch, entry] of passes) {
      const { age, leftBehind } = passAge(entry.passStartedAt);
      const path = printable(entry.path);
      const clear = `${wt} pass clear ${quote(printable(branch))}`;
      if (leftBehind) {
        throw new WtError(
          69,
          `${path} left a UI finisher pass behind (${age}). Clear it with ${clear}, then run this again. ${outcome}`,
        );
      }
      const key = JSON.stringify([branch, entry.passStartedAt]);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(
        `waiting: ${path} runs a UI finisher pass (${age}). ` +
          `It counts as left behind after ${LEFT_BEHIND_MS / HOUR_MS} hours. ` +
          `If no agent remains there, run ${clear} from the main checkout to clear it sooner.\n`,
      );
    }
    for (const line of lines) process.stderr.write(line);
    sleepSync(1000);
  }
}

export function refuseAfterWait(repo: Repo, outcome: string): void {
  if (waitForPasses(repo, outcome)) {
    throw new WtError(
      1,
      "The UI finisher pass is over. Checks made before this call may be stale. " +
        `Run those checks and then this command again. ${outcome}`,
    );
  }
}

/** Hold the same lock as pass start through the move. The callback must not call withRegistry. */
export function whenNoPass<T>(repo: Repo, fn: () => T): { value: T } | null {
  return withRegistry(repo, (registry) => (openPasses(registry).length ? null : { value: fn() }));
}

function removePass(entry: WorktreeEntry): void {
  delete entry.passStartedAt;
  delete entry.passBackend;
}

function changePass(repo: Repo, action: "start" | "end"): string {
  const top = linkedTop(repo);
  return withRegistry(repo, ({ worktrees }) => {
    const entry = Object.values(worktrees).find((worktree) => isSameDir(worktree.path, top));
    if (!entry) throw new WtError(1, "This worktree is not registered.");
    const wasOpen = entry.passStartedAt !== undefined;
    removePass(entry);
    if (action === "end") return wasOpen ? "pass ended" : "no pass was open";
    entry.passStartedAt = new Date(Date.now()).toISOString();
    const backend = detectedBackend();
    if (backend !== null) entry.passBackend = backend;
    return "pass started";
  });
}

function assertNoAgents(path: string, backend: unknown): void {
  const real = realpathSync(path);
  const required = backend === "herdr" || backend === "hc" || backend === "both" ? backend : null;
  const { agents, complete, unavailable } = agentInventory(required);
  const end = `Only the session in ${printable(path)} or the owner may end the pass by running bin/wt pass end there.`;
  if (!complete) {
    const reason = unavailable.length ? `The agent list from ${unavailable.join(", ")} is unavailable. ` : "";
    throw new WtError(
      69,
      `${reason}bin/wt could not list every agent, so one may still be working in that worktree. ${end}`,
    );
  }
  for (const agent of agents) {
    if (agent.idleShell) continue;
    if (agent.location === null && agent.launchCwd === null) {
      throw new WtError(1, `An agent's location is unknown. ${end}`);
    }
    if (agentInside(agent, real)) throw new WtError(1, `An agent is still in the target worktree. ${end}`);
  }
}

function clearPass(repo: Repo, branch: string): string {
  const { worktrees } = readRegistry(repo);
  const entry = Object.hasOwn(worktrees, branch) ? worktrees[branch] : undefined;
  if (!entry) throw new WtError(2, "No worktree is registered for that branch.");
  const { passStartedAt, path } = entry;
  if (passStartedAt === undefined) return "no pass was open";
  const { age, leftBehind } = passAge(passStartedAt);
  if (repo.callerTop === null || !isSameDir(path, repo.callerTop)) {
    if (repo.callerTop !== repo.mainRoot && !leftBehind) {
      throw new WtError(1, "Only the main checkout can clear another worktree's pass before it is left behind.");
    }
    if (hasDirectory(path)) assertNoAgents(path, entry.passBackend);
  }
  // Listing agents runs external programs. Only clear the pass we checked before taking the lock.
  return withRegistry(repo, (registry) => {
    const current = registry.worktrees[branch];
    if (current?.passStartedAt !== passStartedAt || current.path !== path) {
      throw new WtError(1, "The pass changed meanwhile. Nothing was cleared.");
    }
    removePass(current);
    return `cleared pass for ${printable(branch)} at ${printable(path)} (${age})`;
  });
}

export const commands: CommandTable = {
  pass: ({ repo, args }) => {
    const [action, branch] = args;
    if (args.length === 1 && (action === "start" || action === "end")) {
      process.stdout.write(`${changePass(repo, action)}\n`);
    } else if (args.length === 1 && action === "wait") {
      waitForPasses(repo, "Stopped waiting.");
      process.stdout.write("no pass is open\n");
    } else if (args.length === 2 && action === "clear" && branch !== undefined) {
      process.stdout.write(`${clearPass(repo, branch)}\n`);
    } else {
      throw new WtError(2, "Use bin/wt pass start, end, wait or clear <branch>.");
    }
  },
};
