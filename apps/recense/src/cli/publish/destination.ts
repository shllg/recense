import {
  AGENT_NOTE_QUOTES_FEATURE,
  DIFF_IMAGES_FEATURE,
  diffImageBlobs,
  FLAGGED_TEXT_SIDE_FEATURE,
  isPdfPath,
  NEWS_TARGETS_FEATURE,
  type PublishRequest,
  plural,
  RESOURCES_FEATURE,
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
  warn: (line: string) => void = (line) => process.stderr.write(line),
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
  let files = request.files;
  if (!features.includes(RESOURCES_FEATURE)) {
    files = files.filter((f) => !(f.role === "asset" && f.parent === undefined && isPdfPath(f.path)));
    const dropped = request.files.length - files.length;
    if (dropped) warn(`${dropped} ${plural(dropped, "PDF")} left out: the recense server needs an update`.concat("\n"));
    else files = request.files;
  }
  if (!features.includes(DIFF_IMAGES_FEATURE) && files.some((f) => f.image))
    files = files.map(({ image: _image, ...file }) => file);
  if (!features.includes(FLAGGED_TEXT_SIDE_FEATURE)) {
    const hasFlaggedText = (file: PublishRequest["files"][number]) =>
      file.role === "diff" && file.flag !== null && (file.oldBlob !== null || file.newBlob !== null);
    if (files.some(hasFlaggedText))
      files = files.map((file) =>
        hasFlaggedText(file)
          ? {
              ...file,
              oldHash: file.oldHash ?? file.oldBlob,
              newHash: file.newHash ?? null,
              oldBlob: null,
              newBlob: null,
            }
          : file,
      );
  }
  if (files === request.files) return { request, blobs };
  const referenced = new Set(files.flatMap((file) => [file.oldBlob, file.newBlob, ...diffImageBlobs(file.image)]));
  return { request: { ...request, files }, blobs: new Map([...blobs].filter(([hash]) => referenced.has(hash))) };
}
