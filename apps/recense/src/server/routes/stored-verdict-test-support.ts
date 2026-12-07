import type { RenderedWriteup } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { revisions, writeups } from "../../db/schema.ts";
import type { AppDeps } from "../app.ts";

export const storedVerdictReason = "StoredDownloadVerdictMarker";

/** Restore the rendered section that an older publisher stored on a revision. */
export async function storeVerdictBlock(
  state: Pick<AppDeps, "db" | "blobs">,
  ownerId: string,
  reviewId: string,
  writeup: RenderedWriteup,
  seq = 1,
) {
  const revision = await state.db.read((q) =>
    q
      .select()
      .from(revisions)
      .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.seq, seq)))
      .get(),
  );
  if (!revision) throw new Error("Missing revision");
  const rendered = {
    ...writeup,
    sections: [
      ...writeup.sections,
      {
        key: "review",
        label: "Review",
        topic: null,
        blocks: [
          {
            id: "review-12345678",
            section: "review",
            kind: "paragraph",
            text: `Read everything. ${storedVerdictReason}`,
            html: `<p><strong>Read everything.</strong> ${storedVerdictReason} <script>alert(1)</script><img src=x onerror=alert(1)></p>`,
          },
        ],
      },
    ],
  };
  const renderedBlob = await state.blobs.put(ownerId, Buffer.from(JSON.stringify(rendered)), "application/json");
  await state.db.query((q) =>
    q
      .update(writeups)
      .set({ renderedBlob })
      .where(and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revision.id))),
  );
  return {
    kind: "writeup-span",
    blockId: "review-12345678",
    quote: storedVerdictReason,
    prefix: "Read everything. ",
    suffix: "",
  } as const;
}
