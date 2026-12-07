import { LINK_READ_CLIENT_TIMEOUT_MS, LINK_READ_FEATURE, LinkRead, parseReviewUrl } from "@recense/contract";
import type { Io } from "../../main.ts";
import { readLinkDirect } from "../direct/index.ts";
import { apiRequest, CliError, CliUsageError, printTerminalJson } from "../http.ts";
import { resolveTarget } from "../target.ts";

export async function readLink(stateDir: string, href: string, signal?: AbortSignal): Promise<LinkRead> {
  const parsed = parseReviewUrl(href);
  if (!parsed) throw new CliError("not a recense review link");
  const { reviewId, link } = parsed;
  const target = await resolveTarget(stateDir);
  signal?.throwIfAborted();
  if (target.via === "direct") return readLinkDirect(stateDir, reviewId, link);
  if (!target.features.includes(LINK_READ_FEATURE))
    throw new CliError("the recense server needs an update to read links.");
  const result = LinkRead.safeParse(
    await apiRequest(stateDir, target, `/reviews/${reviewId}/read`, {
      method: "POST",
      body: link,
      signal,
      timeoutMs: LINK_READ_CLIENT_TIMEOUT_MS,
    }),
  );
  if (!result.success) throw new CliError("The recense server returned an invalid response.");
  return result.data;
}

export async function readCommand(stateDir: string, args: string[], io: Io) {
  if (args.length !== 1) throw new CliUsageError("Usage: recense read <link>");
  await printTerminalJson(io, await readLink(stateDir, args[0] ?? ""));
}
