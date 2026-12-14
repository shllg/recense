import {
  AGENT_NOTE_QUOTES_FEATURE,
  DIFF_IMAGES_FEATURE,
  NEWS_TARGETS_FEATURE,
  type PublishRequest,
  type WriteupInput,
} from "@recense/contract";
import { escapeReference } from "../escape.ts";
import { CliError } from "../http.ts";
import { requireAgentTags } from "../tag-options.ts";
import type { BlobSource } from "./upload.ts";

export function newsTargetIndex(items: WriteupInput["newInRevision"]) {
  return items?.findIndex((item) => item.doc !== undefined || item.thread !== undefined) ?? -1;
}

export function publishForDestination(
  request: PublishRequest,
  blobs: Map<string, BlobSource>,
  features: readonly string[],
): { request: PublishRequest; blobs: Map<string, BlobSource> } {
  if (request.tags?.length) requireAgentTags(features);
  if (!features.includes(NEWS_TARGETS_FEATURE)) {
    const index = newsTargetIndex(request.writeup.newInRevision);
    if (index >= 0)
      throw new CliError(
        `writeup.newInRevision.${index}: the recense server needs an update to jump to a doc or a thread.`,
      );
  }
  if (!features.includes(AGENT_NOTE_QUOTES_FEATURE)) {
    for (const file of request.files) {
      const index = file.notes?.findIndex((note) => note.quote !== undefined) ?? -1;
      if (index >= 0)
        throw new CliError(
          `Agent note ${index} in ${escapeReference(file.path)}: the recense server needs an update to place note quotes.`,
        );
    }
  }
  if (features.includes(DIFF_IMAGES_FEATURE) || !request.files.some((file) => file.image)) return { request, blobs };
  const files = request.files.map(({ image: _image, ...file }) => file);
  const referenced = new Set(files.flatMap((file) => [file.oldBlob, file.newBlob]));
  return { request: { ...request, files }, blobs: new Map([...blobs].filter(([hash]) => referenced.has(hash))) };
}
