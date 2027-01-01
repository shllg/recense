import { type CommandTable, EXIT_CODES, runMain } from "./command.ts";
import {
  addFinding,
  approveFindings,
  callerOwner,
  checkedFindingIds,
  type FindingResolution,
  groomNext,
  groomVisited,
  listFindings,
  releaseFindings,
  repeatFinding,
  resolveFinding,
  showFinding,
  skipFindings,
  writeTriagePage,
} from "./findings.ts";
import { run } from "./proc.ts";
import { assertNoLocalHooksPath, type Repo, resolveRepo } from "./repo.ts";
import { parseFlags, readTextFile, WtError } from "./validate.ts";

function options(
  args: string[],
  spec: Parameters<typeof parseFlags>[1],
  max = 0,
  store: "findings" | "groom" = "findings",
) {
  try {
    return parseFlags(args, spec, max);
  } catch {
    throw new WtError(2, `Invalid ${store} options.`);
  }
}

const commands: CommandTable = {
  groom({ repo, args }) {
    const [action, ...rest] = args;
    if (action === "next") {
      const { flags } = options(rest, { count: "string" }, 0, "groom");
      const count = flags.count ?? "5";
      if (typeof count !== "string" || count.trim() !== count || !/^[1-9][0-9]*$/.test(count))
        throw new WtError(2, "Invalid groom count.");
      process.stdout.write(`${JSON.stringify(groomNext(repo, Number(count)), null, 2)}\n`);
      return 0;
    }
    if (action === "visited") {
      const { flags, positionals } = options(rest, { blob: "string", findings: "string" }, 1, "groom");
      if (positionals.length !== 1 || typeof flags.blob !== "string" || typeof flags.findings !== "string")
        throw new WtError(2, "Invalid groom options.");
      if (flags.findings.trim() !== flags.findings || !/^(0|[1-9][0-9]*)$/.test(flags.findings))
        throw new WtError(2, "Invalid groom findings count.");
      groomVisited(repo, positionals[0] as string, flags.blob, Number(flags.findings));
      return 0;
    }
    throw new WtError(2, "Unknown groom action. Run bin/findings help.");
  },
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
      triage: "string",
      json: "boolean",
    });
    const findings = listFindings(
      repo,
      {
        state: flags.state as string | undefined,
        triage: flags.triage as string | undefined,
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
  page({ repo, args }) {
    options(args, {});
    process.stdout.write(`${JSON.stringify(writeTriagePage(repo))}\n`);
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
  skip({ repo, args }) {
    const { positionals } = options(args, {}, args.length);
    skipFindings(repo, positionals);
    return 0;
  },
  release({ repo, args }) {
    const { positionals } = options(args, {}, args.length);
    releaseFindings(repo, checkedFindingIds(positionals), callerOwner(repo));
    return 0;
  },
  resolve({ repo, args }) {
    const { flags, positionals } = options(args, { fixed: "string", dismissed: "string", stale: "boolean" }, 1);
    const id = checkedFindingIds(positionals)[0] as string;
    resolveFinding(repo, id, flags as FindingResolution);
    return 0;
  },
  spawn: async (ctx) => (await import("./herdr.ts")).spawnFindingsCommand(ctx),
};

const HELP = `bin/findings: the local findings registry

Registry:
  add --file <file>                                record a local finding (3 when already recorded)
                                                   follow-up and retro may omit both path and line
  list [--state <s>] [--kind <k>] [--path <p>] [--triage approved|untriaged] [--json]
                                                   untriaged means open with no approval, excluding follow-ups and retro notes.
                                                   approved means an approval in any state.
  page                                             write the main checkout's triage page (JSON)
  show <id>
  repeat <id>                                      record another sighting (3 if this branch already counted)
                                                   every call from the main checkout counts
  approve <id>... --priority P0|P1|P2              approve open findings from the main checkout
  skip <id>...                                     dismiss untriaged findings from the main checkout
  release <id>...
  resolve <id> (--fixed <sha> | --dismissed <reason> | --stale)
                                                   --fixed runs only from the main checkout

Fixer:
  spawn <id,id> --slug <slug> [--model <m>] [--effort <e>]
                                                   start a fixer for approved findings
  A fixer's merge prints FIXED <id> for each claim it records as fixed.

Groomer:
  groom next [--count N]                           the files the groomer reads next (JSON; N from 1 to 50, default 5)
  groom visited <path> --blob <sha> --findings N   record a groom visit (2 when the blob is not HEAD's)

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
