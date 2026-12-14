import { readlinkSync } from "node:fs";

export function pidNamespace(platform = process.platform, readlink: (path: string) => string = readlinkSync): string | null | undefined {
  if (platform !== "linux") return null;
  try {
    return readlink("/proc/self/ns/pid");
  } catch {
    return undefined;
  }
}

export function processAlive(pid: number, kill = process.kill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && typeof error === "object" && "code" in error && error.code === "ESRCH");
  }
}
