import {
  ITEM_READ_FEATURE,
  ItemReadCursor,
  LINK_READ_CLIENT_TIMEOUT_MS,
  LINK_READ_FEATURE,
  parseItemUrl,
  parseReviewUrl,
  type ReadLinkInput,
  ReadResult,
} from "@recense/contract";
import type { Io } from "../../main.ts";
import { readItemDirect, readLinkDirect } from "../direct/index.ts";
import { apiRequest, CliError, CliUsageError, printTerminalJson } from "../http.ts";
import { resolveTarget } from "../target.ts";

const USAGE = "Usage: recense read <link> [--next <cursor>]";

export async function readLink(
  stateDir: string,
  { link, ...options }: ReadLinkInput,
  signal?: AbortSignal,
): Promise<ReadResult> {
  const parsed = parseReviewUrl(link) ?? parseItemUrl(link);
  if (!parsed) throw new CliError("not a recense review link");
  const { reviewId } = parsed;
  const spot = "link" in parsed;
  if (spot && options.next !== undefined) throw new CliUsageError(USAGE);
  const target = await resolveTarget(stateDir);
  signal?.throwIfAborted();
  const request = spot ? parsed.link : { ...options, linkedRevision: parsed.linkedRevision };
  if (target.via === "direct") {
    return "search" in request
      ? readLinkDirect(stateDir, reviewId, request)
      : readItemDirect(stateDir, reviewId, request);
  }
  if (!target.features.includes(spot ? LINK_READ_FEATURE : ITEM_READ_FEATURE))
    throw new CliError(
      spot
        ? "the recense server needs an update to read links."
        : "the recense server needs an update to read whole items.",
    );
  const result = ReadResult.safeParse(
    await apiRequest(stateDir, target, `/reviews/${reviewId}/${spot ? "read" : "read-item"}`, {
      method: "POST",
      body: request,
      signal,
      timeoutMs: LINK_READ_CLIENT_TIMEOUT_MS,
    }),
  );
  if (!result.success || (result.data.spot === "item") === spot)
    throw new CliError("The recense server returned an invalid response.");
  return result.data;
}

export async function readCommand(stateDir: string, args: string[], io: Io) {
  const [link, flag, next] = args;
  if (link === undefined) throw new CliUsageError(USAGE);
  if (args.length !== 1 && (args.length !== 3 || flag !== "--next" || !ItemReadCursor.safeParse(next).success))
    throw new CliUsageError(USAGE);
  await printTerminalJson(io, await readLink(stateDir, { link, next }));
}
