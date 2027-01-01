import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { maxOutput, reviewArgs } from "./answer.ts";
import { proxy } from "./proxy.ts";

const HOME = join("/home", "reviewer");
export const config = ".gemini/antigravity-cli";
export const tokenName = "antigravity-oauth-token";
export const bundle = "/etc/ssl/certs/ca-certificates.crt";
const REVIEW_LIMIT_MS = 9 * 60 * 1000;
const PROBE_LIMIT_MS = 15 * 1000;
// The sandbox keeps the program away from this machine. Its own sign-in lies inside, though, and only
// the deny rule for the home folder keeps the model from reading it. Version 1.6.7 resolves `..`, links
// and /proc paths before it applies the rules. The allow rule keeps a stray read from ending the run
// in print mode.
const deny = [
  "command(*)",
  "read_url(*)",
  "execute_url(*)",
  "mcp(*)",
  "write_file(*)",
  `read_file(${HOME})`,
  "read_file(/proc)",
  "read_file(/etc)",
  "read_file(/dev)",
];
const settings = JSON.stringify({ agentMode: "", permissions: { allow: ["read_file(*)"], deny } });

export type Options = { bwrap: string; ca: string; home: string; cwd: string; timeoutMs?: number; args?: string[] };
export type Box = Options & { program: string };
type Task = { dir: string; signal: AbortSignal; token?: number };

export async function temporary<T>(work: (dir: string, signal: AbortSignal) => Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), "gemini-"));
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, interrupt);
  let stop: (() => void) | undefined;
  try {
    stop = await proxy(join(dir, "proxy"));
    return await work(dir, controller.signal);
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
    stop?.();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Without a task, exercise the same namespaces, mounts and relay with just an empty Node program.
export async function sandbox(box: Box, task?: Task) {
  const login = task && task.token === undefined;
  const args = ["--unshare-all", "--unshare-user", "--die-with-parent", "--clearenv"];
  if (!login) args.push("--new-session");
  args.push("--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind-try", "/usr/lib64", "/usr/lib64");
  args.push("--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64");
  args.push("--ro-bind", box.ca, bundle, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  args.push("--ro-bind", process.execPath, "/opt/node");
  args.push("--ro-bind", join(import.meta.dirname, "relay.ts"), "/opt/relay.ts");
  args.push("--ro-bind", join(import.meta.dirname, "tunnel.ts"), "/opt/tunnel.ts");
  args.push("--setenv", "HOME", HOME, "--setenv", "PATH", "/opt", "--setenv", "LANG", "C.UTF-8");
  args.push("--setenv", "AGY_CLI_DISABLE_AUTO_UPDATE", "1");
  if (task) {
    args.push("--ro-bind", box.program, "/opt/agy", "--ro-bind", join(task.dir, "proxy"), "/run/proxy");
    if (login) args.push("--bind", join(task.dir, "home"), HOME, "--chdir", HOME);
    else {
      // Keep repository hooks, MCP servers and settings below files/, outside the /review workspace root.
      args.push("--ro-bind", join(task.dir, "review"), "/review", "--chdir", "/review");
      args.push("--ro-bind", join(import.meta.dirname, "reviewer.md"), join(HOME, ".gemini/config/agents/reviewer.md"));
      args.push("--perms", "0600", "--file", "4", join(HOME, config, tokenName));
    }
  } else args.push("--tmpfs", "/review", "--remount-ro", "/review", "--chdir", "/review");
  args.push("--perms", "0600", "--file", "3", join(HOME, config, "settings.json"));
  args.push("--", "/opt/node", "/opt/relay.ts");
  if (!task) args.push("/opt/node", "-e", "");
  else args.push("/opt/agy", ...(login ? ["login", "--no-browser"] : (box.args ?? reviewArgs)));

  task?.signal.throwIfAborted();
  // Never send unchecked review output straight to the terminal.
  const stderr = task && !login ? "ignore" : "inherit";
  const child = spawn(box.bwrap, args, {
    // bwrap stays as PID 1. --clearenv alone would expose the host environment via /proc/1/environ.
    env: {},
    stdio: [login ? "inherit" : "ignore", login ? "inherit" : "pipe", stderr, "pipe", task?.token ?? "ignore"],
    signal: task?.signal,
    killSignal: "SIGKILL",
  });
  const pipe = child.stdio[3] as Writable | null;
  pipe?.on("error", () => child.kill("SIGKILL")).end(settings, () => pipe.destroy());
  const chunks: Buffer[] = [];
  let size = 0;
  let timedOut = false;
  child.stdout?.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > maxOutput) child.kill("SIGKILL");
    else chunks.push(chunk);
  });
  const limit = task ? (box.timeoutMs ?? REVIEW_LIMIT_MS) : PROBE_LIMIT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, limit);
  try {
    const [code] = await once(child, "close");
    const failure = timedOut ? "timeout" : size > maxOutput ? "shape" : code !== 0 ? "failed" : undefined;
    return { failure, stdout: Buffer.concat(chunks).toString() } as const;
  } finally {
    clearTimeout(timer);
  }
}
