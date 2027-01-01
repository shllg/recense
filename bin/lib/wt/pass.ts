import { statSync } from "node:fs";
import { join } from "node:path";
import type { CommandTable } from "./command.ts";
import { type Registry, readRegistry, sleepSync, withRegistry } from "./registry.ts";
import { linkedTop, type Repo } from "./repo.ts";
import { printable, quote } from "./terminal.ts";
import { WtError } from "./validate.ts";

const HOUR_MS = 60 * 60_000;
export const LEFT_BEHIND_MS = 2 * HOUR_MS;

function openPasses(registry: Registry) {
  return Object.entries(registry.worktrees).filter(
    ([, entry]) => entry.passStartedAt !== undefined && statSync(entry.path, { throwIfNoEntry: false })?.isDirectory(),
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
 */
export function waitForPasses(repo: Repo, outcome: string): void {
  const seen = new Set<string>();
  const wt = quote(printable(join(repo.mainRoot, "bin", "wt")));
  for (;;) {
    const passes = openPasses(readRegistry(repo));
    if (passes.length === 0) return;
    if (passes.some(([, entry]) => entry.path === repo.callerTop)) {
      throw new WtError(
        1,
        `This worktree's own UI finisher pass is still open. End it with ${wt} pass end first. ${outcome}`,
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
          `To clear it sooner, run ${clear} from the main checkout.\n`,
      );
    }
    for (const line of lines) process.stderr.write(line);
    sleepSync(1000);
  }
}

/** Hold the same lock as pass start through the move. The callback must not call withRegistry. */
export function whenNoPass<T>(repo: Repo, fn: () => T): { value: T } | null {
  return withRegistry(repo, (registry) => (openPasses(registry).length ? null : { value: fn() }));
}

function changePass(repo: Repo, action: "start" | "end"): string {
  const top = linkedTop(repo);
  return withRegistry(repo, ({ worktrees }) => {
    const entry = Object.values(worktrees).find((worktree) => worktree.path === top);
    if (!entry) throw new WtError(1, "This worktree is not registered.");
    if (action === "start") {
      entry.passStartedAt = new Date(Date.now()).toISOString();
      return "pass started";
    }
    if (entry.passStartedAt === undefined) return "no pass was open";
    delete entry.passStartedAt;
    return "pass ended";
  });
}

function clearPass(repo: Repo, branch: string): string {
  return withRegistry(repo, ({ worktrees }) => {
    const entry = Object.hasOwn(worktrees, branch) ? worktrees[branch] : undefined;
    if (!entry) throw new WtError(2, "No worktree is registered for that branch.");
    if (entry.passStartedAt === undefined) return "no pass was open";
    const { age, leftBehind } = passAge(entry.passStartedAt);
    if (repo.callerTop !== repo.mainRoot && repo.callerTop !== entry.path && !leftBehind) {
      throw new WtError(1, "Only the main checkout can clear another worktree's pass before it is left behind.");
    }
    delete entry.passStartedAt;
    return `cleared pass for ${printable(branch)} at ${printable(entry.path)} (${age})`;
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
