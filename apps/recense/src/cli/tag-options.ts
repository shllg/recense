import { AGENT_TAGS_FEATURE, LIMITS, TagName, tagNameKey } from "@recense/contract";
import { CliError, CliUsageError } from "./http.ts";

export function tagArgument(flag: string, value: string | undefined, usage: string) {
  if (value === undefined || value.startsWith("--")) throw new CliUsageError(usage);
  const parsed = TagName.safeParse(value);
  if (!parsed.success) throw new CliUsageError(`Pass a valid tag name after ${flag}.`);
  return parsed.data;
}

export function mergePublishTags(
  current: string[] = [],
  extra: string[] = [],
  source: "flags" | "defaults" = "flags",
): string[] {
  const names = new Map<string, string>();
  for (const name of [...current, ...extra]) {
    const key = tagNameKey(name);
    if (!names.has(key)) names.set(key, name);
  }
  if (names.size > LIMITS.agentItemTags) {
    const hint = source === "defaults" ? ", counting the default tags from recense config" : "";
    throw new CliError(`Use at most ${LIMITS.agentItemTags} distinct tags${hint}.`);
  }
  return [...names.values()];
}

export function requireAgentTags(features: readonly string[]) {
  if (!features.includes(AGENT_TAGS_FEATURE)) throw new CliError("the recense server needs an update to use tags.");
}
