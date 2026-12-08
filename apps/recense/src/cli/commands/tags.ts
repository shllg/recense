import { AgentItemTags, AgentItemTagsChange, AgentReviewItem } from "@recense/contract";
import type { Io } from "../../main.ts";
import { itemTagsDirect } from "../direct/index.ts";
import { escapeReference } from "../escape.ts";
import { apiRequest, CliError, CliUsageError, printTerminalJson } from "../http.ts";
import { movedError } from "../moved.ts";
import { requireAgentTags, tagArgument } from "../tag-options.ts";
import { resolveTarget } from "../target.ts";

const USAGE = "Usage: recense tags ID [--add NAME]... [--remove NAME]... [--json].";

export async function itemTags(stateDir: string, id: string, change: AgentItemTagsChange | null, signal?: AbortSignal) {
  const target = await resolveTarget(stateDir);
  signal?.throwIfAborted();
  try {
    if (target.via === "direct") return await itemTagsDirect(stateDir, id, change, signal);
    requireAgentTags(target.features);
    const response = await apiRequest(stateDir, target, `/agent/reviews/${id}/tags`, {
      method: change ? "PATCH" : "GET",
      body: change ?? undefined,
      signal,
    });
    const result = AgentItemTags.safeParse(response);
    if (!result.success) throw new CliError("The recense server returned an invalid response.");
    return result.data;
  } catch (error) {
    return movedError(stateDir, error, { reviewId: id });
  }
}

export async function tagsCommand(stateDir: string, args: string[], io: Io) {
  const id = AgentReviewItem.shape.id.safeParse(args[0]);
  if (!id.success) throw new CliUsageError(USAGE);
  let json = false;
  const add: string[] = [];
  const remove: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--json" && !json) json = true;
    else if (flag === "--add" || flag === "--remove") {
      const names = flag === "--add" ? add : remove;
      names.push(tagArgument(flag, args[++i], USAGE));
    } else throw new CliUsageError(USAGE);
  }
  const change = add.length || remove.length ? AgentItemTagsChange.safeParse({ add, remove }) : null;
  if (change && !change.success) throw new CliUsageError(change.error.issues[0]?.message ?? USAGE);
  const result = await itemTags(stateDir, id.data, change?.data ?? null);
  if (json) return printTerminalJson(io, result);
  for (const tag of result.tags) io.stdout([escapeReference(tag.name), tag.addedBy.join(",")].join("\t").concat("\n"));
}
