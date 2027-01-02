import { type CommandTable, EXIT_CODES, runMain } from "./command.ts";
import {
  addFinding,
  approveFindings,
  callerOwner,
  checkedFindingIds,
  type FindingResolution,
  listFindings,
  postponeFindings,
  releaseFindings,
  repeatFinding,
  resolveFindings,
  showFinding,
} from "./findings.ts";
import { run } from "./proc.ts";
import { assertNoLocalHooksPath, type Repo, resolveRepo } from "./repo.ts";
import { parseFlags, readTextFile, WtError } from "./validate.ts";

function options(args: string[], spec: Parameters<typeof parseFlags>[1], max = 0) {
  try {
    return parseFlags(args, spec, max);
  } catch {
    throw new WtError(2, "Invalid findings options.");
  }
}

const commands: CommandTable = {
  add({ repo, args }) {
    const { flags } = options(args, { file: "string" });
    if (typeof flags.file !== "string") throw new WtError(2, "Invalid finding file option.");
    let input: unknown;
    try {
      input = JSON.parse(readTextFile(flags.file));
    } catch {
      throw new WtError(2, "The finding file must be regular UTF-8 JSON of at most 1 MiB (no symlinks).");
    }
    const result = addFinding(repo, input);
    process.stdout.write(`${result.id}\n`);
    return result.created ? 0 : 3;
  },
  list({ repo, args }) {
    const { flags } = options(args, {
      state: "string",
      kind: "string",
      path: "string",
      approved: "boolean",
      json: "boolean",
    });
    const findings = listFindings(
      repo,
      {
        state: flags.state as string | undefined,
        approved: flags.approved === true,
        kind: flags.kind as string | undefined,
        path: flags.path as string | undefined,
      },
      (message) => process.stderr.write(`${message}\n`),
    );
    if (flags.json) process.stdout.write(`${JSON.stringify(findings, null, 2)}\n`);
    else
      for (const finding of findings) {
        const state = finding.orphaned ? `${finding.state} orphaned` : finding.state;
        const place = finding.path === undefined ? "-" : `${finding.path}:${finding.line}`;
        const { id, approval, kind, severity, seen, title } = finding;
        const columns = [id, state, approval?.priority ?? "-", kind, severity, seen, place, title];
        process.stdout.write(`${columns.join("\t")}\n`);
      }
    return 0;
  },
  show({ repo, args }) {
    const { positionals } = options(args, {}, 1);
    const id = checkedFindingIds(positionals)[0] as string;
    process.stdout.write(`${JSON.stringify(showFinding(repo, id), null, 2)}\n`);
    return 0;
  },
  repeat({ repo, args }) {
    const { positionals } = options(args, {}, 1);
    const id = checkedFindingIds(positionals)[0] as string;
    const result = repeatFinding(repo, id);
    process.stdout.write(`${id}\t${result.seen}\n`);
    return result.added ? 0 : 3;
  },
  approve({ repo, args }) {
    const { flags, positionals } = options(args, { priority: "string" }, args.length);
    approveFindings(repo, positionals, flags.priority);
    return 0;
  },
  postpone({ repo, args }) {
    const { positionals } = options(args, {}, args.length);
    postponeFindings(repo, positionals);
    return 0;
  },
  release({ repo, args }) {
    const { positionals } = options(args, {}, args.length);
    releaseFindings(repo, checkedFindingIds(positionals), callerOwner(repo));
    return 0;
  },
  resolve({ repo, args }) {
    const { flags, positionals } = options(
      args,
      { fixed: "string", filed: "string", dismissed: "string", stale: "boolean", "if-open": "boolean" },
      args.length,
    );
    const { "if-open": ifOpen, ...resolution } = flags;
    resolveFindings(repo, positionals, resolution as FindingResolution, undefined, ifOpen === true);
    return 0;
  },
  spawn: async (ctx) => (await import("./herdr.ts")).spawnFindingsCommand(ctx),
};

const HELP = `bin/findings: the local findings registry

Registry:
  add --file <file>                                record a finding (3 if already recorded).
                                                   Follow-ups and retro notes may omit path and line.
  list [--state <s>] [--kind <k>] [--path <p>] [--approved] [--json]
                                                   --approved selects approved code findings in any state
  show <id>                                        print the finding as JSON
  repeat <id>                                      record another sighting (3 if this branch already counted).
                                                   Every call from the main checkout counts.
  approve <id>... --priority P0|P1|P2              approve open findings from the main checkout
  postpone <id>...                                 record when the owner put open findings aside for later
                                                   (main checkout only)
  release <id>...                                  reopen claimed findings
  resolve <id>... (--fixed <sha> | --filed <issue> | --dismissed <reason> | --stale) [--if-open]
                                                   --filed records the GitHub issue number
                                                   (--fixed and --filed only in the main checkout)
                                                   --if-open refuses a batch with a claimed, resolved or approved item

Fixer:
  spawn <id,id> --slug <slug> [--model <m>] [--effort <e>]
                                                   start a fixer for approved findings
  A fixer's merge prints FIXED <id> for each claim it records as fixed.

${EXIT_CODES}
`;

async function main([sub, ...args]: string[]): Promise<number> {
  if (sub === undefined || sub === "help" || sub === "--help" || sub === "-h") {
    process.stdout.write(HELP);
    return 0;
  }
  const command = Object.hasOwn(commands, sub) ? commands[sub] : undefined;
  if (!command) throw new WtError(2, "Unknown subcommand. Run bin/findings help.");

  const cwd = process.cwd();
  let repo: Repo;
  try {
    repo = resolveRepo(cwd);
  } catch (e) {
    if (run("git", ["--version"], { cwd, gitNoLazyFetch: true }).code === 127)
      throw new WtError(69, "Git is unavailable.");
    throw e;
  }
  assertNoLocalHooksPath(repo);
  return (await command({ repo, args })) ?? 0;
}

await runMain("bin/findings", main);
