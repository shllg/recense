import { AgentReviewList, AgentReviewQuery } from "@recense/contract";
import type { Io } from "../../main.ts";
import { listDirect } from "../direct/index.ts";
import { escapeReference } from "../escape.ts";
import { apiRequest, CliError, CliUsageError, printTerminalJson } from "../http.ts";
import { requireAgentTags, tagArgument } from "../tag-options.ts";
import { resolveTarget } from "../target.ts";

const USAGE = "Usage: recense ls [--json] [--head <sha>] [--tag NAME].";

function parse(args: string[]) {
  let json = false;
  const query: AgentReviewQuery = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json" && !json) json = true;
    else if (arg === "--tag" && query.tag === undefined) query.tag = tagArgument(arg, args[++i], USAGE);
    else if (arg === "--head" && query.head === undefined) {
      const value = args[++i];
      const parsed = AgentReviewQuery.safeParse({ head: value });
      if (!parsed.success || parsed.data.head === undefined) throw new CliUsageError(USAGE);
      query.head = parsed.data.head;
    } else throw new CliUsageError(USAGE);
  }
  if (!json) query.diff = "0";
  return { json, query };
}

export async function listItems(stateDir: string, query: AgentReviewQuery, signal?: AbortSignal) {
  const target = await resolveTarget(stateDir);
  signal?.throwIfAborted();
  if (target.via === "direct") return listDirect(stateDir, query);
  if (query.tag !== undefined) requireAgentTags(target.features);
  const params = new URLSearchParams(query);
  const path = params.size ? `/agent/reviews?${params}` : "/agent/reviews";
  const result = AgentReviewList.safeParse(await apiRequest(stateDir, target, path, { method: "GET", signal }));
  if (!result.success) throw new CliError("The recense server returned an invalid response.");
  return result.data;
}

export async function lsCommand(stateDir: string, args: string[], io: Io) {
  const { json, query } = parse(args);
  const list = await listItems(stateDir, query);
  if (json) return printTerminalJson(io, list);
  for (const review of list.items) {
    const fields = [
      review.id,
      review.state,
      review.updatedAt,
      escapeReference(review.title),
      escapeReference(review.url),
    ];
    io.stdout(fields.join("\t").concat("\n"));
  }
}
