import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { isatty } from "node:tty";
import { WtError } from "./validate.ts";

/** Replaces C0 controls, DEL and C1 controls (U+0080 to U+009F): a path must not steer a terminal. */
export function printable(path: string): string {
  let out = "";
  for (const ch of path) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? "?" : ch;
  }
  return out;
}

/** Quotes a word for a shell command line shown to the owner; plain words stay as they are. */
export function quote(s: string): string {
  if (/^[A-Za-z0-9_/.:@%+=,-]+$/.test(s)) return s;
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** Open a fresh blocking descriptor; accessing process.stdin would make fd 0 non-blocking. */
export const ttyDevice = {
  path: "/dev/tty",
  open: (path: string): number => openSync(path, "r+"),
};

export function hasTerminal(): boolean {
  try {
    closeSync(ttyDevice.open(ttyDevice.path));
    return true;
  } catch {
    return false;
  }
}

export function readTerminalLine(prompt: string): string {
  const fd = ttyDevice.open(ttyDevice.path);
  try {
    if (prompt) writeSync(fd, prompt);
    const byte = Buffer.alloc(1);
    let answer = "";
    while (answer.length < 4096 && readSync(fd, byte, 0, 1, null) !== 0) {
      if (byte[0] === 10) return answer.trim();
      answer += String.fromCharCode(byte[0] ?? 0);
    }
    return "";
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------------------------
// Output and terminal access. Tests may replace the terminal.

// The terminal check is friction against agents, not proof that the owner is present.
export const terminal = {
  isTTY(): boolean {
    return isatty(0) && isatty(1) && hasTerminal();
  },
  readLine(prompt: string): string {
    try {
      return readTerminalLine(prompt);
    } catch {
      throw new WtError(2, "--discard needs a terminal. Nothing was removed.");
    }
  },
};
