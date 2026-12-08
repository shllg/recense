import { AGENT_TAGS_FEATURE, TagName } from "@recense/contract";
import { CliError, CliUsageError } from "./http.ts";

export function tagArgument(flag: string, value: string | undefined, usage: string) {
  if (value === undefined || value.startsWith("--")) throw new CliUsageError(usage);
  const parsed = TagName.safeParse(value);
  if (!parsed.success) throw new CliUsageError(`Pass a valid tag name after ${flag}.`);
  return parsed.data;
}

export function requireAgentTags(features: readonly string[]) {
  if (!features.includes(AGENT_TAGS_FEATURE)) throw new CliError("the recense server needs an update to use tags.");
}
