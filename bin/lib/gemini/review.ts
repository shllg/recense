import { randomUUID } from "node:crypto";
import fs, { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runBytes } from "../wt/proc.ts";
import { answer, objectId, signInValues, stored, unavailable } from "./answer.ts";
import { type Box, bundle, config, type Options, sandbox, temporary, tokenName } from "./sandbox.ts";

const state = ".local/state/recense-gemini";
const help = `bin/gemini-review review --round <1|final>
bin/gemini-review sign-in
bin/gemini-review help

RECENSE_GEMINI=0 switches off reviews. Sign-in is stored in ~/${state}/${tokenName}.`;

type Round = "1" | "final";
const readOnly = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function directory(path: string) {
  fs.mkdirSync(path, { mode: 0o700, recursive: true });
  if (!fs.lstatSync(path).isDirectory()) throw new Error("Expected a directory.");
}

function replace(path: string, write: (tmp: string) => void) {
  const tmp = join(dirname(path), randomUUID());
  try {
    write(tmp);
    fs.renameSync(tmp, path);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function saveLogin(home: string, token: string) {
  const source = join(home, config, tokenName);
  const info = fs.lstatSync(source);
  if (!info.isFile() || fs.realpathSync(source) !== join(fs.realpathSync(home), config, tokenName))
    throw new Error("No usable sign-in file.");
  const dir = dirname(token);
  directory(dir);
  fs.chmodSync(dir, 0o700);
  replace(token, (tmp) => {
    fs.copyFileSync(source, tmp, constants.COPYFILE_EXCL);
    fs.chmodSync(tmp, 0o600);
    const fd = fs.openSync(tmp, readOnly);
    try {
      if (!signInValues(fd).length) throw new Error("No usable sign-in file.");
    } finally {
      fs.closeSync(fd);
    }
  });
}

const SNAPSHOT_LIMIT = 256 * 1024 * 1024;

function command(cwd: string, args: string[], input?: Buffer) {
  const result = runBytes("git", args, { cwd, input, gitNoLazyFetch: true, maxBuffer: SNAPSHOT_LIMIT });
  if (result.code !== 0) throw new Error(result.stderr || "git failed.");
  return result.stdout;
}

// Use only the tree's paths and raw blob bytes. Even a symlink is just a file containing its target.
export function snapshot(root: string, tree: Buffer, batch: (input: Buffer) => Buffer) {
  const rows = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(tree).split("\0");
  if (rows.pop() !== "") throw new Error("Truncated tree.");
  const files = [];
  for (const row of rows) {
    const match = /^(100644|100755|120000|160000) (blob|commit) ([0-9a-f]+)\t(.*)$/s.exec(row);
    if (!match) throw new Error("Invalid tree entry.");
    const [, mode, type, id = "", name = ""] = match;
    if (name.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Unsafe tree path.");
    if (mode === "160000" && type === "commit") continue;
    if (type !== "blob" || mode === "160000") throw new Error("Expected a blob.");
    files.push({ name, id: objectId(id), mode });
  }
  directory(root);
  const data = batch(Buffer.from(files.map(({ id }) => `${id}\n`).join("")));
  let pos = 0;
  for (const { name, id, mode } of files) {
    const newline = data.indexOf(10, pos);
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(data.toString("latin1", pos, newline));
    if (newline < 0 || !header || header[1] !== id) throw new Error("Missing or unexpected blob.");
    const end = newline + 1 + Number(header[2]);
    if (data[end] !== 10) throw new Error("Truncated blob.");
    const path = join(root, name);
    directory(dirname(path));
    fs.writeFileSync(path, data.subarray(newline + 1, end), { flag: "wx", mode: mode === "100755" ? 0o700 : 0o600 });
    pos = end + 1;
  }
  if (pos !== data.length) throw new Error("Unexpected batch output.");
  return files.map(({ name }) => name);
}

async function review(box: Box, round: Round, token: number, secrets: string[]) {
  const git = (...args: string[]) => command(box.cwd, args).toString().replace(/\n$/, "");
  const top = git("rev-parse", "--show-toplevel");
  const head = objectId(git("rev-parse", "HEAD"));
  const base = objectId(git("merge-base", "origin/main", head));
  const dir = join(top, ".wt", "gemini");
  directory(dirname(dir));
  directory(dir);
  const path = join(dir, `${round}.json`);
  try {
    fs.writeFileSync(path, JSON.stringify({ head, base }), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return stored(path, head, base, secrets);
    throw error;
  }

  let result: ReturnType<typeof answer>;
  try {
    result = await temporary(async (dir, signal) => {
      const root = join(dir, "review");
      const tree = command(box.cwd, ["ls-tree", "-r", "-z", "--full-tree", head]);
      const names = snapshot(join(root, "files"), tree, (input) => command(box.cwd, ["cat-file", "--batch"], input));
      fs.writeFileSync(join(root, "files.txt"), names.map((name) => `${name}\n`).join(""));
      const empty = objectId(git("hash-object", "-t", "tree", "/dev/null"));
      const diff = [
        `--attr-source=${empty}`,
        "diff-tree",
        "-p",
        "-M",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
      ];
      // info/attributes takes precedence even with --attr-source. Override its binary classification.
      if (fs.existsSync(git("rev-parse", "--path-format=absolute", "--git-path", "info/attributes")))
        diff.push("--text");
      // runBytes is synchronous. Limit the environment override to this diff.
      const env = process.env;
      try {
        process.env = { ...env, GIT_ATTR_NOSYSTEM: "1" };
        git("-c", "core.attributesFile=/dev/null", ...diff, `--output=${root}/change.diff`, base, head);
      } finally {
        process.env = env;
      }
      const { failure, stdout } = await sandbox(box, { dir, signal, token });
      return answer(head, base, stdout, secrets, failure);
    });
  } catch (error) {
    console.error(error);
    result = unavailable("error");
  }
  const data = JSON.stringify({ head, base, answer: result });
  replace(path, (tmp) => fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600 }));
  return result;
}

export function realOptions(platform: NodeJS.Platform): Options | undefined {
  const bwrap = "/usr/bin/bwrap";
  if (platform !== "linux" || !fs.existsSync(bwrap)) return;
  const ca = [bundle, "/etc/pki/tls/certs/ca-bundle.crt"].find(fs.existsSync);
  if (ca) return { home: homedir(), cwd: process.cwd(), bwrap, ca };
}

async function execute(round?: Round, injected?: Options) {
  if (round && process.env.RECENSE_GEMINI === "0") return unavailable("off");
  let step: "sandbox" | "program" | "login" | "probe" | "error" = "sandbox";
  try {
    const options = injected ?? realOptions(process.platform);
    if (!options || (injected && (!fs.existsSync(options.bwrap) || !fs.existsSync(options.ca))))
      return unavailable(step);
    const program = join(options.home, ".local/bin/agy");
    const box = { ...options, program, ca: fs.realpathSync(options.ca) };
    step = "program";
    const info = fs.lstatSync(program);
    const uid = process.getuid?.();
    if (!info.isFile() || (info.uid !== uid && info.uid !== 0) || info.mode & 0o022) return unavailable(step);
    {
      await using binary = await open(program, readOnly);
      const magic = Buffer.alloc(4);
      await binary.read(magic);
      if (magic.toString("hex") !== "7f454c46") return unavailable(step);
    }
    step = "login";
    const token = join(options.home, state, tokenName);
    await using file = round ? await open(token, readOnly) : null;
    let secrets: string[] = [];
    if (file) {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== uid || info.mode & 0o077) return unavailable(step);
      secrets = signInValues(file.fd);
      if (!secrets.length) return unavailable(step);
    }
    step = "probe";
    if ((await sandbox(box)).failure) return unavailable(step);
    step = "error";
    if (round && file) return await review(box, round, file.fd, secrets);
    return await temporary(async (dir, signal) => {
      const home = join(dir, "home");
      directory(home);
      const { failure } = await sandbox(box, { dir, signal });
      if (failure) return unavailable(failure);
      saveLogin(home, token);
      return { status: "SIGNED_IN" as const };
    });
  } catch (error) {
    console.error(error);
    return unavailable(step);
  }
}

export async function main([cmd, flag, round, ...extra]: string[], options?: Options) {
  if (cmd === "review" && flag === "--round" && (round === "1" || round === "final") && !extra.length)
    console.log(JSON.stringify(await execute(round, options)));
  else if (cmd === "help" && flag === undefined) console.log(help);
  else if (cmd === "sign-in" && flag === undefined) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.error("Sign-in requires a terminal.");
      return 2;
    }
    const result = await execute(undefined, options);
    if (result.status === "UNAVAILABLE") {
      console.error(result.reason);
      return 1;
    }
    console.log("Gemini sign-in saved.");
  } else {
    console.error(help);
    return 2;
  }
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
