import { randomUUID } from "node:crypto";
import { docViewOf } from "@recense/contract";
import { sql } from "drizzle-orm";
import type { Queries } from "../../db/client.ts";
import { changedBlocks, type files } from "../../db/schema.ts";
import { yieldToLoop } from "../pacing.ts";
import { checkPublishSignal } from "./lifecycle.ts";
import type { renderRevision } from "./render.ts";
import { type ChangeDoc, packIds, type Work } from "./work.ts";

export type PreviousDocRow = Pick<
  typeof files.$inferSelect,
  "role" | "path" | "newBlob" | "renderedBlob" | "mediaType" | "parts"
>;

/** Publish and import compare the same per-path groups. Only the worker parses stored documents. */
export async function changeWork(
  current: Awaited<ReturnType<typeof renderRevision>>,
  previousWriteup: string | undefined,
  previousRows: PreviousDocRow[],
  read: (hash: string) => Promise<ArrayBuffer>,
): Promise<Extract<Work, { kind: "changed" }>> {
  const docs = new Map<string, ChangeDoc>();
  for (const path of new Set([
    ...current.markdownBlocks.keys(),
    ...current.htmlParts.keys(),
    ...current.sourceHashes.keys(),
  ])) {
    const html = current.htmlParts.get(path);
    const source = current.sourceHashes.get(path);
    // Keep the original buffers available if publish retries against a newer revision.
    docs.set(path, {
      path,
      previous: [],
      nextIds: html ? packIds(html) : current.markdownBlocks.get(path)?.ids.slice(0),
      sourceHashes: source && source.view !== "joined" ? source.hashes.slice(0) : undefined,
      divergentSource: source?.view === "divergent",
    });
  }
  for (const row of previousRows) {
    const doc = docs.get(row.path);
    if (!doc || row.role !== "doc") continue;
    const { newBlob, renderedBlob } = row;
    if (row.mediaType === "text/markdown")
      doc.previous.push({ newBlob, format: "doc", bytes: renderedBlob ? await read(renderedBlob) : undefined });
    if (row.mediaType === "text/html")
      doc.previous.push({ newBlob, format: "html", bytes: row.parts ? packIds(row.parts) : undefined });
    if (row.mediaType === "text/plain" && docViewOf({ path: row.path }) === "rendered")
      doc.previous.push({
        newBlob,
        format: "source",
        bytes: renderedBlob ? await read(renderedBlob).catch(() => undefined) : undefined,
      });
  }
  return {
    kind: "changed",
    previousWriteup: previousWriteup ? await read(previousWriteup) : undefined,
    nextWriteup: current.writeupIds.slice(0),
    docs: [...docs.values()],
  };
}

/** Stream packed JSON-string IDs into bounded inserts, without per-ID objects. */
export async function insertChangedBlocks(
  q: Queries,
  ownerId: string,
  revisionId: string,
  packed: ArrayBuffer,
  signal?: AbortSignal,
) {
  const bytes = Buffer.from(packed);
  let offset = 0;
  while (offset < bytes.length) {
    checkPublishSignal(signal);
    let batch = "[";
    let count = 0;
    while (offset < bytes.length && count < 500) {
      const newline = bytes.indexOf(10, offset);
      const end = newline < 0 ? bytes.length : newline;
      // The worker already escaped the ID as a JSON string. Assemble only this
      // bounded batch's text, without allocating per-ID objects or row arrays.
      if (count) batch += ",";
      batch += `["${randomUUID()}",${bytes.toString("utf8", offset, end)}]`;
      offset = newline < 0 ? bytes.length : end + 1;
      count++;
    }
    batch += "]";
    // Each extraction walks one two-field row, rather than rescanning a batch-wide
    // UUID array for every ID. The entire JSON batch remains a bound parameter.
    await q.run(sql`INSERT INTO ${changedBlocks} (id, owner_id, revision_id, block_id)
      SELECT json_extract(value, '$[0]'), ${ownerId}, ${revisionId}, json_extract(value, '$[1]') FROM json_each(${batch})`);
    await yieldToLoop("publish-changed");
  }
}
